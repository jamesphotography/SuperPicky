# -*- coding: utf-8 -*-
"""
core.birdsville_launcher 的回归测试：查找已安装的 Birdsville、判断版本是否够新、
拼出启动命令。全部用临时目录与注入的平台/环境，不依赖本机是否真的装了 Birdsville。

Regression tests for core.birdsville_launcher: locating an installed Birdsville,
checking its version, and building the launch command. Everything uses temp
folders and injected platform/env, independent of whether Birdsville is installed.
"""

import plistlib
import subprocess
from pathlib import Path
from typing import List, Optional, Tuple

import pytest

from core import birdsville_launcher as bl


def _make_mac_app(root: Path, version: Optional[str]) -> Path:
    """
    在 root 下造一个最小的 Birdsville.app（只有 Info.plist）。

    参数:
    root (Path): 放 .app 的目录
    version (Optional[str]): CFBundleShortVersionString；None 表示不写该键

    返回:
    Path: .app 路径

    Build a minimal Birdsville.app (Info.plist only) under root.
    """
    app = root / "Birdsville.app"
    (app / "Contents").mkdir(parents=True)
    info = {"CFBundleName": "Birdsville"}
    if version is not None:
        info["CFBundleShortVersionString"] = version
    with open(app / "Contents" / "Info.plist", "wb") as f:
        plistlib.dump(info, f)
    return app


@pytest.mark.parametrize(
    "text, expected",
    [
        ("0.3.2", (0, 3, 2)),
        ("1.0", (1, 0, 0)),
        ("0.4.0-rc1", (0, 4, 0)),
        (" 2.10.3 ", (2, 10, 3)),
        ("", None),
        ("abc", None),
        (None, None),
    ],
)
def test_parse_version(text: Optional[str], expected: Optional[Tuple[int, int, int]]) -> None:
    """版本号解析：补齐三段、忽略预发布后缀、坏值返回 None。"""
    assert bl.parse_version(text) == expected


def test_mac_finds_app_in_applications(tmp_path: Path) -> None:
    """macOS：/Applications 下够新的 Birdsville.app 判为可用。"""
    apps = tmp_path / "Applications"
    app = _make_mac_app(apps, "0.4.0")
    found = bl.find_birdsville(system="Darwin", env={}, home=str(tmp_path / "home"),
                               mac_app_dirs=[str(apps)])
    assert found.status == bl.STATUS_OK
    assert found.app is not None and found.app.path == str(app)
    assert found.app.version == (0, 4, 0)


def test_mac_user_applications_folder(tmp_path: Path) -> None:
    """macOS：~/Applications 里的也能找到（/Applications 没有时）。"""
    home = tmp_path / "home"
    app = _make_mac_app(home / "Applications", "0.3.2")
    found = bl.find_birdsville(system="Darwin", env={}, home=str(home),
                               mac_app_dirs=[str(tmp_path / "nothing")])
    assert found.status == bl.STATUS_OK
    assert found.app.path == str(app)


def test_mac_old_version_is_too_old(tmp_path: Path) -> None:
    """0.3.1 及以前不支持「启动时打开指定文件夹」，判为太旧。"""
    apps = tmp_path / "Applications"
    _make_mac_app(apps, "0.3.1")
    found = bl.find_birdsville(system="Darwin", env={}, home=str(tmp_path),
                               mac_app_dirs=[str(apps)])
    assert found.status == bl.STATUS_TOO_OLD
    assert found.app.version == (0, 3, 1)


def test_newer_copy_wins_over_old_one(tmp_path: Path) -> None:
    """同时有旧版和新版时用新版，不因先找到旧版就报太旧。"""
    old_dir, new_dir = tmp_path / "a", tmp_path / "b"
    _make_mac_app(old_dir, "0.3.1")
    new_app = _make_mac_app(new_dir, "0.4.0")
    found = bl.find_birdsville(system="Darwin", env={}, home=str(tmp_path),
                               mac_app_dirs=[str(old_dir), str(new_dir)])
    assert found.status == bl.STATUS_OK
    assert found.app.path == str(new_app)


def test_mac_missing(tmp_path: Path) -> None:
    """哪里都没有时返回 missing。"""
    found = bl.find_birdsville(system="Darwin", env={}, home=str(tmp_path),
                               mac_app_dirs=[str(tmp_path / "x")])
    assert found.status == bl.STATUS_MISSING
    assert found.app is None


def test_unreadable_version_is_still_usable(tmp_path: Path) -> None:
    """读不到版本号时不拦截（照常启动），只是版本记为 None。"""
    apps = tmp_path / "Applications"
    _make_mac_app(apps, None)
    found = bl.find_birdsville(system="Darwin", env={}, home=str(tmp_path),
                               mac_app_dirs=[str(apps)])
    assert found.status == bl.STATUS_OK
    assert found.app.version is None


def test_env_override_is_checked_first(tmp_path: Path) -> None:
    """开发用的环境变量指向的副本优先于 /Applications。"""
    dev = _make_mac_app(tmp_path / "dev", "0.4.0")
    _make_mac_app(tmp_path / "Applications", "0.5.0")
    found = bl.find_birdsville(system="Darwin", env={bl.ENV_OVERRIDE: str(dev)},
                               home=str(tmp_path), mac_app_dirs=[str(tmp_path / "Applications")])
    assert found.app.path == str(dev)


def test_windows_candidates_and_version_reader(tmp_path: Path) -> None:
    """Windows：按 LOCALAPPDATA（NSIS 默认）→ ProgramFiles（MSI 默认）找 birdsville.exe。"""
    local = tmp_path / "Local"
    exe = local / "Birdsville" / "birdsville.exe"
    exe.parent.mkdir(parents=True)
    exe.write_bytes(b"MZ")
    seen: List[str] = []

    def reader(path: str) -> Optional[Tuple[int, int, int]]:
        seen.append(path)
        return (0, 4, 0)

    env = {"LOCALAPPDATA": str(local), "ProgramFiles": str(tmp_path / "PF")}
    found = bl.find_birdsville(system="Windows", env=env, home=str(tmp_path),
                               version_reader=reader)
    assert found.status == bl.STATUS_OK
    assert found.app.path == str(exe)
    assert seen == [str(exe)]


def test_windows_missing_when_no_exe(tmp_path: Path) -> None:
    """Windows：目录在但没有 exe 也算没装。"""
    (tmp_path / "Local" / "Birdsville").mkdir(parents=True)
    env = {"LOCALAPPDATA": str(tmp_path / "Local")}
    found = bl.find_birdsville(system="Windows", env=env, home=str(tmp_path),
                               version_reader=lambda p: (9, 9, 9))
    assert found.status == bl.STATUS_MISSING


def test_launch_command_per_platform(tmp_path: Path) -> None:
    """macOS 经 `open -a` 交给系统（已开着时由系统转给现有窗口）；Windows 直接带目录启动 exe。"""
    app = bl.BirdsvilleApp(path="/Applications/Birdsville.app", version=(0, 4, 0))
    assert bl.launch_command(app, "/照片/2026-12-17", system="Darwin") == [
        "open", "-a", "/Applications/Birdsville.app", "/照片/2026-12-17"]
    win = bl.BirdsvilleApp(path=r"C:\Users\a\AppData\Local\Birdsville\birdsville.exe", version=None)
    assert bl.launch_command(win, r"D:\鸟\12-17", system="Windows") == [
        r"C:\Users\a\AppData\Local\Birdsville\birdsville.exe", r"D:\鸟\12-17"]


def test_launch_detaches_from_superpicky(tmp_path: Path) -> None:
    """启动的 Birdsville 与 SuperPicky 脱钩：不接管道、不继承句柄（SuperPicky 退出不影响它）。"""
    calls = []

    def fake_popen(cmd, **kwargs):
        calls.append((cmd, kwargs))
        return None

    app = bl.BirdsvilleApp(path="/Applications/Birdsville.app", version=(0, 4, 0))
    bl.launch(app, str(tmp_path), system="Darwin", popen=fake_popen)
    cmd, kwargs = calls[0]
    assert cmd[:2] == ["open", "-a"]
    assert kwargs["stdin"] is subprocess.DEVNULL
    assert kwargs["stdout"] is subprocess.DEVNULL
    assert kwargs["stderr"] is subprocess.DEVNULL
    assert kwargs["close_fds"] is True
    assert "creationflags" not in kwargs


def test_launch_windows_uses_detached_flags(tmp_path: Path) -> None:
    """Windows 用 DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP，不弹控制台、不随父进程组结束。"""
    calls = []
    app = bl.BirdsvilleApp(path=r"C:\B\birdsville.exe", version=None)
    bl.launch(app, str(tmp_path), system="Windows", popen=lambda cmd, **kw: calls.append(kw))
    assert calls[0]["creationflags"] == bl.WINDOWS_DETACHED_FLAGS


def test_launch_rejects_missing_folder(tmp_path: Path) -> None:
    """目标目录不存在时抛 FileNotFoundError，不去启动 Birdsville。"""
    app = bl.BirdsvilleApp(path="/Applications/Birdsville.app", version=(0, 4, 0))
    with pytest.raises(FileNotFoundError):
        bl.launch(app, str(tmp_path / "gone"), system="Darwin",
                  popen=lambda *a, **k: pytest.fail("must not launch"))
