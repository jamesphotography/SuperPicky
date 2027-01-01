# -*- coding: utf-8 -*-
"""
随包数据库必须只读打开 / Bundled databases must be opened read-only.

5.0 引擎装在 SuperPicky.app 包内，macOS「App 管理」会让以读写方式打开包内文件的
进程卡在 open() 上（设置页国家列表永远转圈、留下孤儿进程）。这里记录每次
sqlite3.connect 的参数，断言打开随包库时一律走 `mode=ro` URI。

Since 5.0 the engine lives inside SuperPicky.app; macOS App Management makes a
read-write open of a file inside the bundle hang in open(). Record every
sqlite3.connect call and assert the bundled databases go through a `mode=ro` URI.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import List, Tuple

import pytest

ROOT = Path(__file__).resolve().parent.parent
REGIONS_DB = ROOT / "birdid" / "data" / "ebird_regions.db"
REFERENCE_DB = ROOT / "birdid" / "data" / "bird_reference.sqlite"

_real_connect = sqlite3.connect


@pytest.fixture
def connect_calls(monkeypatch: pytest.MonkeyPatch) -> List[Tuple[str, bool]]:
    """
    把 sqlite3.connect 换成记录参数后再调用原函数的包装。

    返回:
    list[tuple[str, bool]]: 每次调用的 (database 参数, uri 参数)

    Wrap sqlite3.connect to record (database, uri) before delegating.
    """
    calls: List[Tuple[str, bool]] = []

    def _recording_connect(database, *args, **kwargs):
        calls.append((str(database), bool(kwargs.get("uri", False))))
        return _real_connect(database, *args, **kwargs)

    monkeypatch.setattr(sqlite3, "connect", _recording_connect)
    return calls


def _assert_all_readonly(calls: List[Tuple[str, bool]], db_name: str) -> None:
    """
    断言所有指向 db_name 的连接都是只读 URI，且至少有一次。

    Assert every connection to db_name is a read-only URI, and there was one.
    """
    hits = [c for c in calls if db_name in c[0]]
    assert hits, f"没有打开 {db_name} / {db_name} was never opened"
    for database, uri in hits:
        assert uri and "mode=ro" in database, (
            f"{db_name} 以读写方式打开 / opened read-write: {database!r}"
        )


def test_readonly_uri_handles_unicode_and_spaces(tmp_path: Path) -> None:
    """中文与空格路径能被正确编码并真的打开 / Unicode + spaces round-trip."""
    from birdid.readonly_db import connect_bundled_readonly

    target = tmp_path / "中文 目录#1" / "x.db"
    target.parent.mkdir()
    con = _real_connect(str(target))
    con.execute("CREATE TABLE t (v TEXT)")
    con.execute("INSERT INTO t VALUES ('鸟')")
    con.commit()
    con.close()

    ro = connect_bundled_readonly(target)
    try:
        assert ro.execute("SELECT v FROM t").fetchone() == ("鸟",)
        with pytest.raises(sqlite3.OperationalError):
            ro.execute("INSERT INTO t VALUES ('x')")
    finally:
        ro.close()


def test_readonly_missing_file_raises_and_creates_nothing(tmp_path: Path) -> None:
    """只读模式不会新建空库 / Read-only mode never creates an empty DB."""
    from birdid.readonly_db import connect_bundled_readonly

    missing = tmp_path / "nope.db"
    with pytest.raises(sqlite3.OperationalError):
        connect_bundled_readonly(missing)
    assert not missing.exists()


def test_region_data_opens_readonly(connect_calls) -> None:
    from core.region_data import load_regions_data

    data = load_regions_data()
    assert data["countries"]
    _assert_all_readonly(connect_calls, "ebird_regions.db")


def test_geo_filter_opens_readonly(connect_calls) -> None:
    from birdid.geo_filter import RegionFilter

    f = RegionFilter(str(REGIONS_DB))
    assert f.is_available()
    f.close()
    _assert_all_readonly(connect_calls, "ebird_regions.db")


def test_region_locator_opens_readonly(connect_calls) -> None:
    from birdid.region_locator import RegionLocator

    RegionLocator(str(REGIONS_DB))
    _assert_all_readonly(connect_calls, "ebird_regions.db")


def test_bird_database_manager_opens_readonly(connect_calls) -> None:
    from birdid.bird_database_manager import BirdDatabaseManager

    mgr = BirdDatabaseManager(str(REFERENCE_DB))
    mgr.get_bird_by_class_id(0)
    _assert_all_readonly(connect_calls, "bird_reference.sqlite")
