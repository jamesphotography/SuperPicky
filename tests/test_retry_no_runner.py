# -*- coding: utf-8 -*-
"""
没排到 Mac 机器时自动重跑的流程：用假的 gh 命令跑真正的脚本。
The workflow that re-runs jobs without a runner: its real script against a fake gh.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

yaml = pytest.importorskip("yaml")

FLOWS = Path(__file__).resolve().parent.parent / ".github/workflows"
NO_RUNNER = "The job was not acquired by Runner of type hosted even after multiple attempts"

FAKE_GH = r'''
import json, os, re, subprocess, sys
path = os.environ["FAKE_STATE"]
state = json.load(open(path, encoding="utf-8"))
args = sys.argv[1:]
assert args[0] == "api"
if "-X" in args:
    assert args[-1].endswith("/rerun-failed-jobs")
    state["reruns"] += 1
    json.dump(state, open(path, "w", encoding="utf-8"))
    sys.exit()
url, query = args[1], args[args.index("--jq") + 1]
attempt = state["attempts"][min(state["reruns"], len(state["attempts"]) - 1)]
if "/jobs" in url:
    data = {"jobs": [{"id": i, "name": n, "conclusion": c} for i, (n, c, _) in enumerate(attempt)]}
elif "/annotations" in url:
    data = [{"message": m} for m in attempt[int(re.search(r"check-runs/(\d+)/", url)[1])][2]]
elif "/commits/" in url:
    data = {"sha": state["now"]}
else:
    ok = all(c in ("success", "skipped") for _, c, _ in attempt)
    data = {"status": "completed", "conclusion": "success" if ok else "failure",
            "run_attempt": state["reruns"] + 1, "head_branch": "v5.0.2", "head_sha": "abc"}
sys.exit(subprocess.run(["jq", "-r", query], input=json.dumps(data), text=True, encoding="utf-8").returncode)
'''

OK = ["windows", "success", []]
WAITING = ["mac", "cancelled", [NO_RUNNER]]
SKIPPED = ["draft", "skipped", []]


def _run(tmp_path: Path, attempts: list, now: str = "abc") -> tuple[int, int, str]:
    """跑一遍脚本，返回 (退出码, 重跑次数, 输出) / Runs the script: exit code, re-runs, output."""
    step = yaml.safe_load((FLOWS / "retry-no-runner.yml").read_text(encoding="utf-8"))["jobs"]["retry"]["steps"][0]
    state = tmp_path / "state.json"
    state.write_text(json.dumps({"attempts": attempts, "reruns": 0, "now": now}), encoding="utf-8")
    (tmp_path / "fake_gh.py").write_text(FAKE_GH, encoding="utf-8")
    gh = tmp_path / "gh"
    gh.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{tmp_path}/fake_gh.py" "$@"\n', encoding="utf-8")
    gh.chmod(0o755)
    env = {**os.environ, "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}", "FAKE_STATE": str(state),
           "REPO": "o/r", "RUN_ID": "1", "MAX_ATTEMPTS": step["env"]["MAX_ATTEMPTS"], "PAUSE": "0", "POLL": "0"}
    done = subprocess.run(["bash", "-c", step["run"]], cwd=tmp_path, env=env, capture_output=True,
                          text=True, encoding="utf-8", timeout=60)
    return done.returncode, json.loads(state.read_text(encoding="utf-8"))["reruns"], done.stdout + done.stderr


needs_shell = pytest.mark.skipif(sys.platform == "win32" or not shutil.which("jq"), reason="needs bash and jq")


@needs_shell
def test_reruns_until_a_runner_is_found(tmp_path: Path) -> None:
    code, reruns, out = _run(tmp_path, [[OK, WAITING, SKIPPED], [OK, WAITING, SKIPPED], [OK, ["mac", "success", []]]])
    assert (code, reruns) == (0, 2), out


@needs_shell
def test_gives_up_after_five_attempts(tmp_path: Path) -> None:
    code, reruns, out = _run(tmp_path, [[OK, WAITING]])
    assert (code, reruns) == (1, 4), out


@needs_shell
@pytest.mark.parametrize("job", [["mac", "failure", ["exit code 1"]], ["mac", "cancelled", []],
                                 ["mac", "cancelled", ["The operation was canceled."]], ["mac", "timed_out", []]])
def test_real_failures_and_manual_cancels_are_left_alone(tmp_path: Path, job: list) -> None:
    code, reruns, out = _run(tmp_path, [[WAITING, job]])
    assert (code, reruns) == (0, 0), out


@needs_shell
def test_a_moved_tag_is_not_rerun(tmp_path: Path) -> None:
    code, reruns, out = _run(tmp_path, [[OK, WAITING]], now="def")
    assert (code, reruns) == (0, 0), out


def test_watches_every_workflow_that_uses_a_mac() -> None:
    """改了工作流名字或新加 Mac 打包时，这里要跟着改 / Renamed or new Mac workflows must be listed."""
    watched = yaml.safe_load((FLOWS / "retry-no-runner.yml").read_text(encoding="utf-8"))[True]["workflow_run"]["workflows"]
    mac = {"build-app-mac.yml", "build-viewer.yml", "release-app.yml", "app-ci.yml"}
    assert set(watched) == {yaml.safe_load((FLOWS / f).read_text(encoding="utf-8"))["name"] for f in mac}
