//! 只读官网版本检查（对应 4.6x `tools/site_version.py`）。
//! Read-only site release version check (mirrors 4.6x `tools/site_version.py`).
//!
//! 仅在用户主动点击「检查更新」时请求静态清单 `downloads_github.json`，
//! 不走 GitHub Releases API（避免 CUDA 安装包 >2GB 的限制），不下载也不修改本地文件。

use std::time::Duration;

use serde::Serialize;

const DEFAULT_MANIFEST_URL: &str = "https://superpicky.app/downloads_github.json";
const DEFAULT_DOWNLOAD_PAGE: &str = "https://superpicky.app/#download";
const HTTP_TIMEOUT_SECS: u64 = 8;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub has_update: bool,
    pub download_url: String,
    pub error: Option<String>,
}

fn manifest_url() -> String {
    std::env::var("SUPERPICKY_DOWNLOAD_MANIFEST_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_MANIFEST_URL.to_string())
}

pub fn download_page_url() -> String {
    std::env::var("SUPERPICKY_DOWNLOAD_PAGE")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_DOWNLOAD_PAGE.to_string())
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

/// 可比较的版本号表示：`(major, minor, patch, stage_rank, pre_num)`。
/// `stage_rank`: 0 = alpha, 1 = beta, 2 = rc, 3 = final release。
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
    // Split numeric core (e.g. "5.0.0") from optional prerelease suffix (e.g. "-rc1", "RC2", "-beta.1").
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

/// 解析官网 `downloads_github.json` 中的 `latest.tag`。
/// Extract and normalize `latest.tag` from the site manifest JSON.
pub fn parse_manifest_tag(payload: &str) -> Result<String, String> {
    let value: serde_json::Value =
        serde_json::from_str(payload).map_err(|e| format!("invalid manifest: {e}"))?;
    let tag = value
        .get("latest")
        .and_then(|l| l.get("tag"))
        .and_then(|t| t.as_str())
        .map(normalize_version)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "manifest missing 'latest.tag'".to_string())?;
    Ok(tag)
}

/// 查询官网发布清单，判断是否需要更新（不抛 panic，所有错误收敛进 `error` 字段）。
/// Fetch the site manifest and evaluate whether a newer version is available.
pub fn check_site_version(current_version: &str) -> UpdateCheckResult {
    let current = normalize_version(current_version);
    let download_url = download_page_url();
    let url = manifest_url();

    let client = match reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .user_agent(format!("SuperPicky/{current}"))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return UpdateCheckResult {
                current_version: current,
                latest_version: None,
                has_update: false,
                download_url,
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
                error: Some(e.to_string()),
            };
        }
    };

    match parse_manifest_tag(&body) {
        Ok(latest) => UpdateCheckResult {
            has_update: is_newer_version(&latest, &current),
            current_version: current,
            latest_version: Some(latest),
            download_url,
            error: None,
        },
        Err(err) => UpdateCheckResult {
            current_version: current,
            latest_version: None,
            has_update: false,
            download_url,
            error: Some(err),
        },
    }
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

#[cfg(test)]
mod tests {
    use super::*;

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
    fn parses_manifest_tag_and_rejects_bad_json() {
        let ok = r#"{"latest":{"tag":"v5.1.0","date":"2026-12-25"}}"#;
        assert_eq!(parse_manifest_tag(ok).unwrap(), "5.1.0");
        assert!(parse_manifest_tag("{}").is_err());
        assert!(parse_manifest_tag("not json").is_err());
    }

    #[test]
    fn open_http_url_rejects_non_http_schemes() {
        assert!(open_http_url("file:///etc/passwd").is_err());
        assert!(open_http_url("javascript:alert(1)").is_err());
    }
}
