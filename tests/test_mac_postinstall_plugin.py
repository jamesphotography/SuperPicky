# -*- coding: utf-8 -*-
"""
Mac 安装脚本装 Lightroom 插件的部分：在假用户目录里实跑，系统命令用替身。

The Lightroom part of the Mac postinstall script, run against a fake home with stubbed
system commands.
"""
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPT = REPO_ROOT / "app" / "packaging" / "mac" / "scripts" / "postinstall"
PLUGIN = "SuperBirdIDPlugin.lrplugin"

pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="macOS installer script")


def _run(tmp_path: Path, answer: str) -> Path:
    """
    跑一次安装脚本 / Run the script once.

    参数 / Parameters:
        tmp_path (Path): 临时目录，home/ 是假的用户目录 / Temp dir; home/ is the fake home.
        answer (str): 询问窗口的回答 / Answer given in the dialog.

    返回 / Returns:
        Path: 假目录里的 Lightroom 文件夹 / The fake Lightroom folder.
    """
    home, bin_dir = tmp_path / "home", tmp_path / "bin"
    resources = tmp_path / "vol/Applications/SuperPicky.app/Contents/Resources"
    shutil.copytree(REPO_ROOT / PLUGIN, resources / PLUGIN, dirs_exist_ok=True)
    bin_dir.mkdir(exist_ok=True)
    stubs = {
        "stat": "echo tester",
        "id": "echo 501",
        "sudo": f'echo "$2" >> "{tmp_path}/sudo"; shift 2; exec "$@"',
        "launchctl": 'shift 6; exec "$@"',  # asuser UID sudo -u USER -H cmd…
        "dscl": f'echo "NFSHomeDirectory: {home}"',
        "defaults": "printf '(\\n    \"zh-Hans-AU\",\\n)\\n'",
        "osascript": f'echo "$@" >> "{tmp_path}/asked"; echo {answer}',
    }
    for name, body in stubs.items():
        (bin_dir / name).write_text(f"#!/bin/bash\n{body}\n", encoding="utf-8")
        (bin_dir / name).chmod(0o755)
    env = dict(os.environ, PATH=f"{bin_dir}:/usr/bin:/bin:/usr/sbin:/sbin")
    res = subprocess.run(["/bin/bash", str(SCRIPT), "pkg", "/", str(tmp_path / "vol")], env=env, timeout=30)
    assert res.returncode == 0
    return home / "Library/Application Support/Adobe/Lightroom"


def test_asks_then_installs(tmp_path: Path) -> None:
    """有 Lightroom、没装过插件：用系统语言询问，同意后装好插件与预设 / Ask, then install."""
    lightroom = tmp_path / "home/Library/Application Support/Adobe/Lightroom"
    lightroom.mkdir(parents=True)
    _run(tmp_path, "yes")
    assert "要安装 SuperPicky 插件吗" in (tmp_path / "asked").read_text(encoding="utf-8")
    assert sorted(p.name for p in (lightroom / "Modules" / PLUGIN).iterdir()) == sorted(
        p.name for p in (REPO_ROOT / PLUGIN).iterdir())
    assert (lightroom / "Export Presets/User Presets/SuperPicky.lrtemplate").is_file()


def test_declined_or_no_lightroom_changes_nothing(tmp_path: Path) -> None:
    """没有 Lightroom 不询问；拒绝后什么都不装 / No Lightroom: no question; declined: no files."""
    lightroom = _run(tmp_path, "yes")
    assert not lightroom.exists() and not (tmp_path / "asked").exists()
    lightroom.mkdir(parents=True)
    _run(tmp_path, "no")
    assert (tmp_path / "asked").exists() and not list(lightroom.iterdir())


def test_existing_plugin_is_updated_without_asking(tmp_path: Path) -> None:
    """装过的直接更新，不打扰 / An installed plug-in is updated silently."""
    target = tmp_path / "home/Library/Application Support/Adobe/Lightroom/Modules" / PLUGIN
    target.mkdir(parents=True)
    (target / "Info.lua").write_text("old", encoding="utf-8")
    (target / "TranslatedStrings_zh_CN.txt").write_text("old", encoding="utf-8")
    _run(tmp_path, "no")
    assert not (tmp_path / "asked").exists()
    assert (target / "Info.lua").read_bytes() == (REPO_ROOT / PLUGIN / "Info.lua").read_bytes()
    # 旧的 zh_CN 文件名不能留下 / The old zh_CN file name must not survive
    assert sorted(p.name for p in target.iterdir()) == sorted(p.name for p in (REPO_ROOT / PLUGIN).iterdir())


def test_copy_inside_lightroom_app_is_updated(tmp_path: Path) -> None:
    """4.x 装进 Lightroom 程序包的那份也更新，且不再询问 / 4.x's copy inside the Lightroom app is updated too."""
    (tmp_path / "home/Library/Application Support/Adobe/Lightroom").mkdir(parents=True)
    plugins = tmp_path / "vol/Applications/Adobe Lightroom Classic/Adobe Lightroom Classic.app/Contents/PlugIns"
    (plugins / PLUGIN).mkdir(parents=True)
    (plugins / PLUGIN / "TranslatedStrings_zh_CN.txt").write_text("old", encoding="utf-8")
    lightroom = _run(tmp_path, "no")
    assert not (tmp_path / "asked").exists() and not (lightroom / "Modules").exists()
    assert sorted(p.name for p in (plugins / PLUGIN).iterdir()) == sorted(
        p.name for p in (REPO_ROOT / PLUGIN).iterdir())
    assert set((tmp_path / "sudo").read_text(encoding="utf-8").split()) == {"#tester"}  # 目录所有者 / the owner


def test_copy_inside_lightroom_app_with_symlinks_is_left_alone(tmp_path: Path) -> None:
    """目录里有符号链接就不写，免得写到别处 / A folder holding symlinks is never written through."""
    victim = tmp_path / "victim"
    victim.write_text("keep", encoding="utf-8")
    inside = (tmp_path / "vol/Applications/Adobe Lightroom Classic/Adobe Lightroom Classic.app/Contents/PlugIns" / PLUGIN)
    inside.mkdir(parents=True)
    (inside / "Info.lua").symlink_to(victim)
    _run(tmp_path, "no")
    assert victim.read_text(encoding="utf-8") == "keep" and len(list(inside.iterdir())) == 1
