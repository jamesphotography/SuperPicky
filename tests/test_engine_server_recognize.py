# -*- coding: utf-8 -*-
"""
常驻引擎的 `recognize` 指令：外壳收到 Lightroom 插件的请求后原样转来，回给插件的内容与 4.x 相同。

The resident engine's `recognize` command: the shell forwards the Lightroom plug-in's
request and the reply is the same as in 4.x.
"""
import json
import subprocess
import sys
from pathlib import Path

import pytest

import core.birdid_api as api
from core.engine_server import EngineServer
from test_engine_server import _CaptureOut

REPO_ROOT = Path(__file__).resolve().parent.parent


def _server(monkeypatch: pytest.MonkeyPatch, reply: tuple) -> tuple:
    """假识别函数 + 记录调用 / Server with a stubbed recognize() that records its calls."""
    calls: list = []

    def fake(data: dict, **kw: object) -> tuple:
        calls.append((data, kw))
        return reply

    monkeypatch.setattr(api, "recognize", fake)
    monkeypatch.setattr(EngineServer, "_refresh_settings", staticmethod(lambda: calls.append("reload")))
    monkeypatch.setattr(EngineServer, "_apply_language", staticmethod(lambda lang: None))
    out = _CaptureOut()
    return EngineServer(stdout_stream=out), out, calls


def test_recognize_reply_passes_through(monkeypatch: pytest.MonkeyPatch) -> None:
    """请求体、状态码与回复原样传递，语言换成引擎写法 / Body, status and reply pass through."""
    server, out, calls = _server(monkeypatch, ({"success": False, "error": "找不到"}, 404))
    server._handle_recognize("r1", {"body": {"image_path": "/x/鸟.jpg"}, "lang": "zh-TW"})
    assert out.events == [{"req_id": "r1", "type": "recognize_done", "ok": True, "status": 404,
                           "body": {"success": False, "error": "找不到"}}]
    assert calls == ["reload", ({"image_path": "/x/鸟.jpg"}, {"lang": "zh_TW", "sync_region": True})]


def test_recognize_leaves_settings_alone_while_culling(monkeypatch: pytest.MonkeyPatch) -> None:
    """选片进行中不重读也不改设置，否则正在跑的那一批会换地区 / Never touch settings mid-cull."""
    server, _out, calls = _server(monkeypatch, ({"success": True}, 200))
    server._active_req_id = "cull"
    server._handle_recognize("r2", {"body": {}, "lang": None})
    assert calls == [({}, {"lang": None, "sync_region": False})]


def test_api_module_needs_no_flask() -> None:
    """引擎不带 Flask，识别接口的公共部分不能依赖它 / The engine ships without Flask."""
    code = "import sys, core.birdid_api; print('flask' in sys.modules, 'birdid.bird_identifier' in sys.modules)"
    res = subprocess.run([sys.executable, "-c", code], cwd=REPO_ROOT, capture_output=True,
                         text=True, encoding="utf-8", timeout=60)
    assert res.stdout.split()[-2:] == ["False", "False"], res.stderr


def test_capability_is_advertised_and_required() -> None:
    """外壳按能力判断；锁文件也要求它 / Advertised by the engine, required by the lock file."""
    import io
    import argparse
    import superpicky_cli

    out = io.StringIO()
    superpicky_cli.cmd_version(argparse.Namespace(json=True), out=out)
    assert "recognize" in json.loads(out.getvalue())["capabilities"]
    lock = json.loads((REPO_ROOT / "app" / "engine.lock.json").read_text(encoding="utf-8"))
    assert "recognize" in lock["required_capabilities"]


def test_plugin_is_bundled_with_the_app() -> None:
    """插件随 App 打包，路径与 4.x 相同 / The plug-in ships at the same path as in 4.x."""
    conf = json.loads((REPO_ROOT / "app/src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    src = next(k for k, v in conf["bundle"]["resources"].items() if v == "SuperBirdIDPlugin.lrplugin/")
    assert (REPO_ROOT / "app/src-tauri" / src / "Info.lua").resolve().is_file()


@pytest.mark.parametrize("bad", ["a\n-execute\n.jpg", "a\r.jpg", "a\0.jpg", 7, ["x.jpg"]])
def test_paths_that_could_smuggle_exiftool_arguments_are_refused(
        monkeypatch: pytest.MonkeyPatch, bad: object) -> None:
    """
    常驻 exiftool 按行读参数，带换行的路径会变成额外参数；即使文件真存在也拒绝。
    The resident exiftool reads one argument per line, so a newline in a path adds arguments.
    """
    monkeypatch.setattr(api.os.path, "exists", lambda _p: True)
    body, status = api.recognize({"image_path": bad})
    assert status == 400 and body["success"] is False
