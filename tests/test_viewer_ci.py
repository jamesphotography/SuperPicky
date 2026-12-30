# -*- coding: utf-8 -*-
"""
摄影版的 CI：打包任务、与完整版的关系、启动检查脚本。
The viewer's CI: its build jobs, how they relate to the full edition, and the start-up check.
"""

from __future__ import annotations

import importlib.util
import os
import re
import sys
from pathlib import Path
from types import ModuleType

import pytest

yaml = pytest.importorskip("yaml")

ROOT = Path(__file__).resolve().parent.parent
FLOWS = ROOT / ".github/workflows"


def _flow(name: str) -> dict:
    """读一个工作流；YAML 把 on 解析成 True / Loads a workflow; YAML turns the key `on` into True."""
    data = yaml.safe_load((FLOWS / name).read_text(encoding="utf-8"))
    data["on"] = data.pop(True)
    return data


def _text(job: dict) -> str:
    """一个任务里全部命令 / All commands of a job."""
    return "\n".join(s.get("run", "") for s in job["steps"])


def test_the_viewer_is_built_for_releases_only() -> None:
    """测试标签不打摄影版，正式发布才打 / Test tags leave the viewer out; releases build it."""
    flow = _flow("build-viewer.yml")
    assert "push" not in flow["on"]
    assert "workflow_call" in flow["on"]
    mac, win = flow["jobs"]["viewer-mac"], flow["jobs"]["viewer-windows"]
    assert "if" not in win and "if" not in mac
    for job in (mac, win):
        text = _text(job)
        assert "--no-default-features" in text and "tauri.viewer.conf.json" in text
        assert "check_viewer.py" in text and "smoke_viewer.py" in text
        assert "download_models" not in text and "pyinstaller" not in text and "requirements" not in text
        assert job["timeout-minutes"] <= 60
    assert "--edition viewer" in _text(mac)


@pytest.mark.parametrize("name", ["build-app-mac.yml", "build-app-windows.yml"])
def test_test_tags_build_only_the_full_package(name: str) -> None:
    """
    `app-v*` 测试标签不打轻量更新包；其余情况（正式发布）照打，条件写法必须全部一致。
    `app-v*` test tags skip the update package; anything else (a release) still builds it.
    """
    (job,) = _flow(name)["jobs"].values()
    assert job["env"]["WITH_UPDATE"] == "${{ !startsWith(github.ref, 'refs/tags/app-v') }}"
    gated = {s["name"] for s in job["steps"] if s.get("if") == "env.WITH_UPDATE == 'true'"}
    update_only = {s["name"] for s in job["steps"]
                   if "dist-update" in s.get("run", "") + str(s.get("with", {}).get("path", ""))}
    assert update_only and update_only <= gated
    assert "Upload installer" not in gated
    engine = next(s["run"] for s in job["steps"] if s["name"] == "Build engine (PyInstaller)")
    assert engine.index("WITH_UPDATE") < engine.index("SUPERPICKY_BUNDLE_MODELS")


def test_a_broken_viewer_does_not_stop_the_full_release() -> None:
    """摄影版失败或没公开时照常发完整版 / The full edition is released without the viewer when that fails."""
    flow = _flow("release-app.yml")
    release = flow["jobs"]["release"]
    assert flow["jobs"]["viewer"]["uses"].endswith("build-viewer.yml")
    assert set(release["needs"]) == {"check", "mac", "windows", "viewer"}
    condition = release["if"]
    assert "!cancelled()" in condition
    for need in ("check", "mac", "windows"):
        assert f"needs.{need}.result == 'success'" in condition
    assert "needs.viewer" not in condition
    gate = release["env"]["WITH_VIEWER"]
    assert "needs.viewer.result == 'success'" in gate and "vars.VIEWER_PUBLIC == 'true'" in gate


def test_the_release_downloads_what_the_viewer_uploads() -> None:
    jobs = _flow("build-viewer.yml")["jobs"]
    uploaded = {s["with"]["name"] for j in jobs.values() for s in j["steps"] if "upload-artifact" in s.get("uses", "")}
    assert uploaded == {f"superpicky-photo-{p}-${{{{ github.sha }}}}" for p in ("mac", "windows")}
    steps = _flow("release-app.yml")["jobs"]["release"]["steps"]
    patterns = [s["with"]["pattern"] for s in steps if "download-artifact" in s.get("uses", "")]
    # 完整版的下载不能把摄影版一起带下来 / The full edition's download must not pick up the viewer.
    assert patterns == ["superpicky-app-*-${{ github.sha }}", "superpicky-photo-*-${{ github.sha }}"]
    assert "--mac-viewer-dir" in _text(_flow("release-app.yml")["jobs"]["release"])


def test_every_push_checks_both_editions() -> None:
    jobs = _flow("app-ci.yml")["jobs"]
    front = _text(jobs["frontend"])
    for command in ("pnpm test\n", "pnpm test:viewer", "pnpm build\n", "pnpm build:viewer"):
        assert command in front + "\n", command
    assert jobs["rust"]["strategy"]["matrix"]["edition"] == ["superpicky", "viewer"]
    assert "--no-default-features" in _text(jobs["rust"])


@pytest.mark.parametrize("name", ["build-viewer.yml", "release-app.yml", "app-ci.yml"])
def test_third_party_actions_are_pinned(name: str) -> None:
    for uses in re.findall(r"uses: (\S+)", (FLOWS / name).read_text(encoding="utf-8")):
        if not uses.startswith(("actions/", "./")):
            assert re.search(r"@[0-9a-f]{40}$", uses), uses


def _smoke() -> ModuleType:
    spec = importlib.util.spec_from_file_location("smoke_viewer", ROOT / "app/scripts/smoke_viewer.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _program(tmp_path: Path, body: str) -> Path:
    """冒充摄影版的小程序 / A small program standing in for the viewer."""
    path = tmp_path / "fake"
    path.write_text(f"#!{sys.executable}\nimport sys, time, os\n{body}\n", encoding="utf-8")
    path.chmod(0o755)
    return path


@pytest.mark.skipif(os.name == "nt", reason="needs a shebang script")
@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ("assert os.environ['BV_BENCH'] == '1' and '照片' in sys.argv[1]\n"
         "print('[bv] photo shown (opened): 5 ms', file=sys.stderr, flush=True); time.sleep(60)", None),
        ("time.sleep(60)", "photo"),
        ("sys.exit(3)", "3"),
        ("print('[bv] photo shown (opened): 5 ms', file=sys.stderr, flush=True); sys.exit(4)", "4"),
    ],
    ids=["ok", "no photo", "quits at once", "quits after the photo"],
)
def test_the_start_up_check(tmp_path: Path, body: str, expected: str | None) -> None:
    mod = _smoke()
    photo = tmp_path / "a.jpg"
    photo.write_bytes(b"x")
    problem = mod.check(_program(tmp_path, body), photo, timeout=2, settle=0.5, port=1)
    assert problem is None if expected is None else (problem and expected in problem)


SHOWN_THEN_WAIT = "print('[bv] photo shown (opened): 5 ms', file=sys.stderr, flush=True); time.sleep(60)"


@pytest.mark.skipif(os.name == "nt", reason="needs a shebang script")
@pytest.mark.parametrize("opened_by_the_viewer", [True, False])
def test_the_start_up_check_and_the_lightroom_port(tmp_path: Path, opened_by_the_viewer: bool) -> None:
    """
    摄影版自己监听 Lightroom 端口算问题；完整版本来就开着则不算。
    The viewer listening on the Lightroom port is a problem; the full edition already running is not.
    """
    import socket

    photo = tmp_path / "a.jpg"
    photo.write_bytes(b"x")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        body = SHOWN_THEN_WAIT
        if opened_by_the_viewer:
            s.close()
            body = f"import socket; s = socket.socket(); s.bind(('127.0.0.1', {port})); s.listen()\n" + body
        else:
            s.listen()
        problem = _smoke().check(_program(tmp_path, body), photo, timeout=5, settle=0.2, port=port)
    assert (problem is not None and "listening" in problem) if opened_by_the_viewer else problem is None
