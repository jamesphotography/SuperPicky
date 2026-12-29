#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
地区过滤带阻尼条件概率重归一化回归测试（issue #193）。
Regression tests for damped regional conditional probability renormalization (#193).
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Optional

import numpy as np
import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


class _FakeDB:
    """最小假鸟名库，避免测试依赖真实 SQLite / Minimal stub bird DB."""

    _BIRDS = {
        1729: ("银鸥", "European Herring Gull", "Larus argentatus", "euhgul1"),
        1730: ("美洲银鸥", "American Herring Gull", "Larus smithsonianus", "amhgul1"),
        1731: ("西伯利亚银鸥", "Vega Gull", "Larus vegae", "veggul1"),
        1720: ("环嘴鸥", "Ring-billed Gull", "Larus delawarensis", "ribgul"),
    }

    def get_bird_by_class_id(self, class_id: int) -> Optional[dict]:
        item = self._BIRDS.get(class_id)
        if not item:
            return None
        return {
            "chinese_simplified": item[0],
            "english_name": item[1],
            "scientific_name": item[2],
            "ebird_code": item[3],
            "short_description_zh": "",
        }

    def get_avilist_names_by_class_id(self, _class_id: int) -> None:
        return None

    def get_iucn_by_class_id(self, _class_id: int) -> None:
        return None

    def get_gbif_rarity_by_class_id(self, _class_id: int, _country: Optional[str] = None) -> None:
        return None

    def get_aesthetic_by_class_id(self, _class_id: int) -> None:
        return None


def _make_probs(entries: dict[int, float], size: int = 2000) -> np.ndarray:
    """构造测试用全类别概率向量 / Build a test probability vector."""
    probs = np.zeros(size, dtype=np.float32)
    for cid, p in entries.items():
        probs[cid] = p
    return probs


def test_sister_species_recovers_after_foreign_lookalike_filtered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    复现 issue #193：安大略（CA-ON）排除 European Herring Gull (72%) 后，
    本地的 American Herring Gull (原始 22%) 经带下限重归一化恢复至 73.3%，
    不再被默认 50% 门槛误杀。

    Issue #193 regression: when CA-ON excludes European Herring Gull (72%),
    American Herring Gull (raw 22%) recovers to 73.3% instead of being dropped
    below the default 50% confidence threshold.
    """
    import birdid.bird_identifier as bi

    monkeypatch.setattr(bi, "get_database_manager", lambda: _FakeDB())
    probs = _make_probs({1729: 0.72, 1730: 0.22, 1731: 0.03, 1720: 0.01})
    ca_on = {1730, 1731, 1720}

    results = bi.predict_bird(
        image=object(),  # type: ignore[arg-type]
        top_k=3,
        species_class_ids=ca_on,
        probs=probs,
    )
    assert [r["class_id"] for r in results] == [1730, 1731, 1720]
    assert results[0]["en_name"] == "American Herring Gull"
    # region_mass = 0.26 < floor 0.30 → denom = 0.30 → 22 / 0.30 = 73.33%
    assert results[0]["confidence"] == pytest.approx(22.0 / bi.REGION_RENORM_FLOOR, rel=1e-3)
    assert results[0]["confidence"] >= 50.0
    assert results[1]["confidence"] == pytest.approx(3.0 / bi.REGION_RENORM_FLOOR, rel=1e-3)


def test_exact_bayes_renorm_when_regional_mass_exceeds_floor(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    地区候选总概率 Z >= 0.30 时使用精确贝叶斯条件概率 p / Z。
    When regional probability mass Z >= floor, exact Bayesian p / Z is applied.
    """
    import birdid.bird_identifier as bi

    monkeypatch.setattr(bi, "get_database_manager", lambda: _FakeDB())
    probs = _make_probs({1729: 0.50, 1730: 0.45, 1731: 0.05})
    ca_on = {1730, 1731}

    results = bi.predict_bird(
        image=object(),  # type: ignore[arg-type]
        top_k=2,
        species_class_ids=ca_on,
        probs=probs,
    )
    assert results[0]["class_id"] == 1730
    assert results[0]["confidence"] == pytest.approx(90.0, rel=1e-3)
    assert results[1]["confidence"] == pytest.approx(10.0, rel=1e-3)


def test_tiny_noise_never_inflates_past_threshold(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    阻尼下限护栏：当本地候选总概率极低（0.8% + 0.4% = 1.2%）时，绝不把噪声
    放大成 66.7% 假高置信度（仍远低于 50%）。

    Damping guardrail: tiny local noise (0.8% + 0.4%) must never inflate to
    66.7% false high confidence.
    """
    import birdid.bird_identifier as bi

    monkeypatch.setattr(bi, "get_database_manager", lambda: _FakeDB())
    probs = _make_probs({1729: 0.96, 1730: 0.008, 1731: 0.004})
    ca_on = {1730, 1731}

    results = bi.predict_bird(
        image=object(),  # type: ignore[arg-type]
        top_k=2,
        species_class_ids=ca_on,
        probs=probs,
    )
    assert len(results) == 2
    assert results[0]["confidence"] == pytest.approx(0.8 / bi.REGION_RENORM_FLOOR, rel=1e-3)
    assert results[0]["confidence"] < 5.0


def test_unfiltered_keeps_raw_probabilities_unchanged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    不启用地区过滤（species_class_ids=None）时保持原始 softmax 概率不变。
    Without regional filtering, raw softmax probabilities are preserved unchanged.
    """
    import birdid.bird_identifier as bi

    monkeypatch.setattr(bi, "get_database_manager", lambda: _FakeDB())
    probs = _make_probs({1729: 0.72, 1730: 0.22})

    results = bi.predict_bird(
        image=object(),  # type: ignore[arg-type]
        top_k=2,
        species_class_ids=None,
        probs=probs,
    )
    assert results[0]["class_id"] == 1729
    assert results[0]["confidence"] == pytest.approx(72.0, rel=1e-3)
    assert results[1]["confidence"] == pytest.approx(22.0, rel=1e-3)
