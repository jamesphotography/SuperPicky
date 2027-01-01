#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Core Photo Processor - 核心照片处理器
提取自 GUI 和 CLI 的共享业务逻辑

职责：
- 文件扫描和 RAW 转换
- 调用 AI 检测
- 调用 RatingEngine 评分
- 写入 EXIF 元数据
- 文件移动和清理
"""

import os
import sys
import time
import json
import math
import subprocess
import shutil
import threading
import queue
from collections import Counter, deque
import numpy as np
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor, as_completed
from functools import partial
from typing import Any, Dict, List, Optional, Callable, Set, Tuple
from dataclasses import dataclass, field
from datetime import datetime

# 现有模块
from tools.find_bird_util import raw_to_jpeg
from ai_model import load_yolo_model, detect_and_draw_birds, read_image_bgr
from core.rating_quota import RATING_FORMULA, W_TOPIQ, picked_indices
from tools.report_db import ReportDB, format_bird_head
from tools.exiftool_manager import get_exiftool_manager
from tools.file_utils import ensure_hidden_directory, clear_readonly_attribute
from tools.resume_state import ResumeStateManager
from advanced_config import get_advanced_config
from core.rating_engine import RatingEngine, create_rating_engine_from_config
from core.keypoint_detector import KeypointDetector, get_keypoint_detector
from core.metadata_batch import merge_items_by_file
from core.metadata_fields import metadata_output_state
from core.photo_companions import FolderFiles, companion_files, is_dop, photo_stem
from core.rating_caption import CaptionFacts, build_caption, outcome_from_reason_key
from core.iso_sharpness import ISO_BASE, ISO_MIN_FACTOR, ISO_PENALTY_FACTOR, iso_sharpness_factor
from core.ordered_decode import OrderedDecodeGate
from core.memory_budget import (
    InflightByteBudget,
    available_memory_bytes,
    clamp_count,
    clamp_prefetch_workers,
    default_decode_workers,
    clamp_queue_depth,
    MAX_EXIF_BATCH_SIZE,
    MAX_EXIF_QUEUE_BATCHES,
)
from core.flight_detector import FlightDetector, get_flight_detector, FlightResult
from core.exposure_detector import ExposureDetector, get_exposure_detector, ExposureResult
from core.focus_point_detector import (
    FocusPointDetector,
    get_focus_detector,
    invalidate_exif_cache,
    verify_focus_in_bbox,
    arbitrate_focus_weights,
    weights_without_focus_point,
)
from core.burst_species import BirdIdOutcome, reconcile_burst_species
from core.incremental_cull import (
    HistoricalV2Context,
    find_max_burst_id,
    inspect_directory_delta,
    load_historical_v2_context,
    merge_incremental_manifest,
    scan_root_photos,
)
from tools.species_display import UNCONFIRMED_SPECIES_MIN_CONFIDENCE

from constants import RATING_FOLDER_NAMES, RAW_EXTENSIONS, JPG_EXTENSIONS, HEIF_EXTENSIONS, get_rating_folder_names
from tools.zh_convert import species_display, species_folder_name, zh_text

# 国际化
from tools.i18n import get_i18n


def compute_organize_db_updates(files_to_move: List[Dict]) -> Dict[str, Dict[str, str]]:
    """
    整理阶段移动完文件后，算出每个 prefix 该写回 DB 的路径字段。

    一个 prefix 可能对应三个文件：RAW、同名 JPEG、XMP 侧车。三者共用
    ``filename`` 的前缀（也是 DB 主键），所以必须明确谁能决定 ``current_path``：

    - ``current_path`` 只认原图本体，且 **RAW 优先于 JPEG**。原先对 RAW 和
      JPEG 都写 current_path，后处理的 JPEG 会覆盖 RAW 的路径，导致 RAW 从库
      里消失、后续所有移动都只搬那个 JPEG（2026-09-05 在现网数据中确认）。
      XMP 早就有跳过保护，JPEG 一直没有。
    - ``temp_jpeg_path`` 只认 JPEG。
    - XMP 两个字段都不写。

    Decide the DB path fields per prefix after the organize stage. RAW, its
    companion JPEG and the XMP sidecar share one prefix (the DB key), so
    ``current_path`` must come from the image body with RAW taking precedence —
    otherwise a same-named JPEG overwrites the RAW's path and the RAW
    disappears from the library.

    参数 / Args:
        files_to_move: [{'filename': 带扩展名的文件名, 'folder': 目标相对目录}, …]

    返回 / Returns:
        Dict[str, Dict[str, str]]: {prefix: {字段: 相对路径}}，可直接喂
        report_db.update_photo。
    """
    updates: Dict[str, Dict[str, str]] = {}
    for file_info in files_to_move:
        filename = file_info.get('filename') or ''
        if not filename:
            continue
        lower = filename.lower()
        # 边车和 .dop 不参与任何路径字段 / sidecars own neither field
        if lower.endswith('.xmp') or is_dop(filename):
            continue

        prefix = os.path.splitext(filename)[0]
        rel_path = os.path.join(file_info.get('folder') or '', filename)
        entry = updates.setdefault(prefix, {})
        is_jpeg = lower.endswith(('.jpg', '.jpeg'))

        if is_jpeg:
            entry['temp_jpeg_path'] = rel_path
            # 只有在还没有 RAW 认领 current_path 时，JPEG 才顶上（纯 JPEG 照片）
            # A JPEG claims current_path only when no RAW did (JPEG-only shots).
            entry.setdefault('current_path', rel_path)
        else:
            # RAW / 其它原图本体：无条件占据 current_path，覆盖 JPEG 的占位
            # The image body always wins current_path.
            entry['current_path'] = rel_path

    return updates


def build_path_update_data(yolo_item: Dict[str, Any], dir_path: str) -> Dict[str, str]:
    """
    处理一张照片后应写入 DB 的路径字段（相对 dir_path）。

    - ``original_path``：原图本体——有 RAW 用 RAW；否则用这张图自己，但缓存预览图
      （.superpicky/cache 下或 tmp_ 前缀）不算原图；
    - ``current_path``：原图本体**当前确实在磁盘上**时与 original_path 相同。
      处理开始时 ai_model 把「送进 YOLO 的那张图」记成 current_path，RAW 照片
      就是缓存预览图。分类整理会再用 RAW 的真实位置覆盖它，但平铺布局不整理，
      此前 current_path 就一直停在预览图上，浏览器的打开/复制路径/改星级/删除都
      作用到预览图（issue #118）。这里在源头写对；
    - ``temp_jpeg_path``：识别用的 JPEG（缓存预览图、tmp_ 文件或照片自身的 JPEG）。

    参数 / Parameters:
    yolo_item (Dict[str, Any]): 需含 filename / filepath / file_prefix / raw_path
    dir_path (str): 处理目录（相对路径的基准）

    返回 / Returns:
    Dict[str, str]: 需要写入的路径字段，没有把握的字段不出现

    Path fields to record after processing one photo. current_path points at the
    image body whenever it exists on disk, so the flat layout (which never
    reorganises files) no longer leaves it on the cache preview.
    """
    filename = yolo_item.get("filename", "") or ""
    filepath = yolo_item.get("filepath", "") or ""
    prefix = str(yolo_item.get("file_prefix", "") or "")
    raw_path = yolo_item.get("raw_path")
    filename_norm = str(filename).replace("\\", "/")
    filepath_norm = str(filepath).replace("\\", "/")
    is_cache = ".superpicky/cache" in filename_norm or prefix.startswith("tmp_")

    data: Dict[str, str] = {}
    # 1. original_path / current_path：原图本体
    # The image body: the RAW when there is one, else this picture unless it is a cache file.
    if raw_path:
        data["original_path"] = os.path.relpath(raw_path, dir_path)
        body = raw_path
    elif not is_cache:
        data["original_path"] = os.path.relpath(filepath, dir_path)
        body = filepath
    else:
        body = None
    if body and os.path.exists(body):
        data["current_path"] = data["original_path"]

    # 2. temp_jpeg_path：识别所用的 JPEG / the JPEG used for identification
    if ".superpicky/cache" in filepath_norm:
        data["temp_jpeg_path"] = os.path.relpath(filepath, dir_path)
    elif prefix.startswith("tmp_"):
        data["temp_jpeg_path"] = filename
    elif filepath.lower().endswith((".jpg", ".jpeg")):
        # RAW+JPG 配对或纯 JPG：直接把 JPG 写进 temp_jpeg_path
        # RAW+JPG pair or JPEG-only: record the JPEG itself.
        data["temp_jpeg_path"] = os.path.relpath(filepath, dir_path)
    return data


def burst_candidates(raw_dict: Dict[str, str], jpg_dict: Dict[str, str]) -> Dict[str, str]:
    """
    连拍检测的照片表：RAW（含按 RAW 处理的 HEIF）加上没有同名 RAW 的 JPG。
    只拍 JPG 的机身/设置也能分出连拍组；RAW+JPG 同名的一对只算一张（取 RAW）。

    参数:
    raw_dict (Dict[str, str]): {前缀: RAW 扩展名}
    jpg_dict (Dict[str, str]): {前缀: JPG 扩展名}（含与 RAW 同名的 JPG）

    返回:
    Dict[str, str]: {前缀: 扩展名}

    Photos for burst detection: RAW (incl. HEIF processed as RAW) plus JPGs
    without a same-name RAW, so JPG-only shooting gets burst groups too; a
    RAW+JPG pair counts once, as its RAW.
    """
    return {**{p: e for p, e in (jpg_dict or {}).items() if p not in raw_dict}, **raw_dict}


def burst_db_updates(burst_map: Dict[str, int],
                     burst_positions: Dict[str, int]) -> Dict[str, Tuple[int, int]]:
    """
    把引擎的连拍分组换成 report.db 的批量更新表。

    burst_map 里组号 0 表示不属于连拍组，跳过；键换成 report.db 的 filename
    （去扩展名的文件名前缀），值为 (burst_id, burst_position)。位置缺失时按 0 记。

    参数:
    burst_map (Dict[str, int]): {照片绝对路径: 组号}，0 = 非连拍
    burst_positions (Dict[str, int]): {照片绝对路径: 组内按时间的位置（从 1 起）}

    返回:
    Dict[str, Tuple[int, int]]: {filename 前缀: (burst_id, burst_position)}

    Turn the engine's burst groups into a report.db bulk-update map. Group id 0
    (not a burst) is skipped; keys are report.db filenames (prefix without
    extension); values are (burst_id, burst_position), position 0 if missing.
    """
    updates: Dict[str, Tuple[int, int]] = {}
    for filepath, gid in (burst_map or {}).items():
        if not gid or gid <= 0:
            continue
        prefix = os.path.splitext(os.path.basename(filepath))[0]
        updates[prefix] = (int(gid), int((burst_positions or {}).get(filepath, 0)))
    return updates


def confirmed_species_db_fields(cn_name: str, en_name: str, confidence: float,
                                burst_source: Optional[str]) -> Dict[str, Any]:
    """
    达到识鸟阈值、鸟种已确认时写进 report.db 的基础字段。

    参数:
    cn_name (str): 中文鸟名
    en_name (str): 英文鸟名
    confidence (float): 识别置信度（%）；连拍统一时是胜出帧的
    burst_source (Optional[str]): 连拍统一时胜出帧的文件名，否则 None

    返回:
    Dict[str, Any]: 交给 report_db.update_photo 的字段

    burst_species_source 记连拍统一的来源帧（#162），不是统一来的写 None，以清掉
    重处理残留；同时清掉待确定候选（重处理时可能残留）。

    The base report.db fields for a confirmed species. burst_species_source
    records the burst frame the species was unified from (#162), None
    otherwise so a re-run clears stale values; any stale unconfirmed
    candidate is cleared too.
    """
    return {
        'bird_species_cn': cn_name,
        'bird_species_en': en_name,
        'birdid_confidence': confidence,
        'burst_species_source': burst_source or None,
        'alt_species_cn': None,
        'alt_species_en': None,
        'alt_confidence': None,
    }


@dataclass
class ProcessingSettings:
    """处理参数配置"""
    ai_confidence: int = 50
    sharpness_threshold: int = 400   # 头部区域锐度达标阈值 (200-600)
    nima_threshold: float = 5.0      # V3.9.4: TOPIQ 美学达标阈值，与 GUI 滑块默认值一致
    save_crop: bool = True
    normalization_mode: str = 'log_compression'  # 默认使用log_compression，与GUI一致
    detect_flight: bool = True       # V3.4: 飞版检测开关
    detect_exposure: bool = True     # V3.9.4: 曝光检测开关（默认开启，与 GUI 一致）
    exposure_threshold: float = 0.10 # V3.8: 曝光阈值 (0.05-0.20)
    detect_burst: bool = True        # V4.0: 连拍检测开关（默认开启）
    # BirdID 自动识别设置
    auto_identify: bool = False       # 选片时自动识别鸟种（默认关闭）
    # 启用 eBird 区域过滤：GPS 定位到的省州（中澳美加）或国家清单，无 GPS 用手选 /
    # Enable eBird region filtering: GPS-located state/province (CN/AU/US/CA) or country list, else the manual selection.
    birdid_use_geo_filter: bool = True
    birdid_country_code: str = None   # 手选国家代码（无 GPS 时用）
    birdid_region_code: str = None    # 手选地区代码（无 GPS 时用）
    birdid_confidence_threshold: float = 50.0  # 置信度阈值（默认 50%，可在「高级设置 → 自动识鸟」调整 50-95%）
    # 鸟种英文名显示格式 (AviList mapping)
    name_format: str = "default"       # "default" | "avilist" | "clements" | "birdlife" | "scientific"
    # 性能日志模式
    perf_logging: bool = False         # 是否输出性能分解日志
    perf_log_every: int = 25           # 每处理 N 张输出一次中间性能摘要
    perf_system_metrics: bool = False  # 是否尝试输出 CPU/内存快照（需 psutil）


@dataclass
class ProcessingCallbacks:
    """回调函数（用于进度更新和日志输出）"""
    log: Optional[Callable[[str, str], None]] = None
    progress: Optional[Callable[[int], None]] = None
    should_stop: Optional[Callable[[], bool]] = None
    crop_preview: Optional[Callable[[Any], None]] = None  # V4.2: 裁剪预览回调
    # 收尾阶段状态文字（汇总识鸟 / 定星 / 写评分 x/y / 整理 / 清理），进度条此时停在 99%~100%
    # Stage status text for the post-processing stages, while the bar sits at 99-100%
    status: Optional[Callable[[str], None]] = None
    # 逐项进度回调 (done, total, current_filename, stage) / Per-item progress callback
    item_progress: Optional[Callable[[int, int, str, str], None]] = None
    # 阶段英文标识回调 (stage_key) / Short stage identifier callback (for JSONL CLI)
    stage: Optional[Callable[[str], None]] = None


@dataclass
class ProcessingResult:
    """处理结果数据"""
    stats: Dict[str, Any] = field(default_factory=dict)
    file_ratings: Dict[str, int] = field(default_factory=dict)
    star_3_photos: List[Dict] = field(default_factory=list)
    total_time: float = 0.0
    avg_time: float = 0.0


class ProcessingCancelled(RuntimeError):
    """Raised when processing is cancelled by the caller."""


def compute_xmp_label(is_flying: bool, focus_status: Optional[str], translate) -> Optional[str]:
    """
    计算 XMP:Label 颜色名(B+ 默认映射,Paul P2):
    飞鸟=蓝(优先) > 精焦 BEST=绿 > 脱焦 BAD/WORST=红;GOOD/无鸟不打标签。
    Lightroom 按本地化字符串匹配标签色,语言包缺 key 时回退英文色名,
    绝不把 key 串写进 LR(4.3.0 白框陷阱防御)。

    Compute the XMP:Label color name (B+ default mapping): flying=Blue
    (highest priority) > BEST=Green > BAD/WORST=Red; GOOD or no bird gets
    no label. Falls back to English color names when the language pack
    lacks a key (LR matches labels by localized string).

    参数 / Parameters:
        is_flying (bool): 是否飞鸟 / whether the bird is flying.
        focus_status (Optional[str]): BEST/GOOD/BAD/WORST 或 None。
        translate: i18n.t 同签名的翻译函数 / i18n.t-compatible callable.

    返回 / Returns:
        Optional[str]: 本地化颜色名;None=不写标签。
    """
    if is_flying:
        label = translate("xmp_labels.flight")
        return "Blue" if label == "xmp_labels.flight" else label
    if focus_status == "BEST":
        label = translate("xmp_labels.focus")
        return "Green" if label == "xmp_labels.focus" else label
    if focus_status in ("BAD", "WORST"):
        label = translate("xmp_labels.defocus")
        return "Red" if label == "xmp_labels.defocus" else label
    return None


class PhotoProcessor:
    """
    核心照片处理器
    
    封装所有业务逻辑，GUI 和 CLI 都调用这个类
    """
    
    def __init__(
        self,
        dir_path: str,
        settings: ProcessingSettings,
        callbacks: Optional[ProcessingCallbacks] = None
    ):
        """
        初始化处理器
        
        Args:
            dir_path: 处理目录路径
            settings: 处理参数
            callbacks: 回调函数（进度、日志）
        """
        self.dir_path = dir_path
        self.settings = settings
        self.callbacks = callbacks or ProcessingCallbacks()
        self.config = get_advanced_config()
        
        # 初始化评分引擎
        self.rating_engine = create_rating_engine_from_config(self.config)
        # 使用 UI 设置更新达标阈值
        self.rating_engine.update_thresholds(
            sharpness_threshold=settings.sharpness_threshold,
            nima_threshold=settings.nima_threshold
        )
        
        # 获取国际化实例
        self.i18n = get_i18n()
        
        
        # 统计数据（支持 0/1/2/3 星）
        self.stats = {
            'total': 0,
            'star_3': 0,
            'picked': 0,
            'star_2': 0,
            'star_1': 0,  # 普通照片（合格）
            'star_0': 0,  # 普通照片（问题）
            'no_bird': 0,
            'failed': 0,  # V4.5: 处理异常被跳过的照片计数 / photos skipped due to per-photo errors
            'flying': 0,  # V3.6: 飞鸟照片计数
            'focus_precise': 0,  # V4.2: 精焦照片计数（红色标签）
            'exposure_issue': 0,  # V3.8: 曝光问题计数
            'bird_species': [],  # V4.2: 识别的鸟种列表 [{'cn_name': '...', 'en_name': '...'}]
            'start_time': 0,
            'end_time': 0,
            'total_time': 0,
            'avg_time': 0
        }
        
        # 内部状态
        self.file_ratings = {}
        self.star_3_photos = []
        # 每张照片的评分说明事实（original_prefix → CaptionFacts），精选阶段据此重写题注
        # Per-photo caption facts; the picked stage rebuilds captions from them
        self._caption_facts: Dict[str, CaptionFacts] = {}
        # V4.5: 处理异常被跳过的照片文件名，供最终汇总提示（这些照片未评分/未整理）
        # V4.5: Filenames skipped by per-photo error handling, surfaced in the
        # end-of-run summary (these photos were neither rated nor organized).
        self.failed_photos: List[str] = []
        self.temp_converted_jpegs = set()  # V4.0: Track temp-converted JPEGs to avoid deleting user originals
        self.file_bird_species = {}  # V4.0: Track bird species per file: {'cn_name': '...', 'en_name': '...'}
        self.burst_map = {}  # V4.0.4: Track burst group IDs: {filepath: group_id}, 0 = not a burst
        # 组内按拍摄时间的位置（从 1 起），与 burst_map 一起在处理结束时写进 report.db
        # Position within the burst by capture time (from 1); written to report.db
        # together with burst_map at the end of the run.
        self.burst_positions: Dict[str, int] = {}
        # SQLite 报告数据库（替代 CSV 缓存）
        self.report_db = None  # 在 _run_ai_detection 中初始化
        self.resume_state = ResumeStateManager(dir_path)
        self._stop_requested = False
        self._incremental_mode = False
        self._historical_v2_ctx: Optional[HistoricalV2Context] = None
        # 本批采用的美学占比（0–1），见 _aesthetics_weight / aesthetics share of this batch
        self._run_aes_weight: Optional[float] = None
        
        # 性能日志开关（支持 settings 和环境变量）
        env_perf = os.getenv("SUPERPICKY_PERF_LOG", "").strip().lower() in {"1", "true", "yes", "on"}
        env_perf_sys = os.getenv("SUPERPICKY_PERF_SYS", "").strip().lower() in {"1", "true", "yes", "on"}
        env_perf_every = os.getenv("SUPERPICKY_PERF_EVERY", "").strip()
        
        self._perf_enabled = bool(settings.perf_logging or env_perf)
        self._perf_system_metrics = bool(settings.perf_system_metrics or env_perf_sys)
        self._perf_log_every = max(1, int(settings.perf_log_every or 25))
        if env_perf_every.isdigit():
            self._perf_log_every = max(1, int(env_perf_every))
        
        self._perf_stats = {
            'photos': 0,
            'photo_total_ms': 0.0,
            'early_exit': 0,
            'stage_ms': {},
            'exif_flush_count': 0,
            'checkpoints': 0,
        }
        
        if self._perf_enabled:
            self._log(
                f"⏱ PERF mode enabled (every={self._perf_log_every}, "
                f"system_metrics={'on' if self._perf_system_metrics else 'off'})"
            )
    
    def _log(self, msg: str, level: str = "info"):
        """内部日志方法"""
        if self.callbacks.log:
            self.callbacks.log(msg, level)
    
    def _log_inference_backends(self) -> None:
        """
        在处理日志里写一行各模型实际用的推理后端，退回 CPU 的模型另起一行写原因。
        Log one line with the backend each model actually used, plus a line per CPU fallback.

        打包版（Mac 双击启动、Windows 安装版）没有控制台，core.onnx_runtime 建会话时的 print 看不到；
        写进界面日志与 superpicky.log 后，用户反馈时日志里就能直接看出有没有用上显卡（DirectML / CoreML）。
        没走 ONNX（旧 torch 路径）时没有记录，不写。写日志失败不影响处理结果。
        Packaged apps have no console, so the session prints are invisible; putting this into the
        on-screen log and superpicky.log shows whether the GPU was used. Nothing is logged on the
        legacy torch path; a failure here never affects the result.
        """
        try:
            from core.onnx_runtime import backend_report  # noqa: PLC0415

            summary, fallbacks = backend_report()
            if not summary:
                return
            self._log(self.i18n.t("logs.inference_backends", backends=summary))
            for line in fallbacks:
                self._log(self.i18n.t("logs.inference_backend_fallback", detail=line), "warning")
        except Exception:  # noqa: BLE001 — 只是诊断信息 / diagnostics only
            pass

    def _progress(self, percent: int):
        """内部进度更新"""
        if self.callbacks.progress:
            self.callbacks.progress(percent)

    def _status(self, key: str, **kwargs) -> None:
        """
        开头与收尾阶段的状态（只显示在状态条，不进日志）；回调出错不影响处理。
        Stage status for the banner only (not logged); callback errors are ignored.
        """
        if self.callbacks.stage:
            try:
                self.callbacks.stage(key)
            except Exception:
                pass
        if not self.callbacks.status:
            return
        try:
            self.callbacks.status(self.i18n.t(key, **kwargs))
        except Exception:
            pass

    def request_stop(self) -> None:
        self._stop_requested = True

    def _should_stop(self) -> bool:
        if self._stop_requested:
            return True
        if not self.callbacks.should_stop:
            return False
        try:
            return bool(self.callbacks.should_stop())
        except Exception:
            return False

    def _is_cancelled(self) -> bool:
        """
        检查处理任务是否已请求取消（纯布尔查询，不抛出异常）。

        返回:
        bool: 若已收到取消请求返回 True，否则返回 False。

        Check whether processing cancellation has been requested without raising.

        Return:
        bool: True if cancellation was requested, False otherwise.
        """
        return self._should_stop()

    def _check_cancelled(self) -> None:
        if self._is_cancelled():
            raise ProcessingCancelled("Processing cancelled")
    
    def _perf_add_stage(self, stage: str, ms: float):
        """累计阶段耗时（毫秒）"""
        if not self._perf_enabled:
            return
        if ms is None:
            return
        ms = max(0.0, float(ms))
        self._perf_stats['stage_ms'][stage] = self._perf_stats['stage_ms'].get(stage, 0.0) + ms
    
    def _perf_record_photo(self, photo_ms: float, photo_stage_ms: Dict[str, float], early_exit: bool = False):
        """记录单张耗时并按间隔输出检查点"""
        if not self._perf_enabled:
            return
        
        self._perf_stats['photos'] += 1
        self._perf_stats['photo_total_ms'] += max(0.0, float(photo_ms))
        if early_exit:
            self._perf_stats['early_exit'] += 1
        
        for stage, ms in photo_stage_ms.items():
            self._perf_add_stage(stage, ms)
        
        if self._perf_stats['photos'] % self._perf_log_every == 0:
            self._perf_stats['checkpoints'] += 1
            self._perf_log_checkpoint()
    
    def _perf_system_snapshot(self) -> str:
        """可选系统资源快照（依赖 psutil）"""
        if not self._perf_enabled or not self._perf_system_metrics:
            return ""
        try:
            import psutil
            p = psutil.Process(os.getpid())
            rss_gb = p.memory_info().rss / (1024 ** 3)
            cpu = psutil.cpu_percent(interval=None)
            return f", cpu={cpu:.0f}%, rss={rss_gb:.1f}GB"
        except Exception:
            return ""
    
    def _perf_log_checkpoint(self):
        """输出中间性能摘要"""
        if not self._perf_enabled:
            return
        photos = self._perf_stats['photos']
        if photos <= 0:
            return
        
        avg_ms = self._perf_stats['photo_total_ms'] / photos
        stage = self._perf_stats['stage_ms']
        yolo = stage.get('yolo', 0.0) / photos
        keypoint = stage.get('keypoint', 0.0) / photos
        topiq = stage.get('topiq', 0.0) / photos
        flight = stage.get('flight', 0.0) / photos
        exposure = stage.get('exposure', 0.0) / photos
        focus = stage.get('focus', 0.0) / photos
        self._log(
            f"⏱ PERF [{photos}] avg={avg_ms/1000:.3f}s "
            f"(yolo={yolo:.0f}ms kp={keypoint:.0f}ms topiq={topiq:.0f}ms "
            f"flight={flight:.0f}ms exp={exposure:.0f}ms focus={focus:.0f}ms"
            f"{self._perf_system_snapshot()})"
        )
    
    def _perf_finalize(self):
        """输出最终性能摘要并写入 stats"""
        if not self._perf_enabled:
            return
        photos = self._perf_stats['photos']
        if photos <= 0:
            return
        
        avg_ms = self._perf_stats['photo_total_ms'] / photos
        stage_avg = {k: (v / photos) for k, v in self._perf_stats['stage_ms'].items()}
        
        self._log("⏱ PERF Summary:")
        self._log(
            f"  photos={photos}, early_exit={self._perf_stats['early_exit']}, "
            f"avg={avg_ms/1000:.3f}s/photo, exif_flush={self._perf_stats['exif_flush_count']}"
        )
        if stage_avg:
            # 只打印前 10 个最重阶段
            sorted_items = sorted(stage_avg.items(), key=lambda kv: kv[1], reverse=True)[:10]
            stage_text = ", ".join([f"{k}={v:.0f}ms" for k, v in sorted_items])
            self._log(f"  stage_avg: {stage_text}{self._perf_system_snapshot()}")
        
        self.stats['perf'] = {
            'enabled': True,
            'photos': photos,
            'early_exit': self._perf_stats['early_exit'],
            'avg_ms_per_photo': avg_ms,
            'stage_avg_ms': stage_avg,
            'exif_flush_count': self._perf_stats['exif_flush_count'],
        }
    
    # ============ V4.3: ISO 锐度归一化 ============
    # 高 ISO 噪点会虚高 Tenengrad 锐度值，需要根据 ISO 进行归一化补偿
    # 折算公式在 core/iso_sharpness.py，界面显示也用它，保证各处数字一致
    # The formula lives in core/iso_sharpness.py, shared with the UI displays
    ISO_BASE = ISO_BASE              # 基准 ISO（此值及以下不惩罚）
    ISO_PENALTY_FACTOR = ISO_PENALTY_FACTOR   # 每翻一倍 ISO 扣 5%
    ISO_MIN_FACTOR = ISO_MIN_FACTOR      # 最低系数（最多扣 50%）
    
    def _read_iso(self, filepath: str) -> int:
        """
        从 EXIF 读取 ISO 值
        
        V4.0.5: 优化 - 复用 focus_detector 的常驻 exiftool 进程，避免每次启动新进程
        
        Args:
            filepath: 图片文件路径（RAW 或 JPEG）
            
        Returns:
            ISO 值（整数），读取失败返回 None
        """
        try:
            # V4.0.5: 复用 focus_detector 的常驻 exiftool 进程
            focus_detector = get_focus_detector()
            exif_data = focus_detector.read_exif(filepath, ['ISO'])
            if exif_data and 'ISO' in exif_data:
                return int(exif_data['ISO'])
        except Exception:
            pass
        return None
    
    @staticmethod
    def _invalidate_exif_cache_for(file_paths) -> None:
        """
        使指定文件的合并读取缓存失效（写回元数据后必须调用）。

        薄封装：实际实现在 core.focus_point_detector.invalidate_exif_cache，那里也
        是 ExifToolManager 写成功回调的统一入口，两条路径共用一个失效实现。
        容错：任何非 str / 空值条目由下层跳过；未创建检测器时直接返回，不会为了
        失效去构造检测器（构造会触发 ExifTool 探测）。
        Thin wrapper over core.focus_point_detector.invalidate_exif_cache, the same
        entry the ExifToolManager write callback uses. Best-effort by design: the
        cache is only a performance aid and must never interrupt the culling flow.

        参数:
        file_paths: 文件路径的可迭代对象 / iterable of file paths
        """
        invalidate_exif_cache(file_paths)

    def _read_all_exif_metadata(self, filepath: str) -> dict:
        """
        V2: 一次性读取所有需要的 EXIF 元数据
        
        复用 focus_detector 的常驻 ExifTool 进程，一次性读取所有字段，
        避免多次启动 ExifTool 进程，大幅提升性能。
        
        Args:
            filepath: 图片文件路径（RAW 或 JPEG）
            
        Returns:
            包含所有 EXIF 字段的字典，读取失败的字段值为 None
        """
        # 标签清单统一由 FocusPointDetector.DETAIL_TAGS 提供（与合并读取共用一份超集），
        # 避免两处各维护一份清单后漂移。
        # The tag list lives on FocusPointDetector.DETAIL_TAGS so it cannot drift
        # from the merged-read superset.
        exif_fields = FocusPointDetector.DETAIL_TAGS

        result = {
            'iso': None,
            'shutter_speed': None,
            'aperture': None,
            'focal_length': None,
            'focal_length_35mm': None,
            'camera_model': None,
            'lens_model': None,
            'gps_latitude': None,
            'gps_longitude': None,
            'gps_altitude': None,
            'title': None,
            'caption': None,
            'city': None,
            'state_province': None,
            'country': None,
            'date_time_original': None,
        }
        
        try:
            focus_detector = get_focus_detector()
            exif_data = focus_detector.read_exif(filepath, exif_fields)
            
            if exif_data:
                # 相机设置
                if 'ISO' in exif_data:
                    try:
                        result['iso'] = int(exif_data['ISO'])
                    except:
                        pass
                
                result['shutter_speed'] = exif_data.get('ShutterSpeed')
                result['aperture'] = exif_data.get('Aperture')
                
                if 'FocalLength' in exif_data:
                    try:
                        # FocalLength 可能是 "500.0 mm" 格式
                        fl_str = str(exif_data['FocalLength']).replace('mm', '').strip()
                        result['focal_length'] = float(fl_str)
                    except:
                        pass
                
                if 'FocalLengthIn35mmFormat' in exif_data:
                    try:
                        result['focal_length_35mm'] = int(exif_data['FocalLengthIn35mmFormat'])
                    except:
                        pass
                
                result['camera_model'] = exif_data.get('Model')
                result['lens_model'] = exif_data.get('LensModel')
                
                # GPS
                if 'GPSLatitude' in exif_data:
                    try:
                        result['gps_latitude'] = float(exif_data['GPSLatitude'])
                    except:
                        pass
                
                if 'GPSLongitude' in exif_data:
                    try:
                        result['gps_longitude'] = float(exif_data['GPSLongitude'])
                    except:
                        pass
                
                if 'GPSAltitude' in exif_data:
                    try:
                        result['gps_altitude'] = float(exif_data['GPSAltitude'])
                    except:
                        pass
                
                # IPTC 元数据
                result['title'] = exif_data.get('Title')
                result['caption'] = exif_data.get('Caption-Abstract')
                result['city'] = exif_data.get('City')
                result['state_province'] = exif_data.get('State')
                result['country'] = exif_data.get('Country')
                
                # 时间
                result['date_time_original'] = exif_data.get('DateTimeOriginal')
        
        except Exception as e:
            # 静默失败，返回空值
            pass
        
        return result
    
    def _get_iso_sharpness_factor(self, iso_value: int) -> float:
        """
        计算 ISO 锐度归一化系数
        
        基于对数衰减：每翻一倍 ISO 扣 5%
        例如：ISO 800 = 1.0, ISO 1600 = 0.95, ISO 3200 = 0.90, ISO 6400 = 0.85
        
        Args:
            iso_value: ISO 值
            
        Returns:
            归一化系数 (0.5 - 1.0)
        """
        return iso_sharpness_factor(iso_value)

    @staticmethod
    def _resume_prefix(filename: str) -> str:
        return os.path.splitext(os.path.basename(filename))[0]

    def _sort_processing_files(self, files_tbr: List[str]) -> List[str]:
        return sorted(files_tbr, key=lambda item: self._resume_prefix(item).lower())
    
    def _log_run_options(self, organize_files: bool) -> None:
        """
        在日志开头写明这次有没有开自动识鸟、照片怎么分文件夹；用户反馈「没识鸟 / 没分文件夹」时
        直接看日志就知道引擎收到的是什么。

        参数:
        organize_files (bool): 这次是否真的搬文件

        State at the top of the log whether Bird ID is on and how photos are
        sorted, so a user's log shows what the engine was actually asked to do.

        Parameters:
        organize_files (bool): Whether this run really moves files.
        """
        from core.folder_layout import LAYOUT_FLAT, normalize_layout
        layout = normalize_layout(getattr(self.config, "folder_layout", None)) if organize_files else LAYOUT_FLAT
        self._log(self.i18n.t(
            "logs.run_options",
            birdid=self.i18n.t("cli.yes" if self.settings.auto_identify else "cli.no"),
            layout=self.i18n.t("advanced_settings.folder_layout_" + layout.replace("-", "_")),
        ))

    def _log_metadata_output(self, state: str) -> None:
        """
        星级不会写进照片时，在日志开头提醒：SuperPicky 自己照样显示星级（来自数据库），
        用户要到 Lightroom / Bridge 里筛不出来才发现。

        参数:
        state (str): metadata_output_state 的结果

        Warn at the top of the log when stars will not reach the photos: SuperPicky
        still shows them (from its database), so users only notice in Lightroom or Bridge.

        Parameters:
        state (str): result of metadata_output_state
        """
        key = {"none": "logs.metadata_not_written", "no_rating": "logs.metadata_no_rating"}.get(state)
        if key:
            self._log(self.i18n.t(key), "warning")

    def _organizes(self, requested: bool) -> bool:
        """
        这次选片是否真的搬文件：「组织方式」设为平铺时，调用方要求整理也不搬
        （否则连拍组仍会被收进 burst_ 子目录）。

        参数:
        requested (bool): 调用方是否要求整理

        返回:
        bool: 是否整理

        Whether this run really moves files: with the "flat" layout nothing is
        moved even when the caller asks to organize (burst groups would
        otherwise still go into burst_ subfolders).

        Parameters:
        requested (bool): Whether the caller asked to organize

        Return:
        bool: Whether files are organized
        """
        from core.folder_layout import LAYOUT_FLAT, normalize_layout
        layout = normalize_layout(getattr(self.config, "folder_layout", None))
        return bool(requested) and layout != LAYOUT_FLAT

    def process(
        self,
        organize_files: bool = True,
        cleanup_temp: bool = True,
        resume: bool = False,
        incremental: bool = False,
    ) -> ProcessingResult:
        """
        主处理流程
        
        Args:
            organize_files: 是否移动文件到分类文件夹
            cleanup_temp: 是否清理临时JPG文件
            resume: 是否从断点续跑
            incremental: 是否增量选片（仅处理未入库的新照片，不覆写历史记录）
            
        Returns:
            ProcessingResult 包含统计数据和处理结果
        """
        start_time = time.time()
        self.stats['start_time'] = start_time
        self.stats['incremental'] = bool(incremental)
        self._incremental_mode = bool(incremental)
        self._historical_v2_ctx = None
        exiftool_mgr = None
        exiftool_session_opened = False
        advanced_config = get_advanced_config()
        metadata_write_mode = str(advanced_config.get_metadata_write_mode()).strip().lower()
        organize_files = self._organizes(organize_files)
        self._log_run_options(organize_files)
        self._log_metadata_output(metadata_output_state(advanced_config))

        try:
            # 继续处理 = 整批重做：上一轮停止前处理过的照片也要重新进批（见 _scan_files）
            # Resume reprocesses the whole interrupted batch (see _scan_files)
            resume_batch: Set[str] = set()
            if resume:
                resume_batch = set(self.resume_state.planned_prefixes() or [])
            # 阶段1: 文件扫描
            raw_dict, jpg_dict, files_tbr = self._scan_files(
                incremental=bool(incremental), resume_batch=resume_batch)

            if self._incremental_mode and not raw_dict and not files_tbr:
                self._log(self.i18n.t("logs.incremental_nothing_new"), "info")
                self._progress(100)
                end_time = time.time()
                self.stats['end_time'] = end_time
                self.stats['total_time'] = end_time - start_time
                self.stats['avg_time'] = 0
                return ProcessingResult(
                    stats=self.stats.copy(),
                    file_ratings=self.file_ratings.copy(),
                    star_3_photos=self.star_3_photos.copy(),
                    total_time=self.stats['total_time'],
                    avg_time=0,
                )

            if metadata_write_mode != "none":
                exiftool_mgr = get_exiftool_manager()
                exiftool_mgr.open_persistent_session("photo_processor.process")
                exiftool_session_opened = True
            
            # 阶段1.5: V4.0.4 早期连拍检测（只基于时间戳）
            if self.settings.detect_burst:
                self.burst_map = self._detect_bursts_early(burst_candidates(raw_dict, jpg_dict))
                if self._incremental_mode and self.burst_map:
                    burst_offset = find_max_burst_id(self.dir_path)
                    if burst_offset > 0:
                        self.burst_map = {
                            fp: (gid + burst_offset if gid > 0 else 0)
                            for fp, gid in self.burst_map.items()
                        }
            
            # 阶段2: RAW转换
            raw_files_to_convert = self._identify_raws_to_convert(raw_dict, jpg_dict, files_tbr)
            if raw_files_to_convert:
                self._convert_raws(raw_files_to_convert, files_tbr)

            files_tbr = self._sort_processing_files(files_tbr)
            display_start = 1
            display_total = len(files_tbr)
            ordered_prefixes = [self._resume_prefix(item) for item in files_tbr]
            # 真·断点续跑：中断前已分析并写入 report.db 的照片跳过 AI 推理，
            # 仅跑剩余 pending_prefixes；批末 V2 相对评星前从 report.db 回填已完成
            # 照片的指标参与统一评星、写 XMP 与整理，既不重复推理又不丢最终星级。
            # True checkpoint resume: skip AI inference for photos already saved in
            # report.db, running only pending_prefixes; hydrate completed photos from
            # report.db before the V2 post-pass so batch-relative rating and XMP
            # writes cover the entire batch accurately.
            plan = self.resume_state.get_resume_plan(ordered_prefixes) if resume else None
            resumed_completed: List[str] = []
            if plan:
                pending_set = set(plan["pending_prefixes"])
                batch_scope = (
                    [item for item in files_tbr if self._resume_prefix(item) in resume_batch]
                    if (not self._incremental_mode and resume_batch)
                    else list(files_tbr)
                )
                db_prefixes: Set[str] = set()
                db_path = os.path.join(self.dir_path, ".superpicky", "report.db")
                if os.path.exists(db_path):
                    try:
                        probe_db = ReportDB(self.dir_path)
                        try:
                            db_prefixes = {
                                str(r.get("filename"))
                                for r in probe_db.get_all_photos()
                                if r.get("filename")
                            }
                        finally:
                            probe_db.close()
                    except Exception:
                        db_prefixes = set()

                pending_items = []
                for item in batch_scope:
                    pfx = self._resume_prefix(item)
                    if pfx not in pending_set and pfx in db_prefixes:
                        resumed_completed.append(pfx)
                    else:
                        pending_items.append(item)

                files_tbr = pending_items
                display_start = len(resumed_completed) + 1
                display_total = len(resumed_completed) + len(files_tbr)
                self._log(
                    f"♻️ 断点续跑：跳过已分析的 {len(resumed_completed)} 张，继续处理剩余 {len(files_tbr)} 张（总计 {display_total} 张）",
                    "info",
                )
            else:
                resume_started = self.resume_state.start(ordered_prefixes)
                if not resume_started:
                    # 进度文件被占用（#156）：只影响中断后能否接着处理，选片照常进行
                    # Progress file locked (#156): only affects resuming; carry on.
                    self._log(self.i18n.t("logs.resume_state_write_failed",
                                          error=self.resume_state.last_error), "warning")

            self._check_cancelled()
            
            # 阶段3: AI检测与评分
            self._resumed_completed_prefixes = resumed_completed
            self._process_images(
                files_tbr,
                raw_dict,
                display_start=display_start,
                display_total=display_total,
            )
            
            # 阶段4: 精选旗标计算（metadata_write_mode=none 时跳过）
            if metadata_write_mode != "none":
                self._calculate_picked_flags()
            
            # 阶段4.5: 把连拍分组写进 report.db（整不整理都写，所有检测到的组都写）。
            # 分组只由引擎决定（评星的连拍组内三星封顶用的就是这一份），
            # Birdsville 与旧浏览器只读，不再各自重算。
            # Stage 4.5: persist burst groups to report.db, organized or not, every
            # detected group. The engine alone decides groups (the per-burst 3-star
            # cap uses this same map); viewers only read them.
            # 连拍检测关闭时 burst_map 为空：整批重跑只清掉旧分组
            # With burst detection off burst_map is empty: a full run just clears
            self._persist_burst_groups()

            # 阶段5: 文件组织
            if organize_files:
                self._move_files_to_rating_folders(raw_dict)
            
            # 阶段6: V4.0.4 跨目录连拍合并（在文件整理完成后）
            # V4.6(Paul P1): burst_group_folders 关闭时连拍不聚子目录,
            # 照片按星级/鸟种常规归档(检测与整理解耦)。
            # V4.6 (Paul P1): with burst_group_folders off, burst shots are
            # filed normally instead of into burst_NNN subfolders.
            if (self.settings.detect_burst and self.burst_map and organize_files
                    and self.config.burst_group_folders):
                burst_stats = self._consolidate_burst_groups(raw_dict)
                self.stats['burst_groups'] = burst_stats.get('groups', 0)
                self.stats['burst_moved'] = burst_stats.get('moved', 0)

            # 阶段 6.5: 收尾修剪——整理、连拍合并、评星配额都可能把目录搬空。只从
            # 星级目录与 burst_ 目录出发，用户自己建的空文件夹不受影响。
            # Stage 6.5: prune folders emptied by organizing; starts only from
            # rating / burst_ folders, so user-made empty folders are untouched.
            if organize_files:
                self._prune_empty_folders()

            # 阶段 6.8: 主流程联动视频处理（与 4.6x WorkerThread._process_videos 一致，
            # 由「设置 → 选片」中的 video_auto_process_in_main 开关控制）。
            # Stage 6.8: optional in-run video processing stage (mirrors 4.6x
            # WorkerThread._process_videos, gated by video_auto_process_in_main).
            if not self._is_cancelled():
                self._process_directory_videos(organize_files=organize_files)
            
            # 阶段7: 临时文件处理
            if cleanup_temp:
                self._cleanup_temp_files(files_tbr, raw_dict)
            else:
                # V4.0.5: 保留临时文件时，将路径写入数据库
                self._save_temp_paths_to_db()
                
            # 阶段8: 清理过期缓存 (V4.1)
            self._cleanup_expired_cache()

            # V4.5: 全部阶段（含识鸟收尾/精选/文件整理）完成后才发 100%，
            # 与统一工作单元进度（封顶 99%）配套，杜绝「100% 后还在干活」。
            # V4.5: Emit 100% only after every phase (BirdID drain / picks /
            # organizing) finishes — pairs with the 99%-capped unit progress
            # so the bar never claims completion while work remains.
            self._progress(100)

            # 记录结束时间
            end_time = time.time()
            self.stats['end_time'] = end_time
            self.stats['total_time'] = end_time - start_time
            self.stats['avg_time'] = (
                self.stats['total_time'] / self.stats['total']
                if self.stats['total'] > 0 else 0
            )
            
            # 关闭数据库连接（在所有阶段完成后）
            if hasattr(self, 'report_db') and self.report_db:
                self.report_db.close()
                self.report_db = None

            # V4.5: 汇总处理异常被跳过的照片——它们未评分/未整理，仍留在原目录，
            # 避免用户只看到"处理完成"却不知道少了几张。
            # V4.5: Summarize photos skipped by per-photo error handling — they
            # were neither rated nor organized and remain in the source folder;
            # without this the user only sees "done" and never learns some
            # photos were silently missing.
            if self.stats['failed'] > 0:
                shown = self.i18n.t("logs.name_list_sep").join(self.failed_photos[:10])
                more = (self.i18n.t("logs.photos_failed_more", count=self.stats['failed'])
                        if self.stats['failed'] > 10 else "")
                self._log(
                    self.i18n.t("logs.photos_failed_summary", count=self.stats['failed'],
                                names=shown, more=more),
                    "warning"
                )

            self._log_inference_backends()

            self.resume_state.clear()
            
            return ProcessingResult(
                stats=self.stats.copy(),
                file_ratings=self.file_ratings.copy(),
                star_3_photos=self.star_3_photos.copy(),
                total_time=self.stats['total_time'],
                avg_time=self.stats['avg_time']
            )
        finally:
            if exiftool_session_opened and exiftool_mgr is not None:
                try:
                    exiftool_mgr.close_persistent_session("photo_processor.process")
                except Exception as e:
                    self._log(self.i18n.t("logs.exiftool_close_failed", error=e), "warning")
    
    def _scan_files(self, incremental: bool = False,
                    resume_batch: Optional[Set[str]] = None) -> Tuple[dict, dict, list]:
        """
        扫描根目录待处理照片；增量模式下过滤已入库的照片。

        参数:
        incremental (bool): 增量模式（实验室）：已入库且仍在根目录的照片按历史跳过
        resume_batch (Optional[Set[str]]): 继续处理时上一轮的整批名单。增量模式下这些
            照片停止前已入库、仍在根目录，会被当成历史跳过；须加回来整批重做。

        返回:
        Tuple[dict, dict, list]: (raw_dict, jpg_dict, files_tbr)

        Scan root photos; incremental mode drops photos already in report.db.
        ``resume_batch`` (the interrupted batch) is added back in incremental
        mode, since those photos were recorded before the stop.
        """
        scan_start = time.time()
        allowed_exts = get_advanced_config().get_allowed_extensions()
        scan = scan_root_photos(self.dir_path, allowed_exts=allowed_exts)
        raw_dict = scan.raw_dict
        jpg_dict = scan.jpg_dict
        files_tbr = scan.files_tbr

        if scan.skipped_same_name:
            shown = ", ".join(sorted(scan.skipped_same_name)[:10])
            if len(scan.skipped_same_name) > 10:
                shown += ", …"
            self._log(self.i18n.t(
                "logs.same_name_raw_skipped", count=len(scan.skipped_same_name), names=shown,
            ), "warning")

        if scan.filtered_out:
            # 筛选是长期设置，必须看得见：列出跳过的数量与格式
            # The filter persists across runs, so always say what it skipped
            by_ext = Counter(os.path.splitext(n)[1].lower() for n in scan.filtered_out)
            detail = ", ".join(f"{ext} ×{n}" for ext, n in sorted(by_ext.items()))
            self._log(self.i18n.t(
                "logs.format_filter_skipped", count=len(scan.filtered_out), detail=detail,
            ), "warning")
            if not raw_dict and not files_tbr:
                self._log(self.i18n.t("logs.format_filter_nothing_left"), "warning")

        if incremental:
            delta = inspect_directory_delta(self.dir_path, allowed_exts=allowed_exts)
            new_raw, new_jpg, new_tbr = delta.new_raw_dict, delta.new_jpg_dict, delta.new_files_tbr
            readd: Set[str] = set()
            if resume_batch:
                # 上一轮这一批停止前处理过的照片：已入库、仍在根目录，被增量扫描当成历史；
                # 从全量扫描里加回来整批重做（真正更早选过的照片不在名单里，照旧跳过）。
                # Add back the interrupted batch's photos the delta treated as history;
                # photos culled in earlier runs are not in the list and stay skipped.
                have = {self._resume_prefix(item) for item in new_tbr} | set(new_raw)
                readd = {p for p in resume_batch
                         if p not in have and (p in raw_dict or p in jpg_dict)}
                if readd:
                    new_raw = {**new_raw, **{p: raw_dict[p] for p in readd if p in raw_dict}}
                    new_jpg = {**new_jpg, **{p: jpg_dict[p] for p in readd if p in jpg_dict}}
                    new_tbr = list(new_tbr) + [item for item in files_tbr
                                               if self._resume_prefix(item) in readd]
            skipped_existing = max(0, delta.skipped_existing_count - len(readd))
            if skipped_existing > 0:
                self.stats['skipped_existing'] = skipped_existing
                self._log(self.i18n.t(
                    "logs.incremental_skipped_existing",
                    skipped=skipped_existing,
                    new=delta.new_count + len(readd),
                ), "info")
            if delta.conflict_same_stem:
                self.stats['conflict_same_stem'] = list(delta.conflict_same_stem)
                shown_conflicts = ", ".join(sorted(delta.conflict_same_stem)[:10])
                if len(delta.conflict_same_stem) > 10:
                    shown_conflicts += ", …"
                self._log(self.i18n.t(
                    "logs.incremental_same_stem_conflict",
                    count=len(delta.conflict_same_stem),
                    names=shown_conflicts,
                ), "warning")
            raw_dict, jpg_dict, files_tbr = new_raw, new_jpg, new_tbr

        scan_time = (time.time() - scan_start) * 1000
        self._log(self.i18n.t("logs.scan_time", time=scan_time))
        
        return raw_dict, jpg_dict, files_tbr
    
    def _detect_bursts_early(self, raw_dict: Dict[str, str]) -> Dict[str, int]:
        """
        V4.0.4: 早期连拍检测（在评分之前）
        只基于时间戳检测连拍组，与有没有鸟、是什么鸟无关
        
        Args:
            raw_dict: 待检测照片 {prefix: extension}（见 burst_candidates）
            
        Returns:
            burst_map: {filepath: group_id}，0 表示不属于连拍组
        """
        if not self.settings.detect_burst:
            return {}
        
        from core.burst_detector import BurstDetector
        
        # 收集待检测照片路径 / Collect candidate photo paths
        raw_filepaths = []
        for prefix, ext in raw_dict.items():
            filepath = os.path.join(self.dir_path, prefix + ext)
            if os.path.exists(filepath):
                raw_filepaths.append(filepath)
        
        if len(raw_filepaths) < 4:  # 少于 4 张不检测
            return {}
        
        self._log(self.i18n.t("logs.burst_early_detecting", count=len(raw_filepaths)))
        self._status("labels.stage_burst_scan", done=0, total=len(raw_filepaths))
        
        detector = BurstDetector(use_phash=False)  # 早期检测不用 pHash，后期再验证
        
        # 读取时间戳
        photos = detector.read_timestamps(
            raw_filepaths,
            progress=lambda done, total: self._status("labels.stage_burst_scan", done=done, total=total),
            should_stop=self._should_stop,
        )
        self._check_cancelled()
        
        # 纯时间戳检测（不过滤星级）
        groups = detector.detect_groups_by_time_only(photos)
        
        # 构建映射
        burst_map = {}
        self.burst_positions = {}
        for group in groups:
            # group.photos 已按拍摄时间排序（检测器先排序再切组）
            # group.photos is already in capture-time order (sorted before splitting)
            for pos, photo in enumerate(group.photos, 1):
                burst_map[photo.filepath] = group.group_id
                self.burst_positions[photo.filepath] = pos
        
        if groups:
            total_burst_photos = sum(len(g.photos) for g in groups)
            self._log(self.i18n.t("logs.burst_early_detected", groups=len(groups), photos=total_burst_photos))

        # 每次都写一行统计（#168）：分不出连拍时用户能看到原因
        # Always log the statistics (#168) so "no bursts" comes with a reason
        try:
            gs = detector.gap_stats(photos)
            median = gs["median_gap_ms"] if gs["median_gap_ms"] is not None else "-"
            self._log(self.i18n.t("logs.burst_stats", threshold=gs["threshold_ms"], median=median,
                                  with_sequence=gs["with_sequence"], groups=len(groups)))
            if not groups and gs["suggest_slower"]:
                self._log(self.i18n.t("logs.burst_hint_slower", pairs=gs["slow_pairs"],
                                      threshold=gs["threshold_ms"],
                                      upper=detector.SLOW_BURST_HINT_MAX_MS), "warning")
        except Exception as e:
            self._log(f"[Burst] stats failed: {e}", "warning")

        return burst_map
    
    def _persist_burst_groups(self) -> None:
        """
        处理结束时把连拍分组写进 report.db，并记录检测到的组数。

        整批处理先清空库里旧的分组，避免上一轮的残组留下；增量选片只追加新组
        （新组号已在检测后按库内最大组号续编）。写库失败只记日志，不影响选片结果。
        stats['burst_detected'] 为检测到的组数（命令行完成摘要的 bursts 用它）；
        stats['burst_groups'] 仍只数整理时建了 burst_NNN 目录的组，主窗口口径不变。

        返回:
        None

        Persist burst groups to report.db at the end of a run and count them.
        A full run clears stale groups first; incremental culling only appends
        (new ids already continue from the database maximum). A write failure
        is logged and never affects culling results. stats['burst_detected'] is
        the detected group count (used by the CLI done summary); stats
        ['burst_groups'] still counts only groups filed into burst_NNN folders.
        """
        updates = burst_db_updates(self.burst_map, getattr(self, "burst_positions", {}))
        self.stats['burst_detected'] = len({gid for gid, _pos in updates.values()})
        db = getattr(self, "report_db", None)
        if not db:
            return
        try:
            if not self._incremental_mode:
                db.clear_burst_ids()
            if updates:
                db.update_burst_ids(updates)
        except Exception as e:
            # 写库失败不影响选片；Birdsville 退回按时间间隔堆叠
            # A failed write never affects culling; Birdsville falls back to gap stacking
            log = getattr(self, "_log", None)
            if callable(log):
                log(f"[Burst] report.db write failed: {e}", "warning")

    def _consolidate_burst_groups(self, raw_dict: Dict[str, str]) -> Dict[str, int]:
        """
        V4.0.4: 后期连拍合并（跨目录）
        在文件整理完成后，将同一连拍组的照片移到最高星级目录的 burst 子目录
        
        Args:
            raw_dict: RAW 文件字典 {prefix: extension}
            
        Returns:
            stats: {'groups': n, 'moved': n}
        """
        import shutil
        from collections import defaultdict
        from core.burst_detector import BurstDetector
        from tools.exiftool_manager import get_exiftool_manager

        stats = {'groups': 0, 'moved': 0}
        source_dirs = set()

        if not self.burst_map:
            return stats
        
        # 按 group_id 分组收集文件
        groups = defaultdict(list)
        for filepath, group_id in self.burst_map.items():
            if group_id > 0:
                groups[group_id].append(filepath)
        
        if not groups:
            return stats
        
        self._log(self.i18n.t("logs.burst_consolidating", groups=len(groups)))
        
        detector = BurstDetector(use_phash=True)  # 后期验证用 pHash
        exiftool_mgr = get_exiftool_manager()

        # V4.3.0: 文件已按 layout 落地（rating-first 或 species-first），位置因 layout 而异。
        # 旧逻辑只按 rating-first 猜路径，species-first 下找不到文件 → 连拍组凑不齐 →
        # 不建连拍目录。改为先建一次「文件名 → 当前路径」索引，对任意 layout/嵌套都成立。
        # 排除 .superpicky（避免命中 temp_preview 预览图）与隐藏目录。
        # Build a filename→path index once so burst consolidation finds files under ANY
        # layout (rating-first / species-first / nested), fixing missing burst dirs.
        file_index: Dict[str, str] = {}
        for _root, _dirs, _files in os.walk(self.dir_path):
            _dirs[:] = [d for d in _dirs if d != '.superpicky' and not d.startswith('.')]
            for _fn in _files:
                file_index.setdefault(_fn, os.path.join(_root, _fn))

        for group_id, original_filepaths in groups.items():
            # 找到每个文件当前的实际位置和星级
            current_files = []
            for orig_path in original_filepaths:
                prefix = os.path.splitext(os.path.basename(orig_path))[0]
                ext = raw_dict.get(prefix, os.path.splitext(orig_path)[1])
                rating = self.file_ratings.get(prefix, 0)
                
                # V4.3.0: 用索引按文件名定位当前路径（layout 无关），找不到再回退原位
                # Locate via the layout-agnostic index, falling back to the original path.
                current_path = file_index.get(prefix + ext)
                if not current_path or not os.path.exists(current_path):
                    current_path = orig_path if os.path.exists(orig_path) else None

                if current_path:
                    current_files.append({
                        'path': current_path,
                        'prefix': prefix,
                        'rating': rating,
                        'sharpness': 0.0,
                        'topiq': 0.0
                    })
            
            if len(current_files) < 4:  # 少于 4 张跳过
                continue
            
            # 找最高星级
            highest_rating = max(f['rating'] for f in current_files)
            
            # V4.0.4: 优化逻辑 - 如果连拍组中所有照片都在 0-1 星，则不合并（不创建 burst 目录）
            if highest_rating < 2:
                continue

            # V4.0.5: 查找连拍组中是否有鸟种识别，优先查找最高星级照片的鸟种
            bird_species_name = None
            # 先查找最高星级的照片
            for f in current_files:
                if f['rating'] == highest_rating:
                    prefix = f['prefix']
                    if prefix in self.file_bird_species:
                        bird_info = self.file_bird_species[prefix]
                        # 低置信度鸟名不得用于目录命名，与 _move_files_to_rating_folders
                        # 的过滤保持一致：它从不写入 DB 的 bird_species_cn/en，用它建目录
                        # 会造出结果浏览器(只读 DB)看不到的「幽灵鸟种目录」。
                        # Skip low-confidence names here just as the main organiser does:
                        # they never reach the DB, so naming a folder after one creates a
                        # species directory the DB-driven results browser cannot show.
                        if bird_info.get('low_confidence'):
                            continue
                        bird_species_name = species_folder_name(
                            bird_info.get('cn_name'), bird_info.get('en_name'),
                            self.i18n.current_lang)
                        if bird_species_name:
                            break
            # 如果最高星级照片没有鸟种，查找其他任意照片
            if not bird_species_name:
                for f in current_files:
                    prefix = f['prefix']
                    if prefix in self.file_bird_species:
                        bird_info = self.file_bird_species[prefix]
                        # 低置信度鸟名不得用于目录命名，与 _move_files_to_rating_folders
                        # 的过滤保持一致：它从不写入 DB 的 bird_species_cn/en，用它建目录
                        # 会造出结果浏览器(只读 DB)看不到的「幽灵鸟种目录」。
                        # Skip low-confidence names here just as the main organiser does:
                        # they never reach the DB, so naming a folder after one creates a
                        # species directory the DB-driven results browser cannot show.
                        if bird_info.get('low_confidence'):
                            continue
                        bird_species_name = species_folder_name(
                            bird_info.get('cn_name'), bird_info.get('en_name'),
                            self.i18n.current_lang)
                        if bird_species_name:
                            break

            
            # 读取评分数据选择最佳
            for f in current_files:
                csv_data = self._get_photo_scores_from_csv(f['prefix'])
                if csv_data:
                    f['sharpness'] = csv_data.get('sharpness', 0)
                    f['topiq'] = csv_data.get('topiq', 0)
            
            # 按综合分数选最佳
            best_file = max(current_files, key=lambda x: x['sharpness'] * 0.5 + x['topiq'] * 0.5)
            
            # V4.3.0: burst 目录始终走 compute_target_folder，与移动逻辑(_move)完全一致：
            # 关识鸟时 bird_species_name=None → 落「其他鸟类/{评分}」；highest_rating>=2 已由
            # 上方 `if highest_rating < 2: continue` 保证。修复 species-first 下连拍目录消失。
            # Always build the burst dir via the shared layout helper so it matches the move
            # logic in every case (identify-off → "Other Birds/{rating}").
            from core.folder_layout import compute_target_folder
            other_birds = self.i18n.t("logs.folder_other_birds")
            target = compute_target_folder(
                highest_rating,
                bird_species_name,
                self.config.folder_layout,
                other_birds,
            )
            burst_dir = os.path.join(self.dir_path, target, f"burst_{group_id:03d}")
            os.makedirs(burst_dir, exist_ok=True)
            # 照片先按单张星级归档，再整组搬进 burst 目录；搬出的星级目录可能就此空了
            # Shots were filed by their own rating first; note where they came from.
            for f in current_files:
                source_dirs.add(os.path.dirname(f['path']))

            
            # V4.0.4: 移动所有连拍照片到 burst 目录（包括最佳照片）
            for f in current_files:
                try:
                    filename = os.path.basename(f['path'])
                    dest = os.path.join(burst_dir, filename)
                    if os.path.exists(f['path']) and not os.path.exists(dest):
                        shutil.move(f['path'], dest)
                        stats['moved'] += 1

                        # V4.1.1: 同步更新 DB 中的 current_path，避免路径与实际位置不符
                        if hasattr(self, 'report_db') and self.report_db:
                            try:
                                rel_dest = os.path.relpath(dest, self.dir_path)
                                self.report_db.update_photo(f['prefix'], {'current_path': rel_dest})
                            except Exception as db_e:
                                self._log(self.i18n.t("logs.db_path_update_failed", error=db_e), "warning")

                        # 边车、同名 JPG、.dop 跟着走 / the sidecar, JPG and .dop follow
                        for companion in companion_files(f['path']):
                            target_file = os.path.join(burst_dir, os.path.basename(companion))
                            if os.path.exists(target_file):
                                continue
                            try:
                                shutil.move(companion, target_file)
                            except OSError as move_e:
                                self._log(self.i18n.t("logs.move_failed_simple", error=move_e), "warning")
                except Exception as e:
                    self._log(self.i18n.t("logs.move_failed_simple", error=e), "warning")

            
            stats['groups'] += 1
        
        # 搬空的源目录（如「鸟种/2星_良好」）连同搬空的上级一起删掉
        # Remove rating folders the consolidation emptied, and emptied parents.
        if source_dirs:
            from core.folder_cleanup import prune_upwards
            for src in sorted(source_dirs, key=lambda p: p.count(os.sep), reverse=True):
                try:
                    prune_upwards(self.dir_path, src)
                except Exception as e:
                    self._log(self.i18n.t("logs.empty_folder_cleanup_failed", error=e), "warning")

        if stats['groups'] > 0:
            self._log(self.i18n.t("logs.burst_consolidate_complete", groups=stats['groups'], moved=stats['moved']))
        
        return stats
    
    def _get_photo_scores_from_csv(self, prefix: str) -> Optional[Dict]:
        """从 report.db 获取照片的评分数据"""
        if self.report_db is None:
            return None
        
        photo = self.report_db.get_photo(prefix)
        if photo:
            sharpness = float(photo.get('head_sharp') or 0)
            topiq = float(photo.get('nima_score') or 0)
            return {'sharpness': sharpness, 'topiq': topiq}
        return None
    
    def _identify_raws_to_convert(self, raw_dict, jpg_dict, files_tbr):
        """识别需要转换的RAW文件"""
        raw_files_to_convert = []
        
        for key, value in raw_dict.items():
            if key in jpg_dict:
                jpg_dict.pop(key)
                continue
            else:
                raw_file_path = os.path.join(self.dir_path, key + value)
                raw_files_to_convert.append((key, raw_file_path))
        
        return raw_files_to_convert
    
    def _convert_raws(self, raw_files_to_convert, files_tbr):
        """并行转换RAW文件"""
        raw_start = time.time()
        import multiprocessing
        max_workers = min(4, multiprocessing.cpu_count())
        
        self._log(self.i18n.t("logs.raw_conversion_start", count=len(raw_files_to_convert), threads=max_workers))
        
        def convert_single(args):
            """
            转换单个 RAW，返回 (key, 是否成功, JPEG 路径或错误信息)。

            raw_to_jpeg 在所有提取方式都失败时返回 None（例如 Topaz 导出的线性
            DNG 没有内嵌预览），并已自行记录原因；这里必须视为失败、只跳过这一张。
            此前把 None 当成功，后面 os.path.relpath(None) 抛 TypeError，整批
            处理中止（#125）。错误信息为 None 表示原因已记录、无需再报。

            Convert one RAW; returns (key, success, jpeg_path_or_error).
            raw_to_jpeg returns None (after logging why) when every extraction
            path fails, e.g. Topaz linear DNGs without an embedded preview. That
            must count as a per-file failure; treating it as success crashed the
            whole run in os.path.relpath(None) (#125). A None error means the
            reason was already logged.
            """
            key, raw_path = args
            try:
                jpg_path = raw_to_jpeg(raw_path)
            except Exception as e:
                return (key, False, str(e))
            if not jpg_path:
                return (key, False, None)
            return (key, True, jpg_path)
        
        # 进度节流：每 total/20 张、或距上次输出满 3 秒时报一次。
        # 两个条件取「或」——rawpy 快路径靠张数节流(全程约 20 条不刷屏)，
        # A7M5 压缩 ARW / HEIF 等慢路径靠 3 秒兜底，保证界面隔几秒必有反馈。
        # Throttled progress: emit every total/20 files OR every 3 seconds.
        # The count rule keeps the fast rawpy path from flooding the log; the
        # time rule guarantees feedback on slow paths (compressed ARW, HEIF).
        total = len(raw_files_to_convert)
        log_step = max(1, total // 20)
        last_log_time = raw_start

        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            future_to_raw = {
                executor.submit(convert_single, args): args
                for args in raw_files_to_convert
            }
            converted_count = 0
            done = 0
            # 取不到预览而被跳过的文件名（每张的原因已写进日志文件，界面只在阶段末汇总一次）
            # Files skipped for lack of a readable preview; per-file reasons go to
            # the log file, the UI gets one summary line at the end of the stage.
            skipped_names = []

            try:
                for future in as_completed(future_to_raw):
                    key, success, result = future.result()
                    done += 1
                    if success:
                        # V4.1.0: result 是生成的 JPEG 绝对路径
                        # 计算相对路径添加到 files_tbr
                        jpeg_filename = os.path.relpath(result, self.dir_path)
                        files_tbr.append(jpeg_filename)
                        self.temp_converted_jpegs.add(jpeg_filename)  # 标记为临时文件
                        converted_count += 1
                    elif result is None:
                        # raw_to_jpeg 已记录跳过原因，这里只收集文件名 / reason already logged
                        skipped_names.append(os.path.basename(future_to_raw[future][1]))
                    else:
                        self._log(f"  ❌ {self.i18n.t('logs.batch_failed', start=key, end=key, error=result)}", "error")

                    now = time.time()
                    if done == total or done % log_step == 0 or (now - last_log_time) >= 3.0:
                        last_log_time = now
                        elapsed = now - raw_start
                        rate = done / elapsed if elapsed > 0 else 0.0
                        remaining = (total - done) / rate if rate > 0 else 0.0
                        eta = f"{remaining:.0f}s" if remaining < 60 else f"{remaining / 60:.1f}min"
                        self._log(self.i18n.t(
                            "logs.raw_conversion_progress",
                            done=done, total=total, rate=rate, eta=eta,
                        ))
                        self._status("labels.stage_raw_convert", done=done, total=total)

                    # 阶段内响应「停止」：否则 1000 张要全部提取完才会检查取消，
                    # 用户点停止像没反应。cancel_futures 掐掉排队任务，运行中的
                    # 最多 4 张跑完(线程无法中断)。
                    # Honour Stop inside the stage: without this the cancel check
                    # only runs after all files are extracted. cancel_futures drops
                    # queued work; at most 4 in-flight files finish.
                    self._check_cancelled()
            except ProcessingCancelled:
                executor.shutdown(wait=False, cancel_futures=True)
                raise

        if skipped_names:
            # 最多列 10 个文件名，避免几百张时刷屏 / list at most 10 names
            shown = ", ".join(sorted(skipped_names)[:10])
            if len(skipped_names) > 10:
                shown += ", …"
            self._log(self.i18n.t(
                "logs.raw_no_preview_summary", count=len(skipped_names), names=shown,
            ), "warning")

        raw_time = time.time() - raw_start
        avg_time = raw_time / len(raw_files_to_convert) if len(raw_files_to_convert) > 0 else 0
        # Format time string
        time_str = f"{raw_time:.1f}s" if raw_time >= 1 else f"{raw_time*1000:.0f}ms"
        self._log(self.i18n.t("logs.raw_conversion_time", time_str=time_str, avg=avg_time))
    
    def _process_images(
        self,
        files_tbr,
        raw_dict,
        display_start: int = 1,
        display_total: int = None,
    ):
        """处理所有图片 - AI检测、关键点检测与评分"""
        advanced_config = get_advanced_config()
        detail_metadata_for_rejected = advanced_config.get_detail_metadata_for_rejected()

        # 获取模型（已在启动时预加载，此处仅获取引用）
        # 用列表包装，使闭包可替换（MPS 周期重载时需要）
        _yolo_model_box = [load_yolo_model()]
        
        # 初始化 SQLite 报告数据库
        self.report_db = ReportDB(self.dir_path)
        if getattr(self, "_incremental_mode", False) and getattr(self, "_historical_v2_ctx", None) is None:
            # 在本批任何新行写入 report.db 前先加载只读历史上下文，并排除本批前缀防重
            # Snapshot read-only historical V2 context before inserting current-batch rows.
            current_prefixes = {
                self._resume_prefix(item) for item in (files_tbr or []) if item
            } | set((raw_dict or {}).keys())
            self._historical_v2_ctx = load_historical_v2_context(
                self.report_db,
                exclude_prefixes=current_prefixes,
            )
        
        # 获取关键点检测模型
        keypoint_detector = get_keypoint_detector()
        try:
            keypoint_detector.load_model()
            use_keypoints = True
        except FileNotFoundError:
            self._log(self.i18n.t("logs.keypoint_model_missing"), "warning")
            use_keypoints = False
        except Exception as e:
            # GPU 问题在 move_model_to_device 里已退回 CPU；走到这里的是权重损坏等其它错误。
            # 降级为整体锐度继续选片，不让一个模型拖垮整次处理（CLAUDE.md）。
            # GPU problems already fell back to the CPU; anything else (e.g. a corrupt
            # file) degrades to whole-bird sharpness instead of aborting the run.
            self._log(self.i18n.t("logs.keypoint_model_load_failed", error=e), "warning")
            use_keypoints = False
        
        # V3.4: 飞版检测模型
        use_flight = False
        flight_detector = None
        if self.settings.detect_flight:
            flight_detector = get_flight_detector()
            try:
                flight_detector.load_model()
                use_flight = True
            except FileNotFoundError:
                self._log(self.i18n.t("logs.flight_model_missing"), "warning")
                use_flight = False
            except Exception as e:
                # 同关键点：非 GPU 的加载错误降级为跳过飞鸟检测，不中断选片
                # As with keypoints: other load errors skip flight detection
                self._log(self.i18n.t("logs.flight_model_load_failed", error=e), "warning")
                use_flight = False

        total_files = display_total if display_total is not None else len(files_tbr)
        self._log(self.i18n.t("logs.files_to_process", total=total_files))

        resume_warned = [False]

        def mark_resume_completed(prefix: str):
            """
            记一张照片已处理完。进度文件写不进去（#156：Windows 上被杀毒软件或
            同步程序短暂占用）只记一条警告、整轮只记一次，绝不让这张已经处理完的
            照片被判为失败。

            Mark a photo done. If the progress file cannot be written (#156: held
            by antivirus or a sync client on Windows) log one warning per run and
            never turn the finished photo into a failure.
            """
            if not prefix or self.resume_state.mark_completed(prefix):
                return
            if not resume_warned[0]:
                resume_warned[0] = True
                self._log(
                    self.i18n.t("logs.resume_state_write_failed",
                                error=self.resume_state.last_error),
                    "warning",
                )
        
        exiftool_mgr = get_exiftool_manager()
        # 把「写成功 → 失效 EXIF 读取缓存」的钩子挂到管理器上：浏览器改星级、识鸟写
        # Title 等其他调用方也从这里受益，不必各自记得调用失效（缓存是进程级的）。
        # 管理器不 import core（会循环导入），所以由这边注入实现。
        # Attach the write-then-invalidate hook to the manager so every writer — including
        # the results browser and BirdID's Title write — drops the process-level cache;
        # the manager never imports core (circular import), so core injects the callback.
        exiftool_mgr.set_metadata_cache_invalidator(invalidate_exif_cache)
        # 清掉上一次（或浏览器里单张改星级）残留的「写本体回退边车」记录，汇总只算本轮（#165）
        # Drop fallback records from earlier runs / browser edits so the summary covers this run only (#165)
        exiftool_mgr.drain_raw_embed_fallbacks()
        exiftool_mgr.drain_location_protected()   # 清掉上一轮残留 / clear leftovers from a previous run
        metadata_batch: List[Dict] = []
        metadata_batch_size = 64
        env_exif_batch = os.getenv("SUPERPICKY_EXIF_BATCH_SIZE", "").strip()
        if env_exif_batch.isdigit():
            # 上限兜底：一批 64 条已经够摊薄 ExifTool 往返，再大只是把每条记录（含
            # UTF-8 题注临时文件路径与参数字符串）堆在内存里，且首次进度上报更迟。
            # Upper bound: 64 already amortises the ExifTool round-trip; larger batches only
            # pile per-item dicts and argv strings in memory and delay the first progress line.
            metadata_batch_size = clamp_count(
                int(env_exif_batch), 8, MAX_EXIF_BATCH_SIZE)
        # 收尾阶段改用小批次：V2 评星把星级写入全部挂到收尾才写，每批写完才报一次
        # 进度；64 条一批时外接盘上第一批要很久，状态条长时间停在 0（#150）。
        # 专有 RAW 本就逐条写边车，小批次几乎不增加开销。
        # Smaller batches once finalizing starts: V2 parks every rating write
        # until then and progress is reported per batch, so a 64-item first
        # batch on a slow external drive sat at 0 for ages (#150). Proprietary
        # RAWs are written one sidecar at a time anyway, so this costs little.
        exif_final_batch_size = min(metadata_batch_size, 16)
        # 收尾阶段的写入先攒在这里，全部备齐后按文件合并再写；None 表示还在评分阶段
        # Final-phase writes collect here, then get merged per file; None while scoring
        final_metadata: Optional[List[Dict]] = None
        # 等着预读的照片；预读失败一次就不再试（写入时会照旧逐张读）
        # Photos waiting for a batched pre-read; given up after one failure
        prefetch_files: List[str] = []
        prefetch_enabled = [True]
        
        metadata_async_enabled = os.getenv("SUPERPICKY_EXIF_ASYNC", "1").strip().lower() not in {"0", "false", "no", "off"}
        metadata_queue_max_batches = 6
        env_exif_qmax = os.getenv("SUPERPICKY_EXIF_QUEUE_MAX", "").strip()
        if env_exif_qmax.isdigit():
            # 队列里每一批都是一份待写记录列表，队深 × 批大小就是积压上限；
            # 无上限时两个环境变量相乘能把内存推到 GB 级，这里一并钳住。
            # Each queued batch holds its full item list, so depth x batch size is the backlog;
            # with no cap the two env vars multiplied into gigabytes of retained records.
            metadata_queue_max_batches = clamp_count(
                int(env_exif_qmax), 2, MAX_EXIF_QUEUE_BATCHES)
        
        metadata_queue = queue.Queue(maxsize=metadata_queue_max_batches) if metadata_async_enabled else None
        metadata_writer_thread = None
        metadata_writer_errors: List[Exception] = []
        metadata_writer_stats = {'flush_ms': 0.0, 'flush_count': 0}
        metadata_writer_stats_lock = threading.Lock()
        # 收尾写评分的进度与「连续超时就停」；final_phase 置位后每批写完报一次状态
        # End-of-run write progress and the stop-after-timeouts rule; once
        # final_phase is set, each finished batch reports a status line.
        from core.exif_write_guard import ExifWriteGuard
        from tools.exiftool_manager import BATCH_IDLE_TIMEOUT
        exif_guard = ExifWriteGuard()
        exif_final_phase = threading.Event()
        exif_abort_logged = [False]

        def write_metadata_batch(batch: List[Dict]) -> None:
            """
            写一批评分并记账；已因连续超时停止时直接跳过。写入线程与同步写入共用。
            Write one batch and account for it; skipped once writing was stopped.
            """
            batch_files = [it.get('file') for it in batch]
            if exif_guard.aborted:
                exif_guard.record_skipped(len(batch), batch_files)
            else:
                result = exiftool_mgr.batch_set_metadata(batch) or {}
                exif_guard.record(len(batch), result, batch_files)
                # 写回后立即失效这些文件的合并读取缓存，避免后续读取拿到写之前的旧值。
                # Invalidate the merged-read cache for these files right after the
                # write so later reads cannot return pre-write values.
                self._invalidate_exif_cache_for(batch_files)
                if result.get('timed_out'):
                    self._log(self.i18n.t("logs.exif_batch_timeout", seconds=BATCH_IDLE_TIMEOUT,
                                          count=int(result.get('failed', len(batch)) or 0)), "warning")
                if exif_guard.aborted and not exif_abort_logged[0]:
                    exif_abort_logged[0] = True
                    self._log(self.i18n.t("logs.exif_write_aborted",
                                          times=ExifWriteGuard.MAX_CONSECUTIVE_TIMEOUTS,
                                          count=max(0, exif_guard.photos_total - exif_guard.photos_done)), "error")
            if exif_final_phase.is_set():
                self._status("labels.stage_exif_write", done=exif_guard.photos_done,
                             total=exif_guard.photos_total)
        
        if metadata_async_enabled:
            def metadata_writer_worker():
                while True:
                    batch = metadata_queue.get()
                    if batch is None:
                        metadata_queue.task_done()
                        break
                    if isinstance(batch, tuple):
                        # 预读请求：趁评分时写入线程空着，先读好收尾要看的内容
                        # Pre-read request, served while the writer is idle during scoring
                        try:
                            if prefetch_enabled[0] and not exiftool_mgr.prefetch_write_reads(batch):
                                prefetch_enabled[0] = False
                        except Exception as e:
                            prefetch_enabled[0] = False
                            metadata_writer_errors.append(e)
                        finally:
                            metadata_queue.task_done()
                        continue
                    exif_start = time.time()
                    try:
                        write_metadata_batch(batch)
                    except Exception as e:
                        metadata_writer_errors.append(e)
                    finally:
                        with metadata_writer_stats_lock:
                            metadata_writer_stats['flush_ms'] += (time.time() - exif_start) * 1000
                            metadata_writer_stats['flush_count'] += 1
                        metadata_queue.task_done()
            
            metadata_writer_thread = threading.Thread(
                target=metadata_writer_worker,
                daemon=True,
                name="sp-exif-writer"
            )
            metadata_writer_thread.start()
            if self._perf_enabled:
                self._log(
                    f"  ⚙️ EXIF async queue: on (batch={metadata_batch_size}, qmax={metadata_queue_max_batches})"
                )
        elif self._perf_enabled:
            self._log(f"  ⚙️ EXIF async queue: off (batch={metadata_batch_size})")
        
        def flush_metadata_batch():
            if not metadata_batch:
                return
            batch = metadata_batch.copy()
            metadata_batch.clear()
            exif_guard.add_queued(len(batch), [it.get('file') for it in batch])
            submit_metadata_batch(batch)

        def submit_metadata_batch(batch: List[Dict]) -> None:
            """
            把已记账的一批交给写入线程；没有写入线程时当场写。
            Hand an already-registered batch to the writer thread, or write it now.
            """
            if metadata_async_enabled and metadata_queue is not None:
                enqueue_start = time.time()
                metadata_queue.put(batch)  # 队列满时会背压，避免内存无限增长
                enqueue_wait_ms = (time.time() - enqueue_start) * 1000
                if enqueue_wait_ms > 0.1:
                    self._perf_add_stage('exif_enqueue_wait', enqueue_wait_ms)
                return
            exif_start = time.time()
            write_metadata_batch(batch)
            exif_ms = (time.time() - exif_start) * 1000
            self._perf_add_stage('exif_flush', exif_ms)
            self._perf_stats['exif_flush_count'] += 1
        
        def queue_metadata(item: Dict):
            if not item or not item.get('file'):
                return
            if final_metadata is not None:
                final_metadata.append(item)
                return
            metadata_batch.append(item)
            if len(metadata_batch) >= metadata_batch_size:
                flush_metadata_batch()

        def request_write_prefetch(path: str) -> None:
            """
            记下一张收尾才写的照片，攒够一批就请写入线程预读；队列忙时跳过，不拖慢评分。
            Note a photo written only at the end and ask the writer thread to pre-read
            each full batch; skipped when the queue is busy so scoring never waits.
            """
            if not metadata_async_enabled or not prefetch_enabled[0]:
                return
            prefetch_files.append(path)
            if len(prefetch_files) >= exif_final_batch_size:
                try:
                    metadata_queue.put_nowait(tuple(prefetch_files))
                except queue.Full:
                    pass
                prefetch_files.clear()

        def queue_star_metadata(item: Dict, original_prefix: str, in_pool: bool):
            """
            星级相关 EXIF 条目的路由:V2 排序池内的照片先挂起,收尾统一定星
            后回填 rating/caption 再入队;其余照片(硬门槛终局)直接入队。

            Route star-dependent EXIF items: photos in the V2 ranking pool are
            parked until the post-pass finalizes their rating/caption; photos
            finalized by hard gates are queued immediately.
            """
            if in_pool and original_prefix in v2_pending:
                v2_pending[original_prefix]['items'].append(item)
                if item and item.get('file'):
                    request_write_prefetch(item['file'])
            else:
                if original_prefix in v2_gated and item:
                    # 留副本:写入队列可能改动条目 / keep a copy; the writer may mutate it
                    v2_gated[original_prefix]['items'].append(dict(item))
                queue_metadata(item)
        
        # UI设置转为列表格式
        ui_settings = [
            self.settings.ai_confidence,
            self.settings.sharpness_threshold,
            self.settings.nima_threshold,
            self.settings.save_crop,
            self.settings.normalization_mode
        ]
        focus_supported_raw_exts = {'.nef', '.nrw', '.arw', '.cr3', '.cr2', '.orf', '.raf', '.rw2'}
        
        ai_total_start = time.time()
        
        # 预获取 TOPIQ scorer（单例）并在循环中复用，减少重复导入/查找开销
        topiq_scorer = None
        try:
            from iqa_scorer import get_iqa_scorer
            from config import get_best_device
            topiq_scorer = get_iqa_scorer(device=get_best_device().type)
        except Exception:
            topiq_scorer = None
        
        # 推理线程池：用于将飞版检测与主线程关键点/TOPIQ并行
        inference_pool = ThreadPoolExecutor(max_workers=2)
        
        # BirdID 异步队列：将识别耗时与主处理流程重叠
        # CPU 推理可多线程并行；MPS/CUDA 设备并发线程安全性有限，保持单线程
        from config import get_best_device
        _birdid_device = str(get_best_device())
        _birdid_workers = 4 if _birdid_device == 'cpu' else 1
        birdid_executor = ThreadPoolExecutor(max_workers=_birdid_workers) if self.settings.auto_identify else None
        birdid_tasks = deque()
        identify_bird_fn = None
        # 连拍鸟种统一：识鸟结果先暂存，全部到齐后按连拍组统一再写入（core/burst_species.py）
        # Burst species unification: Bird ID results are stashed and written only
        # after every result is in and bursts are unified (core/burst_species.py).
        birdid_outcomes: Dict[str, BirdIdOutcome] = {}   # 前缀 → 识鸟结论 / prefix → outcome
        birdid_sources: Dict[str, str] = {}              # 前缀 → 日志显示名 / prefix → display name
        species_title_targets: Dict[str, List[str]] = {} # 前缀 → 标题写入文件 / prefix → title files
        bird_prefixes: Set[str] = set()                  # 检测到鸟的照片 / photos with a detected bird
        species_caption_jobs: List[Tuple[str, str]] = [] # 待写入的鸟种说明前缀 / pending caption prefixes
        unconfirmed_title_jobs: List[Tuple[str, List[str], str, str]] = []  # 待确定标题 / unconfirmed titles
        # 人工确认锁定的鸟种（.superpicky_locks.json）：重跑选鸟时直接沿用、跳过模型识鸟
        # User-confirmed locked species (.superpicky_locks.json): reused directly, skipping BirdID model.
        from core.species_locks import load_species_locks, lookup_species_lock
        species_locks = load_species_locks(self.dir_path)
        locked_prefixes: Set[str] = set()
        _locked_extras_cache: Dict[str, Dict[str, Any]] = {}

        def apply_locked_species(prefix: str, targets: List[str], source_display: str) -> bool:
            """若照片有人工确认锁定的鸟种，则直接注入 birdid_outcomes 并跳过模型识鸟。"""
            lock_rec = lookup_species_lock(species_locks, prefix)
            if not lock_rec:
                return False
            latin = lock_rec.get("latin") or ""
            if latin not in _locked_extras_cache:
                try:
                    from core.species_extras import lookup_species_extras
                    _locked_extras_cache[latin] = lookup_species_extras(latin)
                except Exception:
                    _locked_extras_cache[latin] = {}
            extras = _locked_extras_cache[latin]
            species_title_targets.setdefault(prefix, list(targets))
            bird_prefixes.add(prefix)
            birdid_sources[prefix] = source_display
            birdid_outcomes[prefix] = BirdIdOutcome(
                cn_name=lock_rec.get("cn") or "",
                en_name=lock_rec.get("en") or "",
                confidence=100.0,
                iucn_category=extras.get("iucn_category"),
                gbif_rarity_100=extras.get("gbif_rarity_100"),
                aesthetic_index=extras.get("aesthetic_index"),
            )
            locked_prefixes.add(prefix)
            return True

        # V4.5: 统一工作单元进度——照片与识鸟任务同权重计入一个分数，
        # 使循环结束后的 BirdID 收尾阶段进度条持续前进，而非停在 100%。
        # V4.5: Unified work-unit progress — photos and BirdID tasks share one
        # fraction so the bar keeps advancing during the post-loop BirdID
        # drain instead of sitting at 100%.
        progress_state = {
            'photos_done': max(0, display_start - 1),  # 已处理照片数（display 口径，兼容续跑）/ photos done (display scale)
            'birdid_submitted': 0,  # 已提交识鸟任务数 / BirdID tasks submitted
            'birdid_done': 0,       # 已完成识鸟任务数 / BirdID tasks finished
            'last_percent': 0,      # 单调钳位：进度只增不减 / monotonic clamp
        }

        def update_unit_progress():
            """
            按已完成工作单元更新进度条（封顶 99%，只增不减）。

            单元 = 已处理照片 + 已完成识鸟任务；分母 = 照片总数 + 已提交识鸟
            任务数。分母随任务提交增长，可能使分数瞬时回退，故用单调钳位；
            100% 由 process() 在全部阶段（含文件整理）完成后单独发出。

            Update the progress bar from completed work units (capped at 99%,
            monotonic). Units = processed photos + finished BirdID tasks over
            total photos + submitted BirdID tasks. The denominator grows as
            tasks are submitted, so the monotonic clamp prevents regressions;
            100% is emitted by process() only after every phase (including
            file organizing) has finished.
            """
            total_units = total_files + progress_state['birdid_submitted']
            if total_units <= 0:
                return
            done_units = progress_state['photos_done'] + progress_state['birdid_done']
            percent = min(99, int(done_units * 100 / total_units))
            if percent > progress_state['last_percent']:
                progress_state['last_percent'] = percent
                self._progress(percent)

        # V4.6(rating-v2/T3b): 两遍定星状态。循环内只做硬门槛判定与指标采集;
        # 过硬门槛(进入排序池)照片的星级相关 EXIF/统计/评分记录全部挂起在
        # v2_pending,收尾阶段用 core.rating_quota.assign_ratings 按批内配额
        # 统一定星后回填。循环中日志显示的星级为 v1 预估,最终以收尾为准。
        # V4.6 (rating-v2/T3b): two-pass rating state. During the loop, photos
        # passing every hard gate only collect metrics; their star-dependent
        # EXIF items / stats / rating records are parked in v2_pending and
        # finalized in the post-pass via assign_ratings (batch quota).
        from core.rating_quota import (
            PhotoMetricsV2,
            assign_ratings as assign_ratings_v2,
            gate_photo as gate_photo_v2,
            get_quota3_for_skill,
            get_quota2_for_skill,
            MIN_SHARPNESS as V2_MIN_SHARPNESS,
            MIN_TOPIQ as V2_MIN_TOPIQ,
            needs_focus_check as needs_focus_check_v2,
        )
        # 本批的美学占比只在这里取一次：中途改设置不影响本批，门槛、定星、题注、精选口径一致
        # Read the aesthetics share once per batch, so gates, stars, captions and
        # picked flags agree even if the setting changes while this batch runs
        aes_weight = self._run_aes_weight = self._aesthetics_weight()
        gate_photo_v2 = partial(gate_photo_v2, aes_weight=aes_weight)
        needs_focus_check_v2 = partial(needs_focus_check_v2, aes_weight=aes_weight)
        v2_enabled = self.config.rating_algorithm == "v2"
        v2_pending: Dict[str, Dict] = {}
        # 被 V2 硬门槛淘汰、但检测到鸟的照片:星级与 EXIF 当场定稿,这里留一份
        # 指标与已写出的星级条目,收尾「鸟种保底」若把它提到 2★,据此重写。
        # Detected photos stopped by a V2 hard gate: finalized on the spot, but
        # their metrics and written star items are kept so the species floor in
        # the post-pass can raise and rewrite them.
        v2_gated: Dict[str, Dict] = {}

        if display_start > 1 and total_files > 0:
            if self.callbacks.item_progress:
                try:
                    self.callbacks.item_progress(display_start - 1, total_files, "", "detect")
                except Exception:
                    pass
            update_unit_progress()

        if self.settings.auto_identify:
            try:
                from birdid.bird_identifier import identify_bird as identify_bird_fn
            except Exception as e:
                identify_bird_fn = None
                self._log(self.i18n.t("logs.birdid_import_failed", error=e), "warning")
        
        def submit_birdid_task(
            file_prefix: str,
            image_path: str,
            title_targets: List[str],
            source_filename: Optional[str] = None,
            bird_crop_pil=None,  # 主流水线已裁剪的 PIL Image，避免 BirdID 重跑 YOLO
        ):
            if birdid_executor is None or identify_bird_fn is None:
                return
            if not title_targets:
                return
            source_display = source_filename or file_prefix or os.path.basename(image_path)
            try:
                submit_start = time.time()
                nf = self.settings.name_format if self.settings.name_format != "default" else None
                future = birdid_executor.submit(
                    identify_bird_fn,
                    image_path,
                    True,   # use_yolo
                    True,   # use_gps
                    self.settings.birdid_use_geo_filter,
                    self.settings.birdid_country_code,
                    self.settings.birdid_region_code,
                    1,      # top_k
                    nf,     # name_format
                    bird_crop_pil,  # preloaded_crop
                )
                self._perf_add_stage('birdid_submit', (time.time() - submit_start) * 1000)
                birdid_tasks.append((future, file_prefix, list(title_targets), source_display))
                progress_state['birdid_submitted'] += 1
            except Exception as e:
                self._log(self.i18n.t("logs.birdid_failed", file=source_display, error=e), "warning")
        
        def birdid_tier(gbif_rarity_100):
            """
            GBIF 罕见度 → (tier 编号, 日志后缀) / GBIF rarity to (tier index, log suffix).

            参数 / Parameters:
                gbif_rarity_100 (Optional[float]): GBIF 罕见度 0-100 / GBIF rarity.

            返回 / Returns:
                tuple: (tier 编号或 None, 日志后缀字符串) / (tier index or None, log suffix).
            """
            if gbif_rarity_100 is None:
                return None, ""
            from core.rarity_tier import gbif_score_to_tier, tier_icon, tier_name
            tier_idx = gbif_score_to_tier(gbif_rarity_100)
            is_zh = not self.i18n.current_lang.startswith('en')
            return tier_idx, f"  {tier_icon(tier_idx)} {tier_name(tier_idx, is_zh=is_zh)}"

        def apply_birdid_result(
            file_prefix: str,
            title_targets: List[str],
            birdid_result: Dict,
            source_filename: Optional[str] = None
        ):
            """
            暂存单张识鸟结果并实时输出日志；数据库/EXIF 写入延后到连拍统一之后。

            同一连拍组逐帧识鸟可能得出不同鸟种，必须等全部结果到齐、按连拍组统一后再写入，
            否则会先写错再改写（EXIF 写两遍），且按鸟种的星级配额会用到未统一的鸟种。

            Stash one Bird ID result and log it live; DB/EXIF writes are deferred
            until burst species unification, so a burst never gets written with
            conflicting species first and rewritten later.

            参数 / Parameters:
                file_prefix (str): 照片前缀（DB 主键）/ Photo prefix (DB key).
                title_targets (List[str]): 需写入标题的文件 / Files receiving the title.
                birdid_result (Dict): identify_bird 返回值 / identify_bird result.
                source_filename (Optional[str]): 日志显示名 / Display name for logs.
            """
            if not birdid_result:
                return
            if birdid_result.get('error'):
                self._log(self.i18n.t("logs.birdid_failed", file=source_filename or file_prefix, error=birdid_result['error']), "warning")
            if not birdid_result.get('success') or not birdid_result.get('results'):
                return
            source_display = source_filename or file_prefix or "?"
            top_result = birdid_result['results'][0]
            outcome = BirdIdOutcome(
                cn_name=top_result.get('cn_name', '') or '',
                en_name=top_result.get('en_name', '') or '',
                confidence=top_result.get('confidence', 0) or 0,
                iucn_category=top_result.get('iucn_category'),       # IUCN 等级，可能为 None
                gbif_rarity_100=top_result.get('gbif_rarity_100'),   # GBIF 全球罕见度 (0-100)，可能为 None
                aesthetic_index=top_result.get('aesthetic_index'),   # iRateBird 颜值 (0-100)，可能为 None
            )
            birdid_outcomes[file_prefix] = outcome
            birdid_sources[file_prefix] = source_display
            if title_targets:
                species_title_targets[file_prefix] = list(title_targets)
            bird_prefixes.add(file_prefix)

            ui_lang = self.i18n.current_lang
            if outcome.confidence >= self.settings.birdid_confidence_threshold:
                bird_log = species_display(outcome.cn_name, outcome.en_name, ui_lang)
                # V4.2.7: 跟随鸟名输出 GBIF 罕见度 tier（5 级圆形充填图标 + 中英文）
                # V4.2.7: Append GBIF rarity tier to the bird-id log line.
                _tier_idx, tier_suffix = birdid_tier(outcome.gbif_rarity_100)
                self._log(f"  🐦 Bird ID [{source_display}]: {bird_log} ({outcome.confidence:.0f}%){tier_suffix}", "species")
            else:
                low_conf_name = species_display(outcome.cn_name, outcome.en_name, ui_lang)
                self._log(self.i18n.t(
                    "logs.birdid_low_confidence",
                    source=source_display,
                    name=low_conf_name or '?',
                    confidence=outcome.confidence,
                    threshold=self.settings.birdid_confidence_threshold,
                ))

        def write_species(
            file_prefix: str,
            title_targets: List[str],
            outcome: "BirdIdOutcome",
            burst_source: Optional[str] = None,
        ):
            """
            把（统一后的）鸟种结论写入统计、file_bird_species、report.db 与 EXIF 队列。

            达到阈值：写 DB 鸟种/置信度/IUCN/罕见度/颜值、说明文字前缀「鸟种：」，
            并把 Title（及可选关键字）排入 EXIF 队列；低于阈值：只把「备选鸟种」写入
            DB 说明文字，不写 EXIF Title、不用于分目录。

            Write a (unified) species outcome to stats, file_bird_species, the
            report DB, and the EXIF queue. At or above threshold the species,
            confidence and species-level metrics are stored and Title/keywords are
            queued; below threshold only an "Alt. species" caption line is stored.

            参数 / Parameters:
                file_prefix (str): 照片前缀（DB 主键）/ Photo prefix (DB key).
                title_targets (List[str]): 需写入标题的文件 / Files receiving the title.
                outcome (BirdIdOutcome): 最终结论 / Final outcome.
                burst_source (Optional[str]): 若为连拍统一改写，胜出帧显示名 /
                    Winning frame's display name when rewritten by burst unification.
            """
            cn_name = outcome.cn_name
            en_name = outcome.en_name
            birdid_confidence = outcome.confidence
            iucn_category = outcome.iucn_category
            gbif_rarity_100 = outcome.gbif_rarity_100
            aesthetic_index = outcome.aesthetic_index

            if birdid_confidence >= self.settings.birdid_confidence_threshold:
                # 写进照片标题/关键词的鸟名跟随界面语言（繁体 TW 用台湾鸟名）
                # Title/keyword species name follows the UI language (Taiwan name in zh_TW).
                bird_title = species_display(cn_name, en_name, self.i18n.current_lang)
                tier_idx, _tier_suffix = birdid_tier(gbif_rarity_100)

                species_entry = {'cn_name': cn_name, 'en_name': en_name}
                if tier_idx is not None:
                    species_entry['gbif_tier'] = tier_idx
                    species_entry['gbif_score'] = gbif_rarity_100
                if not any(s.get('cn_name') == cn_name for s in self.stats['bird_species']):
                    self.stats['bird_species'].append(species_entry)
                if cn_name:
                    self.file_bird_species[file_prefix] = {
                        'cn_name': cn_name,
                        'en_name': en_name,
                        # 识别置信度（%），题注里显示 / ID confidence (%), shown in the caption
                        'confidence': birdid_confidence,
                    }

                # 写入数据库，供结果浏览器筛选面板和详情面板使用
                if self.report_db and (cn_name or en_name):
                    try:
                        db_updates = confirmed_species_db_fields(
                            cn_name, en_name, birdid_confidence, burst_source)
                        # V4.2.7: IUCN + GBIF 独立写入 report.db 列，供 detail_panel 单独展示
                        # V4.2.7: Persist IUCN + GBIF metrics in dedicated columns.
                        if iucn_category:
                            db_updates['iucn_category'] = iucn_category
                        if gbif_rarity_100 is not None:
                            db_updates['gbif_rarity_100'] = gbif_rarity_100
                        if aesthetic_index is not None:
                            db_updates['aesthetic_index'] = aesthetic_index
                        self.report_db.update_photo(file_prefix, db_updates)
                        # 将鸟种 + IUCN 追加到 DB caption 最前面（见下方延后写入）
                        # Prepend species + IUCN lines to the DB caption (deferred below).
                        # V4.3.0: 鸟种名跟随界面语言（bird_title 已按语言选名），标签走 i18n
                        # V4.3.0: Species name follows UI language (bird_title already
                        # picks en/cn by locale); labels via i18n.
                        # 鸟种、IUCN 不再写进选片备注：浏览器详情有单独的鸟种/IUCN 行，
                        # Lightroom 有标题字段；鸟种可在浏览器里修改，写进备注会过时。
                        # 只保留「连拍统一鸟种」的依据说明，便于用户核对鸟种为何被改。
                        # Species/IUCN stay out of the note (dedicated rows / LR Title;
                        # the species can be edited later). Only the burst-unification
                        # source is noted. Applied after the V2 post-pass, which
                        # rewrites the whole DB caption.
                        if burst_source:
                            species_caption_jobs.append((file_prefix, self.i18n.t(
                                "logs.caption_burst_unified", source=burst_source)))
                    except Exception as _e:
                        self._log(self.i18n.t("logs.species_db_write_failed", file=file_prefix, error=_e), "warning")

                for target_file in title_targets:
                    if target_file and os.path.exists(target_file):
                        meta_item = {
                            'file': target_file,
                            'title': bird_title,
                        }
                        # V4.2.7: IUCN + GBIF 随 Title 一起写入对应 XMP 字段
                        # V4.2.7: Push IUCN + GBIF alongside Title in one EXIF batch.
                        if iucn_category:
                            meta_item['iucn_category'] = iucn_category
                        if gbif_rarity_100 is not None:
                            meta_item['gbif_rarity_100'] = gbif_rarity_100
                        if aesthetic_index is not None:
                            meta_item['aesthetic_index'] = aesthetic_index
                        # 鸟名关键字(Paul P1-1):开关开启时随 Title 一起 merge-add
                        # 写入 XMP-dc:Subject(bird_title 已按界面语言选名)。
                        # Species keyword (Paul P1-1): when enabled, merge-add
                        # into XMP-dc:Subject alongside the Title write.
                        if self.config.birdid_write_keywords:
                            meta_item['keywords'] = [bird_title]
                        queue_metadata(meta_item)
            else:
                # 低置信度：将候选鸟名存入 file_bird_species 供 caption 使用
                low_conf_name = species_display(cn_name, en_name, self.i18n.current_lang)
                if cn_name:
                    self.file_bird_species[file_prefix] = {
                        'cn_name': cn_name,
                        'en_name': en_name,
                        'low_confidence': True,
                        'confidence': birdid_confidence,
                    }
                    # 低置信度：只写 Caption / DB，不写 EXIF Title，不用于分目录
                    # 将候选鸟名追加到 DB caption 最前面（备选鸟种）
                    # 待确定候选：DB 记下供浏览器显示「鸟名（待确定 N%）」；2 星及以上照片在
                    # 评星 V2 收尾后把同样文字写入 EXIF 标题（不写关键字，避免混入鸟种检索）。
                    # Unconfirmed candidate: stored for the browser's "name (unconfirmed N%)";
                    # photos finally rated 2+ also get it as the EXIF title after the V2
                    # post-pass (no keywords, so it never pollutes species searches).
                    # 低于最低显示门槛（30%）的候选视为噪声：不记候选列、不写标题
                    # Candidates below the display floor (30%) are noise: not stored or titled
                    show_candidate = birdid_confidence >= UNCONFIRMED_SPECIES_MIN_CONFIDENCE
                    if show_candidate:
                        unconfirmed_title_jobs.append(
                            (file_prefix, list(title_targets), low_conf_name, f"{birdid_confidence:.0f}")
                        )
                    if self.report_db:
                        try:
                            # 低于门槛时写空，清掉重处理前可能残留的旧候选
                            # Below the floor, write NULLs to clear a stale candidate from a previous run
                            self.report_db.update_photo(file_prefix, {
                                'alt_species_cn': cn_name if show_candidate else None,
                                'alt_species_en': en_name if show_candidate else None,
                                'alt_confidence': birdid_confidence if show_candidate else None,
                                # 低置信度不会是连拍统一结果（统一只取过阈值的帧）（#162）
                                # Never burst-unified below threshold (#162)
                                'burst_species_source': None,
                            })
                        except Exception as _e:
                            self._log(self.i18n.t("logs.candidate_db_write_failed", file=file_prefix, error=_e), "warning")
                    # 备选鸟种不写进选片备注：浏览器鸟种行已显示「鸟名（待确定 N%）」
                    # The alt species is shown in the browser's species row, not the note

        def collect_birdid_tasks(wait: bool = False):
            """Collect completed BirdID tasks.
            Non-blocking mode drains only finished tasks to keep logs near per-photo processing.
            """
            while birdid_tasks:
                future, file_prefix, title_targets, source_filename = birdid_tasks[0]
                if not wait and not future.done():
                    break

                birdid_tasks.popleft()
                try:
                    if wait:
                        birdid_wait_start = time.time()
                        birdid_result = future.result()
                        self._perf_add_stage('birdid_wait', (time.time() - birdid_wait_start) * 1000)
                    else:
                        birdid_result = future.result()
                    birdid_apply_start = time.time()
                    apply_birdid_result(file_prefix, title_targets, birdid_result, source_filename)
                    self._perf_add_stage('birdid_apply', (time.time() - birdid_apply_start) * 1000)
                except Exception as e:
                    self._log(self.i18n.t("logs.birdid_failed", file=source_filename or file_prefix, error=e), "warning")
                # 失败任务同样计入已完成单元，避免进度条卡在收尾阶段
                # Failed tasks also count as done units so the bar never stalls
                progress_state['birdid_done'] += 1
                update_unit_progress()
        
        # 轻量 Job 调度：在 MPS 上默认关闭 YOLO 预取，避免与 TOPIQ 并发争用
        # 如需强制开启/关闭，可通过 SUPERPICKY_YOLO_PREFETCH 覆盖。
        mps_available = False
        try:
            from config import get_best_device
            mps_available = bool(get_best_device().type == 'mps')
        except Exception:
            mps_available = False
        
        env_yolo_prefetch_raw = os.getenv("SUPERPICKY_YOLO_PREFETCH", "").strip().lower()
        if env_yolo_prefetch_raw:
            yolo_prefetch_enabled = env_yolo_prefetch_raw not in {"0", "false", "no", "off"}
        else:
            # yolo_infer_lock 已串行化所有 YOLO 推理调用，MPS 不存在并发访问风险
            yolo_prefetch_enabled = True
        
        # 可用内存只探测一次，供预取深度与解码线程数共用（探测失败按「未知」保守处理）。
        # Probe available memory once; the prefetch depth and the decode worker count share it.
        avail_mem_bytes = available_memory_bytes()
        # 在途帧的内存闸门：线程数只表达「同时解几张」，表达不了「一张有多大」。24MP 与
        # 151MP 目录用同一套并发配置时，靠它把内存单位从「帧」换成「字节」——大图自然少放、
        # 小图自然多放，混合像素目录不需要任何特殊处理。
        # Byte gate for in-flight frames: the worker count says how many decode at once but
        # not how big each one is. Switching the unit from frames to bytes keeps a 24MP and a
        # 151MP folder equally safe under one config, mixed-pixel folders included.
        decode_budget = InflightByteBudget(available_bytes=avail_mem_bytes)
        yolo_prefetch_depth = 3
        env_yolo_prefetch_depth = os.getenv("SUPERPICKY_YOLO_PREFETCH_DEPTH", "").strip()
        if env_yolo_prefetch_depth.isdigit():
            yolo_prefetch_depth = max(2, int(env_yolo_prefetch_depth))
        # 环境变量此前没有上限：设 32 就会压住 32 张全尺寸帧，高像素机型直接 OOM。
        # 这里先受硬上限约束，再按可用内存（默认保留 20% 空闲）收紧。
        # The env var used to be unbounded: 32 would pin 32 full-size frames and OOM on a
        # high-megapixel body. It is capped hard and then shrunk to keep 20% memory free.
        yolo_prefetch_depth, yolo_depth_mem_limited = clamp_queue_depth(
            yolo_prefetch_depth, available_bytes=avail_mem_bytes)
        
        yolo_result_queue = queue.Queue(maxsize=yolo_prefetch_depth) if yolo_prefetch_enabled else None
        yolo_prefetch_thread = None
        # 预取关闭时不存在闸门；主循环释放额度后要唤醒它重判，因此先声明为 None。
        # No gate exists when prefetch is off; the main loop wakes it after releasing budget,
        # so declare it here.
        decode_gate: Optional[OrderedDecodeGate] = None
        # 并行解码：cv2.imdecode 在 C 层释放 GIL，多线程是真并行（本机 24 核隔离扫描：1 条
        # 110.8ms/张 → 3 条 40.3ms → 4 条 31.6ms，3.51× 加速）。线程数只决定「同时在解几张」，
        # 真正的内存闸门是上面的 decode_budget（按实测字节记账）——在途的整帧不止解码线程
        # 手里那几张：解码队列、推理线程手里的那张、推理结果队列，以及主线程尚未释放的上一张。
        # 默认 4：现代机器普遍是 2c4p 起步，4 条线程才吃得满；再多收益递减（3→4 还有 21%，
        # 4→5 只剩 14%，5→6 只剩 12%，且峰值 RSS 从 1.0GB 跳到 1.7GB）。上限仍按逻辑核心数
        # 收缩以免小机器抢核；可用 SUPERPICKY_DECODE_PREFETCH_DEPTH 覆盖（沿用第 2 步引入的
        # 名字：「预取深度」与「并行线程数」是同一个量）。序号分配与交付顺序见
        # core.ordered_decode.OrderedDecodeGate。
        # Parallel decoding: cv2.imdecode releases the GIL, so threads decode for real
        # (isolated scan on a 24-core box: 110.8ms/photo with 1 thread, 40.3ms with 3, 31.6ms
        # with 4). The worker count only sets how many frames decode at once; the real memory
        # gate is decode_budget (charged in measured bytes), because full-size frames are also
        # held by the decode queue, the inference thread, the result queue and the main loop's
        # not-yet-released frame.
        # Default 4: modern machines start at 2 cores / 4 threads, and 4 decoders is where the
        # returns flatten out (3->4 is still 21%, 4->5 only 14%, 5->6 only 12%, while peak RSS
        # jumps from 1.0GB to 1.7GB).
        # Still shrunk by the logical core count so small machines keep their cores, and
        # overridable via SUPERPICKY_DECODE_PREFETCH_DEPTH (name kept from step 2). Index
        # handout and delivery order live in core.ordered_decode.OrderedDecodeGate.
        # PR #174 跟进：MPS 上默认 2 条（瓶颈在 GPU，4 条只多占内存），其余设备 4 条。
        # Follow-up to PR #174: 2 decoders on MPS (GPU-bound), 4 elsewhere.
        decode_workers = default_decode_workers(
            'mps' if mps_available else 'other', os.cpu_count())
        env_decode_workers = os.getenv("SUPERPICKY_DECODE_PREFETCH_DEPTH", "").strip()
        if env_decode_workers.isdigit():
            decode_workers = max(1, int(env_decode_workers))
        # 同上：线程数直接决定同时在解的帧数，必须同时受硬上限与可用内存约束，否则一个
        # 环境变量就能把进程推到 OOM。字节口径的精确约束由 decode_budget 负责。
        # Same as above: the worker count sets how many frames decode at once, so both the
        # hard cap and available memory must constrain it. decode_budget enforces the exact
        # byte ceiling on top of that.
        decode_workers, decode_workers_mem_limited = clamp_prefetch_workers(
            decode_workers, available_bytes=avail_mem_bytes)
        # 队列深度保持 1：推理线程逐张消费，多开槽位只会多压整帧（高像素机型每张数百 MB）
        # Queue depth stays 1: the inference thread consumes one at a time, and extra slots
        # would only pin more full-size frames (hundreds of MB each on a high-MP body).
        decode_result_queue = queue.Queue(maxsize=1) if yolo_prefetch_enabled else None
        decode_threads: List[threading.Thread] = []
        yolo_infer_lock = threading.Lock()
        focus_exif_lock = threading.Lock()
        # TOPIQ 单例的推理锁：关键点/TOPIQ 搬进推理线程后，主线程的「早期拒绝详情」
        # 路径仍会调用同一个 IQAScorer；同一模块并发 forward 在 MPS/CUDA 上不安全，
        # 这里串行化以保持改动前「同一线程串行调用」的语义。
        # Inference lock for the TOPIQ singleton. After keypoint/TOPIQ moved to the
        # inference thread, the main thread's early-rejected detail path still calls
        # the same IQAScorer; concurrent forward on one module is unsafe on MPS/CUDA,
        # so this restores the previous same-thread serialisation.
        topiq_infer_lock = threading.Lock()

        def normalize_path_for_match(path_value: str) -> str:
            """Normalize separators so cache-path checks work on both Windows and POSIX."""
            return str(path_value).replace("\\", "/")
        
        def resolve_file_context(in_filename: str) -> Dict[str, Any]:
            in_filepath = os.path.join(self.dir_path, in_filename)
            in_file_prefix, _ = os.path.splitext(in_filename)
            in_filename_norm = normalize_path_for_match(in_filename)
            
            # V4.0.4: 从 tmp_*.jpg 提取原始文件前缀用于匹配 raw_dict
            # V4.1.0: 兼容 .superpicky/cache/ 下的临时文件
            in_original_prefix = in_file_prefix
            if in_file_prefix.startswith('tmp_'):
                in_original_prefix = in_file_prefix[4:]  # 去掉 "tmp_" 前缀
            elif '.superpicky/cache' in in_filename_norm:
                # 处理缓存文件路径: .superpicky/cache/_Z9W0291.jpg -> _Z9W0291
                in_original_prefix = os.path.splitext(os.path.basename(in_filename))[0]
            
            in_raw_ext = raw_dict.get(in_original_prefix)
            in_raw_path = os.path.join(self.dir_path, in_original_prefix + in_raw_ext) if in_raw_ext else None
            in_can_read_focus_raw = bool(
                in_raw_ext and in_raw_ext.lower() in focus_supported_raw_exts and in_raw_path and os.path.exists(in_raw_path)
            )
            
            return {
                'filename': in_filename,
                'filepath': in_filepath,
                'file_prefix': in_file_prefix,
                'original_prefix': in_original_prefix,
                'raw_ext': in_raw_ext,
                'raw_path': in_raw_path,
                'can_read_focus_raw': in_can_read_focus_raw,
            }
        
        def run_yolo_detection(
            in_filepath: str,
            focus_point: Optional[Tuple[float, float]] = None,
            decoded_image: Optional[np.ndarray] = None,
        ):
            # 单模型实例在”预取线程 + 主线程复选”两处复用，串行化推理调用以保证稳定性
            with yolo_infer_lock:
                return detect_and_draw_birds(
                    in_filepath, _yolo_model_box[0], None, self.dir_path, ui_settings, None,
                    skip_nima=True, focus_point=focus_point,
                    report_db=self.report_db,
                    decoded_image=decoded_image,
                )
        
        def read_focus_result_safe(in_raw_path: Optional[str]):
            if not in_raw_path:
                return None
            with focus_exif_lock:
                focus_detector = get_focus_detector()
                return focus_detector.detect(in_raw_path)
        
        def read_iso_safe(in_filepath: Optional[str]):
            if not in_filepath:
                return None
            with focus_exif_lock:
                return self._read_iso(in_filepath)

        def read_detail_exif_safe(ctx: Dict[str, object], prefetched: Optional[dict]) -> dict:
            """
            为早期拒绝照片读取结果浏览器可显示的相机元数据。

            优先复用 EXIF 预取结果；未预取时按 RAW → 当前 JPEG 的顺序读取，避免重复散落的读取逻辑。

            Read camera metadata for early-rejected photos that the result
            browser can display.

            Reuse prefetched EXIF first; when it is unavailable, read RAW then
            current JPEG so the fallback order stays consistent in one place.
            """
            if prefetched:
                return dict(prefetched)

            candidates = [
                ctx.get("raw_path"),
                ctx.get("filepath"),
            ]
            for candidate in candidates:
                if not candidate or not os.path.exists(str(candidate)):
                    continue
                with focus_exif_lock:
                    exif_data = self._read_all_exif_metadata(str(candidate))
                if exif_data and any(v is not None for v in exif_data.values()):
                    return exif_data
            return {}

        def calculate_rejected_quality_detail(
            in_filepath: str,
            decoded_bgr: Optional[np.ndarray] = None,
        ) -> dict:
            """
            为无鸟/早期拒绝照片计算可定义的质量详情。

            无鸟照片没有鸟头区域和鸟框，因此这里使用整张图的 Tenengrad 锐度与整张图 TOPIQ 美学分。
            这些值仅用于结果浏览器展示，不参与原有评星逻辑。
            优先复用预取阶段已解码的 BGR 图（decoded_bgr），避免对同一张图
            重复 imdecode（45MP 约 200-400ms/张）。

            Calculate defined quality detail for no-bird/early-rejected photos.

            A no-bird photo has no bird head region or bird bbox, so this uses
            whole-image Tenengrad sharpness and whole-image TOPIQ aesthetics.
            These values are for result-browser display only and do not affect
            the existing rating logic. Reuses the prefetch-stage decoded BGR
            frame (decoded_bgr) when available to skip a duplicate imdecode
            (~200-400ms per 45MP frame).
            """
            nonlocal topiq_scorer
            import cv2

            image_bgr = decoded_bgr
            if image_bgr is None:
                try:
                    image_bgr = cv2.imdecode(
                        np.fromfile(in_filepath, dtype=np.uint8),
                        cv2.IMREAD_COLOR,
                    )
                except Exception:
                    image_bgr = None

            if image_bgr is None:
                return {}

            detail = {}
            try:
                image_rgb = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2RGB)
                full_mask = np.ones(image_rgb.shape[:2], dtype=np.uint8)
                whole_sharpness = keypoint_detector._calculate_sharpness(
                    image_rgb,
                    full_mask,
                )
                detail["head_sharp"] = whole_sharpness
                detail["adj_sharpness"] = whole_sharpness
            except Exception:
                pass

            try:
                scorer = topiq_scorer
                if scorer is None:
                    from iqa_scorer import get_iqa_scorer
                    from config import get_best_device
                    scorer = get_iqa_scorer(device=get_best_device().type)
                    topiq_scorer = scorer
                with topiq_infer_lock:
                    whole_topiq = scorer.calculate_from_array(image_bgr)
                if whole_topiq is not None:
                    detail["nima_score"] = whole_topiq
                    detail["adj_topiq"] = whole_topiq
            except Exception:
                pass

            return detail
        
        def decode_photo(index: int, in_filename: str) -> Dict[str, Any]:
            """
            只做「解析路径 + 读盘解码」，由解码线程调用。

            参数:
            index (int): 全局序号（display_start 起算）
            in_filename (str): 待处理文件名（RAW 或缓存预览图）

            返回:
            Dict[str, Any]: resolve_file_context 的各字段 + decoded_image + decode_ms

            Read + decode only. YOLO / keypoint / TOPIQ run in analyze_photo() on the
            inference thread so file I/O and GPU inference overlap.
            """
            ctx = resolve_file_context(in_filename)
            decode_start = time.time()
            decoded_image = read_image_bgr(ctx['filepath'])
            return {
                'index': index,
                'filename': ctx['filename'],
                'filepath': ctx['filepath'],
                'file_prefix': ctx['file_prefix'],
                'original_prefix': ctx['original_prefix'],
                'raw_ext': ctx['raw_ext'],
                'raw_path': ctx['raw_path'],
                'can_read_focus_raw': ctx['can_read_focus_raw'],
                'decoded_image': decoded_image,
                'decode_ms': (time.time() - decode_start) * 1000,
            }

        def analyze_photo(decoded_item: Dict[str, Any]) -> Dict[str, Any]:
            """
            在已解码的图上完成全部推理：YOLO → 多鸟复选 → 关键点 → TOPIQ。

            这些步骤原本串行在主线程上（关键点约 27ms + TOPIQ 约 48ms 每张），
            搬到这里后与解码线程重叠，主线程只剩评分/写库/落盘等轻量工作。

            参数:
            decoded_item (Dict[str, Any]): decode_photo() 的返回值

            返回:
            Dict[str, Any]: 在 decoded_item 上补齐 result / error / yolo_ms /
                preloaded_focus_result / stage_ms，以及关键点与 TOPIQ 的全部派生量

            Runs every inference step for one photo. Moving keypoint + TOPIQ here
            takes ~75ms/photo off the main thread and overlaps it with decoding.
            """
            nonlocal topiq_scorer
            yolo_item = dict(decoded_item)
            filename = yolo_item['filename']
            filepath = yolo_item['filepath']
            raw_path = yolo_item['raw_path']
            can_read_focus_raw = yolo_item['can_read_focus_raw']
            decoded_image = yolo_item.get('decoded_image')
            decode_ms = yolo_item.get('decode_ms', 0.0) or 0.0
            stage_ms: Dict[str, float] = {}

            def add_stage(stage: str, ms: float) -> None:
                """
                累计本张照片的分阶段耗时，交由主线程并入 PERF 统计。

                参数:
                stage (str): 阶段名（与主线程 add_photo_stage 同名）
                ms (float): 该阶段耗时（毫秒，负值按 0 计）
                """
                stage_ms[stage] = stage_ms.get(stage, 0.0) + max(0.0, float(ms))

            # 1) YOLO 检测（yolo_infer_lock 保证与主线程补救调用串行）
            # yolo_infer_lock keeps this serialised with any main-thread rescue call.
            infer_start = time.time()
            yolo_result = None
            yolo_error = None
            try:
                yolo_result = run_yolo_detection(filepath, None, decoded_image)
                if yolo_result is None:
                    yolo_error = self.i18n.t("logs.cannot_process", filename=filename)
            except Exception as e:
                yolo_error = self.i18n.t("logs.processing_error", filename=filename, error=str(e))
            # 口径不变：yolo_ms 仍覆盖「解码 + 首次检测」，主线程据此算单张耗时
            # Same accounting as before: yolo_ms covers decode + first detection.
            yolo_item['error'] = yolo_error
            yolo_item['result'] = yolo_result
            yolo_item['yolo_ms'] = decode_ms + (time.time() - infer_start) * 1000
            yolo_item['preloaded_focus_result'] = None
            if yolo_result is None:
                yolo_item['stage_ms'] = stage_ms
                return yolo_item

            # 2) 解构 AI 结果（10 个返回值，含 bird_count 与 rescued）
            detected, _, confidence, sharpness, _, bird_bbox, img_dims, bird_mask, bird_count, rescued = yolo_result

            # 3) 多鸟复选：必须在关键点之前完成（关键点要用复选后的框）
            # The multi-bird refine must run before keypoints so they use the refined box.
            if detected and bird_count > 1 and can_read_focus_raw:
                pre_focus_start = time.time()
                preloaded_focus_result = None
                try:
                    preloaded_focus_result = read_focus_result_safe(raw_path)
                except Exception:
                    preloaded_focus_result = None
                add_stage('focus_prefetch', (time.time() - pre_focus_start) * 1000)

                if preloaded_focus_result is not None:
                    refine_start = time.time()
                    try:
                        refined_result = run_yolo_detection(
                            filepath,
                            (preloaded_focus_result.x, preloaded_focus_result.y),
                            decoded_image,
                        )
                        if refined_result is not None:
                            detected, _, confidence, sharpness, _, bird_bbox, img_dims, bird_mask, bird_count, rescued = refined_result
                            yolo_item['result'] = refined_result
                    except Exception:
                        pass
                    add_stage('yolo_refine', (time.time() - refine_start) * 1000)
                yolo_item['preloaded_focus_result'] = preloaded_focus_result

            # 4) 早期拒绝的照片（无鸟 / 低置信度且不需要详情）在主循环里直接 continue，
            #    原本就跑不到关键点与 TOPIQ。推理线程照旧跳过，既不白烧约 75ms GPU
            #    时间，也让分阶段耗时口径与改动前完全一致。
            # Photos rejected by detection exit early in the main loop and never ran
            # keypoint/TOPIQ; skip them here too so we neither waste ~75ms of GPU time
            # nor change the per-stage timing breakdown.
            confidence_threshold = self.settings.ai_confidence / 100.0
            rejected_by_detection = not detected or (
                detected and not rescued and confidence < confidence_threshold)
            needs_expensive_rejected_detail = bool(detail_metadata_for_rejected and detected)
            if rejected_by_detection and not needs_expensive_rejected_detail:
                yolo_item['stage_ms'] = stage_ms
                return yolo_item

            # Phase 2: 关键点检测（在裁剪区域上执行，更准确）
            all_keypoints_hidden = False
            both_eyes_hidden = False  # 保留用于日志/调试
            best_eye_visibility = 0.0  # V3.8: 眼睛最高置信度，用于封顶逻辑
            head_sharpness = 0.0
            flight_future = None  # 与关键点阶段并行提交飞版检测
            has_visible_eye = False
            has_visible_beak = False
            left_eye_vis = 0.0
            right_eye_vis = 0.0
            beak_vis = 0.0

            # V3.9: 头部区域信息（用于对焦验证）
            head_center_orig = None
            head_radius_val = None
            bird_head = None  # 鸟头位置文本，见 report_db.format_bird_head / head position text

            # V3.9.4: 原图尺寸和裁剪偏移（用于对焦点坐标转换）
            # 这些变量必须在循环开始时初始化，确保后续代码可用
            w_orig, h_orig = None, None
            x_orig, y_orig = 0, 0  # 裁剪偏移默认为 0

            # V3.2优化: 只读取原图一次，在关键点检测和NIMA计算中复用
            orig_img = None  # 原图缓存
            bird_crop_bgr = None  # 裁剪区域缓存（BGR）
            # 识鸟专用方形裁剪：鸟框最长边 ×1.15 的正方形、真实背景，只有超出画面才补黑；
            # 与识鸟面板/BirdTrace 作者的取法一致。上面的长方形裁剪直接压成 384×384 会把鸟拉伸。
            # Square crop for Bird ID: 1.15 × the box's long side, real background, black only
            # beyond the frame — matching the Bird ID panel and BirdTrace's author. Squashing the
            # rectangular crop above to 384×384 would stretch the bird.
            birdid_crop_bgr = None
            bird_crop_mask = None # 裁剪区域掩码缓存
            bird_mask_orig = None  # V3.9: 原图尺寸的分割掩码（用于对焦验证）

            keypoint_start = time.time()
            if use_keypoints and detected and bird_bbox is not None and img_dims is not None:
                try:
                    import cv2
                    orig_img = yolo_item.get('decoded_image')
                    if orig_img is None:
                        orig_img = read_image_bgr(filepath)
                    if orig_img is not None:
                        h_orig, w_orig = orig_img.shape[:2]
                        # 获取YOLO处理时的图像尺寸
                        w_resized, h_resized = img_dims

                        # 计算缩放比例：原图 / 缩放图
                        scale_x = w_orig / w_resized
                        scale_y = h_orig / h_resized

                        # 将bbox从缩放尺寸转换到原图尺寸
                        x, y, w, h = bird_bbox
                        x_orig = int(x * scale_x)
                        y_orig = int(y * scale_y)
                        w_orig_box = int(w * scale_x)
                        h_orig_box = int(h * scale_y)

                        if self.settings.auto_identify:
                            try:
                                from tools.image_crop import smart_square_crop
                                # .copy()：裁剪完全落在画面内时返回的是 orig_img 的视图
                                # .copy(): a crop fully inside the frame is a view of orig_img
                                birdid_crop_bgr = smart_square_crop(
                                    orig_img,
                                    (x_orig, y_orig, x_orig + w_orig_box, y_orig + h_orig_box),
                                    padding_ratio=0.15,
                                ).copy()
                            except Exception as e:
                                self._log(f"[BirdID] 方形裁剪失败，改用整图识别 / square crop failed, "
                                          f"using the full image: {e}", "warning")
                                birdid_crop_bgr = None

                        # V4.3: 与 BirdID 保持一致，加 15% padding
                        # 防止鸟头在 bbox 边缘时被裁切，导致关键点模型看不到眼睛
                        pad = int(max(w_orig_box, h_orig_box) * 0.15)
                        x_orig_pad = max(0, x_orig - pad)
                        y_orig_pad = max(0, y_orig - pad)
                        x2_pad = min(w_orig, x_orig + w_orig_box + pad)
                        y2_pad = min(h_orig, y_orig + h_orig_box + pad)
                        # 更新裁切区域（含 padding）
                        x_orig = x_orig_pad
                        y_orig = y_orig_pad
                        w_orig_box = x2_pad - x_orig_pad
                        h_orig_box = y2_pad - y_orig_pad

                        # 确保边界有效
                        x_orig = max(0, min(x_orig, w_orig - 1))
                        y_orig = max(0, min(y_orig, h_orig - 1))
                        w_orig_box = min(w_orig_box, w_orig - x_orig)
                        h_orig_box = min(h_orig_box, h_orig - y_orig)

                        # 裁剪鸟的区域（保存BGR版本供关键点/飞版/曝光使用）
                        # .copy() 断开对 orig_img 的 view 依赖，使 orig_img 可在 TOPIQ 后提前释放
                        bird_crop_bgr = orig_img[y_orig:y_orig+h_orig_box, x_orig:x_orig+w_orig_box].copy()

                        # 同样裁剪 mask (如果存在)
                        if bird_mask is not None:
                            # 缩放 mask 到原图尺寸 (Mask是整图的)
                            # bird_mask 是 (h_resized, w_resized)，需要放大到 (h_orig, w_orig)
                            if bird_mask.shape[:2] != (h_orig, w_orig):
                                # 使用最近邻插值保持二值特性
                                bird_mask_orig = cv2.resize(bird_mask, (w_orig, h_orig), interpolation=cv2.INTER_NEAREST)
                            else:
                                bird_mask_orig = bird_mask

                            bird_crop_mask = bird_mask_orig[y_orig:y_orig+h_orig_box, x_orig:x_orig+w_orig_box]

                        if bird_crop_bgr.size > 0:
                            # 关键点与飞版并行：飞版在线程池异步执行，主线程继续关键点检测
                            if use_flight:
                                try:
                                    flight_future = inference_pool.submit(flight_detector.detect, bird_crop_bgr)
                                except Exception:
                                    flight_future = None

                            crop_rgb = cv2.cvtColor(bird_crop_bgr, cv2.COLOR_BGR2RGB)
                            # 在裁剪区域上进行关键点检测，传入分割掩码
                            kp_result = keypoint_detector.detect(
                                crop_rgb, 
                                box=(x_orig, y_orig, w_orig_box, h_orig_box),
                                seg_mask=bird_crop_mask  # 传入分割掩码
                            )
                            if kp_result is not None:
                                both_eyes_hidden = kp_result.both_eyes_hidden  # 保留兼容
                                all_keypoints_hidden = kp_result.all_keypoints_hidden  # 新属性
                                best_eye_visibility = kp_result.best_eye_visibility  # V3.8
                                has_visible_eye = kp_result.visible_eye is not None
                                has_visible_beak = kp_result.beak_vis >= 0.3  # V3.8: 降低到 0.3
                                left_eye_vis = kp_result.left_eye_vis
                                right_eye_vis = kp_result.right_eye_vis
                                beak_vis = kp_result.beak_vis
                                head_sharpness = kp_result.head_sharpness

                                # V3.9: 计算头部区域中心和半径（用于对焦验证）
                                ch, cw = bird_crop_bgr.shape[:2]
                                # 选择更可见的眼睛作为头部中心
                                if left_eye_vis >= right_eye_vis and left_eye_vis >= 0.3:
                                    eye_px = (int(kp_result.left_eye[0] * cw), int(kp_result.left_eye[1] * ch))
                                elif right_eye_vis >= 0.3:
                                    eye_px = (int(kp_result.right_eye[0] * cw), int(kp_result.right_eye[1] * ch))
                                else:
                                    eye_px = None

                                # 头部位置写进 report.db，外壳的保头裁剪用 / head position for the shell's crops
                                bird_head = format_bird_head(
                                    None if eye_px is None else (eye_px[0] + x_orig, eye_px[1] + y_orig),
                                    (kp_result.beak[0] * cw + x_orig, kp_result.beak[1] * ch + y_orig)
                                    if has_visible_beak else None,
                                    w_orig, h_orig,
                                )

                                if eye_px is not None:
                                    # 转换到原图坐标
                                    head_center_orig = (eye_px[0] + x_orig, eye_px[1] + y_orig)
                                    # 计算半径
                                    beak_px = (int(kp_result.beak[0] * cw), int(kp_result.beak[1] * ch))
                                    if beak_vis >= 0.3:
                                        import math
                                        dist = math.sqrt((eye_px[0] - beak_px[0])**2 + (eye_px[1] - beak_px[1])**2)
                                        head_radius_val = int(dist * 1.2)
                                    else:
                                        head_radius_val = int(max(cw, ch) * 0.15)
                                    head_radius_val = max(20, min(head_radius_val, min(cw, ch) // 2))
                except Exception as e:
                    self._log(self.i18n.t("logs.keypoint_error", error=e), "warning")
                    # import traceback
                    # self._log(traceback.format_exc(), "error")
                    pass
                add_stage('keypoint', (time.time() - keypoint_start) * 1000)

            # Phase 3: 根据关键点可见性决定是否计算TOPIQ
            # V4.8: 移除 best_eye_visibility >= 0.3 这道守卫。它与锐度归零
            # 是同一个误删链路的两环——双眼可见度低的照片连美学分都不算，
            # topiq=None 在 compute_q 里按 0 参与百分位(rating_quota.py),
            # Q 分白丢 0.35 权重，即便锐度修好也仍排在最末。实测新增计算
            # 约占批次 23%，单张 TOPIQ 42ms(MPS)，1000 张批次多耗约 10s。
            # V4.8: drop the best_eye_visibility >= 0.3 guard. It was the
            # second half of the same false-reject chain: photos with low
            # eye visibility got no aesthetics score at all, and a None
            # topiq counts as 0 in the Q percentile, so they ranked last
            # even after the sharpness fix. Costs ~10s per 1000-shot batch.
            topiq = None
            if detected and not all_keypoints_hidden:
                # 双眼可见，需要计算NIMA以进行星级判定
                topiq_start = time.time()
                try:
                    import time as time_module

                    step_start = time_module.time()
                    scorer = topiq_scorer
                    if scorer is None:
                        from iqa_scorer import get_iqa_scorer
                        from config import get_best_device
                        scorer = get_iqa_scorer(device=get_best_device().type)
                        topiq_scorer = scorer

                    # V4.6(rating-v2/T2): TOPIQ 改打鸟裁剪区。整图分在鸟占画面
                    # 小时实测≈给背景打分(与裁剪分相关性仅 0.24)，裁剪分才反映
                    # 「这只鸟拍得好不好」；无裁剪时回退整图，保持向后兼容。
                    # V4.6 (rating-v2/T2): score TOPIQ on the bird crop. When the
                    # bird is small, whole-frame TOPIQ effectively rates the
                    # background (r=0.24 vs crop, measured); fall back to the
                    # whole image when no crop exists.
                    # 与主线程「早期拒绝详情」共用同一 TOPIQ 单例，加锁串行
                    # Serialised against the main thread's early-reject detail path,
                    # which calls the same TOPIQ singleton.
                    with topiq_infer_lock:
                        if bird_crop_bgr is not None and bird_crop_bgr.size > 0:
                            topiq = scorer.calculate_from_array(bird_crop_bgr)
                        elif orig_img is not None:
                            topiq = scorer.calculate_from_array(orig_img)
                        else:
                            topiq = scorer.calculate_nima(filepath)
                except Exception as e:
                    pass  # V3.3: 简化日志，静默 TOPIQ 计算失败
                finally:
                    # TOPIQ 计算后立即释放原图（bird_crop_bgr 已是独立 copy，不受影响）
                    del orig_img
                    orig_img = None
                add_stage('topiq', (time.time() - topiq_start) * 1000)
            # V3.8: 移除跳过日志，改用 all_keypoints_hidden 后跳过的情况会少很多

            yolo_item.update({
                'all_keypoints_hidden': all_keypoints_hidden,
                'both_eyes_hidden': both_eyes_hidden,
                'best_eye_visibility': best_eye_visibility,
                'head_sharpness': head_sharpness,
                'flight_future': flight_future,
                'has_visible_eye': has_visible_eye,
                'has_visible_beak': has_visible_beak,
                'left_eye_vis': left_eye_vis,
                'right_eye_vis': right_eye_vis,
                'beak_vis': beak_vis,
                'head_center_orig': head_center_orig,
                'head_radius_val': head_radius_val,
                'bird_head': bird_head,
                'w_orig': w_orig,
                'h_orig': h_orig,
                'x_orig': x_orig,
                'y_orig': y_orig,
                'bird_crop_bgr': bird_crop_bgr,
                'birdid_crop_bgr': birdid_crop_bgr,
                'bird_crop_mask': bird_crop_mask,
                'bird_mask_orig': bird_mask_orig,
                'topiq': topiq,
                'stage_ms': stage_ms,
            })
            return yolo_item

        def build_yolo_item(index: int, in_filename: str) -> Dict[str, Any]:
            """
            同步一步到位版本：解码 + 推理（未开启预取时的回退路径）。

            参数:
            index (int): 全局序号
            in_filename (str): 待处理文件名

            返回:
            Dict[str, Any]: 与预取路径完全同构的照片结果字典

            Blocking variant used when prefetch is disabled: decode then analyse.
            """
            return analyze_photo(decode_photo(index, in_filename))

        # MPS 上每 N 张照片强制重载 YOLO，防止 MPS 显存状态累积导致模型输出崩溃
        # 经实测：M5 在处理 5000 张时约第 1900 张完全失效，300 张间隔可有效预防
        _YOLO_MPS_RELOAD_INTERVAL = 300

        def _reload_yolo_if_mps():
            """在 yolo_infer_lock 保护下重载 YOLO，完整释放旧模型的 MPS 状态。
            只针对 PyTorch MPS 的显存累积问题；YOLO 走 ONNX Runtime 时不重载（重建会话白花时间）。
            Reload YOLO under yolo_infer_lock to drop accumulated MPS state. PyTorch-MPS only;
            skipped when YOLO runs on ONNX Runtime (rebuilding sessions would only waste time)."""
            if not mps_available:
                return
            from core.yolo_onnx import OnnxYolo  # noqa: PLC0415
            if isinstance(_yolo_model_box[0], OnnxYolo):
                return
            with yolo_infer_lock:
                old_model = _yolo_model_box[0]
                _yolo_model_box[0] = None
                del old_model
                try:
                    import torch, gc
                    torch.mps.empty_cache()
                    gc.collect()
                except Exception:
                    pass
                _yolo_model_box[0] = load_yolo_model()
            self._log(self.i18n.t("logs.yolo_reloaded"), "info")

        if yolo_prefetch_enabled and yolo_result_queue is not None and decode_result_queue is not None:

            def _put_cancelable(target_queue: queue.Queue, payload: Any) -> bool:
                """
                带停止检查的入队，避免取消后工作线程死等在满队列上。

                参数:
                target_queue (queue.Queue): 目标队列
                payload (Any): 待入队对象（None 用作结束哨兵）

                返回:
                bool: 入队成功 True；检测到停止请求而放弃 False

                Cancel-aware put so a worker never blocks forever after a stop.
                """
                while True:
                    if self._should_stop():
                        return False
                    try:
                        target_queue.put(payload, timeout=0.1)
                        return True
                    except queue.Full:
                        continue

            def _get_cancelable(source_queue: queue.Queue) -> Optional[Dict[str, Any]]:
                """
                带停止检查的出队，兼作结束哨兵读取。

                参数:
                source_queue (queue.Queue): 源队列

                返回:
                Optional[Dict[str, Any]]: 取到的对象；读到哨兵或需要停止时返回 None

                Cancel-aware get; None means "sentinel received" or "stop requested".
                """
                while True:
                    if self._should_stop():
                        return None
                    try:
                        return source_queue.get(timeout=0.1)
                    except queue.Empty:
                        continue

            def _admit_decode(tag: int) -> bool:
                """
                闸门准入回调：字节额度够才允许领取该序号。

                额度器顺带完成预占，因此返回 True 就代表这一帧的内存位置已经占好；解码完成
                后由 resize() 用实测字节校正，主循环用完再由 release() 归还。额度为 0 表示
                「稍后重试」，闸门会在内部等待并重判，不会丢帧。

                参数:
                tag (int): 0 基序号，同时作为额度记账的键

                返回:
                bool: True 表示已预占成功、可以开始解码

                Gate admission callback: claim the index only when the byte budget has room.
                The budget reserves as a side effect, so True means the slot is already held;
                resize() corrects it after decoding and the main loop releases it when done.
                A zero result means "retry later" — the gate waits and re-checks, never drops.
                """
                return decode_budget.try_acquire(tag) > 0

            # 保序并行解码：序号分配、交付顺序、幂等结束哨兵与中止唤醒全部由
            # OrderedDecodeGate 负责（见 core/ordered_decode.py，可单独单元测试）；
            # 字节额度也在这里判定，因此序号与字节永远同序，不会出现「持后序号的线程先占满
            # 额度、持前序号的线程永远等不到」的死锁。
            # Ordered parallel decoding: the gate owns index handout, delivery order, the
            # exactly-once sentinel and abort wake-up; it also runs the byte-budget check so
            # indices and bytes stay in the same order and cannot deadlock each other.
            decode_gate = OrderedDecodeGate(
                len(files_tbr), decode_workers, self._should_stop, admit=_admit_decode)

            def _send_decode_sentinel() -> None:
                """
                向推理线程发送结束哨兵，最多一次。

                只在闸门确认「本次由我负责发送」后入队，因此推理线程不会在还有结果未交付时
                提前结束，也不会收到重复哨兵。

                Send the end sentinel to the inference thread at most once. The gate decides
                who sends it, so the consumer never stops early and never sees a duplicate.
                """
                if decode_gate.take_sentinel():
                    _put_cancelable(decode_result_queue, None)

            def decode_worker() -> None:
                """
                并行解码线程：领取序号 → 读盘解码 → 等到轮次 → 按序交付。

                多条线程同时解码（cv2.imdecode 在 C 层释放 GIL，多核上是真并行），但交付顺序
                与 files_tbr 完全一致，因此推理线程与主线程看到的结果顺序与单线程版本相同，
                评分、连拍分组和按鸟种分配的星级配额都不受影响。

                单张解码失败只产生一个带 error 的条目继续，不让一张坏图截断整批；停止请求或
                未预期异常会在 finally 里中止闸门并补发哨兵，让主流程按停止语义收尾而不是挂死。

                One parallel decoder: claim an index, read + decode, wait for its turn, then
                deliver in files_tbr order. Consumers therefore see exactly the single-threaded
                ordering, so rating, burst grouping and per-species star quotas stay unchanged.
                A decode failure yields an error item instead of truncating the batch; a stop
                request or unexpected error aborts the gate and sends the sentinel in the
                finally block, so the main flow finishes by itself instead of hanging.
                """
                # 已领取但尚未交付的序号：线程若在交付前退出（停止请求 / 入队失败），
                # finally 里必须归还它的额度，否则这部分字节再也不会回到额度池。
                # Index claimed but not delivered yet: if this thread exits before delivery
                # (stop request or a failed enqueue) the finally block must return its budget.
                pending_tag: Optional[int] = None
                try:
                    while True:
                        pos = decode_gate.claim_index()
                        if pos is None:
                            return
                        pending_tag = pos
                        try:
                            item = decode_photo(pos + 1, files_tbr[pos])
                        except Exception as e:
                            item = {
                                'index': pos + 1,
                                'filename': files_tbr[pos],
                                'filepath': os.path.join(self.dir_path, files_tbr[pos]),
                                'file_prefix': os.path.splitext(files_tbr[pos])[0],
                                'original_prefix': os.path.splitext(files_tbr[pos])[0],
                                'raw_ext': None,
                                'raw_path': None,
                                'can_read_focus_raw': False,
                                'decoded_image': None,
                                'decode_ms': 0.0,
                                'result': None,
                                'error': self.i18n.t(
                                    "logs.processing_error",
                                    filename=files_tbr[pos],
                                    error=str(e),
                                ),
                                'yolo_ms': 0.0,
                                'stage_ms': {},
                            }
                        # 用实测字节校正预占：解码期的临时缓冲此时已经释放，条目里留下的
                        # 只有整帧数组本身（解码失败的条目是 None，按 0 记账）。
                        # Correct the reservation with the measured size: the decode scratch
                        # is already gone, only the frame array itself is still held.
                        _frame = item.get('decoded_image')
                        decode_budget.resize(pos, int(getattr(_frame, 'nbytes', 0) or 0))
                        # 把记账键交给下游，由主循环在这张处理完之后归还额度。
                        # Hand the accounting key downstream; the main loop releases it.
                        item['budget_tag'] = pos
                        if not decode_gate.wait_turn(pos):
                            return
                        if not _put_cancelable(decode_result_queue, item):
                            return
                        # 已交付：释放责任转移给主循环。
                        # Delivered: the main loop now owns the release.
                        pending_tag = None
                        if decode_gate.mark_delivered(pos):
                            _send_decode_sentinel()
                            return
                finally:
                    # 未交付的序号先把额度还掉并唤醒闸门，再中止：否则等额度的线程要空转到
                    # 下一个轮询周期才可能发现额度已回。
                    # Return the un-delivered budget and wake the gate before aborting, or a
                    # thread waiting for budget would spin until the next poll interval.
                    if pending_tag is not None:
                        decode_budget.release(pending_tag)
                        decode_gate.notify_progress()
                    # 无论线程是正常结束、单张失败、停止请求还是未预期异常退出，都必须唤醒其余
                    # 解码线程并幂等补发哨兵：否则持有后序序号的线程会一直等轮次，推理线程与
                    # 主线程也会等一个永远不会到来的结果。两个调用都幂等，重复执行无副作用。
                    # No matter how this thread ends (normal, stop request or unexpected error)
                    # it must release the other decoders and send the sentinel. Both calls are
                    # idempotent, so repeating them is harmless.
                    decode_gate.abort()
                    _send_decode_sentinel()

            def yolo_prefetch_worker() -> None:
                """
                推理线程：YOLO → 多鸟复选 → 关键点 → TOPIQ，结果交给主线程。

                主线程只保留评分/写库/落盘等轻量工作，GPU 推理不再占用关键路径。

                All inference for one photo runs here, so the main thread only keeps
                the lightweight bookkeeping (rating / DB / metadata).
                """
                try:
                    while True:
                        decoded_item = _get_cancelable(decode_result_queue)
                        if decoded_item is None:
                            return
                        idx = decoded_item.get('index', 0) or 0
                        # MPS 周期重载：在推理前执行，确保新模型处理后续批次
                        if mps_available and idx > 1 and (idx - 1) % _YOLO_MPS_RELOAD_INTERVAL == 0:
                            _reload_yolo_if_mps()
                        if decoded_item.get('error'):
                            # 解码阶段已失败：不要再拿 None 去跑推理
                            # Decode already failed: do not feed None into the models.
                            item = decoded_item
                        else:
                            try:
                                item = analyze_photo(decoded_item)
                            except Exception as e:
                                # 单张推理异常不能截断整批：构造错误项交给主线程记录后继续
                                # One failing photo must not silently truncate the batch.
                                item = dict(decoded_item)
                                item['result'] = None
                                item['error'] = self.i18n.t(
                                    "logs.processing_error",
                                    filename=decoded_item.get('filename', ''),
                                    error=str(e),
                                )
                                item['yolo_ms'] = decoded_item.get('decode_ms', 0.0) or 0.0
                                item['stage_ms'] = {}
                        if not _put_cancelable(yolo_result_queue, item):
                            return
                finally:
                    _put_cancelable(yolo_result_queue, None)

            decode_threads = [
                threading.Thread(
                    target=decode_worker,
                    daemon=True,
                    name=f"sp-decode-prefetch-{worker_no}"
                )
                for worker_no in range(1, decode_workers + 1)
            ]
            for decode_thread in decode_threads:
                decode_thread.start()
            if decode_gate.total == 0:
                # 空批次：立刻给推理线程发哨兵，让它按原来的方式正常退出（解码线程同样会
                # 立刻返回，这里只是不依赖线程调度顺序）。
                # Empty batch: send the sentinel right away so the inference thread exits as
                # before; the decoders also exit at once, this just does not rely on scheduling.
                _send_decode_sentinel()
            yolo_prefetch_thread = threading.Thread(
                target=yolo_prefetch_worker,
                daemon=True,
                name="sp-yolo-prefetch"
            )
            yolo_prefetch_thread.start()
            if self._perf_enabled:
                # 把「是否被可用内存收紧」写进日志：线上只有这一行能说明线程数为什么比
                # 默认值小，没有它就只能靠猜。
                # Log whether available memory shrank the values; without it a smaller-than-
                # default worker count is unexplainable from the log alone.
                mem_note = []
                if avail_mem_bytes:
                    mem_note.append(f"avail={avail_mem_bytes // (1024 * 1024)}MB")
                _budget_snap = decode_budget.snapshot()
                if _budget_snap.get('limit_mb'):
                    mem_note.append(f"budget={_budget_snap['limit_mb']}MB")
                if yolo_depth_mem_limited:
                    mem_note.append("depth=mem-limited")
                if decode_workers_mem_limited:
                    mem_note.append("threads=mem-limited")
                mem_suffix = f", {', '.join(mem_note)}" if mem_note else ""
                self._log(
                    f"  ⚙️ YOLO prefetch: on (depth={yolo_prefetch_depth}, "
                    f"decode_threads={decode_workers}{mem_suffix})"
                )
        elif self._perf_enabled:
            if env_yolo_prefetch_raw:
                self._log("  ⚙️ YOLO prefetch: off")
            else:
                self._log(f"  ⚙️ YOLO prefetch: off (auto, mps={'on' if mps_available else 'off'})")

        # EXIF 异步预取：把 EXIF 元数据读取与主流程并行，减少主线程等待
        # V2: 扩展为读取所有 EXIF 字段（相机设置、GPS、IPTC、时间等）
        env_exif_prefetch = os.getenv("SUPERPICKY_EXIF_PREFETCH", "1").strip().lower()
        exif_prefetch_enabled = env_exif_prefetch not in {"0", "false", "no", "off"}
        exif_prefetch_thread = None
        exif_prefetch_results = {}
        exif_prefetch_done = False
        exif_prefetch_cond = threading.Condition()

        def cancel_processing() -> None:
            if not self._should_stop():
                return
            if metadata_async_enabled and metadata_queue is not None:
                try:
                    metadata_queue.put_nowait(None)
                except Exception:
                    pass
            if birdid_executor is not None:
                try:
                    birdid_executor.shutdown(wait=False, cancel_futures=True)
                except TypeError:
                    birdid_executor.shutdown(wait=False)
                except Exception:
                    pass
            try:
                inference_pool.shutdown(wait=False, cancel_futures=True)
            except TypeError:
                inference_pool.shutdown(wait=False)
            except Exception:
                pass
            if self.report_db:
                try:
                    self.report_db.close()
                except Exception:
                    pass
                self.report_db = None
            raise ProcessingCancelled("Processing cancelled")
        
        if exif_prefetch_enabled:
            def exif_prefetch_worker():
                nonlocal exif_prefetch_done
                try:
                    for idx, queued_filename in enumerate(files_tbr, 1):
                        ctx = resolve_file_context(queued_filename)
                        prefetched_exif = None
                        # 优先从 RAW 文件读取
                        if ctx['raw_path'] and os.path.exists(ctx['raw_path']):
                            with focus_exif_lock:
                                prefetched_exif = self._read_all_exif_metadata(ctx['raw_path'])
                        # 回退到 JPEG
                        if prefetched_exif is None or prefetched_exif.get('iso') is None:
                            with focus_exif_lock:
                                prefetched_exif = self._read_all_exif_metadata(ctx['filepath'])
                        with exif_prefetch_cond:
                            exif_prefetch_results[idx] = prefetched_exif
                            exif_prefetch_cond.notify_all()
                finally:
                    with exif_prefetch_cond:
                        exif_prefetch_done = True
                        exif_prefetch_cond.notify_all()
            
            exif_prefetch_thread = threading.Thread(
                target=exif_prefetch_worker,
                daemon=True,
                name="sp-exif-prefetch"
            )
            exif_prefetch_thread.start()
            if self._perf_enabled:
                self._log("  ⚙️ EXIF prefetch: on (v2: full metadata)")
        elif self._perf_enabled:
            self._log("  ⚙️ EXIF prefetch: off")

        # 周期性 GPU 显存清理间隔（MPS 每 50 张，CUDA 每 200 张）
        # 提前计算避免在循环内 import torch 引发 UnboundLocalError
        try:
            import torch as _torch_module
            import gc as _gc_module
            # 以 get_best_device() 为唯一真相源，与 Intel Mac 走 CPU 的策略保持一致，
            # 避免 raw mps.is_available() 在 Intel+老 AMD 卡上误报 True 而做无谓的 mps 缓存清理。
            # Use get_best_device() as the single source of truth so Intel Macs (which run on
            # CPU) don't trigger pointless MPS cache clears from a raw is_available() check.
            from config import get_best_device
            _device_type = get_best_device().type
            _use_mps = (_device_type == 'mps')
            _use_cuda = (_device_type == 'cuda')
            _cache_interval = 50 if _use_mps else 200
        except Exception:
            _torch_module = None
            _gc_module = None
            _use_mps = False
            _use_cuda = False
            _cache_interval = 200

        # 上一张照片的额度记账键：本张可能在下面的 continue 分支提前结束，所以归还点放在
        # 「下一轮开头」，循环结束之后再补一次，任何路径都能还上（release 幂等）。
        # Budget tag of the previous photo: this one may end early through a continue branch,
        # so the release happens at the head of the next iteration, plus once after the loop.
        prev_budget_tag: Optional[int] = None
        for local_index in range(1, len(files_tbr) + 1):
            cancel_processing()
            if prev_budget_tag is not None:
                decode_budget.release(prev_budget_tag)
                prev_budget_tag = None
                if decode_gate is not None:
                    decode_gate.notify_progress()
            i = display_start + local_index - 1
            photo_stage_ms = {}
            
            def add_photo_stage(stage: str, ms: float):
                photo_stage_ms[stage] = photo_stage_ms.get(stage, 0.0) + max(0.0, float(ms))

            # 单张照片的预设日志占位符：即便下面的处理在拿到 yolo_item/original_prefix
            # 之前就抛异常，except 分支也有值可用于日志和续跑标记。
            # Pre-set fallbacks for logging/resume-marking so the except branch below
            # always has something usable even if the body raises before yolo_item /
            # original_prefix are assigned.
            filename = files_tbr[local_index - 1]
            original_prefix = None

            try:
                # Non-blocking BirdID harvest so logs appear during per-photo processing.
                collect_birdid_tasks(wait=False)
            
                # 从预取队列获取 YOLO 结果；未启用预取时回退为同步执行
                if yolo_result_queue is not None:
                    yolo_wait_start = time.time()
                    while True:
                        cancel_processing()
                        try:
                            yolo_item = yolo_result_queue.get(timeout=0.1)
                            break
                        except queue.Empty:
                            continue
                    yolo_wait_ms = (time.time() - yolo_wait_start) * 1000
                    if yolo_wait_ms > 0.1:
                        add_photo_stage('yolo_queue_wait', yolo_wait_ms)
                    if yolo_item is None:
                        break
                else:
                    filename_inline = files_tbr[local_index - 1]
                    yolo_item = build_yolo_item(i, filename_inline)
                # 预取路径的解码条目带记账键；同步回退路径没有，取到 None 即不记账。
                # Prefetched items carry the accounting key; the synchronous fallback does not.
                prev_budget_tag = yolo_item.get('budget_tag')
            
                prefetched_exif = None
                exif_prefetched = False
                if exif_prefetch_enabled:
                    exif_wait_start = time.time()
                    with exif_prefetch_cond:
                        while local_index not in exif_prefetch_results and not exif_prefetch_done:
                            cancel_processing()
                            exif_prefetch_cond.wait(timeout=0.01)
                        if local_index in exif_prefetch_results:
                            prefetched_exif = exif_prefetch_results.pop(local_index)
                            exif_prefetched = True
                    exif_wait_ms = (time.time() - exif_wait_start) * 1000
                    if exif_wait_ms > 0.1:
                        add_photo_stage('exif_prefetch_wait', exif_wait_ms)
            
                # 从预取结果中提取 ISO（用于锐度归一化）
                prefetched_iso_value = None
                if prefetched_exif and prefetched_exif.get('iso'):
                    prefetched_iso_value = prefetched_exif['iso']
            
                yolo_ms = yolo_item.get('yolo_ms', 0.0) or 0.0
                add_photo_stage('yolo', yolo_ms)
            
                filename = yolo_item['filename']
                filepath = yolo_item['filepath']
                file_prefix = yolo_item['file_prefix']
                file_prefix = yolo_item['file_prefix']
                original_prefix = yolo_item['original_prefix']
            
                # V4.1: 更新路径信息到数据库（字段规则见 build_path_update_data）
                # Path fields for the DB; rules live in build_path_update_data.
                path_update_data = build_path_update_data(yolo_item, self.dir_path)
                yolo_filepath_norm = normalize_path_for_match(yolo_item.get('filepath', ''))
                 
                raw_ext = yolo_item['raw_ext']
                raw_path = yolo_item['raw_path']
                can_read_focus_raw = yolo_item['can_read_focus_raw']

                writable_targets = []
                if raw_path and os.path.exists(raw_path):
                    writable_targets.append(raw_path)

                filepath_basename = os.path.basename(filepath).lower()
                is_temp_preview_path = (
                    '.superpicky/cache' in yolo_filepath_norm or
                    filepath_basename.startswith(('tmp_', 'temp_'))
                )
                if filepath and os.path.exists(filepath) and not is_temp_preview_path and filepath not in writable_targets:
                    writable_targets.append(filepath)

                for original_file_path in writable_targets:
                    try:
                        clear_readonly_attribute(original_file_path)
                    except Exception as e:
                        self._log(
                            self.i18n.t("logs.readonly_clear_failed",
                                        file=os.path.basename(original_file_path), error=e),
                            "warning"
                        )
            
                # 后处理阶段开始时间（最终日志会叠加 yolo_ms，保持单图耗时口径一致）
                photo_start_time = time.time()
            
                # 延迟对焦点读取：仅在必要时触发，避免在早期退出样本上浪费 IO
                preloaded_focus_result = None
            
                # 更新进度（统一工作单元口径：照片 + 识鸟任务）
                # Update progress (unified work units: photos + BirdID tasks)
                progress_state['photos_done'] = i
                if self.callbacks.item_progress:
                    try:
                        self.callbacks.item_progress(
                            i,
                            total_files,
                            os.path.basename(original_file_path),
                            "detect",
                        )
                    except Exception:
                        pass
                should_update = (i % 5 == 0 or i == total_files or i == 1)
                if should_update:
                    update_unit_progress()

                if i % _cache_interval == 0 and _torch_module is not None:
                    try:
                        if _use_mps:
                            _torch_module.mps.empty_cache()
                            self._log(self.i18n.t("logs.mps_cache_cleared", index=i), "info")
                        elif _use_cuda:
                            _torch_module.cuda.empty_cache()
                            self._log(self.i18n.t("logs.cuda_cache_cleared", index=i), "info")
                        else:
                            self._log(self.i18n.t("logs.gc_collected", index=i), "info")
                        _gc_module.collect()
                    except Exception:
                        pass

                # 非预取模式下的 MPS YOLO 周期重载（预取模式已在 worker 里处理）
                if (not yolo_prefetch_enabled) and mps_available and i > 1 and (i - 1) % _YOLO_MPS_RELOAD_INTERVAL == 0:
                    _reload_yolo_if_mps()
            
                result = yolo_item.get('result')
                if result is None:
                    self._log(yolo_item.get('error') or self.i18n.t("logs.cannot_process", filename=filename), "error")
                    mark_resume_completed(original_prefix)
                    continue
            
                # V4.2: 解构 AI 结果（现在有 10 个返回值，包含 bird_count 和 rescued）
                detected, _, confidence, sharpness, _, bird_bbox, img_dims, bird_mask, bird_count, rescued = result
            
                # 推理线程算好的分阶段耗时并入本张统计（关键点 / TOPIQ / 复选等）。
                # 必须放在早期拒绝分支之前：那些照片原本就会记录复选耗时。
                # Merge the per-stage timings the inference thread measured. This must
                # happen before the early-exit branch, which already recorded refine time.
                for _stage_name, _stage_ms in (yolo_item.get('stage_ms') or {}).items():
                    add_photo_stage(_stage_name, _stage_ms)

                # 多鸟复选（含对焦点补读）已前移到推理线程，见 analyze_photo；
                # 这里直接取回复选时读到的对焦结果，供 Phase 6 复用，避免重复读 RAW。
                # The multi-bird refine moved to the inference thread; reuse the focus
                # result it already read instead of hitting the RAW twice.
                preloaded_focus_result = yolo_item.get('preloaded_focus_result')
            
                # V4.1/V4.2: 无鸟或低置信度先标记为拒绝；是否早期退出由详情元数据设置决定。
                # V4.1/V4.2: Mark no-bird/low-confidence photos as rejected first;
                # detail-metadata settings decide whether the processor can exit early.
                confidence_threshold = self.settings.ai_confidence / 100.0
                # V4.6: 救回照片已经过两因子核验(YOLO候选+鸟种分类器)，豁免二次
                # 置信度门槛——否则弱候选救回(conf≈0.3)会被默认0.5阈值再杀一遍。
                # V4.6: Rescued photos passed two-factor verification (YOLO
                # candidate + species classifier); exempt them from this gate,
                # otherwise the default 0.5 threshold would re-kill weak rescues.
                rejected_by_detection = not detected or (
                    detected and not rescued and confidence < confidence_threshold)
                needs_expensive_rejected_detail = (
                    detail_metadata_for_rejected
                    and detected
                )
                if rejected_by_detection and not needs_expensive_rejected_detail:
                    photo_time_ms = (time.time() - photo_start_time) * 1000 + yolo_ms
                
                    if not detected:
                        rating_value = -1
                        reason = self.i18n.t("logs.reject_no_bird")
                    else:
                        rating_value = 0
                        # V4.2: Show actual confidence and threshold
                        reason = self.i18n.t("logs.quality_low_confidence", confidence=confidence, threshold=confidence_threshold)
                    # 评分说明（题注）：无鸟 / 不确定是鸟。此前硬编码「{n}星 | 原因」，
                    # 英文界面也写中文「星」，无鸟照片还写成「-1星」。
                    # Rating caption for the early exit; the old hard-coded
                    # "{n}星 | reason" leaked Chinese into English UIs.
                    early_caption = build_caption(CaptionFacts(
                        rating=rating_value,
                        outcome="no_bird" if not detected else "low_confidence",
                        confidence=confidence if detected else None,
                        confidence_threshold=confidence_threshold,
                        iso=prefetched_iso_value,
                    ), self.i18n.t)
                
                    # 简化日志
                    self._log_photo_result_simple(i, total_files, filename, rating_value, reason, photo_time_ms, False, False, None)
                
                    # 记录统计
                    self._update_stats(rating_value, False, False)
                
                    # 记录评分（用于文件移动）- V4.0.4: 使用 original_prefix 确保匹配 NEF
                    self.file_ratings[original_prefix] = rating_value

                    # 路径字段与评分说明一并写库，浏览器「选片备注」与 Lightroom 题注一致
                    # Store the caption with the path fields so the browser note matches LR
                    if self.report_db:
                        self.report_db.update_photo(
                            original_prefix,
                            {**(path_update_data or {}), 'caption': early_caption, 'overall_score': None})

                    if detail_metadata_for_rejected and self.report_db:
                        rejected_detail = {
                            'filename': original_prefix,
                            'has_bird': 1 if detected else 0,
                            'confidence': confidence,
                            'rating': rating_value,
                        }
                        rejected_detail.update(
                            read_detail_exif_safe(yolo_item, prefetched_exif)
                        )
                        rejected_detail.update(
                            calculate_rejected_quality_detail(
                                filepath, yolo_item.get('decoded_image'))
                        )
                        # 评分说明最后写：EXIF 读回的 caption（照片原有题注，通常为空）
                        # 会把它覆盖成 None——此前无鸟照片的选片备注因此一直是空的。
                        # Set the caption last: the EXIF read returns the photo's own
                        # (usually empty) caption, which used to overwrite it with None.
                        rejected_detail['caption'] = early_caption
                        self.report_db.insert_photo(rejected_detail)
                
                    # 写入简化 EXIF
                    if original_prefix in raw_dict:
                        raw_extension = raw_dict[original_prefix]
                        target_file_path = os.path.join(self.dir_path, original_prefix + raw_extension)
                        if os.path.exists(target_file_path):
                            queue_metadata({
                                'file': target_file_path,
                                'rating': 0 if rating_value >= 0 else 0,  # -1星也写0
                                'pick': -1 if rating_value == -1 else 0,
                                'sharpness': None,
                                'nima_score': None,
                                'label': None,
                                'focus_status': None,
                                'caption': early_caption,
                            })
                
                    mark_resume_completed(original_prefix)
                    self._perf_record_photo(photo_time_ms, photo_stage_ms, early_exit=True)

                    # 即使置信度不足，只要检测到鸟就生成 crop_debug 供浏览预览
                    # (yolo_debug_path 已由 ai_model.py 写入 DB，crop_debug 同步生成保持一致)
                    should_build_debug = bool(self.callbacks.crop_preview or self.settings.save_crop)
                    if detected and should_build_debug and bird_bbox is not None and img_dims is not None:
                        try:
                            _orig = yolo_item.get('decoded_image')
                            if _orig is not None:
                                _h, _w = _orig.shape[:2]
                                _sw, _sh = img_dims
                                _sx, _sy = _w / _sw, _h / _sh
                                _bx, _by, _bw, _bh = bird_bbox
                                _ox = int(max(0, _bx * _sx))
                                _oy = int(max(0, _by * _sy))
                                _ow = int(min(_bw * _sx, _w - _ox))
                                _oh = int(min(_bh * _sy, _h - _oy))
                                _crop = _orig[_oy:_oy + _oh, _ox:_ox + _ow]
                                if _crop.size > 0:
                                    debug_img = self._save_debug_crop(
                                        filename,
                                        _crop,
                                        write_file=self.settings.save_crop,
                                    )
                                    if debug_img is not None and self.callbacks.crop_preview:
                                        self.callbacks.crop_preview(debug_img, None)
                        except Exception:
                            pass

                    continue  # 跳过后续所有检测
            
                # Phase 2（关键点）与 Phase 3（TOPIQ）已在推理线程预先算好
                # （见 analyze_photo）：主线程只做解包，GPU 推理不再卡在关键路径上。
                # Phase 2 (keypoints) and Phase 3 (TOPIQ) are precomputed on the
                # inference thread; here we only unpack them.
                # 全尺寸解码帧在主线程已无用途：早期退出的详情/预览分支都在上面 continue 了，
                # 这里立刻摘掉，避免它活过本轮 tail。不能再提前——上面的早期拒绝详情与
                # crop_debug 都还要用这张帧（缺了它会重新解码一次，单张 200-400ms）。
                # 额度不在这里归还：continue 分支会跳过这里，归还点统一放在循环开头。
                # The decoded full-size frame is no longer needed here; the early-exit branches
                # above already returned via continue. It cannot be dropped earlier — the
                # rejected-detail and crop_debug paths above still use it (a missing frame
                # costs another 200-400ms decode). The budget is released at the loop head
                # instead, because the continue branches skip this line.
                yolo_item.pop('decoded_image', None)

                # Phase 2 派生量（关键点可见性 / 头部区域）
                all_keypoints_hidden = yolo_item.get('all_keypoints_hidden', False)
                both_eyes_hidden = yolo_item.get('both_eyes_hidden', False)
                best_eye_visibility = yolo_item.get('best_eye_visibility', 0.0)
                head_sharpness = yolo_item.get('head_sharpness', 0.0)
                flight_future = yolo_item.get('flight_future')
                has_visible_eye = yolo_item.get('has_visible_eye', False)
                has_visible_beak = yolo_item.get('has_visible_beak', False)
                left_eye_vis = yolo_item.get('left_eye_vis', 0.0)
                right_eye_vis = yolo_item.get('right_eye_vis', 0.0)
                beak_vis = yolo_item.get('beak_vis', 0.0)

                # V3.9: 头部区域信息（用于对焦验证）
                head_center_orig = yolo_item.get('head_center_orig')
                head_radius_val = yolo_item.get('head_radius_val')

                # V3.9.4: 原图尺寸和裁剪偏移（用于对焦点坐标转换）
                w_orig = yolo_item.get('w_orig')
                h_orig = yolo_item.get('h_orig')
                x_orig = yolo_item.get('x_orig', 0)
                y_orig = yolo_item.get('y_orig', 0)

                # 裁剪/掩码缓存与 Phase 3 的 TOPIQ 分数
                bird_crop_bgr = yolo_item.get('bird_crop_bgr')
                birdid_crop_bgr = yolo_item.get('birdid_crop_bgr')
                bird_crop_mask = yolo_item.get('bird_crop_mask')
                bird_mask_orig = yolo_item.get('bird_mask_orig')
                topiq = yolo_item.get('topiq')

                # Phase 4: V3.4 飞版检测（在鸟的裁剪区域上执行）
                is_flying = False
                flight_confidence = 0.0
                flight_stage_start = time.time()
                if flight_future is not None:
                    try:
                        flight_result = flight_future.result()
                        is_flying = flight_result.is_flying
                        flight_confidence = flight_result.confidence
                    except Exception as e:
                        self._log(self.i18n.t("logs.flight_error", error=e), "warning")
                elif use_flight and detected and bird_crop_bgr is not None and bird_crop_bgr.size > 0:
                    try:
                        flight_result = flight_detector.detect(bird_crop_bgr)
                        is_flying = flight_result.is_flying
                        flight_confidence = flight_result.confidence
                        # DEBUG: 输出飞版检测结果
                        # self._log(f"  🦅 飞版检测: is_flying={is_flying}, conf={flight_confidence:.2f}")
                    except Exception as e:
                        self._log(self.i18n.t("logs.flight_error", error=e), "warning")
                if flight_future is not None or (use_flight and detected and bird_crop_bgr is not None and bird_crop_bgr.size > 0):
                    add_photo_stage('flight', (time.time() - flight_stage_start) * 1000)
            
                # Phase 5: V3.8 曝光检测（在鸟的裁剪区域上执行）
                is_overexposed = False
                is_underexposed = False
                if self.settings.detect_exposure and detected and bird_crop_bgr is not None and bird_crop_bgr.size > 0:
                    exposure_start = time.time()
                    try:
                        exposure_detector = get_exposure_detector()
                        exposure_result = exposure_detector.detect(
                            bird_crop_bgr, 
                            threshold=self.settings.exposure_threshold
                        )
                        is_overexposed = exposure_result.is_overexposed
                        is_underexposed = exposure_result.is_underexposed
                    except Exception as e:
                        pass  # 曝光检测失败不影响处理
                    add_photo_stage('exposure', (time.time() - exposure_start) * 1000)
            
                # V4.3: ISO 锐度归一化 - 高 ISO 噪点会虚高锐度值，需要补偿
                # 从 RAW 或 JPEG 读取 ISO 值并计算归一化系数
                iso_start = time.time()
                iso_value = prefetched_iso_value if exif_prefetched else None
                iso_sharpness_factor = 1.0
            
                # 未命中预取时回退为同步读取
                if not exif_prefetched:
                    # 优先从 RAW 文件读取 ISO（更可靠）
                    if raw_path and os.path.exists(raw_path):
                        iso_value = read_iso_safe(raw_path)
                
                    # 如果 RAW 没有 ISO，尝试从 JPEG 读取
                    if iso_value is None:
                        iso_value = read_iso_safe(filepath)
            
                # 计算归一化系数（ISO 800 及以下为 1.0，之后每翻倍扣 5%）
                iso_sharpness_factor = self._get_iso_sharpness_factor(iso_value)
            
                # 应用 ISO 归一化到锐度
                normalized_sharpness = head_sharpness * iso_sharpness_factor
                add_photo_stage('iso', (time.time() - iso_start) * 1000)
            
                # V4.0 优化: 先计算初步评分（不考虑对焦），只对 1 星以上做对焦检测
                # 这样 0 星和 -1 星照片不需要调用 exiftool，节省大量时间
                # V4.3: 使用 ISO 归一化后的锐度进行评分
                prelim_start = time.time()
                preliminary_result = self.rating_engine.calculate(
                    detected=detected,
                    confidence=confidence,
                    sharpness=normalized_sharpness,   # V4.3: 使用 ISO 归一化后的锐度
                    topiq=topiq,                # V4.0: 原始美学（飞鸟加成在引擎内）
                    all_keypoints_hidden=all_keypoints_hidden,
                    best_eye_visibility=best_eye_visibility,
                    is_overexposed=is_overexposed,
                    is_underexposed=is_underexposed,
                    focus_sharpness_weight=1.0,  # 初步评分不考虑对焦
                    focus_topiq_weight=1.0,
                    is_flying=False,             # 初步评分不考虑飞鸟加成
                )
                add_photo_stage('rating_pre', (time.time() - prelim_start) * 1000)
            
                # Phase 6: V4.0 对焦点验证
                # 4 层检测返回两个权重: 锐度权重 + 美学权重
                focus_start = time.time()
                focus_sharpness_weight = 1.0  # 默认无影响
                _focus_arbitrated = False  # 是否经鸟头锐度仲裁升为合焦（题注要说明）
                focus_topiq_weight = 1.0      # 默认无影响
                focus_x, focus_y = None, None
                focus_result = preloaded_focus_result  # 复用预读结果
                focus_data_available = focus_result is not None  # V3.9.3: 标记是否有对焦点数据
                if focus_data_available:
                    focus_x, focus_y = focus_result.x, focus_result.y
            
                # 对焦点坐标获取：默认只对潜在 1 星及以上样本补读；详情元数据开启时也服务低置信度样本。
                # Focus-point lookup: by default only for potential 1-star+ photos;
                # when detail metadata is enabled, also serve low-confidence samples.
                should_read_focus_for_detail = (
                    detail_metadata_for_rejected
                    and rejected_by_detection
                )
                # 是否做对焦检查：V1 预评分 ≥1★，或（V2）能进排名——详见
                # core.rating_quota.needs_focus_check / see its docstring
                needs_focus_check = needs_focus_check_v2(
                    preliminary_result.rating,
                    v2_enabled,
                    PhotoMetricsV2(
                        key=original_prefix,
                        detected=bool(detected),
                        confidence=confidence,
                        norm_sharpness=normalized_sharpness,
                        topiq=topiq,
                        best_eye=best_eye_visibility,
                        beak_vis=beak_vis,
                    ) if detected else None,
                    min_confidence=confidence_threshold,
                )
                needs_focus_check = needs_focus_check or should_read_focus_for_detail
                if (
                    needs_focus_check
                    and detected
                    and bird_bbox is not None
                    and img_dims is not None
                ):
                    # 只在未预读到结果时再尝试一次
                    if not focus_data_available and can_read_focus_raw:
                        pre_focus_start = time.time()
                        try:
                            focus_result = read_focus_result_safe(raw_path)
                            if focus_result is not None:
                                focus_data_available = True
                                focus_x, focus_y = focus_result.x, focus_result.y
                        except Exception:
                            pass  # 对焦检测失败不影响处理
                        add_photo_stage('focus_prefetch', (time.time() - pre_focus_start) * 1000)
            
                # V4.0: 对焦权重计算（通常仅 1 星以上；详情元数据可扩展到低置信度样本）
                # V4.0: Focus weighting, normally for 1-star+ photos; detail metadata
                # can extend it to low-confidence samples.
                if needs_focus_check:
                    if focus_data_available and focus_result is not None:
                        # V3.9.4 修复：使用原图尺寸而非 resize 后的 img_dims
                        # 如果 w_orig/h_orig 为 None，使用 img_dims 作为后备
                        if w_orig is not None and h_orig is not None:
                            orig_dims = (w_orig, h_orig)
                        else:
                            orig_dims = img_dims
                    
                        # V3.9.3: 修复 BBox 坐标系不匹配 bug
                        if img_dims is not None and bird_bbox is not None:
                            scale_x = orig_dims[0] / img_dims[0]
                            scale_y = orig_dims[1] / img_dims[1]
                            bx, by, bw, bh = bird_bbox
                            bird_bbox_orig = (
                                int(bx * scale_x),
                                int(by * scale_y),
                                int(bw * scale_x),
                                int(bh * scale_y)
                            )
                        else:
                            bird_bbox_orig = bird_bbox
                    
                        # V4.0: 返回元组 (锐度权重, 美学权重)
                        focus_sharpness_weight, focus_topiq_weight = verify_focus_in_bbox(
                            focus_result, 
                            bird_bbox_orig,
                            orig_dims,
                            seg_mask=bird_mask_orig,
                            head_center=head_center_orig,
                            head_radius=head_radius_val,
                        )
                    elif raw_ext is not None:
                        # V3.9.3: 支持对焦检测的 RAW 文件但无法获取对焦点数据
                        if raw_ext.lower() in focus_supported_raw_exts and raw_path is not None:
                            # 手动对焦不扣分，自动对焦却没有对焦点则轻微扣分。
                            # No penalty for manual focus; a mild one when autofocus left no point.
                            try:
                                focus_sharpness_weight, focus_topiq_weight = (
                                    weights_without_focus_point(get_focus_detector(), raw_path))
                            except Exception as e:
                                self._log(f"  ⚠️ Focus: FocusMode read failed: {e}", "warning")
                                focus_sharpness_weight, focus_topiq_weight = 0.7, 0.9
                    # V4.7(issue#107): 锐度仲裁——BAD/WORST(权重<0.9)且鸟头实测锐度
                    # 达标(≥用户阈值,与评星硬门槛同源)时升为GOOD(0.9/1.0)。
                    # 像素证据优先于EXIF对焦点元数据;真糊照片锐度不达标维持原判。
                    # V4.7 (issue #107): sharpness arbitration — when the verdict
                    # is BAD/WORST (weight < 0.9) and the measured head sharpness
                    # meets the user threshold (same source as the rating hard
                    # gate), upgrade to GOOD (0.9/1.0). Pixel evidence beats EXIF
                    # focus-point metadata; truly-blurred shots keep the verdict.
                    _orig_focus_w = focus_sharpness_weight
                    # V2 用固定门槛（与技能滑块解耦，见配置 v2_focus_arbitration_sharpness，默认 rating_quota.FOCUS_ARBITRATION_SHARPNESS），
                    # V1 沿用用户锐度门槛 / V2 uses a fixed threshold, V1 keeps the user's
                    _arb_thr = (float(self.config.v2_focus_arbitration_sharpness) if v2_enabled
                                else float(self.settings.sharpness_threshold))
                    (focus_sharpness_weight, focus_topiq_weight), _focus_arbitrated = arbitrate_focus_weights(
                        (focus_sharpness_weight, focus_topiq_weight),
                        normalized_sharpness,
                        _arb_thr,
                    )
                    if _focus_arbitrated:
                        self._log(self.i18n.t(
                            "logs.focus_arbitrated",
                            orig=_orig_focus_w,
                            sharp=normalized_sharpness,
                            thr=_arb_thr,
                        ))
                add_photo_stage('focus', (time.time() - focus_start) * 1000)
            
                # V4.0: 最终评分计算（传入对焦权重和飞鸟状态）
                # 注意: 现在总是重新计算，因为需要传入 is_flying 参数
                # V4.3: 使用 ISO 归一化后的锐度
                rating_final_start = time.time()
                rating_result = self.rating_engine.calculate(
                    detected=detected,
                    confidence=confidence,
                    sharpness=normalized_sharpness,  # V4.3: 使用 ISO 归一化后的锐度
                    topiq=topiq,              # V4.0: 使用原始美学，权重在引擎内应用
                    all_keypoints_hidden=all_keypoints_hidden,
                    best_eye_visibility=best_eye_visibility,
                    is_overexposed=is_overexposed,
                    is_underexposed=is_underexposed,
                    focus_sharpness_weight=focus_sharpness_weight,  # V4.0: 锐度权重
                    focus_topiq_weight=focus_topiq_weight,          # V4.0: 美学权重
                    is_flying=is_flying,                            # V4.0: 飞鸟乘法加成
                )
                add_photo_stage('rating_final', (time.time() - rating_final_start) * 1000)
            
                rating_value = rating_result.rating
                pick = rating_result.pick
                reason = rating_result.reason
            
                # V4.0: 根据 focus_sharpness_weight 计算对焦状态文本
                # 只有检测到鸟才设置对焦状态，避免无鸟照片也写入
                focus_status = None
                focus_status_en = None  # English version for debug image
                if detected:  # Only calculate focus status if bird detected
                    if focus_sharpness_weight > 1.0:
                        focus_status = "BEST"
                        focus_status_en = "BEST"
                    elif focus_sharpness_weight >= 0.9:
                        focus_status = "GOOD"
                        focus_status_en = "GOOD"
                    elif focus_sharpness_weight >= 0.7:
                        focus_status = "BAD"
                        focus_status_en = "BAD"
                    elif focus_sharpness_weight < 0.7:
                        focus_status = "WORST"
                        focus_status_en = "WORST"
            
                # V3.9: 生成调试可视化图（仅对有鸟的照片）
                # V4.6(rating-v2): 判定是否进入 V2 排序池(过全部硬门槛)。
                # 前置到 debug 预览/日志之前:池内照片星级待收尾统一分配,
                # 过程中预览与日志不显示星级,只显示指标/飞鸟/对焦。
                # V4.6 (rating-v2): pool-membership check, moved before the debug
                # preview/log — pool photos get stars in the post-pass, so the
                # live preview/log show metrics/flight/focus instead of stars.
                v2_in_pool = False
                _v2_gate = None  # V2 硬门槛结果（None = 进入排序池或未启用 V2）
                if v2_enabled and detected:
                    _v2_exposure = is_overexposed or is_underexposed
                    _v2_metrics = PhotoMetricsV2(
                        key=original_prefix,
                        detected=True,
                        confidence=confidence,
                        norm_sharpness=normalized_sharpness,
                        topiq=topiq,
                        best_eye=best_eye_visibility,
                        beak_vis=beak_vis,
                        is_flying=is_flying,
                        focus_status=focus_status or "",
                        has_exposure_issue=_v2_exposure,
                        burst_id=self.burst_map.get(filepath) if self.burst_map else None,
                    )
                    _v2_gate = gate_photo_v2(_v2_metrics, min_confidence=confidence_threshold)
                    if _v2_gate is None:
                        v2_in_pool = True
                        v2_pending[original_prefix] = {
                            'metrics': _v2_metrics,
                            'items': [],
                            'v1_rating': rating_value,
                            'is_flying': is_flying,
                            'has_exposure_issue': _v2_exposure,
                            'is_focus_precise': focus_sharpness_weight > 1.0,
                            'target_file': None,
                            'adj_sharpness': None,
                            'adj_topiq': None,
                        }
                    else:
                        # V2 硬门槛淘汰：星级与原因以 V2 门槛为准。此前沿用 V1 引擎的
                        # 原因和阈值（如「锐度太低(99<520)」），而 V2 实际下限是 100。
                        # Gated by V2: use V2's rating and reason; the V1 engine's
                        # reason quoted V1 thresholds that V2 does not use.
                        rating_value = _v2_gate.rating
                        reason = self.i18n.t(_v2_gate.reason_key, **_v2_gate.reason_args)
                        v2_gated[original_prefix] = {
                            'metrics': _v2_metrics,
                            'items': [],
                            'rating': rating_value,
                            'is_flying': is_flying,
                            'has_exposure_issue': _v2_exposure,
                            'is_focus_precise': False,
                            'caption_facts': None,
                        }

                should_build_debug = bool(self.callbacks.crop_preview or self.settings.save_crop)
                if detected and should_build_debug and bird_crop_bgr is not None:
                    # 计算裁剪区域内的坐标
                    head_center_crop = None
                    if head_center_orig is not None:
                        # 转换到裁剪区域坐标
                        head_center_crop = (head_center_orig[0] - x_orig, head_center_orig[1] - y_orig)
                
                    focus_point_crop = None
                    if focus_x is not None and focus_y is not None:
                        # V3.9.4: 对焦点从归一化坐标转换为裁剪区域坐标
                        # 使用 w_orig, h_orig（优先）或 bird_crop_bgr 尺寸 + 偏移（后备）
                        img_w_for_focus = w_orig
                        img_h_for_focus = h_orig
                    
                        # 如果原图尺寸未知，尝试从裁剪图推算（不太准确但总比没有好）
                        if img_w_for_focus is None or img_h_for_focus is None:
                            if img_dims is not None:
                                # 使用 YOLO resize 的尺寸 + 缩放比例
                                w_resized, h_resized = img_dims
                                if bird_crop_bgr is not None:
                                    ch, cw = bird_crop_bgr.shape[:2]
                                    # 估算原图尺寸（使用 bbox 比例）
                                    if bird_bbox is not None:
                                        bx, by, bw, bh = bird_bbox
                                        scale_x = cw / bw if bw > 0 else 1
                                        scale_y = ch / bh if bh > 0 else 1
                                        img_w_for_focus = int(w_resized * scale_x)
                                        img_h_for_focus = int(h_resized * scale_y)
                    
                        if img_w_for_focus is not None and img_h_for_focus is not None:
                            fx_px = int(focus_x * img_w_for_focus) - x_orig
                            fy_px = int(focus_y * img_h_for_focus) - y_orig
                            focus_point_crop = (fx_px, fy_px)
                
                    debug_start = time.time()
                    try:
                        debug_img = self._save_debug_crop(
                            filename,
                            bird_crop_bgr,
                            bird_crop_mask if 'bird_crop_mask' in dir() else None,
                            head_center_crop,
                            head_radius_val,
                            focus_point_crop,
                            focus_status_en,  # 使用英文标签
                            write_file=self.settings.save_crop,
                        )
                        # V4.2: 发送裁剪预览到 UI（同时传对焦状态供 dock 显示）
                        if debug_img is not None and self.callbacks.crop_preview:
                            self.callbacks.crop_preview(debug_img, focus_status_en, None if v2_in_pool else rating_value)
                    except Exception as e:
                        print(f"  ⚠️ debug_crop 保存失败 [{filename}]: {e}")  # 调试图生成失败不影响主流程
                    add_photo_stage('debug_viz', (time.time() - debug_start) * 1000)
            
                # 计算真正总耗时并输出简化日志
                photo_time_ms = (time.time() - photo_start_time) * 1000 + yolo_ms
                has_exposure_issue = is_overexposed or is_underexposed
                if v2_in_pool:
                    # V4.6(rating-v2): 池内照片星级待定,日志只报指标/飞鸟/对焦
                    # V4.6 (rating-v2): pool photos log metrics only; stars come later
                    pending_reason = self.i18n.t(
                        "logs.pending_metrics",
                        sharp=f"{normalized_sharpness:.0f}",
                        nima=(f"{topiq:.1f}" if topiq is not None else "-"))
                    self._log_photo_result_simple(i, total_files, filename, None, pending_reason, photo_time_ms, is_flying, has_exposure_issue, focus_status)
                else:
                    self._log_photo_result_simple(i, total_files, filename, rating_value, reason, photo_time_ms, is_flying, has_exposure_issue, focus_status)

                # 记录统计（V4.2: 添加精焦判定）
                is_focus_precise = focus_sharpness_weight > 1.0 if 'focus_sharpness_weight' in dir() else False

                if not v2_in_pool:
                    self._update_stats(rating_value, is_flying, has_exposure_issue, is_focus_precise)
            
                # V3.4: 确定要处理的目标文件（RAW 优先，没有则用 JPEG）
                target_file_path = None
                target_extension = None
            
                # V4.0: 标签、对焦状态、详细评分说明（RAW 与纯 JPEG 共用，纯 JPEG 也写入 EXIF 题注/星级）
                # V4.3.0: 色标文字跟随界面语言写入 xmp:Label。
                # Lightroom 色标按「当前色标集的本地化名称」精确匹配文字：跨语言
                # 文字对不上会显示为白框，故按 i18n 语言写对应颜色名，语言包缺
                # key 时回退英文（详见 compute_xmp_label docstring）。
                # V4.6(Paul P2/B+): 蓝=飞鸟 > 绿=精焦(BEST) > 红=脱焦(BAD/WORST),
                # GOOD 无标签。
                # V4.3.0: Localize the xmp:Label text by UI language (LR matches
                # labels by localized string; fallback to English on missing keys).
                # V4.6 (Paul P2/B+): Blue=flying > Green=BEST > Red=BAD/WORST;
                # GOOD gets no label.
                label = compute_xmp_label(is_flying, focus_status, self.i18n.t)
            
                # V4.6: adj 值统一用 ISO 归一化后的锐度(评星实际输入口径)，写入
                # Lightroom 的城市/省份字段供排序。
                # V4.6: adjusted values use the ISO-normalized sharpness (the
                # actual rating input); written to LR City/State for sorting.
                adj_sharpness = normalized_sharpness * focus_sharpness_weight if normalized_sharpness else 0
                if is_flying and head_sharpness:
                    adj_sharpness = adj_sharpness * 1.2
                adj_topiq_val = 0.0
                if topiq:
                    adj_topiq_val = topiq * focus_topiq_weight
                    if is_flying:
                        adj_topiq_val = adj_topiq_val * 1.1

                # 评分说明（题注，同时存 DB 供浏览器「选片备注」显示），见 core/rating_caption.py。
                # 排序池照片的名次此刻未知，先生成临时版本，V2 收尾定星后用同一份事实重写。
                # Rating caption (also the browser's culling note). Pool photos are
                # rewritten after the V2 post-pass, when their rank is known.
                caption_facts = CaptionFacts(
                    rating=rating_value,
                    outcome=(outcome_from_reason_key(_v2_gate.reason_key) if _v2_gate is not None
                             else ("v1" if detected else "no_bird")),
                    v1_reason=reason,
                    confidence=confidence if detected else None,
                    confidence_threshold=confidence_threshold,
                    head_sharp=head_sharpness if detected else None,
                    norm_sharpness=normalized_sharpness if detected else None,
                    sharp_gate=V2_MIN_SHARPNESS,
                    topiq=topiq,
                    topiq_gate=V2_MIN_TOPIQ,
                    best_eye=best_eye_visibility if detected else None,
                    focus_status=focus_status,
                    focus_weight=focus_sharpness_weight,
                    focus_arbitrated=_focus_arbitrated,
                    is_flying=is_flying,
                    over_exposed=is_overexposed,
                    under_exposed=is_underexposed,
                    iso=iso_value,
                )
                caption = build_caption(caption_facts, self.i18n.t)
                self._caption_facts[original_prefix] = caption_facts
                if v2_in_pool:
                    v2_pending[original_prefix]['caption_facts'] = caption_facts
                elif original_prefix in v2_gated:
                    v2_gated[original_prefix]['caption_facts'] = caption_facts
                    v2_gated[original_prefix]['is_focus_precise'] = is_focus_precise
            
                if original_prefix in raw_dict:
                    # 有对应的 RAW 文件
                    raw_extension = raw_dict[original_prefix]
                    target_file_path = os.path.join(self.dir_path, original_prefix + raw_extension)
                    target_extension = raw_extension
                
                    if os.path.exists(target_file_path):
                        birdid_title_targets = [target_file_path]
                        queue_star_metadata({
                            'file': target_file_path,
                            'rating': rating_value if rating_value >= 0 else 0,
                            'pick': pick,
                            'sharpness': adj_sharpness,
                            'nima_score': adj_topiq_val,
                            'label': label,
                            'focus_status': focus_status,
                            'caption': caption,
                        }, original_prefix, v2_in_pool)
                        # RAW+JPEG 时也写入当前 JPEG，便于单独查看 JPEG 时也有星级/题注（DNG/ARW/NEF 等同理）
                        # V4.0.5: 跳过临时预览文件，避免无用写入。
                        # V4.7 修复: V4.1.0 起 RAW 转换的预览存 .superpicky/cache/
                        # 且不带 tmp_ 前缀，仅查 basename 的旧判断全部漏网——每张
                        # RAW 照片的星级+题注都被完整写进缓存预览 JPG 本体
                        # (实测 ~190ms/张,474 张批次纯浪费 ~90s,是 exif_flush
                        # 占大头的真正元凶)。补上缓存路径检查,与上文
                        # is_temp_preview_path 同判据。
                        # V4.7 fix: since V4.1.0 converted-RAW previews live in
                        # .superpicky/cache/ WITHOUT the tmp_ prefix, so the
                        # basename-only check missed them all — every RAW photo's
                        # star+caption was fully written into the cached preview
                        # JPG body (~190ms each, ~90s wasted per 474-photo batch;
                        # the real culprit behind exif_flush dominance). Add the
                        # cache-path check, same criterion as is_temp_preview_path.
                        filepath_basename = os.path.basename(filepath)
                        is_temp_file = (
                            filepath_basename.startswith(('tmp_', 'tmp.'))
                            or '.superpicky/cache' in normalize_path_for_match(filepath)
                        )
                        if target_file_path != filepath and os.path.exists(filepath) and not is_temp_file:
                            birdid_title_targets.append(filepath)
                            queue_star_metadata({
                                'file': filepath,
                                'rating': rating_value if rating_value >= 0 else 0,
                                'pick': pick,
                                'sharpness': adj_sharpness,
                                'nima_score': adj_topiq_val,
                                'label': label,
                                'focus_status': focus_status,
                                'caption': caption,
                            }, original_prefix, v2_in_pool)
                    
                        # BirdID 异步提交（2星及以上）
                        # V4.6(rating-v2/T3): 识鸟门控从「星级≥2」改为硬门槛+锐度粗筛。
                        # V2 定星延后到批处理末尾,循环中不再有即时星级可依赖;
                        # 粗筛挡掉明显进不了 2★ 的样本,控制识鸟任务量(约+25%)。
                        # V4.6 (rating-v2/T3): gate BirdID on hard gates + a coarse
                        # sharpness screen instead of "rating >= 2" — V2 assigns
                        # stars in the post-pass, so no instant rating exists here.
                        # 记录有鸟照片的标题写入目标：未送识鸟的帧也可能在连拍统一时继承鸟种
                        # Record title targets for every photo with a bird: frames not sent to
                        # Bird ID may still inherit their burst's species during unification.
                        if detected:
                            species_title_targets.setdefault(original_prefix, list(birdid_title_targets))
                            bird_prefixes.add(original_prefix)
                        _has_locked_sp = apply_locked_species(
                            original_prefix,
                            birdid_title_targets,
                            os.path.basename(target_file_path),
                        )
                        if not _has_locked_sp and self.settings.auto_identify and (
                            rating_value >= 2 or (
                                detected
                                and confidence >= 0.5
                                and not all_keypoints_hidden
                                and normalized_sharpness >= 250
                            )
                        ):
                            _birdid_crop_pil = None
                            if birdid_crop_bgr is not None:
                                try:
                                    from PIL import Image as _PILImage
                                    import cv2 as _cv2_birdid
                                    _birdid_crop_pil = _PILImage.fromarray(
                                        _cv2_birdid.cvtColor(birdid_crop_bgr, _cv2_birdid.COLOR_BGR2RGB)
                                    )
                                except Exception:
                                    pass
                            submit_birdid_task(
                                original_prefix,
                                filepath,
                                birdid_title_targets,
                                os.path.basename(target_file_path),
                                _birdid_crop_pil,
                            )
                else:
                    # V3.4: 纯 JPEG 文件（没有对应 RAW）
                    target_file_path = filepath
                    target_extension = os.path.splitext(filename)[1]
                
                    if os.path.exists(target_file_path):
                        queue_star_metadata({
                            'file': target_file_path,
                            'rating': rating_value if rating_value >= 0 else 0,
                            'pick': pick,
                            'sharpness': adj_sharpness,
                            'nima_score': adj_topiq_val,
                            'label': label,
                            'focus_status': focus_status,
                            'caption': caption,
                        }, original_prefix, v2_in_pool)
                        # BirdID 异步提交（2星及以上）
                        # V4.6(rating-v2/T3): 识鸟门控从「星级≥2」改为硬门槛+锐度粗筛。
                        # V2 定星延后到批处理末尾,循环中不再有即时星级可依赖;
                        # 粗筛挡掉明显进不了 2★ 的样本,控制识鸟任务量(约+25%)。
                        # V4.6 (rating-v2/T3): gate BirdID on hard gates + a coarse
                        # sharpness screen instead of "rating >= 2" — V2 assigns
                        # stars in the post-pass, so no instant rating exists here.
                        # 记录有鸟照片的标题写入目标：未送识鸟的帧也可能在连拍统一时继承鸟种
                        # Record title targets for every photo with a bird: frames not sent to
                        # Bird ID may still inherit their burst's species during unification.
                        if detected:
                            species_title_targets.setdefault(original_prefix, [target_file_path])
                            bird_prefixes.add(original_prefix)
                        _has_locked_sp = apply_locked_species(
                            original_prefix,
                            [target_file_path],
                            os.path.basename(target_file_path),
                        )
                        if not _has_locked_sp and self.settings.auto_identify and (
                            rating_value >= 2 or (
                                detected
                                and confidence >= 0.5
                                and not all_keypoints_hidden
                                and normalized_sharpness >= 250
                            )
                        ):
                            _birdid_crop_pil = None
                            if birdid_crop_bgr is not None:
                                try:
                                    from PIL import Image as _PILImage
                                    import cv2 as _cv2_birdid
                                    _birdid_crop_pil = _PILImage.fromarray(
                                        _cv2_birdid.cvtColor(birdid_crop_bgr, _cv2_birdid.COLOR_BGR2RGB)
                                    )
                                except Exception:
                                    pass
                            submit_birdid_task(
                                original_prefix,
                                filepath,
                                [target_file_path],
                                os.path.basename(target_file_path),
                                _birdid_crop_pil,
                            )

                # V3.4: 以下操作对 RAW 和纯 JPEG 都执行
                if target_file_path and os.path.exists(target_file_path):
                    # V4.1: 计算调整后锐度（用于 CSV，保证重新评星一致性）
                    adj_sharpness_csv = normalized_sharpness * focus_sharpness_weight if normalized_sharpness else 0
                    if is_flying and head_sharpness:
                        adj_sharpness_csv = adj_sharpness_csv * 1.2
                    adj_topiq_csv = topiq * focus_topiq_weight if topiq else None
                    if is_flying and adj_topiq_csv:
                        adj_topiq_csv = adj_topiq_csv * 1.1
                
                    # 更新 CSV 中的关键点数据（V4.1: 添加 adj_sharpness, adj_topiq）
                    # 注意：必须用 original_prefix（DB 主键），而非 file_prefix（含缓存路径前缀）
                    csv_update_start = time.time()
                    self._update_csv_keypoint_data(
                        original_prefix,
                        head_sharpness,  # V4.1: 原始头部锐度
                        has_visible_eye,
                        has_visible_beak,
                        left_eye_vis,
                        right_eye_vis,
                        beak_vis,
                        topiq,  # V4.1: 原始美学分数
                        rating_value,
                        is_flying,
                        flight_confidence,
                        focus_status,  # V3.9: 对焦状态
                        focus_x,  # V3.9: 对焦点X坐标
                        focus_y,  # V3.9: 对焦点Y坐标
                        adj_sharpness_csv,  # V4.1: 调整后锐度
                        adj_topiq_csv,  # V4.1: 调整后美学
                        prefetched_exif,  # V2: EXIF 元数据
                        caption,  # V4.1: 评分说明
                        path_update_data,  # 合并路径字段，减少一次 DB update
                        bird_head=yolo_item.get('bird_head'),
                    )
                    add_photo_stage('csv_update', (time.time() - csv_update_start) * 1000)
                
                    # V4.6(rating-v2/T3b): 池内照片的 3星收集/评分记录延后到收尾定星;
                    # 此处仅补齐终评所需的目标文件与调整后指标。
                    # V4.6 (rating-v2/T3b): pool photos defer star-3 collection and
                    # rating records to the post-pass; capture finalization inputs here.
                    if v2_in_pool:
                        v2_pending[original_prefix]['target_file'] = target_file_path
                        v2_pending[original_prefix]['adj_sharpness'] = adj_sharpness_csv
                        v2_pending[original_prefix]['adj_topiq'] = adj_topiq_csv
                    else:
                        # 收集3星照片（V4.1: 使用调整后的值）
                        if rating_value == 3 and adj_topiq_csv is not None:
                            self.star_3_photos.append({
                                'file': target_file_path,
                                'nima': adj_topiq_csv,  # V4.1: 调整后美学
                                'sharpness': adj_sharpness_csv  # V4.1: 调整后锐度
                            })

                        # 记录评分（用于文件移动）- V4.0.4: 使用 original_prefix 确保匹配 NEF
                        self.file_ratings[original_prefix] = rating_value
                
                    # V4.0.1: 自动鸟种识别（移至共同路径，对 RAW 和纯 JPG 都执行）
                    # V4.0.5: 纯 JPEG 的识鸟已移到 EXIF 写入前，这里只处理 RAW 的后续操作
                    # 注意：对于 RAW 文件，在上面的分支中已经执行过
                
                else:
                    # 目标文件不存在时仍写入路径字段，确保 DB 记录不丢失
                    # Write path fields even when the target file is missing to keep DB record intact
                    if path_update_data and self.report_db:
                        self.report_db.update_photo(original_prefix, path_update_data)

                self._perf_record_photo(photo_time_ms, photo_stage_ms, early_exit=False)
                mark_resume_completed(original_prefix)
            except ProcessingCancelled:
                raise
            except Exception as e:
                # 单张照片处理异常：记录日志、计入失败统计并跳到下一张，避免拖垮
                # 整个目录剩余照片。不标记 resume 完成——语义见 _handle_photo_failure。
                # Log, count the failure, and move on to the next photo instead of
                # aborting the whole remaining batch. Deliberately NOT marked
                # resume-completed — see _handle_photo_failure for the semantics.
                self._handle_photo_failure(i, filename, original_prefix, e, raw_dict)
                continue
        
        # 循环结束：最后一张的额度在这里归还（前面的 continue 路径已由下一轮开头处理）。
        # End of the loop: release the last photo's budget (continue paths were handled by the
        # head of the following iteration).
        if prev_budget_tag is not None:
            decode_budget.release(prev_budget_tag)
            prev_budget_tag = None
            if decode_gate is not None:
                decode_gate.notify_progress()

        if self._should_stop():
            if metadata_async_enabled and metadata_queue is not None:
                try:
                    metadata_queue.put_nowait(None)
                except Exception:
                    pass
            if birdid_executor is not None:
                try:
                    birdid_executor.shutdown(wait=False, cancel_futures=True)
                except TypeError:
                    birdid_executor.shutdown(wait=False)
                except Exception:
                    pass
            try:
                inference_pool.shutdown(wait=False, cancel_futures=True)
            except TypeError:
                inference_pool.shutdown(wait=False)
            except Exception:
                pass
            raise ProcessingCancelled("Processing cancelled")

        # 收尾开始：进度条此后停在 99%，状态条逐步说明在做什么
        # Post-processing starts: the bar stays at 99%, the banner names each step
        self._status("labels.stage_finalize_birdid")
        # 评分阶段没凑满一批的条目一并留到最后，和同一文件的其他条目合并
        # Items short of a full batch wait too, to merge with others for the same file
        final_metadata = metadata_batch.copy()
        metadata_batch.clear()

        if yolo_prefetch_thread is not None:
            try:
                yolo_prefetch_thread.join(timeout=30)
            except Exception:
                pass
        for decode_thread in decode_threads:
            try:
                decode_thread.join(timeout=30)
            except Exception:
                pass
        if exif_prefetch_thread is not None:
            try:
                exif_prefetch_thread.join(timeout=30)
            except Exception:
                pass
        
        # 回收 BirdID 异步任务：补写标题并更新鸟种映射（用于后续分类目录）
        if birdid_tasks:
            self._log(self.i18n.t("logs.birdid_waiting", count=len(birdid_tasks)))
        collect_birdid_tasks(wait=True)

        # 连拍鸟种统一后一次性写入：同一连拍组取达到阈值、置信度最高帧的鸟种作为整组鸟种，
        # 组内其余有鸟的帧（含低于阈值/未识别）继承；必须在按鸟种分配星级配额之前完成。
        # Unify burst species, then write once: the highest-confidence frame at or
        # above the threshold names the whole burst and every other frame with a
        # bird inherits it. This must run before per-species star quotas.
        if birdid_outcomes:
            burst_of: Dict[str, int] = {}
            if self.settings.detect_burst and self.burst_map:
                for burst_path, group_id in self.burst_map.items():
                    if group_id:
                        burst_of[os.path.splitext(os.path.basename(burst_path))[0]] = group_id
            final_outcomes, unifications = reconcile_burst_species(
                burst_of,
                birdid_outcomes,
                bird_prefixes,
                float(self.settings.birdid_confidence_threshold),
            )
            unified_source: Dict[str, str] = {}
            for record in unifications:
                source = birdid_sources.get(record.winner_prefix, record.winner_prefix)
                for changed_prefix in record.changed:
                    unified_source[changed_prefix] = source
                winner_name = species_display(record.winner.cn_name, record.winner.en_name,
                                              self.i18n.current_lang)
                self._log(self.i18n.t(
                    "logs.burst_species_unified",
                    group=record.group_id,
                    count=len(record.changed),
                    name=winner_name,
                    source=source,
                    confidence=f"{record.winner.confidence:.0f}",
                ), "species")
            for prefix in sorted(final_outcomes):
                write_species(
                    prefix,
                    species_title_targets.get(prefix, []),
                    final_outcomes[prefix],
                    unified_source.get(prefix),
                )
                if prefix in locked_prefixes and self.report_db is not None:
                    try:
                        self.report_db.update_photo(prefix, {"species_locked": 1, "has_bird": 1})
                    except Exception:
                        pass
        
        if birdid_executor is not None:
            try:
                birdid_executor.shutdown(wait=True)
            except Exception:
                pass
        
        try:
            inference_pool.shutdown(wait=True)
        except Exception:
            pass

        # V4.6(rating-v2/T3b): 收尾统一定星——对排序池照片按批内配额分配星级,
        # 回填挂起的 EXIF 条目(rating/caption 首行)、评分记录、统计与 DB。
        # V4.6 (rating-v2/T3b): post-pass star assignment — quota-rank the pool,
        # then back-fill parked EXIF items (rating + caption head line), rating
        # records, stats, and the report DB.
        # 真·断点续跑回填：把中断前已分析并入库的照片指标回填到 v2_pending / v2_gated
        # 与内存状态，让批末 V2 相对评星、XMP 写入和整理覆盖完整批次。
        # True checkpoint resume hydration: restore metrics of pre-stop analyzed
        # photos from report.db so batch-end V2 rating & EXIF writes cover all photos.
        resumed_completed_prefixes = getattr(self, "_resumed_completed_prefixes", None)
        if resumed_completed_prefixes and self.report_db is not None:
            self._hydrate_resumed_photos(
                resumed_completed_prefixes=resumed_completed_prefixes,
                raw_dict=raw_dict,
                v2_enabled=v2_enabled,
                v2_pending=v2_pending,
                v2_gated=v2_gated,
                gate_photo_v2=gate_photo_v2,
                photo_metrics_cls=PhotoMetricsV2,
            )

        if v2_enabled and (v2_pending or v2_gated):
            self._status("labels.stage_rating", count=len(v2_pending))
            # V4.6(rating-v2): 识鸟结果此刻已全部就绪(collect wait=True 在前),
            # 填入 species 后配额将按鸟种分组执行;未识别/未开识鸟为 None(单组)。
            # V4.6 (rating-v2): Bird ID results are all in by now; with species
            # filled the quota runs per species (None = unknown / Bird ID off).
            # 硬门槛淘汰的照片也填鸟种并一起交给定星:它们不参加排名,只供
            # 「鸟种保底」判断某个确认的鸟种是否在 2★ 及以上一张都没有。
            # Gated photos get species too; they are not ranked, only used by
            # the species floor to see whether a confirmed species has no 2★+.
            for prefix, pend in list(v2_pending.items()) + list(v2_gated.items()):
                info = self.file_bird_species.get(prefix)
                if info:
                    pend['metrics'].species = info.get('en_name') or info.get('cn_name')
                    pend['metrics'].species_confirmed = not info.get('low_confidence')
            quota3 = get_quota3_for_skill(self.config.skill_level, self.config)
            quota2 = get_quota2_for_skill(self.config.skill_level, self.config)
            ref_photos = None
            existing_floor_species = None
            if getattr(self, "_incremental_mode", False) and self.report_db is not None:
                if getattr(self, "_historical_v2_ctx", None) is None:
                    self._historical_v2_ctx = load_historical_v2_context(
                        self.report_db,
                        exclude_prefixes=set(v2_pending.keys()) | set(v2_gated.keys()),
                    )
                if self._historical_v2_ctx.reference_photos:
                    ref_photos = self._historical_v2_ctx.reference_photos
                if self._historical_v2_ctx.existing_floor_species:
                    existing_floor_species = self._historical_v2_ctx.existing_floor_species
            v2_results = assign_ratings_v2(
                [p['metrics'] for p in v2_pending.values()]
                + [g['metrics'] for g in v2_gated.values()],
                quota3=quota3,
                quota2=quota2,
                min_confidence=self.settings.ai_confidence / 100.0,
                reference_photos=ref_photos,
                existing_floor_species=existing_floor_species,
                aes_weight=aes_weight,
            )
            v2_changed = 0
            for prefix, pend in v2_pending.items():
                res = v2_results.get(prefix)
                if res is None:
                    continue
                final_rating = res.rating
                if final_rating != pend['v1_rating']:
                    v2_changed += 1
                # 按终评重写整段题注：补上星级、组内名次/张数、本批百分位与评星方式
                # Rewrite the whole caption with the final rating, in-group rank,
                # pool percentiles and the quota rule.
                final_caption = None   # V2 终评后的 caption,用于同步回 DB
                facts = pend.get('caption_facts')
                if facts is not None:
                    ra = res.reason_args or {}
                    facts.rating = final_rating
                    facts.outcome = outcome_from_reason_key(res.reason_key)
                    facts.v1_reason = self.i18n.t(res.reason_key, **ra)
                    facts.rank = ra.get('rank')
                    facts.group_size = ra.get('group_size')
                    facts.species_known = pend['metrics'].species is not None
                    facts.pct_sharp = ra.get('pct_sharp')
                    facts.pct_topiq = ra.get('pct_topiq')
                    facts.pool_size = ra.get('pool_size')
                    facts.quota3 = ra.get('quota3')
                    facts.quota2 = ra.get('quota2')
                    facts.sharp_floor3 = ra.get('sharp_floor3')
                    facts.burst_cap = ra.get('burst_cap')
                    facts.weight_sharp = 1 - aes_weight
                    facts.weight_topiq = aes_weight
                    self._fill_species_floor_facts(facts, prefix, ra)
                    # 鸟种识别信息：识鸟结果此刻已全部就绪。低置信度候选不写入鸟种、
                    # 不分目录，但上面分组时仍按候选鸟种排名——题注如实说明。
                    # Bird ID facts. A low-confidence candidate is not stored as the
                    # species, yet the grouping above still ranks it with that species.
                    facts.birdid_enabled = bool(self.settings.auto_identify)
                    facts.species_threshold = float(self.settings.birdid_confidence_threshold)
                    bird_info = self.file_bird_species.get(prefix) or {}
                    facts.species_confidence = bird_info.get('confidence')
                    facts.species_low_confidence = bool(bird_info.get('low_confidence'))
                    if facts.species_low_confidence:
                        facts.species_candidate = species_display(
                            bird_info.get('cn_name'), bird_info.get('en_name'),
                            self.i18n.current_lang)
                    final_caption = build_caption(facts, self.i18n.t)
                    self._caption_facts[prefix] = facts
                for item in pend['items']:
                    if final_caption is not None and item.get('caption'):
                        item['caption'] = final_caption
                    item['rating'] = final_rating
                    queue_metadata(item)
                self.file_ratings[prefix] = final_rating
                self._update_stats(final_rating, pend['is_flying'],
                                   pend['has_exposure_issue'], pend['is_focus_precise'])
                # 只看锐度时，没有美学分的 3★ 也参加精选
                # Ranking by sharpness only: a 3★ photo without an aesthetics score also competes
                if (final_rating == 3 and pend.get('target_file')
                        and (pend.get('adj_topiq') is not None or aes_weight == 0)):
                    self.star_3_photos.append({
                        'file': pend['target_file'],
                        'nima': pend['adj_topiq'] if pend.get('adj_topiq') is not None else 0.0,
                        'sharpness': pend['adj_sharpness'],
                    })
                if self.report_db:
                    try:
                        # V2 终评须同步 rating 与 caption,否则 DB caption 停留在初始
                        # V1 措辞(与浏览器 rating 不符,即「选片备注/星级」错位 bug)。
                        # V2 must sync both rating and caption to the DB, else the
                        # caption keeps the stale V1 head and disagrees with rating.
                        db_update = {'rating': final_rating, 'overall_score': res.q_score}
                        if final_caption is not None:
                            db_update['caption'] = final_caption
                        self.report_db.update_photo(prefix, db_update)
                    except Exception:
                        pass
            # 鸟种保底提级的硬门槛照片:星级与 EXIF 当场已写,这里重写星级 / 题注、
            # 数据库、统计与分目录用的星级(提级的排序池照片已在上面的循环处理)。
            # Gated photos raised by the species floor were written on the spot;
            # rewrite stars / caption, DB, stats and the organizing rating here.
            for prefix, gated in v2_gated.items():
                res = v2_results.get(prefix)
                if res is None or res.rating == gated['rating']:
                    continue
                old_rating, new_rating = gated['rating'], res.rating
                ra = res.reason_args or {}
                final_caption = None
                facts = gated.get('caption_facts')
                if facts is not None:
                    facts.rating = new_rating
                    facts.outcome = outcome_from_reason_key(res.reason_key)
                    facts.v1_reason = self.i18n.t(res.reason_key, **ra)
                    self._fill_species_floor_facts(facts, prefix, ra)
                    final_caption = build_caption(facts, self.i18n.t)
                    self._caption_facts[prefix] = facts
                for item in gated['items']:
                    updated = dict(item)
                    updated['rating'] = new_rating
                    if final_caption is not None and updated.get('caption'):
                        updated['caption'] = final_caption
                    queue_metadata(updated)
                self.file_ratings[prefix] = new_rating
                self._move_stats_rating(old_rating, new_rating)
                if self.report_db:
                    try:
                        db_update = {'rating': new_rating}
                        if final_caption is not None:
                            db_update['caption'] = final_caption
                        self.report_db.update_photo(prefix, db_update)
                    except Exception as e:
                        self._log(f"[Rating] species floor DB update failed: {prefix}: {e}", "warning")
            # 记下这批用的占比和排名算法版本，下次选片前可提示变了。补跑新照片时旧星级没重排，不改记录；
            # 只用于提示，写不进去不影响选片
            # Record the share and the formula version for the next run's notice. Culling only new photos leaves the
            # older stars as they were, so the record stays; a failed write never stops the run
            keeps_older = getattr(self, "_incremental_mode", False) and bool(
                self._historical_v2_ctx and self._historical_v2_ctx.photo_count)
            if self.report_db is not None and not keeps_older:
                try:
                    self.report_db.set_meta("v2_aesthetics_weight", str(round(aes_weight * 100)))
                    self.report_db.set_meta("v2_rating_formula", str(RATING_FORMULA))
                except Exception as e:
                    self._log(f"[Rating] aesthetics share / formula not recorded: {e}", "warning")
            # 每个保底提级记一行日志 / one log line per species-floor raise
            for prefix, res in v2_results.items():
                if res.reason_key == "rating_v2.species_floor":
                    info = self.file_bird_species.get(prefix) or {}
                    self._log(self.i18n.t(
                        "logs.species_floor_raised",
                        name=species_display(info.get('cn_name'), info.get('en_name'),
                                             self.i18n.current_lang),
                        file=prefix,
                        old=max(0, int((res.reason_args or {}).get('prev_rating', 0))),
                        new=res.rating,
                    ))
            self._log(self.i18n.t(
                "logs.rating_v2_summary",
                total=len(v2_pending),
                three=sum(1 for p, r in v2_results.items()
                          if p in v2_pending and r.rating == 3),
                quota=int(quota3),
                overall=round(sum(1 for pfx, r in v2_results.items()
                                  if pfx in v2_pending and r.rating == 3)
                              * 100 / max(1, total_files)),
                changed=v2_changed,
            ))
            # 按鸟种打一行 3星/池内 分布(仅当存在识鸟结果时)
            # Per-species "3-star / pool" breakdown (only when species exist)
            if any(pend['metrics'].species for pend in v2_pending.values()):
                ui_lang = self.i18n.current_lang
                unknown_label = "unknown" if ui_lang.startswith('en') else zh_text("未识别", ui_lang)
                sp_stats: Dict[str, list] = {}
                for prefix, pend in v2_pending.items():
                    info = self.file_bird_species.get(prefix)
                    if info:
                        name = species_display(info.get('cn_name'), info.get('en_name'), ui_lang)
                    else:
                        name = unknown_label
                    entry = sp_stats.setdefault(name, [0, 0])
                    entry[1] += 1
                    r = v2_results.get(prefix)
                    if r is not None and r.rating == 3:
                        entry[0] += 1
                detail = " · ".join(
                    f"{name} {c3}/{cn}" for name, (c3, cn) in
                    sorted(sp_stats.items(), key=lambda kv: -kv[1][1]))
                self._log(f"    {detail}")

        # 鸟种说明前缀在评星 V2 收尾之后写入：V2 收尾会用终评 caption 整段覆盖 DB caption，
        # 早先写入的「鸟种：…」「备选鸟种…」「连拍统一…」行会被抹掉（09-15 批次仅 54/683 保留）。
        # Species caption prefixes are applied after the V2 post-pass: it overwrites
        # the whole DB caption with the final one, which used to erase the species,
        # alt-species and burst-unified lines written earlier.
        if self.report_db and species_caption_jobs:
            for caption_prefix_key, prefix_block in species_caption_jobs:
                try:
                    existing = self.report_db.get_photo(caption_prefix_key) or {}
                    old_cap = existing.get('caption') or ''
                    # 已带同一说明时不重复添加 / skip when the note is already there
                    if old_cap.startswith(prefix_block):
                        continue
                    new_cap = prefix_block + ('\n' + old_cap if old_cap else '')
                    self.report_db.update_photo(caption_prefix_key, {'caption': new_cap})
                except Exception as _e:
                    self._log(self.i18n.t("logs.caption_update_failed", file=caption_prefix_key, error=_e), "warning")

        # 待确定候选写入 EXIF 标题：只对终评 2 星及以上的照片（「其他鸟类」目录里的照片），
        # 星级在评星 V2 收尾后才确定，所以放在这里。
        # Unconfirmed candidates go into the EXIF title only for photos finally rated
        # 2+ (the "Other birds" folder); ratings are final only after the V2 post-pass.
        for title_prefix, title_files, title_name, title_conf in unconfirmed_title_jobs:
            if self.file_ratings.get(title_prefix, -1) < 2 or not title_name:
                continue
            unconfirmed_title = self.i18n.t(
                "birdid.species_unconfirmed", name=title_name, confidence=title_conf
            )
            for title_file in title_files:
                if title_file and os.path.exists(title_file):
                    queue_metadata({'file': title_file, 'title': unconfirmed_title})

        # 批量落盘 EXIF 队列（避免每张图一次写入）
        final_metadata = merge_items_by_file(final_metadata)
        if final_metadata:
            pending_with_caption = sum(1 for it in final_metadata if it.get('caption'))
            self._log(self.i18n.t("logs.exif_batch_submit",
                count=len(final_metadata), caption_count=pending_with_caption))
        exif_write_start = time.time()
        # 先把总数记全再开写，进度的分母才不会边写边涨
        # Register every item up front so the progress total does not grow mid-way
        exif_guard.add_queued(len(final_metadata), [it['file'] for it in final_metadata])
        exif_final_phase.set()
        if exif_guard.total:
            self._status("labels.stage_exif_write", done=exif_guard.photos_done,
                         total=exif_guard.photos_total)
        for start in range(0, len(final_metadata), exif_final_batch_size):
            submit_metadata_batch(final_metadata[start:start + exif_final_batch_size])
        if metadata_async_enabled and metadata_queue is not None:
            pending_batches = metadata_queue.qsize()
            if pending_batches > 0:
                self._log(self.i18n.t("logs.exif_queue_wait", batches=pending_batches))
            else:
                self._log(self.i18n.t("logs.exif_thread_wait"))
            exif_wait_start = time.time()
            metadata_queue.put(None)  # writer 退出哨兵
            metadata_queue.join()
            if metadata_writer_thread is not None:
                metadata_writer_thread.join(timeout=30)
            self._perf_add_stage('exif_wait', (time.time() - exif_wait_start) * 1000)
            with metadata_writer_stats_lock:
                async_flush_ms = metadata_writer_stats['flush_ms']
                async_flush_count = metadata_writer_stats['flush_count']
            if async_flush_ms > 0:
                self._perf_add_stage('exif_flush', async_flush_ms)
            self._perf_stats['exif_flush_count'] += async_flush_count
            if metadata_writer_errors:
                self._log(self.i18n.t("logs.exif_writer_errors", count=len(metadata_writer_errors)), "warning")
        # 汇总一行进日志（带时间戳），便于从 superpicky.log 看出收尾写入花了多久
        # One summary line in superpicky.log showing how long the final writes took
        # 「不写入」模式下写入器直接返回成功，什么都没写，不能报「写入完成」
        # In "don't write" mode the writer returns success without writing anything
        if exif_guard.total and metadata_output_state(get_advanced_config()) != "none":
            # 按张汇报；失败数是条目数，封顶到张数，免得出现「写了 86 张、失败 100 张」
            # Reported per photo; failures are item counts, capped at the photo count.
            self._log(self.i18n.t("logs.exif_write_summary", done=exif_guard.photos_done,
                                  seconds=time.time() - exif_write_start,
                                  failed=min(exif_guard.failed, exif_guard.photos_total)))
        # 勾了「同时写入专有 RAW 本体」但校验没通过、改写了边车的照片：原先完全静默，
        # 用户只会在文件夹里看到莫名其妙的 .xmp（#165）。按文件去重后列出前几个。
        # RAW body writes that failed verification and went to a sidecar were silent
        # before — users only found unexplained .xmp files (#165). List a few, deduped.
        raw_fallbacks = exiftool_mgr.drain_raw_embed_fallbacks()
        if raw_fallbacks:
            fallback_names = sorted({os.path.basename(path) for path, _ in raw_fallbacks})
            fallback_reasons = sorted({reason for _, reason in raw_fallbacks})
            self._log(self.i18n.t("logs.raw_embed_fallback_summary",
                                  count=len(fallback_names),
                                  names=", ".join(fallback_names[:5])
                                  + (" …" if len(fallback_names) > 5 else ""),
                                  reasons="; ".join(fallback_reasons)), "warning")
        # 已有真实地名、未写锐度/美学/对焦的照片：汇总一行，免得用户以为分数丢了
        # Photos that kept a real place name instead of scores: one summary line
        located = sorted({os.path.basename(path) for path in exiftool_mgr.drain_location_protected()})
        if located:
            self._log(self.i18n.t("logs.location_protected_summary",
                                  count=len(located),
                                  names=", ".join(located[:5]) + (" …" if len(located) > 5 else "")),
                      "info")
        
        # SQLite 数据库会在 _update_csv_keypoint_data 中自动提交
        # 无需手动 flush
        
        # 注意：report_db 在 run() 方法结束时关闭，因为后续阶段仍需要使用
        
        self._perf_finalize()
        
        ai_total_time = time.time() - ai_total_start
        avg_ai_time = ai_total_time / total_files if total_files > 0 else 0
        self._log(self.i18n.t("logs.ai_detection_total", time_str=f"{ai_total_time:.1f}s", avg=avg_ai_time))

        # V4.2.7: 跑批结束输出 GBIF 罕见度 tier 分布统计
        # V4.2.7: Print GBIF rarity tier breakdown at the end of the batch.
        self._log_tier_summary()
    
    def _log_tier_summary(self) -> None:
        """
        输出本次跑批识别到的鸟种按 GBIF 罕见度 tier 分组的统计。

        Print a rarity-tier breakdown for all species identified in this
        batch, ordered from rarest (● 传奇) to most common (○ 常见). Names
        are localized to the current UI language.
        """
        bird_species = self.stats.get('bird_species', [])
        if not bird_species:
            return

        from collections import defaultdict
        from core.rarity_tier import TIER_ICONS, TIER_NAMES_ZH, TIER_NAMES_EN

        tier_groups = defaultdict(list)
        no_tier = []
        for entry in bird_species:
            tidx = entry.get('gbif_tier')
            if tidx is None:
                no_tier.append(entry)
            else:
                tier_groups[tidx].append(entry)

        if not tier_groups and not no_tier:
            return

        ui_lang = self.i18n.current_lang
        is_zh = not ui_lang.startswith('en')
        tier_names = [zh_text(n, ui_lang) for n in TIER_NAMES_ZH] if is_zh else TIER_NAMES_EN

        def _name(entry: Dict) -> str:
            return species_display(entry.get('cn_name'), entry.get('en_name'), ui_lang) or '?'

        header = zh_text("🐦 鸟种罕见度分布:", ui_lang) if is_zh else "🐦 Species rarity breakdown:"
        unit = zh_text("种", ui_lang) if is_zh else "spp."
        unknown_label = zh_text("未知", ui_lang) if is_zh else "unknown"

        self._log("")
        self._log(header)

        # 从最罕见 (●) 到最常见 (○) 排列
        for tidx in range(4, -1, -1):
            entries = tier_groups.get(tidx, [])
            if not entries:
                continue
            names = ", ".join(_name(e) for e in entries)
            self._log(
                f"  {TIER_ICONS[tidx]} {tier_names[tidx]}: {len(entries)} {unit}  ({names})"
            )

        if no_tier:
            names = ", ".join(_name(e) for e in no_tier)
            self._log(f"  ? {unknown_label}: {len(no_tier)} {unit}  ({names})")

    # 注意: _calculate_rating 方法已移至 core/rating_engine.py
    # 现在使用 self.rating_engine.calculate() 替代
    
    def _log_photo_result(
        self, 
        rating: int, 
        reason: str, 
        conf: float, 
        sharp: float, 
        nima: Optional[float]
    ):
        """记录照片处理结果（详细版，保留用于调试）"""
        iqa_text = ""
        if nima is not None:
            iqa_text += f", 美学:{nima:.2f}"
        
        if rating == 3:
            self._log(self.i18n.t("logs.excellent_photo", confidence=conf, sharpness=sharp, iqa_text=iqa_text), "success")
        elif rating == 2:
            self._log(self.i18n.t("logs.good_photo", confidence=conf, sharpness=sharp, iqa_text=iqa_text), "info")
        elif rating == 1:
            self._log(self.i18n.t("logs.average_photo", confidence=conf, sharpness=sharp, iqa_text=iqa_text), "warning")
        elif rating == 0:
            self._log(self.i18n.t("logs.poor_quality", reason=reason, confidence=conf, iqa_text=iqa_text), "warning")
        else:  # -1
            self._log(f"  ❌ No bird - {reason}", "error")
    
    def _log_photo_result_simple(
        self,
        index: int,
        total: int,
        filename: str,
        rating: int,
        reason: str,
        time_ms: float,
        is_flying: bool = False,  # V3.4: 飞鸟标识
        has_exposure_issue: bool = False,  # V3.8: 曝光问题标识
        focus_status: str = None  # V3.9: 对焦状态
    ):
        """记录照片处理结果（简化版，单行输出）"""
        # Star text mapping - use short English format
        # V4.6(rating-v2): rating=None 表示星级待收尾统一分配 / None = pending post-pass
        star_map = {3: "3★", 2: "2★", 1: "1★", 0: "0★", -1: "-1★", None: "⏳"}
        star_text = star_map.get(rating, "?★")
        
        # V3.4: Flight tag
        flight_tag = "[FLY]" if is_flying else ""
        
        # V3.8: 曝光问题标识（已在reason中显示"欠曝/过曝"，故不再单独显示标签）
        # exposure_tag = "【曝光】" if has_exposure_issue else ""
        
        # V3.9: 对焦状态标识（已在reason中显示"精焦/合焦/失焦/脱焦"，故不再单独显示标签）
        # focus_tag = ""
        # if focus_status:
        #     focus_tag = f"【{focus_status}】"
        
        # 简化原因显示（V3.9: 增加到35字符避免截断）
        reason_short = reason if len(reason) < 35 else reason[:32] + "..."
        
        # 时间格式化
        if time_ms >= 1000:
            time_text = f"{time_ms/1000:.1f}s"
        else:
            time_text = f"{time_ms:.0f}ms"
        
        # 输出简化格式（只显示文件名,去掉目录前缀；3星行文件名之后染绿）
        display_name = os.path.basename(filename)
        # V4.6(rating-v2): rating=None(待定)按普通级别着色 / None (pending) uses default level
        level = "photo_good" if (rating is not None and rating >= 3) else "default"
        self._log(f"[{index:03d}/{total}] {display_name} | {star_text} ({reason_short}) {flight_tag}| {time_text}", level)
    
    def _save_debug_crop(
        self,
        filename: str,
        bird_crop_bgr: np.ndarray,
        bird_crop_mask: np.ndarray = None,
        head_center_crop: tuple = None,
        head_radius: int = None,
        focus_point_crop: tuple = None,
        focus_status: str = None,
        write_file: bool = True,
    ):
        """
        V3.9: 保存调试可视化图片到 .superpicky/debug_crops/ 目录
        
        标注内容：
        - 🟢 绿色半透明: SEG mask 鸟身区域
        - 🔵 蓝色圆圈: 头部检测区域
        - 🔴 红色十字: 对焦点位置
        """
        import cv2
        
        # 复制原图
        debug_img = bird_crop_bgr.copy()
        h, w = debug_img.shape[:2]
        
        # 1. 绘制 SEG mask（绿色半透明覆盖）
        if bird_crop_mask is not None and bird_crop_mask.shape[:2] == (h, w):
            green_overlay = np.zeros_like(debug_img)
            green_overlay[:] = (0, 255, 0)  # BGR 绿色
            mask_bool = bird_crop_mask > 0
            # 半透明叠加
            debug_img[mask_bool] = cv2.addWeighted(
                debug_img[mask_bool], 0.7,
                green_overlay[mask_bool], 0.3, 0
            )
        
        # 2. 绘制头部圆圈（蓝色）
        if head_center_crop is not None and head_radius is not None:
            cx, cy = head_center_crop
            cv2.circle(debug_img, (cx, cy), head_radius, (255, 0, 0), 2)  # 蓝色圆圈
            cv2.circle(debug_img, (cx, cy), 3, (255, 0, 0), -1)  # 圆心
        
        # 3. 绘制对焦点（红色十字）- V3.9.3 加大加粗更醒目
        if focus_point_crop is not None:
            fx, fy = focus_point_crop
            cross_size = 30  # 原来15，加大到30
            thickness = 4    # 原来2，加粗到4
            cv2.line(debug_img, (fx - cross_size, fy), (fx + cross_size, fy), (0, 0, 255), thickness)
            cv2.line(debug_img, (fx, fy - cross_size), (fx, fy + cross_size), (0, 0, 255), thickness)
            # 额外画一个红色圆点作为中心标记
            cv2.circle(debug_img, (fx, fy), 6, (0, 0, 255), -1)
        
        # 4. 添加状态文字
        if focus_status:
            cv2.putText(debug_img, focus_status, (10, 30), 
                       cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2)
        
        if write_file:
            # 创建调试目录（Windows 下自动隐藏）
            debug_dir = os.path.join(self.dir_path, ".superpicky", "cache", "crop_debug")
            ensure_hidden_directory(os.path.join(self.dir_path, ".superpicky"))
            os.makedirs(debug_dir, exist_ok=True)

            # 保存调试图
            # V4.0.5: filename 可能包含子目录前缀（如 .superpicky/cache/_Z9W1029.jpg），需取 basename
            file_prefix = os.path.splitext(os.path.basename(filename))[0]
            debug_path = os.path.join(debug_dir, f"{file_prefix}.jpg")
            cv2.imwrite(debug_path, debug_img, [cv2.IMWRITE_JPEG_QUALITY, 85])

            # NOTE: debug_crop_path 由 ai_model.py 的 insert_photo() 统一写入数据库
            # V4.2: 现在 debug_crop_path 专门指代 crop_debug 图片，此处需要回写数据库
            if hasattr(self, 'report_db') and self.report_db:
                try:
                    rel_path = os.path.relpath(debug_path, self.dir_path)
                    # 更新数据库中的 debug_crop_path 字段
                    self.report_db.update_photo(file_prefix, {"debug_crop_path": rel_path})
                except Exception:
                    pass
        
        # V4.2: 返回标注后的图像，用于 UI 实时预览
        return debug_img
    
    @staticmethod
    def _failure_display_name(
        filename: Optional[str],
        original_prefix: Optional[str],
        raw_dict: Optional[Dict[str, str]],
    ) -> str:
        """
        失败日志与汇总里给用户看的文件名：RAW 照片显示原片名（如 _T3A2095.CR3）。

        RAW 照片在循环里处理的是缓存预览图，filename 是
        「.superpicky/cache/temp_preview/_T3A2095.jpg」这样的内部路径，直接显示会让
        用户以为是那张预览图出了问题（#156）。能对上 raw_dict 就显示原片名，
        否则退回文件名本身（只取文件名部分）。

        参数:
        filename (Optional[str]): 循环里的文件路径，可能是预览图
        original_prefix (Optional[str]): 照片前缀；异常早于赋值时为 None
        raw_dict (Optional[Dict[str, str]]): 前缀 → RAW 扩展名

        返回:
        str: 显示用文件名；都没有时为空串

        The file name shown in failure logs: the original RAW (e.g. _T3A2095.CR3)
        rather than the internal cached-preview path, which made users think the
        preview image itself was at fault (#156). Falls back to the base name.

        Parameters:
        filename (Optional[str]): path from the loop, possibly a preview image
        original_prefix (Optional[str]): photo prefix; None if not yet assigned
        raw_dict (Optional[Dict[str, str]]): prefix -> RAW extension

        Return:
        str: display name, or "" when nothing is known
        """
        prefix = original_prefix
        if not prefix and filename:
            prefix = os.path.splitext(os.path.basename(filename))[0]
            if prefix.startswith("tmp_"):
                prefix = prefix[4:]
        if prefix and raw_dict and prefix in raw_dict:
            return prefix + raw_dict[prefix]
        if filename:
            return os.path.basename(filename)
        return original_prefix or ""

    def _handle_photo_failure(
        self,
        index: int,
        filename: str,
        original_prefix: Optional[str],
        error: Exception,
        raw_dict: Optional[Dict[str, str]] = None,
    ) -> None:
        """
        单张照片处理异常的统一兜底：记录日志并计入失败统计。

        关键语义：**不**调用 resume_state.mark_completed()——失败照片必须留在
        pending 列表中，这样中断后续跑会重试它；正常跑完时 process() 末尾的
        resume_state.clear() 会统一清理，不会残留状态文件。若在这里误标完成，
        照片会既不被移动分类、也不计入统计、续跑还永久跳过（历史"丢照片"
        事故的同类根因）。

        参数:
        index (int): 照片在本次处理中的序号（1 基），用于日志。
        filename (str): 照片文件名，用于日志与失败清单。
        original_prefix (Optional[str]): 照片前缀；异常发生早于赋值时为 None，
            仅作 filename 缺失时的兜底显示，绝不用于标记 resume 完成。
        error (Exception): 捕获到的异常对象。

        返回:
        None

        Unified per-photo failure handler: log the error and count the failure.

        Key semantics: this deliberately does **not** call
        resume_state.mark_completed() — the failed photo must stay in the
        pending list so an interrupted-then-resumed run retries it; a normal
        completion clears the whole state via resume_state.clear() at the end
        of process(). Marking it completed here would leave the photo
        unmoved, uncounted, and permanently skipped on resume (the same root
        cause as the historical "lost photos" incident).

        Parameters:
        index (int): 1-based photo index within this run, for logging.
        filename (str): Photo filename for the log line and failure list.
        original_prefix (Optional[str]): Photo prefix; None when the error
            happened before assignment. Only a display fallback — never used
            to mark resume completion.
        error (Exception): The caught exception.

        Return:
        None
        """
        display_name = self._failure_display_name(filename, original_prefix, raw_dict) or f"#{index}"
        self._log(
            self.i18n.t("logs.photo_failed_skipped", index=index, name=display_name, error=error),
            "error"
        )
        self.stats['failed'] += 1
        self.failed_photos.append(display_name)

    def _fill_species_floor_facts(self, facts, prefix: str, reason_args: dict) -> None:
        """
        给题注事实补上「鸟种保底」所需的鸟种名与原星级(非保底照片无副作用)。

        Fill the species name and previous rating the species-floor caption
        needs (harmless for other photos).

        参数 / Parameters:
            facts (CaptionFacts): 题注事实 / caption facts.
            prefix (str): 照片主名 / photo prefix.
            reason_args (dict): 定星原因参数 / rating reason args.
        """
        info = self.file_bird_species.get(prefix) or {}
        if info and not info.get('low_confidence'):
            facts.species_name = species_display(
                info.get('cn_name'), info.get('en_name'), self.i18n.current_lang)
        prev = (reason_args or {}).get('prev_rating')
        facts.floor_prev_rating = int(prev) if prev is not None else None

    _STAT_KEY_BY_RATING = {3: 'star_3', 2: 'star_2', 1: 'star_1', 0: 'star_0'}

    def _hydrate_resumed_photos(
        self,
        *,
        resumed_completed_prefixes: List[str],
        raw_dict: Dict[str, str],
        v2_enabled: bool,
        v2_pending: Dict[str, Dict],
        v2_gated: Dict[str, Dict],
        gate_photo_v2: Callable[..., Any],
        photo_metrics_cls: Any,
    ) -> None:
        """
        断点续跑收尾前，从 report.db 回填中断前已分析照片的指标、鸟种、星级与
        EXIF 写入目标，确保 V2 批内相对评星与元数据写入覆盖整批照片。

        参数:
        resumed_completed_prefixes (List[str]): 跳过推理的已完成照片前缀列表
        raw_dict (Dict[str, str]): 目录内 RAW 扩展名映射 {prefix: ext}
        v2_enabled (bool): 是否启用 V2 批内配额评星
        v2_pending (Dict[str, Dict]): V2 排序池待定星字典（原地回填）
        v2_gated (Dict[str, Dict]): V2 硬门槛淘汰字典（原地回填）
        gate_photo_v2: V2 硬门槛判定函数
        photo_metrics_cls: PhotoMetricsV2 数据类

        Hydrate metrics, species, ratings, and EXIF write targets from report.db
        for photos completed before a pause, so V2 batch-relative rating and
        metadata writes cover the whole batch without re-running AI inference.
        """
        from core.incremental_cull import display_aesthetic, display_head_sharpness

        try:
            all_rows = self.report_db.get_all_photos()
        except Exception:
            return
        by_name = {str(r.get("filename")): r for r in all_rows if r.get("filename")}
        min_conf = self.settings.ai_confidence / 100.0

        for prefix in resumed_completed_prefixes:
            if prefix in v2_pending or prefix in v2_gated:
                continue
            row = by_name.get(prefix)
            if not row:
                continue

            cn = (row.get("bird_species_cn") or "").strip()
            en = (row.get("bird_species_en") or "").strip()
            if cn or en:
                self.file_bird_species[prefix] = {
                    "cn_name": cn,
                    "en_name": en,
                    "confidence": float(row.get("bird_species_confidence") or 1.0),
                    "low_confidence": False,
                }

            # 定位实际目标文件（RAW 及/或伴随 JPG），供 V2 终评后写 XMP 星级
            # Resolve target file(s) in dir_path for post-V2 XMP rating writes.
            target_paths: List[str] = []
            raw_ext = raw_dict.get(prefix)
            if raw_ext:
                p = os.path.join(self.dir_path, f"{prefix}{raw_ext}")
                if os.path.exists(p):
                    target_paths.append(p)
            orig_rel = row.get("current_path") or row.get("original_path") or ""
            if orig_rel:
                orig_abs = (
                    orig_rel
                    if os.path.isabs(orig_rel)
                    else os.path.join(self.dir_path, orig_rel)
                )
                if os.path.exists(orig_abs) and orig_abs not in target_paths:
                    target_paths.append(orig_abs)
            primary_target = target_paths[0] if target_paths else None

            has_bird = bool(row.get("has_bird"))
            is_flying = bool(row.get("is_flying"))
            exp_status = str(row.get("exposure_status") or "").strip().lower()
            has_exp = exp_status not in ("", "normal", "ok", "none")
            focus_status = str(row.get("focus_status") or "")
            is_focus_precise = "BEST" in focus_status.upper() or "精焦" in focus_status

            if v2_enabled and has_bird and row.get("head_sharp") is not None:
                norm_sharp = display_head_sharpness(row)
                if norm_sharp is not None:
                    topiq = display_aesthetic(row)
                    best_eye = max(
                        float(row.get("left_eye") or 0.0),
                        float(row.get("right_eye") or 0.0),
                    )
                    beak_vis = float(row.get("beak") or 0.0)
                    species_key = en or cn or None
                    metrics = photo_metrics_cls(
                        key=prefix,
                        detected=True,
                        confidence=float(row.get("confidence") or 0.0),
                        norm_sharpness=float(norm_sharp),
                        topiq=topiq,
                        best_eye=best_eye,
                        beak_vis=beak_vis,
                        is_flying=is_flying,
                        focus_status=focus_status,
                        has_exposure_issue=has_exp,
                        burst_id=row.get("burst_id") or None,
                        species=species_key,
                        species_confirmed=bool(species_key),
                    )
                    gated_res = gate_photo_v2(metrics, min_confidence=min_conf)
                    items = [{"file": p, "rating": 0} for p in target_paths]
                    if gated_res is None:
                        v2_pending[prefix] = {
                            "metrics": metrics,
                            "items": items,
                            "v1_rating": int(row.get("rating") or 0),
                            "is_flying": is_flying,
                            "has_exposure_issue": has_exp,
                            "is_focus_precise": is_focus_precise,
                            "adj_topiq": row.get("adj_topiq") if row.get("adj_topiq") is not None else topiq,
                            "adj_sharpness": row.get("adj_sharpness") if row.get("adj_sharpness") is not None else norm_sharp,
                            "target_file": primary_target,
                        }
                        continue
                    gated_rating = int(gated_res.rating)
                    v2_gated[prefix] = {
                        "metrics": metrics,
                        "items": items,
                        "rating": gated_rating,
                    }
                    self.file_ratings[prefix] = gated_rating
                    self._update_stats(gated_rating, is_flying, has_exp, is_focus_precise)
                    continue

            saved_rating = int(row.get("rating") or 0)
            self.file_ratings[prefix] = saved_rating
            self._update_stats(saved_rating, is_flying, has_exp, is_focus_precise)
            if saved_rating == 3 and primary_target:
                self.star_3_photos.append({
                    "file": primary_target,
                    "nima": row.get("adj_topiq") or row.get("nima_score") or 0.0,
                    "sharpness": row.get("adj_sharpness") or row.get("head_sharp") or 0.0,
                })

    def _move_stats_rating(self, old: int, new: int) -> None:
        """
        把一张照片在星级统计里从 old 挪到 new(鸟种保底提级用;总数与飞鸟等不变)。

        Move one photo between star buckets (species floor); totals unchanged.

        参数 / Parameters:
            old (int): 原星级 / previous rating.
            new (int): 新星级 / new rating.
        """
        old_key = self._STAT_KEY_BY_RATING.get(old, 'no_bird')
        new_key = self._STAT_KEY_BY_RATING.get(new, 'no_bird')
        if self.stats.get(old_key, 0) > 0:
            self.stats[old_key] -= 1
        self.stats[new_key] = self.stats.get(new_key, 0) + 1

    def _update_stats(self, rating: int, is_flying: bool = False, has_exposure_issue: bool = False, is_focus_precise: bool = False):
        """更新统计数据"""
        self.stats['total'] += 1
        if rating == 3:
            self.stats['star_3'] += 1
        elif rating == 2:
            self.stats['star_2'] += 1
        elif rating == 1:
            self.stats['star_1'] += 1  # 普通照片（合格）
        elif rating == 0:
            self.stats['star_0'] += 1  # 普通照片（问题）
        else:  # -1
            self.stats['no_bird'] += 1
        
        # V3.6: 统计飞鸟照片
        if is_flying:
            self.stats['flying'] += 1
        
        # V4.2: 统计精焦照片（红色标签）
        if is_focus_precise:
            self.stats['focus_precise'] += 1
        
        # V3.8: 统计曝光问题照片
        if has_exposure_issue:
            self.stats['exposure_issue'] += 1
    
    def _update_csv_keypoint_data(
            self,
            filename: str,
            head_sharpness: float,
            has_visible_eye: bool,
            has_visible_beak: bool,
            left_eye_vis: float,
            right_eye_vis: float,
            beak_vis: float,
            nima: float,
            rating: int,
            is_flying: bool = False,
            flight_confidence: float = 0.0,
            focus_status: str = None,  # V3.9: 对焦状态
            focus_x: float = None,  # V3.9: 对焦点X坐标
            focus_y: float = None,  # V3.9: 对焦点Y坐标
            adj_sharpness: float = None,  # V4.1: 调整后锐度
            adj_topiq: float = None,  # V4.1: 调整后美学
            exif_data: dict = None,  # V2: EXIF 元数据
            caption: str = None,  # V4.1: 评分说明
            extra_data: Optional[Dict] = None,
            bird_head: Optional[str] = None,  # 鸟头位置 / head position (format_bird_head)
    ):
        """更新报告数据库中的关键点数据和评分（SQLite 版本）"""
        if self.report_db is None:
            return
        
        data = {
            'head_sharp': head_sharpness if head_sharpness > 0 else None,
            'left_eye': left_eye_vis,
            'right_eye': right_eye_vis,
            'beak': beak_vis,
            'nima_score': nima,
            'is_flying': 1 if is_flying else 0,
            'flight_conf': flight_confidence,
            'rating': rating,
            'focus_status': focus_status,
            'focus_x': focus_x,
            'focus_y': focus_y,
            'adj_sharpness': adj_sharpness,
            'adj_topiq': adj_topiq,
            'bird_head': bird_head,
            # 批末排名后才有；先清掉上次选片留下的 / Set after ranking; clears one from an earlier cull
            'overall_score': None,
        }

        # V2: 合并 EXIF 元数据（先合并，再覆盖 caption，避免 exif_data 里的空值覆盖评分说明）
        if exif_data:
            data.update(exif_data)

        if extra_data:
            data.update(extra_data)

        # caption 最后写入，确保不被 exif_data 里的空 Caption-Abstract 覆盖
        if caption is not None:
            data['caption'] = caption

        self.report_db.update_photo(filename, data)
    
    # _load_csv_cache 和 _flush_csv_cache 已被 SQLite (ReportDB) 替代
    # 详见 tools/report_db.py
    
    def _aesthetics_weight(self) -> float:
        """
        排名里美学分的占比：V2 用用户设置，V1 不用占比、固定为默认值（精选仍取两项交集）。

        返回:
        float: 0–1，其余归锐度

        Aesthetics share of the ranking (0-1): the user's setting under V2; V1
        has no share, so the default keeps its picked flags an intersection.
        """
        if self.config.rating_algorithm == "v2":
            return self.config.v2_aesthetics_weight / 100
        return W_TOPIQ

    def _calculate_picked_flags(self):
        """
        在 3★ 照片里标出精选：美学与锐度都靠前；占比为 0% / 100% 时只看锐度 / 美学。

        Flag picked photos among the 3-star ones: top in both aesthetics and
        sharpness, or in the only one that counts at 0% / 100%.
        """
        if len(self.star_3_photos) == 0:
            self._log(self.i18n.t("logs.no_three_star_skip_picked"))
            return
        
        self._log(self.i18n.t("logs.picked_calculation_start", count=len(self.star_3_photos)))
        top_percent = self.config.picked_top_percentage / 100.0

        # 增量模式下把历史 3★ 照片并入参考池以保持 top% 门槛稳定，只对本轮新照片写 picked
        picked_pool = list(self.star_3_photos)
        if getattr(self, "_incremental_mode", False):
            hist_ctx = getattr(self, "_historical_v2_ctx", None)
            if hist_ctx is None and getattr(self, "report_db", None):
                current_star3_prefixes = {
                    os.path.splitext(os.path.basename(str(p.get('file') or '')))[0]
                    for p in self.star_3_photos
                    if p.get('file')
                }
                hist_ctx = load_historical_v2_context(
                    self.report_db,
                    exclude_prefixes=current_star3_prefixes,
                )
                self._historical_v2_ctx = hist_ctx
            if hist_ctx and hist_ctx.existing_star_3_scores:
                picked_pool.extend(
                    {'file': None, 'nima': n_val, 'sharpness': s_val}
                    for n_val, s_val in hist_ctx.existing_star_3_scores
                )

        aes_weight = getattr(self, "_run_aes_weight", None)
        if aes_weight is None:
            aes_weight = self._aesthetics_weight()
        top_count = max(1, int(len(picked_pool) * top_percent))
        # 过滤掉历史参考项，仅留本次新照片 / drop historical references, keep this run's photos
        picked_files = {
            picked_pool[idx]['file']
            for idx in picked_indices(picked_pool, top_percent, aes_weight)
            if picked_pool[idx]['file'] is not None
        }
        
        if len(picked_files) > 0:
            if aes_weight > 0:
                self._log(self.i18n.t("logs.picked_aesthetic_top", percent=self.config.picked_top_percentage, count=top_count))
            if aes_weight < 1:
                self._log(self.i18n.t("logs.picked_sharpness_top", percent=self.config.picked_top_percentage, count=top_count))
            if 0 < aes_weight < 1:
                self._log(self.i18n.t("logs.picked_intersection", count=len(picked_files)))
            
            # Debug: show picked file paths
            for file_path in picked_files:
                pass  # picked file confirmed
            
            # 精选照片的题注结论行补「· 精选」（事实在评星时已保存）
            # Picked photos get "· Picked" on the caption's verdict line
            picked_captions: Dict[str, str] = {}
            unpicked_captions: Dict[str, str] = {}  # 补「精选」前的版本，用于在 DB 备注里定位替换
            for file_path in picked_files:
                _prefix = os.path.splitext(os.path.basename(file_path))[0]
                facts = self._caption_facts.get(_prefix)
                if facts is not None:
                    unpicked_captions[file_path] = build_caption(facts, self.i18n.t)
                    facts.picked = True
                    picked_captions[file_path] = build_caption(facts, self.i18n.t)

            # 批量写入
            picked_batch = []
            for file_path in picked_files:
                picked_item = {'file': file_path, 'rating': 3, 'pick': 1}
                if file_path in picked_captions:
                    picked_item['caption'] = picked_captions[file_path]
                picked_batch.append(picked_item)
            
            exiftool_mgr = get_exiftool_manager()
            picked_stats = exiftool_mgr.batch_set_metadata(picked_batch)
            self._invalidate_exif_cache_for([it.get('file') for it in picked_batch])
            
            if picked_stats['failed'] == 0:
                self._log(self.i18n.t("logs.picked_exif_success"))
            else:
                self._log(self.i18n.t("logs.picked_exif_failed", failed=picked_stats['failed']), "warning")

            self.stats['picked'] = len(picked_files) - picked_stats.get('failed', 0)

            # 同步写入 report.db 的 picked 列(供结果浏览器筛选与皇冠角标读取)
            # Persist picked flag into report.db so the browser can filter/draw the crown.
            if getattr(self, "report_db", None):
                for _fp in picked_files:
                    _prefix = os.path.splitext(os.path.basename(_fp))[0]
                    _update = {"picked": 1}
                    try:
                        if _fp in picked_captions:
                            # DB 备注可能在题注前多一行「连拍统一鸟种」说明：只替换题注那段，保留前缀
                            # The DB note may carry a burst-unification line before the
                            # caption; replace only the caption part to keep it.
                            _old_note = (self.report_db.get_photo(_prefix) or {}).get('caption') or ''
                            _old_cap = unpicked_captions[_fp]
                            _update["caption"] = (_old_note.replace(_old_cap, picked_captions[_fp], 1)
                                                  if _old_cap and _old_cap in _old_note
                                                  else picked_captions[_fp])
                        self.report_db.update_photo(_prefix, _update)
                    except Exception:
                        pass
        else:
            self._log(self.i18n.t("logs.picked_no_intersection"))
            self.stats['picked'] = 0
    
    def _process_directory_videos(self, organize_files: bool = True) -> None:
        """
        主选片流程收尾的视频自动联动阶段（移植自 4.6x WorkerThread._process_videos）。

        扫描当前目录首层视频文件；当设置中启用 `video_auto_process_in_main` 且非扁平布局、
        开启文件整理时，调用 `VideoBatchEngine` 串行识别并按鸟种归类视频，统计并入 `self.stats`。

        参数:
        organize_files (bool): 本次选片是否启用文件整理（未启用整理时跳过视频移动归类）

        Optional end-of-run video processing stage inside PhotoProcessor, controlled by
        the `video_auto_process_in_main` setting in Settings.
        """
        from constants import VIDEO_EXTENSIONS

        video_exts = {ext.lower() for ext in VIDEO_EXTENSIONS}
        video_paths: List[str] = []
        try:
            with os.scandir(self.dir_path) as entries:
                for entry in entries:
                    if entry.name.startswith("."):
                        continue
                    if entry.is_file(follow_symlinks=False):
                        ext = os.path.splitext(entry.name)[1].lower()
                        if ext in video_exts:
                            video_paths.append(os.path.join(self.dir_path, entry.name))
        except OSError:
            return

        if not video_paths:
            return
        video_paths.sort()

        if not getattr(self.config, "video_auto_process_in_main", False):
            self._log(
                self.i18n.t("logs.video_skipped_disabled", count=len(video_paths)),
                "info",
            )
            return

        from core.folder_layout import LAYOUT_FLAT
        if (not organize_files) or getattr(self.config, "folder_layout", None) == LAYOUT_FLAT:
            self._log(self.i18n.t("logs.video_skip_flat"), "info")
            return

        from core.video_batch_engine import VideoBatchEngine
        cfg_map = getattr(self.config, "config", {}) or {}
        engine = VideoBatchEngine(
            max_frames=int(cfg_map.get("video_max_frames") or 60),
            yolo_threshold=float(cfg_map.get("video_yolo_threshold") or 0.5),
            min_segment_frames=int(cfg_map.get("video_min_segment_frames") or 2),
            species_mode=str(cfg_map.get("video_species_mode") or "instant"),
            enable_species=bool(cfg_map.get("video_enable_species_id", True)),
            enable_flight=bool(cfg_map.get("video_enable_flight", True)),
        )

        def _log_cb(msg: str, level: str) -> None:
            self._log(msg, level)

        def _progress_cb(cur: int, total: int) -> None:
            self._status("labels.stage_video", done=cur, total=total)

        stats = engine.process(
            video_paths=video_paths,
            log_cb=_log_cb,
            progress_cb=_progress_cb,
            stop_cb=self._is_cancelled,
        )

        self.stats["video_total"] = stats.total
        self.stats["video_organized"] = stats.organized
        self.stats["video_failed"] = stats.failed
        self.stats["video_species_counts"] = dict(stats.species_counts)
        self.stats["video_total_time"] = stats.total_wall_ms / 1000.0

    def _prune_empty_folders(self) -> None:
        """
        处理收尾时删掉被搬空的整理目录（鸟种 / 星级 / burst_），失败只记日志不中断。

        Remove organizer folders left empty at the end of a run; failures are
        logged, never fatal.
        """
        from constants import ALL_RATING_FOLDER_NAMES
        from core.folder_cleanup import prune_organized_folders
        try:
            removed = prune_organized_folders(self.dir_path, set(ALL_RATING_FOLDER_NAMES))
        except Exception as e:
            self._log(self.i18n.t("logs.empty_folder_cleanup_failed", error=e), "warning")
            return
        if removed:
            self._log(self.i18n.t("logs.empty_folders_pruned", count=removed))

    def _move_files_to_rating_folders(self, raw_dict):
        """移动文件到分类文件夹（V4.2.7: layout 由 folder_layout 决定）"""
        from core.folder_layout import compute_target_folder
        other_birds = self.i18n.t("logs.folder_other_birds")
        layout = self.config.folder_layout
        disk = FolderFiles(self.dir_path)

        # 筛选需要移动的文件（包括所有星级，确保原目录为空）
        files_to_move = []
        for prefix, rating in self.file_ratings.items():
            if rating in [-1, 0, 1, 2, 3]:
                # V4.2.7: 抽取鸟种名 → 调 compute_target_folder 统一 layout
                # V4.2.7: Resolve species name then delegate to the layout helper.
                bird_name = None
                if rating >= 2:
                    bird_info = self.file_bird_species.get(prefix)
                    if bird_info and not bird_info.get('low_confidence'):
                        bird_name = species_folder_name(
                            bird_info.get('cn_name'), bird_info.get('en_name'),
                            self.i18n.current_lang)
                        if not bird_name:
                            bird_name = (
                                bird_info.get('cn_name', '')
                                or bird_info.get('en_name', '').replace(' ', '_')
                                or 'Unknown'
                            )
                folder = compute_target_folder(rating, bird_name, layout, other_birds)
                
                if prefix in raw_dict:
                    # 有对应的 RAW 文件
                    raw_ext = raw_dict[prefix]
                    raw_path = os.path.join(self.dir_path, prefix + raw_ext)
                    if os.path.exists(raw_path):
                        files_to_move.append({
                            'filename': prefix + raw_ext,
                            'rating': rating,
                            'folder': folder,
                            'bird_species': self.file_bird_species.get(prefix, '')  # V4.0: 记录鸟种用于 manifest
                        })

                    # 边车、同名 JPEG 和 DxO 的 .dop 随 RAW 一并移动
                    # The sidecar, same-name JPEG and DxO .dop files move with the RAW
                    names = [disk.xmp(prefix), disk.dop(prefix + raw_ext)]
                else:
                    names = []  # V3.4: 纯 JPEG 文件 / JPEG only
                jpeg = disk.jpeg(prefix)
                if jpeg:
                    names += [jpeg, disk.dop(jpeg)]
                for name in names:
                    if name:
                        files_to_move.append({
                            'filename': name,
                            'rating': rating,
                            'folder': folder,
                            'bird_species': self.file_bird_species.get(prefix, '')
                        })
        
        if not files_to_move:
            self._log(self.i18n.t("logs.no_files_to_move"))
            return
        
        # V4.3.0: 文件整理阶段进度反馈。主进度条在 AI 分析阶段已占满 100%，此后
        # 移动上千个文件（尤其在存储卡上）很耗时；持续上报进度并提示「请勿关闭」，
        # 避免用户误以为程序卡死而强制结束，导致文件移动到一半、照片散落各文件夹。
        # V4.3.0: Progress feedback for the file-organizing stage. The main bar is
        # already at 100% after AI analysis; moving thousands of files (especially on
        # a memory card) is slow, so keep reporting progress and warn against closing.
        # 张数按照片算：同一张的 RAW、XMP、同名 JPG、.dop 只算一张（主名相同且相邻）。
        # Counted in photos: a photo's RAW, XMP, JPG and .dop share a stem, sit together and count once.
        stems = [photo_stem(f['filename']) for f in files_to_move]
        total_to_move = len(set(stems))
        self._log("\n" + self.i18n.t("logs.organizing_start", count=total_to_move), "info")

        # 创建文件夹（使用实际的目录名，支持多层）
        folders_in_use = set(f['folder'] for f in files_to_move)
        for folder_name in folders_in_use:
            folder_path = os.path.join(self.dir_path, folder_name)
            if not os.path.exists(folder_path):
                os.makedirs(folder_path)

        # 移动文件
        moved_count = 0
        moved_photos: Set[str] = set()
        done_photos = 0
        for idx, file_info in enumerate(files_to_move):
            src_path = os.path.join(self.dir_path, file_info['filename'])
            dst_folder = os.path.join(self.dir_path, file_info['folder'])
            dst_path = os.path.join(dst_folder, file_info['filename'])

            try:
                if not os.path.exists(dst_path):
                    shutil.move(src_path, dst_path)
                    moved_count += 1
                    moved_photos.add(stems[idx])
            except Exception as e:
                self._log(self.i18n.t("logs.move_failed", filename=file_info['filename'], error=str(e)), "warning")

            # 每 50 张或最后一张上报一次，让用户看到「100% 之后仍在整理文件」
            if idx + 1 < len(stems) and stems[idx + 1] == stems[idx]:
                continue  # 这张照片还有文件没搬完 / this photo still has files to move
            done_photos += 1
            if done_photos % 50 == 0 or done_photos == total_to_move:
                self._log(self.i18n.t("logs.organizing_progress", done=done_photos, total=total_to_move), "info")
            if done_photos % 10 == 0 or done_photos == total_to_move:
                self._status("labels.stage_organizing", done=done_photos, total=total_to_move)

        self._log(self.i18n.t("logs.organizing_complete", moved=len(moved_photos)), "info")
        
        # V4.0.5: 更正 current_path - 更新数据库中所有移动文件的位置
        # 这确保 current_path 指向最新的原始文件位置 (如 3star_excellent/Bird/DSC_1234.NEF)
        if hasattr(self, 'report_db') and self.report_db:
            try:
                # RAW / 同名 JPEG / XMP 共用一个 prefix（DB 主键），谁能决定
                # current_path 由 compute_organize_db_updates 统一裁定：原图本体
                # 优先于 JPEG，XMP 谁都不写。此前 JPEG 会覆盖 RAW 的路径，导致
                # RAW 从库里消失（2026-09-05 现网确认）。
                # A single helper decides which file owns which path field.
                for file_prefix, update_data in compute_organize_db_updates(
                    files_to_move
                ).items():
                    self.report_db.update_photo(file_prefix, update_data)
            except Exception as e:
                self._log(self.i18n.t("logs.db_current_path_failed", error=e), "warning")

        
        # 生成manifest（V4.0: 增加鸟种分类信息和临时 JPEG 列表；增量模式合并历史条目）
        manifest_path = os.path.join(self.dir_path, ".superpicky_manifest.json")
        try:
            if getattr(self, "_incremental_mode", False) and os.path.isfile(manifest_path):
                merge_incremental_manifest(
                    self.dir_path,
                    files_to_move,
                    list(self.temp_converted_jpegs),
                    get_rating_folder_names(),
                    moved_count,
                )
            else:
                manifest = {
                    "version": "2.0",  # V4.0: 更新版本号
                    "created": datetime.now().isoformat(),
                    "app_version": "V4.0.5",
                    "original_dir": self.dir_path,
                    "folder_structure": get_rating_folder_names(),
                    "bird_species_dirs": True,  # V4.0: 标记使用了鸟种分目录
                    "files": files_to_move,
                    "temp_jpegs": list(self.temp_converted_jpegs),  # V4.0: 记录临时转换的 JPEG，Reset 时需删除
                    "stats": {"total_moved": moved_count}
                }
                with open(manifest_path, 'w', encoding='utf-8') as f:
                    json.dump(manifest, f, ensure_ascii=False, indent=2)
            # 移动张数已由上面的 logs.organizing_complete 按界面语言报告过，这里不再重复
            # （此前多打一行写死的英文 "Moved N photos"）/ already reported, localized
        except Exception as e:
            self._log(self.i18n.t("logs.manifest_save_failed", error=e), "warning")
    
    def _cleanup_temp_files(self, files_tbr, raw_dict):
        """V4.0.6: Clean up cache directory (or only current-batch caches in incremental mode)"""
        import shutil
        self._log(self.i18n.t("logs.cleaning_temp"))
        self._status("labels.stage_cleanup")

        cache_dir = os.path.join(self.dir_path, ".superpicky", "cache")
        if getattr(self, "_incremental_mode", False):
            prefixes = sorted(
                {self._resume_prefix(item) for item in (files_tbr or []) if item}
                | set((raw_dict or {}).keys())
            )
            removed = 0
            for rel_path in list(self.temp_converted_jpegs):
                abs_path = (
                    rel_path if os.path.isabs(rel_path)
                    else os.path.join(self.dir_path, rel_path)
                )
                if os.path.isfile(abs_path):
                    try:
                        os.remove(abs_path)
                        removed += 1
                    except Exception:
                        pass
            if os.path.exists(cache_dir) and prefixes:
                for sub in ("temp_preview", "crop_debug", "yolo_debug"):
                    sub_dir = os.path.join(cache_dir, sub)
                    if not os.path.isdir(sub_dir):
                        continue
                    for pfx in prefixes:
                        for ext in (".jpg", ".jpeg", ".png"):
                            candidate = os.path.join(sub_dir, pfx + ext)
                            if os.path.isfile(candidate):
                                try:
                                    os.remove(candidate)
                                    removed += 1
                                except Exception:
                                    pass
            if hasattr(self, 'report_db') and self.report_db and prefixes:
                try:
                    self.report_db.clear_cache_paths_for_prefixes(prefixes)
                except Exception as e:
                    self._log(self.i18n.t("logs.db_paths_clear_failed", error=e), "warning")
            self._log(self.i18n.t("logs.temp_files_cleaned", count=len(self.temp_converted_jpegs)))
            return

        if os.path.exists(cache_dir):
            try:
                shutil.rmtree(cache_dir)
                self._log(self.i18n.t("logs.temp_files_cleaned", count=len(self.temp_converted_jpegs)))
                
                # 清除数据库中已删除的 debug_crop_path
                if hasattr(self, 'report_db') and self.report_db:
                    try:
                        self.report_db.clear_cache_paths()
                    except Exception as e:
                        self._log(self.i18n.t("logs.db_paths_clear_failed", error=e), "warning")
            except Exception as e:
                self._log(self.i18n.t("logs.cache_dir_remove_failed", error=e), "warning")
        else:
            self._log(self.i18n.t("logs.temp_files_cleaned", count=0))
    
    def _save_temp_paths_to_db(self):
        """V4.0.5: 保留临时文件时，将路径写入数据库的 temp_jpeg_path 列"""
        if not self.temp_converted_jpegs:
            return
        
        saved_count = 0
        for rel_path in self.temp_converted_jpegs:
            # rel_path 格式: .superpicky/cache/XXXX.jpg
            # 提取原始文件前缀 (去掉路径和扩展名)
            basename = os.path.basename(rel_path)
            file_prefix = os.path.splitext(basename)[0]
            
            try:
                if hasattr(self, 'report_db') and self.report_db:
                    self.report_db.update_photo(file_prefix, {
                        'temp_jpeg_path': rel_path
                    })
                    saved_count += 1
            except Exception as e:
                self._log(self.i18n.t("logs.cache_path_save_failed", prefix=file_prefix, e=e), "warning")
        
        if saved_count > 0:
            self._log(self.i18n.t("logs.cache_paths_saved", count=saved_count))

    def _cleanup_expired_cache(self):
        """V4.3: 已移除基于天数的定期清理（auto_cleanup_days 已删除）。
        缓存保留与否由 keep_temp_files 控制，此方法保留为空操作以兼容调用方。"""
        pass
