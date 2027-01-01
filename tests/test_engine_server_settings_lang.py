#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
常驻引擎的设置与语言回归测试：每次任务都用磁盘上的最新设置，语言代码按 --lang 规则归一。

Resident-engine regression tests: every job uses the settings currently on disk, and
language tags are normalized the same way as --lang.
"""

import io
from typing import Any, Callable, Dict, List

import pytest

from advanced_config import AdvancedConfig, get_advanced_config
from core.engine_server import EngineServer
from tools.i18n import get_i18n


def _save_from_other_process(**values: Any) -> None:
    """模拟另一个进程（`config set`）写盘 / Save settings as a separate process would."""
    other = AdvancedConfig(config_file=get_advanced_config().config_file)
    other.config.update(values)
    assert other.save()


def _run_process(server: EngineServer, monkeypatch: pytest.MonkeyPatch,
                 body: Callable[[], None], lang: str = "en") -> None:
    """用 body 代替真正的选片跑一次 process / Run one process job with `body` as the culling."""
    def _fake(*_args: Any, **_kwargs: Any) -> int:
        body()
        return 0

    monkeypatch.setattr("superpicky_cli.cmd_process", _fake)
    server._handle_process("r1", {"argv": ["process", "/tmp/x", "--jsonl"], "lang": lang})
    assert server._active_thread is not None
    server._active_thread.join(timeout=10)


def _server() -> EngineServer:
    return EngineServer(stdin_stream=io.StringIO(""), stdout_stream=io.StringIO())


def test_process_uses_settings_saved_after_the_engine_started(monkeypatch) -> None:
    server = _server()
    seen: List[str] = []
    _run_process(server, monkeypatch, lambda: seen.append(get_advanced_config().skill_level))
    _save_from_other_process(skill_level="master")
    _run_process(server, monkeypatch, lambda: seen.append(get_advanced_config().skill_level))
    assert seen[1] == "master"
    assert seen[0] != "master"


def test_overrides_of_one_run_do_not_leak_into_the_next(monkeypatch) -> None:
    server = _server()
    before = get_advanced_config().config["keep_temp_files"]

    def _override() -> None:
        get_advanced_config().config["keep_temp_files"] = not before

    _run_process(server, monkeypatch, _override)
    seen: List[bool] = []
    _run_process(server, monkeypatch,
                 lambda: seen.append(get_advanced_config().config["keep_temp_files"]))
    assert seen == [before]


def test_unreadable_settings_file_keeps_the_current_settings() -> None:
    cfg = get_advanced_config()
    cfg.config["skill_level"] = "master"
    with open(cfg.config_file, "w", encoding="utf-8") as f:
        f.write('{"skill_level": "begin')
    assert cfg.reload() is False
    assert cfg.skill_level == "master"


def _identify(server: EngineServer, monkeypatch: pytest.MonkeyPatch) -> str:
    """跑一次识鸟，返回它看到的档位 / Run one identify; return the skill level it saw."""
    seen: List[str] = []

    def _fake(_ns: Any, _image: str) -> Dict[str, Any]:
        seen.append(get_advanced_config().skill_level)
        return {"success": False, "error": "stop here"}

    monkeypatch.setattr("birdid_cli.identify_single", _fake)
    server._handle_identify("i1", {"image": "/tmp/a.jpg"})
    return seen[0]


def test_identify_uses_settings_saved_after_the_engine_started(monkeypatch) -> None:
    server = _server()
    _save_from_other_process(skill_level="master")
    assert _identify(server, monkeypatch) == "master"


def test_identify_during_culling_leaves_the_running_settings_alone(monkeypatch) -> None:
    server = _server()
    seen: List[str] = []

    def _body() -> None:
        get_advanced_config().config["skill_level"] = "custom"
        _save_from_other_process(skill_level="master")
        _identify(server, monkeypatch)
        seen.append(get_advanced_config().skill_level)

    _run_process(server, monkeypatch, _body)
    assert seen == ["custom"]


@pytest.mark.parametrize("tag,code,done", [
    ("zh-CN", "zh_CN", "处理完成"),
    ("zh-TW", "zh_TW", "處理完成"),
    ("en", "en_US", "Processing Complete"),
])
def test_shell_language_tags_select_the_real_language_pack(monkeypatch, tag, code, done) -> None:
    seen: List[str] = []

    def _body() -> None:
        i18n = get_i18n()
        seen.extend([i18n.current_lang, i18n.t("cli.processing_complete")])

    _run_process(_server(), monkeypatch, _body, lang=tag)
    assert seen[0] == code
    assert done in seen[1]
