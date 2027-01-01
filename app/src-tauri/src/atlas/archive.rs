//! Safe cross-platform artwork archival, UTF-8 XMP embedding, species reassignment
//! with automatic disk relocation, and portfolio listing/CRUD.

use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};

use bv_xmp::meta::{EditorPatch, KeywordsPatch, PlacePatch, PlaceUpdate, apply_editor_patch};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::species_ref::{SpeciesInfo, country_of, region_name, species};

use super::db::{AtlasConfig, AtlasDb, FolderTemplate, IngestMode, load_config};
use super::ingest::{AchievementPreview, achievement_for_class, file_mtime_sec, hash_file, parse_dhash_hex};

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CommitItem {
    pub source_path: String,
    pub class_id: i64,
    pub shot_at: Option<String>,
    #[serde(default)]
    pub subsec_original: Option<String>,
    #[serde(default)]
    pub dhash: Option<String>,
    #[serde(default)]
    pub replace_artwork_id: Option<i64>,
    /// 文件里原来写着、但用户改掉的鸟种；它的关键词要从归档的文件里去掉。
    /// The species named in the file that the user changed; its keywords leave the archived copy.
    #[serde(default)]
    pub replaces_class_id: Option<i64>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub country: Option<String>,
    pub region: Option<String>,
    pub place_note: Option<String>,
    pub camera: Option<String>,
    pub lens: Option<String>,
    pub focal_mm: Option<f64>,
    pub aperture: Option<String>,
    pub shutter: Option<String>,
    pub iso: Option<u32>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    #[serde(default)]
    pub is_flying: bool,
    #[serde(default)]
    pub rating: i64,
    pub caption: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub archived: usize,
    pub skipped_duplicates: usize,
    pub new_species: usize,
    pub upgraded_from_record: usize,
    pub upgraded_resolution: usize,
    pub errors: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ArtworkItem {
    pub id: i64,
    pub file_rel: String,
    pub abs_path: Option<String>,
    pub orig_filename: String,
    pub file_ext: String,
    pub file_size: i64,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub class_id: i64,
    pub species: Option<SpeciesInfo>,
    pub shot_at: Option<String>,
    pub archived_at: String,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub country: Option<String>,
    pub region: Option<String>,
    pub place_note: Option<String>,
    pub camera: Option<String>,
    pub lens: Option<String>,
    pub focal_mm: Option<f64>,
    pub aperture: Option<String>,
    pub shutter: Option<String>,
    pub iso: Option<i64>,
    pub is_flying: bool,
    pub rating: i64,
    pub caption: Option<String>,
    pub tags: Vec<String>,
    pub is_cover: bool,
}

#[derive(Deserialize, Default, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ArtworkFilter {
    pub query: Option<String>,
    pub class_id: Option<i64>,
    pub country: Option<String>,
    pub region: Option<String>,
    pub year: Option<String>,
    pub lens: Option<String>,
    pub tag: Option<String>,
    pub flying_only: Option<bool>,
    /// Optional 1x-inspired print quality filter: "hd" | "print" | "web_only".
    pub quality_tier: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PortfolioFacets {
    pub years: Vec<String>,
    pub lenses: Vec<String>,
    pub tags: Vec<String>,
    pub total_artworks: usize,
    pub total_mastered_species: usize,
    pub total_record_only_species: usize,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ArtworkMetaUpdate {
    pub id: i64,
    pub is_flying: bool,
    pub rating: i64,
    pub caption: Option<String>,
    pub place_note: Option<String>,
    pub country: Option<String>,
    pub region: Option<String>,
    pub tags: Vec<String>,
}

/// Sanitizes one path segment for safe cross-platform use (macOS + Windows).
pub fn sanitize_segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        if c.is_control() || matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
            out.push('_');
        } else {
            out.push(c);
        }
    }
    let trimmed = out.trim().trim_end_matches(['.', ' ']);
    let upper = trimmed.to_ascii_uppercase();
    let reserved = matches!(
        upper.as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
            | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    );
    if trimmed.is_empty() || reserved {
        format!("_{trimmed}")
    } else {
        trimmed.to_string()
    }
}

fn species_folder_name(sp: &SpeciesInfo) -> String {
    let label = match sp.zh.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(zh) => format!("{zh}_{}", sp.en),
        None => sp.en.clone(),
    };
    sanitize_segment(&label)
}

fn family_folder_name(sp: &SpeciesInfo) -> String {
    let label = sp
        .family_zh
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or(sp.family_sci.as_deref())
        .unwrap_or("Other");
    sanitize_segment(label)
}

/// 记录里是否已有作品用这个路径；文件可能已被用户删掉，但名字仍不能再用。
/// Whether a record already uses this path; its file may be gone, the name is still taken.
fn rel_on_record(conn: &Connection, file_rel: &str) -> bool {
    conn.query_row("SELECT 1 FROM artwork WHERE file_rel = ?1", [file_rel], |_| Ok(()))
        .optional()
        .ok()
        .flatten()
        .is_some()
}

/// Builds a relative POSIX path under `archive_root` according to `template`, free both on disk
/// and in the records.
fn plan_target_rel(
    db: &AtlasDb,
    archive_root: &Path,
    template: FolderTemplate,
    sp: &SpeciesInfo,
    shot_at: Option<&str>,
    orig_filename: &str,
) -> (PathBuf, String) {
    let sp_dir = species_folder_name(sp);
    let sub_parts: Vec<String> = match template {
        FolderTemplate::Species => vec![sp_dir],
        FolderTemplate::FamilySpecies => vec![family_folder_name(sp), sp_dir],
        FolderTemplate::YearSpecies => {
            let year = shot_at
                .and_then(|s| s.get(0..4))
                .filter(|y| y.bytes().all(|b| b.is_ascii_digit()))
                .unwrap_or("Unknown")
                .to_string();
            vec![year, sp_dir]
        }
    };

    let orig_path = Path::new(orig_filename);
    let stem = orig_path
        .file_stem()
        .map(|s| sanitize_segment(&s.to_string_lossy()))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "artwork".into());
    let ext = orig_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| sanitize_segment(&e.to_ascii_lowercase()))
        .filter(|e| !e.is_empty())
        .unwrap_or_else(|| "jpg".into());

    let date_prefix = shot_at
        .and_then(|s| s.get(0..10))
        .filter(|d| d.len() == 10 && d.as_bytes()[4] == b'-' && d.as_bytes()[7] == b'-');
    let base_stem = match date_prefix {
        Some(d) if !stem.starts_with(d) => format!("{d}_{stem}"),
        _ => stem,
    };

    let mut folder = archive_root.to_path_buf();
    for seg in &sub_parts {
        folder.push(seg);
    }

    let conn = db.lock();
    let mut n = 1usize;
    loop {
        let fname = if n == 1 { format!("{base_stem}.{ext}") } else { format!("{base_stem}_{n}.{ext}") };
        let abs = folder.join(&fname);
        let mut rel_parts = sub_parts.clone();
        rel_parts.push(fname);
        let rel = rel_parts.join("/");
        if !abs.exists() && !rel_on_record(&conn, &rel) {
            return (abs, rel);
        }
        n += 1;
    }
}

/// 归档时为一个鸟种写入过的关键词（含繁体名，改鸟种时一并清掉）。
/// The keywords that name a species, traditional Chinese included, so a reassign can drop them.
fn species_keywords(sp: &SpeciesInfo) -> Vec<String> {
    [Some(&sp.en), sp.zh.as_ref(), sp.zh_tw.as_ref(), sp.sci.as_ref(), sp.family_zh.as_ref()]
        .into_iter()
        .flatten()
        .filter(|s| !s.trim().is_empty())
        .cloned()
        .collect()
}

/// Non-destructively writes standard UTF-8 bird species & region XMP into a JPEG copy.
/// `replaces` is the species the file was filed under before; its keywords are removed.
#[allow(clippy::too_many_arguments)]
pub fn write_species_xmp_jpeg(
    jpg_path: &Path,
    sp: &SpeciesInfo,
    replaces: Option<&SpeciesInfo>,
    country: Option<&str>,
    region: Option<&str>,
    place_note: Option<&str>,
    lat: Option<f64>,
    lon: Option<f64>,
    conn: &Connection,
) -> Result<(), String> {
    let bytes = fs::read(jpg_path).map_err(|e| e.to_string())?;
    let mut existing = bv_xmp::jpeg_xmp_packet(&mut Cursor::new(&bytes)).map_err(|e| e.to_string())?;
    // 一次补丁只能做一种关键词操作：先删旧鸟种，再追加新鸟种。
    // One patch does one keyword operation: drop the old species first, then append the new.
    if let Some(old) = replaces {
        let drop = EditorPatch { keywords: Some(KeywordsPatch::Remove(species_keywords(old))), ..Default::default() };
        existing = Some(apply_editor_patch(existing.as_deref(), &drop).map_err(|e| e.to_string())?);
    }

    let title = match sp.zh.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(zh) => format!("{zh} ({})", sp.en),
        None => sp.en.clone(),
    };
    let mut kw = vec![sp.en.clone()];
    if let Some(zh) = &sp.zh
        && !zh.trim().is_empty()
    {
        kw.push(zh.clone());
    }
    if let Some(sci) = &sp.sci
        && !sci.trim().is_empty()
    {
        kw.push(sci.clone());
    }
    if let Some(fzh) = &sp.family_zh
        && !fzh.trim().is_empty()
    {
        kw.push(fzh.clone());
    }

    let c_name = country.and_then(|c| region_name(conn, c)).map(|(en, _)| en);
    let s_name = region.and_then(|r| region_name(conn, r)).map(|(en, _)| en);
    let place_patch = match (lat, lon) {
        (Some(la), Some(lo)) => {
            PlacePatch::Set {
                place: PlaceUpdate {
                    lat: la,
                    lon: lo,
                    alt: None,
                    location: place_note.map(str::to_string),
                    city: None,
                    state: s_name,
                    country: c_name,
                    country_code: country.map(str::to_string),
                },
                overwrite: false,
            }
        }
        _ => PlacePatch::Names {
            location: place_note.map(str::to_string),
            state: s_name,
            country: c_name,
            country_code: country.map(str::to_string),
        },
    };

    let patch = EditorPatch {
        title: Some(title),
        keywords: Some(KeywordsPatch::Append(kw)),
        place: place_patch,
        ..Default::default()
    };

    let merged = apply_editor_patch(existing.as_deref(), &patch).map_err(|e| e.to_string())?;
    let out = bv_xmp::embed_in_jpeg(&bytes, &merged).map_err(|e| e.to_string())?;
    crate::replace::replace_file(jpg_path, &out, true, |_| Ok(()))
        .map_err(|e| format!("xmp write failed: {e}"))?;
    Ok(())
}

/// 归档内搬一个文件；跨卷时复制并校验后才删原处的。
/// Moves a file inside the archive; across volumes it is copied and verified first.
fn relocate(from: &Path, to: &Path) -> Result<(), String> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    crate::fileops::move_bundle_via_copy(&[(from.to_path_buf(), to.to_path_buf())])
        .map_err(|e| format!("{}: {e}", from.display()))
}

/// 移走文件后清掉空的鸟种文件夹 / Drops a species folder that has become empty.
fn remove_if_empty(folder: Option<&Path>, root: &Path) {
    if let Some(folder) = folder
        && folder != root
    {
        let _ = fs::remove_dir(folder);
    }
}

/// 归档库里的文件只进废纸篓，不做永久删除。
/// Files leaving the archive go to the OS trash; nothing is deleted for good.
#[cfg(not(test))]
fn recycle(path: &Path) -> Result<(), String> {
    crate::fileops::os_trash_paths(&[path.to_path_buf()])
}

/// 测试里改名代替，免得往本机废纸篓里丢东西 / Tests rename instead of filling the real trash.
#[cfg(test)]
fn recycle(path: &Path) -> Result<(), String> {
    fs::rename(path, trashed_name(path)).map_err(|e| e.to_string())
}

#[cfg(test)]
fn trashed_name(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".trashed");
    path.with_file_name(name)
}

/// 前端据此显示本地化文案（见 `atlasErrorText`）/ Error codes the page translates.
fn trash_failed(path: &Path, e: &str) -> String {
    eprintln!("atlas: cannot trash {}: {e}", path.display());
    format!("trash_failed|{}", path.display())
}

/// 已复制进归档库、等着写入数据库的一张照片。
/// One photo already copied into the archive, about to be recorded.
struct NewFile<'a> {
    item: &'a CommitItem,
    content_hash: &'a str,
    file_rel: &'a str,
    orig_filename: &'a str,
    file_ext: &'a str,
    /// 归档副本的大小（写过 XMP）/ size of the archived copy, XMP included.
    archived_size: i64,
    source_size: i64,
    source_mtime: i64,
}

impl NewFile<'_> {
    fn dhash(&self) -> Option<i64> {
        self.item.dhash.as_deref().and_then(parse_dhash_hex)
    }

    fn mark_source_archived(&self, conn: &Connection) -> rusqlite::Result<()> {
        conn.execute(
            "INSERT INTO inbox_seen(source_path, file_size, mtime_sec, content_hash, status, seen_at)
             VALUES (?1, ?2, ?3, ?4, 'archived', strftime('%Y-%m-%dT%H:%M:%SZ','now'))
             ON CONFLICT(source_path) DO UPDATE SET file_size=excluded.file_size, mtime_sec=excluded.mtime_sec, content_hash=excluded.content_hash, status='archived', seen_at=excluded.seen_at",
            params![self.item.source_path, self.source_size, self.source_mtime, self.content_hash],
        )?;
        Ok(())
    }

    fn insert_tags(&self, conn: &Connection, artwork_id: i64) -> rusqlite::Result<()> {
        for tag in self.item.tags.iter().map(|t| t.trim()).filter(|t| !t.is_empty()) {
            conn.execute("INSERT OR IGNORE INTO artwork_tag(artwork_id, tag) VALUES (?1, ?2)", params![artwork_id, tag])?;
        }
        Ok(())
    }

    /// 用这个文件换掉一件作品，保留它的 id、封面、标签、评级和备注。地点等信息新图有就用新的，
    /// 没有就保留旧的；换了国家时不留旧国家的省州。
    /// Puts this file in place of an artwork, which keeps its id, cover, tags, rating and caption.
    /// Place details come from the new file where it has them; another country drops the old state.
    fn replace_artwork(&self, conn: &Connection, artwork_id: i64) -> rusqlite::Result<()> {
        let item = self.item;
        let region = item.region.as_deref().filter(|s| !s.trim().is_empty());
        let country = item.country.as_deref().filter(|s| !s.trim().is_empty()).or(region.map(country_of));
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE artwork SET
                content_hash = ?1, file_rel = ?2, orig_filename = ?3, file_ext = ?4,
                file_size = ?5, width = ?6, height = ?7, class_id = ?8,
                shot_at = COALESCE(?9, shot_at), subsec_original = COALESCE(?10, subsec_original),
                dhash = COALESCE(?11, dhash),
                camera = COALESCE(?12, camera), lens = COALESCE(?13, lens),
                focal_mm = COALESCE(?14, focal_mm), aperture = COALESCE(?15, aperture),
                shutter = COALESCE(?16, shutter), iso = COALESCE(?17, iso),
                lat = COALESCE(?19, lat), lon = COALESCE(?20, lon),
                country = COALESCE(?21, country),
                region = CASE WHEN ?22 IS NOT NULL THEN ?22
                              WHEN ?21 IS NULL OR ?21 = country THEN region END,
                place_note = COALESCE(?23, place_note), is_flying = MAX(is_flying, ?24)
             WHERE id = ?18",
            params![
                self.content_hash,
                self.file_rel,
                self.orig_filename,
                self.file_ext,
                self.archived_size,
                item.width.map(i64::from),
                item.height.map(i64::from),
                item.class_id,
                item.shot_at,
                item.subsec_original,
                self.dhash(),
                item.camera,
                item.lens,
                item.focal_mm,
                item.aperture,
                item.shutter,
                item.iso.map(i64::from),
                artwork_id,
                item.lat.filter(|_| item.lon.is_some()),
                item.lon.filter(|_| item.lat.is_some()),
                country,
                region,
                item.place_note.as_deref().filter(|s| !s.trim().is_empty()),
                i64::from(item.is_flying),
            ],
        )?;
        self.insert_tags(&tx, artwork_id)?;
        self.mark_source_archived(&tx)?;
        tx.commit()
    }

    /// 作为新作品入库 / Records it as a new artwork.
    fn insert_artwork(&self, conn: &Connection) -> rusqlite::Result<()> {
        let item = self.item;
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO artwork(
                content_hash, file_rel, orig_filename, file_ext, file_size, width, height,
                class_id, shot_at, subsec_original, dhash, archived_at, lat, lon, country, region, place_note,
                camera, lens, focal_mm, aperture, shutter, iso, is_flying, rating, caption
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                ?8, ?9, ?10, ?11, strftime('%Y-%m-%dT%H:%M:%SZ','now'), ?12, ?13, ?14, ?15, ?16,
                ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25
             )",
            params![
                self.content_hash,
                self.file_rel,
                self.orig_filename,
                self.file_ext,
                self.archived_size,
                item.width.map(i64::from),
                item.height.map(i64::from),
                item.class_id,
                item.shot_at,
                item.subsec_original,
                self.dhash(),
                item.lat,
                item.lon,
                item.country,
                item.region,
                item.place_note,
                item.camera,
                item.lens,
                item.focal_mm,
                item.aperture,
                item.shutter,
                item.iso.map(i64::from),
                i64::from(item.is_flying),
                item.rating.clamp(0, 5),
                item.caption,
            ],
        )?;
        self.insert_tags(&tx, tx.last_insert_rowid())?;
        self.mark_source_archived(&tx)?;
        tx.commit()
    }
}

/// Archives a batch of confirmed artworks according to `AtlasConfig`. A photo that fails is listed
/// in `errors`, leaves no copy behind, and does not stop the rest.
pub fn commit_ingest(db: &AtlasDb, items: Vec<CommitItem>) -> Result<CommitResult, String> {
    let cfg: AtlasConfig = {
        let conn = db.lock();
        load_config(&conn)
    };
    let archive_root_str = cfg.archive_root.as_deref().ok_or("archive_root_not_set")?;
    let archive_root = PathBuf::from(archive_root_str);
    if !archive_root.is_dir() {
        return Err("archive_root_offline".into());
    }

    let mut res = CommitResult {
        archived: 0,
        skipped_duplicates: 0,
        new_species: 0,
        upgraded_from_record: 0,
        upgraded_resolution: 0,
        errors: Vec::new(),
    };

    for item in items {
        let src = PathBuf::from(&item.source_path);
        if !src.is_file() {
            res.errors.push(format!("{}: file not found", item.source_path));
            continue;
        }
        let Ok(meta) = fs::metadata(&src) else {
            res.errors.push(format!("{}: cannot read metadata", item.source_path));
            continue;
        };
        let file_size = meta.len();
        let mtime_sec = file_mtime_sec(&meta);
        let Ok(content_hash) = hash_file(&src) else {
            res.errors.push(format!("{}: cannot hash file", item.source_path));
            continue;
        };

        let (sp, preview) = {
            let conn = db.lock();
            let exists: bool = conn
                .query_row("SELECT EXISTS(SELECT 1 FROM artwork WHERE content_hash = ?1)", [&content_hash], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap_or(0)
                != 0;
            if exists {
                res.skipped_duplicates += 1;
                let _ = conn.execute(
                    "INSERT INTO inbox_seen(source_path, file_size, mtime_sec, content_hash, status, seen_at)
                     VALUES (?1, ?2, ?3, ?4, 'archived', strftime('%Y-%m-%dT%H:%M:%SZ','now'))
                     ON CONFLICT(source_path) DO UPDATE SET file_size=excluded.file_size, mtime_sec=excluded.mtime_sec, content_hash=excluded.content_hash, status='archived'",
                    params![item.source_path, file_size as i64, mtime_sec, content_hash],
                );
                continue;
            }
            let Some(sp) = species(&conn, item.class_id) else {
                res.errors.push(format!("unknown species id {}", item.class_id));
                continue;
            };
            let prev = achievement_for_class(&conn, Some(item.class_id));
            (sp, prev)
        };

        let orig_filename = src
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "artwork.jpg".into());
        let file_ext = src
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_else(|| "jpg".into());

        let (dst_abs, file_rel) =
            plan_target_rel(db, &archive_root, cfg.folder_template, &sp, item.shot_at.as_deref(), &orig_filename);

        let copied = dst_abs
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| crate::fileops::copy_verified(&src, &dst_abs));
        if let Err(e) = copied {
            remove_if_empty(dst_abs.parent(), &archive_root);
            res.errors.push(format!("{orig_filename}: {e}"));
            continue;
        }

        // Non-destructively embed UTF-8 species XMP into archived JPEG copy.
        if cfg.write_xmp && (file_ext == "jpg" || file_ext == "jpeg") {
            let conn = db.lock();
            let replaces = item.replaces_class_id.filter(|id| *id != item.class_id).and_then(|id| species(&conn, id));
            if let Err(e) = write_species_xmp_jpeg(
                &dst_abs,
                &sp,
                replaces.as_ref(),
                item.country.as_deref(),
                item.region.as_deref(),
                item.place_note.as_deref(),
                item.lat,
                item.lon,
                &conn,
            ) {
                // Non-fatal: keep archived copy, log notice.
                eprintln!("atlas: xmp embed skipped for {}: {e}", dst_abs.display());
            }
        }

        let new_file = NewFile {
            item: &item,
            content_hash: &content_hash,
            file_rel: &file_rel,
            orig_filename: &orig_filename,
            file_ext: &file_ext,
            archived_size: fs::metadata(&dst_abs).map(|m| m.len()).unwrap_or(file_size) as i64,
            source_size: file_size as i64,
            source_mtime: mtime_sec,
        };

        // 用户改了鸟种就不是「同一件作品的高清版」，按新作品入库，旧的不动。
        // Another species chosen means this is not a sharper copy of that artwork: add it, keep the old one.
        let recorded: Result<Option<String>, String> = {
            let conn = db.lock();
            let replaced: Option<(i64, String)> = item.replace_artwork_id.and_then(|id| {
                conn.query_row(
                    "SELECT id, file_rel FROM artwork WHERE id = ?1 AND class_id = ?2",
                    [id, item.class_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .ok()
                .flatten()
            });
            match replaced {
                Some((id, old_rel)) => new_file.replace_artwork(&conn, id).map(|()| Some(old_rel)),
                None => new_file.insert_artwork(&conn).map(|()| None),
            }
            .map_err(|e| e.to_string())
        };
        let replaced_rel = match recorded {
            Ok(old) => old,
            Err(e) => {
                let _ = fs::remove_file(&dst_abs);
                remove_if_empty(dst_abs.parent(), &archive_root);
                res.errors.push(format!("{orig_filename}: {e}"));
                continue;
            }
        };

        // 新文件已校验、已入库，才动旧文件和原片 / Old file and original go only after the new one is safe.
        if let Some(old_rel) = &replaced_rel {
            let old_abs = archive_root.join(old_rel.replace('/', std::path::MAIN_SEPARATOR_STR));
            if old_abs.is_file()
                && let Err(e) = recycle(&old_abs)
            {
                res.errors.push(trash_failed(&old_abs, &e));
            }
        }
        if cfg.ingest_mode == IngestMode::Move
            && dst_abs.is_file()
            && let Err(e) = recycle(&src)
        {
            res.errors.push(trash_failed(&src, &e));
        }

        if replaced_rel.is_some() {
            res.upgraded_resolution += 1;
            continue;
        }
        res.archived += 1;
        match preview {
            AchievementPreview::NewSpecies => res.new_species += 1,
            AchievementPreview::UpgradeFromRecord => res.upgraded_from_record += 1,
            _ => {}
        }
    }

    Ok(res)
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReassignResult {
    pub artwork: ArtworkItem,
    /// 鸟种已改，但文件里的 XMP 没写进去 / The species changed, but the file's XMP could not be written.
    pub xmp_failed: bool,
}

/// Reassigns an archived artwork to a new species: its file moves into the new species folder,
/// then the record changes, then the embedded XMP. A refused record puts the file back.
pub fn reassign_artwork_species(db: &AtlasDb, artwork_id: i64, new_class_id: i64) -> Result<ReassignResult, String> {
    let current = get_artwork(db, artwork_id)?.ok_or_else(|| format!("artwork {artwork_id} not found"))?;
    if current.class_id == new_class_id {
        return Ok(ReassignResult { artwork: current, xmp_failed: false });
    }
    let (cfg, old_sp, old_rel, orig_filename, file_ext, shot_at, country, region, place_note, lat, lon, new_sp) = {
        let conn = db.lock();
        let cfg = load_config(&conn);
        let new_sp = species(&conn, new_class_id).ok_or_else(|| format!("unknown species {new_class_id}"))?;
        let row = conn
            .query_row(
                "SELECT file_rel, orig_filename, file_ext, shot_at, country, region, place_note, lat, lon
                 FROM artwork WHERE id = ?1",
                [artwork_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, Option<String>>(6)?,
                        r.get::<_, Option<f64>>(7)?,
                        r.get::<_, Option<f64>>(8)?,
                    ))
                },
            )
            .map_err(|_| format!("artwork {artwork_id} not found"))?;
        let old_class: i64 = conn
            .query_row("SELECT class_id FROM artwork WHERE id = ?1", [artwork_id], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let old_sp = species(&conn, old_class);
        (cfg, old_sp, row.0, row.1, row.2, row.3, row.4, row.5, row.6, row.7, row.8, new_sp)
    };

    // 归档盘不在就什么都不改：只改数据库会让记录和文件、XMP 对不上。
    // With the archive offline change nothing: a database-only update would disagree with the file.
    let root = Path::new(cfg.archive_root.as_deref().ok_or("archive_root_not_set")?);
    if !root.is_dir() {
        return Err("archive_root_offline".into());
    }
    let old_abs = root.join(old_rel.replace('/', std::path::MAIN_SEPARATOR_STR));
    let moved: Option<(PathBuf, String)> = if old_abs.is_file() {
        let (new_abs, new_rel) =
            plan_target_rel(db, root, cfg.folder_template, &new_sp, shot_at.as_deref(), &orig_filename);
        relocate(&old_abs, &new_abs)?;
        Some((new_abs, new_rel))
    } else {
        None
    };

    let recorded = {
        let conn = db.lock();
        (|| -> rusqlite::Result<()> {
            let tx = conn.unchecked_transaction()?;
            tx.execute("DELETE FROM species_cover WHERE artwork_id = ?1", [artwork_id])?;
            tx.execute(
                "UPDATE artwork SET class_id = ?1, file_rel = ?2 WHERE id = ?3",
                params![new_class_id, moved.as_ref().map_or(&old_rel, |(_, rel)| rel), artwork_id],
            )?;
            tx.commit()
        })()
    };
    if let Err(e) = recorded {
        if let Some((new_abs, _)) = &moved {
            relocate(new_abs, &old_abs).map_err(|back| format!("{e}; {back}"))?;
            remove_if_empty(new_abs.parent(), root);
        }
        return Err(e.to_string());
    }

    // XMP 放在最后：它失败也只是文件里的标注没更新，记录和文件位置都是对的。
    // XMP comes last: if it fails only the embedded labels are stale; record and file still agree.
    let mut xmp_failed = false;
    if let Some((new_abs, _)) = &moved {
        remove_if_empty(old_abs.parent(), root);
        if cfg.write_xmp && (file_ext == "jpg" || file_ext == "jpeg") {
            let conn = db.lock();
            let written = write_species_xmp_jpeg(
                new_abs,
                &new_sp,
                old_sp.as_ref(),
                country.as_deref(),
                region.as_deref(),
                place_note.as_deref(),
                lat,
                lon,
                &conn,
            );
            if let Err(e) = written {
                eprintln!("atlas: xmp not updated for {}: {e}", new_abs.display());
                xmp_failed = true;
            } else if let Ok(meta) = fs::metadata(new_abs) {
                conn.execute("UPDATE artwork SET file_size = ?1 WHERE id = ?2", params![meta.len() as i64, artwork_id])
                    .map_err(|e| e.to_string())?;
            }
        }
    }

    let artwork = get_artwork(db, artwork_id)?.ok_or("artwork missing after update")?;
    Ok(ReassignResult { artwork, xmp_failed })
}

pub fn update_artwork_meta(db: &AtlasDb, u: ArtworkMetaUpdate) -> Result<ArtworkItem, String> {
    {
        let conn = db.lock();
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE artwork SET is_flying = ?1, rating = ?2, caption = ?3, place_note = ?4, country = ?5, region = ?6
             WHERE id = ?7",
            params![
                i64::from(u.is_flying),
                u.rating.clamp(0, 5),
                u.caption,
                u.place_note,
                u.country,
                u.region,
                u.id
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM artwork_tag WHERE artwork_id = ?1", [u.id]).map_err(|e| e.to_string())?;
        for t in &u.tags {
            let tag = t.trim();
            if !tag.is_empty() {
                tx.execute("INSERT OR IGNORE INTO artwork_tag(artwork_id, tag) VALUES (?1, ?2)", params![u.id, tag])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
    }
    get_artwork(db, u.id)?.ok_or_else(|| format!("artwork {} not found", u.id))
}

pub fn set_species_cover(db: &AtlasDb, class_id: i64, artwork_id: i64) -> Result<(), String> {
    let conn = db.lock();
    conn.execute(
        "INSERT INTO species_cover(class_id, artwork_id) VALUES (?1, ?2)
         ON CONFLICT(class_id) DO UPDATE SET artwork_id = excluded.artwork_id",
        params![class_id, artwork_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// 先移文件、后删记录：文件移不走时记录还在，用户可以再试。
/// The file goes first, then the record, so a file that cannot be trashed keeps its record.
pub fn delete_artwork(db: &AtlasDb, artwork_id: i64, trash_file: bool) -> Result<(), String> {
    let (cfg, file_rel) = {
        let conn = db.lock();
        let rel: Option<String> = conn
            .query_row("SELECT file_rel FROM artwork WHERE id = ?1", [artwork_id], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        (load_config(&conn), rel)
    };
    if trash_file
        && let (Some(root), Some(rel)) = (cfg.archive_root.as_deref(), file_rel.as_deref())
    {
        let abs = Path::new(root).join(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
        if abs.is_file() {
            recycle(&abs).map_err(|e| trash_failed(&abs, &e))?;
        }
    }
    db.lock().execute("DELETE FROM artwork WHERE id = ?1", [artwork_id]).map_err(|e| e.to_string())?;
    // 删掉的编号会给新照片用，开场照片不能跟过去 / Ids are reused, and the opening must not follow one to another photo.
    if super::opening::opening_photo(db) == Some(artwork_id) {
        super::opening::set_opening_photo(db, None)?;
    }
    Ok(())
}

fn load_tags(conn: &Connection, artwork_id: i64) -> Vec<String> {
    let Ok(mut st) = conn.prepare("SELECT tag FROM artwork_tag WHERE artwork_id = ?1 ORDER BY tag") else {
        return Vec::new();
    };
    st.query_map([artwork_id], |r| r.get::<_, String>(0))
        .map(|it| it.flatten().collect())
        .unwrap_or_default()
}

pub fn resolve_artwork_path(cfg: &AtlasConfig, file_rel: &str) -> Option<String> {
    let root = cfg.archive_root.as_deref()?;
    let p = Path::new(root).join(file_rel.replace('/', std::path::MAIN_SEPARATOR_STR));
    p.is_file().then(|| p.to_string_lossy().into_owned())
}

fn row_to_artwork(conn: &Connection, cfg: &AtlasConfig, r: &rusqlite::Row<'_>) -> rusqlite::Result<ArtworkItem> {
    let id: i64 = r.get(0)?;
    let file_rel: String = r.get(1)?;
    let class_id: i64 = r.get(7)?;
    let cover_id: Option<i64> = r.get(22)?;
    Ok(ArtworkItem {
        id,
        abs_path: resolve_artwork_path(cfg, &file_rel),
        file_rel,
        orig_filename: r.get(2)?,
        file_ext: r.get(3)?,
        file_size: r.get(4)?,
        width: r.get(5)?,
        height: r.get(6)?,
        class_id,
        species: species(conn, class_id),
        shot_at: r.get(8)?,
        archived_at: r.get(9)?,
        lat: r.get(10)?,
        lon: r.get(11)?,
        country: r.get(12)?,
        region: r.get(13)?,
        place_note: r.get(14)?,
        camera: r.get(15)?,
        lens: r.get(16)?,
        focal_mm: r.get(17)?,
        aperture: r.get(18)?,
        shutter: r.get(19)?,
        iso: r.get(20)?,
        is_flying: r.get::<_, i64>(21)? != 0,
        rating: r.get(23)?,
        caption: r.get(24)?,
        tags: load_tags(conn, id),
        is_cover: cover_id == Some(id),
    })
}

pub fn get_artwork(db: &AtlasDb, artwork_id: i64) -> Result<Option<ArtworkItem>, String> {
    let conn = db.lock();
    let cfg = load_config(&conn);
    conn.query_row(
        "SELECT a.id, a.file_rel, a.orig_filename, a.file_ext, a.file_size, a.width, a.height,
                a.class_id, a.shot_at, a.archived_at, a.lat, a.lon, a.country, a.region, a.place_note,
                a.camera, a.lens, a.focal_mm, a.aperture, a.shutter, a.iso, a.is_flying,
                sc.artwork_id, a.rating, a.caption
         FROM artwork a
         LEFT JOIN species_cover sc ON sc.class_id = a.class_id
         WHERE a.id = ?1",
        [artwork_id],
        |r| row_to_artwork(&conn, &cfg, r),
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn list_artworks(db: &AtlasDb, f: &ArtworkFilter) -> Result<Vec<ArtworkItem>, String> {
    let conn = db.lock();
    let cfg = load_config(&conn);
    let mut sql = String::from(
        "SELECT a.id, a.file_rel, a.orig_filename, a.file_ext, a.file_size, a.width, a.height,
                a.class_id, a.shot_at, a.archived_at, a.lat, a.lon, a.country, a.region, a.place_note,
                a.camera, a.lens, a.focal_mm, a.aperture, a.shutter, a.iso, a.is_flying,
                sc.artwork_id, a.rating, a.caption
         FROM artwork a
         LEFT JOIN species_cover sc ON sc.class_id = a.class_id
         LEFT JOIN ref.species s ON s.class_id = a.class_id
         WHERE 1=1",
    );
    let mut dyn_params: Vec<rusqlite::types::Value> = Vec::new();

    if let Some(cid) = f.class_id {
        dyn_params.push(cid.into());
        sql.push_str(&format!(" AND a.class_id = ?{}", dyn_params.len()));
    }
    if let Some(c) = f.country.as_deref().filter(|s| !s.is_empty()) {
        dyn_params.push(c.to_string().into());
        sql.push_str(&format!(" AND a.country = ?{}", dyn_params.len()));
    }
    if let Some(r) = f.region.as_deref().filter(|s| !s.is_empty()) {
        dyn_params.push(r.to_string().into());
        sql.push_str(&format!(" AND a.region = ?{}", dyn_params.len()));
    }
    if let Some(y) = f.year.as_deref().filter(|s| !s.is_empty()) {
        dyn_params.push(y.to_string().into());
        sql.push_str(&format!(" AND substr(COALESCE(a.shot_at, a.archived_at), 1, 4) = ?{}", dyn_params.len()));
    }
    if let Some(l) = f.lens.as_deref().filter(|s| !s.is_empty()) {
        dyn_params.push(l.to_string().into());
        sql.push_str(&format!(" AND a.lens = ?{}", dyn_params.len()));
    }
    if f.flying_only == Some(true) {
        sql.push_str(" AND a.is_flying = 1");
    }
    match f.quality_tier.as_deref() {
        Some("hd") => {
            sql.push_str(
                " AND a.width IS NOT NULL AND a.height IS NOT NULL AND (a.width * a.height) >= 12000000 AND MAX(a.width, a.height) >= 4000",
            );
        }
        Some("print") => {
            sql.push_str(
                " AND a.width IS NOT NULL AND a.height IS NOT NULL AND (a.width * a.height) >= 6000000 AND MAX(a.width, a.height) >= 3000",
            );
        }
        Some("web_only") => {
            sql.push_str(
                " AND a.width IS NOT NULL AND a.height IS NOT NULL AND ((a.width * a.height) < 6000000 OR MAX(a.width, a.height) < 3000)",
            );
        }
        _ => {}
    }
    if let Some(tag) = f.tag.as_deref().filter(|s| !s.is_empty()) {
        dyn_params.push(tag.to_string().into());
        sql.push_str(&format!(
            " AND EXISTS(SELECT 1 FROM artwork_tag t WHERE t.artwork_id = a.id AND t.tag = ?{})",
            dyn_params.len()
        ));
    }
    if let Some(q) = f.query.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let like = format!("%{q}%");
        dyn_params.push(like.into());
        let p = dyn_params.len();
        sql.push_str(&format!(
            " AND (s.en LIKE ?{p} OR COALESCE(s.zh,'') LIKE ?{p} OR COALESCE(s.zh_tw,'') LIKE ?{p}
                   OR COALESCE(s.pinyin,'') LIKE ?{p} OR COALESCE(s.sci,'') LIKE ?{p}
                   OR COALESCE(a.place_note,'') LIKE ?{p} OR COALESCE(a.caption,'') LIKE ?{p})"
        ));
    }
    sql.push_str(" ORDER BY COALESCE(a.shot_at, a.archived_at) DESC, a.id DESC");

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(dyn_params), |r| row_to_artwork(&conn, &cfg, r))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn portfolio_facets(db: &AtlasDb) -> Result<PortfolioFacets, String> {
    let conn = db.lock();
    let years: Vec<String> = conn
        .prepare("SELECT DISTINCT substr(COALESCE(shot_at, archived_at), 1, 4) AS y FROM artwork WHERE y IS NOT NULL ORDER BY y DESC")
        .map_err(|e| e.to_string())?
        .query_map([], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    let lenses: Vec<String> = conn
        .prepare("SELECT DISTINCT lens FROM artwork WHERE lens IS NOT NULL AND trim(lens) <> '' ORDER BY lens")
        .map_err(|e| e.to_string())?
        .query_map([], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    let tags: Vec<String> = conn
        .prepare("SELECT DISTINCT tag FROM artwork_tag ORDER BY tag")
        .map_err(|e| e.to_string())?
        .query_map([], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    let total_artworks: usize = conn
        .query_row("SELECT COUNT(*) FROM artwork", [], |r| r.get::<_, i64>(0))
        .unwrap_or(0) as usize;
    let total_mastered_species: usize = conn
        .query_row("SELECT COUNT(DISTINCT class_id) FROM artwork", [], |r| r.get::<_, i64>(0))
        .unwrap_or(0) as usize;
    let total_record_only_species: usize = conn
        .query_row(
            "SELECT COUNT(DISTINCT class_id) FROM field_record
             WHERE class_id NOT IN (SELECT DISTINCT class_id FROM artwork)",
            [],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0) as usize;

    Ok(PortfolioFacets { years, lenses, tags, total_artworks, total_mastered_species, total_record_only_species })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    fn make_valid_jpeg(path: &Path) {
        let mut comp = turbojpeg::Compressor::new().unwrap();
        let px = vec![120u8; 32 * 32 * 3];
        let img = turbojpeg::Image { pixels: px.as_slice(), width: 32, pitch: 32 * 3, height: 32, format: turbojpeg::PixelFormat::RGB };
        let jpg = comp.compress_to_vec(img).unwrap();
        fs::write(path, jpg).unwrap();
    }

    #[test]
    fn copy_archive_writes_utf8_xmp_and_reassign_relocates() {
        let dir = TempDir::new("atlas-archive");
        let inbox = dir.path().join("inbox");
        let archive = dir.path().join("archive");
        fs::create_dir_all(&inbox).unwrap();
        fs::create_dir_all(&archive).unwrap();

        let src = inbox.join("DSC0001.jpg");
        make_valid_jpeg(&src);

        let db = AtlasDb::open_test(dir.path().join("rec"));
        {
            let conn = db.lock();
            let mut cfg = load_config(&conn);
            cfg.archive_root = Some(archive.to_string_lossy().into_owned());
            cfg.inbox_dir = Some(inbox.to_string_lossy().into_owned());
            cfg.folder_template = FolderTemplate::Species;
            cfg.ingest_mode = IngestMode::Copy;
            cfg.write_xmp = true;
            super::super::db::save_config(&conn, &cfg).unwrap();
        }

        let res = commit_ingest(
            &db,
            vec![CommitItem {
                source_path: src.to_string_lossy().into_owned(),
                class_id: 102,
                shot_at: Some("2026-10-26T08:00:00".into()),
                subsec_original: Some("25".into()),
                dhash: Some("0123456789abcdef".into()),
                replace_artwork_id: None,
                replaces_class_id: None,
                lat: Some(-37.81),
                lon: Some(144.96),
                country: Some("AU".into()),
                region: Some("AU-VIC".into()),
                place_note: Some("Melbourne".into()),
                camera: Some("NIKON Z 8".into()),
                lens: Some("Z 600mm f/6.3".into()),
                focal_mm: Some(600.0),
                aperture: Some("f/6.3".into()),
                shutter: Some("1/2000s".into()),
                iso: Some(800),
                width: Some(2048),
                height: Some(1365),
                is_flying: true,
                rating: 5,
                caption: Some("飞版笑翠鸟".into()),
                tags: vec!["飞版".into()],
            }],
        )
        .unwrap();

        assert_eq!(res.archived, 1);
        assert_eq!(res.new_species, 1);
        // Copy mode leaves original untouched.
        assert!(src.is_file());

        let list = list_artworks(&db, &ArtworkFilter::default()).unwrap();
        assert_eq!(list.len(), 1);
        assert!(list[0].file_rel.starts_with("笑翠鸟_Laughing Kookaburra/2026-10-26_DSC0001.jpg"));
        let archived_path = PathBuf::from(list[0].abs_path.as_ref().unwrap());
        assert!(archived_path.is_file());

        // Quality filter: 2048x1365 is web_only (<6MP), not hd.
        assert_eq!(
            list_artworks(&db, &ArtworkFilter { quality_tier: Some("web_only".into()), ..Default::default() })
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            list_artworks(&db, &ArtworkFilter { quality_tier: Some("hd".into()), ..Default::default() })
                .unwrap()
                .len(),
            0
        );

        // Upgrade same artwork to HD (6000x4000): preserves id, rating, caption & tags.
        let src_hd = inbox.join("DSC0001_HD.jpg");
        let mut comp = turbojpeg::Compressor::new().unwrap();
        let px_hd = vec![180u8; 48 * 32 * 3];
        let img_hd = turbojpeg::Image { pixels: px_hd.as_slice(), width: 48, pitch: 48 * 3, height: 32, format: turbojpeg::PixelFormat::RGB };
        fs::write(&src_hd, comp.compress_to_vec(img_hd).unwrap()).unwrap();
        let up = commit_ingest(
            &db,
            vec![CommitItem {
                source_path: src_hd.to_string_lossy().into_owned(),
                class_id: 102,
                shot_at: Some("2026-10-26T08:00:00".into()),
                subsec_original: Some("25".into()),
                dhash: Some("0123456789abcdef".into()),
                replace_artwork_id: Some(list[0].id),
                replaces_class_id: None,
                lat: None,
                lon: None,
                country: None,
                region: None,
                place_note: None,
                camera: Some("NIKON Z 8".into()),
                lens: Some("Z 600mm f/6.3".into()),
                focal_mm: Some(600.0),
                aperture: Some("f/6.3".into()),
                shutter: Some("1/2000s".into()),
                iso: Some(800),
                width: Some(6000),
                height: Some(4000),
                is_flying: false,
                rating: 0,
                caption: None,
                tags: vec![],
            }],
        )
        .unwrap();
        assert_eq!(up.upgraded_resolution, 1);
        assert_eq!(up.archived, 0);
        let upgraded = get_artwork(&db, list[0].id).unwrap().unwrap();
        assert_eq!(upgraded.width, Some(6000));
        assert_eq!(upgraded.height, Some(4000));
        assert_eq!(upgraded.rating, 5);
        assert_eq!(upgraded.caption.as_deref(), Some("飞版笑翠鸟"));
        assert_eq!(upgraded.tags, vec!["飞版"]);
        assert_eq!(
            list_artworks(&db, &ArtworkFilter { quality_tier: Some("hd".into()), ..Default::default() })
                .unwrap()
                .len(),
            1
        );
        let archived_path = PathBuf::from(upgraded.abs_path.as_ref().unwrap());
        assert!(archived_path.is_file());

        // Read back embedded UTF-8 XMP to verify Chinese text survived cleanly.
        let bytes = fs::read(&archived_path).unwrap();
        let pkt = bv_xmp::jpeg_xmp_packet(&mut Cursor::new(&bytes)).unwrap().unwrap();
        let meta = bv_xmp::read_meta(&pkt).unwrap();
        assert_eq!(meta.title.as_deref(), Some("笑翠鸟 (Laughing Kookaburra)"));
        assert!(meta.keywords.iter().any(|k| k == "笑翠鸟"));

        // Reassign species 102 -> 103: file moves to new species folder & XMP updates.
        let moved = reassign_artwork_species(&db, list[0].id, 103).unwrap().artwork;
        assert!(moved.file_rel.starts_with("白眉翡翠_Sacred Kingfisher/"));
        assert!(!archived_path.exists());
        let new_path = PathBuf::from(moved.abs_path.as_ref().unwrap());
        assert!(new_path.is_file());
        let pkt2 = bv_xmp::jpeg_xmp_packet(&mut Cursor::new(&fs::read(&new_path).unwrap())).unwrap().unwrap();
        let meta2 = bv_xmp::read_meta(&pkt2).unwrap();
        assert_eq!(meta2.title.as_deref(), Some("白眉翡翠 (Sacred Kingfisher)"));
    }

    /// A test database with an empty archive root, and that root.
    fn archive_db(dir: &TempDir) -> (AtlasDb, PathBuf) {
        let archive = dir.path().join("archive");
        fs::create_dir_all(&archive).unwrap();
        let db = AtlasDb::open_test(dir.path().join("rec"));
        {
            let conn = db.lock();
            let mut cfg = load_config(&conn);
            cfg.archive_root = Some(archive.to_string_lossy().into_owned());
            super::super::db::save_config(&conn, &cfg).unwrap();
        }
        (db, archive)
    }

    fn item(src: &Path, class_id: i64) -> CommitItem {
        serde_json::from_value(serde_json::json!({"sourcePath": src.to_string_lossy(), "classId": class_id})).unwrap()
    }

    fn keywords(path: &str) -> Vec<String> {
        let bytes = fs::read(path).unwrap();
        let pkt = bv_xmp::jpeg_xmp_packet(&mut Cursor::new(&bytes)).unwrap().unwrap();
        bv_xmp::read_meta(&pkt).unwrap().keywords
    }

    #[test]
    fn reassign_removes_the_old_species_keywords_and_keeps_the_users() {
        let dir = TempDir::new("atlas-kw");
        let (db, _) = archive_db(&dir);
        let src = dir.path().join("a.jpg");
        make_valid_jpeg(&src);
        let mine = EditorPatch {
            keywords: Some(KeywordsPatch::Append(vec!["墨尔本".into()])),
            ..Default::default()
        };
        let packet = apply_editor_patch(None, &mine).unwrap();
        let bytes = bv_xmp::embed_in_jpeg(&fs::read(&src).unwrap(), &packet).unwrap();
        fs::write(&src, bytes).unwrap();

        commit_ingest(&db, vec![item(&src, 102)]).unwrap();
        let id = list_artworks(&db, &ArtworkFilter::default()).unwrap()[0].id;
        // 102 笑翠鸟 (翠鸟科) → 101 月斑澳蜜鸟 (吸蜜鸟科)
        let moved = reassign_artwork_species(&db, id, 101).unwrap().artwork;
        let kw = keywords(moved.abs_path.as_ref().unwrap());
        for old in ["Laughing Kookaburra", "笑翠鸟", "Dacelo novaeguineae", "翠鸟科"] {
            assert!(!kw.iter().any(|k| k == old), "{old} left in {kw:?}");
        }
        for want in ["墨尔本", "Crescent Honeyeater", "月斑澳蜜鸟", "吸蜜鸟科"] {
            assert!(kw.iter().any(|k| k == want), "{want} missing from {kw:?}");
        }
    }

    /// 核对时改了文件里原有的鸟种，归档的文件不能留着旧鸟种；原文件不动。
    /// A species changed in the review leaves no trace in the archived copy; the source is untouched.
    #[test]
    fn a_species_changed_on_import_loses_its_keywords() {
        let dir = TempDir::new("atlas-kw-import");
        let (db, _) = archive_db(&dir);
        let src = dir.path().join("a.jpg");
        make_valid_jpeg(&src);
        let labels = ["Laughing Kookaburra", "笑翠鸟", "Dacelo novaeguineae", "翠鸟科", "墨尔本"];
        let patch = EditorPatch {
            title: Some("笑翠鸟".into()),
            keywords: Some(KeywordsPatch::Append(labels.map(String::from).to_vec())),
            ..Default::default()
        };
        let packet = apply_editor_patch(None, &patch).unwrap();
        fs::write(&src, bv_xmp::embed_in_jpeg(&fs::read(&src).unwrap(), &packet).unwrap()).unwrap();
        let before = fs::read(&src).unwrap();

        let mut changed = item(&src, 101);
        changed.replaces_class_id = Some(102);
        commit_ingest(&db, vec![changed]).unwrap();

        let art = list_artworks(&db, &ArtworkFilter::default()).unwrap().remove(0);
        let mut kw = keywords(art.abs_path.as_ref().unwrap());
        kw.sort();
        let mut want = ["墨尔本", "Crescent Honeyeater", "月斑澳蜜鸟", "Phylidonyris pyrrhopterus", "吸蜜鸟科"];
        want.sort();
        assert_eq!(kw, want);
        assert_eq!(fs::read(&src).unwrap(), before);
    }

    /// Archives a low-res `a.jpg` as 102, then commits `b.jpg` as its replacement under `class_id`.
    fn replace_with(dir: &TempDir, class_id: i64) -> (AtlasDb, PathBuf, CommitResult) {
        let (db, _) = archive_db(dir);
        let low = dir.path().join("a.jpg");
        make_valid_jpeg(&low);
        commit_ingest(&db, vec![item(&low, 102)]).unwrap();
        let old = list_artworks(&db, &ArtworkFilter::default()).unwrap().remove(0);
        let high = dir.path().join("b.jpg");
        let mut bytes = fs::read(&low).unwrap();
        bytes.extend_from_slice(b"bigger export");
        fs::write(&high, bytes).unwrap();
        let mut next = item(&high, class_id);
        next.replace_artwork_id = Some(old.id);
        let res = commit_ingest(&db, vec![next]).unwrap();
        (db, PathBuf::from(old.abs_path.unwrap()), res)
    }

    #[test]
    fn replaced_file_goes_to_the_trash() {
        let dir = TempDir::new("atlas-replace");
        let (_, old_path, res) = replace_with(&dir, 102);
        assert_eq!(res.upgraded_resolution, 1);
        assert!(!old_path.exists());
        assert!(trashed_name(&old_path).is_file(), "old archived file was deleted for good");
    }

    #[test]
    fn replacement_under_another_species_is_archived_separately() {
        let dir = TempDir::new("atlas-replace-species");
        let (db, old_path, res) = replace_with(&dir, 101);
        assert_eq!((res.upgraded_resolution, res.archived), (0, 1));
        assert!(old_path.is_file());
        let mut classes: Vec<i64> =
            list_artworks(&db, &ArtworkFilter::default()).unwrap().iter().map(|a| a.class_id).collect();
        classes.sort();
        assert_eq!(classes, vec![101, 102]);
    }

    /// 归档盘不在时改鸟种必须整个拒绝，否则数据库与文件对不上。
    /// With the archive drive offline a reassign must change nothing.
    #[test]
    fn reassign_is_refused_while_the_archive_is_offline() {
        let dir = TempDir::new("atlas-offline");
        let (db, inbox) = archive_db(&dir);
        let src = inbox.join("a.jpg");
        make_valid_jpeg(&src);
        commit_ingest(&db, vec![item(&src, 102)]).unwrap();
        let before = list_artworks(&db, &ArtworkFilter::default()).unwrap().remove(0);
        fs::rename(dir.path().join("archive"), dir.path().join("unplugged")).unwrap();

        let res = reassign_artwork_species(&db, before.id, 101);

        assert_eq!(res.err().as_deref(), Some("archive_root_offline"));
        let after = get_artwork(&db, before.id).unwrap().unwrap();
        assert_eq!((after.class_id, after.file_rel), (before.class_id, before.file_rel));
    }

    /// 照片没有 GPS 时，手动选的地区也要写进归档副本。
    /// A region picked by hand is written even when the photo has no GPS.
    #[test]
    fn manual_region_is_written_without_gps() {
        let dir = TempDir::new("atlas-region");
        let (db, inbox) = archive_db(&dir);
        let src = inbox.join("a.jpg");
        make_valid_jpeg(&src);
        let mut it = item(&src, 102);
        it.country = Some("AU".into());
        it.region = Some("AU-VIC".into());
        commit_ingest(&db, vec![it]).unwrap();
        let path = list_artworks(&db, &ArtworkFilter::default()).unwrap()[0].abs_path.clone().unwrap();
        let bytes = fs::read(path).unwrap();
        let pkt = bv_xmp::jpeg_xmp_packet(&mut Cursor::new(&bytes)).unwrap().unwrap();
        for want in ["Australia", "Victoria", "CountryCode"] {
            assert!(pkt.contains(want), "{want} missing from {pkt}");
        }
    }

    /// 让数据库拒绝写入某个文件名，模拟磁盘满或数据库被占用。
    /// Makes the database refuse rows with this file name, as a full disk or a lock would.
    fn refuse(db: &AtlasDb, event: &str, orig_filename: &str) {
        db.lock()
            .execute_batch(&format!(
                "CREATE TRIGGER refuse BEFORE {event} ON artwork WHEN NEW.orig_filename = '{orig_filename}'
                 BEGIN SELECT RAISE(ABORT, 'refused'); END;"
            ))
            .unwrap();
    }

    /// 归档目录里的所有文件名 / Every file name below the archive root.
    fn files_in(root: &Path) -> Vec<String> {
        let mut names: Vec<String> = walkdir::WalkDir::new(root)
            .into_iter()
            .flatten()
            .filter(|e| e.file_type().is_file())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn jpeg_with(path: &Path, extra: &[u8]) {
        make_valid_jpeg(path);
        let mut bytes = fs::read(path).unwrap();
        bytes.extend_from_slice(extra);
        fs::write(path, bytes).unwrap();
    }

    fn set_move_mode(db: &AtlasDb) {
        let conn = db.lock();
        let mut cfg = load_config(&conn);
        cfg.ingest_mode = IngestMode::Move;
        super::super::db::save_config(&conn, &cfg).unwrap();
    }

    /// 占住废纸篓里的位置，让移入废纸篓失败 / Blocks the trash name so that recycling fails.
    fn block_trash(path: &Path) {
        let blocked = trashed_name(path);
        fs::create_dir_all(&blocked).unwrap();
        fs::write(blocked.join("x"), b"x").unwrap();
    }

    #[test]
    fn one_refused_photo_leaves_no_copy_and_the_rest_are_archived() {
        let dir = TempDir::new("atlas-batch");
        let (db, archive) = archive_db(&dir);
        let (a, b) = (dir.path().join("a.jpg"), dir.path().join("b.jpg"));
        jpeg_with(&a, b"a");
        jpeg_with(&b, b"b");
        refuse(&db, "INSERT", "a.jpg");

        let res = commit_ingest(&db, vec![item(&a, 102), item(&b, 102)]).unwrap();

        assert_eq!((res.archived, res.errors.len()), (1, 1), "{:?}", res.errors);
        assert_eq!(files_in(&archive), ["b.jpg"]);
    }

    #[test]
    fn a_refused_replacement_keeps_the_old_artwork() {
        let dir = TempDir::new("atlas-replace-refused");
        let (db, archive) = archive_db(&dir);
        let (a, b) = (dir.path().join("a.jpg"), dir.path().join("b.jpg"));
        jpeg_with(&a, b"a");
        jpeg_with(&b, b"b");
        commit_ingest(&db, vec![item(&a, 102)]).unwrap();
        let old = list_artworks(&db, &ArtworkFilter::default()).unwrap().remove(0);
        refuse(&db, "UPDATE", "b.jpg");
        let mut next = item(&b, 102);
        next.replace_artwork_id = Some(old.id);

        let res = commit_ingest(&db, vec![next]).unwrap();

        assert_eq!((res.upgraded_resolution, res.errors.len()), (0, 1));
        assert_eq!(files_in(&archive), ["a.jpg"]);
        assert_eq!(get_artwork(&db, old.id).unwrap().unwrap().file_rel, old.file_rel);
    }

    /// 旧图没有地点，高清版带着用户选的地点入库时要记下来；没填的保持原样。
    /// Place details that come with the sharper copy are recorded; blanks keep the old ones.
    #[test]
    fn a_replacement_brings_its_place_and_keeps_what_it_lacks() {
        let dir = TempDir::new("atlas-replace-place");
        let (db, _) = archive_db(&dir);
        let paths = ["a", "b", "c"].map(|n| dir.path().join(format!("{n}.jpg")));
        for p in &paths {
            jpeg_with(p, p.to_string_lossy().as_bytes());
        }
        commit_ingest(&db, vec![item(&paths[0], 102)]).unwrap();
        let id = list_artworks(&db, &ArtworkFilter::default()).unwrap()[0].id;

        let mut placed = item(&paths[1], 102);
        placed.replace_artwork_id = Some(id);
        (placed.lat, placed.lon) = (Some(-37.8), Some(145.0));
        (placed.country, placed.region) = (Some("AU".into()), Some("AU-VIC".into()));
        placed.place_note = Some("墨尔本".into());
        placed.is_flying = true;
        placed.tags = vec!["飞版".into()];
        commit_ingest(&db, vec![placed]).unwrap();
        let mut blank = item(&paths[2], 102);
        blank.replace_artwork_id = Some(id);
        assert_eq!(commit_ingest(&db, vec![blank]).unwrap().upgraded_resolution, 1);

        let a = get_artwork(&db, id).unwrap().unwrap();
        assert_eq!((a.lat, a.lon), (Some(-37.8), Some(145.0)));
        assert_eq!((a.country.as_deref(), a.region.as_deref()), (Some("AU"), Some("AU-VIC")));
        assert_eq!(a.place_note.as_deref(), Some("墨尔本"));
        assert!(a.is_flying);
        assert_eq!(a.tags, ["飞版"]);
    }

    /// 新图只到国家时，不能留下旧国家的省州 / A country on its own must not keep the old one's state.
    #[test]
    fn a_replacement_never_mixes_two_places() {
        let dir = TempDir::new("atlas-replace-mix");
        let (db, _) = archive_db(&dir);
        let (a, b) = (dir.path().join("a.jpg"), dir.path().join("b.jpg"));
        jpeg_with(&a, b"a");
        jpeg_with(&b, b"b");
        let mut first = item(&a, 102);
        (first.country, first.region) = (Some("AU".into()), Some("AU-VIC".into()));
        commit_ingest(&db, vec![first]).unwrap();
        let id = list_artworks(&db, &ArtworkFilter::default()).unwrap()[0].id;
        let mut next = item(&b, 102);
        next.replace_artwork_id = Some(id);
        next.country = Some("NZ".into());
        commit_ingest(&db, vec![next]).unwrap();
        let got = get_artwork(&db, id).unwrap().unwrap();
        assert_eq!((got.country.as_deref(), got.region), (Some("NZ"), None));
    }

    /// 归档文件被用户在访达里删掉后，它的名字仍被记录占着。
    /// A record keeps its file name even after the user deleted the file.
    #[test]
    fn a_name_still_on_record_is_not_reused() {
        let dir = TempDir::new("atlas-name");
        let (db, _) = archive_db(&dir);
        let src = dir.path().join("a.jpg");
        jpeg_with(&src, b"first");
        commit_ingest(&db, vec![item(&src, 102)]).unwrap();
        let first = list_artworks(&db, &ArtworkFilter::default()).unwrap().remove(0);
        fs::remove_file(first.abs_path.unwrap()).unwrap();
        jpeg_with(&src, b"second");

        let res = commit_ingest(&db, vec![item(&src, 102)]).unwrap();

        assert_eq!((res.archived, res.errors.len()), (1, 0), "{:?}", res.errors);
        assert_eq!(list_artworks(&db, &ArtworkFilter::default()).unwrap().len(), 2);
    }

    #[test]
    fn choosing_the_same_species_again_changes_nothing() {
        let dir = TempDir::new("atlas-same-species");
        let (db, archive) = archive_db(&dir);
        let src = dir.path().join("a.jpg");
        make_valid_jpeg(&src);
        commit_ingest(&db, vec![item(&src, 102)]).unwrap();
        let before = list_artworks(&db, &ArtworkFilter::default()).unwrap().remove(0);

        reassign_artwork_species(&db, before.id, 102).unwrap();

        assert_eq!(files_in(&archive), ["a.jpg"]);
        assert_eq!(get_artwork(&db, before.id).unwrap().unwrap().file_rel, before.file_rel);
    }

    #[test]
    fn a_refused_reassign_puts_the_file_back_unchanged() {
        let dir = TempDir::new("atlas-reassign-refused");
        let (db, archive) = archive_db(&dir);
        let src = dir.path().join("a.jpg");
        make_valid_jpeg(&src);
        commit_ingest(&db, vec![item(&src, 102)]).unwrap();
        let before = list_artworks(&db, &ArtworkFilter::default()).unwrap().remove(0);
        let path = PathBuf::from(before.abs_path.clone().unwrap());
        let bytes = fs::read(&path).unwrap();
        refuse(&db, "UPDATE", "a.jpg");

        assert!(reassign_artwork_species(&db, before.id, 101).is_err());

        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(files_in(&archive), ["a.jpg"]);
        let after = get_artwork(&db, before.id).unwrap().unwrap();
        assert_eq!((after.class_id, after.file_rel), (102, before.file_rel));
    }

    #[test]
    fn an_original_that_cannot_be_trashed_is_reported() {
        let dir = TempDir::new("atlas-move-trash");
        let (db, _) = archive_db(&dir);
        set_move_mode(&db);
        let src = dir.path().join("a.jpg");
        make_valid_jpeg(&src);
        block_trash(&src);

        let res = commit_ingest(&db, vec![item(&src, 102)]).unwrap();

        assert_eq!((res.archived, res.errors.len()), (1, 1), "{:?}", res.errors);
        assert!(src.is_file());
    }

    #[test]
    fn removing_an_artwork_keeps_the_record_when_its_file_cannot_be_trashed() {
        let dir = TempDir::new("atlas-remove-trash");
        let (db, _) = archive_db(&dir);
        let src = dir.path().join("a.jpg");
        make_valid_jpeg(&src);
        commit_ingest(&db, vec![item(&src, 102)]).unwrap();
        let art = list_artworks(&db, &ArtworkFilter::default()).unwrap().remove(0);
        block_trash(Path::new(art.abs_path.as_ref().unwrap()));

        assert!(delete_artwork(&db, art.id, true).is_err());
        assert!(get_artwork(&db, art.id).unwrap().is_some());
    }

    #[test]
    fn sanitize_handles_windows_illegal_chars() {
        assert_eq!(sanitize_segment("a:b/c*d?e\"f<g>h|i."), "a_b_c_d_e_f_g_h_i");
        assert_eq!(sanitize_segment("CON"), "_CON");
    }
}
