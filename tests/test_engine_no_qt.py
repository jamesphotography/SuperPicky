# -*- coding: utf-8 -*-
"""
引擎入口 engine_main.py 在没有 PySide6 的环境里也要能跑命令行（sidecar 不带 Qt）。
engine_main.py must run the CLI without PySide6 (the sidecar ships no Qt).
"""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# 屏蔽 PySide6 / PyQt 后再运行 engine_main：任何 Qt 导入都会抛 ImportError。
# Block PySide6 / PyQt, then run engine_main: any Qt import raises ImportError.
_RUNNER = """
import runpy, sys
class _Block:
    def find_spec(self, name, path=None, target=None):
        if name.split('.')[0] in ('PySide6', 'shiboken6', 'PyQt5', 'PyQt6'):
            raise ImportError('blocked ' + name)
sys.meta_path.insert(0, _Block())
sys.argv = ['engine_main.py'] + sys.argv[1:]
runpy.run_path('engine_main.py', run_name='__main__')
"""


def _run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-c", _RUNNER, *args], cwd=ROOT, capture_output=True,
        text=True, encoding="utf-8", timeout=120,
    )


def test_version_without_qt() -> None:
    proc = _run("--cli", "version", "--json")
    assert proc.returncode == 0, proc.stderr
    payload = json.loads(proc.stdout.strip().splitlines()[-1])
    assert "capabilities" in payload and "regions-system-country" in payload["capabilities"]
    assert "report" in payload["capabilities"] and "export-ebird" in payload["capabilities"]
    assert "identify-json" in payload["capabilities"]
    assert "species-search" in payload["capabilities"]


def test_leading_cli_flag_is_optional() -> None:
    proc = _run("version", "--json")
    assert proc.returncode == 0, proc.stderr
    assert json.loads(proc.stdout.strip().splitlines()[-1])["api"] == 1


def test_regions_without_qt() -> None:
    proc = _run("--cli", "regions", "--jsonl")
    assert proc.returncode == 0, proc.stderr
    events = [json.loads(x) for x in proc.stdout.splitlines() if x.startswith("{")]
    assert any(e.get("event") == "result" and e.get("countries") for e in events)
