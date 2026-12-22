# -*- coding: utf-8 -*-
"""引擎包附带各 Python 依赖的许可证文件。/ The engine package carries its dependencies' licence files."""
import importlib.util
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location("engine_licenses", ROOT / "app/scripts/engine_licenses.py")
engine_licenses = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(engine_licenses)


def test_collects_licence_files_of_installed_packages(tmp_path: Path) -> None:
    lock = tmp_path / "lock.txt"
    lock.write_text("# 注释\nnumpy==2.5.5\nrawpy==0.28.0\nno-such-package==1.0 ; sys_platform == \"win32\"\n", encoding="utf-8")
    pairs = engine_licenses.license_datas(lock)
    targets = {Path(dest) / Path(src).name for src, dest in pairs}
    assert Path("licenses/numpy/LICENSE.txt") in targets
    assert Path("licenses/rawpy/LICENSE.LibRaw") in targets
    assert all(Path(src).is_file() for src, _ in pairs)
    assert len(targets) == len(pairs), "two files would overwrite each other"


def test_real_lock_file_has_no_collisions() -> None:
    pairs = engine_licenses.license_datas(ROOT / "requirements_engine_lock.txt")
    targets = [Path(dest) / Path(src).name for src, dest in pairs]
    assert len(set(targets)) == len(targets)
    assert not any(t.suffix in {".py", ".pyc"} for t in targets)
