//! Apple Photos import backend (macOS `Photos.app` via `osascript`).
//!
//! Pure batching, argv construction, structured response parsing and error
//! classification compile on every platform so Windows CI runs all unit tests.
//! Actual `osascript` execution is gated on `#[cfg(target_os = "macos")]`.
//!
//! Every user-supplied value (album name, file paths, titles, descriptions,
//! keywords) is passed through separate `.arg()` values — never interpolated
//! into AppleScript source.

use std::collections::HashSet;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

use crate::brand::PHOTOS_IMPORT_FOLDER as IMPORT_FOLDER_NAME;

const DEFAULT_BATCH_SIZE: usize = 100;
const DEFAULT_MAX_ARG_BYTES: usize = 256 * 1024;
const MAX_AUTO_REPAIR_PASSES: usize = 2;
#[cfg(target_os = "macos")]
const CANCEL_GRACE_MS: u64 = 5_000;

pub const MASK_TITLE: u8 = 1;
pub const MASK_DESCRIPTION: u8 = 2;
pub const MASK_KEYWORDS: u8 = 4;
const MASK_ALL: u8 = MASK_TITLE | MASK_DESCRIPTION | MASK_KEYWORDS;

const APPLE_PHOTOS_SCRIPT: &str = r#"
on joinLines(outputLines)
    set previousDelimiters to AppleScript's text item delimiters
    set AppleScript's text item delimiters to linefeed
    set outputText to outputLines as text
    set AppleScript's text item delimiters to previousDelimiters
    return outputText
end joinLines

on applyMetadata(targetItem, candidateRecord, requestedMask)
    tell application "/System/Applications/Photos.app"
        set successfulMask to 0
        set failedMask to 0

        if requestedMask mod 2 is 1 then
            try
                set name of targetItem to item 6 of candidateRecord
                set successfulMask to successfulMask + 1
            on error
                set failedMask to failedMask + 1
            end try
        end if

        if (requestedMask div 2) mod 2 is 1 then
            try
                set description of targetItem to item 7 of candidateRecord
                set successfulMask to successfulMask + 2
            on error
                set failedMask to failedMask + 2
            end try
        end if

        if (requestedMask div 4) mod 2 is 1 then
            try
                set metadataKeywords to item 8 of candidateRecord
                set mergedKeywords to keywords of targetItem
                if mergedKeywords is missing value then set mergedKeywords to {}
                repeat with metadataKeyword in metadataKeywords
                    set keywordExists to false
                    repeat with existingKeyword in mergedKeywords
                        ignoring case
                            if (existingKeyword as text) is (metadataKeyword as text) then
                                set keywordExists to true
                                exit repeat
                            end if
                        end ignoring
                    end repeat
                    if keywordExists is false then
                        set end of mergedKeywords to metadataKeyword as text
                    end if
                end repeat
                set keywords of targetItem to mergedKeywords
                set successfulMask to successfulMask + 4
            on error
                set failedMask to failedMask + 4
            end try
        end if

    end tell
    return {successfulMask, failedMask}
end applyMetadata

on run argv
    if (count of argv) < 2 then error "Missing operation or candidate count"
    set operationName to item 1 of argv

    if operationName is "import" then
        if (count of argv) < 6 then error "Missing folder name, album name, duplicate flag, candidate count, or import files"
        set targetFolderName to item 2 of argv
        set targetAlbumName to item 3 of argv
        set skipCheckFlag to (item 4 of argv) is "true"
        set candidateCount to (item 5 of argv) as integer
        set argumentIndex to 6
    else if operationName is "repair" then
        set candidateCount to (item 2 of argv) as integer
        set argumentIndex to 3
    else
        error "Unsupported Apple Photos operation"
    end if

    set sourceFiles to {}
    set candidateRecords to {}

    repeat candidateCount times
        set candidateIndex to (item argumentIndex of argv) as integer
        set sourceReference to item (argumentIndex + 1) of argv
        set expectedFilename to item (argumentIndex + 2) of argv
        set expectedSize to (item (argumentIndex + 3) of argv) as integer
        set metadataMask to (item (argumentIndex + 4) of argv) as integer
        set metadataTitle to item (argumentIndex + 5) of argv
        set metadataDescription to item (argumentIndex + 6) of argv
        set keywordCount to (item (argumentIndex + 7) of argv) as integer
        set metadataKeywords to {}
        repeat with keywordOffset from 1 to keywordCount
            set end of metadataKeywords to item (argumentIndex + 7 + keywordOffset) of argv
        end repeat

        if operationName is "import" then set end of sourceFiles to POSIX file sourceReference
        set end of candidateRecords to {candidateIndex, sourceReference, expectedFilename, expectedSize, metadataMask, metadataTitle, metadataDescription, metadataKeywords, false}
        set argumentIndex to argumentIndex + 8 + keywordCount
    end repeat

    tell application "/System/Applications/Photos.app"
        if operationName is "repair" then
            set outputLines to {"REPAIR" & tab & (candidateCount as text)}
            repeat with candidateRecord in candidateRecords
                set candidateIndex to item 1 of candidateRecord
                set mediaItemID to item 2 of candidateRecord
                set requestedMask to item 5 of candidateRecord
                try
                    set targetItem to media item id mediaItemID
                    set maskResult to my applyMetadata(targetItem, candidateRecord, requestedMask)
                    set end of outputLines to "ITEM" & tab & (candidateIndex as text) & tab & mediaItemID & tab & ((item 1 of maskResult) as text) & tab & ((item 2 of maskResult) as text)
                on error
                    set end of outputLines to "ITEM" & tab & (candidateIndex as text) & tab & mediaItemID & tab & "0" & tab & (requestedMask as text)
                end try
            end repeat
            return my joinLines(outputLines)
        else
            activate
            if exists folder targetFolderName then
                set targetFolder to folder targetFolderName
            else
                set targetFolder to make new folder named targetFolderName
            end if

            set matchingAlbums to every album of targetFolder whose name is targetAlbumName
            if (count of matchingAlbums) > 0 then
                set targetAlbum to item 1 of matchingAlbums
            else
                set targetAlbum to make new album named targetAlbumName at targetFolder
            end if

            if skipCheckFlag then
                set importedItems to import sourceFiles into targetAlbum skip check duplicates true
            else
                set importedItems to import sourceFiles into targetAlbum skip check duplicates false
            end if
            set outputLines to {"IMPORT" & tab & ((count of importedItems) as text)}

            repeat with importedItem in importedItems
                set matchingCandidate to missing value
                set importedFilename to filename of importedItem
                set importedSize to (size of importedItem) as integer

                repeat with candidateRecord in candidateRecords
                    if (item 9 of candidateRecord) is false then
                        if (item 3 of candidateRecord) is importedFilename and (item 4 of candidateRecord) is importedSize then
                            set matchingCandidate to candidateRecord
                            exit repeat
                        end if
                    end if
                end repeat

                if matchingCandidate is missing value and candidateCount is 1 and (count of importedItems) is 1 then
                    set matchingCandidate to item 1 of candidateRecords
                end if

                set mediaItemID to id of importedItem as text
                if matchingCandidate is missing value then
                    set end of outputLines to "ITEM" & tab & "-1" & tab & mediaItemID & tab & "0" & tab & "0"
                else
                    set item 9 of candidateRecord to true
                    set requestedMask to item 5 of candidateRecord
                    set maskResult to my applyMetadata(importedItem, matchingCandidate, requestedMask)
                    set end of outputLines to "ITEM" & tab & ((item 1 of matchingCandidate) as text) & tab & mediaItemID & tab & ((item 1 of maskResult) as text) & tab & ((item 2 of maskResult) as text)
                end if
            end repeat

            return my joinLines(outputLines)
        end if
    end tell
end run
"#;

#[derive(Default)]
pub struct ApplePhotosState {
    busy: AtomicBool,
    cancel: AtomicBool,
}

struct BusyGuard(Arc<ApplePhotosState>);

impl Drop for BusyGuard {
    fn drop(&mut self) {
        self.0.busy.store(false, Ordering::Release);
    }
}

impl ApplePhotosState {
    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::Release);
    }

    fn acquire(self: &Arc<Self>) -> Result<BusyGuard, String> {
        if self
            .busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Err("busy".into());
        }
        self.cancel.store(false, Ordering::Release);
        Ok(BusyGuard(Arc::clone(self)))
    }
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApplePhotosCandidate {
    pub path: String,
    pub title: Option<String>,
    pub description: Option<String>,
    #[serde(default)]
    pub keywords: Vec<String>,
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApplePhotosRepairTarget {
    pub candidate_index: usize,
    pub photos_id: String,
    pub failed_mask: u8,
    pub title: Option<String>,
    pub description: Option<String>,
    #[serde(default)]
    pub keywords: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ApplePhotosProgress {
    pub phase: String,
    pub batch_index: usize,
    pub batch_total: usize,
    pub imported: usize,
    pub failed: usize,
    pub metadata_failed: usize,
    pub total: usize,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ApplePhotosResult {
    pub album_name: String,
    pub imported: usize,
    pub skipped: usize,
    pub failed: usize,
    pub metadata_ok: usize,
    pub metadata_failed: usize,
    pub cancelled: bool,
    pub permission_denied: bool,
    pub retryable_targets: Vec<ApplePhotosRepairTarget>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelperItemResult {
    pub candidate_index: i64,
    pub photos_id: String,
    pub successful_mask: u8,
    pub failed_mask: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelperResponse {
    pub operation: String,
    pub reported_count: usize,
    pub items: Vec<HelperItemResult>,
}

/// Strips control characters and collapses whitespace in an album name.
pub fn sanitize_album_name(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Bitmask of non-empty metadata fields to write to Photos.
pub fn metadata_mask(title: Option<&str>, description: Option<&str>, keywords: &[String]) -> u8 {
    let mut mask = 0u8;
    if title.is_some_and(|s| !s.trim().is_empty()) {
        mask |= MASK_TITLE;
    }
    if description.is_some_and(|s| !s.trim().is_empty()) {
        mask |= MASK_DESCRIPTION;
    }
    if keywords.iter().any(|k| !k.trim().is_empty()) {
        mask |= MASK_KEYWORDS;
    }
    mask
}

/// True when `osascript` stderr indicates macOS TCC Automation permission was denied (`-1743`).
pub fn is_automation_permission_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("-1743")
        || lower.contains("not authorized to send apple events")
        || lower.contains("erraeeventnotpermitted")
        || lower.contains("未经授权")
}

/// Parses structured tab-separated lines emitted by `APPLE_PHOTOS_SCRIPT`.
pub fn parse_helper_response(stdout: &str) -> Result<HelperResponse, String> {
    let lines: Vec<&str> = stdout.lines().filter(|l| !l.trim().is_empty()).collect();
    if lines.is_empty() {
        return Err("Apple Photos helper produced an empty response".into());
    }
    let header: Vec<&str> = lines[0].split('\t').collect();
    if header.len() != 2 || !matches!(header[0], "IMPORT" | "REPAIR") {
        return Err(format!("Invalid Apple Photos response header: {}", lines[0]));
    }
    let reported_count: usize = header[1]
        .trim()
        .parse()
        .map_err(|_| format!("Invalid Apple Photos response count: {}", header[1]))?;
    let mut items = Vec::with_capacity(lines.len().saturating_sub(1));
    for line in &lines[1..] {
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.len() != 5 || fields[0] != "ITEM" {
            return Err(format!("Invalid Apple Photos item line: {line}"));
        }
        let candidate_index: i64 = fields[1]
            .trim()
            .parse()
            .map_err(|_| format!("Invalid candidate index: {}", fields[1]))?;
        let successful_mask: u8 = fields[3]
            .trim()
            .parse()
            .map_err(|_| format!("Invalid success mask: {}", fields[3]))?;
        let failed_mask: u8 = fields[4]
            .trim()
            .parse()
            .map_err(|_| format!("Invalid fail mask: {}", fields[4]))?;
        if (successful_mask & failed_mask) != 0 || (successful_mask | failed_mask) > MASK_ALL {
            return Err(format!(
                "Invalid metadata masks: ok={successful_mask}, fail={failed_mask}"
            ));
        }
        items.push(HelperItemResult {
            candidate_index,
            photos_id: fields[2].to_string(),
            successful_mask,
            failed_mask,
        });
    }
    if items.len() != reported_count {
        return Err(format!(
            "Apple Photos response count mismatch: header={reported_count}, items={}",
            items.len()
        ));
    }
    Ok(HelperResponse {
        operation: header[0].to_ascii_lowercase(),
        reported_count,
        items,
    })
}

struct PreparedCandidate {
    index: usize,
    path: String,
    filename: String,
    size: u64,
    mask: u8,
    title: String,
    description: String,
    keywords: Vec<String>,
}

fn candidate_arg_bytes(c: &PreparedCandidate) -> usize {
    let mut bytes = 64 + c.path.len() + c.filename.len() + c.title.len() + c.description.len();
    for kw in &c.keywords {
        bytes += kw.len() + 1;
    }
    bytes
}

/// Splits candidates into batches respecting both `max_items` and `max_bytes`.
fn build_batches_by_budget<T, F: Fn(&T) -> usize>(
    items: &[T],
    header_bytes: usize,
    item_bytes: F,
    max_items: usize,
    max_bytes: usize,
) -> Vec<Vec<usize>> {
    let mut batches: Vec<Vec<usize>> = Vec::new();
    let mut cur: Vec<usize> = Vec::new();
    let mut cur_bytes = header_bytes;
    for (idx, item) in items.iter().enumerate() {
        let add = item_bytes(item);
        let would_exceed_count = cur.len() >= max_items;
        let would_exceed_bytes = !cur.is_empty() && cur_bytes + add > max_bytes;
        if would_exceed_count || would_exceed_bytes {
            batches.push(std::mem::take(&mut cur));
            cur_bytes = header_bytes;
        }
        cur.push(idx);
        cur_bytes += add;
    }
    if !cur.is_empty() {
        batches.push(cur);
    }
    batches
}

fn build_import_args(
    album_name: &str,
    skip_duplicates: bool,
    batch: &[&PreparedCandidate],
) -> Vec<String> {
    // In Photos.app AppleScript: `skip check duplicates false` means Photos DOES check duplicates
    // (skipping already-imported photos); `true` skips the check and imports anyway.
    let skip_check_flag = if skip_duplicates { "false" } else { "true" };
    let mut args = vec![
        "-e".into(),
        APPLE_PHOTOS_SCRIPT.trim().into(),
        "--".into(),
        "import".into(),
        IMPORT_FOLDER_NAME.into(),
        album_name.into(),
        skip_check_flag.into(),
        batch.len().to_string(),
    ];
    for c in batch {
        args.push(c.index.to_string());
        args.push(c.path.clone());
        args.push(c.filename.clone());
        args.push(c.size.to_string());
        args.push(c.mask.to_string());
        args.push(c.title.clone());
        args.push(c.description.clone());
        args.push(c.keywords.len().to_string());
        for kw in &c.keywords {
            args.push(kw.clone());
        }
    }
    args
}

fn build_repair_args(batch: &[&ApplePhotosRepairTarget]) -> Vec<String> {
    let mut args = vec![
        "-e".into(),
        APPLE_PHOTOS_SCRIPT.trim().into(),
        "--".into(),
        "repair".into(),
        batch.len().to_string(),
    ];
    for t in batch {
        args.push(t.candidate_index.to_string());
        args.push(t.photos_id.clone());
        args.push(String::new());
        args.push("0".into());
        args.push(t.failed_mask.to_string());
        args.push(t.title.clone().unwrap_or_default());
        args.push(t.description.clone().unwrap_or_default());
        args.push(t.keywords.len().to_string());
        for kw in &t.keywords {
            args.push(kw.clone());
        }
    }
    args
}

#[cfg(target_os = "macos")]
fn run_osascript(args: &[String], cancel: &AtomicBool) -> Result<(String, String, bool), String> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    let mut child = Command::new("osascript")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to launch osascript: {e}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let out_handle = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut o) = stdout {
            let _ = o.read_to_string(&mut s);
        }
        s
    });
    let err_handle = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut e) = stderr {
            let _ = e.read_to_string(&mut s);
        }
        s
    });

    let mut cancel_started: Option<Instant> = None;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if cancel.load(Ordering::Acquire) {
                    let started = *cancel_started.get_or_insert_with(Instant::now);
                    if started.elapsed() >= Duration::from_millis(CANCEL_GRACE_MS) {
                        let _ = child.kill();
                        let _ = child.wait();
                        let out = out_handle.join().unwrap_or_default();
                        let err = err_handle.join().unwrap_or_default();
                        return Ok((out, err, true));
                    }
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => return Err(format!("Failed waiting for osascript: {e}")),
        }
    };

    let out = out_handle.join().unwrap_or_default();
    let err = err_handle.join().unwrap_or_default();
    if !status.success() {
        return Err(if err.trim().is_empty() {
            format!("osascript exited with status {:?}", status.code())
        } else {
            err.trim().to_string()
        });
    }
    Ok((out, err, false))
}

#[cfg(not(target_os = "macos"))]
fn run_osascript(_args: &[String], _cancel: &AtomicBool) -> Result<(String, String, bool), String> {
    Err("Apple Photos import is only supported on macOS".into())
}

/// Imports candidates into `SuperPicky Imports / <album_name>` and runs up to 2
/// automatic metadata repair passes for items whose metadata failed on first write.
pub fn run_import<F>(
    state: &Arc<ApplePhotosState>,
    album_name: &str,
    candidates: &[ApplePhotosCandidate],
    skip_duplicates: bool,
    mut on_progress: F,
) -> Result<ApplePhotosResult, String>
where
    F: FnMut(ApplePhotosProgress),
{
    let _guard = state.acquire()?;
    let clean_album = sanitize_album_name(album_name);
    if clean_album.is_empty() {
        return Err("Album name cannot be empty".into());
    }

    let mut prepared: Vec<PreparedCandidate> = Vec::new();
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut skipped = 0usize;

    for (idx, c) in candidates.iter().enumerate() {
        let p = Path::new(&c.path);
        if !p.is_file() {
            skipped += 1;
            continue;
        }
        let canon = std::fs::canonicalize(p)
            .map(|cp| cp.to_string_lossy().into_owned())
            .unwrap_or_else(|_| c.path.clone());
        if !seen_paths.insert(canon.clone()) {
            skipped += 1;
            continue;
        }
        let size = std::fs::metadata(&canon).map(|m| m.len()).unwrap_or(0);
        let filename = Path::new(&canon)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let keywords: Vec<String> = c
            .keywords
            .iter()
            .map(|k| k.trim().to_string())
            .filter(|k| !k.is_empty())
            .collect();
        let title = c.title.as_deref().map(str::trim).unwrap_or("").to_string();
        let description = c
            .description
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        let mask = metadata_mask(
            (!title.is_empty()).then_some(title.as_str()),
            (!description.is_empty()).then_some(description.as_str()),
            &keywords,
        );
        prepared.push(PreparedCandidate {
            index: idx,
            path: canon,
            filename,
            size,
            mask,
            title,
            description,
            keywords,
        });
    }

    if prepared.is_empty() {
        return Ok(ApplePhotosResult {
            album_name: clean_album,
            skipped,
            ..ApplePhotosResult::default()
        });
    }

    let header_bytes = APPLE_PHOTOS_SCRIPT.len() + IMPORT_FOLDER_NAME.len() + clean_album.len() + 128;
    let batch_indices = build_batches_by_budget(
        &prepared,
        header_bytes,
        candidate_arg_bytes,
        DEFAULT_BATCH_SIZE,
        DEFAULT_MAX_ARG_BYTES,
    );
    let total = prepared.len();
    let batch_total = batch_indices.len();

    let mut imported = 0usize;
    let mut failed = 0usize;
    let mut metadata_ok = 0usize;
    let mut pending_repairs: Vec<ApplePhotosRepairTarget> = Vec::new();

    for (bi, idxs) in batch_indices.iter().enumerate() {
        if state.cancel.load(Ordering::Acquire) {
            return Ok(ApplePhotosResult {
                album_name: clean_album,
                imported,
                skipped,
                failed,
                metadata_ok,
                metadata_failed: pending_repairs.len(),
                cancelled: true,
                permission_denied: false,
                retryable_targets: pending_repairs,
                error: None,
            });
        }
        on_progress(ApplePhotosProgress {
            phase: "importing".into(),
            batch_index: bi + 1,
            batch_total,
            imported,
            failed,
            metadata_failed: pending_repairs.len(),
            total,
        });
        let batch: Vec<&PreparedCandidate> = idxs.iter().map(|&i| &prepared[i]).collect();
        let args = build_import_args(&clean_album, skip_duplicates, &batch);
        match run_osascript(&args, &state.cancel) {
            Ok((out, _err, force_cancelled)) => {
                if force_cancelled {
                    return Ok(ApplePhotosResult {
                        album_name: clean_album,
                        imported,
                        skipped,
                        failed,
                        metadata_ok,
                        metadata_failed: pending_repairs.len(),
                        cancelled: true,
                        permission_denied: false,
                        retryable_targets: pending_repairs,
                        error: None,
                    });
                }
                match parse_helper_response(&out) {
                    Ok(resp) => {
                        imported += resp.reported_count;
                        if resp.reported_count < batch.len() {
                            skipped += batch.len() - resp.reported_count;
                        }
                        for item in resp.items {
                            if item.failed_mask != 0 && item.candidate_index >= 0 {
                                if let Some(cand) =
                                    prepared.iter().find(|c| c.index == item.candidate_index as usize)
                                {
                                    pending_repairs.push(ApplePhotosRepairTarget {
                                        candidate_index: cand.index,
                                        photos_id: item.photos_id,
                                        failed_mask: item.failed_mask,
                                        title: (!cand.title.is_empty()).then(|| cand.title.clone()),
                                        description: (!cand.description.is_empty())
                                            .then(|| cand.description.clone()),
                                        keywords: cand.keywords.clone(),
                                    });
                                }
                            } else if item.successful_mask != 0 {
                                metadata_ok += 1;
                            }
                        }
                    }
                    Err(e) => {
                        failed += batch.len();
                        return Ok(ApplePhotosResult {
                            album_name: clean_album,
                            imported,
                            skipped,
                            failed,
                            metadata_ok,
                            metadata_failed: pending_repairs.len(),
                            cancelled: false,
                            permission_denied: false,
                            retryable_targets: pending_repairs,
                            error: Some(e),
                        });
                    }
                }
            }
            Err(e) => {
                let perm = is_automation_permission_error(&e);
                failed += batch.len();
                return Ok(ApplePhotosResult {
                    album_name: clean_album,
                    imported,
                    skipped,
                    failed,
                    metadata_ok,
                    metadata_failed: pending_repairs.len(),
                    cancelled: false,
                    permission_denied: perm,
                    retryable_targets: pending_repairs,
                    error: Some(e),
                });
            }
        }
    }

    // Automatic metadata repair passes (up to MAX_AUTO_REPAIR_PASSES).
    for _ in 0..MAX_AUTO_REPAIR_PASSES {
        if pending_repairs.is_empty() || state.cancel.load(Ordering::Acquire) {
            break;
        }
        let (repaired_ok, still_failed, cancelled, err) =
            run_repair_pass(&pending_repairs, &state.cancel, |bi, bt| {
                on_progress(ApplePhotosProgress {
                    phase: "repairing".into(),
                    batch_index: bi,
                    batch_total: bt,
                    imported,
                    failed,
                    metadata_failed: pending_repairs.len(),
                    total,
                });
            });
        metadata_ok += repaired_ok;
        pending_repairs = still_failed;
        if cancelled || err.is_some() {
            break;
        }
    }

    Ok(ApplePhotosResult {
        album_name: clean_album,
        imported,
        skipped,
        failed,
        metadata_ok,
        metadata_failed: pending_repairs.len(),
        cancelled: state.cancel.load(Ordering::Acquire),
        permission_denied: false,
        retryable_targets: pending_repairs,
        error: None,
    })
}

fn repair_target_bytes(t: &ApplePhotosRepairTarget) -> usize {
    let mut bytes = 64
        + t.photos_id.len()
        + t.title.as_deref().map_or(0, str::len)
        + t.description.as_deref().map_or(0, str::len);
    for kw in &t.keywords {
        bytes += kw.len() + 1;
    }
    bytes
}

fn run_repair_pass<F>(
    targets: &[ApplePhotosRepairTarget],
    cancel: &AtomicBool,
    mut on_batch: F,
) -> (usize, Vec<ApplePhotosRepairTarget>, bool, Option<String>)
where
    F: FnMut(usize, usize),
{
    let header_bytes = APPLE_PHOTOS_SCRIPT.len() + 128;
    let batches = build_batches_by_budget(
        targets,
        header_bytes,
        repair_target_bytes,
        DEFAULT_BATCH_SIZE,
        DEFAULT_MAX_ARG_BYTES,
    );
    let mut repaired_ok = 0usize;
    let mut remaining: Vec<ApplePhotosRepairTarget> = Vec::new();
    let bt = batches.len();

    for (bi, idxs) in batches.iter().enumerate() {
        if cancel.load(Ordering::Acquire) {
            for &i in idxs {
                remaining.push(targets[i].clone());
            }
            return (repaired_ok, remaining, true, None);
        }
        on_batch(bi + 1, bt);
        let batch: Vec<&ApplePhotosRepairTarget> = idxs.iter().map(|&i| &targets[i]).collect();
        let args = build_repair_args(&batch);
        match run_osascript(&args, cancel) {
            Ok((out, _, force_cancelled)) => {
                if force_cancelled {
                    for &i in idxs {
                        remaining.push(targets[i].clone());
                    }
                    return (repaired_ok, remaining, true, None);
                }
                match parse_helper_response(&out) {
                    Ok(resp) => {
                        for item in resp.items {
                            if item.failed_mask == 0 {
                                repaired_ok += 1;
                            } else if let Some(orig) =
                                batch.iter().find(|t| t.photos_id == item.photos_id)
                            {
                                let mut updated = (*orig).clone();
                                updated.failed_mask = item.failed_mask;
                                remaining.push(updated);
                            }
                        }
                    }
                    Err(e) => {
                        for &i in idxs {
                            remaining.push(targets[i].clone());
                        }
                        return (repaired_ok, remaining, false, Some(e));
                    }
                }
            }
            Err(e) => {
                for &i in idxs {
                    remaining.push(targets[i].clone());
                }
                return (repaired_ok, remaining, false, Some(e));
            }
        }
    }
    (repaired_ok, remaining, false, None)
}

/// Retries metadata writes for previously failed Photos media item IDs.
pub fn run_retry_metadata<F>(
    state: &Arc<ApplePhotosState>,
    album_name: &str,
    targets: &[ApplePhotosRepairTarget],
    mut on_progress: F,
) -> Result<ApplePhotosResult, String>
where
    F: FnMut(ApplePhotosProgress),
{
    let _guard = state.acquire()?;
    let total = targets.len();
    let (repaired_ok, still_failed, cancelled, err) =
        run_repair_pass(targets, &state.cancel, |bi, bt| {
            on_progress(ApplePhotosProgress {
                phase: "repairing".into(),
                batch_index: bi,
                batch_total: bt,
                imported: 0,
                failed: 0,
                metadata_failed: targets.len(),
                total,
            });
        });
    let perm = err.as_deref().is_some_and(is_automation_permission_error);
    Ok(ApplePhotosResult {
        album_name: album_name.to_string(),
        imported: 0,
        skipped: 0,
        failed: 0,
        metadata_ok: repaired_ok,
        metadata_failed: still_failed.len(),
        cancelled,
        permission_denied: perm,
        retryable_targets: still_failed,
        error: err,
    })
}

/// Opens macOS System Settings -> Privacy & Security -> Automation.
pub fn open_automation_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Automation")
            .spawn()
            .map_err(|e| format!("Failed to open System Settings: {e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Only available on macOS".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_album_name_control_chars_and_whitespace() {
        assert_eq!(sanitize_album_name("  2026-12-20\n\tBirds  "), "2026-12-20 Birds");
        assert_eq!(sanitize_album_name("\n\t  "), "");
    }

    #[test]
    fn parses_valid_import_and_repair_responses() {
        let out = "IMPORT\t2\nITEM\t0\tID-1\t7\t0\nITEM\t1\tID-2\t1\t6\n";
        let resp = parse_helper_response(out).unwrap();
        assert_eq!(resp.operation, "import");
        assert_eq!(resp.reported_count, 2);
        assert_eq!(resp.items.len(), 2);
        assert_eq!(resp.items[0].photos_id, "ID-1");
        assert_eq!(resp.items[0].successful_mask, 7);
        assert_eq!(resp.items[1].failed_mask, 6);

        assert!(parse_helper_response("").is_err());
        assert!(parse_helper_response("IMPORT\t2\nITEM\t0\tID-1\t7\t0\n").is_err());
        assert!(parse_helper_response("IMPORT\t1\nITEM\t0\tID-1\t3\t2\n").is_err());
    }

    #[test]
    fn splits_batches_by_count_and_byte_budget() {
        let items: Vec<usize> = vec![100; 250];
        let by_count = build_batches_by_budget(&items, 1000, |&n| n, 100, 100_000);
        assert_eq!(by_count.len(), 3);
        assert_eq!(by_count[0].len(), 100);
        assert_eq!(by_count[1].len(), 100);
        assert_eq!(by_count[2].len(), 50);

        let by_bytes = build_batches_by_budget(&items, 1000, |&n| n, 100, 1250);
        assert_eq!(by_bytes.len(), 125);
        assert!(by_bytes.iter().all(|b| b.len() == 2));
    }

    #[test]
    fn detects_automation_permission_errors() {
        assert!(is_automation_permission_error("execution error: Not authorized to send Apple events to Photos. (-1743)"));
        assert!(is_automation_permission_error("errAEEventNotPermitted"));
        assert!(!is_automation_permission_error("Photos got an error: file not found"));
    }
}
