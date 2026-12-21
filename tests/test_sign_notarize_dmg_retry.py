#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
hdiutil 偶发「Resource busy」时应重试，其他错误立即失败（ci.7 的 Mac 包因此没出来）。
hdiutil's sporadic "Resource busy" is retried; any other error fails at once.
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
