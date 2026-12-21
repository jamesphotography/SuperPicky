#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
签名、打 DMG、公证遇到外部服务偶发故障时重试；真正的错误立即失败；日志不得出现公证密码。
Signing, DMG creation and notarization retry sporadic outside failures, fail at once on real
errors, and never print the notary password.
"""

import importlib.util
import subprocess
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


@pytest.mark.parametrize("results,calls,ok", [
    ([(1, "hdiutil: create failed - Resource busy"), (0, "")], 2, True),
    ([(1, "hdiutil: create failed - Resource busy")] * 9, 5, False),
    ([(1, "hdiutil: create failed - No space left on device")] * 9, 1, False),
])
def test_only_resource_busy_is_retried(
    monkeypatch: pytest.MonkeyPatch, results: List[Tuple[int, str]], calls: int, ok: bool
) -> None:
    mod = _load()
    seen: List[List[str]] = []

    def fake_run(cmd: List[str], **_: object) -> subprocess.CompletedProcess:
        code, err = results[len(seen)]
        seen.append(cmd)
        return subprocess.CompletedProcess(cmd, code, "", err)

    monkeypatch.setattr(mod.subprocess, "run", fake_run)
    monkeypatch.setattr(mod.time, "sleep", lambda _s: None)
    if ok:
        mod.create_dmg(Path("stage"), Path("out.dmg"))
    else:
        with pytest.raises(SystemExit):
            mod.create_dmg(Path("stage"), Path("out.dmg"))
    assert len(seen) == calls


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
    mod.notarize(Path("a.dmg"), AUTH)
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
        mod.notarize(Path("a.dmg"), AUTH)
    assert [c[2] for c in seen] == ["submit", "wait", "log"]
    captured = capsys.readouterr()
    assert "unsigned binary" in captured.out
    assert "s3cret" not in captured.out + captured.err
