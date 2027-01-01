# -*- coding: utf-8 -*-
"""
Mac 最低系统版本的回归测试：软件自身声明的版本要和安装包、说明一致。

背景：.pkg 安装包要求 macOS 15，软件的 Info.plist 却是 Tauri 默认的 10.13。摄影版是
拖拽安装的 DMG，没有安装器把关，旧系统的用户装得上却没有「需要更新系统」的提示（#182）。

Regression tests for the minimum macOS version. The .pkg asked for macOS 15 while the apps'
own Info.plist kept Tauri's default of 10.13; the Photo edition ships as a DMG with no
installer to check, so older systems got no "needs a newer macOS" message (#182).
"""
import json
import xml.etree.ElementTree as ET
from pathlib import Path

APP = Path(__file__).resolve().parent.parent / "app"
MINIMUM = "15.0"


def _config(name: str) -> dict:
    """
    读一份 Tauri 配置 / Read one Tauri config.

    参数 / Parameters:
    name (str): src-tauri 下的文件名 / File name under src-tauri.

    返回 / Return:
    dict: 配置内容 / The parsed config.
    """
    return json.loads((APP / "src-tauri" / name).read_text(encoding="utf-8"))


def test_both_apps_declare_the_minimum_macos():
    """
    版本写在共用配置里，平台和摄影版的配置不另设。
    Declared once in the shared config; the platform and Photo configs do not override it.
    """
    assert _config("tauri.conf.json")["bundle"]["macOS"]["minimumSystemVersion"] == MINIMUM
    for name in ("tauri.macos.conf.json", "tauri.viewer.conf.json"):
        assert "minimumSystemVersion" not in _config(name)["bundle"].get("macOS", {}), name


def test_installer_asks_for_the_same_version():
    """.pkg 安装包的要求与软件一致 / The .pkg installer asks for the same version."""
    root = ET.parse(APP / "packaging" / "mac" / "distribution.xml").getroot()
    assert [v.get("min") for v in root.iter("os-version")] == [MINIMUM]
