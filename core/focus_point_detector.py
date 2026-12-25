#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Focus Point Detector - 对焦点检测器
用于从 Nikon Z8/Z9 RAW 文件中提取对焦点坐标，并验证是否落在鸟的 Bounding Box 内

支持功能：
- 读取 Nikon MakerNotes 中的对焦数据
- 坐标归一化 (0.0-1.0)
- 竖拍旋转处理
- DX 裁切修正
- 与 YOLO Bounding Box 碰撞检测
"""

from collections import OrderedDict
from dataclasses import dataclass
from typing import Iterable, Optional, Tuple
import json
import math
import numpy as np
import sys
import os
import threading
from tools.exiftool_manager import get_exiftool_manager


# ExifTool management consolidated into tools/exiftool_manager.py (V4.0.7)


@dataclass
class FocusPointResult:
    """对焦点检测结果"""
    x: float                    # 归一化 X 坐标 (0.0-1.0)
    y: float                    # 归一化 Y 坐标 (0.0-1.0)
    raw_x: int                  # 原始像素 X 坐标
    raw_y: int                  # 原始像素 Y 坐标
    area_width: int             # 对焦区域宽度
    area_height: int            # 对焦区域高度
    af_mode: str                # AF 模式 (AF-C, AF-S 等)
    area_mode: str              # 区域模式 (Auto, 3D-Tracking 等)
    focus_result: any           # 合焦结果 (1=Focus 或 "Focus")
    is_valid: bool              # 是否有效对焦数据
    
    @property
    def is_focused(self) -> bool:
        """是否成功合焦 (FocusResult: 1=Focus, 其他=未合焦)"""
        # ExifTool -n 返回数值: 1 = Focus
        if isinstance(self.focus_result, (int, float)):
            return int(self.focus_result) == 1
        return str(self.focus_result).lower() == 'focus'


# 手动对焦在 ExifTool -n 下的取值：(厂商名片段, FocusMode 第一个数)。
# 依据 ExifTool 各品牌的 FocusMode 对照表；尼康返回文字，不在表里。
# app/src-tauri/src/focus.rs 的 is_manual_mode 是同一张表，改动要同步。
# FocusMode values that mean manual focus under ExifTool -n, from its per-brand
# tables (Nikon returns text). Keep is_manual_mode in focus.rs in step.
_MANUAL_FOCUS_VALUES: Tuple[Tuple[str, frozenset], ...] = (
    ('PANASONIC', frozenset({2})),
    ('CANON', frozenset({3, 6})),
    ('FUJI', frozenset({1})),
    ('SONY', frozenset({0})),
    ('OLYMPUS', frozenset({10})),
    ('OM DIGITAL', frozenset({10})),
)


def is_manual_focus_mode(make: object, focus_mode: object) -> bool:
    """
    判断 EXIF 的对焦模式是不是手动对焦。

    -n 读取时除尼康外都是数字，而且同一个数字在各品牌含义不同，必须连厂商一起判断。
    自动对焦后再手动微调（索尼 DMF、奥林巴斯 S-AF+MF）仍算自动对焦。

    参数:
    make (object): EXIF 的 Make
    focus_mode (object): EXIF 的 FocusMode，数字或文字；奥林巴斯是 "10 16" 这样的两个数

    返回:
    bool: 手动对焦为 True；取值缺失或不认识时为 False

    Whether an EXIF FocusMode means manual focus. Under -n it is a number for every
    brand but Nikon, and the numbers differ per brand, so the make is needed.
    Autofocus with a manual touch-up (Sony DMF, Olympus S-AF+MF) counts as autofocus.

    Parameters:
    make (object): EXIF Make
    focus_mode (object): EXIF FocusMode, number or text ("10 16" on Olympus)

    Return:
    bool: True for manual focus; False when missing or unknown
    """
    text = str(focus_mode if focus_mode is not None else '').strip().upper()
    if not text:
        return False
    if 'MF' in text or 'MANUAL' in text or text == 'M':
        return True
    try:
        value = int(text.split()[0])
    except ValueError:
        return False
    make_text = str(make or '').upper()
    return any(name in make_text and value in values for name, values in _MANUAL_FOCUS_VALUES)


class FocusPointDetector:
    """
    对焦点检测器 - 多相机品牌支持
    
    支持相机:
    - Nikon Z8/Z9/Z6/Z7 + D 系列 (NEF/NRW) ✅
    - Sony A1/A7R5/A7M4/A9/A6xxx (ARW) ✅
    - Canon R1/R3/R5/R6/R7/R8 + EOS 系列 (CR3/CR2) ✅
    - Olympus/OM System OM-1/OM-5/E-M1 (ORF) ✅
    - Fujifilm X-T5/X-H2/GFX (RAF) ✅
    - Panasonic S5/GH6/G9 (RW2) ✅
    """
    
    # 通用标签 + 各品牌特有标签
    COMMON_TAGS = ['Make', 'Model', 'FocusMode', 'Orientation']
    
    NIKON_TAGS = [
        'AFAreaMode',
        'AFAreaXPosition',
        'AFAreaYPosition',
        'AFAreaWidth',
        'AFAreaHeight',
        'AFImageWidth',
        'AFImageHeight',
        'FocusResult',
        'CropArea',
        'CropHiSpeed',  # V4.2: DX Crop 模式的正确偏移信息
    ]
    
    SONY_TAGS = [
        'FocusLocation',
        'AFAreaMode',
        'FocusFrameSize',
    ]
    
    # Canon: 基于 Focus-Points 仓库分析
    # 坐标是从图像中心偏移的！需要 +imageWidth/2 和 +imageHeight/2
    CANON_TAGS = [
        'AFAreaMode',
        'AFPointsInFocus',      # 合焦点索引 (0-based, 逗号分隔)
        'AFAreaXPositions',     # X 坐标列表 (空格分隔, 从中心偏移)
        'AFAreaYPositions',     # Y 坐标列表 (空格分隔, 从中心偏移)
        'AFAreaWidths',         # 对焦框宽度列表
        'AFAreaHeights',        # 对焦框高度列表
        'AFImageWidth',         # AF 图像宽度
        'AFImageHeight',        # AF 图像高度
        'ExifImageWidth',       # 备用图像宽度
        'ExifImageHeight',      # 备用图像高度
    ]
    
    # Olympus/OM System: 基于 Focus-Points 仓库分析
    # 新 OM 系统: AF Frame Size + AF Focus Area
    # 旧 Olympus: AF Point Selected (归一化 0-1)
    OLYMPUS_TAGS = [
        'AFPointSelected',      # 归一化坐标 "x y" (0.0-1.0)
        'AFFrameSize',          # AF 框尺寸 "w h"
        'AFFocusArea',          # 对焦区域 "x y w h"
        'AFSelectedArea',       # 选择区域
        'AFAreaMode',
        'ExifImageWidth',
        'ExifImageHeight',
    ]
    
    # Fujifilm: 基于 Focus-Points 仓库分析
    # Focus Pixel: 像素坐标 "x y" (基于 RawImageCroppedSize)
    FUJIFILM_TAGS = [
        'FocusPixel',           # 像素坐标 "x y"
        'FocusMode',
        'AFMode',
        'AFAreaMode',
        'RawImageCroppedSize',  # V3.9: 正确尺寸 (如 7728x5152)
        'ExifImageWidth',       # 备用
        'ExifImageHeight',      # 备用
    ]
    
    # Panasonic: 基于 Focus-Points 仓库分析  
    # AF Point Position: 归一化坐标 "0.x 0.y" (0.0-1.0)
    PANASONIC_TAGS = [
        'AFPointPosition',      # 归一化坐标 "0.5 0.5"
        'AFAreaSize',           # 对焦框尺寸 (归一化)
        'FocusMode',
        'AFAreaMode',
        'ExifImageWidth',
        'ExifImageHeight',
    ]
    
    # 详情元数据标签：结果浏览器展示用的相机 / GPS / IPTC 字段。
    # 由 core/photo_processor._read_all_exif_metadata 复用，避免两处各写一份清单后漂移。
    # Detail metadata tags for the result browser; core/photo_processor reuses this
    # tuple so the two tag lists cannot drift apart.
    DETAIL_TAGS = [
        # 相机设置 / Camera settings
        'ISO', 'ShutterSpeed', 'Aperture', 'FocalLength',
        'FocalLengthIn35mmFormat', 'Model', 'LensModel',
        # GPS
        'GPSLatitude', 'GPSLongitude', 'GPSAltitude',
        # IPTC 元数据 / IPTC metadata
        'Title', 'Caption-Abstract', 'City', 'State', 'Country',
        # 时间 / Timestamp
        'DateTimeOriginal',
    ]

    # 合并读取缓存上限（按文件数）。
    #
    # 取值依据（实测，128 张 ARW 一批）：
    #   - 单条目 pickled 约 511 字节，1024 条约 0.5 MB，内存代价可忽略；
    #   - sp-exif-prefetch 预取线程读 EXIF 约 60 ms/张，主处理循环约 270 ms/张，
    #     预取会跑到主线程前面，因此上限必须能容纳「未消费的预取窗口」；
    #   - 上限 64 时该批出现 106 次缓存未命中（合并读从 128 次膨胀到 234 次），
    #     上限 256/512 时稳定在 128 次（每张正好一次）。
    # 上限仍是必需的：长时间运行的应用不能让缓存随处理过的照片数无限增长。
    # Bound is required (no unbounded growth in a long-lived app) but must be large
    # enough for the prefetch window: 64 entries caused 106 misses on a 128-photo
    # batch, while 256+ entries gave exactly one merged read per photo.
    _EXIF_CACHE_MAX_ENTRIES = 1024

    # 合并读取超集：通用 + 全部品牌 + 详情标签，去重后 47 个。
    # 原本 detect() 读通用、_detect_*() 读品牌、_read_all_exif_metadata() 读详情，
    # 同一张照片要开 3 次 exiftool 进程往返；exiftool 的成本主要在「每次完整解析 ARW」，
    # 与标签数量几乎无关（实测 21ms@1 标签 / 43ms@16 标签 / 28ms@47 标签），
    # 因此一次读全部、再按调用方需要裁剪，是等价的 2.6x 提速。
    # Superset for one-shot reads: common + every brand + detail tags (47 unique).
    # exiftool's cost is per-file ARW parsing, not per-tag, so reading the superset
    # once and slicing it per caller is equivalent and ~2.6x faster.
    MERGED_TAGS = list(dict.fromkeys(
        COMMON_TAGS + NIKON_TAGS + SONY_TAGS + CANON_TAGS
        + OLYMPUS_TAGS + FUJIFILM_TAGS + PANASONIC_TAGS + DETAIL_TAGS
    ))

    def __init__(self):
        """
        初始化检测器 (V4.2.1: 使用统一的 ExifToolManager)

        V4.x: 建立「合并读取」缓存。详情 / 通用 / 品牌标签原本需要三次
        exiftool 往返（实测 159.1 ms/张），合并成一次后约 62 ms/张。
        V4.x: prepares the merged-read cache. Detail / common / brand tags used to
        cost three exiftool round-trips (measured 159.1 ms/photo); one merged read
        of the superset costs ~62 ms.
        """
        self._ensure_cache()
    
    def detect(self, raw_path: str) -> Optional[FocusPointResult]:
        """
        检测对焦点
        
        Args:
            raw_path: RAW 文件路径 (NEF/ARW/CR3/ORF)
            
        Returns:
            FocusPointResult 或 None (无对焦数据)
        """
        # 先读取通用标签确定相机品牌
        exif_data = self.read_exif(raw_path, self.COMMON_TAGS)
        if exif_data is None:
            return None
        
        make = str(exif_data.get('Make', '')).upper()
        
        # 根据品牌选择解析方法
        if 'NIKON' in make:
            return self._detect_nikon(raw_path, exif_data)
        elif 'SONY' in make:
            return self._detect_sony(raw_path, exif_data)
        elif 'CANON' in make:
            return self._detect_canon(raw_path, exif_data)
        elif 'OLYMPUS' in make or 'OM DIGITAL' in make:
            return self._detect_olympus(raw_path, exif_data)
        elif 'FUJIFILM' in make or 'FUJI' in make:
            return self._detect_fujifilm(raw_path, exif_data)
        elif 'PANASONIC' in make:
            return self._detect_panasonic(raw_path, exif_data)
        else:
            return None  # 不支持的相机品牌
    
    def _detect_nikon(self, raw_path: str, common_data: dict) -> Optional[FocusPointResult]:
        """Nikon Z8/Z9 对焦点检测"""
        exif_data = self.read_exif(raw_path, self.NIKON_TAGS)
        if exif_data is None:
            return None
        exif_data.update(common_data)
        
        # 检查是否为 AF 模式
        focus_mode = str(exif_data.get('FocusMode', '')).strip()
        if not focus_mode or is_manual_focus_mode(exif_data.get('Make'), focus_mode):
            return None  # 手动对焦无数据
        
        # 获取对焦坐标
        af_x = exif_data.get('AFAreaXPosition')
        af_y = exif_data.get('AFAreaYPosition')
        af_img_w = exif_data.get('AFImageWidth')
        af_img_h = exif_data.get('AFImageHeight')
        
        if af_x is None or af_y is None or af_img_w is None or af_img_h is None:
            return None  # 缺少关键数据
        
        try:
            raw_x = int(af_x)
            raw_y = int(af_y)
            img_w = int(af_img_w)
            img_h = int(af_img_h)
        except (ValueError, TypeError):
            return None
        
        # 处理 DX 裁切
        raw_x, raw_y, img_w, img_h = self._apply_crop_correction(
            raw_x, raw_y, img_w, img_h, exif_data
        )
        
        # 归一化坐标
        norm_x = raw_x / img_w if img_w > 0 else 0.5
        norm_y = raw_y / img_h if img_h > 0 else 0.5
        
        # 处理竖拍旋转
        orientation = exif_data.get('Orientation', 1)
        norm_x, norm_y = self._apply_orientation_correction(norm_x, norm_y, orientation)
        
        # 获取其他信息
        area_w = int(exif_data.get('AFAreaWidth', 0))
        area_h = int(exif_data.get('AFAreaHeight', 0))
        area_mode = str(exif_data.get('AFAreaMode', 'Unknown'))
        focus_result = exif_data.get('FocusResult', 1)  # Nikon: 1=Focus
        
        return FocusPointResult(
            x=norm_x,
            y=norm_y,
            raw_x=raw_x,
            raw_y=raw_y,
            area_width=area_w,
            area_height=area_h,
            af_mode=focus_mode,
            area_mode=area_mode,
            focus_result=focus_result,
            is_valid=True
        )
    
    def _detect_sony(self, raw_path: str, common_data: dict) -> Optional[FocusPointResult]:
        """Sony A1/A7R5/A7M4 对焦点检测"""
        exif_data = self.read_exif(raw_path, self.SONY_TAGS)
        if exif_data is None:
            return None
        exif_data.update(common_data)
        
        # 检查是否为 AF 模式
        focus_mode = str(exif_data.get('FocusMode', '')).strip()
        # Sony FocusMode: 0=手动, 2=AF-S, 3=AF-C, 4=AF-A, 6=DMF（老机型 1=AF-S）
        # Sony FocusMode: 0=manual, 2=AF-S, 3=AF-C, 4=AF-A, 6=DMF (1=AF-S on older bodies)
        if is_manual_focus_mode(exif_data.get('Make'), focus_mode):
            return None  # 手动对焦无数据
        
        # Sony FocusLocation 格式: "imgW imgH focusX focusY"
        focus_location = exif_data.get('FocusLocation', '')
        if not focus_location:
            return None
        
        try:
            parts = str(focus_location).split()
            if len(parts) >= 4:
                img_w = int(parts[0])
                img_h = int(parts[1])
                raw_x = int(parts[2])
                raw_y = int(parts[3])
            else:
                return None
        except (ValueError, IndexError):
            return None
        
        # 归一化坐标
        norm_x = raw_x / img_w if img_w > 0 else 0.5
        norm_y = raw_y / img_h if img_h > 0 else 0.5
        
        # 处理竖拍旋转
        orientation = exif_data.get('Orientation', 1)
        norm_x, norm_y = self._apply_orientation_correction(norm_x, norm_y, orientation)
        
        # 获取对焦框大小 + 合焦标志
        # FocusFrameSize 格式（-n 模式）: "width height validity_flag"
        # 第 3 个值：0 = 焦框无效 (n/a)，非 0 = 焦框有效 → 用作合焦标志
        frame_size = exif_data.get('FocusFrameSize', '')
        area_w, area_h = 0, 0
        focus_result = 1  # 默认合焦（无法获取标志时保守假设）
        if frame_size:
            try:
                fs_parts = str(frame_size).split()
                if len(fs_parts) >= 2:
                    area_w = int(fs_parts[0])
                    area_h = int(fs_parts[1])
                if len(fs_parts) >= 3:
                    focus_result = 1 if int(fs_parts[2]) != 0 else 0
            except (ValueError, IndexError):
                pass

        area_mode = str(exif_data.get('AFAreaMode', 'Unknown'))

        return FocusPointResult(
            x=norm_x,
            y=norm_y,
            raw_x=raw_x,
            raw_y=raw_y,
            area_width=area_w,
            area_height=area_h,
            af_mode=focus_mode,
            area_mode=area_mode,
            focus_result=focus_result,
            is_valid=True
        )
    
    def _detect_canon(self, raw_path: str, common_data: dict) -> Optional[FocusPointResult]:
        """
        Canon EOS R 系列 / DSLR 对焦点检测
        
        Canon 坐标系统: 从图像中心偏移！
        实际坐标 = 中心 + 偏移量
        """
        exif_data = self.read_exif(raw_path, self.CANON_TAGS)
        if exif_data is None:
            return None
        exif_data.update(common_data)
        
        # 检查 AF 模式
        focus_mode = str(exif_data.get('FocusMode', '')).strip()
        if is_manual_focus_mode(exif_data.get('Make'), focus_mode):
            return None
        
        # 获取图像尺寸
        img_w = exif_data.get('AFImageWidth') or exif_data.get('ExifImageWidth')
        img_h = exif_data.get('AFImageHeight') or exif_data.get('ExifImageHeight')
        if img_w is None or img_h is None:
            return None
        img_w, img_h = int(img_w), int(img_h)
        
        # 获取对焦点坐标列表
        x_positions = exif_data.get('AFAreaXPositions', '')
        y_positions = exif_data.get('AFAreaYPositions', '')
        if not x_positions or not y_positions:
            return None
        
        try:
            x_list = [int(x) for x in str(x_positions).split()]
            y_list = [int(y) for y in str(y_positions).split()]
        except (ValueError, AttributeError):
            return None
        
        if not x_list or not y_list:
            return None
        
        # 获取合焦点索引
        # exiftool -n 模式下 AFPointsInFocus 返回空格分隔的位掩码数组，例如 '1 0 0 0 ...'
        # 其中值为 1 的位的下标即合焦 AF 点的索引（第0位=1 表示 AF点0合焦）
        # 也兼容少数相机返回逗号分隔索引列表的情况
        af_points_in_focus = exif_data.get('AFPointsInFocus', '')
        focus_indices = []
        if af_points_in_focus is not None and str(af_points_in_focus).strip():
            af_str = str(af_points_in_focus).strip()
            try:
                if ',' in af_str:
                    # 逗号分隔的索引列表：'0,1' → [0, 1]
                    focus_indices = [int(i.strip()) for i in af_str.split(',') if i.strip().isdigit()]
                else:
                    # 空格分隔的位掩码数组：'1 0 0 0 ...' → 找值为1的下标
                    values = af_str.split()
                    focus_indices = [i for i, v in enumerate(values) if v in ('1', '1.0')]
            except (ValueError, IndexError):
                focus_indices = []
        
        # 如果有合焦点，使用第一个合焦点；否则使用第一个点
        if focus_indices and focus_indices[0] < len(x_list):
            idx = focus_indices[0]
        else:
            idx = 0
        
        # Canon 坐标从中心偏移
        # X: 正值向右，负值向左 → 正常相加
        # Y: 取决于相机类型：
        #   - 紧凑型相机（PowerShot/IXUS）: yDirection = 1（正常方向）
        #   - EOS 系列（DSLR/无反）: yDirection = -1（Y轴反转）
        # 参考: Focus-Points 项目 CanonDelegates.lua
        
        # 检测是否为紧凑型相机
        model = str(common_data.get('Model', '')).upper()
        is_compact = 'POWERSHOT' in model or 'IXUS' in model or 'ELPH' in model
        y_direction = 1 if is_compact else -1  # 紧凑型: +1, EOS: -1
        
        raw_x = img_w // 2 + x_list[idx]
        raw_y = img_h // 2 + (y_list[idx] * y_direction)
        
        # 归一化坐标
        norm_x = raw_x / img_w if img_w > 0 else 0.5
        norm_y = raw_y / img_h if img_h > 0 else 0.5
        
        # 处理竖拍旋转
        orientation = exif_data.get('Orientation', 1)
        norm_x, norm_y = self._apply_orientation_correction(norm_x, norm_y, orientation)
        
        # 获取对焦框尺寸
        widths = exif_data.get('AFAreaWidths', '')
        heights = exif_data.get('AFAreaHeights', '')
        area_w, area_h = 0, 0
        try:
            if widths:
                w_list = [int(w) for w in str(widths).split()]
                area_w = w_list[idx] if idx < len(w_list) else w_list[0] if w_list else 0
            if heights:
                h_list = [int(h) for h in str(heights).split()]
                area_h = h_list[idx] if idx < len(h_list) else h_list[0] if h_list else 0
        except (ValueError, IndexError):
            pass
        
        area_mode = str(exif_data.get('AFAreaMode', 'Unknown'))
        
        return FocusPointResult(
            x=norm_x,
            y=norm_y,
            raw_x=raw_x,
            raw_y=raw_y,
            area_width=area_w,
            area_height=area_h,
            af_mode=focus_mode,
            area_mode=area_mode,
            focus_result=1 if focus_indices else 0,  # 有合焦点则合焦
            is_valid=True
        )
    
    def _detect_olympus(self, raw_path: str, common_data: dict) -> Optional[FocusPointResult]:
        """
        Olympus/OM System 对焦点检测
        
        Olympus 坐标系统:
        - AF Point Selected: 归一化坐标 "x y" (0.0-1.0)
        - AF Focus Area: 像素坐标 "x y w h"
        """
        exif_data = self.read_exif(raw_path, self.OLYMPUS_TAGS)
        if exif_data is None:
            return None
        exif_data.update(common_data)
        
        # 检查 AF 模式
        focus_mode = str(exif_data.get('FocusMode', '')).strip()
        if is_manual_focus_mode(exif_data.get('Make'), focus_mode):
            return None
        
        # 获取图像尺寸
        img_w = exif_data.get('ExifImageWidth')
        img_h = exif_data.get('ExifImageHeight')
        
        # 尝试方法 1: AF Point Selected (归一化坐标)
        af_point_selected = exif_data.get('AFPointSelected', '')
        # 全 0 是「没有对焦点」，不是左上角 / All zeros mean "no point", not the top-left corner
        if af_point_selected and set(str(af_point_selected).split()) != {'0'}:
            try:
                parts = str(af_point_selected).split()
                if len(parts) >= 2:
                    norm_x = float(parts[0])
                    norm_y = float(parts[1])
                    
                    # 检查是否为百分比格式
                    if '%' in str(af_point_selected):
                        # 格式如 "(50%,50%)"
                        import re
                        match = re.search(r'\((\d+)%,(\d+)', str(af_point_selected))
                        if match:
                            norm_x = int(match.group(1)) / 100
                            norm_y = int(match.group(2)) / 100
                    
                    # 计算像素坐标
                    if img_w and img_h:
                        raw_x = int(norm_x * int(img_w))
                        raw_y = int(norm_y * int(img_h))
                    else:
                        raw_x, raw_y = 0, 0
                    
                    # 处理竖拍旋转
                    orientation = exif_data.get('Orientation', 1)
                    norm_x, norm_y = self._apply_orientation_correction(norm_x, norm_y, orientation)
                    
                    area_mode = str(exif_data.get('AFAreaMode', 'Unknown'))
                    
                    return FocusPointResult(
                        x=norm_x,
                        y=norm_y,
                        raw_x=raw_x,
                        raw_y=raw_y,
                        area_width=0,
                        area_height=0,
                        af_mode=focus_mode,
                        area_mode=area_mode,
                        focus_result=1,
                        is_valid=True
                    )
            except (ValueError, IndexError):
                pass
        
        # 尝试方法 2: AF Focus Area (像素坐标)
        af_focus_area = exif_data.get('AFFocusArea', '')
        af_frame_size = exif_data.get('AFFrameSize', '')
        if af_focus_area and af_frame_size:
            try:
                area_parts = str(af_focus_area).split()
                frame_parts = str(af_frame_size).split()
                
                if len(area_parts) >= 4 and len(frame_parts) >= 2:
                    frame_w = int(frame_parts[0])
                    frame_h = int(frame_parts[1])
                    area_x = int(area_parts[0])
                    area_y = int(area_parts[1])
                    area_w = int(area_parts[2])
                    area_h = int(area_parts[3])
                    if not any((area_x, area_y, area_w, area_h)):
                        return None  # 相机没有记录对焦点 / the camera recorded no point
                    
                    # 计算中心点并归一化
                    center_x = area_x + area_w // 2
                    center_y = area_y + area_h // 2
                    norm_x = center_x / frame_w if frame_w > 0 else 0.5
                    norm_y = center_y / frame_h if frame_h > 0 else 0.5
                    
                    # 处理竖拍旋转
                    orientation = exif_data.get('Orientation', 1)
                    norm_x, norm_y = self._apply_orientation_correction(norm_x, norm_y, orientation)
                    
                    area_mode = str(exif_data.get('AFAreaMode', 'Unknown'))
                    
                    return FocusPointResult(
                        x=norm_x,
                        y=norm_y,
                        raw_x=center_x,
                        raw_y=center_y,
                        area_width=area_w,
                        area_height=area_h,
                        af_mode=focus_mode,
                        area_mode=area_mode,
                        focus_result=1,
                        is_valid=True
                    )
            except (ValueError, IndexError):
                pass
        
        return None
    
    def _detect_fujifilm(self, raw_path: str, common_data: dict) -> Optional[FocusPointResult]:
        """
        Fujifilm X/GFX 系列对焦点检测
        
        Fujifilm 坐标系统:
        - Focus Pixel: 像素坐标 "x y"
        """
        exif_data = self.read_exif(raw_path, self.FUJIFILM_TAGS)
        if exif_data is None:
            return None
        exif_data.update(common_data)
        
        # 检查 AF 模式
        focus_mode = str(exif_data.get('FocusMode', '')).strip()
        if is_manual_focus_mode(exif_data.get('Make'), focus_mode):
            return None
        
        # 获取 Focus Pixel
        focus_pixel = exif_data.get('FocusPixel', '')
        if not focus_pixel:
            return None
        
        try:
            parts = str(focus_pixel).split()
            if len(parts) >= 2:
                raw_x = int(parts[0])
                raw_y = int(parts[1])
            else:
                return None
        except (ValueError, IndexError):
            return None
        
        # 获取图像尺寸
        # 重要：富士 FocusPixel 的坐标系是相机内嵌 JPEG 预览图的尺寸（如 4416×2944），
        # 而不是 RAW 全尺寸（如 7728×5152）。
        # V3.9 曾错误地使用 RawImageCroppedSize（7728×5152）作为分母，
        # 导致归一化坐标从正确的 ~0.50 偏移到错误的 ~0.29，焦点显示严重错位。
        # 正确做法：直接用 ExifImageWidth/Height（相机写入的内嵌预览 JPEG 尺寸）作为分母。
        img_w = exif_data.get('ExifImageWidth')
        img_h = exif_data.get('ExifImageHeight')
        

        if img_w is None or img_h is None:
            return None
        img_w, img_h = int(img_w), int(img_h)
        
        # 归一化坐标
        norm_x = raw_x / img_w if img_w > 0 else 0.5
        norm_y = raw_y / img_h if img_h > 0 else 0.5
        
        # 处理竖拍旋转
        orientation = exif_data.get('Orientation', 1)
        norm_x, norm_y = self._apply_orientation_correction(norm_x, norm_y, orientation)
        
        area_mode = str(exif_data.get('AFAreaMode') or exif_data.get('AFMode', 'Unknown'))
        
        return FocusPointResult(
            x=norm_x,
            y=norm_y,
            raw_x=raw_x,
            raw_y=raw_y,
            area_width=0,
            area_height=0,
            af_mode=focus_mode,
            area_mode=area_mode,
            focus_result=1,
            is_valid=True
        )
    
    def _detect_panasonic(self, raw_path: str, common_data: dict) -> Optional[FocusPointResult]:
        """
        Panasonic LUMIX S/G 系列对焦点检测
        
        Panasonic 坐标系统:
        - AF Point Position: 归一化坐标 "0.5 0.5" (0.0-1.0)
        """
        exif_data = self.read_exif(raw_path, self.PANASONIC_TAGS)
        if exif_data is None:
            return None
        exif_data.update(common_data)
        
        # 检查 AF 模式
        focus_mode = str(exif_data.get('FocusMode', '')).strip()
        if is_manual_focus_mode(exif_data.get('Make'), focus_mode):
            return None
        
        # 获取 AF Point Position (归一化坐标)
        af_point_position = exif_data.get('AFPointPosition', '')
        if not af_point_position:
            return None
        
        try:
            parts = str(af_point_position).split()
            if len(parts) >= 2:
                norm_x = float(parts[0])
                norm_y = float(parts[1])
            else:
                return None
        except (ValueError, IndexError):
            return None

        # 坐标应在 0–1 之间；「没有对焦点」记为 4194303.999 或 16777216
        # Coordinates are 0-1; "no point" is stored as 4194303.999 or 16777216
        if not (0.0 <= norm_x <= 1.0 and 0.0 <= norm_y <= 1.0):
            return None
        
        # 获取图像尺寸计算像素坐标
        img_w = exif_data.get('ExifImageWidth')
        img_h = exif_data.get('ExifImageHeight')
        if img_w and img_h:
            raw_x = int(norm_x * int(img_w))
            raw_y = int(norm_y * int(img_h))
        else:
            raw_x, raw_y = 0, 0
        
        # 处理竖拍旋转
        orientation = exif_data.get('Orientation', 1)
        norm_x, norm_y = self._apply_orientation_correction(norm_x, norm_y, orientation)
        
        # 获取对焦框尺寸
        area_w, area_h = 0, 0
        af_area_size = exif_data.get('AFAreaSize', '')
        if af_area_size and img_w and img_h:
            try:
                size_parts = str(af_area_size).split()
                if len(size_parts) >= 2:
                    area_w = int(float(size_parts[0]) * int(img_w))
                    area_h = int(float(size_parts[1]) * int(img_h))
            except (ValueError, IndexError):
                pass
        
        area_mode = str(exif_data.get('AFAreaMode', 'Unknown'))
        
        return FocusPointResult(
            x=norm_x,
            y=norm_y,
            raw_x=raw_x,
            raw_y=raw_y,
            area_width=area_w,
            area_height=area_h,
            af_mode=focus_mode,
            area_mode=area_mode,
            focus_result=1,
            is_valid=True
        )
    
    def _ensure_cache(self) -> None:
        """
        惰性建立合并读取缓存（线程安全）。

        允许通过 object.__new__(FocusPointDetector) 绕过 __init__ 构造实例的
        既有调用方式（见 tests/test_raw_embed_integrity_check.py 的 _manager 工厂），
        因此缓存相关的状态一律在此处按需初始化，不假设 __init__ 一定执行过。

        Lazily creates the merged-read cache. Some existing call sites bypass
        __init__ via object.__new__, so cache state is always initialised here.
        """
        if getattr(self, "_exif_cache", None) is None:
            self._exif_cache: "OrderedDict[str, Tuple[Tuple[int, int], dict]]" = OrderedDict()
            self._exif_cache_lock = threading.RLock()

    def invalidate_cache(self, file_path: Optional[str] = None) -> None:
        """
        使合并读取缓存失效。

        在写回元数据（评分 / Title / Caption / GPS 等）之后必须调用，
        否则同一文件后续读取会命中写之前的旧值。
        Must be called after metadata writes; otherwise later reads of the same
        file would return pre-write values from the cache.

        参数:
        file_path (Optional[str]): 指定文件则只失效该文件的条目；
                                   为 None 则清空整个缓存。
                                   A path evicts only that file; None clears everything.
        """
        self._ensure_cache()
        with self._exif_cache_lock:
            if file_path is None:
                self._exif_cache.clear()
                return
            if not isinstance(file_path, str) or not file_path.strip():
                return
            self._exif_cache.pop(self._cache_key(file_path), None)

    @staticmethod
    def _cache_key(file_path: str) -> str:
        """
        生成缓存键：绝对路径 + 大小写归一（Windows 下同一文件的不同写法会命中同一条）。

        Builds the cache key: absolute, case-normalised path.
        """
        return os.path.normcase(os.path.abspath(file_path))

    @staticmethod
    def _file_signature(file_path: str) -> Optional[Tuple[int, int]]:
        """
        文件签名：(修改时间纳秒, 字节数)，用来判断缓存条目是否已被外部改写。

        参数:
        file_path (str): 文件路径

        返回:
        Optional[Tuple[int, int]]: 签名；stat 失败返回 None（调用方据此不缓存）

        File signature (mtime in ns, size) used to detect outside edits; None when
        the file cannot be stat'ed, in which case the caller does not cache.
        """
        try:
            st = os.stat(file_path)
        except OSError:
            return None
        return (st.st_mtime_ns, st.st_size)

    def _read_merged_exif(self, file_path: str) -> Optional[dict]:
        """
        读取合并超集（带缓存）。

        返回的是 exiftool 原始字典的副本语义（调用方可以随意修改）；
        缓存内部始终保存一份未被就地修改的副本。
        Returns the superset as a caller-owned dict; the cache keeps its own copy.

        参数:
        file_path (str): 已确认为非空且存在的文件路径 / validated existing path

        返回:
        Optional[dict]: 全量标签字典（缺失标签不出现）；读取失败返回 None
        """
        self._ensure_cache()
        key = self._cache_key(file_path)
        # 文件签名（修改时间 + 大小）随条目一起存：缓存在整个应用进程里有效，失效钩子
        # 只覆盖本程序自己的写入，Lightroom 等外部软件改写文件不会通知我们，只能靠签名
        # 发现条目已过期（PR #174 跟进）。
        # Store the file signature with the entry: invalidation hooks only cover our own
        # writes, so an outside edit (e.g. Lightroom) is caught by the signature instead.
        signature = self._file_signature(file_path)
        with self._exif_cache_lock:
            cached = self._exif_cache.get(key)
            if cached is not None:
                cached_signature, cached_data = cached
                if signature is not None and cached_signature == signature:
                    self._exif_cache.move_to_end(key)
                    return dict(cached_data)
                # 签名不符（或取不到）：丢掉旧条目，下面重读
                # Signature mismatch (or unavailable): drop the entry and re-read
                self._exif_cache.pop(key, None)

        manager = get_exiftool_manager()
        extra_args = ['-n', '-charset', 'utf8'] + [f'-{tag}' for tag in self.MERGED_TAGS]
        merged = manager.read_metadata(file_path, extra_args=extra_args)
        if not merged:
            # 读取失败或文件无任何标签：不写入缓存，避免把「暂时性失败」永久固化
            # Do not cache failures: a transient error would otherwise stick.
            return merged
        if signature is None:
            # 取不到签名就无法判断以后是否过期，宁可不缓存
            # Without a signature staleness cannot be detected, so do not cache
            return dict(merged)

        with self._exif_cache_lock:
            self._exif_cache[key] = (signature, dict(merged))
            self._exif_cache.move_to_end(key)
            while len(self._exif_cache) > self._EXIF_CACHE_MAX_ENTRIES:
                self._exif_cache.popitem(last=False)
        return dict(merged)

    def read_exif(self, file_path: str, tags: list) -> Optional[dict]:
        """
        读取指定的 EXIF 标签 (V4.2.1: 使用统一的 ExifToolManager 常驻进程)

        这是本模块对外提供的唯一 EXIF 读取入口：读一次合并超集（47 个标签）后按 tags
        裁剪，多个模块共用同一份进程内缓存（上限 1024 条，LRU 淘汰）。之前以 _read_exif
        之名被 core/photo_processor.py 跨模块直接调用，既破坏封装又让「改私有实现」变成
        改公共契约；对外公开后调用方不必再知道缓存内部结构。
        Public EXIF read entry point: reads the merged 47-tag superset once and slices it,
        sharing one process-wide bounded cache (1024 entries, LRU). It used to be called
        cross-module as _read_exif, which made a private implementation detail a de-facto
        contract; now callers depend on a documented API instead.

        V4.x: 不再按 tags 各开一次往返，而是读一次合并超集再裁剪。
        返回字典只包含「请求且文件中确实存在」的标签（与逐标签读取的返回形态一致：
        缺失标签以「键不存在」表示，而不是 None），并且一定是调用方可就地修改的新对象
        （_detect_* 会就地 update 它）。

        V4.x: reads the merged superset once and slices it, instead of one
        round-trip per tag group. The returned dict contains only requested tags
        that actually exist in the file (missing tags are absent, not None), and
        is always a fresh mutable object because callers update it in place.

        参数:
        file_path (str): 文件路径 / file path
        tags (list): 需要的标签名列表 / requested tag names

        返回:
        Optional[dict]: 裁剪后的字典；file_path 非法、文件不存在或读取失败时返回 None
        """
        if not isinstance(file_path, str):
            return None
        file_path = file_path.strip()
        if not file_path or not os.path.exists(file_path):
            return None
        if not tags:
            return None

        merged = self._read_merged_exif(file_path)
        if merged is None:
            return None
        # 只保留调用方请求的键；缺失的标签不补 None，保持「键不存在」语义
        # Keep only requested keys; absent tags stay absent rather than None.
        return {tag: merged[tag] for tag in tags if tag in merged}
    
    def _apply_crop_correction(
        self, 
        x: int, 
        y: int, 
        img_w: int, 
        img_h: int, 
        exif_data: dict
    ) -> Tuple[int, int, int, int]:
        """
        处理 DX 裁切修正
        
        V4.2: 优先使用 CropHiSpeed（包含正确的 DX 偏移）
        CropHiSpeed 格式 (Nikon -n): "mode full_w full_h crop_w crop_h crop_left crop_top"
        例如: "2 8280 5520 5408 3608 1436 956" 表示 DX 裁切
        
        CropArea 格式: "left top width height" (通常不准确，作为后备)
        """
        # V4.2: 优先使用 CropHiSpeed（Nikon DX 裁切的正确偏移）
        crop_hi_speed = exif_data.get('CropHiSpeed', '')
        if crop_hi_speed:
            try:
                parts = str(crop_hi_speed).split()
                # 格式: mode full_w full_h crop_w crop_h crop_left crop_top
                if len(parts) >= 7:
                    crop_mode = int(parts[0])
                    full_w = int(parts[1])
                    full_h = int(parts[2])
                    crop_w = int(parts[3])
                    crop_h = int(parts[4])
                    crop_left = int(parts[5])
                    crop_top = int(parts[6])
                    
                    # mode: 0=Off, 1=高速, 2=DX 1.3x, 3=DX 1.5x 等
                    if crop_mode > 0 and crop_left > 0 and crop_top > 0:
                        # 计算对焦点在裁切区域内的相对坐标
                        # AF 坐标是基于 AFImageWidth/Height 的，需要缩放到 full_w/full_h
                        scale_x = full_w / img_w if img_w > 0 else 1.0
                        scale_y = full_h / img_h if img_h > 0 else 1.0
                        
                        # 将 AF 坐标转换到全尺寸图片坐标
                        x_full = int(x * scale_x)
                        y_full = int(y * scale_y)
                        
                        # 减去裁切偏移
                        x_crop = x_full - crop_left
                        y_crop = y_full - crop_top
                        
                        return x_crop, y_crop, crop_w, crop_h
            except (ValueError, IndexError):
                pass
        
        # 后备: 使用 CropArea
        crop_area = exif_data.get('CropArea', '')
        if not crop_area:
            return x, y, img_w, img_h
        
        try:
            parts = str(crop_area).split()
            if len(parts) >= 4:
                crop_left = int(parts[0])
                crop_top = int(parts[1])
                crop_w = int(parts[2])
                crop_h = int(parts[3])
                
                # 如果裁切区域与图像尺寸差异大于 5%，才进行修正
                if abs(crop_w - img_w) > img_w * 0.05 or abs(crop_h - img_h) > img_h * 0.05:
                    # DX 模式：坐标需要减去偏移量
                    x = x - crop_left
                    y = y - crop_top
                    img_w = crop_w
                    img_h = crop_h
        except (ValueError, IndexError):
            pass
        
        return x, y, img_w, img_h
    
    def _apply_orientation_correction(
        self, 
        x: float, 
        y: float, 
        orientation: int
    ) -> Tuple[float, float]:
        """
        处理竖拍旋转
        
        Orientation 值:
        - 1: Horizontal (正常)
        - 6: Rotate 90 CW (顺时针旋转 90°)
        - 8: Rotate 270 CW (顺时针旋转 270°)
        """
        if orientation == 6:
            # 顺时针 90°: (x, y) -> (y, 1-x)
            return y, 1.0 - x
        elif orientation == 8:
            # 顺时针 270° (逆时针 90°): (x, y) -> (1-y, x)
            return 1.0 - y, x
        else:
            return x, y


def verify_focus_in_bbox(
    focus: Optional[FocusPointResult], 
    bbox: Tuple[int, int, int, int],
    img_dims: Tuple[int, int],
    seg_mask: np.ndarray = None,
    head_center: Tuple[int, int] = None,
    head_radius: int = None,
) -> Tuple[float, float]:
    """
    验证对焦点位置，返回锐度权重和美学权重
    
    V4.0: 采用 4 层检测策略，返回两个权重：
    1. 头部区域内 → 锐度 1.1, 美学 1.0 (最佳)
    2. SEG 掩码内 → 锐度 0.9, 美学 1.0 (轻微惩罚)
    3. BBox 内 → 锐度 0.7, 美学 0.9 (中度惩罚)
    4. BBox 外 → 锐度 0.5, 美学 0.8 (严重惩罚)
    
    Args:
        focus: 对焦点检测结果
        bbox: YOLO 检测的 Bounding Box (x, y, w, h) - 左上角坐标
        img_dims: 图像尺寸 (width, height)
        seg_mask: 分割掩码（原图尺寸），可选
        head_center: 头部圆心 (x, y) 像素坐标，可选
        head_radius: 头部区域半径（像素），可选
        
    Returns:
        (sharpness_weight, topiq_weight) 权重因子元组:
        - (1.1, 1.0): 对焦点在头部区域内
        - (0.9, 1.0): 对焦点在 SEG 掩码内（但不在头部）
        - (0.8, 0.9): 对焦点在 BBox 内（但不在 SEG）
        - (0.5, 0.8): 对焦点在 BBox 外
        - (1.0, 1.0): 无对焦数据
    """
    if focus is None or not focus.is_valid:
        return (1.0, 1.0)  # 无数据，不影响评分
    
    if not focus.is_focused:
        return (0.8, 0.9)  # 未合焦，轻微惩罚
    
    # 转换对焦点为像素坐标
    img_w, img_h = img_dims
    focus_px = (int(focus.x * img_w), int(focus.y * img_h))

    # 检查是否在头部区域内
    if head_center is not None and head_radius is not None:
        dist = math.sqrt((focus_px[0] - head_center[0])**2 + (focus_px[1] - head_center[1])**2)
        if dist <= head_radius:
            return (1.1, 1.0)  # V4.0: 对焦在头部区域，锐度+10%奖励

    # 检查是否在 SEG 掩码内
    if seg_mask is not None:
        # 确保坐标在图像范围内
        fx, fy = focus_px
        if 0 <= fy < seg_mask.shape[0] and 0 <= fx < seg_mask.shape[1]:
            if seg_mask[fy, fx] > 0:
                return (0.9, 1.0)  # 对焦在鸟身上（但不在头部），轻微惩罚

    # 检查是否在 BBox 内
    bx, by, bw, bh = bbox
    in_bbox = (bx <= focus_px[0] <= bx + bw) and (by <= focus_px[1] <= by + bh)
    
    if in_bbox:
        return (0.8, 0.9)  # V4.0: BBox内，锐度×0.8，美学×0.9（远距小鸟减轻惩罚）
    else:
        return (0.5, 0.8)  # V4.0: BBox外，锐度×0.5，美学×0.8


def weights_without_focus_point(
    detector: FocusPointDetector,
    raw_path: str,
) -> Tuple[float, float]:
    """
    RAW 里没有对焦点时的 (锐度权重, 美学权重)。

    手动对焦本来就没有对焦点，不扣分；自动对焦却没有对焦点，轻微扣分。
    FocusMode 在合并读取的缓存里，不会多开一次 exiftool 往返。

    参数:
    detector (FocusPointDetector): 对焦点检测器
    raw_path (str): RAW 文件路径

    返回:
    Tuple[float, float]: 手动对焦 (1.0, 1.0)，其他情况（含读取失败）(0.7, 0.9)

    (sharpness weight, aesthetics weight) for a RAW without a focus point. Manual
    focus never has one, so there is no penalty; autofocus without one gets a mild
    penalty. FocusMode comes from the merged-read cache, not another exiftool call.

    Parameters:
    detector (FocusPointDetector): the focus point detector
    raw_path (str): path of the RAW file

    Return:
    Tuple[float, float]: (1.0, 1.0) for manual focus, else (0.7, 0.9), failed reads included
    """
    exif = detector.read_exif(raw_path, ['Make', 'FocusMode']) or {}
    if is_manual_focus_mode(exif.get('Make'), exif.get('FocusMode')):
        return (1.0, 1.0)
    return (0.7, 0.9)


def arbitrate_focus_weights(
    weights: Tuple[float, float],
    norm_sharpness: Optional[float],
    sharpness_threshold: Optional[float],
) -> Tuple[Tuple[float, float], bool]:
    """
    对焦锐度仲裁 (issue #107)：像素证据优先于 EXIF 元数据。

    几何判定结果为 BAD/WORST（锐度权重 < 0.9，元数据惩罚）时，
    若鸟头实测归一化锐度达到用户锐度阈值（与评星硬门槛同源），
    则升级为 GOOD 档权重 (0.9, 1.0)。实测数据表明 EXIF 对焦点
    会「撒谎」（Z8 12% 框外全为记录偏差而非真脱焦），而真跟丢
    的照片鸟头锐度不达标，天然免疫误赦。

    参数:
    weights (Tuple[float, float]): 几何判定的 (锐度权重, 美学权重)
    norm_sharpness (Optional[float]): ISO 归一化后的鸟头实测锐度；
        None 或 ≤0 表示无有效数据（如关键点检测失败）
    sharpness_threshold (Optional[float]): 用户锐度达标阈值

    返回:
    Tuple[Tuple[float, float], bool]: (可能升级的权重, 是否发生仲裁)

    Focus sharpness arbitration (issue #107): pixel evidence beats EXIF
    metadata. When the geometric verdict is BAD/WORST (sharpness weight
    < 0.9, a metadata-driven penalty), upgrade to GOOD-tier weights
    (0.9, 1.0) if the measured normalized head sharpness reaches the
    user's sharpness threshold (same source as the rating hard gate).
    Truly-blurred shots fail the threshold, so they keep their verdict.

    Parameters:
    weights: (sharpness_weight, topiq_weight) from the geometric check
    norm_sharpness: ISO-normalized measured head sharpness; None or <=0
        means no valid data (e.g. keypoint detection failed)
    sharpness_threshold: the user's sharpness pass threshold

    Return:
    ((possibly upgraded weights), arbitrated flag)
    """
    sharp_w, _ = weights
    # 仅仲裁元数据惩罚档（<0.9）；BEST/GOOD 不触碰
    # Only arbitrate metadata-penalty tiers (<0.9); BEST/GOOD untouched
    if sharp_w >= 0.9:
        return weights, False
    # 无有效锐度数据或阈值异常 → 保守维持原判
    # No valid sharpness data or invalid threshold -> keep the verdict
    if norm_sharpness is None or norm_sharpness <= 0:
        return weights, False
    if sharpness_threshold is None or sharpness_threshold <= 0:
        return weights, False
    if norm_sharpness >= sharpness_threshold:
        return (0.9, 1.0), True
    return weights, False


# 全局单例
_focus_detector: Optional[FocusPointDetector] = None


def get_focus_detector() -> FocusPointDetector:
    """获取对焦点检测器单例 (V4.2.1)"""
    global _focus_detector
    if _focus_detector is None:
        _focus_detector = FocusPointDetector()
    return _focus_detector


def invalidate_exif_cache(file_paths: Optional[Iterable[str]] = None) -> None:
    """失效 EXIF 合并读缓存（供跨模块在写完元数据后调用）。

    检测器把 47 个标签合并成的元数据按文件缓存 1024 条（LRU），写回元数据后
    缓存里的旧值（Title / City / Rating 等）必须作废，否则同一进程内后续读取
    会拿到写之前的快照。此函数是该失效动作的公开入口，供 tools/exiftool_manager
    的回调钩子与 core/photo_processor 的批量写路径统一调用。

    参数:
    file_paths (Optional[Iterable[str]]): 需要失效的文件路径集合；传 None 表示
        清空整张缓存表。列表里的非字符串元素（含 None）会被跳过，避免误触发
        「清空全表」语义。

    返回:
    None: 纯副作用函数；失败被吞掉——缓存只是加速手段，失效失败不会影响正确性
        的最终落盘结果，只会让下一次读取变慢。单例尚未创建时直接返回，不为失效
        动作去构造检测器（构造会触发 ExifTool 探测）。

    Invalidate the merged EXIF read cache after metadata writes.

    Parameters:
    file_paths (Optional[Iterable[str]]): Paths to invalidate; None clears the whole
        cache. Non-string entries (including None) are skipped so a mixed list can
        never be mistaken for a full-table clear.

    Return:
    None: Side-effect only; failures are swallowed. When the singleton has not been
        created yet this returns immediately instead of constructing the detector.
    """
    detector = _focus_detector
    if detector is None:
        return
    try:
        if file_paths is None:
            detector.invalidate_cache()
            return
        if isinstance(file_paths, str):
            detector.invalidate_cache(file_paths)
            return
        for file_path in file_paths:
            if isinstance(file_path, str):
                detector.invalidate_cache(file_path)
    except Exception:
        pass
