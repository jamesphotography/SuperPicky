# -*- coding: utf-8 -*-
"""
ExifTool 唯一查找入口的测试 / Tests for the one place that locates ExifTool.
"""
import shutil
import sys
from pathlib import Path

import pytest

from core.exiftool_locator import find_exiftool

REPO = Path(__file__).resolve().parent.parent
WINDOWS = sys.platform.startswith("win")
EXE = "exiftool.exe" if WINDOWS else "exiftool"
REPO_COPY = REPO / ("exiftools_win" if WINDOWS else "exiftools_mac") / EXE


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    """每个用例都从「没有环境变量、源码运行」开始 / Start without the variable, running from source."""
    monkeypatch.delenv("SUPERPICKY_EXIFTOOL", raising=False)
    monkeypatch.delattr(sys, "_SUPERPICKY_APP_ROOT", raising=False)


def _touch(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"")
    return path


def _freeze(monkeypatch, root: Path) -> None:
    """装成安装在 root 下的打包引擎 / Pretend to be the packaged engine installed under root."""
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable",
                        str(_touch(root / "engine" / "SuperPickyEngine" / "SuperPickyEngine")))


def test_env_var_wins(monkeypatch, tmp_path):
    given = _touch(tmp_path / "慧眼 选鸟" / EXE)
    monkeypatch.setenv("SUPERPICKY_EXIFTOOL", str(given))
    assert find_exiftool() == str(given)


def test_missing_env_target_falls_through(monkeypatch, tmp_path):
    monkeypatch.setenv("SUPERPICKY_EXIFTOOL", str(tmp_path / "没有这个文件"))
    assert find_exiftool() == str(REPO_COPY)


def test_frozen_engine_uses_the_shell_copy(monkeypatch, tmp_path):
    root = (tmp_path / "慧眼 选鸟").resolve()
    _freeze(monkeypatch, root)
    shell_copy = _touch(root / "exiftool" / EXE)
    assert find_exiftool() == str(shell_copy)


def test_source_run_prefers_the_repo_copy(monkeypatch, tmp_path):
    fake = _touch(tmp_path / EXE)
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", str(tmp_path))
    assert shutil.which("exiftool") is not None
    assert find_exiftool() == str(REPO_COPY)


def test_nothing_found_returns_first_candidate(monkeypatch, tmp_path):
    root = tmp_path.resolve()
    _freeze(monkeypatch, root)
    monkeypatch.setattr(shutil, "which", lambda *_a, **_k: None)
    assert find_exiftool() == str(root / "exiftool" / EXE)


def test_old_entry_points_agree(monkeypatch, tmp_path):
    from core.burst_detector import BurstDetector
    from tools.exiftool_manager import ExifToolManager

    given = _touch(tmp_path / EXE)
    monkeypatch.setenv("SUPERPICKY_EXIFTOOL", str(given))
    assert ExifToolManager.__new__(ExifToolManager)._get_exiftool_path() == str(given)
    assert BurstDetector.__new__(BurstDetector)._find_exiftool() == str(given)
