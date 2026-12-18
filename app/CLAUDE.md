# Birdsville

> 本目录是 SuperPicky 5.0 的外壳，产品名是 SuperPicky，旧文中的 Birdsville 指的是这份代码的前身。

Fast cross-platform RAW browser ("speed picking") for bird/wildlife photographers.
SuperPicky (separate Python project) plugs in later as the bird-selection engine.
Full design: `docs/Design.md` (Chinese). Read it before architectural changes.
**Current status and next steps: `docs/PROGRESS.md` — read it first in a new session, update it at the end.**

## Layout

- `crates/bv-preview/` — embedded-JPEG extraction from RAW files + thumbnail generation.
  Pure library (no Tauri dependency) plus a `bv-preview` CLI for inspection/benchmarks.
  - `source.rs` positioned reads with 128 KB head cache · `jpeg.rs` SOF probe (rejects lossless JPEG)
  - `tiff.rs` NEF/ARW/ORF/DNG (IFD chain, SubIFDs, Nikon & Olympus/OM maker notes)
  - `cr3.rs` Canon ISO-BMFF (+ `CMT1/2/4` EXIF) · `raf.rs` Fujifilm (EXIF from the embedded JPEG) · `thumb.rs` turbojpeg scaled decode → resize → encode
- `crates/bv-xmp/` — culling marks in XMP: read, merge into an existing packet keeping
  everything else, JPEG APP1 embed. Test files: `samples/xmp-test/` (copies only).
- `src-tauri/` — Tauri 2 app crate `birdsville` (workspace member).
  - `scanner.rs` folder listing (no file opens) · `marks.rs` XMP load/save · `thumbs.rs` `thumb://` protocol, LIFO worker pool, visible-range cancel, memory LRU, disk cache for slow drives (<500 MB/s) · `capture.rs` EXIF capture times for time sort (fast drives read on open, slow drives cached in `capture.sqlite`, filled when thumbnails idle) · `diskcache.rs` shared SQLite-indexed JPEG disk cache (LRU cap, age purge, per-folder counts for the tree's green/amber marks; grid + bird crops) · `video.rs` video poster (1 s in) + 12-frame skim strip (`thumb://…-strip`) · `video_mac.rs` AVFoundation frames · `video_ffmpeg.rs` ffmpeg fallback (demuxer pinned by extension, file protocol only)
  - `drives.rs` drive read-speed tests for the folder tree (uncached reads, SSDs at startup, other drives only when used)
  - `staging.rs` local staging batches (manifest, chunked copy with `sync_all` + mtime, output classify, `_bv` write-back, discard) · `fileops.rs` atomic File Bundle move/copy/trash (`NsFileManager`)/delete & folder ops · `ingest.rs` camera card detection, 6-category scan & dual-card/dest JPG pairing, date-layout planning with dedupe & `-2` collision suffixes, single-read dual-backup copy with `xxh3` read-back verify & `diskutil eject` · `editors.rs` macOS `.app` defaults & `open -a` · `focus.rs` persistent `exiftool -stay_open` AF focus point parser (6 brands, LRU cache) · `superpicky.rs` read-only `.superpicky/report.db` SQLite loader (WAL immutable fallback, ancestor & child DB merge)
  - `pano/` panorama stitching via the user's Hugin CLI (spec `docs/superpowers/specs/2026-12-09-panorama-stitch-design.md`): `pto.rs` project text · `toolchain.rs` Hugin detection · `frame_meta.rs` HFOV & DJI gimbal · `rawdecode_mac.rs` `CIRAWFilter` 16-bit decode · `image16.rs` 16-bit TIFF IO & inscribed crop · `dng.rs` Linear DNG writer · `process.rs` cancellable tool runner · `pipeline.rs` preview/final stitch · `runner.rs` single job + `pano://` preview
  - `stats/` bird statistics (specs `docs/superpowers/specs/2026-12-09-bird-stats-design.md`, confirmation model `2026-12-10-bird-stats-species-confirm-design.md`): own catalog `birdstats.sqlite` in app data + read-only `resources/species_ref.sqlite` (built by `scripts/build_species_ref.py`): `catalog.rs` schema, volume keys, `photo_key` · `refdata.rs` species names/search · `geo.rs` GPS → country/state · `scan.rs` read-only `.superpicky/report.db` import (immutable open, busy/stale-WAL rules) · `confirm.rs` once-per-species decisions (`species_decision` accepted/rejected per SuperPicky species key, permanent; 「改为」 = `photo_reassign` rows for that key's photos at decision time only; scans never change decisions) · `counted.rs` the one `conf` CTE every statistic uses (eligible `has_bird`/`present`/not `file_missing`, no star or confidence threshold) · `records.rs` records = species × day × place, `record_override` exclude/reassign · `query.rs` life list/year/region · `bbox.rs` bird box from SuperPicky `bird_bbox` or the red box in `yolo_debug` · `thumbs.rs` `birdthumb://` (`s` bird crop with 2 GB disk cache, `m`/`l` whole frame) · `commands.rs`. Photos whose original is deleted (`file_missing`) are left out everywhere
  - `previews.rs` `preview://` (loupe/compare: screen-sized or full embedded JPEG, own pool, merged requests) · `folders.rs` Finder-like tree (system disk → Pictures/Movies/…, skips `nobrowse` volumes and hidden folders)
- `src/` — React 19 + TS front end (Vite, pnpm): `ui/Icon.tsx` `ICON` rem icon sizes (xs/sm/md/lg/hero; no numeric `size={N}`) · `styleGuard.test.ts` bans `text-[Npx]`, numeric icon sizes, raw Tailwind palette colours and hex in tsx (use `text-*` tokens, `ICON`, `warning/success/info/danger`) · `settings.ts` `uiSize` scales the root font (`useUiScale()` for JS-sized UI) · `Grid.tsx` TanStack Virtual grid · `perf.ts` fps / scroll test · `selection.ts` Lightroom-style multi-select · `panelLayout.ts` pure rules for left/right/filmstrip panes + focus mode (Tab / ⇧Tab / F6–F8)
  - `Loupe.tsx` single view + reusable `Viewer`/`useZoom` · `Compare.tsx` · `Filmstrip.tsx` · `ShortcutBar.tsx` (per-view shortcuts — update when keys change) · `Welcome.tsx` + `recent.ts` default page / recent folders
  - `stats/` 鸟类统计 page: `StatsPage.tsx` (tabs), `NewSpeciesTab.tsx` 新鸟种 cards (✓是 / 改为 / 不算) + `SpeciesPicker.tsx` + `PhotoLightbox.tsx`; `SpeciesDetail` lists records, `Overview`/`LifeList`/`TimeStats`/`RegionStats`/`SpeciesDetail`, `statsApi.ts` typed commands
  - `sendto.ts` + `SendMenu.tsx` + `EditorsSettings.tsx` + `Batches.tsx` send-to-editor & staging batches UI · `ingest.ts` + `IngestDialog.tsx` card ingest UI & preferences
- `samples/raw-pixls/` — CC0 RAW samples from raw.pixls.us, gitignored. Re-download if missing.

## Commands

Rust comes from Homebrew's keg-only `rustup`; non-interactive shells need:
`export PATH=/opt/homebrew/opt/rustup/bin:$PATH`

```bash
cargo test                      # sample-based tests skip if samples/ is missing
cargo clippy --all-targets
cargo build --release
./target/release/bv-preview list FILE...
./target/release/bv-preview bench DIR [--thumb 800] [--threads N] [--decode-full] [--out DIR]
```

```bash
pnpm install
pnpm tauri dev                  # dev app
pnpm tauri build --no-bundle    # release binary: target/release/birdsville
BV_OPEN=DIR [BV_RECURSIVE=1] [BV_BENCH=1] [BV_LOUPE=fit|full] [BV_COMPARE=1] [BV_PANO=1|preview] [BV_UI_SIZE=standard|large|xlarge] [BV_THEME=dark|grey] [BV_PANELS=noleft|noright|none|focus] ./target/release/birdsville   # auto-open; BV_BENCH prints timings to stderr
```

Native deps: `brew install jpeg-turbo` (turbojpeg crate uses pkg-config).
Edition 2024: `gen` is a reserved keyword — use `generation`.

## Rules

- **The user's photo folders (e.g. `/Volumes/990PRO4TB/...`) are originals: read-only.**
  Anything that writes XMP, moves/renames files, or runs SuperPicky must work on a copy.
  One exception: panorama stitching may **create** a new `<stem>-Pano.dng|tif` next to the
  reference frame (`-2`, `-3`… on collision); it never modifies or overwrites an existing file.
- Never decode RAW sensor data when an embedded JPEG is big enough (design §4).
- Images reach the WebView via custom protocols (`thumb://`, `preview://`), never base64 over IPC.
- Parsers must treat files as untrusted: bound every loop/allocation, never panic on bad input.
