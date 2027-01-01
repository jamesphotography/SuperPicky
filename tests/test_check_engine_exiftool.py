# -*- coding: utf-8 -*-
"""
安装后检查：引擎用的必须是安装包里唯一的那份 ExifTool。
Post-install check: the engine must use the installer's single ExifTool.
"""
import importlib.util
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "app" / "scripts" / "check_engine.py"
EXE = "exiftool.exe" if sys.platform == "win32" else "exiftool"


@pytest.fixture(scope="module")
def check_engine():
    spec = importlib.util.spec_from_file_location("check_engine", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _touch(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"")
    return path


@pytest.fixture
def installed(tmp_path):
    """安装好的目录：引擎 + 外壳那份 ExifTool / An installed tree: engine plus the shell's ExifTool."""
    root = tmp_path / "慧眼 选鸟"
    engine = _touch(root / "engine" / "SuperPickyEngine" / "SuperPickyEngine")
    return engine, _touch(root / "exiftool" / EXE)


def test_shell_copy_is_accepted(check_engine, installed):
    engine, shell_copy = installed
    assert check_engine.installed_exiftool_problem(engine, str(shell_copy)) is None


def test_exiftool_from_elsewhere_is_reported(check_engine, installed, tmp_path):
    engine, _ = installed
    system_copy = _touch(tmp_path / "bin" / EXE)
    assert str(system_copy) in check_engine.installed_exiftool_problem(engine, str(system_copy))


def test_missing_shell_copy_is_reported(check_engine, installed):
    engine, shell_copy = installed
    shell_copy.unlink()
    assert check_engine.installed_exiftool_problem(engine, str(shell_copy))


@pytest.mark.parametrize("folder", ["exiftools_mac", "exiftools_win"])
def test_second_copy_inside_the_engine_is_reported(check_engine, installed, folder):
    engine, shell_copy = installed
    (engine.parent / "_internal" / folder).mkdir(parents=True)
    assert folder in check_engine.installed_exiftool_problem(engine, str(shell_copy))
