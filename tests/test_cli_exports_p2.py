#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
tools/cli_exports.py P2 回归测试：
1. _publish 在 os.link 遇到 ENOTSUP/EPERM（模拟 ExFAT/FAT32）时降级为存在检查 + os.replace；
2. _load_photos 在 WAL 只读打开报 readonly/unable to open 时自动回退到 immutable=1。

P2 regression tests for tools/cli_exports.py:
1. _publish falls back to existence check + os.replace when os.link raises ENOTSUP/EPERM;
2. _load_photos falls back to mode=ro&immutable=1 on read-only WAL open failure.
"""

import errno
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core.superpicky_dir import SUPERPICKY_DIRNAME
from tools.cli_exports import _load_photos, _publish
from tools.report_db import ReportDB


class TestCliExportsP2(unittest.TestCase):
    """cli_exports P2 回归测试 / cli_exports P2 regression tests."""

    def test_publish_falls_back_when_link_unsupported_on_exfat(self) -> None:
        """os.link 报 ENOTSUP 时应降级为 os.replace，且目标已存在时仍拒绝覆盖。"""
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "report.html"

            def _enotsup(_src, _dst):
                raise OSError(errno.ENOTSUP, "Operation not supported")

            with patch("tools.cli_exports.os.link", side_effect=_enotsup):
                _publish(out, force=False, write=lambda p: Path(p).write_text("ok", encoding="utf-8"))
                self.assertEqual(out.read_text(encoding="utf-8"), "ok")

                # 目标已存在且 force=False 时，降级分支也必须拒绝覆盖
                with self.assertRaises(ValueError):
                    _publish(out, force=False, write=lambda p: Path(p).write_text("new", encoding="utf-8"))
                self.assertEqual(out.read_text(encoding="utf-8"), "ok")

    def test_load_photos_falls_back_to_immutable_on_readonly_wal_error(self) -> None:
        """mode=ro 报 readonly database 时应自动以 mode=ro&immutable=1 成功读取。"""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sp_dir = root / SUPERPICKY_DIRNAME
            sp_dir.mkdir(parents=True, exist_ok=True)
            db_path = sp_dir / ReportDB.DB_FILENAME

            conn = sqlite3.connect(db_path)
            conn.execute("CREATE TABLE photos (filename TEXT, rating INTEGER)")
            conn.execute("INSERT INTO photos (filename, rating) VALUES ('DSC_0001.NEF', 3)")
            conn.commit()
            conn.close()

            real_connect = sqlite3.connect
            seen_uris: list[str] = []

            def _fake_connect(target, *args, **kwargs):
                seen_uris.append(str(target))
                if "immutable=1" not in str(target):
                    raise sqlite3.OperationalError("attempt to write a readonly database")
                return real_connect(target, *args, **kwargs)

            with patch("tools.cli_exports.sqlite3.connect", side_effect=_fake_connect):
                rows = _load_photos(root)

            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["filename"], "DSC_0001.NEF")
            self.assertTrue(any("immutable=1" in u for u in seen_uris))


if __name__ == "__main__":
    unittest.main()
