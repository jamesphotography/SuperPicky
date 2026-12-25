# -*- coding: utf-8 -*-
"""
纯净版（SuperPicky Viewer）的签名、dmg 和许可声明。
Signing, the dmg and the license notices of the viewer edition.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
from pathlib import Path
from types import ModuleType

import pytest

ROOT = Path(__file__).resolve().parent.parent
NOTICES = ROOT / "app" / "THIRD_PARTY_NOTICES.viewer.txt"


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("sign_notarize_mac", ROOT / "app/scripts/sign_notarize_mac.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _record(monkeypatch: pytest.MonkeyPatch, mod: ModuleType, out: str = "") -> list[list[str]]:
    """记录全部外部命令，不真的运行 / Record every outside command instead of running it."""
    seen: list[list[str]] = []

    def fake_run(cmd: list[str], **_: object) -> subprocess.CompletedProcess:
        seen.append([str(c) for c in cmd])
        return subprocess.CompletedProcess(cmd, 0, out, "")

    monkeypatch.setattr(mod.subprocess, "run", fake_run)
    return seen


def _app(tmp_path: Path) -> Path:
    app = tmp_path / "SuperPicky Viewer.app"
    (app / "Contents/MacOS").mkdir(parents=True)
    (app / "Contents/MacOS/superpicky-viewer").write_bytes(b"x")
    return app


def test_the_viewer_is_signed_without_entitlements(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    mod = _load()
    seen = _record(monkeypatch, mod)
    app = _app(tmp_path)
    mod.sign_viewer_app(app, "ID")
    signing = [c for c in seen if "--sign" in c]
    assert [c[-1] for c in signing] == [str(app / "Contents/MacOS/superpicky-viewer"), str(app)]
    assert all("runtime" in c and "--entitlements" not in c for c in signing)


def test_a_viewer_that_may_control_other_apps_is_refused(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    mod = _load()
    _record(monkeypatch, mod, "<key>com.apple.security.automation.apple-events</key>")
    with pytest.raises(SystemExit):
        mod.sign_viewer_app(_app(tmp_path), "ID")


def test_the_dmg_holds_the_app_and_an_applications_link(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    mod = _load()
    held: list[str] = []
    seen: list[list[str]] = []

    def fake_run(cmd: list[str], **_: object) -> subprocess.CompletedProcess:
        seen.append([str(c) for c in cmd])
        if cmd[0] == "hdiutil":
            stage = Path(cmd[cmd.index("-srcfolder") + 1])
            held.extend(sorted(p.name for p in stage.iterdir()))
            assert (stage / "Applications").readlink() == Path("/Applications")
        if cmd[0] == "ditto":
            Path(cmd[2]).mkdir()
        return subprocess.CompletedProcess(cmd, 0, "abc1234\n", "")

    monkeypatch.setattr(mod.subprocess, "run", fake_run)
    dmg = mod.build_dmg(_app(tmp_path), tmp_path / "out", "5.1.0", "ID")
    assert dmg.name == "SuperPicky_Viewer_v5.1.0_arm64_abc1234.dmg"
    assert held == ["Applications", "SuperPicky Viewer.app"]
    assert any(c[0] == "codesign" and "--sign" in c and c[-1] == str(dmg) for c in seen)


def test_a_dmg_is_assessed_as_a_disk_image(monkeypatch: pytest.MonkeyPatch) -> None:
    """spctl 对 dmg 和 pkg 的检查方式不同 / spctl checks a dmg differently from a pkg."""
    mod = _load()
    seen = _record(monkeypatch, mod, '{"id": "a"} status: Accepted')
    monkeypatch.setattr(mod.json, "loads", lambda _t: {"id": "a"})
    mod.notarize(Path("a.dmg"), [])
    assert "context:primary-signature" in seen[-1]
    mod.notarize(Path("a.pkg"), [])
    assert "install" in seen[-1]


def test_the_notices_cover_what_is_packed_and_nothing_else() -> None:
    text = NOTICES.read_text(encoding="utf-8")
    for need in ("SuperPicky Viewer", "ExifTool", "libjpeg-turbo", "SQLite", "OpenStreetMap", "AGPL-3.0"):
        assert need in text, need
    for bad in ("BirdTrace", "AviList", "ONNX", "engine package", "Flask"):
        assert bad not in text, bad
    conf = json.loads((ROOT / "app/src-tauri/tauri.viewer.conf.json").read_text(encoding="utf-8"))
    resources = conf["bundle"]["resources"]
    assert resources["../THIRD_PARTY_NOTICES.txt"] is None
    assert resources["../THIRD_PARTY_NOTICES.viewer.txt"] == "THIRD_PARTY_NOTICES.txt"


def test_the_mac_name_is_localized() -> None:
    """访达和程序坞里的名字跟随系统语言 / Finder and the Dock show the name in the system language."""
    conf = json.loads((ROOT / "app/src-tauri/tauri.viewer.conf.json").read_text(encoding="utf-8"))
    names = {"en": "SuperPicky Viewer", "zh-Hans": "SuperPicky 纯净版", "zh-Hant": "SuperPicky 純淨版"}
    files = conf["bundle"]["macOS"]["files"]
    assert set(files) == {f"Resources/{lang}.lproj/InfoPlist.strings" for lang in names}
    for lang, name in names.items():
        path = ROOT / "app/src-tauri" / files[f"Resources/{lang}.lproj/InfoPlist.strings"]
        text = path.read_text(encoding="utf-8")
        assert text.count(f'"{name}"') == 2, lang
    res = subprocess.run(["git", "-C", str(ROOT), "check-ignore", "app/packaging/mac-viewer/en.lproj/InfoPlist.strings"],
                         capture_output=True, text=True)
    assert res.stdout == ""


def test_the_viewer_window_differs_only_in_its_title() -> None:
    """
    纯净版的窗口配置会整段覆盖完整版的，漏改一处两版行为就不同（例如窗口记忆要求创建时隐藏）。
    The viewer's window settings replace the full edition's as a whole, so they must stay in step
    (window memory, for one, needs the window to be created hidden).
    """
    import json
    from pathlib import Path

    tauri = Path(__file__).resolve().parent.parent / "app/src-tauri"
    full, viewer = (
        json.loads((tauri / name).read_text(encoding="utf-8"))["app"]["windows"]
        for name in ("tauri.conf.json", "tauri.viewer.conf.json")
    )
    assert [{**w, "title": ""} for w in viewer] == [{**w, "title": ""} for w in full]
