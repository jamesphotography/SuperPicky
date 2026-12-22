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
    _run(tmp_path, "no")
    assert not (tmp_path / "asked").exists()
    assert (target / "Info.lua").read_bytes() == (REPO_ROOT / PLUGIN / "Info.lua").read_bytes()
