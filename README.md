<p align="center">
  <img src="img/icon.png" width="96" alt="SuperPicky icon">
</p>

<h1 align="center">SuperPicky</h1>

<p align="center">
  <b>Smart bird photo culling for Mac and Windows · free and open source</b><br>
  Shoot freely, pick smartly.
</p>

<p align="center">
  <a href="https://github.com/jamesphotography/SuperPicky/releases/latest"><img src="https://img.shields.io/github/v/release/jamesphotography/SuperPicky?label=release" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey.svg" alt="Platform">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="License"></a>
</p>

<p align="center">
  <a href="https://superpicky.app/"><b>Website</b></a> ·
  <a href="https://superpicky.app/videos"><b>Video tutorials</b></a> ·
  <a href="https://superpicky.app/tutorial/"><b>Guide</b></a> ·
  <a href="https://superpicky.app/faq.html"><b>FAQ</b></a> ·
  <a href="README_zh.md"><b>中文</b></a>
</p>

Back from a trip with 3,000 frames? Point SuperPicky at the folder and press Start. It finds the bird in every photo, checks head sharpness, aesthetics and where your camera's focus point landed, identifies the species, groups bursts, tags flight shots, and hands out 1–3 stars. The results are written to your files, so Lightroom picks them up on import.

SuperPicky 5.0 is a new app: a very fast photo browser with the culling built in. A folder of 703 Nikon Z9 RAW files fills its first screen in under 2 seconds, and photos keep up while you hold an arrow key. (Measured on an M3 Max MacBook Pro with its internal SSD.)

---

## Features

| | |
|---|---|
| **Fast browser** | Opens folders of thousands of RAW files straight from the camera's own previews. Grid, single view, side-by-side compare lined up on the focus point. [Video](https://superpicky.app/videos#503) |
| **Smart bird crops** | Grid thumbnails zoom in on the bird, always keeping the head and whole body. Display only; your photos are not changed. |
| **Smart rating** | Head sharpness + aesthetics → 1–3 stars, plus a Pick flag for the very best. |
| **Best of the batch** | Stars are handed out by quota within each batch (3 stars: Beginner 40% / Intermediate 30% / Master 20%, or your own). With Bird ID on, quotas are per species, so rare birds always keep their best frame. |
| **Focus check** | Reads the focus point from your RAW files: critical, good, soft or missed focus. |
| **Bird ID** | BirdTrace engine, 10,000+ species. Matching is limited to the species of the country and region you choose. Works on a whole batch, one photo or a screenshot. [Video](https://superpicky.app/videos#506) |
| **Flight & bursts** | Birds in flight are tagged; bursts are stacked into one cell so you compare only the best frames. [Video](https://superpicky.app/videos#505) |
| **Global rarity** | A 0–100 rarity score built on GBIF occurrence data, plus IUCN status, so the rarest birds of the trip rise to the top. |
| **Several folders** | Culled one after another. A folder already culled only processes photos added since. [Video](https://superpicky.app/videos#508) |
| **Lightroom ready** | Stars, Pick flag, colour labels and species names go into the file or its XMP sidecar. A Lightroom Classic plug-in identifies birds from inside Lightroom. [Video](https://superpicky.app/videos#509) |
| **Import, rename, export** | Card import with a second backup copy and a read-back check, batch rename with undo, quick export, send to your editor. [Video](https://superpicky.app/videos#510) |
| **Labs** | HTML trip report, eBird checklist, video analysis, and bird statistics with your life list. Off by default. |

New to SuperPicky? The [video tutorials](https://superpicky.app/videos) for 5.0 are short clips of about half a minute, in English and Chinese.

---

## Download

Get the latest release from **[superpicky.app](https://superpicky.app/#download)** or **[GitHub Releases](https://github.com/jamesphotography/SuperPicky/releases/latest)**.

| Your computer | Installer |
|---|---|
| Mac with Apple silicon (macOS 15 Sequoia or newer) | `.pkg` for Mac |
| Windows 10 / 11, 64-bit | `_setup.exe` for Windows: one installer for every computer, with or without a graphics card |
| Intel Mac | Stay on [4.6](https://superpicky.app/downloads.html); 5.0 does not support Intel Macs |

The files with `update` in their names are for the in-app updater. For a first install, take the full installer. The Windows installer is not code-signed yet; if SmartScreen warns, choose "More info → Run anyway".

Test builds are listed on the [Releases](https://github.com/jamesphotography/SuperPicky/releases) page. For everyday use, stay on the latest release.

---

## Run with your agent

Open your SuperPicky checkout in a terminal-capable agent (such as Claude Code or Codex), replace the folder placeholder, and paste this prompt. The agent needs local access to the checkout and your photos. The [agent skill](SKILL.md) covers the CLI workflow.

```text
Use SuperPicky (https://github.com/jamesphotography/SuperPicky) to cull the bird photos in "<ABSOLUTE_PATH_TO_PHOTO_FOLDER>". Read SKILL.md in the checkout first. Use the project's Python environment and check the relevant local --help before choosing commands or flags.

Inspect the folder and any previous results or resume checkpoint. Show me the plan and wait for my approval before making changes; if a checkpoint exists, ask before resuming or starting over. Default to XMP sidecars and leave photos in place; don't write embedded metadata, move or delete originals, or upload photos, metadata, or reports.

If I request a report or eBird export, confirm the local output path and any required location details, don't overwrite existing files, and don't submit anything online. After an approved run, verify the result and summarize counts, failures, changes, and any output paths.
```

---

## How ratings work

Since 4.5.0, stars come from photos competing within the same batch rather than against fixed scores. Head clarity (sharpness, eye and beak visibility, bird confidence) and aesthetics become batch percentiles and are weighted into one ranking; stars are then handed out by quota.

| Stars | Who gets them |
|---|---|
| ★★★ | Top 30% of the batch (or of the species). Beginner 40% / Master 20%. |
| ★★ | The next 30%. Frames where the eye can't be seen, and bursts that already have their share of 3 stars, also land here. |
| ★ | Everything ranked below that. |
| Reject | No bird, or below the basic gates. Excluded from the ranking and from the quota. |

More detail on the [website](https://superpicky.app/#rating).

### Where the results go

- **Metadata**: star rating, Pick flag and colour label, written to the RAW file or an XMP sidecar. Title = species, Description = rating reason, City = head sharpness, State = aesthetics score.
- **Folders**: 3★ → `<Species>/3star_excellent`, 2★ → `<Species>/2star_good`, 1★ → `Other_Birds/1star_average`, no bird / rejects → `Other_Birds/0star_reject`. **Reset** puts everything back.
- **Working data (`.superpicky` folder)**: each processed folder gets a hidden `.superpicky` folder holding `report.db` (scores, ratings, species and bursts, so the results browser can reopen the folder without re-analysing) and `cache` (previews and bird crops, most of the size). Your photos are never stored there. Deleting it doesn't lose your ratings or species names, which are already in the metadata, but the folder would need to be analysed again before you can browse it.

---

## Run from source

The culling engine is Python (repository root); the app is Rust + Tauri + React ([`app/`](app/)).

```bash
git clone https://github.com/jamesphotography/SuperPicky.git
cd SuperPicky
python3 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements_engine_lock.txt
python scripts/download_models.py
python superpicky_cli.py --help
```

To run the app itself you need Rust, Node 24 and pnpm. In a debug build it uses the engine from your checkout:

```bash
brew install jpeg-turbo          # macOS
cd app
pnpm install
SUPERPICKY_ENGINE="$PWD/../.venv/bin/python3" SUPERPICKY_ENGINE_ARGS="$PWD/../engine_main.py" pnpm tauri dev
```

For command-line usage, see the [CLI workflow](SKILL.md).

---

## Team

| Role | Who |
|---|---|
| Developer | [James Yu](https://github.com/jamesphotography), professional photographer |
| Model training | [Jordan Yu](https://github.com/triple333sR9): SuperEyes · SuperFlier |
| Windows build | Xiaoping · Lyapunov · [Oscar King](https://github.com/OscarKing888) |
| Model porting & optimization | Jianwen Chen |

Thanks to everyone who has [sponsored](https://superpicky.app/sponsors.html) the project, reported bugs or sent in bird photos.

---

## License

Open source under the **AGPL-3.0 License**. See [LICENSE](LICENSE).

This project uses:
- **YOLO11** by Ultralytics
- **[BirdTrace FastViT-MA36](https://huggingface.co/warden123/BirdTrace-FastViT-MA36-10K)** by Warden: bird species identification, licensed under [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/)
- **OSEA** by Sun Jiao (github.com/sun-jiao/osea): species class list (the identification model itself is no longer bundled)
- **[SuperEyes (SuperBirdEye)](https://github.com/triple333sR9/SuperBirdEye)** and **[SuperFlier](https://github.com/triple333sR9/SuperFlier)** by [Jordan Yu](https://github.com/triple333sR9)
- **TOPIQ** by Chaofeng Chen et al.
- **[ExifTool](https://exiftool.org/)** by Phil Harvey
- **AviList**: AviList Core Team. 2025. AviList: The Global Avian Checklist, v2025. https://doi.org/10.2173/avilist.v2025, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
