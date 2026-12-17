# -*- coding: utf-8 -*-
"""
「查看结果」改用 Birdsville 的路由回归测试（SuperPicky 5 整合阶段 A，方案 B）：

- 处理完成自动打开：装了够新的 Birdsville 就用它，否则照旧（内置浏览器 / 访达），
  自动打开从不弹下载提示；Birdsville 启动失败回退旧方式并记日志；
- 点「查看结果」：可用 → Birdsville；没装 / 太旧 → 提示下载，可选「用旧方式查看」，
  勾「不再提示」后以后直接走旧方式；
- 多目录模式一律走旧浏览器（Birdsville 没有目录标签）；
- 旧方式按钮只在「查看结果」会走 Birdsville 时出现，文字随「保留预览图」设置。

Routing tests for viewing results in Birdsville (integration stage A, option B).
"""
import os
import sys
from pathlib import Path
from typing import List, Optional

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

import pytest  # noqa: E402
from PySide6.QtWidgets import QApplication  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from core import birdsville_launcher as bl  # noqa: E402

_APP = bl.BirdsvilleApp(path="/Applications/Birdsville.app", version=(0, 4, 0))


class _Dlg:
    """替身提示框：exec() 时按预设返回选择与勾选 / Stand-in prompt with preset answers."""

    next_choice: Optional[str] = "legacy"
    next_checked = False
    instances: List["_Dlg"] = []

    def __init__(self, parent=None, title="", message="", buttons=None,
                 default_key=None, links=None, checkbox_text=None):
        self.title, self.message, self.buttons = title, message, buttons
        self.checkbox_text = checkbox_text
        self.choice = None
        self.checked = False
        _Dlg.instances.append(self)

    def exec(self):
        self.choice = _Dlg.next_choice
        self.checked = _Dlg.next_checked
        return 0


@pytest.fixture
def win(tmp_path, monkeypatch):
    """
    构造主窗口，记录 Birdsville 启动、旧方式打开、下载页打开三类动作。

    返回:
    tuple: (窗口, 记录 dict)

    Main window with Birdsville launches, legacy opens and URL opens recorded.
    """
    from ui import custom_dialogs as cd
    from ui.main_window import SuperPickyMainWindow
    from PySide6.QtGui import QDesktopServices

    QApplication.instance() or QApplication([])
    rec = {"launch": [], "browser": [], "finder": [], "url": [], "log": []}
    monkeypatch.setattr(bl, "launch", lambda app, folder, **kw: rec["launch"].append((app.path, folder)))
    monkeypatch.setattr(QDesktopServices, "openUrl", staticmethod(lambda url: rec["url"].append(url.toString())))
    _Dlg.instances = []
    _Dlg.next_choice, _Dlg.next_checked = "legacy", False
    monkeypatch.setattr(cd, "DeleteConfirmDialog", _Dlg)

    cls = SuperPickyMainWindow
    monkeypatch.setattr(cls, "_auto_open_results", lambda self, path=None: rec["browser"].append(path))
    monkeypatch.setattr(cls, "_open_finder_results", lambda self, path=None: rec["finder"].append(path))
    w = cls()
    folder = tmp_path / "鸟片 2026-12-17"
    folder.mkdir()
    w.directory_path = str(folder)
    monkeypatch.setattr(w, "_log", lambda msg, level="info": rec["log"].append((level, msg)))
    yield w, rec
    w.close()


def _installed(monkeypatch, status: str = bl.STATUS_OK, app: Optional[bl.BirdsvilleApp] = _APP) -> None:
    """让 find_installed 返回指定结果 / Make find_installed return the given lookup."""
    monkeypatch.setattr(bl, "find_installed", lambda: bl.Lookup(status, app))


def test_after_run_opens_birdsville_when_installed(win, monkeypatch):
    """处理完成：装了 Birdsville → 只用它打开，不开旧浏览器、不隐藏主窗口。"""
    w, rec = win
    _installed(monkeypatch)
    w.show()
    w._open_results_after_run()
    assert rec["launch"] == [(_APP.path, w.directory_path)]
    assert rec["browser"] == [] and rec["finder"] == []
    assert w.isVisible()
    assert any(w.directory_path in m for _, m in rec["log"])


@pytest.mark.parametrize("keep_temp, expected", [(True, "browser"), (False, "finder")])
def test_after_run_without_birdsville_keeps_old_way(win, monkeypatch, keep_temp, expected):
    """处理完成：没装 Birdsville → 按「保留预览图」走旧方式，且不弹下载提示。"""
    w, rec = win
    w.config.set_keep_temp_files(keep_temp)
    w._open_results_after_run()
    assert rec[expected] == [None]
    assert rec["launch"] == []
    assert _Dlg.instances == []


def test_after_run_too_old_keeps_old_way_without_prompt(win, monkeypatch):
    """处理完成：Birdsville 太旧 → 照旧，不弹提示（提示只在主动点击时出现）。"""
    w, rec = win
    _installed(monkeypatch, bl.STATUS_TOO_OLD, bl.BirdsvilleApp("/Applications/Birdsville.app", (0, 3, 1)))
    w.config.set_keep_temp_files(True)
    w._open_results_after_run()
    assert rec["browser"] == [None] and rec["launch"] == [] and _Dlg.instances == []


def test_launch_failure_falls_back_and_logs(win, monkeypatch):
    """Birdsville 启动失败 → 回退旧方式，并记一条点名 Birdsville 的警告。"""
    w, rec = win
    _installed(monkeypatch)

    def boom(app, folder, **kw):
        raise OSError("no such app")

    monkeypatch.setattr(bl, "launch", boom)
    w.config.set_keep_temp_files(False)
    w._open_results_after_run()
    assert rec["finder"] == [None]
    assert any(level == "warning" and "Birdsville" in msg for level, msg in rec["log"])


def test_view_click_opens_birdsville(win, monkeypatch):
    """点「查看结果」：可用 → Birdsville，不弹提示。"""
    w, rec = win
    _installed(monkeypatch)
    w._open_results_smart()
    assert rec["launch"] == [(_APP.path, w.directory_path)]
    assert _Dlg.instances == []


def test_view_click_missing_prompts_then_old_way(win, monkeypatch):
    """点「查看结果」：没装 → 提示；选「用旧方式查看」→ 旧方式；没勾选就下次还问。"""
    w, rec = win
    w.config.set_keep_temp_files(True)
    w._open_results_smart()
    assert len(_Dlg.instances) == 1
    keys = [b[0] for b in _Dlg.instances[0].buttons]
    assert keys == ["legacy", "download"]
    assert rec["browser"] == [None] and rec["url"] == []
    assert w.config.birdsville_prompt_dismissed is False


def test_view_click_download_opens_page_only(win, monkeypatch):
    """选「下载 Birdsville」→ 用浏览器打开下载页，不再打开旧浏览器。"""
    w, rec = win
    _Dlg.next_choice = "download"
    w._open_results_smart()
    assert rec["url"] == [bl.DOWNLOAD_URL]
    assert rec["browser"] == [] and rec["finder"] == []


def test_view_click_escape_does_nothing(win, monkeypatch):
    """Esc / 关窗 → 什么都不打开，也不记「不再提示」。"""
    w, rec = win
    _Dlg.next_choice, _Dlg.next_checked = None, True
    w._open_results_smart()
    assert rec["url"] == [] and rec["browser"] == [] and rec["finder"] == []
    assert w.config.birdsville_prompt_dismissed is False


def test_dont_ask_again_is_remembered(win, monkeypatch):
    """勾「不再提示」后，以后点「查看结果」直接走旧方式，不再弹提示。"""
    w, rec = win
    w.config.set_keep_temp_files(False)
    _Dlg.next_checked = True
    w._open_results_smart()
    assert w.config.birdsville_prompt_dismissed is True
    w._open_results_smart()
    assert len(_Dlg.instances) == 1
    assert rec["finder"] == [None, None]


def test_too_old_prompt_names_versions(win, monkeypatch):
    """太旧时提示里写出已装版本和最低版本。"""
    w, rec = win
    _installed(monkeypatch, bl.STATUS_TOO_OLD, bl.BirdsvilleApp("/Applications/Birdsville.app", (0, 3, 1)))
    w._open_results_smart()
    msg = _Dlg.instances[0].message
    assert "0.3.1" in msg and ".".join(map(str, bl.MIN_VERSION)) in msg


def test_multi_folder_mode_stays_on_old_browser(win, monkeypatch):
    """多目录模式：即使装了 Birdsville 也用旧浏览器的目录标签，不启动 Birdsville。"""
    w, rec = win
    _installed(monkeypatch)
    monkeypatch.setattr(w, "_is_multi_mode", lambda: True)
    w.config.set_keep_temp_files(True)
    w._open_results_smart()
    w._open_results_after_run()
    assert rec["launch"] == []
    assert rec["browser"] == [None, None]


def test_legacy_button_follows_birdsville_and_setting(win, monkeypatch):
    """旧方式按钮：Birdsville 可用且有结果时出现，文字随「保留预览图」；没装时隐藏。"""
    w, rec = win
    _installed(monkeypatch)
    w.config.set_keep_temp_files(True)
    w._update_action_buttons("has_results")
    assert w.legacy_results_btn.isVisibleTo(w)
    assert w.legacy_results_btn.text() == w.i18n.t("labels.view_results_legacy_browser")
    w.config.set_keep_temp_files(False)
    w._update_action_buttons("has_incremental", new_count=3)
    finder_key = "labels.view_results_in_explorer" if sys.platform == "win32" else "labels.view_results_in_finder"
    assert w.legacy_results_btn.text() == w.i18n.t(finder_key)
    w._update_action_buttons("processing")
    assert not w.legacy_results_btn.isVisibleTo(w)
    _installed(monkeypatch, bl.STATUS_MISSING, None)
    w._update_action_buttons("has_results")
    assert not w.legacy_results_btn.isVisibleTo(w)


def test_dismissed_flag_survives_restore_defaults():
    """「不再提示」属于一次性提示标记，恢复默认设置时保留（CLAUDE.md 约定）。"""
    from advanced_config import AdvancedConfig
    assert "birdsville_prompt_dismissed" in AdvancedConfig.PRESERVE_ON_RESET
    assert AdvancedConfig.DEFAULT_CONFIG["birdsville_prompt_dismissed"] is False
