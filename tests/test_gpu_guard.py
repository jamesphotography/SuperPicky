# -*- coding: utf-8 -*-
"""
「只用 CPU」设置与显卡异常退出后的自动保护（core/gpu_guard.py）。

背景：5.0 起 Windows 用 DirectML，RX 590 用户（2026-12-28）反馈选片时显卡驱动崩溃；
进程被直接带崩时，进程内的「出错换 CPU」来不及执行，重开后又先用显卡。
The "CPU only" setting and the automatic switch after a crash during GPU work.
"""
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import numpy as np
import pytest

ort = pytest.importorskip("onnxruntime")
pytest.importorskip("onnx")

import core.gpu_guard as gg  # noqa: E402
import core.onnx_runtime as orx  # noqa: E402
from advanced_config import AdvancedConfig, get_advanced_config  # noqa: E402
from test_onnx_runtime import _tiny_model  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DML = "DmlExecutionProvider"


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    """每个用例用全新的保护状态 / Fresh guard state per test."""
    guard = gg.GpuGuard(idle_seconds=0.2)
    monkeypatch.setattr(gg, "_GUARD", guard)
    monkeypatch.setattr(orx, "_FAILED_PROVIDERS", set())
    monkeypatch.setattr(orx, "_BACKENDS", {})
    monkeypatch.delenv(orx.DML_DISABLE_ENV, raising=False)
    import tools.system_logger as sl
    monkeypatch.setattr(sl, "write_diagnostic", lambda msg: None)
    yield guard
    guard.stand_down()


def _config_dir() -> Path:
    return Path(get_advanced_config().config_file).parent


def _markers():
    return list(_config_dir().glob(gg.MARKER_PREFIX + "*"))


def _windows(monkeypatch):
    monkeypatch.setattr(orx.sys, "platform", "win32")
    monkeypatch.setattr(ort, "get_available_providers", lambda: [DML, "CPUExecutionProvider"])


def _run_child(ending: str) -> None:
    """在子进程里模拟显卡推理，再按 ending 结束 / Do GPU work in a child, then end as given."""
    code = textwrap.dedent(f"""
        import os, sys
        sys.path.insert(0, {str(ROOT)!r})
        from advanced_config import AdvancedConfig
        from config import get_lazy_registry
        get_lazy_registry().set("advanced_config.instance", AdvancedConfig({get_advanced_config().config_file!r}))
        import core.gpu_guard as gg
        ctx = gg.gpu_work()
        ctx.__enter__()
        {ending}
    """)
    subprocess.run([sys.executable, "-c", code], cwd=ROOT, timeout=60, capture_output=True)


def test_crash_during_gpu_work_turns_cpu_only_on_and_saves_it():
    _run_child("os._exit(3)")
    assert len(_markers()) == 1
    assert gg.check_previous_crash() is True
    assert get_advanced_config().cpu_only is True
    assert AdvancedConfig(get_advanced_config().config_file).cpu_only is True
    assert _markers() == []
    assert gg.take_notice() is True
    assert gg.take_notice() is False


@pytest.mark.parametrize("ending", ["sys.exit(0)", "raise RuntimeError('x')",
                                    "gg.stand_down(); os._exit(1)"])
def test_normal_exit_error_and_requested_stop_do_not_count(ending):
    _run_child(ending)
    assert gg.check_previous_crash() is False
    assert get_advanced_config().cpu_only is False


def test_marker_of_a_running_process_is_not_a_crash(monkeypatch):
    with gg.gpu_work():
        assert len(_markers()) == 1
        monkeypatch.setattr(gg, "_GUARD", gg.GpuGuard())
        assert gg.check_previous_crash() is False
    assert get_advanced_config().cpu_only is False


def test_marker_goes_away_when_gpu_is_idle_and_returns():
    import time
    with gg.gpu_work():
        time.sleep(0.6)
        assert len(_markers()) == 1, "a long run must stay marked"
    deadline = time.monotonic() + 5
    while _markers() and time.monotonic() < deadline:
        time.sleep(0.05)
    assert _markers() == []
    with gg.gpu_work():
        assert len(_markers()) == 1


def test_stand_down_blocks_new_markers_until_next_job():
    with gg.gpu_work():
        gg.stand_down()
        assert _markers() == []
    with gg.gpu_work():
        assert _markers() == []
    gg.begin_job()
    with gg.gpu_work():
        assert len(_markers()) == 1


def test_save_failure_still_uses_cpu_and_keeps_evidence(monkeypatch, tmp_path):
    _run_child("os._exit(3)")
    monkeypatch.setattr(AdvancedConfig, "save", lambda self: False)
    _windows(monkeypatch)
    assert orx.accelerated_providers(_tiny_model(str(tmp_path / "t.onnx"))) == []
    assert len(_markers()) == 1


def test_accelerated_providers_follow_crash_and_setting(monkeypatch, tmp_path):
    _windows(monkeypatch)
    path = _tiny_model(str(tmp_path / "t.onnx"))
    assert orx.accelerated_providers(path) == [DML]
    get_advanced_config().set_cpu_only(True)
    assert orx.accelerated_providers(path) == []
    orx._record_backend("TOPIQ", "CPUExecutionProvider")
    assert orx.backend_report()[0] == "TOPIQ CPU [cpu_only]"
    assert orx.inference_backend_label() == "ONNX Runtime (CPU)"
    from core.doctor import _runtime_info
    assert _runtime_info()["selected"] == "CPUExecutionProvider"


def test_crash_is_noticed_before_the_first_gpu_session(monkeypatch, tmp_path):
    _run_child("os._exit(3)")
    _windows(monkeypatch)
    assert orx.accelerated_providers(_tiny_model(str(tmp_path / "t.onnx"))) == []


def test_setting_moves_loaded_gpu_sessions_to_cpu(tmp_path):
    """常驻引擎里已建好的显卡会话，打开设置后下一次推理就换 CPU / Resident sessions swap too."""
    class Gpu:
        calls = 0

        def run(self, *a):
            Gpu.calls += 1
            return [np.zeros((1, 3), np.float32)]

    sess = orx.SerializedSession(Gpu(), DML, _tiny_model(str(tmp_path / "t.onnx")), "TOPIQ")
    x = {"X": np.zeros((1, 3), np.float32)}
    sess.run(None, x)
    get_advanced_config().set_cpu_only(True)
    np.testing.assert_allclose(sess.run(None, x)[0], 1.0)
    assert Gpu.calls == 1 and sess.provider == "CPUExecutionProvider"


def test_dml_run_is_marked_and_cpu_run_is_not(tmp_path):
    seen = []

    class Probe:
        def run(self, *a):
            seen.append(len(_markers()))
            return []

    orx.SerializedSession(Probe(), "CPUExecutionProvider").run(None, {})
    orx.SerializedSession(Probe(), DML).run(None, {})
    assert seen == [0, 1]


def test_setting_is_public_and_reset_by_restore_defaults():
    from core.settings_schema import apply_changes
    cfg = get_advanced_config()
    assert cfg.cpu_only is False
    assert apply_changes(cfg, [("cpu_only", "true")]).values["cpu_only"] is True
    cfg.reset_to_default()
    assert cfg.cpu_only is False


def test_server_shutdown_stands_guard_down():
    import io
    from core.engine_server import EngineServer
    with gg.gpu_work():
        EngineServer(io.StringIO('{"cmd":"shutdown"}\n'), io.StringIO()).serve_forever()
        assert _markers() == []
