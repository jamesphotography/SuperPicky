#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
PR #174 跟进：解码线程数的默认值与下限。

2026-11-29 在 Apple Silicon（MPS）上 440 张 Z9 NEF 交替实测：瓶颈在 GPU 推理，解码开 4 条
与 2 条耗时相同（127.6s vs 127.9s），4 条却多占约 300MB 内存，2 条回到 RC8 水平。因此 MPS
默认 2 条；CUDA / CPU 仍按作者在 Windows 上的实测默认 4 条（不超过逻辑核心数）。
用户用 SUPERPICKY_DECODE_PREFETCH_DEPTH=1 要求单线程时必须真的是 1 条——这是给内存紧张机器
的退路，原先的下限 2 会把它悄悄抬成 2。

Follow-up to PR #174: on MPS 4 decoders were no faster than 2 but used ~300MB more, so MPS
defaults to 2; CUDA/CPU keep 4. An explicit request for one decoder must be honoured.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core.memory_budget import (
    MIN_DECODE_WORKERS,
    clamp_prefetch_workers,
    default_decode_workers,
)

GIB = 1024 ** 3


def test_mps_defaults_to_two_decoders():
    """MPS：默认 2 条。"""
    assert default_decode_workers("mps", 10) == 2


def test_cuda_and_cpu_default_to_four_capped_by_cores():
    """CUDA / CPU：默认 4 条，但不超过逻辑核心数。"""
    assert default_decode_workers("cuda", 24) == 4
    assert default_decode_workers("cpu", 24) == 4
    assert default_decode_workers("cpu", 2) == 2
    assert default_decode_workers("cuda", 1) == 1


def test_unknown_core_count_falls_back_to_one():
    """os.cpu_count() 返回 None 时保守取 1。"""
    assert default_decode_workers("cpu", None) == 1
    assert default_decode_workers("mps", None) == 1


def test_explicit_single_decoder_is_honoured():
    """用户明确要 1 条：clamp 不得抬高。"""
    assert MIN_DECODE_WORKERS == 1
    assert clamp_prefetch_workers(1, available_bytes=64 * GIB) == (1, False)


def test_memory_pressure_can_shrink_to_one():
    """内存极紧时可以缩到 1 条，而不是被下限卡在 2 条。"""
    workers, limited = clamp_prefetch_workers(8, available_bytes=256 * 1024 * 1024)
    assert (workers, limited) == (1, True)
