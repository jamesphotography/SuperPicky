# -*- coding: utf-8 -*-
"""
引擎体检 `doctor` 与处理期间防休眠（core/doctor.py、core/keep_awake.py）测试。

Tests for the engine health check and keep-awake while processing.
"""
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent


def _t(key: str, **kw: Any) -> str:
    return key + "|" + "|".join(f"{k}={v}" for k, v in sorted(kw.items()))


def _run(cfg: Any, **kw: Any) -> Dict[str, Any]:
    from core.doctor import run_doctor

    return run_doctor(cfg, _t, version="9.9", api=1, **kw)


def test_quick_check_shape_and_no_model_load() -> None:
    import core.onnx_runtime as ort_mod
    from advanced_config import get_advanced_config

    with ort_mod._BACKEND_LOCK:
        before = dict(ort_mod._BACKENDS)
    report = _run(get_advanced_config())
    for key in ("ok", "engine", "runtime", "models", "data", "exiftool", "config", "problems"):
        assert key in report
    assert [m["component"] for m in report["models"]] == \
        ["YOLO", "TOPIQ", "Keypoint", "Flight", "BirdTrace"]
    assert all("load" not in m for m in report["models"])
    with ort_mod._BACKEND_LOCK:
        assert dict(ort_mod._BACKENDS) == before      # 快速检查不建会话 / no session built
    assert report["engine"]["version"] == "9.9"


def test_missing_required_model_is_error_optional_is_warning(monkeypatch) -> None:
    import core.doctor as doctor
    from advanced_config import get_advanced_config

    real = doctor._model_paths

    def fake() -> List:
        return [(c, p + ".missing" if c in ("YOLO", "Flight") else p) for c, p in real()]

    monkeypatch.setattr(doctor, "_model_paths", fake)
    report = _run(get_advanced_config())
    by = {(p["component"], p["severity"]) for p in report["problems"]}
    assert ("YOLO", "error") in by and ("Flight", "warning") in by
    assert report["ok"] is False


def test_exiftool_failure_is_error(monkeypatch) -> None:
    import core.doctor as doctor
    from advanced_config import get_advanced_config

    monkeypatch.setattr(doctor, "_exiftool_info",
                        lambda: {"path": "/nope/exiftool", "version": None, "ok": False})
    report = _run(get_advanced_config())
    assert any(p["component"] == "ExifTool" and p["severity"] == "error"
               for p in report["problems"])


def test_deep_load_failure_names_component_and_continues(monkeypatch) -> None:
    import core.doctor as doctor
    from advanced_config import get_advanced_config

    calls: List[str] = []

    def fake_load(component: str, path: str) -> None:
        calls.append(component)
        if component == "TOPIQ":
            raise RuntimeError("boom")

    monkeypatch.setattr(doctor, "_deep_load", fake_load)
    report = _run(get_advanced_config(), deep=True)
    if not report["runtime"]["ok"]:
        pytest.skip("onnxruntime unavailable")
    present = [m["component"] for m in report["models"] if m["exists"]]
    assert calls == present
    topiq = [m for m in report["models"] if m["component"] == "TOPIQ"][0]
    if topiq["exists"]:
        assert topiq["load"]["ok"] is False and "boom" in topiq["load"]["error"]
        assert any(p["component"] == "TOPIQ" and p["severity"] == "error"
                   and "boom" in p["message"] for p in report["problems"])


def test_readonly_config_is_error(tmp_path: Path) -> None:
    from advanced_config import AdvancedConfig

    if sys.platform == "win32" or os.geteuid() == 0:
        pytest.skip("POSIX permission bits only")
    folder = tmp_path / "cfg"
    folder.mkdir()
    cfg = AdvancedConfig(config_file=str(folder / "advanced_config.json"))
    os.chmod(folder, 0o500)
    try:
        report = _run(cfg)
    finally:
        os.chmod(folder, 0o700)
    assert report["config"]["writable"] is False
    assert any(p["component"] == "Config" for p in report["problems"])


# ---------------------------------------------------------------------------
# 防休眠 / Keep awake
# ---------------------------------------------------------------------------

def test_keep_awake_unsupported_platform_is_noop() -> None:
    from core.keep_awake import KeepAwake

    with KeepAwake(platform_name="linux") as ka:
        assert ka.active is False and ka.error is None


def test_keep_awake_failure_is_reported_not_raised(monkeypatch) -> None:
    import core.keep_awake as ka_mod

    def boom(*a: Any, **k: Any) -> None:
        raise FileNotFoundError("caffeinate")

    monkeypatch.setattr(ka_mod.subprocess, "Popen", boom)
    ka = ka_mod.KeepAwake(platform_name="darwin")
    assert ka.start() is False
    assert "caffeinate" in ka.error
    ka.stop()


@pytest.mark.skipif(sys.platform != "darwin", reason="caffeinate is macOS only")
def test_keep_awake_caffeinate_follows_this_process() -> None:
    from core.keep_awake import KeepAwake

    ka = KeepAwake()
    assert ka.start() is True
    proc = ka._proc
    assert proc.args == ["caffeinate", "-i", "-w", str(os.getpid())]
    assert proc.poll() is None
    ka.stop()
    assert proc.poll() is not None
    ka.stop()                                          # 可重复调用 / idempotent


# ---------------------------------------------------------------------------
# 端到端 / End to end
# ---------------------------------------------------------------------------

def _run_cli(home: Path, *argv: str) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env.update({"HOME": str(home), "USERPROFILE": str(home), "PYTHONIOENCODING": "utf-8",
                "PYTHONUTF8": "1"})
    return subprocess.run([sys.executable, str(REPO_ROOT / "engine_main.py"), "--cli", *argv],
                          cwd=str(REPO_ROOT), env=env, capture_output=True,
                          timeout=120, encoding="utf-8")


def test_cli_doctor_jsonl(tmp_path: Path) -> None:
    proc = _run_cli(tmp_path, "--lang", "en", "doctor", "--jsonl")
    events = [json.loads(ln) for ln in proc.stdout.splitlines() if ln.strip()]
    assert [e["event"] for e in events] == ["result", "done"], proc.stderr
    result = events[0]
    assert events[1]["status"] == "ok"
    assert proc.returncode == (0 if result["ok"] else 1)
    assert result["deep"] is False
    assert len(proc.stdout.splitlines()[0].encode("utf-8")) < 64 * 1024


def test_cli_version_lists_doctor(tmp_path: Path) -> None:
    caps = json.loads(_run_cli(tmp_path, "version", "--json").stdout)["capabilities"]
    assert "doctor" in caps
