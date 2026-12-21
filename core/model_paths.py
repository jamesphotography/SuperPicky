# -*- coding: utf-8 -*-
"""
模型外置路径解析与同步辅助模块（支持无模型轻量更新包）。
Externalized model path resolution & sync helper (enables lightweight no-model updates).

查找顺序 / Lookup priority:
1. 用户数据目录（`SUPERPICKY_MODELS_DIR` 环境变量优先，否则
   macOS `~/Library/Application Support/SuperPicky/models/`、
   Windows `%LOCALAPPDATA%\\SuperPicky\\models\\`、
   Linux `~/.config/SuperPicky/models/`）
2. 程序随包目录 / 安装目录（`models/`）

完整安装包首次启动时，可调用 `sync_bundled_models_to_user_dir()` 将随包 `.onnx`
模型原子同步到用户数据目录；后续下载不含模型的轻量更新包覆盖安装程序本体后，
新版本会自动复用用户数据目录中的模型，无需重新下载。
"""

from __future__ import annotations

import os
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Dict, Iterable, Optional

from config import (
    get_app_data_dir,
    get_bundled_resource_dir,
    get_install_scoped_resource_path,
    get_packaged_model_relative_path,
    get_runtime_meipass,
)

# 随包分发的 5 个核心 ONNX 推理模型文件名
# The 5 core ONNX inference model filenames shipped with SuperPicky 5.0
CORE_ONNX_MODELS = (
    "yolo11l-seg.onnx",
    "superFlier_efficientnet_fp16w.onnx",
    "cub200_keypoint_resnet50_slim_fp16w.onnx",
    "cfanet_iaa_ava_res50_fp16w.onnx",
    "birdtrace_fastvit_ma36_10k_fp16w.onnx",
)


def get_user_models_dir(app_name: str = "SuperPicky") -> Path:
    """
    返回用户数据目录下的外置模型目录路径。
    支持通过环境变量 `SUPERPICKY_MODELS_DIR` 显式覆盖。

    参数:
    app_name (str): 应用目录名，默认 "SuperPicky"

    返回:
    Path: 外置模型目录路径（不强制创建）

    Return the externalized models directory under the user data directory,
    or `SUPERPICKY_MODELS_DIR` when explicitly set.
    """
    override = os.environ.get("SUPERPICKY_MODELS_DIR", "").strip()
    if override:
        return Path(override)
    return get_app_data_dir(app_name) / "models"


def _extract_model_filename(relative_path: str) -> str:
    """提取模型相对路径中的文件名（兼容 `models/xxx` 或直接 `xxx`）。"""
    normalized = relative_path.replace("\\", "/").strip("/")
    if normalized.startswith("models/"):
        return normalized.split("/", 1)[1]
    return os.path.basename(normalized)


def get_bundled_model_path(relative_path: str) -> Path:
    """
    返回随包/安装目录中的模型路径（不含用户数据目录优先级）。

    参数:
    relative_path (str): 例如 `"models/yolo11l-seg.onnx"` 或 `"yolo11l-seg.onnx"`

    返回:
    Path: 随包模型路径

    Return the bundled/install-scoped path for a model file.
    """
    filename = _extract_model_filename(relative_path)
    rel = f"models/{filename}"
    packaged_rel = get_packaged_model_relative_path(rel)
    candidate = get_install_scoped_resource_path(rel, packaged_relative_path=packaged_rel)
    if candidate.is_file():
        return candidate
    if getattr(sys, "frozen", False):
        meipass = get_runtime_meipass()
        if meipass is not None:
            mp = Path(meipass) / rel
            if mp.is_file():
                return mp
    return candidate


def resolve_model_path(relative_path: str) -> Path:
    """
    按优先级解析模型文件路径：用户数据目录优先，找不到再回退随包/项目目录。

    参数:
    relative_path (str): 相对路径或文件名，如 `"models/yolo11l-seg.onnx"`

    返回:
    Path: 最终可用的模型路径（若均不存在则返回默认随包路径以便报错提示）

    Resolve a model file path: user data models dir first, then bundled/project dir.
    """
    filename = _extract_model_filename(relative_path)
    if filename:
        user_candidate = get_user_models_dir() / filename
        try:
            if user_candidate.is_file() and user_candidate.stat().st_size > 0:
                return user_candidate
        except OSError:
            pass
    return get_bundled_model_path(relative_path)


def sync_bundled_models_to_user_dir(
    filenames: Optional[Iterable[str]] = None,
    *,
    force_in_dev: bool = False,
) -> Dict[str, int]:
    """
    将随包 `.onnx` 模型同步到用户数据目录（原子拷贝，已存在且大小一致时秒跳过）。

    默认仅在冻结打包态（`sys.frozen == True`）执行，避免开发环境误把仓库 `models/`
    复制一份到用户目录；测试或脚本可传 `force_in_dev=True`。

    参数:
    filenames (Optional[Iterable[str]]): 要同步的模型文件名列表，默认 `CORE_ONNX_MODELS`
    force_in_dev (bool): 非冻结环境下是否强制执行同步，默认 False

    返回:
    Dict[str, int]: `{"copied": int, "skipped": int, "missing": int, "failed": int}`

    Sync bundled ONNX models into the user models directory atomically, skipping
    files that already exist with matching size. Only runs in frozen builds unless
    `force_in_dev=True`.
    """
    stats = {"copied": 0, "skipped": 0, "missing": 0, "failed": 0}
    if not force_in_dev and not getattr(sys, "frozen", False):
        return stats

    names = list(filenames) if filenames is not None else list(CORE_ONNX_MODELS)
    dest_dir = get_user_models_dir()

    for name in names:
        src = get_bundled_model_path(name)
        if not src.is_file():
            # 再兜底检查一次 bundled_resource_dir/models/<name>
            alt = get_bundled_resource_dir() / "models" / _extract_model_filename(name)
            if alt.is_file():
                src = alt
            else:
                stats["missing"] += 1
                continue

        try:
            src_size = src.stat().st_size
            if src_size <= 0:
                stats["missing"] += 1
                continue
        except OSError:
            stats["missing"] += 1
            continue

        dest = dest_dir / _extract_model_filename(name)
        try:
            if dest.is_file() and dest.stat().st_size == src_size:
                stats["skipped"] += 1
                continue
        except OSError:
            pass

        try:
            dest_dir.mkdir(parents=True, exist_ok=True)
            fd, tmp_path = tempfile.mkstemp(prefix=".sp_model_", suffix=".tmp", dir=str(dest_dir))
            os.close(fd)
            try:
                shutil.copy2(str(src), tmp_path)
                os.replace(tmp_path, str(dest))
                stats["copied"] += 1
            except Exception:
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass
                raise
        except Exception:
            stats["failed"] += 1

    return stats
