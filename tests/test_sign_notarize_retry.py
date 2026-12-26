#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
签名、打安装包、公证遇到外部服务偶发故障时重试；真正的错误立即失败；日志不得出现公证密码。
Signing, packaging and notarization retry sporadic outside failures, fail at once on real
errors, and never print the notary password.
"""

import importlib.util
import json
import re
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path
from types import ModuleType
from typing import List, Tuple

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "app" / "scripts" / "sign_notarize_mac.py"


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("sign_notarize_mac", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _script(monkeypatch: pytest.MonkeyPatch, mod: ModuleType,
            results: List[Tuple[int, str, str]]) -> List[List[str]]:
    """按顺序返回预设结果并记录命令 / Replay results in order and record the commands."""
    seen: List[List[str]] = []

    def fake_run(cmd: List[str], **_: object) -> subprocess.CompletedProcess:
        code, out, err = results[len(seen)]
        seen.append(list(cmd))
        return subprocess.CompletedProcess(cmd, code, out, err)

    monkeypatch.setattr(mod.subprocess, "run", fake_run)
    monkeypatch.setattr(mod.time, "sleep", lambda _s: None)
    return seen


def test_codesign_retries_a_missing_timestamp_service(monkeypatch: pytest.MonkeyPatch) -> None:
    mod = _load()
    seen = _script(monkeypatch, mod, [(1, "", "x: The timestamp service is not available."), (0, "", "")])
    mod.codesign(Path("x"), "ID")
    assert len(seen) == 2


def test_codesign_real_error_fails_at_once(monkeypatch: pytest.MonkeyPatch) -> None:
    mod = _load()
    seen = _script(monkeypatch, mod, [(1, "", "ID: no identity found")] * 9)
    with pytest.raises(SystemExit):
        mod.codesign(Path("x"), "ID")
    assert len(seen) == 1


AUTH = ["--apple-id", "a", "--password", "s3cret"]


def test_lost_connection_while_waiting_does_not_submit_again(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture
) -> None:
    mod = _load()
    seen = _script(monkeypatch, mod, [
        (0, '{"id": "abc-1", "message": "ok"}', ""),
        (1, "", "Error: The Internet connection appears to be offline."),
        (0, "  id: abc-1\n  status: Accepted\n", ""),
        (65, "", "CloudKit query failed"), (0, "", ""),  # staple
        (0, "", ""), (0, "", ""),
    ])
    mod.notarize(Path("a.pkg"), AUTH)
    assert [c[2] for c in seen if c[1] == "notarytool"] == ["submit", "wait", "wait"]
    assert "abc-1" in seen[2]
    captured = capsys.readouterr()
    assert "s3cret" not in captured.out + captured.err


def test_rejected_notarization_fails_at_once_and_shows_apples_log(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture
) -> None:
    mod = _load()
    seen = _script(monkeypatch, mod, [
        (0, '{"id": "abc-1"}', ""), (0, "  status: Invalid\n", ""), (0, "unsigned binary", ""),
    ])
    with pytest.raises(SystemExit):
        mod.notarize(Path("a.pkg"), AUTH)
    assert [c[2] for c in seen] == ["submit", "wait", "log"]
    captured = capsys.readouterr()
    assert "unsigned binary" in captured.out
    assert "s3cret" not in captured.out + captured.err


def test_installer_pages_are_complete(tmp_path: Path) -> None:
    """三种语言的页面齐全，占位符都已填上，定义文件是合法 XML / Pages complete, placeholders filled."""
    mod = _load()
    mod.render_pkg_files(tmp_path, "5.0.0-rc9", "c.pkg")
    pages = sorted(p.relative_to(tmp_path / "resources").as_posix() for p in tmp_path.rglob("*.html"))
    assert pages == [f"{lang}.lproj/{page}.html" for lang in ("en", "zh-Hans", "zh-Hant")
                     for page in ("conclusion", "welcome")]
    for f in [*tmp_path.rglob("*.html"), tmp_path / "distribution.xml"]:
        text = f.read_text(encoding="utf-8")
        assert "5.0.0-rc9" in text and not re.search(r"__[A-Z_]+__", text.split("-->", 1)[-1]), f
    root = ET.parse(tmp_path / "distribution.xml").getroot()
    assert [e.text for e in root.iter("pkg-ref") if e.text and e.text.strip()] == ["c.pkg"]
    conf = json.loads((SCRIPT.parent.parent / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    assert mod.BUNDLE_ID == conf["identifier"]


def test_wrong_installer_certificate_is_refused(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """用错证书签的包当场报错，不等到公证被拒 / A wrong certificate fails before notarization."""
    mod = _load()
    monkeypatch.delenv("INSTALLER_P12", raising=False)
    _script(monkeypatch, mod, [(0, "", ""), (0, "1. 3rd Party Mac Developer Installer", "")])
    with pytest.raises(SystemExit):
        mod.sign_pkg(tmp_path / "u.pkg", tmp_path / "s.pkg", "ID")


def test_installer_templates_are_not_gitignored() -> None:
    """模板被 .gitignore 挡住时本机能打包、CI 却缺文件 / Ignored templates only break CI."""
    root = SCRIPT.parent.parent.parent
    dirs = (root / "app" / "packaging", root / "app" / "src-tauri" / "resources" / "sounds")
    files = [str(p) for d in dirs for p in d.rglob("*") if p.is_file() and p.name != ".DS_Store"]
    res = subprocess.run(["git", "-C", str(root), "check-ignore", *files], capture_output=True, text=True)
    assert files and res.stdout == ""


def test_pkgbuild_asks_for_the_modern_compression(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """
    安装包要用新压缩格式（实测 127 MB → 87 MB）；pkgbuild 只有同时给了 --min-os-version 才认。
    The package must use the modern compression (127 MB to 87 MB as measured); pkgbuild only
    accepts it together with --min-os-version.
    """
    mod = _load()
    seen: List[List[str]] = []

    def fake_run(cmd: List[str], *_: object, **__: object) -> subprocess.CompletedProcess:
        seen.append(list(cmd))
        return subprocess.CompletedProcess(cmd, 0, "abc1234\n", "")

    monkeypatch.setattr(mod, "run", fake_run)
    monkeypatch.setattr(mod, "render_pkg_files", lambda *_: None)
    monkeypatch.setattr(mod, "sign_pkg", lambda *_: None)
    mod.build_pkg(tmp_path / "SuperPicky.app", tmp_path / "out", "1.0.0", "ID")

    pkgbuild = next(cmd for cmd in seen if cmd[0] == "pkgbuild")
    assert pkgbuild[pkgbuild.index("--compression") + 1] == "latest"
    assert pkgbuild[pkgbuild.index("--min-os-version") + 1] == "12.0"
