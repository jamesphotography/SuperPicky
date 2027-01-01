#!/usr/bin/env python3
"""Build species_ref.sqlite for the Birdsville Tauri app.

Usage:
    python3 -I scripts/build_species_ref.py [--src DIR] [--out FILE]
    python3 -I scripts/build_species_ref.py --codes-only   # 只更新四字母代码 / banding codes only
"""

from __future__ import annotations

import argparse
import datetime
import sqlite3
import struct
import sys
import zlib
from pathlib import Path

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

MAX_SPECIES_ROWS = 50_000
MAX_ALIAS_ROWS = 200_000
MAX_TAXON_ROWS = 50_000
MAX_RARITY_ROWS = 50_000
MAX_REGION_ROWS = 10_000
MAX_BOUNDARY_ROWS = 500_000
MAX_REGION_SPECIES_ROWS = 500_000
MAX_COORDS_BYTES = 50_000_000  # 50 MB safety cap for a single coords blob

# IOC 44 个鸟类目的标准中文名 / Standard Chinese names for all 44 IOC bird orders
ORDER_ZH: dict[str, str] = {
    "STRUTHIONIFORMES": "鸵鸟目",
    "RHEIFORMES": "美洲鸵目",
    "APTERYGIFORMES": "鹬鸵目",
    "CASUARIIFORMES": "鹤鸵目",
    "TINAMIFORMES": "䳍形目",
    "ANSERIFORMES": "雁形目",
    "GALLIFORMES": "鸡形目",
    "CAPRIMULGIFORMES": "夜鹰目",
    "STEATORNITHIFORMES": "油鸱目",
    "NYCTIBIIFORMES": "林鸱目",
    "PODARGIFORMES": "蛙口夜鹰目",
    "AEGOTHELIFORMES": "裸鼻鸱目",
    "APODIFORMES": "雨燕目",
    "MUSOPHAGIFORMES": "蕉鹃目",
    "OTIDIFORMES": "鸨形目",
    "CUCULIFORMES": "鹃形目",
    "MESITORNITHIFORMES": "拟鹑目",
    "PTEROCLIFORMES": "沙鸡目",
    "COLUMBIFORMES": "鸽形目",
    "GRUIFORMES": "鹤形目",
    "PODICIPEDIFORMES": "鸊鷉目",
    "PHOENICOPTERIFORMES": "红鹳目",
    "CHARADRIIFORMES": "鸻形目",
    "EURYPYGIFORMES": "日鳽目",
    "PHAETHONTIFORMES": "鹲形目",
    "GAVIIFORMES": "潜鸟目",
    "SPHENISCIFORMES": "企鹅目",
    "PROCELLARIIFORMES": "鹱形目",
    "CICONIIFORMES": "鹳形目",
    "SULIFORMES": "鲣鸟目",
    "PELECANIFORMES": "鹈形目",
    "OPISTHOCOMIFORMES": "麝雉目",
    "ACCIPITRIFORMES": "鹰形目",
    "STRIGIFORMES": "鸮形目",
    "COLIIFORMES": "鼠鸟目",
    "LEPTOSOMIFORMES": "鹃鴗目",
    "TROGONIFORMES": "咬鹃目",
    "BUCEROTIFORMES": "犀鸟目",
    "CORACIIFORMES": "佛法僧目",
    "PICIFORMES": "䴕形目",
    "CARIAMIFORMES": "叫鹤目",
    "FALCONIFORMES": "隼形目",
    "PSITTACIFORMES": "鹦形目",
    "PASSERIFORMES": "雀形目",
}

_CREATE_SQL = """\
CREATE TABLE species(
    class_id INTEGER PRIMARY KEY,
    en TEXT NOT NULL,
    zh TEXT,
    zh_tw TEXT,
    sci TEXT,
    ebird_code TEXT,
    pinyin TEXT,
    alpha4 TEXT
);
CREATE TABLE species_alias(
    alias TEXT NOT NULL,
    class_id INTEGER NOT NULL,
    PRIMARY KEY(alias, class_id)
);
CREATE TABLE taxon(
    class_id INTEGER PRIMARY KEY,
    order_sci TEXT,
    order_zh TEXT,
    family_sci TEXT,
    family_en TEXT,
    family_zh TEXT,
    genus TEXT,
    genus_zh TEXT,
    ioc_sort INTEGER
);
CREATE TABLE rarity(
    class_id INTEGER PRIMARY KEY,
    iucn TEXT,
    gbif_rarity_100 REAL,
    china_protection TEXT
);
CREATE TABLE region(
    code TEXT PRIMARY KEY,
    parent TEXT,
    name_en TEXT NOT NULL,
    name_zh TEXT NOT NULL
);
CREATE TABLE boundary(
    region TEXT NOT NULL,
    level INTEGER NOT NULL,
    ring_id INTEGER NOT NULL,
    is_hole INTEGER NOT NULL,
    min_lat REAL,
    max_lat REAL,
    min_lon REAL,
    max_lon REAL,
    area REAL NOT NULL,
    coords BLOB NOT NULL
);
CREATE TABLE region_species(
    region TEXT NOT NULL,
    class_id INTEGER NOT NULL,
    records INTEGER,
    PRIMARY KEY(region, class_id)
) WITHOUT ROWID;
CREATE TABLE region_total(
    region TEXT PRIMARY KEY,
    records INTEGER NOT NULL
);
CREATE TABLE meta(
    key TEXT PRIMARY KEY,
    value TEXT
);
CREATE INDEX idx_species_en ON species(lower(en));
"""


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _open_ro(path: Path) -> sqlite3.Connection:
    """Open a SQLite database in read-only mode via URI."""
    uri = f"file:{path}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    conn.execute("PRAGMA query_only = ON")
    return conn


def _shoelace_area(coords: bytes) -> float:
    """Compute absolute shoelace area from packed int32 coordinate pairs.

    coords is a sequence of (lon*100, lat*100) little-endian int32 pairs.
    """
    n = len(coords) // 8  # number of vertices (each vertex = 2 int32 = 8 bytes)
    if n < 3:
        return 0.0
    vals = struct.unpack(f"<{n * 2}i", coords)
    area = 0.0
    for i in range(n):
        j = (i + 1) % n
        x0, y0 = vals[i * 2], vals[i * 2 + 1]
        x1, y1 = vals[j * 2], vals[j * 2 + 1]
        area += x0 * y1 - x1 * y0
    return abs(area) / 2.0


def _decompress_coords(blob: bytes) -> bytes | None:
    """Decompress a coords blob; return None on failure."""
    try:
        return zlib.decompress(blob)
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Build steps
# ---------------------------------------------------------------------------

def build_species(src: sqlite3.Connection, dst: sqlite3.Connection) -> None:
    rows = src.execute(
        "SELECT id, english_name, chinese_simplified, chinese_traditional, "
        "scientific_name, ebird_code FROM BirdCountInfo ORDER BY id LIMIT ?",
        (MAX_SPECIES_ROWS,),
    ).fetchall()

    # Build pinyin lookup: chinese_name -> plain
    pinyin_map: dict[str, str] = {}
    try:
        for cn, plain in src.execute("SELECT chinese_name, plain FROM pinyin"):
            pinyin_map[cn] = plain
    except sqlite3.OperationalError:
        pass  # pinyin table might not exist

    dst.executemany(
        "INSERT OR IGNORE INTO species(class_id, en, zh, zh_tw, sci, ebird_code, pinyin) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            (
                row[0],
                row[1],
                row[2],
                row[3],
                row[4],
                row[5],
                pinyin_map.get(row[2]),
            )
            for row in rows
        ],
    )


def build_alpha4(birdname: sqlite3.Connection, dst: sqlite3.Connection) -> int:
    """
    从引擎的 `ioc/birdname.db` 写入北美四字母代码（SEOW = Short-eared Owl）。

    先按 eBird 代码对应，对不上再按学名。已有的代码会先清空，所以可以重复运行。

    参数:
    birdname (sqlite3.Connection): 引擎鸟名库
    dst (sqlite3.Connection): species_ref.sqlite

    返回:
    int: 写入的鸟种数

    Write North American banding codes from the engine's `ioc/birdname.db`, matched by
    eBird code, then by scientific name. Existing codes are cleared first, so it can be rerun.

    Parameters:
    birdname (sqlite3.Connection): the engine's bird name database
    dst (sqlite3.Connection): species_ref.sqlite

    Return:
    int: number of species that got a code
    """
    by_ebird: dict[str, int] = {}
    by_sci: dict[str, int] = {}
    for cid, sci, ebird in dst.execute("SELECT class_id, sci, ebird_code FROM species ORDER BY class_id"):
        if ebird:
            by_ebird.setdefault(ebird.lower(), cid)
        if sci:
            by_sci.setdefault(sci.lower(), cid)

    codes: dict[int, str] = {}
    for sci, ebird, alpha4 in birdname.execute(
        "SELECT latin_name, ebird_code, alpha4 FROM birds WHERE alpha4 IS NOT NULL AND alpha4 <> '' LIMIT ?",
        (MAX_SPECIES_ROWS,),
    ):
        cid = by_ebird.get((ebird or "").lower()) or by_sci.get((sci or "").lower())
        if cid is None:
            print(f"WARNING: no species for banding code {alpha4}", file=sys.stderr)
            continue
        codes[cid] = alpha4

    dst.execute("UPDATE species SET alpha4 = NULL")
    dst.executemany("UPDATE species SET alpha4 = ? WHERE class_id = ?", [(a, c) for c, a in codes.items()])
    return len(codes)


def update_codes(out_path: Path, birdname_path: Path) -> None:
    """
    只更新现有 species_ref.sqlite 的四字母代码，其余数据不动。

    Update only the banding codes of an existing species_ref.sqlite.
    """
    for required in (out_path, birdname_path):
        if not required.exists():
            sys.exit(f"ERROR: database not found: {required}")
    birdname = _open_ro(birdname_path)
    dst = sqlite3.connect(str(out_path))
    try:
        if "alpha4" not in {row[1] for row in dst.execute("PRAGMA table_info(species)")}:
            dst.execute("ALTER TABLE species ADD COLUMN alpha4 TEXT")
        count = build_alpha4(birdname, dst)
        dst.commit()
    finally:
        dst.close()
        birdname.close()
    print(f"Updated {count} banding codes in {out_path}.")


def build_species_alias(src: sqlite3.Connection, dst: sqlite3.Connection) -> None:
    # Get valid bird_ids
    valid_ids: set[int] = set()
    for (bid,) in src.execute("SELECT id FROM BirdCountInfo"):
        valid_ids.add(bid)

    rows = src.execute(
        "SELECT alias, bird_id FROM name_alias LIMIT ?",
        (MAX_ALIAS_ROWS,),
    ).fetchall()

    batch: list[tuple[str, int]] = []
    for alias, bird_id in rows:
        if bird_id not in valid_ids:
            continue
        normalized = alias.strip().lower()
        if normalized:
            batch.append((normalized, bird_id))

    dst.executemany(
        "INSERT OR IGNORE INTO species_alias(alias, class_id) VALUES (?, ?)",
        batch,
    )


def build_taxon(
    src: sqlite3.Connection,
    region_freq: sqlite3.Connection | None,
    dst: sqlite3.Connection,
) -> None:
    # family_zh / genus_zh lookups from region_freq.db
    family_zh_map: dict[str, str] = {}
    genus_zh_map: dict[str, str] = {}
    fallback_map: dict[int, tuple[str, str]] = {}  # class_id -> (family_sci, genus)

    if region_freq is not None:
        try:
            for fam, zh in region_freq.execute(
                "SELECT family_scientific, name_zh FROM family_zh"
            ):
                family_zh_map[fam] = zh
        except sqlite3.OperationalError:
            pass
        try:
            for gen, zh in region_freq.execute("SELECT genus, name_zh FROM genus_zh"):
                genus_zh_map[gen] = zh
        except sqlite3.OperationalError:
            pass
        try:
            for cid, fam, gen in region_freq.execute(
                "SELECT class_id, family_scientific, genus FROM species_taxon_fallback"
            ):
                fallback_map[cid] = (fam, gen)
        except sqlite3.OperationalError:
            pass

    # Primary source: bird_ioc with no subspecies and birdcount_info_id not null
    # Take the row with smallest ioc_sort_order per class_id
    ioc_rows = src.execute(
        "SELECT birdcount_info_id, ioc_order, family_scientific, family_english, "
        "genus, ioc_sort_order FROM bird_ioc "
        "WHERE (subspecies IS NULL OR subspecies='') AND birdcount_info_id IS NOT NULL "
        "ORDER BY birdcount_info_id, ioc_sort_order "
        "LIMIT ?",
        (MAX_TAXON_ROWS * 3,),  # allow extra rows since we deduplicate
    ).fetchall()

    seen: set[int] = set()
    taxon_rows: list[tuple] = []

    for cid, order_sci, family_sci, family_en, genus, ioc_sort in ioc_rows:
        if cid in seen:
            continue
        seen.add(cid)
        ord_zh = ORDER_ZH.get((order_sci or "").upper())
        fam_zh = family_zh_map.get(family_sci or "", None)
        gen_zh = genus_zh_map.get(genus or "", None)
        taxon_rows.append(
            (cid, order_sci, ord_zh, family_sci, family_en, fam_zh, genus, gen_zh, ioc_sort)
        )

    # Fill missing from fallback
    for cid, (fam_sci, gen) in fallback_map.items():
        if cid not in seen and cid <= MAX_TAXON_ROWS:
            seen.add(cid)
            fam_zh = family_zh_map.get(fam_sci or "", None)
            gen_zh = genus_zh_map.get(gen or "", None)
            taxon_rows.append((cid, None, None, fam_sci, None, fam_zh, gen, gen_zh, None))

    dst.executemany(
        "INSERT OR IGNORE INTO taxon(class_id, order_sci, order_zh, family_sci, family_en, "
        "family_zh, genus, genus_zh, ioc_sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        taxon_rows[:MAX_TAXON_ROWS],
    )


def build_rarity(src: sqlite3.Connection, dst: sqlite3.Connection) -> None:
    # Build lookup maps keyed by (lower, trimmed) scientific_name
    iucn_map: dict[str, str] = {}
    for sci, cat in src.execute(
        "SELECT scientific_name, iucn_category FROM iucn_status"
    ):
        key = (sci or "").strip().lower()
        if key and key not in iucn_map:
            iucn_map[key] = cat

    gbif_map: dict[str, float] = {}
    for sci, val in src.execute(
        "SELECT scientific_name, gbif_rarity_100 FROM gbif_rarity_100"
    ):
        key = (sci or "").strip().lower()
        if key and key not in gbif_map:
            gbif_map[key] = val

    china_map: dict[str, str] = {}
    for sci, cat in src.execute(
        "SELECT scientific_name, category FROM china_protection"
    ):
        key = (sci or "").strip().lower()
        if key and key not in china_map:
            china_map[key] = cat

    # Iterate BirdCountInfo and join
    rows = src.execute(
        "SELECT id, scientific_name FROM BirdCountInfo ORDER BY id LIMIT ?",
        (MAX_RARITY_ROWS,),
    ).fetchall()

    batch: list[tuple] = []
    for cid, sci in rows:
        key = (sci or "").strip().lower()
        iucn = iucn_map.get(key)
        gbif = gbif_map.get(key)
        china = china_map.get(key)
        if iucn is not None or gbif is not None or china is not None:
            batch.append((cid, iucn, gbif, china))

    dst.executemany(
        "INSERT OR IGNORE INTO rarity(class_id, iucn, gbif_rarity_100, china_protection) "
        "VALUES (?, ?, ?, ?)",
        batch,
    )


def build_region(src: sqlite3.Connection, dst: sqlite3.Connection) -> None:
    rows = src.execute(
        "SELECT code, parent, name_en, name_zh FROM regions LIMIT ?",
        (MAX_REGION_ROWS,),
    ).fetchall()
    dst.executemany(
        "INSERT OR IGNORE INTO region(code, parent, name_en, name_zh) "
        "VALUES (?, ?, ?, ?)",
        rows,
    )


def build_boundary(src: sqlite3.Connection, dst: sqlite3.Connection) -> None:
    rows = src.execute(
        "SELECT region, level, ring_id, is_hole, min_lat, max_lat, min_lon, max_lon, coords "
        "FROM boundaries LIMIT ?",
        (MAX_BOUNDARY_ROWS,),
    ).fetchall()

    batch: list[tuple] = []
    for region, level, ring_id, is_hole, min_lat, max_lat, min_lon, max_lon, coords_blob in rows:
        decompressed = _decompress_coords(coords_blob)
        if decompressed is None or len(decompressed) > MAX_COORDS_BYTES:
            print(f"WARNING: dropped unreadable boundary ring {region} #{ring_id}", file=sys.stderr)
            continue
        area = _shoelace_area(decompressed)
        batch.append(
            (region, level, ring_id, is_hole, min_lat, max_lat, min_lon, max_lon, area, decompressed)
        )

    dst.executemany(
        "INSERT OR IGNORE INTO boundary(region, level, ring_id, is_hole, "
        "min_lat, max_lat, min_lon, max_lon, area, coords) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        batch,
    )


def build_region_checklists(
    bird_ref: sqlite3.Connection,
    ebird_regions: sqlite3.Connection,
    region_freq: sqlite3.Connection | None,
    dst: sqlite3.Connection,
) -> None:
    """
    将 ebird_regions.db 的区域名录与 region_freq.db 的 GBIF 频次按统一 class_id 合并写入。
    Convert ebird_regions.db checklists and region_freq.db GBIF counts from legacy
    OSEA class_index to unified BirdCountInfo class_id and store into region_species / region_total.
    """
    # 与 SuperBirdCount RegionNeedsSpeciesLookup 一致：同一 class_index 取先出现的 BirdCountInfo.id
    index_to_cid: dict[int, int] = {}
    for cid, class_idx in bird_ref.execute(
        "SELECT id, class_index FROM BirdCountInfo WHERE class_index IS NOT NULL ORDER BY id"
    ):
        if class_idx not in index_to_cid:
            index_to_cid[int(class_idx)] = int(cid)

    # 读取频率映射：(region, class_index) -> records (int | None)
    freq_map: dict[tuple[str, int], int | None] = {}
    if region_freq is not None:
        for reg, idx, recs in region_freq.execute(
            "SELECT region, class_id, records FROM region_species_freq LIMIT ?",
            (MAX_REGION_SPECIES_ROWS,),
        ):
            freq_map[(reg, int(idx))] = int(recs) if recs is not None else None

        total_rows = region_freq.execute(
            "SELECT region, records FROM region_total LIMIT ?",
            (MAX_REGION_ROWS,),
        ).fetchall()
        dst.executemany(
            "INSERT OR IGNORE INTO region_total(region, records) VALUES (?, ?)",
            total_rows,
        )

    # 合并为 (region, class_id) -> records；多个旧下标对到同一 class_id 时累加非空记录数
    merged: dict[tuple[str, int], int | None] = {}
    has_non_null: set[tuple[str, int]] = set()
    for reg, idx in ebird_regions.execute(
        "SELECT region, class_id FROM region_species LIMIT ?",
        (MAX_REGION_SPECIES_ROWS,),
    ):
        cid = index_to_cid.get(int(idx))
        if cid is None:
            continue
        key = (reg, cid)
        recs = freq_map.get((reg, int(idx)))
        if key not in merged:
            merged[key] = recs
            if recs is not None:
                has_non_null.add(key)
        else:
            if recs is not None:
                if key in has_non_null and merged[key] is not None:
                    merged[key] = merged[key] + recs  # type: ignore[operator]
                else:
                    merged[key] = recs
                    has_non_null.add(key)

    dst.executemany(
        "INSERT OR IGNORE INTO region_species(region, class_id, records) VALUES (?, ?, ?)",
        [(reg, cid, recs) for (reg, cid), recs in merged.items()],
    )


def build_meta(ebird_meta: sqlite3.Connection | None, dst: sqlite3.Connection) -> None:
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    meta_items: list[tuple[str, str]] = [
        ("built_at", now),
        ("source_bird_reference", "SuperBirdCount Resources"),
        ("source_ebird_regions", "ebird_regions.db"),
        ("source_region_freq", "region_freq.db"),
        ("attribution_ebird", "eBird, Cornell Lab of Ornithology; eBird API Terms of Use apply"),
        ("attribution_natural_earth", "Natural Earth v5.1.2 (public domain)"),
        ("attribution_gbif", "GBIF (data available under CC-BY)"),
        ("attribution_iucn", "IUCN Red List of Threatened Species (categories)"),
    ]

    if ebird_meta is not None:
        try:
            for key, value in ebird_meta.execute("SELECT key, value FROM meta"):
                meta_items.append((f"ebird_{key}", value))
        except sqlite3.OperationalError:
            pass

    dst.executemany(
        "INSERT OR IGNORE INTO meta(key, value) VALUES (?, ?)",
        meta_items,
    )


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def build(src_dir: Path, out_path: Path, birdname_path: Path | None = None) -> None:
    """Run the full build pipeline. Without `birdname_path` no banding codes are written."""
    # Locate source databases
    bird_ref_path = src_dir / "bird_reference.sqlite"
    region_freq_path = src_dir / "region_freq.db"
    ebird_regions_path = src_dir / "ebird_regions.db"

    if not bird_ref_path.exists():
        print(f"ERROR: source database not found: {bird_ref_path}", file=sys.stderr)
        sys.exit(1)

    # Open sources read-only
    src = _open_ro(bird_ref_path)
    for required in (region_freq_path, ebird_regions_path):
        if not required.exists():
            sys.exit(f"ERROR: source database not found: {required}")
    region_freq = _open_ro(region_freq_path)
    ebird_regions = _open_ro(ebird_regions_path)

    # Create output
    out_path.parent.mkdir(parents=True, exist_ok=True)
    for stale in (out_path, out_path.with_name(out_path.name + "-wal"), out_path.with_name(out_path.name + "-shm")):
        if stale.exists():
            stale.unlink()

    dst = sqlite3.connect(str(out_path))
    # Rollback journal, not WAL: the file ships inside a read-only app bundle,
    # where SQLite could not create the -shm file a WAL database needs.
    dst.execute("PRAGMA journal_mode = DELETE")
    dst.executescript(_CREATE_SQL)

    try:
        # Build each table
        build_species(src, dst)
        build_species_alias(src, dst)
        build_taxon(src, region_freq, dst)
        build_rarity(src, dst)

        if ebird_regions is not None:
            build_region(ebird_regions, dst)
            build_boundary(ebird_regions, dst)
            build_region_checklists(src, ebird_regions, region_freq, dst)

        build_meta(ebird_regions, dst)

        dst.commit()
        dst.execute("VACUUM")
    finally:
        dst.close()
        src.close()
        if region_freq is not None:
            region_freq.close()
        if ebird_regions is not None:
            ebird_regions.close()

    print(f"Built {out_path} successfully.")
    if birdname_path is not None:
        update_codes(out_path, birdname_path)


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    candidates = [
        repo_root.parent / "SuperBirdCount" / "SuperBirdCount" / "SuperBirdCount" / "Resources",
        repo_root.parent.parent / "SuperBirdCount" / "SuperBirdCount" / "SuperBirdCount" / "Resources",
    ]
    default_src = next((p for p in candidates if p.is_dir()), candidates[0])
    default_out = repo_root / "src-tauri" / "resources" / "species_ref.sqlite"

    parser = argparse.ArgumentParser(description="Build species_ref.sqlite")
    parser.add_argument("--src", type=Path, default=default_src, help="Source Resources directory")
    parser.add_argument("--out", type=Path, default=default_out, help="Output sqlite path")
    parser.add_argument("--birdname", type=Path, default=repo_root.parent / "ioc" / "birdname.db", help="Engine bird name database (banding codes)")
    parser.add_argument("--codes-only", action="store_true", help="Only update the banding codes of --out")
    args = parser.parse_args()

    if args.codes_only:
        update_codes(args.out, args.birdname)
    else:
        build(args.src, args.out, args.birdname)


if __name__ == "__main__":
    main()
