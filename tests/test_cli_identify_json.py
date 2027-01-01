# -*- coding: utf-8 -*-
"""
`identify --json` 命令行端到端测试（B.1）。

用 `img/_Z9W0960.jpg` 的副本跑源码版 `identify --json`，验证：
- stdout 恰为一行可解析 JSON，日志一律走 stderr；
- 候选字段齐全（不省略键），首条为 Cockatiel（Nymphicus hollandicus）；
- 中文界面带拼音，英文界面拼音与国家保护等级均为 null；
- YOLO 开启时返回原图坐标 bbox 且在 image_size 内，`--no-yolo` 时 bbox 为 null；
- 不存在的文件退出码 1 且 stdout 为空。

End-to-end tests for `identify --json` using a copy of `img/_Z9W0960.jpg`.
"""

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Dict, Any

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
SAMPLE_JPG = REPO_ROOT / "img" / "_Z9W0960.jpg"

RESULT_KEYS = {
    "cn_name",
    "en_name",
    "scientific_name",
    "confidence",
    "ebird_code",
    "class_id",
    "pinyin",
    "rarity_tier",
    "iucn",
    "china_protection",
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
        timeout=180,
        encoding="utf-8",
    )


def _parse_single_json_line(stdout: str) -> Dict[str, Any]:
    lines = [ln for ln in stdout.splitlines() if ln.strip()]
    assert len(lines) == 1, f"expected 1 JSON line on stdout, got {len(lines)}: {stdout!r}"
    return json.loads(lines[0])


@pytest.fixture
def sample_copy(tmp_path: Path) -> Path:
    assert SAMPLE_JPG.is_file(), f"missing sample image: {SAMPLE_JPG}"
    dst = tmp_path / "copy_Z9W0960.jpg"
    shutil.copy2(SAMPLE_JPG, dst)
    return dst


@pytest.fixture
def isolated_home(tmp_path: Path) -> Path:
    h = tmp_path / "home"
    h.mkdir()
    return h


def test_identify_json_zh_and_bbox(isolated_home: Path, sample_copy: Path) -> None:
    proc = _run_cli(isolated_home, "--lang", "zh_CN", "identify", str(sample_copy), "--json", "--top", "3")
    assert proc.returncode == 0, proc.stderr
    data = _parse_single_json_line(proc.stdout)

    assert os.path.abspath(data["image"]) == os.path.abspath(str(sample_copy))
    assert isinstance(data["results"], list) and len(data["results"]) >= 1
    assert len(data["results"]) <= 3

    for item in data["results"]:
        assert set(item.keys()) == RESULT_KEYS

    top = data["results"][0]
    assert top["scientific_name"] == "Nymphicus hollandicus"
    assert isinstance(top["pinyin"], str) and len(top["pinyin"]) > 0
    assert top["rarity_tier"] in ("common", "occasional", "uncommon", "rare", "legendary", None)

    size = data["image_size"]
    assert isinstance(size, list) and len(size) == 2
    w, h = size
    assert w > 0 and h > 0

    bbox = data["bbox"]
    assert isinstance(bbox, list) and len(bbox) == 4
    x0, y0, x1, y1 = bbox
    assert 0 <= x0 < x1 <= w
    assert 0 <= y0 < y1 <= h

    assert "gps" in data
    assert "geo_filter" in data


def test_identify_json_en_hides_pinyin_and_protection(isolated_home: Path, sample_copy: Path) -> None:
    proc = _run_cli(isolated_home, "--lang", "en_US", "identify", str(sample_copy), "--json", "--top", "1")
    assert proc.returncode == 0, proc.stderr
    data = _parse_single_json_line(proc.stdout)

    assert len(data["results"]) >= 1
    top = data["results"][0]
    assert top["scientific_name"] == "Nymphicus hollandicus"
    assert top["pinyin"] is None
    assert top["china_protection"] is None


def test_identify_json_no_yolo_sets_bbox_null(isolated_home: Path, sample_copy: Path) -> None:
    proc = _run_cli(
        isolated_home, "--lang", "zh_CN", "identify", str(sample_copy), "--json", "--no-yolo", "--top", "2"
    )
    assert proc.returncode == 0, proc.stderr
    data = _parse_single_json_line(proc.stdout)

    assert data["bbox"] is None
    assert isinstance(data["image_size"], list) and len(data["image_size"]) == 2


def test_identify_json_missing_file_returns_1_empty_stdout(isolated_home: Path, tmp_path: Path) -> None:
    missing = tmp_path / "does_not_exist.jpg"
    proc = _run_cli(isolated_home, "--lang", "zh_CN", "identify", str(missing), "--json")
    assert proc.returncode == 1
    assert proc.stdout == ""
    assert proc.stderr.strip() != ""
