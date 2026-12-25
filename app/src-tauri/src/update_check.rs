//! 只读官网版本检查 + 轻量更新包多源下载（支持 GitHub 直连 + Cloudflare 反代自动回退 + SHA-256 校验）。
//! Read-only site release check + multi-source lightweight update package downloader
//! (GitHub direct + Cloudflare proxy fallback + streaming SHA-256 verification).

use std::fs::{self, File};
use std::io::{Read, Write};
#[cfg(feature = "culling")]
use std::path::Path;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::brand;

const DEFAULT_CF_PROXY: &str = "https://dl.superpicky.app";
const GITHUB_RELEASE_PREFIX: &str =
    "https://github.com/jamesphotography/SuperPicky/releases/download/";
const HTTP_TIMEOUT_SECS: u64 = 8;
const DOWNLOAD_CONNECT_TIMEOUT_SECS: u64 = 12;
const DOWNLOAD_READ_TIMEOUT_SECS: u64 = 30;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePackageInfo {
    pub filename: String,
    pub url: String,
    pub sha256: Option<String>,
    pub size: Option<u64>,
    pub candidate_urls: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub has_update: bool,
    pub download_url: String,
    pub release_notes: Option<String>,
    pub update_package: Option<UpdatePackageInfo>,
    pub error: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub source: String,
    pub phase: String,
}

#[derive(Default)]
pub struct UpdateDownloadState {
    pub cancel: AtomicBool,
    pub busy: AtomicBool,
}

/// Where to look for updates.
fn manifest_url() -> String {
    if cfg!(debug_assertions)
        && let Ok(val) = std::env::var("SUPERPICKY_DOWNLOAD_MANIFEST_URL")
    {
        let trimmed = val.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    brand::MANIFEST_URL.to_string()
}

pub fn download_page_url() -> String {
    if cfg!(debug_assertions)
        && let Ok(val) = std::env::var("SUPERPICKY_DOWNLOAD_PAGE")
    {
        let trimmed = val.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    brand::DOWNLOAD_PAGE.to_string()
}

pub fn current_platform_key() -> &'static str {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "macos_arm64"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "macos_x86_64"
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "windows_x64"
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        "windows_arm64"
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        "linux_x64"
    }
}

/// 去掉版本号前导 `v` / `V` 并去除首尾空白。
/// Strip a leading `v`/`V` and surrounding whitespace from a version string.
pub fn normalize_version(raw: &str) -> String {
    let trimmed = raw.trim();
    trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed)
        .trim()
        .to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct ParsedVersion {
    major: u64,
    minor: u64,
    patch: u64,
    stage: u8,
    pre: u64,
}

fn parse_version(raw: &str) -> Option<ParsedVersion> {
    let s = normalize_version(raw);
    if s.is_empty() {
        return None;
    }
    let mut split_idx = s.len();
    for (idx, ch) in s.char_indices() {
        if !(ch.is_ascii_digit() || ch == '.') {
            split_idx = idx;
            break;
        }
    }
    let core = &s[..split_idx];
    let suffix = s[split_idx..].trim_start_matches(['-', '_', '.']);
    let mut nums = core.split('.');
    let major: u64 = nums.next()?.parse().ok()?;
    let minor: u64 = nums.next().unwrap_or("0").parse().ok()?;
    let patch: u64 = nums.next().unwrap_or("0").parse().ok()?;
    if nums.next().is_some() {
        return None;
    }
    if suffix.is_empty() {
        return Some(ParsedVersion {
            major,
            minor,
            patch,
            stage: 3,
            pre: 0,
        });
    }
    let lower = suffix.to_ascii_lowercase();
    let (stage, rest) = if let Some(r) = lower.strip_prefix("alpha") {
        (0u8, r)
    } else if let Some(r) = lower.strip_prefix('a') {
        (0u8, r)
    } else if let Some(r) = lower.strip_prefix("beta") {
        (1u8, r)
    } else if let Some(r) = lower.strip_prefix('b') {
        (1u8, r)
    } else {
        let r = lower.strip_prefix("rc")?;
        (2u8, r)
    };
    let rest = rest.trim_start_matches(['-', '_', '.']);
    let pre: u64 = if rest.is_empty() {
        0
    } else {
        rest.parse().ok()?
    };
    Some(ParsedVersion {
        major,
        minor,
        patch,
        stage,
        pre,
    })
}

/// 比较 `latest` 是否严格高于 `current`；任意一侧无法解析时返回 `false`（宁漏报不误报）。
/// Return true iff both versions parse cleanly and `latest > current`.
pub fn is_newer_version(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(l), Some(c)) => l > c,
        _ => false,
    }
}

/// 按「GitHub 直连 → 服务端下发代理 / Cloudflare 反代」顺序构造候选下载链接列表。
/// Build ordered candidate download URLs: direct GitHub URL first, then configured proxies.
pub fn build_candidate_urls(direct_url: &str, proxies: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let direct = direct_url.trim();
    if direct.starts_with("https://") || direct.starts_with("http://") {
        out.push(direct.to_string());
    }
    let mut all_proxies: Vec<String> = proxies.to_vec();
    if !all_proxies
        .iter()
        .any(|p| p.trim_end_matches('/') == DEFAULT_CF_PROXY)
    {
        all_proxies.push(DEFAULT_CF_PROXY.to_string());
    }
    for raw_proxy in all_proxies {
        let proxy = raw_proxy.trim().trim_end_matches('/');
        if !(proxy.starts_with("https://") || proxy.starts_with("http://")) {
            continue;
        }
        let rewritten = if let Some(rest) = direct.strip_prefix(GITHUB_RELEASE_PREFIX) {
            if proxy == DEFAULT_CF_PROXY || proxy.contains("superpicky.app") {
                format!("{proxy}/{rest}")
            } else {
                format!("{proxy}/{direct}")
            }
        } else {
            continue;
        };
        if !out.contains(&rewritten) {
            out.push(rewritten);
        }
    }
    out
}

fn sanitize_filename(name: &str) -> Option<String> {
    let base = name.rsplit(['/', '\\']).next()?.trim();
    if base.is_empty() || base == "." || base == ".." || base.contains("..") {
        return None;
    }
    Some(base.to_string())
}

#[derive(Clone, Debug)]
pub struct ParsedManifest {
    pub tag: String,
    pub notes: Option<String>,
    pub update_package: Option<UpdatePackageInfo>,
    /// 新版要用的模型（文件名, sha256），轻量包里不带 / Models the new version needs but the
    /// light package does not contain, as (file name, sha256). Empty when missing or malformed.
    #[cfg(feature = "culling")]
    pub models: Vec<(String, String)>,
}

/// 小写 64 位十六进制 / A lower-case 64-digit hex digest.
fn parse_sha256(v: &serde_json::Value) -> Option<String> {
    let s = v.as_str()?.trim().to_ascii_lowercase();
    (s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit())).then_some(s)
}

/// 引擎存放模型的用户目录，规则与 `core/model_paths.py` 的 `get_user_models_dir` 一致。
/// Where the engine keeps its models; same rule as `get_user_models_dir` in `core/model_paths.py`.
#[cfg(feature = "culling")]
fn user_models_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("SUPERPICKY_MODELS_DIR").filter(|d| !d.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    let home = PathBuf::from(std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?);
    let base = if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support")
    } else if cfg!(windows) {
        home.join("AppData").join("Local")
    } else {
        home.join(".config")
    };
    Some(base.join("SuperPicky").join("models"))
}

#[cfg(feature = "culling")]
fn file_sha256(path: &Path) -> std::io::Result<String> {
    let mut f = File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        match f.read(&mut buf)? {
            0 => return Ok(h.finalize_hex()),
            n => h.update(&buf[..n]),
        }
    }
}

/// 只有本机模型与新版要求完全一致时才给轻量包：轻量包不带模型，缺模型会无法选片，旧模型会
/// 悄悄给出不同结果。不一致、或清单缺校验值时返回 `None`，界面改为引导去官网下载完整包。
/// Offer the light package only when the local models are exactly the ones the new version
/// needs: it ships none, so missing models break culling and stale ones silently change
/// results. Otherwise (or when the manifest lacks checksums) the UI points to the full installer.
#[cfg(feature = "culling")]
fn offered_package(manifest: ParsedManifest, models_dir: &Path) -> Option<UpdatePackageInfo> {
    let pkg = manifest.update_package.filter(|p| p.sha256.is_some())?;
    let ready = !manifest.models.is_empty()
        && manifest
            .models
            .iter()
            .all(|(name, sha)| file_sha256(&models_dir.join(name)).is_ok_and(|got| got == *sha));
    ready.then_some(pkg)
}

/// 能在应用里直接下载安装的包；摄影版不带模型，只要求清单里有校验值。
/// The package that can be installed from inside the app. The viewer has no models, so it only
/// needs a checksum in the manifest.
#[cfg(feature = "culling")]
fn installable(manifest: ParsedManifest) -> Option<UpdatePackageInfo> {
    offered_package(manifest, &user_models_dir()?)
}

#[cfg(not(feature = "culling"))]
fn installable(manifest: ParsedManifest) -> Option<UpdatePackageInfo> {
    manifest.update_package.filter(|p| p.sha256.is_some())
}

/// 有没有本版能装的新版本。摄影版与 SuperPicky 共用版本号，但某次发布可能没带摄影版，
/// 清单里没有它的安装包时不提示更新。
/// Whether there is a newer version of this edition. The viewer shares SuperPicky's version
/// numbers, but a release may come without it, so no package means no update.
fn has_update(manifest: &ParsedManifest, current: &str) -> bool {
    is_newer_version(&manifest.tag, current) && (cfg!(feature = "culling") || manifest.update_package.is_some())
}

/// 解析官网 `downloads_github.json` 中的版本、更新说明与当前平台轻量更新包。
/// Parse `latest.tag`, optional release notes, and platform lightweight update package.
pub fn parse_manifest(payload: &str, platform_key: &str) -> Result<ParsedManifest, String> {
    let value: serde_json::Value =
        serde_json::from_str(payload).map_err(|e| format!("invalid manifest: {e}"))?;
    let latest = value
        .get("latest")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "manifest missing 'latest' section".to_string())?;
    let tag = latest
        .get("tag")
        .and_then(|t| t.as_str())
        .map(normalize_version)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "manifest missing 'latest.tag'".to_string())?;
    let notes = latest
        .get(brand::NOTES_KEY)
        .and_then(|n| n.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let proxies: Vec<String> = latest
        .get("proxies")
        .and_then(|p| p.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    let update_package = latest
        .get(brand::PACKAGES_KEY)
        .and_then(|m| m.get(platform_key))
        .and_then(|p| p.as_object())
        .and_then(|obj| {
            let url = obj.get("url")?.as_str()?.trim().to_string();
            let filename = obj
                .get("filename")
                .and_then(|f| f.as_str())
                .and_then(sanitize_filename)
                .or_else(|| sanitize_filename(&url))?;
            let sha256 = obj.get("sha256").and_then(parse_sha256);
            let size = obj.get("size").and_then(|s| s.as_u64());
            let candidate_urls = build_candidate_urls(&url, &proxies);
            if candidate_urls.is_empty() {
                return None;
            }
            Some(UpdatePackageInfo {
                filename,
                url,
                sha256,
                size,
                candidate_urls,
            })
        });

    // 任何一项不合规就整体作废，不能只核对一部分模型 / One bad entry voids the whole list.
    #[cfg(feature = "culling")]
    let models = latest
        .get(brand::PACKAGES_KEY)
        .and_then(|m| m.get(platform_key)?.get("models")?.as_object())
        .and_then(|obj| {
            obj.iter()
                .map(|(name, sha)| {
                    let plain = sanitize_filename(name).filter(|n| n == name)?;
                    Some((plain, parse_sha256(sha)?))
                })
                .collect::<Option<Vec<_>>>()
        })
        .unwrap_or_default();

    Ok(ParsedManifest {
        tag,
        notes,
        update_package,
        #[cfg(feature = "culling")]
        models,
    })
}

/// 查询官网发布清单，判断是否需要更新（不抛 panic，所有错误收敛进 `error` 字段）。
/// Fetch the site manifest and evaluate whether a newer version is available.
///
/// `with_package` 为假时不找轻量包：核对本机模型要读几百 MB，启动时的自动检查不需要。
/// Without `with_package` no light package is looked up: checking the local models reads
/// hundreds of MB, which the start-up check does not need.
pub fn check_site_version(current_version: &str, with_package: bool) -> UpdateCheckResult {
    let current = normalize_version(current_version);
    let download_url = download_page_url();
    let url = manifest_url();

    let client = match reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .user_agent(format!("{}/{current}", brand::NAME))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return UpdateCheckResult {
                current_version: current,
                latest_version: None,
                has_update: false,
                download_url,
                release_notes: None,
                update_package: None,
                error: Some(e.to_string()),
            };
        }
    };

    let body = match client.get(&url).send().and_then(|r| r.error_for_status()) {
        Ok(resp) => match resp.text() {
            Ok(t) => t,
            Err(e) => {
                return UpdateCheckResult {
                    current_version: current,
                    latest_version: None,
                    has_update: false,
                    download_url,
                    release_notes: None,
                    update_package: None,
                    error: Some(e.to_string()),
                };
            }
        },
        Err(e) => {
            return UpdateCheckResult {
                current_version: current,
                latest_version: None,
                has_update: false,
                download_url,
                release_notes: None,
                update_package: None,
                error: Some(e.to_string()),
            };
        }
    };

    match parse_manifest(&body, current_platform_key()) {
        Ok(parsed) => {
            let has_update = has_update(&parsed, &current);
            UpdateCheckResult {
                has_update,
                current_version: current,
                latest_version: Some(parsed.tag.clone()),
                download_url,
                release_notes: parsed.notes.clone(),
                update_package: if has_update && with_package { installable(parsed) } else { None },
                error: None,
            }
        }
        Err(err) => UpdateCheckResult {
            current_version: current,
            latest_version: None,
            has_update: false,
            download_url,
            release_notes: None,
            update_package: None,
            error: Some(err),
        },
    }
}

fn host_label(url: &str) -> String {
    url.strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or(url)
        .split('/')
        .next()
        .unwrap_or(url)
        .to_string()
}

/// 逐源尝试下载轻量更新包（直连 GitHub → Cloudflare 反代等），流式计算 SHA-256 校验，
/// 支持中途取消。返回下载完成后的本地安装包路径。
/// Download a lightweight update package trying each candidate URL in order, with
/// streaming SHA-256 verification and cancellation support.
pub fn download_package<F>(
    pkg: &UpdatePackageInfo,
    app_version: &str,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<PathBuf, String>
where
    F: Fn(UpdateDownloadProgress),
{
    let filename = sanitize_filename(&pkg.filename)
        .ok_or_else(|| "invalid update package filename".to_string())?;
    if pkg.candidate_urls.is_empty() {
        return Err("no download URLs available".to_string());
    }

    let dir = std::env::temp_dir().join(format!("{}-updates", brand::NAME));
    fs::create_dir_all(&dir).map_err(|e| format!("failed to create update temp dir: {e}"))?;
    let dest = dir.join(&filename);
    let part = dir.join(format!("{filename}.part"));

    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(DOWNLOAD_CONNECT_TIMEOUT_SECS))
        .timeout(Duration::from_secs(DOWNLOAD_READ_TIMEOUT_SECS * 20))
        .user_agent(format!("{}/{}", brand::NAME, app_version))
        .build()
        .map_err(|e| e.to_string())?;

    let mut errors: Vec<String> = Vec::new();
    for url in &pkg.candidate_urls {
        if cancel.load(Ordering::Acquire) {
            let _ = fs::remove_file(&part);
            return Err("cancelled".to_string());
        }
        if !(url.starts_with("https://") || url.starts_with("http://")) {
            continue;
        }
        let source = host_label(url);
        on_progress(UpdateDownloadProgress {
            downloaded: 0,
            total: pkg.size,
            source: source.clone(),
            phase: "downloading".to_string(),
        });

        let mut resp = match client.get(url).send().and_then(|r| r.error_for_status()) {
            Ok(r) => r,
            Err(e) => {
                errors.push(format!("{source}: {e}"));
                continue;
            }
        };

        let total = resp.content_length().or(pkg.size);
        let mut out = match File::create(&part) {
            Ok(f) => f,
            Err(e) => return Err(format!("failed to create temp file: {e}")),
        };
        let mut hasher = Sha256::new();
        let mut buf = [0u8; 64 * 1024];
        let mut downloaded: u64 = 0;
        let mut last_emit = Instant::now();
        let mut stream_err: Option<String> = None;

        loop {
            if cancel.load(Ordering::Acquire) {
                drop(out);
                let _ = fs::remove_file(&part);
                return Err("cancelled".to_string());
            }
            match resp.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if let Err(e) = out.write_all(&buf[..n]) {
                        stream_err = Some(format!("disk write failed: {e}"));
                        break;
                    }
                    hasher.update(&buf[..n]);
                    downloaded += n as u64;
                    if last_emit.elapsed() >= Duration::from_millis(80) {
                        on_progress(UpdateDownloadProgress {
                            downloaded,
                            total,
                            source: source.clone(),
                            phase: "downloading".to_string(),
                        });
                        last_emit = Instant::now();
                    }
                }
                Err(e) => {
                    stream_err = Some(format!("{source}: {e}"));
                    break;
                }
            }
        }
        drop(out);

        if let Some(err) = stream_err {
            let _ = fs::remove_file(&part);
            errors.push(err);
            continue;
        }

        if let Some(expected) = &pkg.sha256 {
            on_progress(UpdateDownloadProgress {
                downloaded,
                total,
                source: source.clone(),
                phase: "verifying".to_string(),
            });
            let actual = hasher.finalize_hex();
            if actual != *expected {
                let _ = fs::remove_file(&part);
                errors.push(format!("{source}: SHA-256 mismatch"));
                continue;
            }
        }

        if dest.exists() {
            let _ = fs::remove_file(&dest);
        }
        fs::rename(&part, &dest).map_err(|e| format!("failed to finalize download: {e}"))?;
        on_progress(UpdateDownloadProgress {
            downloaded,
            total: total.or(Some(downloaded)),
            source,
            phase: "done".to_string(),
        });
        return Ok(dest);
    }

    Err(if errors.is_empty() {
        "download failed".to_string()
    } else {
        errors.join(" | ")
    })
}

/// 在系统默认浏览器中打开安全的 HTTP(S) 链接。
/// Open a validated `http://` or `https://` URL in the OS default browser.
pub fn open_http_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("only http/https URLs are allowed".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 零依赖纯 Rust SHA-256（RFC 6234），用于校验轻量更新包完整性。
/// Zero-dependency pure Rust SHA-256 (RFC 6234) for verifying downloaded update packages.
struct Sha256 {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Sha256 {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
                0x1f83d9ab, 0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.state;
        for (i, &wi) in w.iter().enumerate() {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(Self::K[i])
                .wrapping_add(wi);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
        self.state[4] = self.state[4].wrapping_add(e);
        self.state[5] = self.state[5].wrapping_add(f);
        self.state[6] = self.state[6].wrapping_add(g);
        self.state[7] = self.state[7].wrapping_add(h);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finalize_hex(mut self) -> String {
        let bit_len = self.total_len.wrapping_mul(8);
        self.update(&[0x80]);
        if self.buf_len > 56 {
            let pad = 64 - self.buf_len;
            self.update(&vec![0u8; pad]);
        }
        let pad = 56 - self.buf_len;
        if pad > 0 {
            self.update(&vec![0u8; pad]);
        }
        self.update(&bit_len.to_be_bytes());
        let mut hex = String::with_capacity(64);
        for word in self.state {
            use std::fmt::Write as _;
            let _ = write!(hex, "{word:08x}");
        }
        hex
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 把清单样例换成当前版本读的字段 / Puts a sample manifest under the fields this edition reads.
    fn for_this_edition(json: &str) -> String {
        json.replace("\"update_packages\"", &format!("\"{}\"", brand::PACKAGES_KEY))
            .replace("\"notes\"", &format!("\"{}\"", brand::NOTES_KEY))
    }

    #[test]
    fn compares_release_and_prerelease_versions() {
        assert!(is_newer_version("v5.0.0", "5.0.0-rc1"));
        assert!(is_newer_version("5.0.0-rc2", "5.0.0-rc1"));
        assert!(is_newer_version("5.0.0RC2", "5.0.0-rc1"));
        assert!(is_newer_version("5.0.0-rc1", "4.6.9"));
        assert!(!is_newer_version("4.6.0", "5.0.0-rc1"));
        assert!(!is_newer_version("5.0.0-rc1", "5.0.0-rc1"));
        assert!(!is_newer_version("5.0.0-beta1", "5.0.0-rc1"));
        assert!(!is_newer_version("garbage", "5.0.0"));
    }

    #[test]
    fn parses_manifest_with_update_packages_and_proxies() {
        let ok = &for_this_edition(r#"{
            "latest": {
                "tag": "v5.1.0",
                "notes": "Bug fixes",
                "proxies": ["https://dl.superpicky.app"],
                "update_packages": {
                    "macos_arm64": {
                        "filename": "SuperPicky-5.1.0-update-arm64.dmg",
                        "url": "https://github.com/jamesphotography/SuperPicky/releases/download/v5.1.0/SuperPicky-5.1.0-update-arm64.dmg",
                        "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
                        "size": 52428800
                    }
                }
            }
        }"#);
        let parsed = parse_manifest(ok, "macos_arm64").unwrap();
        assert_eq!(parsed.tag, "5.1.0");
        assert_eq!(parsed.notes.as_deref(), Some("Bug fixes"));
        let pkg = parsed.update_package.unwrap();
        assert_eq!(pkg.filename, "SuperPicky-5.1.0-update-arm64.dmg");
        assert_eq!(pkg.candidate_urls.len(), 2);
        assert_eq!(
            pkg.candidate_urls[1],
            "https://dl.superpicky.app/v5.1.0/SuperPicky-5.1.0-update-arm64.dmg"
        );
        assert!(parse_manifest("{}", "macos_arm64").is_err());
        assert!(parse_manifest("not json", "macos_arm64").is_err());
    }

    const ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    fn manifest(pkg_extra: &str) -> ParsedManifest {
        let json = format!(
            r#"{{"latest": {{"tag": "v5.1.0", "update_packages": {{"macos_arm64": {{
                "url": "https://github.com/jamesphotography/SuperPicky/releases/download/v5.1.0/u.dmg"
                {pkg_extra} }} }} }} }}"#
        );
        parse_manifest(&for_this_edition(&json), "macos_arm64").unwrap()
    }

    /// The viewer reads only its own packages: SuperPicky's update must never replace it.
    #[cfg(not(feature = "culling"))]
    #[test]
    fn the_viewer_takes_only_its_own_package() {
        let own = manifest(&format!(r#", "sha256": "{ABC}""#));
        assert!(has_update(&own, "5.0.1") && !has_update(&own, "5.1.0"));
        assert!(installable(own).is_some());
        assert!(installable(manifest("")).is_none(), "no checksum");
        let full_only = format!(
            r#"{{"latest": {{"tag": "v5.1.0", "notes": "birds", "update_packages": {{"macos_arm64": {{
                "url": "https://github.com/jamesphotography/SuperPicky/releases/download/v5.1.0/u.pkg",
                "sha256": "{ABC}"}} }} }} }}"#
        );
        let m = parse_manifest(&full_only, "macos_arm64").unwrap();
        assert!(m.update_package.is_none() && m.notes.is_none());
        assert!(!has_update(&m, "5.0.1"), "a release without the viewer is no update");
    }

    #[cfg(feature = "culling")]
    #[test]
    fn light_package_is_offered_only_when_local_models_match() {
        let dir = std::env::temp_dir().join(format!("sp-models-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let full = manifest(&format!(r#", "sha256": "{ABC}", "models": {{"a.onnx": "{ABC}"}}"#));

        // 没有模型：装过完整包但没用过引擎 / no models: the engine never ran
        assert!(offered_package(full.clone(), &dir).is_none());
        // 旧模型 / a model from an older version
        fs::write(dir.join("a.onnx"), b"old").unwrap();
        assert!(offered_package(full.clone(), &dir).is_none());
        fs::write(dir.join("a.onnx"), b"abc").unwrap();
        assert!(offered_package(full, &dir).is_some());

        // 清单缺校验值或模型列表时不给轻量包 / incomplete manifest entries are not offered
        let no_sha = manifest(&format!(r#", "models": {{"a.onnx": "{ABC}"}}"#));
        assert!(offered_package(no_sha, &dir).is_none());
        for extra in ["", r#", "models": {}"#, r#", "models": {"a.onnx": 1}"#, r#", "models": {"../a.onnx": "x"}"#] {
            let m = manifest(&format!(r#", "sha256": "{ABC}"{extra}"#));
            assert!(offered_package(m, &dir).is_none(), "{extra}");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sha256_matches_nist_vectors() {
        let mut h = Sha256::new();
        h.update(b"abc");
        assert_eq!(
            h.finalize_hex(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let h_empty = Sha256::new();
        assert_eq!(
            h_empty.finalize_hex(),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn open_http_url_rejects_non_http_schemes() {
        assert!(open_http_url("file:///etc/passwd").is_err());
        assert!(open_http_url("javascript:alert(1)").is_err());
    }
}
