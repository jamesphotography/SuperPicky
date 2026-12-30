#!/usr/bin/env python3
"""Tests for build_species_ref.py.

Run with: python3 -I -m pytest scripts/test_build_species_ref.py
"""

from __future__ import annotations

import glob
import sqlite3
from pathlib import Path

import pytest

# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

_REPO_ROOT = Path(__file__).resolve().parent.parent
_CANDIDATE_SRCS = [
    _REPO_ROOT.parent / "SuperBirdCount" / "SuperBirdCount" / "SuperBirdCount" / "Resources",
    _REPO_ROOT.parent.parent / "SuperBirdCount" / "SuperBirdCount" / "SuperBirdCount" / "Resources",
]
_DEFAULT_SRC = next((p for p in _CANDIDATE_SRCS if p.is_dir()), _CANDIDATE_SRCS[0])


@pytest.fixture(scope="session")
def built_db(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Build species_ref.sqlite once per session into a tmp directory."""
    if not _DEFAULT_SRC.is_dir():
        pytest.skip(f"Source directory not found: {_DEFAULT_SRC}")

    out_path = tmp_path_factory.mktemp("build") / "species_ref.sqlite"

    # Import and run build
    import sys
    sys.path.insert(0, str(_REPO_ROOT / "scripts"))
    from build_species_ref import build  # type: ignore[import-untyped]

    build(_DEFAULT_SRC, out_path)
    return out_path


@pytest.fixture(scope="session")
def src_conn() -> sqlite3.Connection | None:
    """Open source bird_reference.sqlite read-only, or None if unavailable."""
    db_path = _DEFAULT_SRC / "bird_reference.sqlite"
    if not db_path.exists():
        return None
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    conn.execute("PRAGMA query_only = ON")
    return conn


@pytest.fixture(scope="session")
def db(built_db: Path) -> sqlite3.Connection:
    """Open the built database for assertions."""
    conn = sqlite3.connect(str(built_db))
    conn.execute("PRAGMA query_only = ON")
    return conn


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------


class TestSpeciesCount:
    def test_species_row_count_matches_source(self, db: sqlite3.Connection, src_conn: sqlite3.Connection | None) -> None:
        if src_conn is None:
            pytest.skip("Source database not available")
        expected = src_conn.execute("SELECT COUNT(*) FROM BirdCountInfo").fetchone()[0]
        actual = db.execute("SELECT COUNT(*) FROM species").fetchone()[0]
        assert actual == expected


class TestSpeciesLookup:
    def test_crescent_honeyeater(self, db: sqlite3.Connection) -> None:
        row = db.execute(
            "SELECT zh FROM species WHERE lower(en) = 'crescent honeyeater'"
        ).fetchone()
        assert row is not None, "Crescent Honeyeater not found"
        assert row[0] == "月斑澳蜜鸟"


class TestReportDbCoverage:
    def test_all_bird_species_en_covered(self, db: sqlite3.Connection) -> None:
        """All bird_species_en from report.db files must be in species or species_alias."""
        pattern = "/Volumes/990PRO4TB/2026/*/.superpicky/report.db"
        report_dbs = glob.glob(pattern)
        if not report_dbs:
            pytest.skip("No report.db files found on /Volumes/990PRO4TB/2026/")

        # Collect all distinct bird_species_en values
        species_en_set: set[str] = set()
        unreadable: list[str] = []
        for rdb_path in report_dbs:
            try:
                conn = sqlite3.connect(
                    f"file:{rdb_path}?mode=ro&immutable=1", uri=True
                )
                conn.execute("PRAGMA query_only = ON")
                rows = conn.execute(
                    "SELECT DISTINCT bird_species_en FROM photos "
                    "WHERE bird_species_en IS NOT NULL LIMIT 200000"
                ).fetchall()
                for (name,) in rows:
                    if name:
                        species_en_set.add(name.strip().lower())
                conn.close()
            except sqlite3.Error as e:
                unreadable.append(f"{rdb_path}: {e}")

        assert not unreadable, f"unreadable report.db files: {unreadable}"
        if not species_en_set:
            pytest.skip("No bird_species_en values found in report.db files")

        # Build lookup set from species_ref
        ref_en: set[str] = set()
        for (en,) in db.execute("SELECT lower(en) FROM species"):
            ref_en.add(en)
        for (alias,) in db.execute("SELECT alias FROM species_alias"):
            ref_en.add(alias)

        # Check coverage
        missing = species_en_set - ref_en
        assert len(missing) == 0, (
            f"{len(missing)} species not found in reference: {sorted(missing)[:20]}"
        )


class TestTaxon:
    def test_crescent_honeyeater_family(self, db: sqlite3.Connection) -> None:
        row = db.execute(
            "SELECT t.order_sci, t.order_zh, t.family_sci, t.family_zh FROM taxon t "
            "JOIN species s ON s.class_id = t.class_id "
            "WHERE lower(s.en) = 'crescent honeyeater'"
        ).fetchone()
        assert row is not None, "Crescent Honeyeater taxon not found"
        assert row[0] == "PASSERIFORMES"
        assert row[1] == "雀形目"
        assert row[2] == "Meliphagidae"
        assert row[3] is not None and row[3] != ""

    def test_all_orders_have_chinese_name(self, db: sqlite3.Connection) -> None:
        missing = db.execute(
            "SELECT DISTINCT order_sci FROM taxon "
            "WHERE order_sci IS NOT NULL AND (order_zh IS NULL OR order_zh = '')"
        ).fetchall()
        assert missing == [], f"Orders missing Chinese name: {missing}"


class TestRegionChecklists:
    def test_au_vic_has_species_and_total(self, db: sqlite3.Connection) -> None:
        total = db.execute(
            "SELECT records FROM region_total WHERE region = 'AU-VIC'"
        ).fetchone()
        assert total is not None and total[0] > 100_000
        count = db.execute(
            "SELECT COUNT(*) FROM region_species WHERE region = 'AU-VIC'"
        ).fetchone()[0]
        assert count > 300

    def test_region_species_ids_are_valid_class_ids(self, db: sqlite3.Connection) -> None:
        orphans = db.execute(
            "SELECT COUNT(*) FROM region_species rs "
            "LEFT JOIN species s ON s.class_id = rs.class_id "
            "WHERE s.class_id IS NULL"
        ).fetchone()[0]
        assert orphans == 0


class TestRegion:
    def test_au_regions_exist(self, db: sqlite3.Connection) -> None:
        row_au = db.execute("SELECT code FROM region WHERE code = 'AU'").fetchone()
        assert row_au is not None, "Region AU not found"
        row_nsw = db.execute("SELECT code FROM region WHERE code = 'AU-NSW'").fetchone()
        assert row_nsw is not None, "Region AU-NSW not found"


class TestBoundary:
    def test_boundary_row_count(self, db: sqlite3.Connection, src_conn: sqlite3.Connection | None) -> None:
        """Boundary row count should match source ebird_regions.db."""
        ebird_path = _DEFAULT_SRC / "ebird_regions.db"
        if not ebird_path.exists():
            pytest.skip("ebird_regions.db not available")
        src = sqlite3.connect(f"file:{ebird_path}?mode=ro", uri=True)
        expected = src.execute("SELECT COUNT(*) FROM boundaries").fetchone()[0]
        src.close()
        actual = db.execute("SELECT COUNT(*) FROM boundary").fetchone()[0]
        assert actual == expected

    def test_au_nsw_coords_format(self, db: sqlite3.Connection) -> None:
        """AU-NSW boundary coords should be decompressed int32 pairs."""
        row = db.execute(
            "SELECT coords FROM boundary WHERE region = 'AU-NSW' LIMIT 1"
        ).fetchone()
        if row is None:
            pytest.skip("No AU-NSW boundary data")
        coords = row[0]
        assert len(coords) % 8 == 0, "coords length not multiple of 8"
        # First point should be approximately (15351, -2815)
        if len(coords) >= 8:
            import struct
            lon, lat = struct.unpack("<ii", coords[:8])
            # Allow some tolerance — just check it's in the right ballpark
            assert abs(lon - 15351) < 500, f"First lon {lon} not near 15351"
            assert abs(lat - (-2815)) < 500, f"First lat {lat} not near -2815"


class TestFileSize:
    def test_file_size_under_15mb(self, built_db: Path) -> None:
        size = built_db.stat().st_size
        assert size < 15 * 1024 * 1024, f"File size {size} exceeds 15 MB"


class TestMeta:
    def test_meta_keys_present(self, db: sqlite3.Connection) -> None:
        keys = {row[0] for row in db.execute("SELECT key FROM meta")}
        assert "source_bird_reference" in keys
        assert "source_ebird_regions" in keys
        assert "built_at" in keys
        # Attribution keys
        has_ebird_attr = any("ebird" in k.lower() or "cornell" in k.lower() for k in keys)
        has_ne_attr = any("natural" in k.lower() or "earth" in k.lower() for k in keys)
        has_gbif_attr = any("gbif" in k.lower() for k in keys)
        assert has_ebird_attr, "No eBird attribution in meta"
        assert has_ne_attr, "No Natural Earth attribution in meta"
        assert has_gbif_attr, "No GBIF attribution in meta"


class TestShippable:
    def test_journal_mode_is_delete(self, built_db: Path) -> None:
        """The bundled file is read-only in the app; WAL would need a -shm file."""
        with open(built_db, "rb") as f:
            header = f.read(20)
        assert header[18:20] == b"\x01\x01"
        assert not built_db.with_name(built_db.name + "-wal").exists()

    def test_opens_immutable_readonly(self, built_db: Path) -> None:
        conn = sqlite3.connect(f"file:{built_db}?mode=ro&immutable=1", uri=True)
        assert conn.execute("SELECT count(*) FROM species").fetchone()[0] > 10000
        conn.close()
