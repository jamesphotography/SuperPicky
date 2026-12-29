# -*- coding: utf-8 -*-
"""常驻引擎的动图操作 / the resident engine's animation operations."""
import io
import json
from pathlib import Path

from core.engine_server import EngineServer

ROOT = Path(__file__).resolve().parent.parent


class FakeAnimator:
    def analyze(self, paths, on_progress=None, **kwargs):
        on_progress(1, len(paths))
        return {"frames": [], "usable": 0, "seen": sorted(kwargs)}

    def render(self, paths, out_dir, **kwargs):
        from core.animation.pipeline import AnimationError
        raise AnimationError("too_few")


def run(*messages):
    out = io.StringIO()
    server = EngineServer(stdin_stream=io.StringIO(""), stdout_stream=out)
    server._animator = FakeAnimator()
    for m in messages:
        server._handle_animate(m["req_id"], m)
        server._active_thread.join(timeout=10)
    return [json.loads(line) for line in out.getvalue().splitlines()]


def test_analyze_and_render_reply_with_progress_and_result():
    events = run(
        {"cmd": "animate_analyze", "req_id": "a", "paths": ["x.jpg", "y.jpg"], "edits": {"x.jpg": [0.5, 0.5]}},
        {"cmd": "animate_render", "req_id": "b", "paths": ["x.jpg"], "out_dir": "/tmp/out", "fps": 8},
    )
    assert events[0] == {"req_id": "a", "type": "animate_progress", "done": 1, "total": 2}
    assert events[1]["ok"] is True and "edits" in events[1]["result"]["seen"]
    assert events[2] == {"req_id": "b", "type": "animate_done", "ok": False, "error": "too_few"}


def test_bad_request_is_answered():
    assert run({"cmd": "animate_analyze", "req_id": "a", "paths": "x.jpg"})[0]["error"] == "bad_request"


def test_capability_is_advertised_and_required():
    import argparse
    import superpicky_cli

    out = io.StringIO()
    superpicky_cli.cmd_version(argparse.Namespace(json=True), out=out)
    assert "animate" in json.loads(out.getvalue())["capabilities"]
    lock = json.loads((ROOT / "app" / "engine.lock.json").read_text(encoding="utf-8"))
    assert "animate" in lock["required_capabilities"]
    assert "animate-orient" in json.loads(out.getvalue())["capabilities"]
    assert "animate-orient" in lock["required_capabilities"]


def test_orientations_reach_the_animator():
    seen = []

    class Recorder(FakeAnimator):
        def analyze(self, paths, on_progress=None, **kwargs):
            seen.append(kwargs.get("orientations"))
            return {}

    server = EngineServer(stdin_stream=io.StringIO(""), stdout_stream=io.StringIO())
    server._animator = Recorder()
    server._handle_animate("a", {"cmd": "animate_analyze", "paths": ["照片.jpg"],
                                 "orientations": {"照片.jpg": [1, 6]}})
    server._active_thread.join(timeout=10)
    assert seen == [{"照片.jpg": (1, 6)}]
