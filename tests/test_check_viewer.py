"""看图版安装包检查脚本的回归测试 / Regression tests for the viewer package checker."""

import plistlib
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "app" / "scripts" / "check_viewer.py"


def run(app: Path, *extra: str) -> subprocess.CompletedProcess:
    """运行检查脚本 / Runs the checker on `app`."""
    return subprocess.run(
        [sys.executable, str(SCRIPT), "--app", str(app), *extra], capture_output=True, text=True, encoding="utf-8"
    )


@pytest.fixture
def app(tmp_path: Path) -> Path:
    """一个干净的假安装目录 / A clean stand-in for an installed app."""
    app_dir = tmp_path / "SuperPicky Viewer.app"
    for rel in ("Contents/MacOS/superpicky-viewer", "Contents/Resources/resources/geo_ref.sqlite", "Contents/Resources/exiftool/exiftool"):
        f = app_dir / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x" * 100)
    return app_dir


def test_clean_app_passes(app: Path) -> None:
    out = run(app)
    assert out.returncode == 0, out.stdout + out.stderr


@pytest.mark.parametrize(
    "rel",
    [
        "Contents/Resources/models/yolo11l-seg.onnx",
        "Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine",
        "Contents/Resources/resources/species_ref.sqlite",
        "Contents/Resources/SuperBirdIDPlugin.lrplugin/Info.lua",
        "Contents/Resources/resources/sounds/done.wav",
    ],
)
def test_culling_files_are_refused(app: Path, rel: str) -> None:
    f = app / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(b"x")
    out = run(app)
    assert out.returncode == 1
    assert f.name in out.stdout


def test_culling_code_in_the_program_is_refused(app: Path) -> None:
    """程序本体里有引擎或识鸟端口的字样，说明选鸟代码编进来了。

    Engine names inside the program mean the culling code was compiled in.
    """
    (app / "Contents/MacOS/superpicky-viewer").write_bytes(b"\x00abc SuperPickyEngine \x00")
    out = run(app)
    assert out.returncode == 1
    assert "SuperPickyEngine" in out.stdout


def test_culling_words_in_info_plist_are_refused(app: Path) -> None:
    """Info.plist 里的文字会出现在系统界面里 / Info.plist texts show up in the system's own screens."""
    plist = app / "Contents/Info.plist"
    plist.write_bytes(plistlib.dumps({"CFBundleName": "SuperPicky"}))
    out = run(app)
    assert out.returncode == 1
    assert "CFBundleName" in out.stdout
    plist.write_bytes(plistlib.dumps({"CFBundleName": "SuperPicky Viewer", "NSHighResolutionCapable": True}))
    assert run(app).returncode == 0


def test_controlling_other_apps_is_refused(app: Path) -> None:
    """看图版不控制别的程序，不该申请这项权限 / The viewer controls no other app, so it must not ask to."""
    (app / "Contents/Info.plist").write_bytes(plistlib.dumps({"NSAppleEventsUsageDescription": "SuperPicky Viewer writes titles"}))
    out = run(app)
    assert out.returncode == 1
    assert "NSAppleEventsUsageDescription" in out.stdout


def test_photos_import_code_is_refused(app: Path) -> None:
    (app / "Contents/MacOS/superpicky-viewer").write_bytes(b"\x00tell application \"/System/Applications/Photos.app\"\x00")
    assert run(app).returncode == 1


def test_size_limit(app: Path) -> None:
    (app / "Contents/MacOS/superpicky-viewer").write_bytes(b"x" * 2_000_000)
    assert run(app, "--max-mb", "1").returncode == 1
    assert run(app, "--max-mb", "3").returncode == 0


@pytest.mark.parametrize("missing", ["Contents/Resources/resources/geo_ref.sqlite", "Contents/Resources/exiftool/exiftool"])
def test_missing_parts_are_refused(app: Path, missing: str) -> None:
    (app / missing).unlink()
    assert run(app).returncode == 1


def test_missing_app(tmp_path: Path) -> None:
    assert run(tmp_path / "none.app").returncode == 1


def test_its_own_name_and_identifier_are_allowed(app: Path) -> None:
    """自己的名字里有 SuperPicky，不算选鸟内容；完整版的名字仍然不行 / Its own name is fine, the full edition's is not."""
    plist = app / "Contents/Info.plist"
    own = {"CFBundleName": "SuperPicky Viewer", "CFBundleIdentifier": "com.jamesphotography.superpicky.viewer",
           "CFBundleExecutable": "superpicky-viewer"}
    plist.write_bytes(plistlib.dumps(own))
    assert run(app).returncode == 0
    plist.write_bytes(plistlib.dumps(own | {"CFBundleName": "SuperPicky"}))
    out = run(app)
    assert out.returncode == 1 and "CFBundleName" in out.stdout
