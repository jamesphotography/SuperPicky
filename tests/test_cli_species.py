# -*- coding: utf-8 -*-
"""
`species search` / `species info` 命令行端到端测试（C.1）。

覆盖：中文、拼音、英文、eBird 代码、北美四字母代码（GWTE → Green-winged Teal）、学名；
`species info` 全字段校验；中英文界面下拼音与国家保护等级的有无切换；
不存在的 key 返回退出码 1 且 stdout 为空。

End-to-end tests for `species search --json` and `species info --json`.
"""

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent

SEARCH_ITEM_KEYS = {
    "key",
    "cn_name",
    "en_name",
    "scientific_name",
    "ebird_code",
    "pinyin",
    "match",
}

INFO_KEYS = {
    "key",
    "cn_name",
    "en_name",
    "scientific_name",
    "family",
    "order",
    "rarity_tier",
    "iucn",
    "intro",
    "china_protection",
    "pinyin",
    "ebird_code",
}


def _run_cli(home: Path, *argv: str) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env.update(
        {
            "HOME": str(home),
            "USERPROFILE": str(home),
            "PYTHONIOENCODING": "utf-8",
            "PYTHONUTF8": "1",
        }
    )
    return subprocess.run(
        [sys.executable, str(REPO_ROOT / "engine_main.py"), "--cli", *argv],
        cwd=str(REPO_ROOT),
        env=env,
        capture_output=True,
        timeout=60,
        encoding="utf-8",
    )


def _parse_single_json_line(stdout: str) -> Dict[str, Any]:
    lines = [ln for ln in stdout.splitlines() if ln.strip()]
    assert len(lines) == 1, f"expected 1 JSON line on stdout, got {len(lines)}: {stdout!r}"
    return json.loads(lines[0])


@pytest.fixture
def isolated_home(tmp_path: Path) -> Path:
    h = tmp_path / "home"
    h.mkdir()
    return h


@pytest.mark.parametrize(
    ("query", "expected_sci", "lang"),
    [
        ("鸡尾", "Nymphicus hollandicus", "zh_CN"),
        ("jiwei", "Nymphicus hollandicus", "zh_CN"),
        ("cockat", "Nymphicus hollandicus", "zh_CN"),
        ("GWTE", "Anas carolinensis", "en_US"),
        ("Nymphicus hollandicus", "Nymphicus hollandicus", "en_US"),
    ],
)
def test_species_search_modes(
    isolated_home: Path, query: str, expected_sci: str, lang: str
) -> None:
    proc = _run_cli(
        isolated_home, "--lang", lang, "species", "search", query, "--json", "--limit", "30"
    )
    assert proc.returncode == 0, proc.stderr
    data = _parse_single_json_line(proc.stdout)
    assert data["query"] == query
    assert isinstance(data["results"], list) and len(data["results"]) >= 1
    for item in data["results"]:
        assert set(item.keys()) == SEARCH_ITEM_KEYS
        assert item["match"] in ("cn", "en", "sci", "pinyin", "ebird", "4letter")
    scis = [r["scientific_name"] for r in data["results"]]
    assert expected_sci in scis, f"{query!r} did not hit {expected_sci!r}: {scis[:5]}"


def test_species_info_fields_and_language_toggle(isolated_home: Path) -> None:
    # 丹顶鹤（Grus japonensis）：国家一级保护鸟类，带拼音与简介
    # Red-crowned Crane (Grus japonensis): Class I protection in China, has pinyin & intro
    zh_proc = _run_cli(
        isolated_home, "--lang", "zh_CN", "species", "info", "Grus japonensis", "--json"
    )
    assert zh_proc.returncode == 0, zh_proc.stderr
    zh = _parse_single_json_line(zh_proc.stdout)
    assert set(zh.keys()) == INFO_KEYS
    assert zh["scientific_name"] == "Grus japonensis"
    assert isinstance(zh["pinyin"], str) and len(zh["pinyin"]) > 0
    assert zh["china_protection"] == "国家一级"
    assert zh["rarity_tier"] in ("common", "occasional", "uncommon", "rare", "legendary", None)

    en_proc = _run_cli(
        isolated_home, "--lang", "en_US", "species", "info", "Grus japonensis", "--json"
    )
    assert en_proc.returncode == 0, en_proc.stderr
    en = _parse_single_json_line(en_proc.stdout)
    assert set(en.keys()) == INFO_KEYS
    assert en["scientific_name"] == "Grus japonensis"
    assert en["pinyin"] is None
    assert en["china_protection"] is None


def test_species_info_missing_returns_1_empty_stdout(isolated_home: Path) -> None:
    proc = _run_cli(
        isolated_home, "--lang", "zh_CN", "species", "info", "Nonexistent birdus", "--json"
    )
    assert proc.returncode == 1
    assert proc.stdout == ""
    assert proc.stderr.strip() != ""
