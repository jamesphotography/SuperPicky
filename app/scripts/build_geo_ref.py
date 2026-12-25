#!/usr/bin/env python3
"""从 species_ref.sqlite 生成只含国界和地区名的 geo_ref.sqlite，给看图版用。

看图版导卡和编辑地点时要离线查国家和省州，但不带鸟种数据。

Builds geo_ref.sqlite (borders and region names only) from species_ref.sqlite for the
viewer edition, which looks up country and state offline but ships no bird data.

用法 / Usage: python3 scripts/build_geo_ref.py
"""

import sqlite3
import sys
from pathlib import Path

RESOURCES = Path(__file__).resolve().parent.parent / "src-tauri" / "resources"
TABLES = ("boundary", "region", "meta")
# meta 里只留与国界、地区有关的来源说明 / Only the notes about borders and regions are kept.
META_KEYS = ("built_at", "attribution_natural_earth", "ebird_boundaries_source")


def build(src: Path, dest: Path) -> None:
    """把三张表从 src 复制到新建的 dest。

    参数:
    src (Path): 鸟种库，只读打开
    dest (Path): 输出文件，已存在则重建

    Copies the three tables from src (opened read-only) into a new dest file.
    """
    tmp = dest.with_suffix(".tmp")
    tmp.unlink(missing_ok=True)
    out = sqlite3.connect(tmp)
    ref = sqlite3.connect(f"{src.as_uri()}?mode=ro&immutable=1", uri=True)
    try:
        for table in TABLES:
            (ddl,) = ref.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
            out.execute(ddl)
            rows = ref.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall()
            if table == "meta":
                rows = [r for r in rows if r[0] in META_KEYS]
            marks = ",".join("?" * len(rows[0]))
            out.executemany(f"INSERT INTO {table} VALUES ({marks})", rows)
        out.commit()
        out.execute("VACUUM")
    finally:
        ref.close()
        out.close()
    tmp.replace(dest)


if __name__ == "__main__":
    target = RESOURCES / "geo_ref.sqlite"
    build(RESOURCES / "species_ref.sqlite", target)
    sys.stdout.write(f"{target} {target.stat().st_size} bytes\n")
