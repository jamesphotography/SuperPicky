# -*- coding: utf-8 -*-
"""
SuperPicky - 选鸟结果图片浏览器主窗口
ResultsBrowserWindow(QMainWindow): 三栏布局
  左栏: FilterPanel  — 评分/对焦/曝光/飞行/鸟种 筛选
  中栏: ThumbnailGrid — 缩略图网格（异步加载）
  右栏: DetailPanel  — 大图预览 + 元数据

入口:
  1. 主窗口菜单栏「查看结果」
  2. 处理完成后弹窗「查看选片结果」按钮
"""

import os
import subprocess
import sys
import threading
import time
import weakref
from collections import Counter
from dataclasses import replace
from datetime import datetime

from PySide6.QtWidgets import (
    QMainWindow, QWidget, QHBoxLayout, QVBoxLayout,
    QLabel, QPushButton, QStatusBar,
    QSlider, QComboBox, QMessageBox, QSizePolicy, QApplication,
    QStackedWidget, QMenu, QInputDialog, QLineEdit, QProgressDialog,
    QScrollArea, QFrame
)
from PySide6.QtCore import Qt, Signal, Slot, QProcess, QSize, QTimer, QEvent, QObject
from PySide6.QtGui import QAction, QKeyEvent, QIcon, QFont, QFontMetrics
from ui.custom_dialogs import StyledMessageBox, StyledProgressDialog
from PySide6.QtWidgets import QDialog
from ui.directory_select_dialog import DirectorySelectDialog

from ui.icon_utils import load_tinted_icon, ICON_IDLE

from ui.styles import COLORS, GLOBAL_STYLE, FONTS
from ui.combo_popup import style_combo_popup
from ui.filter_panel import FilterPanel
from ui.thumbnail_grid import ThumbnailGrid
from ui.detail_panel import DetailPanel
from ui.fullscreen_viewer import FullscreenViewer, is_permanent_delete_shortcut
from ui.comparison_viewer import ComparisonViewer
from typing import Callable, Optional

from tools.i18n import get_i18n
from tools.report_db import ReportDB, SPECIES_FILTER_OTHER
from constants import APP_VERSION


# _stack 的页面索引：0=网格 1=全屏 2=双图对比
# Page indices of the main QStackedWidget.
_PAGE_GRID = 0
_PAGE_FULLSCREEN = 1
_PAGE_COMPARISON = 2


def _photo_identity(photo: dict) -> tuple:
    return (photo.get("source_dir") or "", photo.get("filename") or "")


def _photo_db_key(photo: dict):
    source_dir = photo.get("source_dir")
    filename = photo.get("filename") or ""
    if source_dir:
        return (source_dir, filename)
    return filename


def _patch_cached_photos(photo: dict, updates: dict, *caches,
                          include_burst: bool = True) -> None:
    """
    把一批字段改动同步到照片本身与所有内存缓存列表。

    浏览器持有**三份**缓存，读它们的人各不相同，漏掉任何一份都会让界面与
    产物对不上：

      - ``_filtered_photos`` —— 当前筛选下的可见列表，缩略图网格与详情面板读它；
      - ``_all_photos``      —— 全量列表，HTML 报告、eBird 导出、「本次拍到的
        鸟种」、整种合并的取样池读它；
      - ``_raw_filtered_photos`` —— 筛选查询的原始结果，``_filtered_photos``
        是从它**逐条 dict() 拷贝**出来的（连拍折叠/展开在拷贝时成形）。只补
        拷贝不补源，用户点一下连拍组的展开/收起就会触发
        ``_update_display_list`` 重建，刚改好的值被旧值盖回去；全屏翻页用的
        导航列表（``_build_collapsed_navigation_list`` /
        ``_build_burst_sequence``）也直接读它。

    匹配范围是「这张照片 + 它所在的连拍组全部成员」：改鸟种会把整组一起改掉
    （``core.rating_mover._change_bird_species_burst`` 更新组内每条记录），只补
    被点的那一张，组里其余成员就会在报告里停在旧鸟名。

    两条匹配边界必须守住：

    - ``burst_id`` 为空时**不**按组匹配，否则所有非连拍照片（burst_id 同为
      None）会被一次全改；
    - 按组匹配时**同时比对 source_dir**。这是防御性的，不是在修一个现行缺陷：
      库里的 burst_id 确实是 per-目录 的、跨批次会撞号（见
      ``tools/merged_report_db.get_photos_by_burst_id`` 的说明），但浏览器两条
      载入路径（``_load_single`` / ``_load_merged``）都会调 ``_compute_burst_ids``
      清空重算，重算是在全量照片上做的，所以载入后的 id 在当前视图内是唯一的，
      撞号到不了这里。留这道判断是因为它几乎不要钱，而一旦重算逻辑变化、或将来
      有路径不重算就载入合并数据，只比 burst_id 就会把另一批次里同号的整组连拍
      一起改掉——那批的库与文件都没动，只有内存错，报告会凭空多出一组张冠李戴的
      记录，且界面上看不出任何异常。

    参数 / Parameters:
    photo (dict): 被改动的照片记录，会就地更新。
    updates (dict): 要写入的字段，如 ``{"bird_species_cn": "家燕"}``。
    *caches: 若干缓存列表（``_filtered_photos`` / ``_all_photos`` /
        ``_raw_filtered_photos``），可为 None。
    include_burst (bool): 是否连同连拍组其他成员一起改。默认 True，对应改鸟种
        ——core 会整组写库，只补被点的那张会让组里其余成员在报告里停在旧鸟名。
        改**星级**必须传 False：星级是逐张的（组内挑一张给 3★、其余留 1★ 正是
        选片日常），库里也只改那一条，跟着整组改会让界面与库当场分叉。

    返回 / Return:
    None: 全部就地修改。

    Apply one set of field updates to the photo and to every in-memory cache.
    The browser keeps three caches with different consumers — the grid reads
    `_filtered_photos`, the report / eBird export / session-species list /
    species-merge pool read `_all_photos`, and `_filtered_photos` itself is
    rebuilt by copying from `_raw_filtered_photos` on every burst toggle — so
    patching only some of them makes the UI and the exported artifacts
    disagree. Burst group members are matched too, because a species change
    rewrites the whole group in the DB.
    """
    burst_id = photo.get("burst_id")
    target_identity = _photo_identity(photo)
    source_dir = photo.get("source_dir") or ""

    def _matches(candidate: dict) -> bool:
        if _photo_identity(candidate) == target_identity:
            return True
        if not include_burst:
            return False
        if not burst_id or candidate.get("burst_id") != burst_id:
            return False
        # 同号还不够，必须同一批次——合并浏览时 burst_id 跨目录撞号
        # Same burst id is not enough: ids collide across merged batches.
        return (candidate.get("source_dir") or "") == source_dir

    photo.update(updates)
    for cache in caches:
        for cached in cache or []:
            if cached is not photo and _matches(cached):
                cached.update(updates)


def _coerce_photo(photo_or_filename, photo_pool: list, fallback_photo: Optional[dict] = None) -> Optional[dict]:
    if isinstance(photo_or_filename, dict):
        return photo_or_filename

    filename = photo_or_filename or ""
    if fallback_photo and fallback_photo.get("filename") == filename:
        return fallback_photo

    matches = [p for p in photo_pool if p.get("filename") == filename]
    if len(matches) == 1:
        return matches[0]
    return fallback_photo if isinstance(fallback_photo, dict) else (matches[0] if matches else None)


# 键盘打星键集(数字 0-5 + 上下箭头) / keys handled by keyboard rating
# 4/5 星是手动升星档(自动评分只产 -1..3),上限与详情面板 ▲ 和对比视图的
# 1-5 星按钮对齐——这里漏键会让事件分发直接跳过打星分支。
# 4/5 are manual-only tiers (the auto pipeline emits -1..3); the cap mirrors
# the detail panel and comparison view, and a missing key here would skip
# the rating branch entirely during dispatch.
_RATING_KEYS = (
    Qt.Key_0, Qt.Key_1, Qt.Key_2, Qt.Key_3, Qt.Key_4, Qt.Key_5,
    Qt.Key_Up, Qt.Key_Down,
)

# Ctrl(macOS 为 Command)+1…9：用设置里第 1…9 个外部应用打开当前照片（#128）
# Ctrl(Cmd)+1…9 opens the current photo with external app 1…9 (#128)
_EXTERNAL_APP_KEYS = (
    Qt.Key_1, Qt.Key_2, Qt.Key_3, Qt.Key_4, Qt.Key_5,
    Qt.Key_6, Qt.Key_7, Qt.Key_8, Qt.Key_9,
)


def _valid_external_apps() -> list:
    """
    设置里配置的外部应用中名称与路径都齐全的那些，顺序即快捷键编号。

    External apps from settings that have both a name and a path; their
    order defines the Ctrl/Cmd+N numbering.
    """
    from advanced_config import get_advanced_config
    return [a for a in get_advanced_config().get_external_apps()
            if a.get("name") and a.get("path")]


# 一次用外部应用打开超过这么多张时先确认：几百张一股脑丢给 Photoshop 会把它卡死很久
# Ask first above this many files: hundreds at once can stall an editor for minutes
_EXTERNAL_OPEN_CONFIRM_THRESHOLD = 20

# Windows 命令行总长上限 32767 字符（CreateProcess），留余量给 exe 路径与引号
# Windows caps a command line at 32767 chars (CreateProcess); keep headroom
_WIN_CMDLINE_BUDGET = 30000


def _chunk_paths_for_cmdline(filepaths: list[str], app_path: str,
                             budget: int = _WIN_CMDLINE_BUDGET) -> list[list[str]]:
    """
    把文件列表切成若干批，使每批拼成的命令行都不超过 budget 个字符。

    每个参数按「加引号 + 空格分隔」估算长度（+3）；单个超长路径也独占一批，
    绝不丢弃。

    Split filepaths into batches whose assembled command line stays within
    `budget` characters (each arg counted as quoted + separator, +3). A single
    over-long path still gets its own batch; nothing is dropped.

    参数 / Parameters:
        filepaths (list[str]): 要打开的文件 / files to open.
        app_path (str): 应用路径，计入每批长度 / app path, counted per batch.
        budget (int): 每批命令行字符上限 / per-batch character budget.

    返回 / Returns:
        list[list[str]]: 分好的批次，保持原顺序 / batches in original order.
    """
    base = len(app_path) + 3
    batches: list[list[str]] = []
    current: list[str] = []
    length = base
    for fp in filepaths:
        cost = len(fp) + 3
        if current and length + cost > budget:
            batches.append(current)
            current, length = [], base
        current.append(fp)
        length += cost
    if current:
        batches.append(current)
    return batches


def _open_with_external_app(filepaths: list[str], app_path: str) -> None:
    """
    用外部应用一次打开一个或多个文件（右键「用 XX 打开」与 Ctrl/Cmd+N 快捷键共用）。

    macOS：`open -a App f1 f2 …` 把全部文件交给同一个应用实例。
    Windows：`App.exe f1 f2 …`；路径多到超过命令行长度上限时拆成几批启动。

    Open one or more files with an external app; shared by the context menu
    and the Ctrl/Cmd+N shortcut. macOS hands every file to one app instance
    via `open -a`; Windows passes them as arguments, split into batches when
    they would exceed the command-line length limit.

    参数 / Parameters:
        filepaths (list[str]): 要打开的文件 / files to open.
        app_path (str): 设置里配置的应用路径 / configured application path.
    """
    filepaths = [fp for fp in filepaths if fp]
    if not filepaths or not app_path:
        return
    if sys.platform == "darwin":
        subprocess.Popen(["open", "-a", _resolve_app_path(app_path), *filepaths])
    elif sys.platform == "win32":
        for batch in _chunk_paths_for_cmdline(filepaths, app_path):
            QProcess.startDetached(app_path, batch)


def _photo_filepath(photo: dict, directory: str = "") -> str:
    """
    照片在磁盘上的实际文件路径：current_path（整理后）优先，original_path 兜底，
    都没有时用 directory + filename 拼。

    The photo's on-disk path: current_path first, then original_path, then
    directory + filename.

    参数 / Parameters:
        photo (dict): 照片记录（路径应已解析为绝对路径）/ photo record.
        directory (str): 最后兜底用的目录 / fallback directory.

    返回 / Returns:
        str: 文件路径，拿不到时为空串 / file path, or "" when unknown.
    """
    filepath = photo.get("current_path") or photo.get("original_path") or ""
    if not filepath:
        fn = photo.get("filename", "")
        if fn and directory:
            filepath = os.path.join(directory, fn)
    return filepath


def _external_open_paths(window, photos: list, directory: str = "") -> list[str]:
    """
    把一组照片换成要交给外部应用的文件路径（去重、保持顺序）。

    网格里的照片记录可能是相对路径，窗口有 _resolve_photo_paths 时先解析成
    绝对路径（对已是绝对路径的记录是幂等的）。

    Turn photos into the file paths to hand to an external app (deduplicated,
    order kept). Relative records are resolved via the window first.

    参数 / Parameters:
        window: 浏览器窗口（可无 _resolve_photo_paths）/ browser window.
        photos (list): 照片记录 / photo records.
        directory (str): 兜底目录 / fallback directory.

    返回 / Returns:
        list[str]: 文件路径列表 / file paths.
    """
    resolver = getattr(window, "_resolve_photo_paths", None)
    paths: list[str] = []
    seen: set[str] = set()
    for photo in photos:
        if not photo:
            continue
        if callable(resolver):
            try:
                photo = resolver(photo)
            except Exception:
                pass
        fp = _photo_filepath(photo, directory)
        if fp and fp not in seen:
            seen.add(fp)
            paths.append(fp)
    return paths


def _confirm_external_open(parent, count: int, app_name: str) -> bool:
    """
    张数超过 _EXTERNAL_OPEN_CONFIRM_THRESHOLD 时弹确认框；未超过直接放行。

    Ask before opening more than _EXTERNAL_OPEN_CONFIRM_THRESHOLD files at
    once; below that, proceed without asking.

    参数 / Parameters:
        parent: 对话框父窗口 / dialog parent.
        count (int): 将打开的张数 / number of files.
        app_name (str): 外部应用名称 / app display name.

    返回 / Returns:
        bool: 是否继续打开 / whether to proceed.
    """
    if count <= _EXTERNAL_OPEN_CONFIRM_THRESHOLD:
        return True
    i18n = get_i18n()
    reply = QMessageBox.question(
        parent,
        i18n.t("browser.open_with_confirm_title"),
        i18n.t("browser.open_with_confirm_body").format(app_name=app_name, count=count),
        QMessageBox.Yes | QMessageBox.No,
        QMessageBox.No,
    )
    return reply == QMessageBox.Yes


def _open_photos_with_app(parent, photos: list, app: dict, directory: str = "") -> bool:
    """
    用外部应用打开一组照片：解析路径 → 张数多时确认 → 启动。

    Open a set of photos with an external app: resolve paths, confirm when
    there are many, then launch.

    参数 / Parameters:
        parent: 浏览器窗口（确认框父窗口 + 路径解析）/ browser window.
        photos (list): 要打开的照片 / photos to open.
        app (dict): 外部应用配置 {"name", "path"} / app config.
        directory (str): 兜底目录 / fallback directory.

    返回 / Returns:
        bool: 是否发起了打开 / whether an open was launched.
    """
    paths = _external_open_paths(parent, photos, directory)
    if not paths:
        return False
    if not _confirm_external_open(parent, len(paths), app.get("name", "")):
        return False
    _open_with_external_app(paths, app["path"])
    return True


# 批量改星级超过这么多张时先确认（用户 2026-11-08 拍板：超过 5 张就提示）
# Confirm a batch rating change above this many photos (decided 2026-11-08)
BATCH_RATING_CONFIRM_THRESHOLD = 5


def _batch_rating_changes(targets: list, key: Optional[int] = None,
                          stars: Optional[int] = None) -> list:
    """
    算出一次批量改星级里每张照片的新星级，跳过不变的。

    两种来源：按键（数字直设 / Up、Down 各张 ±1，规则同 _rating_key_action），
    或直接给定星级 stars（右键菜单）。

    参数 / Parameters:
        targets (list): 勾选的照片 / checked photos
        key (Optional[int]): Qt 键码（数字或 Up/Down）/ Qt key code
        stars (Optional[int]): 直接设定的星级 0-5 / explicit rating

    返回 / Returns:
        list: [(photo, new_rating)]，只含星级真的会变的照片

    Compute each photo's new rating for a batch change, skipping no-ops.
    Either a key (digit sets, Up/Down step each photo, as in
    _rating_key_action) or an explicit star value (context menu).
    """
    changes = []
    for photo in targets:
        cur = photo.get("rating")
        if key is not None:
            new = _rating_key_action(key, cur)
        else:
            try:
                cur_i = int(cur) if cur is not None else None
            except (TypeError, ValueError):
                cur_i = None
            new = stars if stars is not None and stars != cur_i else None
        if new is not None:
            changes.append((photo, new))
    return changes


def _rating_key_action(key: int, current_rating) -> Optional[int]:
    """
    键盘打星决策(Paul 反馈 P0-3):数字键 0-5 直接设星;Up/Down 星级 ±1,
    钳制 0-5——-1★(无鸟)可经 Up(→0)或数字键救回,Down 减到 0 为止。

    4/5 星为手动升星档:自动评分只产 -1..3,4/5 由用户自己打出来,并各自
    对应「4星_精华」「5星_杰作」目录(见 constants.RATING_FOLDER_NAMES)。

    Decide the new star rating for a key press: digits 0-5 set directly;
    Up/Down step by one within 0-5 (-1 recovers via Up→0 or digits; Down
    never goes below 0). 4/5 are manual-only tiers with their own folders.

    参数 / Parameters:
        key (int): Qt 键码 / Qt key code.
        current_rating: 当前星级(可能为 None/-1..5) / current rating.

    返回 / Returns:
        Optional[int]: 新星级;None 表示与打星无关或星级无变化。
    """
    digit_map = {
        Qt.Key_0: 0, Qt.Key_1: 1, Qt.Key_2: 2,
        Qt.Key_3: 3, Qt.Key_4: 4, Qt.Key_5: 5,
    }
    try:
        cur = int(current_rating) if current_rating is not None else 0
    except (TypeError, ValueError):
        cur = 0
    if key in digit_map:
        new = digit_map[key]
    elif key == Qt.Key_Up:
        new = 0 if cur < 0 else min(5, cur + 1)
    elif key == Qt.Key_Down:
        if cur <= 0:
            return None
        new = cur - 1
    else:
        return None
    return new if new != cur else None


def _parse_capture_time(value) -> Optional[datetime]:
    if not value:
        return None
    if isinstance(value, datetime):
        return value
    text = str(value).strip()
    if not text:
        return None

    formats = (
        "%Y:%m:%d %H:%M:%S",
        "%Y-%m-%d %H:%M:%S",
        "%Y:%m:%d %H:%M:%S%z",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M:%S.%f",
    )
    for fmt in formats:
        try:
            return datetime.strptime(text, fmt)
        except ValueError:
            continue
    return None


def _burst_sort_key(photo: dict) -> tuple:
    capture_time = _parse_capture_time(photo.get("date_time_original"))
    fallback = datetime.max
    return (capture_time or fallback, photo.get("filename", ""))


def _extract_burst_group_key(photo: dict) -> Optional[str]:
    source_prefix = photo.get("source_dir") or ""
    for key in ("current_path", "original_path"):
        path = photo.get(key)
        if not path:
            continue
        normalized = os.path.normpath(path)
        parts = normalized.split(os.sep)
        for idx, part in enumerate(parts):
            if part.startswith("burst_"):
                return f"{source_prefix}|{'/'.join(parts[:idx + 1])}"
    return None


def _burst_sharpness(photo: dict) -> float:
    """
    连拍代表照片选取用的锐度值：ISO 折算后的头部锐度，缺失视为最低。
    与 report.db 的 sharpness_desc 排序、详情面板与题注显示的数字同口径。

    Sharpness used to pick a burst's cover photo: the ISO-normalized head
    sharpness (missing = lowest), matching the DB's sharpness_desc sort and the
    number shown in the detail panel and caption.
    """
    from core.iso_sharpness import display_head_sharpness
    v = display_head_sharpness(photo)
    return float(v) if v is not None else float("-inf")


from core.burst_ranking import burst_composite_key

def _burst_representative(photos: list) -> dict:
    """
    组内「最佳」代表:分层排序(对焦仲裁档 → 层内眼清为主+头锐为辅)。
    折叠封面与展开标红均取此结果。

    Pick the burst representative via tiered ranking (focus tier, then
    eye-led + head sharpness). Used for the collapsed cover and highlight.
    """
    return max(photos, key=burst_composite_key)

def _build_burst_update_map(photos: list) -> dict:
    grouped = {}
    for photo in photos:
        group_key = _extract_burst_group_key(photo)
        if not group_key:
            continue
        grouped.setdefault(group_key, []).append(photo)

    if not grouped:
        return {}

    burst_map = {}
    for burst_id, group_key in enumerate(sorted(grouped), 1):
        burst_photos = sorted(grouped[group_key], key=_burst_sort_key)
        if len(burst_photos) <= 1:
            continue
        for pos, photo in enumerate(burst_photos, 1):
            burst_map[_photo_identity(photo)] = (burst_id, pos)
    return burst_map


def _burst_totals_from_photos(photos: list) -> Counter:
    return Counter(p["burst_id"] for p in photos if p.get("burst_id") is not None)


def _photo_bird_name(photo: dict, i18n) -> str:
    """
    按界面语言从 photo dict 取鸟种目录名，供 compute_target_folder 使用；
    与处理流程建目录的规则一致（英文空格换下划线，繁体 TW 用台湾鸟名）。
    Return the species folder name in the UI language, matching the pipeline.
    """
    from tools.zh_convert import species_folder_name
    return species_folder_name(photo.get("bird_species_cn"), photo.get("bird_species_en"),
                               i18n.current_lang)


# 改星级的「移动文件 + 写元数据」全局串行：连续改同一张（先 4★ 再 5★）时，
# 后一次必须等前一次搬完，才能拿到照片的新路径。
# Rating-change "move + metadata write" jobs run one at a time, so a quick
# second change (4★ then 5★) sees the path left by the first move.
_RATING_IO_LOCK = threading.Lock()


def _trigger_rating_move(
    dir_path: str,
    photo: dict,
    new_rating: int,
    i18n,
    report_db,
    db_key,
    caption: Optional[str] = None,
) -> None:
    """
    在后台线程中先移动文件、再把星级与题注写进元数据。

    两步必须在同一线程里按这个顺序做：以前写元数据与移动是两个并发线程，移动常常
    先把 RAW 和 .xmp 边车搬进「4星_精华」，exiftool 却还在写旧目录的 .xmp——于是
    搬走的边车仍是 3★（Lightroom 读到 3★），旧目录只留下 ``*.xmp_exiftool_tmp``
    或一个孤儿 .xmp（2026-10-20 实拍批次 5 张全中）。移动后 core 会把
    photo["current_path"] 更新为新路径，写元数据用的就是它（与标记无鸟同一做法）。

    Move first, then write rating + caption, in one thread. They used to be two
    concurrent threads: the move often carried the RAW and its .xmp sidecar into the
    4-star folder while exiftool was still writing the old path, so the moved sidecar
    kept 3★ and the old folder got an ``*.xmp_exiftool_tmp`` or an orphan .xmp. The
    mover updates photo["current_path"], which the write then uses.

    参数 / Parameters:
        dir_path (str): 照片所在根目录 / Root directory of the batch.
        photo (dict): 照片记录（current_path 为绝对路径）/ Photo record.
        new_rating (int): 新星级 / New rating.
        i18n: 取鸟名目录用 / Used for the species folder name.
        report_db: 移动后更新路径 / DB updated with the new path.
        db_key: DB 主键 / DB key.
        caption (Optional[str]): 新题注，None 表示不改 / New caption, None = unchanged.
    """
    from advanced_config import get_advanced_config

    bird_name = _photo_bird_name(photo, i18n)
    layout = get_advanced_config().folder_layout

    def _do() -> None:
        # 搬文件与写元数据的实现在 core.photo_edits，命令行 set-rating 共用同一份
        # The move + write lives in core.photo_edits, shared with the CLI set-rating
        from core.photo_edits import move_then_write_rating
        with _RATING_IO_LOCK:
            move_then_write_rating(
                dir_path, photo, new_rating, bird_name, layout, report_db, db_key,
                caption=caption,
            )

    threading.Thread(target=_do, daemon=True).start()


def compute_dropdown_species(db, use_en: bool, ratings=None):
    """
    算出鸟种下拉该显示什么：有目录的鸟种 + 是否需要「其他鸟类」兜底项。

    磁盘上只有 2★以上的照片才会建鸟种目录（低星一律归「其他鸟类」，见
    core/folder_layout.py）。所以只有低星照片的鸟种在磁盘上没有目录，列进
    下拉纯属干扰；但它们的照片必须仍能从鸟种维度找到，故用兜底项接住。
    兜底项跟随当前星级筛选：这一档下没有无目录照片就不显示，免得点进去是空的。

    参数 / Args:
        db:      ReportDB 或 MergedReportDB
        use_en:  界面是否英文（决定用哪个鸟种列）
        ratings: 当前星级筛选；None 表示不限

    返回 / Returns:
        (有目录的鸟种列表, 是否需要兜底项)

    Decide dropdown contents: foldered species plus whether the "other birds"
    catch-all is needed under the active rating filter.
    """
    # 星级「全不选」（空列表，#137）时网格本来就是空的，下拉按不限星级列出，
    # 否则「其他鸟类」兜底项会消失，用户选中的它被重置成「全部鸟种」，再点亮
    # 某一档时鸟种筛选就丢了。
    # With no rating chip lit (#137) the grid is empty anyway; list the
    # dropdown as unrestricted so a selected "other birds" item survives.
    if ratings == []:
        ratings = None
    species = db.get_distinct_species(use_en=use_en, ratings=ratings, foldered_only=True)
    key = "bird_species_en" if use_en else "bird_species_cn"
    probe = {key: SPECIES_FILTER_OTHER}
    if ratings is not None:
        probe["ratings"] = ratings
    has_other = bool(db.get_photos_by_filters(probe))
    return species, has_other


def _photos_of_same_species(photos: list, target: dict) -> list:
    """
    从照片池里挑出与 target 同一鸟种的全部照片（用于整种合并）。

    匹配以中文鸟名优先；target 没有中文名时（英文环境处理的批次）退回英文名。
    没有鸟名的记录永远不匹配——空名不是一个「鸟种」。

    参数 / Args:
        photos: 照片字典列表（通常是浏览器的 _all_photos）
        target: 用户右键点中的那张照片

    返回 / Returns:
        同鸟种的照片列表，保持原顺序

    Pick every photo sharing the target's species. Chinese name takes
    priority; falls back to English when the target has no Chinese name.
    Records without a species never match.
    """
    # 匹配规则在 core.photo_edits，命令行 merge-species 共用同一份
    # The matching rule lives in core.photo_edits, shared with the CLI merge-species
    from core.photo_edits import photos_of_species
    return photos_of_species(photos, target.get("bird_species_cn"),
                             target.get("bird_species_en"))


def _merge_reason_text(reason: str) -> str:
    """
    把 core 回传的稳定原因代码翻成本地化文案。

    core 只产出代码（target_exists / move_error:XxxError），中文/英文措辞留在
    UI 层，避免把界面文案写进算法模块。

    参数 / Args:
        reason: 原因代码

    返回 / Returns:
        本地化的失败说明

    Localize the stable reason codes produced by core.rating_mover.
    """
    i18n = get_i18n()
    if reason.startswith("move_error:"):
        return i18n.t('browser.merge_reason_move_error').format(
            detail=reason.split(":", 1)[1]
        )
    if reason == "target_exists":
        return i18n.t('browser.merge_reason_target_exists')
    if reason == "source_missing":
        return i18n.t('browser.merge_reason_source_missing')
    return reason


def _merge_target_folders(photos: list, new_bird_name: str, layout: str) -> list:
    """
    计算整种合并后会用到的目标目录（相对根目录），用于确认弹窗提前展示。

    目录名跟随当前界面语言，所以这里把真实路径摆给用户看，可以在动手之前
    发现「英文界面整理的批次、现在用中文界面合并会生成中文目录」这类分叉。
    还在根目录（未整理）的照片不会被移动，不计入预览。

    参数 / Args:
        photos:        待合并的照片列表（current_path 需为绝对路径，且含 _base_dir）
        new_bird_name: 用于目录命名的新鸟名
        layout:        "species-first" | "rating-first"

    返回 / Returns:
        去重并排序后的相对目录列表

    Compute the target folders a merge would use, for the confirmation dialog.
    Root-level (unorganized) photos are excluded — they never move.
    """
    from core.folder_layout import compute_target_folder, normalize_layout
    from core.rating_mover import _is_in_root

    layout = normalize_layout(layout)
    folders: set = set()

    for photo in photos:
        current_abs = photo.get("current_path") or photo.get("original_path") or ""
        base_dir = photo.get("_base_dir") or ""
        if not current_abs or not base_dir:
            continue
        try:
            current_rel = os.path.relpath(current_abs, base_dir)
        except ValueError:
            continue                      # Windows 跨盘符
        if _is_in_root(current_rel):
            continue                      # 未整理的照片不移动
        folders.add(
            compute_target_folder(photo.get("rating") or 0, new_bird_name or None, layout)
        )

    return sorted(folders)


def _merge_folders_display(folders: list, i18n) -> str:
    """
    把 _merge_target_folders 的结果渲染成确认弹窗里的多行文本。

    空串表示「移回批次根目录」（例如先按目录整理、之后把布局切到平铺的照片），
    原样 join 会显示成一行空白（#120 截图），这里换成可读的说明文字；
    目录分隔符统一显示为 "/"。

    参数:
    folders (list): 相对批次根目录的目标目录列表
    i18n: 当前界面语言的 I18n 实例

    返回:
    str: 每行一个目录；列表为空时返回 "—"

    Render target folders for the confirmation dialog. An empty string means
    "the batch's top folder" and would otherwise show as a blank line (#120).

    Parameters:
    folders (list): target folders relative to each batch root
    i18n: the I18n instance for the current UI language

    Return:
    str: one folder per line, or "—" when the list is empty
    """
    if not folders:
        return "—"
    return "\n".join(
        f.replace(os.sep, "/") if f else i18n.t('browser.merge_folder_root')
        for f in folders
    )


# 确认弹窗里最多逐个列出几个批次。批次名可能是「2026/03/15」这类嵌套路径，
# 全列会把弹窗撑得看不完；超出的部分只报个数。
# Max batches listed by name in the confirmation; the rest are counted.
MERGE_BATCH_PREVIEW_LIMIT = 6


def _merge_batch_labels(photos: list) -> list:
    """
    取出这批照片涉及的批次名（去重排序），用于整种合并的确认弹窗。

    批次名即 ``source_dir``——合并视图下每条记录带的、相对合并根的目录路径，
    也正是用户在目录选择框里勾的那些名字。单目录浏览的照片没有这个字段，返回
    空列表，调用方据此**完全不显示**批次提示，单目录弹窗因此逐字不变。

    去重后排序而不是保持出现顺序：同一批照片两次打开弹窗必须给出同样的文案，
    否则用户会以为范围变了。

    参数 / Parameters:
    photos (list): 待合并的照片记录列表。

    返回 / Return:
    list: 去重并排序的批次名；单目录模式下为空列表。

    Distinct, sorted batch names (``source_dir``) for the merge confirmation.
    Single-directory photos carry no ``source_dir``, so this returns an empty
    list and the caller shows no hint at all — keeping that dialog unchanged.
    """
    return sorted({
        (photo.get("source_dir") or "").strip()
        for photo in photos
        if (photo.get("source_dir") or "").strip()
    })


def _merge_batch_note(labels: list, i18n) -> str:
    """
    把批次名渲染成确认弹窗里的那句提示。

    只有**两个及以上**批次才出提示：合并视图里只勾了一个目录时，「分布在 1 个
    批次」是纯噪音。超过 MERGE_BATCH_PREVIEW_LIMIT 个时列出前几个并补一句还有
    多少个——总数必须说清，用户才知道自己动的是 8 天而不是 6 天。

    参数 / Parameters:
    labels (list): _merge_batch_labels 的结果。
    i18n: 国际化单例，文案与分隔符都跟随当前界面语言。

    返回 / Return:
    str: 提示文本；不需要提示时为空串（直接拼进正文模板即可）。

    Render the batch hint. Shown only for two or more batches, truncated past
    the preview limit with the remaining count spelled out.
    """
    if len(labels) < 2:
        return ""

    separator = i18n.t('browser.merge_batch_sep')
    shown = labels[:MERGE_BATCH_PREVIEW_LIMIT]
    text = separator.join(shown)
    remaining = len(labels) - len(shown)
    if remaining:
        text += separator + i18n.t('browser.merge_batch_more').format(n=remaining)

    return i18n.t('browser.merge_batch_note').format(
        count=len(labels), batches=text
    )


def _species_edit_targets(window, photo: dict) -> list:
    """
    决定「修改鸟种」这一次作用于哪些照片。

    规则与 Finder / Lightroom 一致：右键点中的照片**在勾选集里**时作用于整个
    勾选集，否则只作用于点中的那一张——用户明确指向了它，不该顺手改掉别的。
    一张都没勾选时同样只改点中的那张（单张编辑的老行为）。

    用 get_explicitly_selected_photos（严格勾选集）而非
    get_multi_selected_photos：后者会为双图对比自动补入未勾选的锚点，拿它当
    批量改鸟种的范围会改到用户没勾的照片。

    Decide the scope of one species edit: the whole checked selection when the
    right-clicked photo belongs to it, otherwise just that photo. Uses the
    strict checked set, never the comparison-anchor-augmented one.

    参数 / Args:
        window: 持有 _thumb_grid 的浏览器窗口
        photo:  右键点中（或铅笔所在）的照片

    返回 / Returns:
        list: 本次要改的照片列表，至少包含 photo 自身
    """
    # 全屏是单张浏览：画面上就只有这一张，勾选集与它无关，绝不能批量。
    # Fullscreen shows exactly one photo; never batch from there.
    stack = getattr(window, "_stack", None)
    if stack is not None:
        try:
            if stack.currentIndex() == _PAGE_FULLSCREEN:
                return [photo]
        except Exception:
            pass

    grid = getattr(window, "_thumb_grid", None)
    getter = getattr(grid, "get_explicitly_selected_photos", None)
    if not callable(getter):
        return [photo]
    try:
        selected = list(getter() or [])
    except Exception:
        return [photo]
    if len(selected) <= 1:
        return [photo]
    identity = _photo_identity(photo)
    if any(_photo_identity(p) == identity for p in selected):
        return selected
    return [photo]


def _run_species_change(
    dir_path: str,
    photo: dict,
    new_bird_cn: str,
    new_bird_en: str,
    report_db,
    db_key,
    on_failures=None,
    old_bird_cn: str = "",
    old_bird_en: str = "",
    metadata_writer=None,
    species_extras: Optional[dict] = None,
) -> bool:
    """
    同步执行因改鸟种引发的 DB 更新与文件移动，并把失败原因回报给调用方。

    与 _trigger_species_change 分开是为了可测试：后台线程版只负责调度，真正
    的业务在这里，测试可以直接同步调用并断言结果。

    失败必须回报——2026-09-05 之前这里连 failures 参数都没传给 core，移动
    失败的原因在后台线程里被完全丢弃，用户只看到「改了没反应」。

    Synchronous body of the species change so it can be unit-tested; also
    collects and surfaces failures instead of discarding them.

    参数 / Args:
        dir_path:    批处理根目录（绝对路径）
        photo:       照片字典（会被就地更新 current_path / 鸟名）
        new_bird_cn: 新中文鸟名
        new_bird_en: 新英文鸟名
        report_db:   ReportDB / MergedReportDB 实例，或 None
        db_key:      透传给 DB 的稳定键
        on_failures: 可选回调；仅在存在失败时以 [(文件名, 原因码)] 调用一次
        old_bird_cn / old_bird_en: 改之前的鸟名，用于把关键字里的旧鸟名删掉
                     （调用方必须在覆盖 photo 鸟名之前取好）。
                     The pre-edit names, used to drop the stale keyword.
        metadata_writer: 元数据写入器，默认取常驻 ExifToolManager；测试可注入。
                     Metadata writer; defaults to the resident ExifToolManager.
        species_extras: 新鸟种的鸟种级属性（罕见度/IUCN/颜值），透传给 core 一并
                     写库；连拍组由 core 整组写。None 表示不动这三个字段。
                     The new species' rarity/IUCN/beauty, written by core.

    返回 / Returns:
        bool: core 的返回值，True 表示执行了更新
    """
    from advanced_config import get_advanced_config
    from core.rating_mover import change_bird_species

    cfg = get_advanced_config()
    layout = cfg.folder_layout
    failures: list = []
    changed_files: list = []
    try:
        result = change_bird_species(
            dir_path, photo, new_bird_cn, new_bird_en, layout,
            report_db, db_key, failures, changed_files, species_extras,
        )
    except Exception as e:
        from tools.utils import log_message
        log_message(f"[rating_mover] species change failed: {e}")
        failures.append((os.path.basename(photo.get("current_path") or ""),
                         f"move_error:{e.__class__.__name__}"))
        result = False

    # 同步照片自身的鸟名元数据。主流程把鸟名写进 XMP:Title(+可选关键字)，
    # 纠正鸟种若不跟着写，磁盘上与 Lightroom 里看到的一直是识别错的旧名。
    # Propagate the correction into the files themselves; the main pipeline
    # writes the species into XMP:Title, so a correction must update it too.
    if changed_files:
        _write_species_metadata(
            changed_files, new_bird_cn, new_bird_en,
            old_bird_cn, old_bird_en, cfg, metadata_writer,
        )

    if failures and callable(on_failures):
        on_failures(failures)
    return result


def _species_metadata_title(bird_cn: str, bird_en: str) -> str:
    """
    按当前界面语言选写进元数据的鸟名，与主流程 bird_title 的取法一致。

    Pick the species name written to metadata, matching the main pipeline.
    """
    from core.photo_edits import species_metadata_title
    return species_metadata_title(bird_cn, bird_en, get_i18n().current_lang)


# 后台写鸟名元数据的任务串行执行：连续两次批量改鸟种时，后一次必须在前一次写完之后
# 才写，否则同一张照片最终留下的可能是先改的那个鸟名。
# Background species-metadata jobs run one at a time, so a later batch edit
# always lands after an earlier one on the same files.
_SPECIES_METADATA_LOCK = threading.Lock()


def _write_species_metadata(
    files: list,
    new_bird_cn: str,
    new_bird_en: str,
    old_bird_cn: str,
    old_bird_en: str,
    cfg,
    metadata_writer=None,
    progress_cb: Optional[Callable[[int, int], None]] = None,
) -> None:
    """
    把新鸟名写进这些文件的 XMP 元数据（Title，按开关同步关键字）。

    单个文件写失败不影响其余文件——元数据是附加价值，不能因为一张写不进去
    就让整批纠错半途而废；失败只记日志。

    Write the corrected species into each file's XMP metadata. A per-file
    failure never aborts the rest; metadata is best-effort and only logged.

    参数 / Args:
        files: 需要写入的文件绝对路径列表
        new_bird_cn / new_bird_en: 新鸟名（中/英）
        old_bird_cn / old_bird_en: 旧鸟名（中/英），用于删除旧关键字
        cfg: AdvancedConfig 实例（读 birdid_write_keywords 开关）
        metadata_writer: 写入器，None 时取常驻 ExifToolManager
        progress_cb: 每写完一个文件调用一次 (已写, 总数)，可在工作线程里调用，
                     回调里不能直接碰 Qt 控件 / called as (done, total) after
                     each file, possibly from a worker thread.
    """
    # 实现在 core.photo_edits，命令行 set-species / merge-species 共用同一份
    # Implemented in core.photo_edits and shared with the CLI species commands
    from core.photo_edits import write_species_metadata
    write_species_metadata(
        files, new_bird_cn, new_bird_en, old_bird_cn, old_bird_en,
        bool(getattr(cfg, "birdid_write_keywords", False)),
        get_i18n().current_lang, writer=metadata_writer, progress_cb=progress_cb,
    )


def _mark_no_bird_files(photo: dict) -> list:
    """
    收集这张照片需要清鸟名元数据的文件：RAW/JPEG 本体 + 配套 JPEG。

    内部缓存预览不算——它不是用户的文件，跟改鸟种那边的判断保持一致。

    The files whose species metadata must be cleared; the internal cache
    preview is excluded, matching the species-change path.
    """
    from core.rating_mover import _is_internal_cache_path

    files = []
    main = photo.get("current_path") or photo.get("original_path") or ""
    if main and os.path.exists(main):
        files.append(main)
    jpeg = photo.get("temp_jpeg_path") or ""
    if jpeg and os.path.exists(jpeg) and not _is_internal_cache_path(jpeg):
        files.append(jpeg)
    return files


def _run_mark_no_bird(
    dir_path: str,
    photo: dict,
    report_db,
    db_key,
    i18n,
    old_bird_cn: str = "",
    old_bird_en: str = "",
    metadata_writer=None,
) -> bool:
    """
    同步把一张照片标记为「没有鸟」：写库 + 移文件 + 清元数据。

    必须一次写三个字段，缺一个就自相矛盾：
      - has_bird=0    —— 报告的鸟种名录按它过滤（core/report_export.py），
                         不改的话误检的鸟种照样列在名录里、还算一张；
      - 鸟种名清空    —— 决定目录归属，清空后自动落到「其他鸟类」分支；
      - rating=-1     —— -1 就是既有的「无鸟」档，同时把文件带进 0星_放弃。

    连拍组不扩散：无鸟是逐张的判断（同一组里别的帧可能真拍到了鸟），与改星级
    的既有行为一致，而不同于改鸟种的整组处理。

    Mark one photo as having no bird: DB, file move, and metadata in one go.
    All three fields must change together; burst groups are NOT propagated
    because "no bird" is a per-frame judgement.

    参数 / Args:
        dir_path:        批处理根目录（绝对路径）
        photo:           照片字典（会被就地更新：鸟名清空、rating、current_path）
        report_db:       ReportDB / MergedReportDB 实例，或 None
        db_key:          _photo_db_key(photo) 的结果
        i18n:            用于取当前语言下的鸟名（决定旧目录名）
        old_bird_cn / old_bird_en: 改之前的鸟名。调用方通常已在主线程做过乐观
                         更新（界面要立刻变），那时 photo 里的鸟名已被清空，
                         清关键字就再也认不出该删哪一项——所以必须由调用方在
                         清空前取好传进来。省略时退回从 photo 现值读取。
                         The pre-clear names; the caller's optimistic UI update
                         wipes them from `photo`, so they must be passed in.
        metadata_writer: 元数据写入器，默认取常驻 ExifToolManager；测试可注入

    返回 / Returns:
        bool: 是否发生了文件移动
    """
    from advanced_config import get_advanced_config
    from core.rating_mover import move_photo_on_metadata_change

    cfg = get_advanced_config()
    layout = cfg.folder_layout

    # 旧鸟名要在清空之前抓住：清元数据时要靠它认出该删哪个关键字。
    # Capture the old names before clearing; the metadata cleanup needs them.
    old_cn = (old_bird_cn or photo.get("bird_species_cn") or "").strip()
    old_en = (old_bird_en or photo.get("bird_species_en") or "").strip()

    # 题注首行插入「手动标记为无鸟」，原评分说明保留在下方
    # Prepend a manual "no bird" line to the caption; the original stays below
    from core.rating_caption import mark_manual_change
    new_caption = mark_manual_change(photo.get("caption"), -1, i18n.t)

    # 1. 先写库：即使随后文件移动失败，报告也已经不再把它算成那种鸟。
    if report_db is not None:
        report_db.update_photo(db_key, {
            "has_bird": 0,
            "bird_species_cn": None,
            "bird_species_en": None,
            # 待确定候选一并清掉，否则卡片仍会显示「鸟名（待确定 N%）」
            # Clear the unconfirmed candidate too, or the tile keeps showing it
            "alt_species_cn": None,
            "alt_species_en": None,
            "alt_confidence": None,
            "burst_species_source": None,     # #162
            "rating": -1,
            "caption": new_caption,
        })

    # 2. 同步内存副本，界面刷新与目录计算都读它
    photo["bird_species_cn"] = ""
    photo["bird_species_en"] = ""
    photo["alt_species_cn"] = ""
    photo["alt_species_en"] = ""
    photo["alt_confidence"] = None
    photo["burst_species_source"] = None
    photo["has_bird"] = 0
    photo["rating"] = -1
    photo["caption"] = new_caption

    # 3. 移文件：鸟名已清空 + rating=-1 → compute_target_folder 落到
    #    「其他鸟类/0星_放弃」。连拍组内与根目录下的文件由 core 自行跳过。
    moved = False
    try:
        moved = move_photo_on_metadata_change(
            dir_path, photo, -1, "", layout, report_db, db_key
        )
    except Exception as e:
        from tools.utils import log_message
        log_message(f"[rating_mover] mark-no-bird move failed: {e}")

    # 4. 清掉文件里的鸟名，并把星级同步进元数据。
    #    移动之后 photo["current_path"] 已被 core 更新为新路径。
    writer = metadata_writer
    if writer is None:
        from tools.exiftool_manager import get_exiftool_manager
        writer = get_exiftool_manager()
    write_keywords = bool(getattr(cfg, "birdid_write_keywords", False))
    for path in _mark_no_bird_files(photo):
        try:
            writer.clear_species_metadata(
                path, old_title=_species_metadata_title(old_cn, old_en) or None,
                write_keywords=write_keywords,
            )
            writer.set_rating_and_pick(path, -1, caption=new_caption)
        except Exception as e:
            from tools.utils import log_message
            log_message(f"[mark_no_bird] metadata write failed for {path}: {e}")

    return moved


def _weak_emitter(owner: QObject, signal_name: str) -> Callable[..., None]:
    """
    给后台线程用的发信号函数：只通过弱引用找到窗口，不延长窗口的寿命。
    A signal-emitting callable for worker threads that holds the window only weakly.

    为什么必须这样：后台线程的闭包若直接引用 self，线程结束时（threading.Thread.run 末尾
    删除 target/args）可能恰好释放掉一个已关闭窗口的最后一个引用，于是窗口及其子控件的
    Python 包装对象在工作线程里析构。shiboken 会把这次删除推迟到主线程执行，而那时 C++
    对象可能已被 deleteLater 释放，QWidget 析构访问已释放内存而段错误（2026-12-16 在
    test_species_reidentify 上稳定复现）。弱引用让窗口只在主线程上被释放。
    取到对象到发完信号之间仍有极短的强引用窗口，但不再是「线程结束必然丢最后一个引用」。

    If a worker's closure held self, the thread's teardown could drop the last reference to
    an already-closed window, destroying its wrappers off the main thread; shiboken defers
    that deletion onto a C++ object deleteLater may already have freed, and ~QWidget
    segfaults. Holding the window weakly keeps its destruction on the main thread.

    参数 / Args:
        owner (QObject): 拥有该信号的窗口或控件 / the window or widget owning the signal.
        signal_name (str): 信号属性名 / attribute name of the signal.

    返回 / Returns:
        Callable[..., None]: 调用时转发参数并发出信号；窗口已不在则什么也不做。
        Emits the signal with the given args; a no-op once the owner is gone.
    """
    ref = weakref.ref(owner)

    def _emit(*args: object) -> None:
        obj = ref()
        if obj is None:
            return
        try:
            getattr(obj, signal_name).emit(*args)
        except RuntimeError:
            # C++ 对象已删除（窗口被关闭销毁）/ C++ object already deleted
            pass

    return _emit


def _trigger_species_change(
    dir_path: str,
    photo: dict,
    new_bird_cn: str,
    new_bird_en: str,
    report_db,
    db_key,
    on_failures=None,
    old_bird_cn: str = "",
    old_bird_en: str = "",
    species_extras: Optional[dict] = None,
) -> None:
    """
    在后台线程中执行因改鸟种引发的 DB 更新与文件移动。
    连拍组整组处理；普通照片仅移动当前文件。

    Spawn a daemon thread to update species in DB and move files after a species change.
    Burst groups are handled as a whole; single photos move individually.

    参数 / Args:
        on_failures: 可选回调，在**后台线程**中被调用；若要碰 UI，调用方需自行
                     切回主线程（本文件用 QTimer.singleShot(0, ...) 转发）。
                     Called on the worker thread; marshal to the GUI thread yourself.
    """
    import threading
    threading.Thread(
        target=_run_species_change,
        args=(dir_path, photo, new_bird_cn, new_bird_en, report_db, db_key,
              on_failures, old_bird_cn, old_bird_en, None, species_extras),
        daemon=True,
    ).start()


# ============================================================
#  纠错样本提交（Correction Submission）
#  说明：本文件内 ResultsBrowserWindow / ResultsBrowserWidget 是两个并行的
#  三栏浏览器实现（QMainWindow 版 + 可嵌入的 QWidget 版），改鸟种/提交纠错的
#  业务逻辑完全一致。参照上面 _trigger_species_change 的既有写法——把共享
#  逻辑放到模块级函数，两个类各自的方法只做薄封装——避免同一段逻辑在两个
#  类里各写一份、后续各自漂移。
#
#  Note: this file has two parallel three-pane browser implementations
#  (a QMainWindow version and an embeddable QWidget version) with identical
#  species-edit / submit-corrections logic. Following the existing pattern
#  of _trigger_species_change above, the shared logic lives in module-level
#  functions; each class's method is a thin wrapper. This avoids duplicating
#  the same block in both classes and letting them drift apart.
# ============================================================


def build_correction_payload(photo: dict, new_cn: str, new_en: str,
                              new_latin: str) -> dict:
    """
    从 photo 现值(原预测) + 新选鸟种拼 CorrectionTracker.record_correction 入参。

    **必须在把新鸟种覆盖进 photo/DB 之前调用**，否则原预测(wrong_*)已丢。

    Build the payload for CorrectionTracker.record_correction from the
    current (pre-overwrite) photo values plus the newly chosen species.

    **MUST be called before the new species is written into photo/DB**,
    otherwise the original prediction (wrong_*) is already lost.

    参数 / Args:
        photo: 当前照片字典（覆盖前）。
        new_cn / new_en / new_latin: 用户新选中文名/英文名/学名。

    返回 / Returns:
        dict: 供 CorrectionTracker.record_correction(**payload 派生参数) 使用的字段。
    """
    return {
        "filename": photo.get("filename"),
        "wrong_cn": photo.get("bird_species_cn"),
        "wrong_en": photo.get("bird_species_en"),
        "corrected_cn": new_cn,
        "corrected_en": new_en,
        "corrected_latin": new_latin,
        "birdid_confidence": photo.get("birdid_confidence"),
    }


def _record_species_correction(window, photo: dict, new_cn: str, new_en: str,
                                new_latin: str) -> None:
    """
    改鸟种确认后记录纠错样本（供「提交本次纠错」使用）。

    调用方必须在覆盖 photo["bird_species_cn"/"bird_species_en"] 之前调用本
    函数，否则原预测已丢失（build_correction_payload 依赖 photo 现值）。
    纠错记录失败不得阻断改鸟种主流程，因此内部吞掉异常仅打印警告。

    Record a correction sample after a species edit is confirmed (used later
    by "submit corrections"). Callers MUST invoke this BEFORE overwriting
    photo["bird_species_cn"/"bird_species_en"], otherwise the original
    prediction is already lost (build_correction_payload reads photo as-is).
    A recording failure must never block the species-change flow, so
    exceptions are swallowed here (with a printed warning).

    参数 / Args:
        window: 持有 _db / _correction_tracker 属性的窗口或部件实例
                （ResultsBrowserWindow 或 ResultsBrowserWidget）。
        photo: 当前照片字典（覆盖前，含原预测）。
        new_cn / new_en / new_latin: 用户新选中文名/英文名/学名。
    """
    if not getattr(window, "_db", None):
        return
    try:
        from core.correction_tracker import CorrectionTracker
        from birdid.bird_database_manager import BirdDatabaseManager
        if getattr(window, "_correction_tracker", None) is None:
            window._correction_tracker = CorrectionTracker(
                window._db, BirdDatabaseManager()
            )
        payload = build_correction_payload(photo, new_cn, new_en, new_latin)
        window._correction_tracker.record_correction(
            filename=payload["filename"],
            wrong_cn=payload["wrong_cn"], wrong_en=payload["wrong_en"],
            corrected_cn=payload["corrected_cn"],
            corrected_en=payload["corrected_en"],
            corrected_latin=payload["corrected_latin"],
            birdid_confidence=payload["birdid_confidence"],
            # 合并模式下跨子目录可能重名，带上 (source_dir, filename) 精确落库
            # Disambiguate same-named photos across sub-directories.
            photo_key=_photo_db_key(photo),
        )
    except Exception as e:
        # 走日志而非 print：打包版看不到 stdout，这里失败过整整一批也没人察觉
        # （MergedReportDB 缺 insert_correction 时纠错样本静默丢了数月）。
        # Log instead of print; a packaged build shows no stdout, which is how
        # months of correction samples were lost unnoticed.
        from tools.utils import log_message
        log_message(f"[Correction] 记录纠错失败(不阻断改鸟种): {e}")


def _open_submission_review(window) -> None:
    """
    「提交本次纠错」核心逻辑：读 corrections 表→按鸟种分组→（首次）征询
    自愿说明→弹复审窗打包到桌面。ResultsBrowserWindow / ResultsBrowserWidget
    共用本函数。

    Core "submit corrections" logic: read the corrections table, group by
    species, ask for one-time voluntary consent, then open the review
    dialog to pack results to the desktop. Shared by both
    ResultsBrowserWindow and ResultsBrowserWidget.

    参数 / Args:
        window: 持有 _db / _correction_tracker / i18n 属性的窗口或部件实例，
                同时作为弹窗 parent。
    """
    from advanced_config import get_advanced_config
    from ui.submission_review_dialog import SubmissionReviewDialog, SpeciesGroup

    if not window._db:
        return
    if not hasattr(window._db, "get_corrections"):
        # 合并多目录模式下的 MergedReportDB 暂不支持纠错查询，优雅退回而非崩溃。
        # MergedReportDB (merged multi-directory mode) doesn't support
        # correction queries yet; bail out gracefully instead of crashing.
        QMessageBox.information(
            window, window.i18n.t("submission.title"),
            window.i18n.t("submission.no_corrections"))
        return

    corrections = window._db.get_corrections()
    if not corrections:
        QMessageBox.information(
            window, window.i18n.t("submission.title"),
            window.i18n.t("submission.no_corrections"))
        return

    # 首次自愿说明
    # One-time voluntary consent prompt.
    cfg = get_advanced_config()
    if not cfg.correction_consent_shown:
        ans = QMessageBox.question(
            window, window.i18n.t("submission.consent_title"),
            window.i18n.t("submission.consent_body"),
            QMessageBox.Yes | QMessageBox.No)
        if ans != QMessageBox.Yes:
            return
        cfg.set_correction_consent_shown(True)

    # 按鸟种分组：每条 correction = 一个被改正图 + 同鸟种正样本
    # Group by species: each correction row = one corrected photo + positives of the same species.
    groups = []
    for c in corrections:
        failed = window._db.get_photo(c["filename"]) or {"filename": c["filename"]}
        positives = window._correction_tracker.find_positive_samples(
            c["corrected_cn"], c["corrected_en"], exclude_filename=c["filename"]
        ) if getattr(window, "_correction_tracker", None) else \
            window._db.get_photos_by_species(
                cn=c["corrected_cn"], en=c["corrected_en"],
                exclude_filename=c["filename"])
        # DB 里 current_path/original_path 存的是相对 dir_path 的相对路径，
        # 必须用 _resolve_photo_paths 转成绝对路径，否则 load_image 找不到文件。
        # current_path/original_path in the DB are stored relative to dir_path;
        # must resolve to absolute paths via _resolve_photo_paths, otherwise
        # load_image cannot locate the file.
        failed = window._resolve_photo_paths(failed)
        positives = [window._resolve_photo_paths(p) for p in positives]
        groups.append(SpeciesGroup(
            corrected_cn=c["corrected_cn"] or "",
            corrected_en=c["corrected_en"] or "",
            model_class_id=c["corrected_model_class_id"],
            failed=failed, positives=positives,
        ))

    desktop = os.path.join(os.path.expanduser("~"), "Desktop")
    out_dir = desktop if os.path.isdir(desktop) else os.path.expanduser("~")
    dlg = SubmissionReviewDialog(groups, out_dir, APP_VERSION, parent=window)
    dlg.exec()


# ============================================================
#  C4 — 右键菜单实现（应用列表来自用户配置）
# ============================================================


def _resolve_app_path(ap: str) -> str:
    """将配置中的 app 路径规范化为可传给 open -a 的形式。

    处理以下情况：
    - /Applications/Photoshop.app          → 原样返回（已有 .app）
    - /Applications/Adobe Photoshop 2026   → 可能是 Adobe 风格文件夹
      → 尝试同名 .app（Adobe Photoshop 2026.app）
      → 尝试文件夹内唯一 .app
      → 回退到只用名称（open -a 按名字搜索）
    """
    if ap.endswith(".app"):
        return ap
    # 尝试同名加 .app 后缀
    candidate = ap + ".app"
    if os.path.isdir(candidate):
        return candidate
    # 如果本身是目录（Adobe 风格：文件夹内含同名 .app）
    if os.path.isdir(ap):
        folder_name = os.path.basename(ap)
        inner = os.path.join(ap, folder_name + ".app")
        if os.path.isdir(inner):
            return inner
        # 找目录内任意 .app
        try:
            apps_inside = [x for x in os.listdir(ap) if x.endswith(".app")]
            if apps_inside:
                return os.path.join(ap, apps_inside[0])
        except OSError:
            pass
    # 无法确定完整路径：只返回显示名称，让 open -a 按名称搜索
    return os.path.splitext(os.path.basename(ap))[0]


def _best_reveal_target(*filepaths: str) -> str:
    """返回"在 Finder 中显示"时最合适的目标路径：
    - 按顺序尝试多个候选路径，第一个实际存在的文件 → open -R 精确定位
    - 所有文件均不存在 → 回退到第一个非空路径的父目录（至少打开文件夹）
    """
    first_valid = ""
    for filepath in filepaths:
        if not filepath:
            continue
        if not first_valid:
            first_valid = filepath
        if os.path.isfile(filepath):
            return filepath
    # 所有路径均不存在，回退到父目录
    if first_valid:
        parent = os.path.dirname(first_valid)
        if parent and os.path.isdir(parent):
            return parent
    return ""


def _build_context_menu(parent_widget, photo: dict, directory: str):
    """
    构建右键菜单(C4)并返回 QMenu,不负责弹出——便于单测各菜单项接线。
    外部应用列表从 advanced_config 读取。弹出由 _show_context_menu_impl 负责。

    Build and return the right-click QMenu (without showing it), so each menu
    item's wiring can be unit-tested. Display is handled separately.
    """
    from advanced_config import get_advanced_config

    # current_path 是整理后的实际位置（优先），original_path 是处理时的原始位置（兜底）
    filepath = _photo_filepath(photo, directory)

    menu = QMenu(parent_widget)
    menu.setStyleSheet(f"""
        QMenu {{
            background-color: {COLORS['bg_elevated']};
            color: {COLORS['text_primary']};
            border: 1px solid {COLORS['border']};
            border-radius: 6px;
            padding: 4px;
        }}
        QMenu::item {{ padding: 6px 16px; border-radius: 4px; color: {COLORS['text_secondary']}; }}
        QMenu::item:selected {{ background-color: {COLORS['accent_dim']}; color: {COLORS['accent']}; }}
        QMenu::item:disabled {{ color: {COLORS['text_muted']}; }}
        QMenu::separator {{ height: 1px; background: {COLORS['border_subtle']}; margin: 4px 8px; }}
    """)

    # 在 Finder/Explorer 中显示
    current = photo.get("current_path") or ""
    original = photo.get("original_path") or ""

    def _reveal():
        if sys.platform == "darwin":
            # 按优先级依次尝试：current_path → original_path → filepath（兜底）
            target = _best_reveal_target(current, original, filepath)
            if not target:
                return
            # 文件存在 → open -R 精确定位；目录 → open 直接打开
            if os.path.isfile(target):
                QProcess.startDetached("open", ["-R", target])
            else:
                QProcess.startDetached("open", [target])
        elif sys.platform == "win32" and filepath:
            # Windows：优先用实际存在的路径
            win_target = _best_reveal_target(current, original, filepath)
            if os.path.isfile(win_target):
                QProcess.startDetached("explorer", ["/select,", win_target.replace("/", "\\")])
            elif win_target:
                QProcess.startDetached("explorer", [win_target.replace("/", "\\")])

    _i18n = get_i18n()
    if sys.platform == "win32":
        reveal_label = _i18n.t('browser.ctx_show_in_explorer')
    else:
        reveal_label = _i18n.t('browser.ctx_show_in_finder')
    finder_action = QAction(reveal_label, parent_widget)
    finder_action.setEnabled(bool(filepath))
    finder_action.triggered.connect(_reveal)
    menu.addAction(finder_action)

    # 修改鸟种 / 补录(取代原网格卡片上的常驻铅笔;对所有照片可用):
    # 有鸟名=纠错,无鸟名=人工补录,复用浏览器既有编辑弹窗与目录移动逻辑。
    # Edit/assign species (replaces the tile's always-on pencil; available
    # for every photo). Reuses the browser's existing edit dialog.
    # 多选时把张数写进菜单文案——不然用户不知道这一下会改 N 张
    # Spell out the count so a batch edit is never a surprise.
    _targets = _species_edit_targets(parent_widget, photo)
    _species_label = (
        _i18n.t('browser.ctx_edit_species_batch').format(count=len(_targets))
        if len(_targets) > 1 else _i18n.t('browser.ctx_edit_species')
    )
    species_action = QAction(_species_label, parent_widget)

    def _edit_species(_checked=False, _p=photo):
        handler = getattr(parent_widget, "_on_species_edit_requested", None)
        if callable(handler):
            handler(_p)

    species_action.triggered.connect(_edit_species)
    menu.addAction(species_action)

    # 整种合并:把这张照片所属鸟种的全部照片一次性改为另一个鸟种。
    # 用于「整批都被认成同一个错误鸟种」的场景,避免逐张点「修改鸟种」。
    # 没有鸟名的照片无种可合并,不显示该项。
    # Whole-species merge: retag every photo of this species at once.
    # Hidden for photos without a species (nothing to merge).
    from tools.zh_convert import species_display
    merge_species_name = species_display(
        photo.get("bird_species_cn"), photo.get("bird_species_en"), _i18n.current_lang)
    # 保持原语义：只看界面语言对应的那个名字，缺了就不显示「整种合并」
    # Keep prior semantics: hide the merge item when the UI-language name is missing.
    if not (photo.get("bird_species_en") if _i18n.current_lang.startswith("en")
            else photo.get("bird_species_cn")):
        merge_species_name = ""
    if merge_species_name:
        merge_action = QAction(
            _i18n.t('browser.ctx_merge_species').format(species=merge_species_name),
            parent_widget,
        )

        def _merge_species(_checked=False, _p=photo):
            handler = getattr(parent_widget, "_on_merge_species_requested", None)
            if callable(handler):
                handler(_p)

        merge_action.triggered.connect(_merge_species)
        menu.addAction(merge_action)

    # 设置星级：范围规则与「修改鸟种」「删除」相同；多张时文案写明张数，超过 5 张
    # 先确认（见 ResultsBrowserWindow._apply_batch_rating）。
    # Set Rating: same scope rule as Edit Species / Delete; confirms above 5.
    rating_handler = getattr(parent_widget, "_set_rating_from_menu", None)
    if callable(rating_handler):
        _rating_targets = _species_edit_targets(parent_widget, photo)
        _rating_label = (
            _i18n.t('browser.ctx_set_rating_batch').format(count=len(_rating_targets))
            if len(_rating_targets) > 1 else _i18n.t('browser.ctx_set_rating')
        )
        rating_menu = menu.addMenu(_rating_label)
        for _stars in range(5, -1, -1):
            _act = QAction(f"{_stars}★", parent_widget)

            def _set_rating(_checked=False, _p=photo, _n=_stars):
                rating_handler(_p, _n)

            _act.triggered.connect(_set_rating)
            rating_menu.addAction(_act)

    # 用户配置的外部应用列表（设置 → 高级 → 外部应用）。前 9 个显示 Ctrl/Cmd+N 快捷键提示，
    # 浏览器窗口的 keyPressEvent 负责真正响应快捷键（#128）。
    # External apps from settings (Settings → Advanced → External apps); the first nine show their Ctrl/Cmd+N hint,
    # the browser's keyPressEvent handles the actual shortcut (#128).
    # 范围规则与「修改鸟种」「删除」相同：点中的照片在勾选集里就打开整个勾选集，
    # 否则只打开这一张；全屏只打开当前这张。多张时文案写明张数。
    # Same scope rule as Edit Species / Delete; the label spells out the count.
    external_apps = _valid_external_apps()
    if external_apps:
        from PySide6.QtGui import QKeySequence
        menu.addSeparator()
        _open_targets = _species_edit_targets(parent_widget, photo)
        for idx, app in enumerate(external_apps):
            if len(_open_targets) > 1:
                _open_label = _i18n.t('browser.ctx_open_with_batch').format(
                    app_name=app["name"], count=len(_open_targets))
            else:
                _open_label = _i18n.t('browser.ctx_open_with').format(app_name=app["name"])
            act = QAction(_open_label, parent_widget)
            act.setEnabled(bool(filepath))
            if idx < len(_EXTERNAL_APP_KEYS):
                act.setShortcut(QKeySequence(f"Ctrl+{idx + 1}"))
                act.setShortcutVisibleInContextMenu(True)

            def _open_in_app(_checked=False, _targets=_open_targets, _app=app):
                _open_photos_with_app(parent_widget, _targets, _app, directory)

            act.triggered.connect(_open_in_app)
            menu.addAction(act)
    else:
        # 未配置时提示用户去设置
        menu.addSeparator()
        hint_action = QAction(_i18n.t('browser.ctx_add_external_app'), parent_widget)
        hint_action.setEnabled(False)
        menu.addAction(hint_action)

    menu.addSeparator()

    # 复制路径
    copy_action = QAction(_i18n.t('browser.ctx_copy_path'), parent_widget)
    copy_action.setEnabled(bool(filepath))
    if filepath:
        def _copy_path(_checked=False, _fp=filepath):
            QApplication.clipboard().setText(_fp)
        copy_action.triggered.connect(_copy_path)
    menu.addAction(copy_action)

    # 复制到文件夹：范围规则与「修改鸟种」「删除」相同；连同 .xmp 边车与配套
    # 相机 JPEG 一起复制，实现见 ResultsBrowserWindow._copy_photos_to_folder。
    # Copy to Folder: same scope rule as Edit Species / Delete; sidecars and the
    # paired camera JPEG travel along (see _copy_photos_to_folder).
    copy_handler = getattr(parent_widget, "_copy_photos_to_folder", None)
    if callable(copy_handler):
        _copy_targets = _species_edit_targets(parent_widget, photo)
        _copy_label = (
            _i18n.t('browser.ctx_copy_to_folder_batch').format(count=len(_copy_targets))
            if len(_copy_targets) > 1 else _i18n.t('browser.ctx_copy_to_folder')
        )
        copy_to_action = QAction(_copy_label, parent_widget)
        copy_to_action.setEnabled(bool(filepath))

        def _copy_to_folder(_checked=False, _targets=_copy_targets):
            copy_handler(list(_targets))

        copy_to_action.triggered.connect(_copy_to_folder)
        menu.addAction(copy_to_action)

    # 删除（#130）：范围规则与「修改鸟种」相同——点中的照片在勾选集里就删整个
    # 勾选集，否则只删这一张；全屏只删当前这张。走浏览器唯一的删除实现，
    # 确认框（含「以后不再询问」）与附属文件清理都与 Delete 键一致。
    # Delete (#130): same scope rule as Edit Species; goes through the single
    # browser delete path, so confirmation and companion cleanup match the key.
    delete_handler = getattr(parent_widget, "_delete_photos", None)
    if callable(delete_handler):
        _del_targets = _species_edit_targets(parent_widget, photo)
        _del_label = (
            _i18n.t('browser.ctx_delete_batch').format(count=len(_del_targets))
            if len(_del_targets) > 1 else _i18n.t('browser.ctx_delete')
        )
        menu.addSeparator()
        delete_action = QAction(_del_label, parent_widget)

        def _delete(_checked=False, _targets=_del_targets):
            stack = getattr(parent_widget, "_stack", None)
            in_fullscreen = bool(stack is not None and stack.currentIndex() == _PAGE_FULLSCREEN)
            delete_handler(list(_targets), in_fullscreen=in_fullscreen)

        delete_action.triggered.connect(_delete)
        menu.addAction(delete_action)

        # 永久删除:范围同上,总会先弹永久删除确认 / same scope, always confirmed
        _perm_label = (
            _i18n.t('browser.ctx_delete_permanent_batch').format(count=len(_del_targets))
            if len(_del_targets) > 1 else _i18n.t('browser.ctx_delete_permanent')
        )
        permanent_action = QAction(_perm_label, parent_widget)

        def _delete_permanently(_checked=False, _targets=_del_targets):
            stack = getattr(parent_widget, "_stack", None)
            in_fullscreen = bool(stack is not None and stack.currentIndex() == _PAGE_FULLSCREEN)
            delete_handler(list(_targets), in_fullscreen=in_fullscreen, permanent=True)

        permanent_action.triggered.connect(_delete_permanently)
        menu.addAction(permanent_action)

    return menu


def _show_context_menu_impl(parent_widget, photo: dict, pos, directory: str):
    """构建并在 pos 处弹出右键菜单(C4)。"""
    menu = _build_context_menu(parent_widget, photo, directory)
    menu.exec(pos)


def _move_to_trash(filepath: str) -> bool:
    """将文件移入系统回收站（跨平台）。返回是否成功。"""
    if not filepath:
        return False
    filepath = os.path.normpath(filepath)  # 消除 ./ 等冗余路径符，防止 Finder 误删父目录
    if not os.path.isfile(filepath):       # 只允许删除文件，禁止误删目录
        return False
    try:
        if sys.platform == "darwin":
            # macOS: osascript 调用 Finder 移入回收站。
            # 路径经 argv 传入，脚本本身是静态常量——绝不可把路径插值进脚本源。
            # 旧写法只转义双引号(filepath.replace('"', '\\"'))，反斜杠未转义，
            # 文件名中的 \" 组合会提前闭合 AppleScript 字符串，使其余部分作为
            # 代码执行(已实测可执行任意表达式)。macOS 文件名允许 \ 和 "，
            # 因此一个特制文件名即可在删除操作中触发任意代码执行。
            # Pass the path through argv against a static script — never
            # interpolate it into AppleScript source. The previous code escaped
            # only double quotes, leaving backslashes untouched, so a \" pair in
            # a filename closed the string early and executed the remainder as
            # code. macOS permits both \ and " in filenames, so a crafted name
            # meant arbitrary code execution during a delete.
            # POSIX file 的转换必须放在 tell 块之外：在 tell application "Finder"
            # 内部，POSIX file 会被 Finder 的术语解释，作用于变量时报 -1728。
            # The POSIX file coercion must happen outside the tell block: inside
            # tell application "Finder" it is resolved against Finder's own
            # terminology and fails with -1728 when applied to a variable.
            script = (
                "on run argv\n"
                "    set targetFile to POSIX file (item 1 of argv) as alias\n"
                '    tell application "Finder" to delete targetFile\n'
                "end run"
            )
            result = subprocess.run(
                ["osascript", "-e", script, "--", filepath],
                capture_output=True, text=True, timeout=10
            )
            return result.returncode == 0
        elif sys.platform == "win32":
            # Windows: SHFileOperationW (FOF_ALLOWUNDO 移入回收站)
            import ctypes
            from ctypes import wintypes
            class SHFILEOPSTRUCTW(ctypes.Structure):
                _fields_ = [
                    ("hwnd", wintypes.HWND),
                    ("wFunc", ctypes.c_uint),
                    ("pFrom", ctypes.c_wchar_p),
                    ("pTo", ctypes.c_wchar_p),
                    ("fFlags", ctypes.c_ushort),
                    ("fAnyOperationsAborted", wintypes.BOOL),
                    ("hNameMappings", ctypes.c_void_p),
                    ("lpszProgressTitle", ctypes.c_wchar_p),
                ]
            FO_DELETE = 0x0003
            FOF_ALLOWUNDO = 0x0040
            FOF_NOCONFIRMATION = 0x0010
            FOF_SILENT = 0x0004
            op = SHFILEOPSTRUCTW()
            op.wFunc = FO_DELETE
            op.pFrom = filepath + '\0'  # double null-terminated
            op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT
            shell32 = ctypes.windll.shell32
            result = shell32.SHFileOperationW(ctypes.byref(op))
            return result == 0
        else:
            print(f"⚠️ 当前平台不支持回收站: {sys.platform}")
            return False
    except Exception as e:
        print(f"⚠️ 移入回收站失败: {e}")
        return False


# 每批处理的照片张数(决定进度条刷新与取消的粒度,每批之间可取消)
# Photos per batch: sets progress / cancel granularity (cancel between batches).
_TRASH_BATCH_PHOTOS = 10

# 单次交给 Finder 的目标耗时。Finder 一次删除操作超过约 2 秒就会弹出它自己的
# 「废纸篓」进度窗,与我们的进度框重复(实测外接盘 60 个文件 3.09 秒必弹,15 个
# 0.85 秒不弹)。按实测每文件耗时动态决定每次交几个文件,控制在 0.8 秒内。
# Target duration of one Finder call. Finder shows its own Trash progress
# window once an operation exceeds ~2s (measured on an external disk: 60
# files / 3.09s showed it, 15 files / 0.85s did not), duplicating ours.
_FINDER_CALL_TARGET_SEC = 0.8
_FINDER_CHUNK_MAX = 40          # 单次文件数上限 / max files per call
# 每文件耗时估计(秒),首次保守取 0.1 → 首批 8 个;随实测更新,跨次删除沿用
# Seconds-per-file estimate; conservative start (8 files), refined per call.
_finder_secs_per_file = 0.1


def _move_many_to_trash(paths: list) -> list:
    """
    把一批文件移入系统回收站,逐个返回是否成功。

    macOS 上旧做法每个文件起一次 osascript 让 Finder 删,实测 195ms/文件;
    这里一次 osascript 交给 Finder 一块文件(实测 62 个文件 0.86 秒),仍走 Finder
    所以保留「放回原处」;块大小按实测速度控制在 0.8 秒内,避免 Finder 自己再
    弹「废纸篓」进度窗。脚本先逐个把路径转成 alias(不存在的记失败),再
    整批 delete;整批出错(如某文件被锁)时退回逐个 delete,保证每个文件的
    结果都准确。脚本出错或超时时以磁盘为准:文件已不在即算成功。
    Windows/其他平台逐个调用 _move_to_trash(SHFileOperationW 本身很快)。

    Move a batch of files to the system trash and report each outcome.
    On macOS one osascript hands the whole batch to Finder (62 files in
    0.86s vs 195ms per file before), keeping Finder's "Put Back". Paths
    are coerced to aliases one by one (missing ones fail), then deleted in
    one call; if that call errors (e.g. a locked file) it retries one by
    one so every result is exact. On script error/timeout the disk is the
    source of truth. Other platforms fall back to _move_to_trash per file.

    参数 / Parameters:
        paths (list): 文件路径列表(只接受普通文件,目录一律拒绝)
            / file paths (regular files only; directories are refused).

    返回 / Returns:
        list: 与 paths 一一对应的 bool / one bool per path.
    """
    results = [False] * len(paths)
    valid = []   # (下标, 规范化路径) / (index, normalized path)
    for i, p in enumerate(paths):
        if not p:
            continue
        p = os.path.normpath(p)   # 消除 ./ 等冗余路径符,防止 Finder 误删父目录
        if os.path.isfile(p):     # 只允许删除文件,禁止误删目录
            valid.append((i, p))
    if not valid:
        return results

    if sys.platform != "darwin":
        for i, p in valid:
            results[i] = _move_to_trash(p)
        return results

    # 脚本源是静态常量,路径全部经 argv 传入——绝不可把路径插值进脚本源
    # (理由见 _move_to_trash)。返回与 argv 等长的 "1"/"0" 串。
    # Static script; paths only via argv (see _move_to_trash). Returns a
    # "1"/"0" string as long as argv.
    script = (
        "on run argv\n"
        "    set n to count of argv\n"
        "    set flags to {}\n"
        "    set als to {}\n"
        "    set idx to {}\n"
        "    repeat with i from 1 to n\n"
        '        set end of flags to "0"\n'
        "        try\n"
        "            set end of als to ((POSIX file (item i of argv)) as alias)\n"
        "            set end of idx to i\n"
        "        end try\n"
        "    end repeat\n"
        "    if (count of als) > 0 then\n"
        "        try\n"
        '            tell application "Finder" to delete als\n'
        "            repeat with i in idx\n"
        '                set item i of flags to "1"\n'
        "            end repeat\n"
        "        on error\n"
        "            repeat with k from 1 to count of als\n"
        "                try\n"
        '                    tell application "Finder" to delete (item k of als)\n'
        '                    set item (item k of idx) of flags to "1"\n'
        "                end try\n"
        "            end repeat\n"
        "        end try\n"
        "    end if\n"
        '    set AppleScript\'s text item delimiters to ""\n'
        "    return flags as text\n"
        "end run"
    )
    # 分块交给 Finder:每块大小按实测速度定,让单次操作远低于 Finder 弹窗阈值
    # Chunk by measured speed so no single Finder call nears its ~2s window
    global _finder_secs_per_file
    pos = 0
    while pos < len(valid):
        # +1e-9 防浮点误差(0.8/0.2 得 3.999…)/ guard float error
        size = int(_FINDER_CALL_TARGET_SEC / max(_finder_secs_per_file, 0.005) + 1e-9)
        chunk = valid[pos:pos + max(1, min(_FINDER_CHUNK_MAX, size))]
        pos += len(chunk)
        flags = ""
        started = time.monotonic()
        try:
            result = subprocess.run(
                ["osascript", "-e", script, "--", *[p for _, p in chunk]],
                capture_output=True, text=True, timeout=30 + 2 * len(chunk),
            )
            if result.returncode == 0:
                flags = result.stdout.strip()
            else:
                print(f"[Delete] Finder batch trash failed: {result.stderr.strip()}")
        except Exception as e:
            print(f"[Delete] Finder batch trash failed: {e}")
        _finder_secs_per_file = (time.monotonic() - started) / len(chunk)
        for k, (i, p) in enumerate(chunk):
            reported = k < len(flags) and flags[k] == "1"
            # 以磁盘为准:脚本中途出错/超时时已移走的文件也如实算成功
            # Disk is the truth: files moved before an error/timeout count as done
            results[i] = reported or not os.path.lexists(p)
    return results


def _expand_burst_groups(photos: list) -> list:
    """
    把折叠的连拍卡片展开成整组成员(去重、保持顺序),普通照片原样保留。

    网格里一组连拍折叠成一张卡片(带张数角标),卡片的记录只是组里代表那一张
    加上 burst_photos 成员列表。删除若只拿代表那张去删,剩下的成员会重新折叠
    成新卡片——表现为「全选删除后总剩几张,一组 N 张要删 N 轮」。展开后与
    「修改鸟种」作用于整组(core/rating_mover)的语义一致。

    Expand collapsed burst cards into all their members (deduplicated, order
    kept). A collapsed card's record is just the representative plus
    burst_photos; deleting only it left the rest to re-collapse, so a burst of
    N needed N rounds. Matches species edits, which act on the whole burst.

    参数 / Parameters:
        photos (list): 网格上选中的卡片记录 / selected card records.

    返回 / Returns:
        list: 展开后的照片记录 / expanded photo records.
    """
    out = []
    seen = set()
    for photo in photos:
        members = photo.get("burst_photos") if photo.get("is_burst_group") else None
        for member in (members or [photo]):
            ident = _photo_identity(member)
            if ident in seen:
                continue
            seen.add(ident)
            out.append(member)
    return out


def _remove_many(paths: list) -> list:
    """
    永久删除一批文件(不进回收站),逐个返回是否成功。

    实测外接盘 90 个文件 0.05 秒,而经 Finder 进废纸篓约 4.5 秒。只删普通文件,
    目录与不存在的路径一律失败;只读等原因删不掉的照实报失败。

    Permanently delete files (no trash), reporting each outcome. 90 files on
    an external disk took 0.05s versus ~4.5s through Finder. Regular files
    only; directories and missing paths fail, as do undeletable files.

    参数 / Parameters:
        paths (list): 文件路径列表 / file paths.

    返回 / Returns:
        list: 与 paths 一一对应的 bool / one bool per path.
    """
    results = [False] * len(paths)
    for i, p in enumerate(paths):
        if not p:
            continue
        p = os.path.normpath(p)
        if not os.path.isfile(p):         # 只允许删除文件,禁止误删目录
            continue
        try:
            os.remove(p)
            results[i] = True
        except OSError as e:
            print(f"[Delete] permanent delete failed: {p}: {e}")
    return results


def _trash_photo_jobs(jobs: list, progress=None, cancelled=None,
                      permanent: bool = False) -> list:
    """
    按批删除照片(默认移入回收站,permanent=True 时永久删除):先删一批照片本体,
    本体成功的才删它们的 XMP 边车 / 配套 JPEG,再清内部缓存(#131 的顺序与语义
    不变)。不碰 Qt,可在后台线程跑。

    附属文件清理失败只记日志、不算删除失败——本体已经进了回收站。

    Trash photos in batches: the main files first, then the sidecars /
    paired JPEGs of the ones that succeeded, then cache files (#131 order
    and semantics kept). Qt-free, so it runs on a worker thread. A failed
    companion is logged but does not fail the photo.

    参数 / Parameters:
        jobs (list): 每张照片一个 (本体路径, 附属文件列表, 缓存文件列表);
            本体路径为空(无路径的残留记录)视为已删除
            / one (main path, companions, caches) per photo; an empty main
            path (path-less DB row) counts as deleted.
        progress (callable, optional): 每批完成后调用 progress(已处理, 总数)
            / called as progress(done, total) after each batch.
        cancelled (callable, optional): 返回 True 时不再开始下一批
            / when it returns True no further batch is started.
        permanent (bool): True 为永久删除(不进回收站)/ delete permanently.

    返回 / Returns:
        list: 每张照片 True=已删 / False=失败 / None=取消未处理
            / per photo True=deleted, False=failed, None=not attempted.
    """
    from tools.utils import log_message
    # 调用时再取函数,便于测试替换 / resolved at call time so tests can stub
    remover = _remove_many if permanent else _move_many_to_trash
    total = len(jobs)
    outcome: list = [None] * total
    for start in range(0, total, _TRASH_BATCH_PHOTOS):
        if cancelled is not None and cancelled():
            break
        batch = list(range(start, min(start + _TRASH_BATCH_PHOTOS, total)))
        with_path = [i for i in batch if jobs[i][0]]
        for i in batch:
            if not jobs[i][0]:
                outcome[i] = True
        main_ok = remover([jobs[i][0] for i in with_path])
        companion_paths = []
        for i, ok in zip(with_path, main_ok):
            outcome[i] = ok
            if ok:
                companion_paths.extend(jobs[i][1])
        for path, ok in zip(companion_paths, remover(companion_paths)):
            if not ok:
                log_message(f"[Delete] companion not deleted: {path}")
        for i, ok in zip(with_path, main_ok):
            if not ok:
                continue
            for path in jobs[i][2]:
                try:
                    os.remove(path)
                except OSError as e:
                    log_message(f"[Delete] cache not removed: {path}: {e}")
        if progress is not None:
            progress(batch[-1] + 1, total)
    return outcome


def _photo_companion_files(photo: dict) -> tuple:
    """
    列出删除一张照片时要一并清理的附属文件（不含照片本体）。

    此前删除只把 RAW 放进回收站，XMP 边车留在原目录成了孤儿，.superpicky 里
    这张照片的缓存图也一直留着（#131）。

    - 移入回收站（可找回）：
      - 与本体同目录同名的 .xmp 边车（SuperPicky / Lightroom 写的元数据）；
      - RAW+JPEG 拍摄的配套相机 JPEG——界面上两者显示为同一张照片，删除
        这张照片就应当两个文件一起删（用户已拍板）。
      两者都只按本体的目录 + 主名推导，不信任数据库路径。
    - 直接删除：本照片根目录 .superpicky 内的预览 / 裁切 / YOLO 调试图，
      可随时重新生成；范围之外的路径一律忽略。

    List the files to clean up alongside a deleted photo (#131). Trashed
    (recoverable): the same-stem .xmp sidecar and the paired camera JPEG of a
    RAW+JPEG shot, which the UI shows as one photo. Removed outright: the
    regenerable internal .superpicky cache images.

    参数 / Parameters:
        photo (dict): 经 _resolve_photo_paths 解析的照片记录（含 _base_dir）
            / photo record resolved by _resolve_photo_paths (with _base_dir).

    返回 / Returns:
        tuple[list[str], list[str]]: (要移入回收站的文件, 要直接删除的缓存)
        (files to trash, cache files to remove); only existing files, never
        the main file itself.
    """
    from core.rating_mover import _is_internal_cache_path
    from tools.file_utils import sibling_jpeg

    main = os.path.normpath(photo.get("current_path") or photo.get("original_path") or "")

    def _is_main(path: str) -> bool:
        """同一个文件（含大小写不敏感文件系统）/ same file as the main one."""
        try:
            return os.path.samefile(path, main)
        except OSError:
            return os.path.normcase(path) == os.path.normcase(main)

    to_trash = []

    def _add_trash(path: str) -> None:
        if path and os.path.isfile(path):
            path = os.path.normpath(path)
            if not _is_main(path) and path not in to_trash:
                to_trash.append(path)

    # 安全：要删的用户文件只按「与本体同目录、同主名」推导，不信任数据库里记录的
    # 路径——report.db 可能随别人分享的文件夹而来或被篡改，否则可借 temp_jpeg_path
    # 把任意文件移进回收站。RAW+JPEG 的配套 JPEG 本来就与 RAW 同目录同名。
    # Security: derive deletable user files from the main file's directory and
    # stem only; never trust DB-recorded paths (a shared or tampered report.db
    # could otherwise point temp_jpeg_path at any file).
    if main and main != ".":
        _add_trash(os.path.splitext(main)[0] + ".xmp")
        _add_trash(sibling_jpeg(main) or "")

    # 缓存只删本照片根目录下 .superpicky 里的文件（直接删除不进回收站，范围必须锁死）
    # Caches are removed outright, so confine them to this photo's own
    # <base_dir>/.superpicky tree.
    caches = []
    base_dir = photo.get("_base_dir") or ""
    cache_root = os.path.realpath(os.path.join(base_dir, ".superpicky")) if base_dir else ""
    for key in ("temp_jpeg_path", "debug_crop_path", "yolo_debug_path"):
        path = photo.get(key) or ""
        if not (cache_root and path and _is_internal_cache_path(path) and os.path.isfile(path)):
            continue
        real = os.path.realpath(path)
        try:
            inside = os.path.commonpath([real, cache_root]) == cache_root
        except ValueError:      # Windows 不同盘符 / different drives on Windows
            inside = False
        if inside and real != cache_root and real not in caches:
            caches.append(real)
    return to_trash, caches


class ResultsBrowserWindow(QMainWindow):
    """
    独立的选鸟结果浏览器窗口。

    可以在主窗口之外独立显示/隐藏，不会阻塞主窗口操作。
    """

    # 后台任务完成后回主线程刷新界面。
    # 必须用信号而不是 QTimer.singleShot：后者从没有事件循环的工作线程调用
    # 时不会触发（已实测），界面就永远停在旧状态。跨线程信号走队列连接，是
    # Qt 里唯一可靠的回主线程方式。
    # Cross-thread signals are the only reliable way back to the GUI thread;
    # QTimer.singleShot silently never fires when called from a worker thread.
    bg_refresh_requested = Signal()
    species_change_failed = Signal(list)
    # 后台写鸟名元数据的进度 (已写, 总数)，经信号回主线程更新状态栏（#147）
    # Background species-metadata progress (done, total), routed to the status bar (#147)
    species_metadata_progress = Signal(int, int)
    # 「复制到文件夹」后台进度（千分比）与结果，经信号回主线程
    # "Copy to Folder" progress (per mille) and result, routed back to the GUI thread
    photo_copy_progress = Signal(int)
    photo_copy_finished = Signal(object)
    # 多张删除的后台进度 (已处理, 总数) 与逐张结果,经信号回主线程
    # Multi-photo delete progress (done, total) and per-photo outcome, to the GUI thread
    photo_delete_progress = Signal(int, int)
    photo_delete_finished = Signal(object)
    closed = Signal()   # 窗口关闭时通知主窗口

    def __init__(self, parent=None):
        super().__init__(parent)
        self.i18n = get_i18n()
        self._db: Optional[ReportDB] = None
        self._correction_tracker = None  # 惰性创建的纠错记录器 / lazily-created CorrectionTracker
        self._directory: str = ""
        self._all_photos: list = []
        self._filtered_photos: list = []
        self._raw_filtered_photos: list = [] # V5: Store unfiltered sorted photos
        self._expanded_bursts: set = set()   # V5: Track expanded burst IDs
        # #167：改星级后照片不符合星级筛选、或正按星级排序时，先留在原位（连按 ↓↓
        # 只改这一张），等用户切到别的照片 / 退出全屏再重放筛选。这里记下改星级时
        # 正在看的那张；None = 没有待刷新的改动。
        # #167: after a rating change that leaves the rating filter or affects a
        # rating sort, the photo stays put (repeated Down keeps editing it) until
        # the user moves to another photo / leaves fullscreen. Holds the identity
        # of the photo in view at the time; None = nothing pending.
        self._rating_reflow_anchor: Optional[tuple] = None
        self._is_merged: bool = False
        self._sub_dirs: list = []
        self._fullscreen_nav_photos: list = []
        self._apple_photos_importer = None
        self._apple_photos_progress = None
        # 正在进行的「复制到文件夹」：取消事件 / 线程 / 进度框 / 目标文件夹
        # The running "Copy to Folder": cancel event / thread / progress dialog / folder
        self._copy_cancel: Optional[threading.Event] = None
        self._copy_thread: Optional[threading.Thread] = None
        self._copy_progress_dialog: Optional[QProgressDialog] = None
        # 多张删除的后台状态:进行中时拒绝再次删除 / multi-delete state; blocks re-entry
        self._delete_cancel: Optional[threading.Event] = None
        self._delete_thread: Optional[threading.Thread] = None
        self._delete_progress_dialog: Optional[QProgressDialog] = None
        self._delete_pending: Optional[tuple] = None   # (照片列表, 是否全屏) / (photos, in_fullscreen)
        # 后台线程写入的逐张结果,关窗时据此同步删数据库记录 / outcome box read on close
        self._delete_result_box: dict = {}
        self._copy_dest: str = ""
        self._copy_plan = None
        # 多目录标签（实验室多目录，spec §4.4）：[(目录, 标签按钮)]；空表 = 不显示标签排。
        # _opened_folder 是最近一次 open_directory 打开的目录，用于高亮对应标签。
        # Folder tabs (Labs multi-folder, spec §4.4): [(folder, tab button)]; empty
        # means no tab row. _opened_folder is the folder last passed to
        # open_directory and decides which tab is highlighted.
        self._folder_tabs: list = []
        self._opened_folder: str = ""

        self._setup_window()
        self._setup_menu()
        self._setup_ui()
        self._setup_statusbar()

    # ------------------------------------------------------------------
    #  窗口配置
    # ------------------------------------------------------------------

    def _setup_window(self):
        self.setWindowTitle(self.i18n.t("browser.title"))
        self.setMinimumSize(1000, 680)
        self.resize(1280, 780)
        self.setStyleSheet(GLOBAL_STYLE)
        self.setFocusPolicy(Qt.StrongFocus)  # 确保窗口能接收键盘事件

        # 尝试复用主窗口图标
        try:
            import sys
            resource_base = getattr(sys, '_MEIPASS', os.path.dirname(os.path.dirname(__file__)))
            icon_path = os.path.join(resource_base, "img", "icon.png")
            if os.path.exists(icon_path):
                self.setWindowIcon(QIcon(icon_path))
        except Exception:
            pass

    def _setup_menu(self):
        menubar = self.menuBar()

        file_menu = menubar.addMenu(self.i18n.t("menu.file"))

        file_menu.addSeparator()

        close_action = QAction(self.i18n.t("buttons.close"), self)
        close_action.setShortcut("Ctrl+W")
        close_action.triggered.connect(self.close)
        file_menu.addAction(close_action)

    def _setup_ui(self):
        """
        布局：外层 QHBoxLayout = [QStackedWidget (左/中)] + [DetailPanel (右，始终可见)]
        QStackedWidget:
          Page 0 — 过滤面板 + 缩略图网格（两栏）
          Page 1 — 全屏查看器
        DetailPanel 在 Stack 外部，Tab 键开关可见性。
        """
        outer = QWidget()
        self.setCentralWidget(outer)
        outer_h = QHBoxLayout(outer)
        outer_h.setContentsMargins(0, 0, 0, 0)
        outer_h.setSpacing(0)

        # ── Stack（左/中部分）──────────────────────────────────────
        self._stack = QStackedWidget()
        outer_h.addWidget(self._stack, 1)

        # Page 0: 过滤面板 + 缩略图网格
        two_col = QWidget()
        main_h = QHBoxLayout(two_col)
        main_h.setContentsMargins(0, 0, 0, 0)
        main_h.setSpacing(0)

        # 左侧：过滤面板
        self._filter_panel = FilterPanel(self.i18n, self)
        self._filter_panel.filters_changed.connect(self._apply_filters)
        main_h.addWidget(self._filter_panel)

        # 中央：网格 + 工具栏
        center_widget = QWidget()
        center_widget.setStyleSheet(f"background-color: {COLORS['bg_primary']};")
        center_layout = QVBoxLayout(center_widget)
        center_layout.setContentsMargins(0, 0, 0, 0)
        center_layout.setSpacing(0)

        # 目录标签排在工具栏上方，只在多目录且至少 2 个目录有结果时显示
        # The folder tab row sits above the toolbar; shown only for 2+ result folders
        self._folder_tab_area = self._build_folder_tab_row()
        center_layout.addWidget(self._folder_tab_area)

        self._toolbar = self._build_toolbar()
        center_layout.addWidget(self._toolbar)

        self._thumb_grid = ThumbnailGrid(self.i18n, self)
        # 后台线程完成后的界面刷新与失败提示，一律经信号回主线程
        self.bg_refresh_requested.connect(self._refresh_after_background_change)
        self.species_change_failed.connect(self._show_species_change_failures)
        self.species_metadata_progress.connect(self._on_species_metadata_progress)
        self.photo_copy_progress.connect(self._on_photo_copy_progress)
        self.photo_copy_finished.connect(self._on_photo_copy_finished)
        self.photo_delete_progress.connect(self._on_photo_delete_progress)
        self.photo_delete_finished.connect(self._on_photo_delete_finished)

        self._thumb_grid.photo_selected.connect(self._on_photo_selected)
        self._thumb_grid.photo_double_clicked.connect(self._enter_fullscreen)
        self._thumb_grid.multi_selection_changed.connect(self._on_multi_selection_changed)
        self._thumb_grid.burst_badge_clicked.connect(self._toggle_burst)
        # issue #106: 网格鸟种编辑改由右键菜单进入(见 _show_context_menu_impl)
        # issue #106: grid species-edit now lives in the right-click menu
        center_layout.addWidget(self._thumb_grid, 1)

        main_h.addWidget(center_widget, 1)
        self._stack.addWidget(two_col)            # index 0

        # Page 1: 全屏查看器
        self._fullscreen = FullscreenViewer(self.i18n, self)
        self._fullscreen.close_requested.connect(self._exit_fullscreen)
        self._fullscreen.prev_requested.connect(self._fullscreen_prev)
        self._fullscreen.next_requested.connect(self._fullscreen_next)
        self._fullscreen.delete_requested.connect(self._on_delete_photo)
        self._fullscreen.permanent_delete_requested.connect(self._on_permanent_delete_photo)
        self._fullscreen.context_menu_requested.connect(self._on_fullscreen_context_menu)
        self._fullscreen.species_edit_requested.connect(self._on_species_edit_requested)
        self._fullscreen.crop_advice_requested.connect(self._on_crop_advice_requested)
        self._fullscreen.burst_sequence_requested.connect(self._open_burst_sequence)
        self._stack.addWidget(self._fullscreen)   # index 1

        # Page 2: 对比查看器（C5）
        self._comparison = ComparisonViewer(self.i18n, self)
        self._comparison.close_requested.connect(self._exit_comparison)
        self._comparison.rating_changed.connect(self._on_rating_changed)
        self._stack.addWidget(self._comparison)   # index 2

        # ── 右侧详情面板（始终显示，Tab 键开关）──────────────────
        self._detail_panel = DetailPanel(self.i18n, self)
        self._detail_panel.prev_requested.connect(self._prev_photo)
        self._detail_panel.next_requested.connect(self._next_photo)
        self._detail_panel.rating_change_requested.connect(self._on_panel_rating_requested)
        self._detail_panel.species_edit_requested.connect(self._on_species_edit_requested)
        self._detail_panel.crop_advice_requested.connect(self._on_crop_advice_requested)
        outer_h.addWidget(self._detail_panel, 0)

    def _build_toolbar(self) -> QWidget:
        """构建网格顶部工具栏（目录选择 + 缩略图尺寸滑块）。"""
        bar = QWidget()
        bar.setObjectName("toolbar")
        bar.setFixedHeight(52)
        bar.setStyleSheet(f"""
            QWidget#toolbar {{
                background-color: {COLORS['bg_elevated']};
                border-bottom: 1px solid {COLORS['border_subtle']};
            }}
        """)
        # 工具栏按钮统一规格：全局 QPushButton 样式带 12px 上下内边距，塞进 32px
        # 固定高度后文字只剩 8px，被挤得高低不一；带图标与不带图标的按钮排版又
        # 各不相同。这里在工具栏范围内把内边距改成 0 12px、字号统一 13px，并给
        # 每个按钮都配 16px 图标，使所有控件按同一基线垂直居中。
        # 部件自身样式表优先于祖先样式表，所以能覆盖全局按钮规则。
        # Uniform toolbar buttons: the global 12px vertical padding left only
        # 8px of text room inside the fixed 32px height, so labels sat at
        # different heights. Scope a 0/12px padding and 13px font to the bar.
        bar.setStyleSheet(bar.styleSheet() + f"""
            QWidget#toolbar QPushButton {{
                padding: 0px 12px;
                min-height: 0px;
                font-size: 13px;
                border-radius: 6px;
            }}
            QWidget#toolbar QPushButton#tertiary {{
                background-color: transparent;
                border: none;
                color: {COLORS['text_secondary']};
            }}
            QWidget#toolbar QPushButton#tertiary:hover {{
                background-color: {COLORS['bg_card']};
                color: {COLORS['text_primary']};
            }}
            QWidget#toolbar QPushButton#secondary {{
                background-color: {COLORS['bg_card']};
                border: 1px solid {COLORS['border']};
                color: {COLORS['text_secondary']};
            }}
            QWidget#toolbar QPushButton#secondary:hover {{
                border-color: {COLORS['text_muted']};
                color: {COLORS['text_primary']};
            }}
            QWidget#toolbar QPushButton::menu-indicator {{
                subcontrol-position: right center;
                subcontrol-origin: padding;
                right: 8px;
            }}
        """)
        layout = QHBoxLayout(bar)
        layout.setContentsMargins(16, 8, 16, 8)
        layout.setSpacing(8)

        def _toolbar_button(text: str, icon_name: str, object_name: str,
                            tooltip: str) -> QPushButton:
            """
            生成统一规格的工具栏按钮（32px 高、16px 图标、详细提示气泡）。

            参数:
            text (str): 按钮文字
            icon_name (str): img/ico 下的 SVG 文件名
            object_name (str): 样式等级，"secondary"（有边框）或 "tertiary"（幽灵）
            tooltip (str): 鼠标停留时显示的功能说明

            返回:
            QPushButton: 尚未加入布局的按钮

            Build a uniform toolbar button (32px tall, 16px icon, tooltip).
            """
            # QPushButton 的图标与文字之间没有可设的间距，用一个前导空格隔开。
            # QPushButton has no icon-text spacing property; a leading space does it.
            btn = QPushButton(" " + text)
            btn.setIcon(load_tinted_icon(icon_name, ICON_IDLE, 16))
            btn.setIconSize(QSize(16, 16))
            btn.setObjectName(object_name)
            btn.setFixedHeight(32)
            btn.setToolTip(tooltip)
            return btn

        # P2: 返回主界面按钮（最左侧）
        back_btn = _toolbar_button(self.i18n.t("browser.back"), "birdhouse.svg",
                                   "tertiary", self.i18n.t("browser.back_tooltip"))
        back_btn.clicked.connect(self._go_back_to_main)
        layout.addWidget(back_btn)

        layout.addSpacing(4)

        # Directory switcher combo box
        self._dir_combo = QComboBox()
        self._dir_combo.setFixedHeight(32)
        self._dir_combo.setMinimumWidth(200)
        self._dir_combo.setMaximumWidth(400)
        self._dir_combo.setStyleSheet(f"""
            QComboBox {{
                color: {COLORS['text_secondary']};
                background: {COLORS['bg_primary']};
                border: 1px solid {COLORS['border_subtle']};
                border-radius: 4px;
                padding: 4px 8px;
                font-size: 12px;
                font-family: {FONTS['mono']};
            }}
            QComboBox::drop-down {{ border: none; width: 20px; }}
        """)
        # 弹出列表容器需逐个接线，祖先样式表够不到顶层 popup（见 ui/combo_popup.py）。
        # Per-instance styling: ancestor sheets cannot reach a top-level popup.
        style_combo_popup(self._dir_combo)
        self._dir_combo.currentIndexChanged.connect(self._on_subdir_changed)
        self._dir_combo.hide()
        layout.addWidget(self._dir_combo)

        # 目录显示标签：做成与按钮同高（32px）的胶囊，文字垂直居中，
        # 不再与旁边的按钮高低错开。悬停显示完整路径（_load_single 里设置）。
        # Directory name as a 32px pill so it lines up with the buttons.
        self._dir_label = QLabel(self.i18n.t("browser.open_dir"))
        self._dir_label.setFixedHeight(32)
        self._dir_label.setAlignment(Qt.AlignVCenter | Qt.AlignLeft)
        self._dir_label.setStyleSheet(f"""
            QLabel {{
                color: {COLORS['text_secondary']};
                font-size: 13px;
                font-family: {FONTS['mono']};
                background: {COLORS['bg_primary']};
                border: 1px solid {COLORS['border_subtle']};
                border-radius: 6px;
                padding: 0px 10px;
            }}
        """)
        self._dir_label.setSizePolicy(QSizePolicy.Maximum, QSizePolicy.Fixed)
        layout.addWidget(self._dir_label)

        # 合并目录入口紧挨目录名：它改变的正是「现在看的是哪些目录」。
        # 随时增删要一起统计的目录（可跨文件夹、跨盘）。
        # The merge entry sits next to the folder name it changes.
        merge_btn = _toolbar_button(self.i18n.t("browser.merge_dirs"), "square-stack.svg",
                                    "tertiary", self.i18n.t("browser.merge_dirs_tooltip"))
        merge_btn.clicked.connect(self._open_merge_picker)
        layout.addWidget(merge_btn)

        layout.addStretch(1)

        # 多选计数标签（C3，默认隐藏）
        self._select_count_label = QLabel("")
        self._select_count_label.setStyleSheet(f"""
            QLabel {{
                color: {COLORS['accent']};
                font-size: 12px;
                background: transparent;
            }}
        """)
        self._select_count_label.hide()
        layout.addWidget(self._select_count_label)

        # 对比按钮（C5，多选2张时显示）
        self._compare_btn = QPushButton(self.i18n.t("browser.compare_btn"))
        self._compare_btn.setObjectName("secondary")
        self._compare_btn.setFixedHeight(32)
        self._compare_btn.hide()
        self._compare_btn.clicked.connect(self._enter_comparison)
        layout.addWidget(self._compare_btn)

        # 「导出 ▾」菜单：分享报告 / eBird 记录 / 「照片」App 三个出口收进一个
        # 按钮，工具栏不再挤满（英文界面尤其）。每项第二行写明作用于哪些照片，
        # 因为三者口径不同：
        #   - 分享报告：全部已载入照片，刻意**不受筛选影响**——报告的统计口径
        #     必须是「这次拍的全部」，跟随筛选会让命中率变成 62/62=100%（spec D4）；
        #   - eBird 记录：同样取全量——观测记录讲的是「这次拍到了什么」，跟随
        #     筛选会漏报；
        #   - 「照片」App：勾选优先，否则当前筛选结果（见 _apple_photos_target_photos）。
        # "Export ▾" menu gathering the three outputs. Report and eBird use the
        # full loaded set; the Photos import uses the checked/filtered photos.
        from ui.toolbar_menu import TwoLineMenuAction

        self._export_menu_btn = _toolbar_button(
            self.i18n.t("browser.export_menu"), "download.svg", "secondary",
            self.i18n.t("browser.export_menu_tooltip"))
        export_menu = QMenu(self._export_menu_btn)
        export_menu.setStyleSheet(f"""
            QMenu {{
                background-color: {COLORS['bg_elevated']};
                border: 1px solid {COLORS['border']};
                border-radius: 8px;
                padding: 4px;
            }}
        """)

        self._report_action = TwoLineMenuAction(
            export_menu, load_tinted_icon("gallery-thumbnails.svg", ICON_IDLE, 18),
            self.i18n.t("report_export.button"),
            self.i18n.t("report_export.menu_hint"),
            self.i18n.t("report_export.button_tip"))
        self._report_action.triggered.connect(self._export_report)
        export_menu.addAction(self._report_action)

        self._ebird_action = TwoLineMenuAction(
            export_menu, load_tinted_icon("bird.svg", ICON_IDLE, 18),
            self.i18n.t("ebird_export.button"),
            self.i18n.t("ebird_export.menu_hint"),
            self.i18n.t("ebird_export.button_tip"))
        self._ebird_action.triggered.connect(self._export_ebird)
        export_menu.addAction(self._ebird_action)

        # Apple Photos 导入严格限于 macOS；模块只在用户触发时惰性加载，Windows
        # 启动和打包运行路径不导入任何 AppleScript 控制代码。
        # Apple Photos import is macOS-only. Its controller is loaded lazily on
        # user action so Windows startup never imports AppleScript control code.
        self._apple_photos_action = None
        if sys.platform == "darwin":
            self._apple_photos_action = TwoLineMenuAction(
                export_menu, load_tinted_icon("image-plus.svg", ICON_IDLE, 18),
                self.i18n.t("browser.photos_import_btn"),
                self.i18n.t("browser.photos_import_hint"),
                self.i18n.t("browser.photos_import_tooltip"))
            self._apple_photos_action.setEnabled(False)
            self._apple_photos_action.triggered.connect(self._start_apple_photos_import)
            export_menu.addAction(self._apple_photos_action)

        self._export_menu_btn.setMenu(export_menu)
        layout.addWidget(self._export_menu_btn)
        # 报告 / eBird 入口由实验室开关决定可见性 / visibility follows the Labs switches
        self._refresh_lab_entries()

        layout.addSpacing(8)

        # 缩略图尺寸:标签 + 滑块绑成一组,紧贴显示；标签与滑块共用同一条提示
        # Thumbnail size: label + slider share one tooltip.
        size_box = QHBoxLayout()
        size_box.setContentsMargins(0, 0, 0, 0)
        size_box.setSpacing(6)
        size_label = QLabel(self.i18n.t("browser.size_label"))
        size_label.setStyleSheet(f"color: {COLORS['text_tertiary']}; font-size: 12px; background: transparent;")
        size_label.setToolTip(self.i18n.t("browser.size_tooltip"))
        size_box.addWidget(size_label)

        self._size_slider = QSlider(Qt.Horizontal)
        self._size_slider.setRange(80, 300)
        self._size_slider.setValue(160)
        self._size_slider.setFixedWidth(100)
        self._size_slider.setToolTip(self.i18n.t("browser.size_tooltip"))
        self._size_slider.valueChanged.connect(self._on_size_changed)
        size_box.addWidget(self._size_slider)
        layout.addLayout(size_box)

        # ExtremeSimple: 「提交本次纠错」按钮已从工具栏剥离（_on_submit_corrections/
        # _open_submission_review/CorrectionTracker 等纠错提交代码本身保留不动；
        # 鸟种手动编辑能力不受影响，record_correction_if_species_changed 仍会
        # 静默记录本地纠错样本，只是没有入口能打包提交。未来要恢复只需把这段
        # 按钮创建代码加回来）。
        # ExtremeSimple: the "Submit corrections" button is stripped from the
        # toolbar (_on_submit_corrections / _open_submission_review /
        # CorrectionTracker etc. are untouched). Manual species editing is
        # unaffected; record_correction_if_species_changed keeps silently
        # logging local correction samples, there's just no entry point to
        # package and submit them. Re-add this button-creation block to bring
        # it back.

        return bar

    # 标签文字里目录名的最大像素宽度：超出则中间省略，完整路径见悬停提示
    # Max pixel width of a folder name on a tab; longer names are elided in the middle
    _FOLDER_TAB_NAME_MAX_PX = 220

    def _build_folder_tab_row(self) -> QScrollArea:
        """
        构建目录标签排：一个只横向滚动的 QScrollArea，里面是一行筹码样式的标签。

        标签多或目录名长时只会出现横向滚动条，不会把窗口撑宽，也不挤压下方工具栏。
        默认隐藏，由 set_folder_tabs 决定是否显示。

        返回:
        QScrollArea: 标签排容器（已隐藏）

        Build the folder tab row: a horizontally scrolling QScrollArea holding
        one row of chip-style tabs. Many tabs or long names only add a
        horizontal scrollbar; the window is never widened. Hidden until
        set_folder_tabs decides to show it.

        Return:
        QScrollArea: the (hidden) tab row container
        """
        area = QScrollArea()
        area.setObjectName("folderTabArea")
        area.setFrameShape(QFrame.NoFrame)
        area.setWidgetResizable(True)
        area.setHorizontalScrollBarPolicy(Qt.ScrollBarAsNeeded)
        area.setVerticalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
        # 44px 放得下 28px 标签 + 上下边距；横向滚动条出现时占用下边距那一条
        # 44px fits a 28px tab plus margins; a horizontal scrollbar takes the bottom margin
        area.setFixedHeight(44)
        area.setStyleSheet(f"""
            QScrollArea#folderTabArea {{
                background-color: {COLORS['bg_elevated']};
                border: none;
                border-bottom: 1px solid {COLORS['border_subtle']};
            }}
            QWidget#folderTabRow {{ background: transparent; }}
        """)

        row = QWidget()
        row.setObjectName("folderTabRow")
        self._folder_tab_layout = QHBoxLayout(row)
        self._folder_tab_layout.setContentsMargins(16, 6, 16, 6)
        self._folder_tab_layout.setSpacing(6)
        self._folder_tab_layout.addStretch(1)
        area.setWidget(row)
        area.hide()
        return area

    @staticmethod
    def _folder_tab_style(active: bool) -> str:
        """
        目录标签样式：沿用过滤面板评分筹码的圆角描边外观；选中的用强调色底。

        参数:
        active (bool): 是否为当前打开的目录

        返回:
        str: 按钮样式表

        Folder tab style: the rating-chip look from the filter panel; the
        active tab gets the accent background.

        Parameters:
        active (bool): whether this is the folder currently open

        Return:
        str: button stylesheet
        """
        if active:
            return (
                f"QPushButton {{ background-color: {COLORS['accent']};"
                f" border: 1px solid {COLORS['accent']};"
                f" border-radius: 6px;"
                f" color: {COLORS['bg_void']};"
                f" font-size: 13px; padding: 3px 10px; }}"
            )
        return (
            f"QPushButton {{ background-color: transparent;"
            f" border: 1px solid {COLORS['border']};"
            f" border-radius: 6px;"
            f" color: {COLORS['text_secondary']};"
            f" font-size: 13px; padding: 3px 10px; }}"
            f" QPushButton:hover {{ background-color: {COLORS['bg_card']};"
            f" border-color: {COLORS['text_muted']}; color: {COLORS['text_primary']}; }}"
        )

    def set_folder_tabs(self, folders: list) -> None:
        """
        设置目录标签（多目录处理后由主窗口调用；单目录时传空表清掉）。

        规则（spec §4.4）:
          * 只为有结果的目录建标签（core.folder_queue.result_dirs 非空）：自己有
            ``.superpicky/report.db``，或者是批次模式处理过的父目录——它的 report.db
            在各个子目录里。查找器与 open_directory 用的是同一个
            （find_processed_subdirs），所以有标签的目录一定打得开。
          * 少于 2 个标签时整排隐藏（单个目录没有可切换的对象）。
          * 文字为「目录名 · N」，N 是该目录所有批次 summarize_directories 只读计数之和
            （不升级 schema）；任一批次计数失败或读不出时只显示目录名，标签照样保留。
          * 当前打开的目录对应的标签高亮。

        参数:
        folders (list): 主界面列表里的目录（按列表顺序）；空表 = 清掉标签

        Set the folder tabs (called by the main window after multi-folder
        work; an empty list clears them). Only folders with results get a tab
        (own report.db, or a parent whose batch-mode results live in
        sub-folders; same finder open_directory uses); fewer than 2 tabs hide
        the row; labels read "name · N" where N sums the read-only counts of
        the folder's batches, falling back to the bare name when any count
        fails; the open folder's tab is highlighted.

        Parameters:
        folders (list): folders from the main-window list, in list order; [] clears
        """
        from core.folder_queue import result_dirs

        # 清掉旧标签 / drop the old tabs
        for _path, btn in self._folder_tabs:
            self._folder_tab_layout.removeWidget(btn)
            btn.deleteLater()
        self._folder_tabs = []

        seen: set = set()
        result_folders: list = []
        batches: dict = {}            # 目录 -> 它的批次目录 / folder -> its batch folders
        for folder in folders or []:
            if not folder:
                continue
            key = os.path.normcase(os.path.abspath(folder))
            if key in seen:
                continue
            seen.add(key)
            dirs = result_dirs(folder)   # 不抛异常 / never raises
            if dirs:
                result_folders.append(folder)
                batches[folder] = dirs

        if len(result_folders) < 2:
            self._folder_tab_area.hide()
            return

        # 批次计数：一次只读查询全部批次，再按目录求和
        # Batch counts: one read-only query for all batches, summed per folder
        batch_counts: dict = {}
        try:
            # 模块属性查找（而非 from-import 到局部）便于测试替换
            # Attribute lookup (not a local from-import) so tests can patch it
            import tools.merged_report_db as merged_report_db
            all_batches = [d for f in result_folders for d in batches[f]]
            for entry in merged_report_db.summarize_directories(all_batches):
                batch_counts[entry.get("path")] = entry.get("photos")
        except Exception as e:  # noqa: BLE001 — 计数只是附加信息 / counts are optional
            from tools.utils import log_message
            log_message(f"[Browser] folder tab count failed: {e}")
            batch_counts = {}

        # 用标签实际字号（13px，见 _folder_tab_style）量宽度，省略位置才准
        # Measure with the tab's real 13px font so eliding matches what is drawn
        tab_font = QFont(self.font())
        tab_font.setPixelSize(13)
        metrics = QFontMetrics(tab_font)
        for i, folder in enumerate(result_folders):
            name = os.path.basename(folder.rstrip("/\\")) or folder
            name = metrics.elidedText(name, Qt.ElideMiddle, self._FOLDER_TAB_NAME_MAX_PX)
            parts = [batch_counts.get(d) for d in batches[folder]]
            n = sum(parts) if parts and all(isinstance(x, int) for x in parts) else None
            text = f"{name} \u00b7 {n}" if n is not None else name
            btn = QPushButton(text)
            btn.setCheckable(True)
            btn.setFixedHeight(28)
            btn.setCursor(Qt.PointingHandCursor)
            btn.setToolTip(folder)
            btn.clicked.connect(lambda _checked=False, p=folder: self._on_folder_tab_clicked(p))
            # 插在末尾的 stretch 之前 / insert before the trailing stretch
            self._folder_tab_layout.insertWidget(i, btn)
            self._folder_tabs.append((folder, btn))

        self._refresh_folder_tab_highlight()
        self._folder_tab_area.show()

    def _refresh_folder_tab_highlight(self) -> None:
        """
        按 _opened_folder 高亮对应标签，其余恢复常态。

        Highlight the tab matching _opened_folder and reset the others.
        """
        current = (os.path.normcase(os.path.abspath(self._opened_folder))
                   if self._opened_folder else "")
        for folder, btn in self._folder_tabs:
            active = bool(current) and os.path.normcase(os.path.abspath(folder)) == current
            btn.setChecked(active)
            btn.setStyleSheet(self._folder_tab_style(active))

    def _on_folder_tab_clicked(self, folder: str) -> None:
        """
        点目录标签：按单独打开该目录的方式打开（不弹批次清单），然后高亮该标签。

        点当前目录的标签不重新载入；后台删除 / 复制进行中不切换（两者的进度框是
        窗口模态的，正常点不到这里，这是防御）。

        参数:
        folder (str): 标签对应的目录

        Tab click: open the folder exactly as when opened alone (no batch
        picker), then highlight its tab. Clicking the open folder's tab does
        not reload; a running delete/copy blocks switching (their progress
        dialogs are window-modal, so this is only a guard).

        Parameters:
        folder (str): the tab's folder
        """
        same = (bool(self._opened_folder)
                and os.path.normcase(os.path.abspath(self._opened_folder))
                == os.path.normcase(os.path.abspath(folder)))
        if same or self._delete_thread is not None or self._copy_thread is not None:
            self._refresh_folder_tab_highlight()
            return
        self.open_directory(folder, ask_batches=False)
        self._opened_folder = folder
        self._refresh_folder_tab_highlight()

    def _setup_statusbar(self):
        self._status_bar = QStatusBar()
        self._status_bar.setStyleSheet(f"""
            QStatusBar {{
                background-color: {COLORS['bg_elevated']};
                color: {COLORS['text_secondary']};
                font-size: 11px;
                border-top: 1px solid {COLORS['border_subtle']};
            }}
        """)
        self.setStatusBar(self._status_bar)
        self._status_bar.showMessage("—")

    # ------------------------------------------------------------------
    #  公共接口
    # ------------------------------------------------------------------

    def open_directory(self, directory: str, ask_batches: bool = True) -> None:
        """
        打开一个目录的选鸟结果。

        目录下若有多个已处理批次，先弹目录清单让用户挑（并可继续添加别处、
        别的盘上的目录）；只有一个批次就直接打开，不拿一行的选择框去打扰他。
        ask_batches=False（多目录标签切换时）不弹清单，直接载入全部批次——
        这仍是「该目录单独打开」的结果，只是免去逐个标签都弹一次的打扰。

        参数 / Args:
            directory: 用户选中的目录
            ask_batches: 有多个批次时是否弹清单；False 则全部载入。
                单目录调用方不传，行为不变。
                Whether to ask when several batches exist; False loads them all.
        """
        if not directory:
            return
        # 先退回缩略图网格，再换库（#172）：窗口是复用的，离开时停在全屏/对比页，
        # 换目录后那一页仍显示上个目录的照片，且全屏里的打星/删除会作用在它身上。
        # 必须在关旧库之前退：退全屏会把 #167 延迟的重排落到旧目录的数据上。
        # Return to the grid before swapping the database (#172); must run while
        # the old database is still open (see _return_to_grid).
        self._return_to_grid()
        # 记下打开的目录，供目录标签高亮 / remembered for folder-tab highlighting
        self._opened_folder = directory

        if self._db:
            try:
                self._db.close()
            except Exception:
                pass
            self._db = None

        self._is_merged = False
        self._sub_dirs = []

        chosen = self._resolve_directories(directory, ask_batches)
        if self._folder_tabs:
            self._refresh_folder_tab_highlight()
        if not chosen:
            return
        self._apply_selection(chosen)

    def _return_to_grid(self) -> None:
        """
        若停在全屏页或对比页，按各自的正常退出流程回到缩略图网格（issue #172）。

        结果浏览器是复用的单例，离开时只隐藏，停在哪一页就留在哪一页。换目录
        只换数据与列表，若不先退回网格，全屏页会继续显示并操作上个目录的照片
        （打星/删除/改鸟种都读全屏页当前照片），右侧详情却已是新目录的。
        走 _exit_fullscreen / _exit_comparison 而不是直接切页：前者还会恢复
        详情面板的全图视图并落下 #167 延迟的星级重排，后者会把隐藏的详情面板
        重新显示出来。调用时旧库须仍打开，重排才作用在旧目录上。

        Leave the fullscreen or comparison page through its normal exit so a
        reused (merely hidden) browser does not keep showing and acting on the
        previous folder's photo after a folder switch (#172). The exits also
        restore the detail panel and flush the deferred #167 reflow, so call
        this while the old database is still open.
        """
        page = self._stack.currentIndex()
        if page == _PAGE_FULLSCREEN:
            self._exit_fullscreen()
        elif page == _PAGE_COMPARISON:
            self._exit_comparison()

    def _resolve_directories(self, directory: str, ask_batches: bool = True) -> list:
        """
        决定要载入哪些目录。

        三种情况 / Three cases:
          * 多个批次 → 弹清单让用户挑（预填找到的批次）；ask_batches=False 时全部载入
          * 一个批次 → 直接用它
          * 没有结果 → 给出原有提示，什么都不载入

        参数 / Args:
            directory: 用户选中的目录
            ask_batches: 多个批次时是否弹清单 / ask when several batches exist

        返回 / Returns:
            list: 要载入的目录；用户取消或无结果时为空
        """
        from tools.merged_report_db import find_processed_subdirs

        processed = find_processed_subdirs(directory)
        if len(processed) > 1:
            if not ask_batches:
                return processed
            return self._ask_which_batches(processed)
        if processed:
            return processed

        db_path = os.path.join(directory, ".superpicky", "report.db")
        if not os.path.exists(db_path):
            self._show_no_db_hint(directory)
            return []
        return [directory]

    def _apply_selection(self, dirs: list) -> None:
        """
        按给定的目录集合载入结果：一个目录走单目录模式，多个走合并模式。

        合并根由 merge_root() 决定——用户可以把任意位置的目录凑在一起，不再
        保证有共同父目录（甚至可能跨盘），所以根不能想当然地取「用户点开的
        那个文件夹」。

        参数 / Args:
            dirs: 要载入的批次目录绝对路径
        """
        from tools.merged_report_db import merge_root

        dirs = [d for d in dirs if d]
        if not dirs:
            return

        if len(dirs) == 1:
            self._sub_dirs = []
            self._populate_dir_combo("", [])
            self._directory = dirs[0]
            self._load_single(dirs[0])
            return

        root = merge_root(dirs) or os.path.dirname(dirs[0])
        self._sub_dirs = list(dirs)
        self._populate_dir_combo(root, dirs)
        self._directory = root
        self._load_merged(root, dirs)

    def _populate_dir_combo(self, root: str, dirs: list) -> None:
        """
        重建顶部的目录切换下拉；dirs 为空时隐藏它、改回单目录标签。

        条目文案用相对合并根的路径，跨盘时 relpath 不可用，退回目录名。
        Labels use paths relative to the merge root, falling back to the folder
        name when the batch lives on another volume.
        """
        self._dir_combo.blockSignals(True)
        self._dir_combo.clear()

        if not dirs:
            self._dir_combo.hide()
            self._dir_label.show()
            self._dir_combo.blockSignals(False)
            return

        total = sum(self._count_db_photos(d) for d in dirs)
        self._dir_combo.addItem(f"\U0001f4c2 All ({total})", "__ALL__")
        for d in dirs:
            try:
                rel = os.path.relpath(d, root)
            except ValueError:
                rel = os.path.basename(d) or d
            n = self._count_db_photos(d)
            label = f"  ./ ({n})" if rel == '.' else f"  {rel}/ ({n})"
            self._dir_combo.addItem(label, d)
        self._dir_combo.show()
        self._dir_label.hide()
        self._dir_combo.blockSignals(False)

    @Slot()
    def _open_merge_picker(self) -> None:
        """
        随时打开目录清单，增删要合并的目录后重新载入。

        入口不该只在「打开某个父目录」那一刻出现：用户常常先看完一天，才想起
        要把前几天一起算进来，而那几天可能在别的文件夹、别的盘上。
        """
        current = list(self._sub_dirs) if self._sub_dirs else (
            [self._directory] if self._directory else [])
        chosen = self._ask_which_batches(current)
        if not chosen:
            return
        if self._db:
            try:
                self._db.close()
            except Exception:
                pass
            self._db = None
        self._is_merged = False
        self._sub_dirs = []
        # 合并后看的已不是某一个标签对应的目录：取消高亮，标签保留以便切回
        # The merged view no longer matches a single tab: clear the highlight,
        # keep the tabs so the user can switch back.
        self._opened_folder = ""
        self._refresh_folder_tab_highlight()
        self._apply_selection(chosen)

    def _count_db_photos(self, directory: str) -> int:
        db_path = os.path.join(directory, ".superpicky", "report.db")
        if not os.path.exists(db_path):
            return 0
        try:
            import sqlite3 as _sql
            conn = _sql.connect(db_path)
            n = conn.execute("SELECT COUNT(*) FROM photos WHERE rating != -1").fetchone()[0]
            conn.close()
            return n
        except Exception:
            return 0

    def _load_single(self, directory: str):
        self._is_merged = False
        try:
            self._db = ReportDB(directory)
        except Exception as e:
            QMessageBox.warning(self, "Error", str(e))
            return
        self._directory = directory
        short_name = os.path.basename(directory) or directory
        self._dir_label.setText(short_name)
        self._dir_label.setToolTip(directory)
        self._all_photos = self._db.get_all_photos()
        self._compute_burst_ids()
        # reset_all 会发出 filters_changed → _apply_filters，按当前星级筛选刷新鸟种下拉。
        # 这里不能再按「不限星级」重算一遍：那会把只在其他星级才有的「其他鸟类」
        # 兜底项加回来，选中后查出来是空的、选项随即消失（#148）。
        # reset_all emits filters_changed -> _apply_filters, which refreshes the
        # species dropdown for the active rating filter. Recomputing it here
        # unrestricted re-added an "Other birds" item that is empty under that
        # filter, so picking it showed nothing and the item vanished (#148).
        self._filter_panel.reset_all()
        if len(self._all_photos) > 0 and len(self._filtered_photos) == 0:
            self._filter_panel.select_all_ratings()
        self.setWindowTitle(f"{self.i18n.t('browser.title')} \u2014 {short_name}")

    def _ask_which_batches(self, processed: list) -> list:
        """
        弹出目录清单，返回用户勾选的目录；取消或未选则返回空列表。

        清单预填传入的目录，用户可在框内继续添加任意位置（包括别的盘）的目录。
        概览数字走只读查询（summarize_directories），不会为了列表上的两个数字
        就去升级用户几十个库的 schema——他可能看一眼就取消了。

        Ask which directories to merge, prefilled with the ones found; the user
        can add more from anywhere. Per-row counts come from a read-only query
        so nothing is migrated for a directory the user may not open.

        参数 / Args:
            processed: 预填的目录（可为空）

        返回 / Returns:
            list: 选中的目录绝对路径；用户取消时为空
        """
        from tools.merged_report_db import summarize_directories

        entries = summarize_directories(processed)
        dialog = DirectorySelectDialog(self.i18n, entries, self)
        if dialog.exec() != QDialog.Accepted:
            return []
        chosen = dialog.selected_directories()
        if not chosen:
            StyledMessageBox.warning(self, self.i18n.t("messages.hint"),
                                     self.i18n.t("dir_select.none_selected"))
            return []
        return chosen

    def _load_merged(self, root_dir: str, sub_dirs: list):
        from tools.merged_report_db import MergedReportDB, merged_span_label
        self._is_merged = True
        try:
            self._db = MergedReportDB(root_dir, sub_dirs)
        except Exception as e:
            QMessageBox.warning(self, "Error", str(e))
            return
        self._directory = root_dir
        self._all_photos = self._db.get_all_photos()
        self._compute_burst_ids()
        # reset_all 会发出 filters_changed → _apply_filters，按当前星级筛选刷新鸟种下拉。
        # 这里不能再按「不限星级」重算一遍：那会把只在其他星级才有的「其他鸟类」
        # 兜底项加回来，选中后查出来是空的、选项随即消失（#148）。
        # reset_all emits filters_changed -> _apply_filters, which refreshes the
        # species dropdown for the active rating filter. Recomputing it here
        # unrestricted re-added an "Other birds" item that is empty under that
        # filter, so picking it showed nothing and the item vanished (#148).
        self._filter_panel.reset_all()
        if len(self._all_photos) > 0 and len(self._filtered_photos) == 0:
            self._filter_panel.select_all_ratings()
        # 合并根的名字说明不了用户在看哪几天（多半是「2026」这种年份文件夹，
        # 跨盘时甚至是「/」），所以标题给首尾目录名与目录个数。
        # The merge root's name says nothing about which days are shown.
        span = merged_span_label(sub_dirs) or (os.path.basename(root_dir) or root_dir)
        self.setWindowTitle(
            f"{self.i18n.t('browser.title')} \u2014 "
            f"{self.i18n.t('browser.merged_title').format(span=span, count=len(sub_dirs))}")

    def _on_subdir_changed(self, index: int):
        if index < 0:
            return
        value = self._dir_combo.itemData(index)
        if value == "__ALL__":
            self._load_merged(self._directory, self._sub_dirs)
        else:
            self._load_single(value)

    def _compute_burst_ids(self):
        """
        载入时整理连拍分组（burst_id / burst_position）。

        单个目录：库里已有分组（引擎处理结束时写入，整不整理都有）就直接用，不再
        清空重算——否则「不整理」文件夹里引擎写的分组会被清掉，Birdsville 也跟着
        失去堆叠。库里一个分组都没有（引擎写库之前处理的老文件夹）才按 burst_NNN
        目录反推，兼容旧数据。
        合并多个批次：仍清空后按 burst_NNN 目录重编全局唯一的组号。各批次库里的
        组号会撞号，而浏览器多处只按 burst_id 分组，必须先重编。代价是合并视图
        打开后，未整理子目录的引擎分组会被清掉（旧浏览器整体被 Birdsville 替换前
        的已知取舍，重跑选片即可恢复）。

        Organize burst groups on load. Single directory: if the database already
        holds groups (written by the engine at the end of a run, organized or
        not) use them as-is — clearing would wipe the engine's groups in
        no-organize folders. Only a database without any group (an old folder)
        falls back to deriving them from burst_NNN folders. Merged batches still
        clear and renumber from burst_NNN folders, because per-batch ids collide
        and the browser groups by burst_id alone in many places.
        """
        if not self._db:
            return

        photos = self._db.get_all_photos()
        if not self._is_merged and any(p.get("burst_id") is not None for p in photos):
            self._all_photos = photos
            self._burst_totals = _burst_totals_from_photos(photos)
            return

        self._db.clear_burst_ids()
        burst_map = _build_burst_update_map(photos)
        if burst_map:
            self._db.update_burst_ids(burst_map)
            self._all_photos = self._db.get_all_photos()
        else:
            self._all_photos = photos

        if not self._all_photos:
            self._burst_totals = Counter()
            return

        self._burst_totals = _burst_totals_from_photos(self._all_photos)

    # ------------------------------------------------------------------
    #  私有槽
    # ------------------------------------------------------------------

    def release_directory(self) -> None:
        """
        关闭当前目录的 report.db 连接（窗口可能只是隐藏着）。主窗口重置目录前调用：
        Windows 上开着的数据库删不掉，会留下 report.db / -wal / -shm（#146）。
        之后再看结果会经 open_directory 重新打开。

        Close this folder's report.db connection (the window may merely be
        hidden). Called before the main window resets the folder, because on
        Windows an open database cannot be deleted (#146). Viewing results
        again reopens it through open_directory.
        """
        if self._db:
            try:
                self._db.close()
            except Exception:
                pass
            self._db = None

    @Slot()
    def _go_back_to_main(self):
        """P2: 隐藏结果浏览器，通过 closed 信号通知主窗口恢复显示。"""
        self.hide()
        self.closed.emit()

    @Slot()
    def _export_ebird(self) -> None:
        """
        导出 eBird 观测记录 CSV（eBird Record Format，可直接在网站导入）。

        口径为当前载入的**全量**照片，与报告导出一致：观测记录讲的是这次
        拍到了什么，跟随筛选会漏报。一天一份清单、同种一行、数量固定 1。

        地点名由用户填写一次、所有清单共用（按日期拆出的多份多为同一次外出；
        若确实换了地方，导入 eBird 后逐份改地点即可）。坐标自动取当天 GPS
        中位数，没有 GPS 就留空——eBird 会用地点名帮用户定位。

        Export observations in the eBird Record Format over the full loaded
        set: one checklist per date, one row per species, count fixed at 1.
        """
        from PySide6.QtWidgets import QInputDialog, QFileDialog
        from core.ebird_export import (build_checklists, summarize, to_rows,
                                       write_csv)

        if not self._all_photos or not self._directory:
            StyledMessageBox.warning(self, self.i18n.t("messages.hint"),
                                     self.i18n.t("ebird_export.no_photos"))
            return

        location, ok = QInputDialog.getText(
            self, self.i18n.t("ebird_export.title"),
            self.i18n.t("ebird_export.location_prompt"),
        )
        if not ok or not location.strip():
            return

        rows_in = [self._resolve_photo_paths(p) for p in self._all_photos]
        checklists = build_checklists(rows_in, location.strip())
        if not checklists:
            StyledMessageBox.warning(self, self.i18n.t("messages.hint"),
                                     self.i18n.t("ebird_export.no_records"))
            return

        default_name = f"ebird_{os.path.basename(self._directory.rstrip(os.sep))}.csv"
        path, _ = QFileDialog.getSaveFileName(
            self, self.i18n.t("ebird_export.save_title"),
            os.path.join(os.path.expanduser("~/Desktop"), default_name),
            "CSV (*.csv)",
        )
        if not path:
            return

        try:
            write_csv(path, to_rows(checklists))
        except OSError as e:
            StyledMessageBox.warning(
                self, self.i18n.t("messages.hint"),
                self.i18n.t("ebird_export.write_failed").format(error=e),
            )
            return

        stats = summarize(checklists)
        lines = [self.i18n.t("ebird_export.done").format(
            checklists=stats["checklists"], rows=stats["rows"], path=path)]
        # 需要人工核对的鸟种必须点名列出：它们在 CSV 里只有学名没有通用名，
        # 用户得知道进 eBird 后要处理哪几条。
        # Name the species needing review; they carry no common name in the CSV.
        review = stats["needs_review"]
        if review:
            lines.append("")
            lines.append(self.i18n.t("ebird_export.needs_review").format(
                count=len(review)))
            for item in review[:10]:
                lines.append(f"  • {item}")
            if len(review) > 10:
                lines.append("  …")
        StyledMessageBox.information(
            self, self.i18n.t("ebird_export.title"), "\n".join(lines)
        )

    def _export_report(self) -> None:
        """
        导出可分享的 HTML 报告。

        口径为当前载入的**全量**照片（`self._all_photos`），不跟随筛选面板
        （spec D4）。路径先经 _resolve_photo_paths 解析为绝对路径再交给生成器
        ——report.db 存的是相对路径，生成器不自行拼接（spec 4.2）。

        Export the shareable HTML report over the full loaded photo set.
        """
        import datetime

        from PySide6.QtCore import QUrl
        from PySide6.QtGui import QDesktopServices

        from constants import APP_VERSION
        from core.report_export import (aggregate, build_html, collect_image_jobs,
                                        encode_preview, estimate_size,
                                        build_output_path, preview_availability,
                                        write_report_atomically)
        from ui.report_export_dialog import ReportExportDialog
        from ui.custom_dialogs import StyledMessageBox

        if not self._all_photos or not self._directory:
            StyledMessageBox.warning(self, self.i18n.t("messages.hint"),
                                     self.i18n.t("report_export.no_photos"))
            return

        rows = [self._resolve_photo_paths(p) for p in self._all_photos]
        available, total = preview_availability(rows)

        # 预检 < 50%：拦住并说明原因（spec 7.1）。预览缓存被 keep_temp_files
        # 关掉后清理，是本功能最可能发生的失败。
        if total and available / total < 0.5:
            reply = StyledMessageBox.question(
                self, self.i18n.t("report_export.title"),
                self.i18n.t("report_export.previews_gone", count=total - available),
                yes_text=self.i18n.t("report_export.text_only"),
                no_text=self.i18n.t("labels.no"))
            if reply != StyledMessageBox.Yes:
                return

        probe = aggregate(rows, include_gps=False)
        jobs = collect_image_jobs(probe)
        counts = {}
        for job in jobs:
            kind = job.job_id.split(":", 1)[0]
            counts[kind] = counts.get(kind, 0) + 1
        est_bytes = estimate_size(counts)
        est_secs = max(1, int(len(jobs) * 0.06))

        dialog = ReportExportDialog(self.i18n, available, total, est_bytes,
                                    est_secs, self)
        if dialog.exec() != ReportExportDialog.Accepted:
            return
        options = dialog.get_options()

        data = aggregate(rows, include_gps=options["include_gps"])
        data = replace(data, dir_name=os.path.basename(self._directory) or self._directory)
        jobs = collect_image_jobs(data)

        progress = StyledProgressDialog(self.i18n.t("report_export.working"),
                                   self.i18n.t("report_export.cancel"),
                                   0, len(jobs), self)
        progress.setWindowModality(Qt.WindowModal)
        encoded = {}
        for index, job in enumerate(jobs):
            if progress.wasCanceled():
                return
            uri = encode_preview(job.path, job.max_edge, job.quality)
            if uri:
                encoded[job.job_id] = uri
            progress.setValue(index + 1)
        progress.close()

        is_zh = self.i18n.current_lang.startswith("zh")
        html = build_html(
            data, encoded, is_zh=is_zh, app_version=APP_VERSION,
            generated_at=datetime.datetime.now().strftime("%Y-%m-%d %H:%M"))
        out = build_output_path(self._directory, data.dir_name, is_zh,
                                datetime.date.today().isoformat())
        try:
            write_report_atomically(out, html)
        except OSError as exc:
            StyledMessageBox.warning(self, self.i18n.t("errors.error_title"),
                                     self.i18n.t("report_export.write_failed",
                                                 error=str(exc)))
            return
        QDesktopServices.openUrl(QUrl.fromLocalFile(out))

    def _resolve_photo_paths(self, photo: dict) -> dict:
        _PATH_KEYS = ('original_path', 'current_path', 'temp_jpeg_path',
                      'debug_crop_path', 'yolo_debug_path')
        resolved = dict(photo)
        if self._is_merged and 'source_dir' in photo:
            base_dir = os.path.join(self._directory, photo['source_dir'])
        else:
            base_dir = self._directory
        resolved['_base_dir'] = base_dir
        for key in _PATH_KEYS:
            val = photo.get(key)
            if val and not os.path.isabs(val):
                resolved[key] = os.path.join(base_dir, val)
        bid = resolved.get("burst_id")
        if bid is not None and hasattr(self, '_burst_totals'):
            resolved["burst_total"] = self._burst_totals.get(bid, 1)
        return resolved

    @Slot(dict)
    def _apply_filters(self, filters: dict):
        # 任何一次重放筛选都已反映最新星级，#167 的延迟刷新随之了结
        # Any re-apply already reflects the new ratings; the #167 deferral is done
        self._rating_reflow_anchor = None
        if not self._db:
            self._thumb_grid.load_photos([])
            self._update_status(0, 0)
            self._refresh_nav_buttons()
            return

        # 动态刷新鸟种下拉：只显示当前星级筛选下有照片的鸟种
        use_en = self.i18n.current_lang.startswith('en')
        species, has_other = compute_dropdown_species(
            self._db, use_en=use_en, ratings=filters.get('ratings')
        )
        if self._filter_panel.update_species_list(species, has_other):
            # 选中的鸟种在当前星级下已没有照片，下拉退回了「全部鸟种」：传进来的
            # filters 还带着旧鸟种，照它查会得到空网格，改用下拉现在的条件（#157）。
            # The selected species vanished and the combo fell back to "All"; the
            # incoming filters still name it, so re-read them (#157).
            filters = self._filter_panel.get_filters()

        raw_photos = self._db.get_photos_by_filters(filters)
        resolved_photos = [self._resolve_photo_paths(p) for p in raw_photos]
        # 文件名搜索（#166）：在其余筛选结果上再按文件名过滤，只影响显示
        # Filename search (#166): narrow the filtered result by name; display only
        from core.filename_search import filter_by_filename
        resolved_photos = filter_by_filename(resolved_photos, filters.get("filename_pattern", ""))
        self._raw_filtered_photos = resolved_photos

        total = len(self._all_photos)
        filtered = len(resolved_photos)
        self._update_status(total, filtered)
        self._filter_panel.update_count(filtered)

        self._update_display_list()

    def _update_display_list(self):
        """Flattens the filtered photos list considering the expanded state of burst groups."""
        # Group by burst_id to find the "best" representative photo for each group
        burst_map = {}
        for p in self._raw_filtered_photos:
            bid = p.get("burst_id")
            if bid is not None:
                if bid not in burst_map:
                    burst_map[bid] = []
                burst_map[bid].append(p)
        burst_map = {bid: photos for bid, photos in burst_map.items() if len(photos) > 1}

        best_burst_photos = {}
        for bid, photos in burst_map.items():
            best_photo = _burst_representative(photos)  # 折叠封面=组内锐度最高的一张
            best_burst_photos[bid] = _photo_identity(best_photo)

        grouped_photos = []
        processed_bursts = set()
        
        for p in self._raw_filtered_photos:
            bid = p.get("burst_id")
            
            if bid is None or bid not in burst_map:
                # Normal photo
                grouped_photos.append(dict(p))
            else:
                # It's part of a burst
                if bid in processed_bursts:
                    continue # Already handled this burst
                    
                processed_bursts.add(bid)
                burst_photos = burst_map[bid]
                
                burst_photos = sorted(burst_photos, key=_burst_sort_key)
                
                if bid in self._expanded_bursts:
                    # Expanded: add all photos in chronological order
                    for i, bp in enumerate(burst_photos, 1):
                        expanded_photo = dict(bp)
                        expanded_photo["is_expanded_burst_member"] = True
                        expanded_photo["burst_position_index"] = i
                        expanded_photo["burst_total_count"] = len(burst_photos)
                        expanded_photo["burst_id"] = bid
                        expanded_photo["is_burst_best"] = (_photo_identity(bp) == best_burst_photos[bid])
                        grouped_photos.append(expanded_photo)
                else:
                    # Collapsed: add only the representative photo
                    best_identity = best_burst_photos[bid]
                    best_p = next(x for x in burst_photos if _photo_identity(x) == best_identity)
                    
                    group_photo = dict(best_p)
                    group_photo["is_burst_group"] = True
                    group_photo["burst_count"] = len(burst_photos)
                    group_photo["burst_photos"] = burst_photos
                    group_photo["burst_id"] = bid
                    grouped_photos.append(group_photo)

        # Do NOT sort grouped_photos here. We want them in the exact order they appeared in _raw_filtered_photos,
        # which preserves the sorting (rating, time, etc.) applied by the database!
        # When a burst group is encountered, it is placed at the position of its first appearing member.
        
        self._filtered_photos = grouped_photos
        
        # Save selection state to try and restore it
        current_selection = self._thumb_grid._selected_key
        
        self._thumb_grid.load_photos(self._filtered_photos, keep_scroll=True)
        self._fullscreen.set_photo_list(self._filtered_photos)
        self._fullscreen_nav_photos = list(self._filtered_photos)

        if self._filtered_photos:
            target_identity = current_selection if current_selection else _photo_identity(self._filtered_photos[0])
            if not any(_photo_identity(p) == target_identity for p in self._filtered_photos):
                target_identity = _photo_identity(self._filtered_photos[0])

            selected_photo = next(p for p in self._filtered_photos if _photo_identity(p) == target_identity)
            self._thumb_grid.select_photo(selected_photo, ensure_visible=False)
            self._detail_panel.show_photo(selected_photo)
        else:
            self._detail_panel.clear()
        self._update_apple_photos_button()
        self._refresh_nav_buttons()

    @Slot(int)
    def _toggle_burst(self, burst_id: int):
        if len([p for p in self._raw_filtered_photos if p.get("burst_id") == burst_id]) <= 1:
            self._expanded_bursts.discard(burst_id)
            return
        if burst_id in self._expanded_bursts:
            self._expanded_bursts.remove(burst_id)
        else:
            self._expanded_bursts.add(burst_id)
        self._update_display_list()

    @Slot(dict)
    def _on_photo_selected(self, photo: dict):
        self._detail_panel.show_photo(photo)
        self._refresh_nav_buttons()
        # #167：离开改过星级的那张 → 重放筛选/排序。排到事件循环下一轮执行，
        # 不在网格的点击 / 翻页处理中途重建网格。
        # #167: leaving the re-rated photo re-applies filter/sort; queued so the
        # grid is not rebuilt in the middle of its own click/arrow handling.
        if (self._rating_reflow_anchor is not None
                and self._stack.currentIndex() == 0
                and _photo_identity(photo) != self._rating_reflow_anchor):
            QTimer.singleShot(0, self._flush_rating_reflow)

    def _rating_change_affects_view(self, new_rating: int) -> bool:
        """
        判断这次改星级是否影响网格（#167）：新星级不在当前星级筛选里（照片该消失），
        或正按星级排序（照片该挪位）。其余情况无需重建网格。

        参数:
        new_rating (int): 新星级

        返回:
        bool: 是否需要在离开这张后重放筛选

        Whether a rating change affects the grid (#167): the new rating falls
        outside the rating filter, or the grid is sorted by rating.
        """
        filters = self._filter_panel.get_filters()
        ratings = filters.get("ratings")
        if isinstance(ratings, list) and new_rating not in ratings:
            return True
        return filters.get("sort_by") == "rating_desc"

    def _flush_rating_reflow(self) -> None:
        """
        执行 #167 延迟的刷新：按当前条件重放筛选与排序（保留滚动位置与当前选中）。

        Run the deferred #167 refresh: re-apply the current filter and sort,
        keeping scroll position and the current selection.
        """
        if self._rating_reflow_anchor is None or not self._db:
            return
        self._apply_filters(self._filter_panel.get_filters())

    def _build_burst_sequence(self, photo: dict) -> list:
        burst_id = photo.get("burst_id")
        if burst_id is None:
            return []

        if photo.get("burst_photos"):
            burst_photos = [dict(p) for p in photo.get("burst_photos", [])]
        else:
            burst_photos = [dict(p) for p in self._raw_filtered_photos if p.get("burst_id") == burst_id]

        burst_photos = sorted(burst_photos, key=_burst_sort_key)
        if len(burst_photos) <= 1:
            return []

        total = len(burst_photos)
        sequence = []
        for pos, burst_photo in enumerate(burst_photos, 1):
            seq_photo = dict(burst_photo)
            seq_photo["is_expanded_burst_member"] = True
            seq_photo["burst_position_index"] = pos
            seq_photo["burst_total_count"] = total
            seq_photo["burst_id"] = burst_id
            sequence.append(seq_photo)
        return sequence

    def _build_collapsed_navigation_list(self) -> list:
        burst_map = {}
        for photo in self._raw_filtered_photos:
            burst_id = photo.get("burst_id")
            if burst_id is not None:
                burst_map.setdefault(burst_id, []).append(photo)

        collapsed_photos = []
        processed_bursts = set()
        for photo in self._raw_filtered_photos:
            burst_id = photo.get("burst_id")
            if burst_id is None:
                collapsed_photos.append(dict(photo))
                continue
            if burst_id in processed_bursts:
                continue

            processed_bursts.add(burst_id)
            burst_photos = sorted(burst_map[burst_id], key=_burst_sort_key)
            best_photo = max(burst_photos, key=lambda x: (x.get("rating", 0), x.get("composite_score", 0.0)))
            group_photo = dict(best_photo)
            group_photo.pop("is_expanded_burst_member", None)
            group_photo.pop("burst_position_index", None)
            group_photo.pop("burst_total_count", None)
            group_photo["is_burst_group"] = True
            group_photo["burst_count"] = len(burst_photos)
            group_photo["burst_photos"] = [dict(p) for p in burst_photos]
            group_photo["burst_id"] = burst_id
            collapsed_photos.append(group_photo)
        return collapsed_photos

    def _show_fullscreen_photo(self, photo: dict, nav_photos: Optional[list] = None):
        self._fullscreen_nav_photos = list(nav_photos) if nav_photos is not None else list(self._filtered_photos)
        self._fullscreen.set_photo_list(self._fullscreen_nav_photos)
        self._fullscreen.show_photo(photo)
        # 详情面板在 QStackedWidget 之外，全屏时照样显示右上角的裁切 / YOLO 图，
        # 必须跟着刷新图片（#127）；只有被 Tab 键隐藏时才省掉解码，重新显示时
        # 由 keyPressEvent 的 Tab 分支补刷一次。
        # The detail panel sits outside the stack and stays visible in
        # fullscreen, so its crop/YOLO image must follow (#127). Skip decoding
        # only while it is hidden via Tab; the Tab branch refreshes on re-show.
        if self._detail_panel.isVisible():
            self._detail_panel.show_photo(photo)
        else:
            self._detail_panel.set_current_photo(photo)

        if any(_photo_identity(p) == _photo_identity(photo) for p in self._filtered_photos):
            self._thumb_grid.select_photo(photo)
        self._refresh_nav_buttons()

    def _build_collapsed_burst_photo(self, photo: dict) -> Optional[dict]:
        burst_id = photo.get("burst_id")
        if burst_id is None:
            return None

        collapsed_nav = self._build_collapsed_navigation_list()
        existing_group = next(
            (dict(p) for p in collapsed_nav if p.get("burst_id") == burst_id and p.get("is_burst_group")),
            None,
        )
        if existing_group:
            return existing_group

        burst_photos = [dict(p) for p in self._raw_filtered_photos if p.get("burst_id") == burst_id]
        burst_photos = sorted(burst_photos, key=_burst_sort_key)
        if len(burst_photos) <= 1:
            return None

        base_photo = next(
            (dict(p) for p in self._filtered_photos if _photo_identity(p) == _photo_identity(photo)),
            None,
        )
        if base_photo is None:
            base_photo = dict(max(burst_photos, key=lambda x: (x.get("rating", 0), x.get("composite_score", 0.0))))

        base_photo.pop("is_expanded_burst_member", None)
        base_photo.pop("burst_position_index", None)
        base_photo.pop("burst_total_count", None)
        base_photo["is_burst_group"] = True
        base_photo["burst_count"] = len(burst_photos)
        base_photo["burst_photos"] = burst_photos
        base_photo["burst_id"] = burst_id
        return base_photo

    def _is_sequence_mode(self, photo: dict) -> bool:
        burst_id = photo.get("burst_id")
        if burst_id is None or not photo.get("is_expanded_burst_member"):
            return False
        return (
            len(self._fullscreen_nav_photos) > 1
            and all(p.get("burst_id") == burst_id for p in self._fullscreen_nav_photos)
        )

    @Slot(dict)
    def _open_burst_sequence(self, photo: dict):
        if self._is_sequence_mode(photo):
            collapsed_photo = self._build_collapsed_burst_photo(photo)
            if collapsed_photo:
                self._show_fullscreen_photo(collapsed_photo, nav_photos=self._build_collapsed_navigation_list())
                self._detail_panel._switch_view(True)
                self._toolbar.hide()
                self._stack.setCurrentIndex(1)
                self._fullscreen.setFocus()
            return

        sequence = self._build_burst_sequence(photo)
        if not sequence:
            return

        target_identity = _photo_identity(photo)
        selected_photo = next((p for p in sequence if _photo_identity(p) == target_identity), sequence[0])
        self._show_fullscreen_photo(selected_photo, nav_photos=sequence)
        self._detail_panel._switch_view(True)
        self._toolbar.hide()
        self._stack.setCurrentIndex(1)
        self._fullscreen.setFocus()

    def _refresh_nav_buttons(self) -> None:
        """
        按当前位置给两套「上一张/下一张」按钮置灰（#137）。

        两套按钮驱动的列表不同，所以分开算，各自与实际跳转逻辑同源：
        - 详情面板的按钮走 _prev_photo/_next_photo → 缩略图网格的
          select_prev/select_next，状态取 ThumbnailGrid.adjacent_state()；
        - 全屏底栏的按钮走 _fullscreen_prev/_fullscreen_next → 全屏导航列表
          _fullscreen_nav_photos（连拍序列模式下只是该组），这里用同样的
          「找不到当前照片记为 -1」规则判断。
        凡是改变当前照片或导航列表的地方都要调用本方法。

        Grey out both Previous/Next pairs at the ends of the list they
        actually drive (#137): the detail-panel pair follows the thumbnail
        grid, the fullscreen pair follows _fullscreen_nav_photos, using the
        same "not found = -1" rule as _fullscreen_prev/_fullscreen_next.
        Call it wherever the current photo or a navigation list changes.
        """
        self._detail_panel.set_nav_enabled(*self._thumb_grid.adjacent_state())

        current_key = _photo_identity(getattr(self._fullscreen, "_current_photo", None) or {})
        nav_keys = [_photo_identity(p) for p in self._fullscreen_nav_photos]
        try:
            idx = nav_keys.index(current_key)
        except ValueError:
            idx = -1
        self._fullscreen.set_nav_enabled(idx - 1 >= 0, idx + 1 < len(nav_keys))

    @Slot()
    def _prev_photo(self):
        # select_prev 会发 photo_selected → _on_photo_selected 已刷新详情面板
        # select_prev emits photo_selected, which already refreshes the panel
        photo = self._thumb_grid.select_prev()
        if photo and self._stack.currentIndex() == 1:   # 全屏模式:同步大图
            self._fullscreen.show_photo(photo)
            self._refresh_nav_buttons()

    @Slot()
    def _next_photo(self):
        # select_next 会发 photo_selected → _on_photo_selected 已刷新详情面板
        # select_next emits photo_selected, which already refreshes the panel
        photo = self._thumb_grid.select_next()
        if photo and self._stack.currentIndex() == 1:   # 全屏模式:同步大图
            self._fullscreen.show_photo(photo)
            self._refresh_nav_buttons()

    @Slot(dict)
    def _enter_fullscreen(self, photo: dict):
        """双击缩略图 → 进入全屏查看器。"""
        if photo.get("is_expanded_burst_member"):
            self._open_burst_sequence(photo)
            return

        self._show_fullscreen_photo(photo)
        self._detail_panel._switch_view(True)   # 进入全屏 → 切到裁切图
        self._stack.setCurrentIndex(1)
        self._fullscreen.setFocus()  # 确保全屏 viewer 获得键盘焦点

    @Slot()
    def _exit_fullscreen(self):
        """返回 grid 视图。"""
        self._stack.setCurrentIndex(0)
        self._fullscreen_nav_photos = list(self._filtered_photos)
        self._detail_panel._switch_view(False)  # 退出全屏 → 切回全图
        self._refresh_nav_buttons()
        self.setFocus()  # 确保窗口拿回焦点
        # #167：全屏里改过星级的，回到网格时一并按新星级筛选/排序
        # #167: ratings changed in fullscreen take effect on return to the grid
        if self._rating_reflow_anchor is not None:
            self._flush_rating_reflow()

    @Slot()
    def _fullscreen_prev(self):
        """全屏模式：上一张。"""
        if not self._fullscreen_nav_photos:
            return
        current_key = _photo_identity(getattr(self._fullscreen, "_current_photo", {}) or {})
        nav_keys = [_photo_identity(p) for p in self._fullscreen_nav_photos]
        try:
            idx = nav_keys.index(current_key)
        except ValueError:
            idx = -1
        new_idx = idx - 1
        if 0 <= new_idx < len(self._fullscreen_nav_photos):
            self._show_fullscreen_photo(self._fullscreen_nav_photos[new_idx], nav_photos=self._fullscreen_nav_photos)

    @Slot()
    def _fullscreen_next(self):
        """全屏模式：下一张。"""
        if not self._fullscreen_nav_photos:
            return
        current_key = _photo_identity(getattr(self._fullscreen, "_current_photo", {}) or {})
        nav_keys = [_photo_identity(p) for p in self._fullscreen_nav_photos]
        try:
            idx = nav_keys.index(current_key)
        except ValueError:
            idx = -1
        new_idx = idx + 1
        if 0 <= new_idx < len(self._fullscreen_nav_photos):
            self._show_fullscreen_photo(self._fullscreen_nav_photos[new_idx], nav_photos=self._fullscreen_nav_photos)

    @Slot(object, int)
    def _on_rating_changed(self, photo_or_filename, new_rating: int):
        """详情面板评分修改：写入 DB + 刷新缩略图角标 + 异步写 EXIF + 后台移动文件。"""
        current_photo = _coerce_photo(
            photo_or_filename,
            self._filtered_photos,
            getattr(self._detail_panel, "_current_photo", None),
        ) or {}
        filename = current_photo.get("filename") or (photo_or_filename if isinstance(photo_or_filename, str) else "")
        db_key = _photo_db_key(current_photo) if current_photo else filename
        # 题注首行插入「手动改为 N★」，原评分说明保留在下方——否则题注还写着
        # 「3★ 优选」，与用户改后的星级自相矛盾（DB、Lightroom 题注同步）。
        # Prepend a manual-override line to the caption so it no longer
        # contradicts the new rating; the original explanation stays below.
        from core.rating_caption import mark_manual_change
        new_caption = (mark_manual_change(current_photo.get("caption"), new_rating, self.i18n.t)
                       if current_photo else None)
        # 手动改星级 = 旗标作废：XMP 会写「无旗标」（_trigger_rating_move），库里的精选
        # 也清掉，否则这里还显示精选皇冠、Lightroom 里却没有（与命令行 set-rating 一致）
        # A manual rating voids the flag: the XMP gets "no flag", so clear the
        # DB pick too (as the CLI set-rating does)
        rating_update = {"rating": new_rating, "picked": 0}
        if new_caption is not None:
            rating_update["caption"] = new_caption
        if self._db:
            self._db.update_photo(db_key, rating_update)
        # 三份缓存一起补：报告的星级分布读 _all_photos，显示列表每次重建又从
        # _raw_filtered_photos 拷贝——此前只补了 _filtered_photos，于是界面上
        # 是新星级、导出的报告却按旧星级计数，而点一下连拍组展开/收起，界面
        # 也退回旧星级。include_burst=False：星级是逐张的，不能扩散到整组。
        # Patch all three caches; the report counts ratings from _all_photos and
        # the display list is rebuilt from _raw_filtered_photos. Ratings are
        # per-photo, so they must not spread across the burst group.
        if current_photo:
            _patch_cached_photos(
                current_photo, rating_update,
                self._filtered_photos, self._all_photos,
                self._raw_filtered_photos, include_burst=False,
            )
            current_photo.update(rating_update)
            # 详情面板正显示这张时，刷新元数据让「选片备注」立即反映新题注（不重新解码大图）
            # Refresh the detail panel's metadata (no image decode) if it shows this photo
            shown = getattr(self._detail_panel, "_current_photo", None)
            if shown is current_photo or (shown and shown.get("filename") == filename):
                if shown is not current_photo:
                    shown.update(rating_update)
                self._detail_panel.set_current_photo(shown)
        else:
            # 只拿到文件名（老调用方）时按文件名匹配，行为与此前一致
            # Filename-only callers keep the previous matching behaviour.
            for cache in (self._filtered_photos, self._all_photos,
                          self._raw_filtered_photos):
                for p in cache or []:
                    if p.get("filename") == filename:
                        p["rating"] = new_rating
                        break
        self._thumb_grid.refresh_photo(current_photo or filename, new_rating)
        # #167：影响筛选/排序时先不动网格，记下正在看的那张，离开时再刷新
        # #167: defer the grid refresh until the user leaves the photo in view
        if self._rating_change_affects_view(new_rating):
            if self._stack.currentIndex() == _PAGE_FULLSCREEN:
                in_view = getattr(self._fullscreen, "_current_photo", None)
            else:
                in_view = getattr(self._detail_panel, "_current_photo", None)
            self._rating_reflow_anchor = _photo_identity(in_view or current_photo or {"filename": filename})
        # 后台先移动文件、再写 EXIF（同一线程按序执行，见 _trigger_rating_move）。
        # 移动仅对已整理的照片生效（根目录 / 新旧相同时内部跳过；连拍组整组随
        # 组内最高星级移动，#173）；
        # set_rating_and_pick 内部遵守 metadata_write_mode，none 时跳过。
        # Move then write EXIF in one background thread (see _trigger_rating_move).
        if current_photo:
            base_dir = current_photo.get("_base_dir") or self._directory
            _trigger_rating_move(base_dir, current_photo, new_rating, self.i18n, self._db, db_key,
                                 caption=new_caption)
        else:
            # 只拿到文件名（老调用方）：不移动，只写 EXIF
            # Filename-only callers: no move, metadata write only
            file_path = self._get_photo_file_path(filename)
            if file_path:
                from tools.exiftool_manager import get_exiftool_manager
                threading.Thread(
                    target=get_exiftool_manager().set_rating_and_pick,
                    args=(file_path, new_rating),
                    kwargs={"caption": new_caption},
                    daemon=True,
                ).start()

    def _apply_batch_rating(self, photo: dict, key: Optional[int] = None,
                            stars: Optional[int] = None,
                            photo_rating: Optional[int] = None) -> bool:
        """
        批量改星级：photo 在勾选集里（且不在全屏）时，把这次改动套用到整个勾选集。

        范围规则与「修改鸟种」「删除」相同（_species_edit_targets）。星级真的会变的
        照片超过 BATCH_RATING_CONFIRM_THRESHOLD 张时先确认一次；每张照片仍走单张的
        _on_rating_changed（写 DB、题注首行、三份缓存、移动文件、写元数据），所以
        结果与逐张改完全一致。

        参数 / Parameters:
            photo (dict): 当前 / 右键点中的照片
            key (Optional[int]): 按键（数字或 Up/Down）
            stars (Optional[int]): 直接设定的星级（右键菜单）
            photo_rating (Optional[int]): photo 本身已定好的新星级（详情面板 ▲/▼：面板先
                就地改了这张的星级再发信号，再按 key 推一次会多升 / 降一星）

        返回 / Returns:
            bool: True 表示按批量处理了（含用户取消、无变化）；False 表示不是批量，
                  调用方按单张处理

        Batch rating: when photo belongs to the checked selection (and not in
        fullscreen), apply the change to the whole selection. Confirms once
        above BATCH_RATING_CONFIRM_THRESHOLD changed photos; each photo goes
        through the single-photo _on_rating_changed, so results match editing
        them one by one. Returns False when this is not a batch.
        """
        targets = _species_edit_targets(self, photo)
        if len(targets) <= 1:
            return False
        changes = _batch_rating_changes(targets, key=key, stars=stars)
        if photo_rating is not None:
            # photo 这张用调用方给定的新星级，替换按 key 推出来的值
            # Use the caller's rating for photo itself instead of the key-derived one
            ident = _photo_identity(photo)
            changes = [(t, r) for t, r in changes if _photo_identity(t) != ident]
            own = next((t for t in targets if _photo_identity(t) == ident), photo)
            changes.insert(0, (own, photo_rating))
        if not changes:
            return True
        if len(changes) > BATCH_RATING_CONFIRM_THRESHOLD:
            from ui.custom_dialogs import StyledMessageBox
            if key == Qt.Key_Up:
                body = self.i18n.t("browser.batch_rating_confirm_up").format(count=len(changes))
            elif key == Qt.Key_Down:
                body = self.i18n.t("browser.batch_rating_confirm_down").format(count=len(changes))
            else:
                value = stars if key is None else changes[0][1]
                body = self.i18n.t("browser.batch_rating_confirm_set").format(
                    count=len(changes), stars=value)
            if StyledMessageBox.question(
                    self, self.i18n.t("browser.batch_rating_confirm_title"), body
            ) != StyledMessageBox.Yes:
                return True
        for target, new_rating in changes:
            self._on_rating_changed(target, new_rating)
        # 详情面板显示的那张也在里面：按缓存里的新星级重画
        # The panel's photo was part of the batch; redraw it from the caches
        shown = getattr(self._detail_panel, "_current_photo", None)
        if shown:
            self._detail_panel.show_photo(shown)
        return True

    def _on_panel_rating_requested(self, photo: dict, new_rating: int) -> None:
        """
        详情面板 ▲/▼：勾选了多张且这张在其中时，按同一方向批量升/降一星（规则同
        Up/Down 键）；否则照旧只改这一张。

        Detail panel ▲/▼: batch the same direction across the checked
        selection (Up/Down key rules); otherwise change just this photo.
        """
        step = getattr(self._detail_panel, "last_rating_step", 0)
        key = Qt.Key_Up if step > 0 else Qt.Key_Down if step < 0 else None
        if key is not None and self._apply_batch_rating(
                photo, key=key, photo_rating=new_rating):
            return
        self._on_rating_changed(photo, new_rating)

    def _set_rating_from_menu(self, photo: dict, stars: int) -> None:
        """
        右键菜单「设置星级」：勾选集里就批量设，否则只设这一张。

        Context menu "Set Rating": the checked selection, or just this photo.
        """
        if self._apply_batch_rating(photo, stars=stars):
            return
        changes = _batch_rating_changes([photo], stars=stars)
        if changes:
            self._on_rating_changed(photo, stars)
            if self._stack.currentIndex() == _PAGE_FULLSCREEN:
                self._fullscreen.update_rating_display(photo)
            else:
                self._detail_panel.show_photo(photo)

    def _get_photo_file_path(self, photo_or_filename) -> "str | None":
        """根据 photo 或 filename 查找照片绝对路径。"""
        photo = _coerce_photo(photo_or_filename, self._filtered_photos)
        if photo:
            path = photo.get("current_path") or photo.get("original_path") or ""
            return path if path and os.path.exists(path) else None
        return None

    def _session_species(self) -> list:
        """
        本次载入的照片里都有哪些鸟种，按张数降序。

        用来给改鸟种弹窗做默认视图：认错多半是认成了隔壁那种，而那种当天通常
        也拍到了，直接列出来比让用户重新打字快得多。合并模式下这是跨全部目录
        的合计，正合适——用户要改成的那种可能出现在别的那一天。

        张数相同的按名字排，免得同一批照片每次打开顺序都不一样。

        The species actually photographed this time, most-shot first; used as
        the picker's opening view.

        返回 / Returns:
            list: [(中文名, 张数)]，张数降序、同数按名字
        """
        counts: Counter = Counter()
        for photo in (self._all_photos or []):
            name = (photo.get("bird_species_cn") or "").strip()
            if name:
                counts[name] += 1
        return sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))

    def _on_species_edit_requested(self, photo: dict):
        """
        用户点击铅笔图标 → 弹出鸟种搜索对话框，确认后后台更新 DB + 移动文件。
        User clicks pencil icon → open bird species search dialog; on confirm, update DB and move files in background.
        """
        from ui.bird_species_edit_dialog import BirdSpeciesEditDialog
        from PySide6.QtWidgets import QDialog

        # 勾选了多张、且右键点中的就在勾选集里 → 批量改整个勾选集
        # Batch the whole checked selection when the clicked photo belongs to it.
        targets = _species_edit_targets(self, photo)
        if len(targets) > 1:
            self._batch_species_edit(targets)
            return

        # 传入这一张的路径，弹窗据此提供「重新识别这张」：主流程复用的是选片阶段
        # YOLO 裁好的框，而重新识别会全图重跑 YOLO 并读对焦点在多只鸟里挑，
        # 「框错了鸟」这类错误因此有机会被纠正。整种合并与多选批量不传——那些
        # 场景作用于多张，没有「这一张」。
        # Pass this photo's path so the dialog can offer re-identification; the
        # main pipeline reuses the crop made during culling, while a re-run
        # detects afresh on the full image.
        dialog = BirdSpeciesEditDialog(
            parent=self, session_species=self._session_species(),
            exclude_species=[photo.get("bird_species_cn") or ""],
            photo_path=photo.get("current_path") or photo.get("original_path"),
            burst_source=photo.get("burst_species_source"))
        if dialog.exec() != QDialog.Accepted:
            return

        # 「这不是鸟」：误检没有正确鸟种可选，整条标掉，不走改鸟种流程。
        # getattr 兼容旧的弹窗替身（测试里的 stub 没有这个属性）。
        # A false detection has no correct species; mark the whole photo instead.
        if getattr(dialog, "mark_no_bird", False):
            self._mark_photos_no_bird([photo])
            return

        new_cn = dialog.selected_cn
        new_en = dialog.selected_en
        if not new_cn and not new_en:
            return

        db_key = _photo_db_key(photo)
        base_dir = photo.get("_base_dir") or self._directory

        # 纠错记录：必须在覆盖 bird_species 字段之前抓原预测。
        # Record correction BEFORE overwriting species fields (original prediction).
        self._record_correction(photo, new_cn, new_en, dialog.selected_latin)

        # 旧鸟名同样要在覆盖前抓住：写元数据时要把关键字里的旧鸟名删掉，
        # 覆盖之后就再也拿不到了。
        # Capture the previous names before overwriting; the metadata write
        # needs them to drop the stale keyword.
        old_cn = photo.get("bird_species_cn") or ""
        old_en = photo.get("bird_species_en") or ""

        # 鸟种级属性（罕见度/IUCN/颜值）按新鸟种的学名重查：这三个值属于**鸟种**
        # 而不是照片，只改鸟名不改它们，报告里这一块就会顶着上一个鸟种的罕见度
        # 与濒危徽标，还按旧罕见度排在清单前列。查不到时返回的三个 None 会把
        # 旧值清空——显示错的徽标比不显示更糟。
        # Re-resolve the species-level attributes; a miss clears the stale ones.
        from core.species_extras import lookup_species_extras
        extras = lookup_species_extras(getattr(dialog, "selected_latin", ""))

        # 1. 同步更新 photo 副本 + 三份缓存列表
        #    必须连 _all_photos 一起补：报告、eBird 导出、「本次拍到的鸟种」和
        #    整种合并的取样池都读它。此前只补了 _filtered_photos，于是鸟种下拉
        #    （直接查库）是新鸟名、导出的报告却还是旧鸟名。
        #    _raw_filtered_photos 同样要补：_filtered_photos 是从它逐条拷贝出来
        #    的，只补拷贝不补源，用户点一下连拍组展开/收起（会重建显示列表）
        #    鸟名就变回去了，全屏翻页的导航列表也直接读它。
        # Patch all three: the report reads _all_photos, the grid reads
        # _filtered_photos, and _filtered_photos is rebuilt by copying from
        # _raw_filtered_photos on every burst toggle.
        _patch_cached_photos(
            photo,
            {"bird_species_cn": new_cn, "bird_species_en": new_en,
             "burst_species_source": None, **extras},
            self._filtered_photos, self._all_photos, self._raw_filtered_photos,
        )

        # 2. 同步写入 DB 鸟种字段（使下拉刷新立即生效；文件移动仍在后台执行）
        # Write species fields to DB synchronously so the dropdown refresh sees new data immediately.
        if self._db:
            # has_bird 置回 1：用户指名了鸟种就等于确认这是鸟，这也是
            # 「标记为无鸟」标错之后的撤销路径（报告的鸟种名录按 has_bird 过滤）。
            # Restoring has_bird=1 is the undo path for a wrong "no bird" mark.
            self._db.update_photo(db_key, {
                "bird_species_cn": new_cn or None,
                "bird_species_en": new_en or None,
                "has_bird": 1,
                # 手动指定后不再是连拍统一来的（#162）/ no longer burst-unified (#162)
                "burst_species_source": None,
                **extras,
            })
            # has_bird 同样要进两份缓存：报告的鸟种名录按它过滤
            # （report_export.aggregate 的 bird_rows），只补鸟名不补 has_bird，
            # 被误标为无鸟的照片重新指名鸟种后仍然进不了报告。
            # has_bird must reach both caches: the report filters its species
            # list by it, so a re-named photo would still be missing.
            _patch_cached_photos(photo, {"has_bird": 1},
                                 self._filtered_photos, self._all_photos,
                                 self._raw_filtered_photos)

        # 3. 刷新详情面板 + 全屏鸟名标签
        #    全屏视图有自己的 _species_label，不刷它的话在全屏里改完鸟种
        #    界面纹丝不动，用户以为没生效。
        #    The fullscreen view owns its own species label; refresh it too.
        self._detail_panel.show_photo(photo)
        self._fullscreen.refresh_species_label(photo)
        # 缩略图卡片底部的鸟名同样要跟着改：它是构造时算一次的独立 QLabel，
        # 在此之前改完鸟种，网格里显示的还是旧鸟名。
        # The card caption is a separate QLabel set only at construction; without
        # this the grid kept showing the stale species after a correction.
        self._thumb_grid.refresh_caption(photo)

        # 4. 刷新左侧鸟种下拉
        use_en = self.i18n.current_lang.startswith("en")
        current_filters = self._filter_panel.get_filters()
        new_species, new_has_other = compute_dropdown_species(
            self._db, use_en=use_en, ratings=current_filters.get("ratings")
        )
        if self._filter_panel.update_species_list(new_species, new_has_other):
            # 改掉的是该鸟种的最后一张：下拉退回「全部鸟种」，网格必须跟着按新条件
            # 重载，否则还按已消失的旧鸟种过滤，一张都不显示（#157）。这里本来
            # 只就地打补丁以保住滚动位置，但筛选条件已经变了，只能整页重载。
            # That was the species' last photo: the combo fell back to "All", so
            # the grid must reload with the new filters or it stays empty (#157).
            # The in-place patch normally keeps the scroll position, but the
            # filter itself changed, so a full reload is required.
            self._apply_filters(self._filter_panel.get_filters())

        # 5. 后台执行文件移动（同时更新连拍组其他成员的 DB 鸟种字段及 current_path）
        #    失败必须让用户看见——回调在工作线程里触发，用 QTimer 转回主线程弹窗。
        # Background: move files and update burst group members' DB records.
        # Failures are surfaced; the callback fires on the worker thread, so
        # marshal back to the GUI thread before touching any widget.
        # 在工作线程里被调用，QTimer.singleShot 不会触发，所以走跨线程信号；
        # 只弱引用窗口，避免线程结束时在工作线程里释放窗口（见 _weak_emitter）。
        # Called on a worker thread, so emit a signal; hold the window weakly so
        # the thread's teardown cannot destroy it off the main thread.
        _report = _weak_emitter(self, "species_change_failed")

        _trigger_species_change(
            base_dir, photo, new_cn, new_en, self._db, db_key, on_failures=_report,
            old_bird_cn=old_cn, old_bird_en=old_en, species_extras=extras,
        )

    def _show_species_change_failures(self, failures: list) -> None:
        """
        改鸟种移动失败时给出可读提示（主线程调用）。

        沿用整种合并的原因码→本地化文案映射，保持两条路径口径一致。

        Surface species-change move failures in the GUI thread, reusing the
        merge flow's reason-code localization.

        参数 / Args:
            failures: [(文件名, 原因码)] 列表 / list of (basename, reason code).
        """
        if not failures:
            return
        from ui.custom_dialogs import StyledMessageBox
        lines = [
            self.i18n.t('browser.merge_result_failed').format(count=len(failures))
        ]
        for name, reason in failures[:20]:
            lines.append(f"  • {name} — {_merge_reason_text(reason)}")
        if len(failures) > 20:
            lines.append("  …")
        StyledMessageBox.information(
            self, self.i18n.t('browser.merge_result_title'), "\n".join(lines)
        )

    def _on_merge_species_requested(self, photo: dict):
        """
        整种合并：把这张照片所属鸟种的**全部**照片一次性改为另一个鸟种。

        用于「一整批都被认成同一个错误鸟种」的场景。范围是数据库里该鸟种的
        全部照片，与当前左侧筛选无关——否则会只改掉一部分、剩下的散落在别处。

        流程：收集同种照片 → 选目标鸟种 → 确认（含目标目录预览）→ 带进度执行
        → 结果报告（成功/仅改名/失败清单）。按用户决定，本操作不写 corrections。

        参数 / Args:
            photo: 用户右键点中的照片（提供源鸟种）

        Merge a whole species: retag every photo of this species at once.
        Scope is DB-wide for that species, independent of the current filters.
        """
        from ui.bird_species_edit_dialog import BirdSpeciesEditDialog
        from ui.custom_dialogs import StyledMessageBox
        from PySide6.QtWidgets import QDialog
        from advanced_config import get_advanced_config

        i18n = self.i18n
        use_en = i18n.current_lang.startswith("en")
        old_name = (
            photo.get("bird_species_en") if use_en else photo.get("bird_species_cn")
        ) or ""
        if not old_name or not self._db:
            return
        if not use_en:
            # 弹窗里显示台湾鸟名（繁体 TW）；old_name 此后只用于显示
            # Show the Taiwan name in zh_TW; old_name is display-only from here.
            from tools.zh_convert import species_cn
            old_name = species_cn(old_name)

        # 1. 收集全部同鸟种照片（_all_photos 存的是相对路径，必须先解析成绝对路径）
        resolved_pool = [self._resolve_photo_paths(p) for p in self._all_photos]
        targets = _photos_of_same_species(resolved_pool, photo)
        if not targets:
            return

        # 2. 选目标鸟种（复用单张编辑用的搜索弹窗）
        dialog = BirdSpeciesEditDialog(
            parent=self, session_species=self._session_species(),
            exclude_species=[photo.get("bird_species_cn") or ""])
        if dialog.exec() != QDialog.Accepted:
            return
        new_cn = dialog.selected_cn
        new_en = dialog.selected_en
        if not new_cn and not new_en:
            return
        # 显示名（繁体 TW 用台湾鸟名）与目录名分开取：目录名必须与 rating_mover
        # 实际移动时的规则一致（英文空格换下划线），预览才不会和真实目录对不上。
        # Display name vs folder name: the folder preview must use the same
        # rule rating_mover applies when it actually moves files.
        from tools.zh_convert import species_cn, species_folder_name
        new_name = (new_en if use_en else species_cn(new_cn or "")) or ""

        # 3. 确认：把张数、连拍组数、涉及的批次和真实目标目录摆出来再动手
        layout = get_advanced_config().folder_layout
        folders = _merge_target_folders(
            targets, species_folder_name(new_cn, new_en, i18n.current_lang), layout)
        burst_count = len({p.get("burst_id") for p in targets if p.get("burst_id")})
        burst_note = (
            i18n.t('browser.merge_burst_note').format(bursts=burst_count)
            if burst_count else ""
        )

        # 合并浏览时本操作的作用域是全部批次，而目标目录清单是相对各自批次的
        # 路径再去重——day1 与 day2 的照片若星级相同就只显示一行，看起来像一个
        # 文件夹，实际是两个日期目录下各一份。补一句批次说明，并把目录标题换成
        # 「（各批次下）」，让这份清单的口径自己说清楚。
        # 单批次（含单目录浏览）时 batch_note 为空串、标题用不带括号的那个，
        # 渲染结果与加这段之前逐字相同。
        # The merge spans every batch, but the folder list is per-batch relative
        # paths, de-duplicated — so one line can mean one folder in each of
        # several date directories. Name the batches and qualify the heading.
        batch_labels = _merge_batch_labels(targets)
        batch_note = _merge_batch_note(batch_labels, i18n)
        folders_label = i18n.t(
            'browser.merge_folders_label_merged' if batch_note
            else 'browser.merge_folders_label'
        )

        # 没有任何照片需要移动时（平铺布局，或照片都还在根目录未整理）不再
        # 列目标目录、也不说「会移动文件」，改用只改鸟种的文案（#120）。
        # When nothing will move (flat layout, or all photos still at the root),
        # drop the folder list and the "moves files" warning (#120).
        body_key = ('browser.merge_confirm_body' if folders
                    else 'browser.merge_confirm_body_no_move')
        body = i18n.t(body_key).format(
            old=old_name, count=len(targets), burst_note=burst_note,
            batch_note=batch_note, new=new_name,
            folders_label=folders_label,
            folders=_merge_folders_display(folders, i18n),
        )
        confirmed = StyledMessageBox.question(
            self, i18n.t('browser.merge_confirm_title'), body
        )
        if confirmed != StyledMessageBox.Yes:
            return

        # 4-6. 执行 + 刷新 + 结果报告（与多选批量共用同一套）
        self._execute_batch_species_change(
            targets, new_cn, new_en, layout,
            getattr(dialog, "selected_latin", "") or "")

    def _mark_photos_no_bird(self, targets: list) -> None:
        """
        把选中的照片标记为「没有鸟」：写库 + 界面立刻反映 + 后台移文件清元数据。

        单张与批量共用本方法。多于一张时先弹确认——这一步会移动文件并把星级
        压到 0 星，勾错了不好恢复（唯一的回头路是重新指定鸟种）。

        界面先按结果乐观更新，耗时的文件移动与元数据写入放后台线程；这与改
        鸟种/改星级的既有节奏一致，避免点完之后界面愣住。

        Mark the given photos as having no bird. Shared by the single-photo and
        batch entry points; the UI updates optimistically while the file move
        and metadata writes run in the background.

        参数 / Args:
            targets: 待标记的照片列表（current_path 已是绝对路径）
        """
        from ui.custom_dialogs import StyledMessageBox

        if not targets:
            return

        i18n = self.i18n
        if len(targets) > 1:
            if StyledMessageBox.question(
                self,
                i18n.t('browser.mark_no_bird_confirm_title'),
                i18n.t('browser.mark_no_bird_confirm_body').format(
                    count=len(targets)),
            ) != StyledMessageBox.Yes:
                return

        # 旧鸟名必须在乐观更新之前逐张抓好：后台清关键字时要靠它认出该删哪项。
        # Capture the old names BEFORE the optimistic update wipes them.
        jobs = []
        for photo in targets:
            jobs.append((
                photo,
                photo.get("_base_dir") or self._directory,
                _photo_db_key(photo),
                (photo.get("bird_species_cn") or "").strip(),
                (photo.get("bird_species_en") or "").strip(),
            ))

        # 乐观更新内存副本 + 缓存列表，界面立刻显示为无鸟 / 0 星
        for photo, _base, _key, _ocn, _oen in jobs:
            for target in (photo, *[
                p for p in self._filtered_photos
                if _photo_identity(p) == _photo_identity(photo)
            ]):
                target["bird_species_cn"] = ""
                target["bird_species_en"] = ""
                target["has_bird"] = 0
                target["rating"] = -1
            self._thumb_grid.refresh_photo(photo, -1)
            # 卡片底部的鸟名是独立 QLabel，refresh_photo 只重绘角标碰不到它
            self._thumb_grid.refresh_caption(photo)

        # 详情面板与全屏鸟名标签跟着刷新，否则改完界面纹丝不动
        current = getattr(self._detail_panel, "_current_photo", None)
        if current is not None and any(
            _photo_identity(current) == _photo_identity(p) for p, *_ in jobs
        ):
            self._detail_panel.show_photo(current)
            self._fullscreen.refresh_species_label(current)

        db = self._db
        # 弱引用窗口，见 _weak_emitter / hold the window weakly, see _weak_emitter
        _refresh = _weak_emitter(self, "bg_refresh_requested")

        def _do() -> None:
            try:
                for photo, base_dir, db_key, old_cn, old_en in jobs:
                    _run_mark_no_bird(base_dir, photo, db, db_key, i18n,
                                      old_bird_cn=old_cn, old_bird_en=old_en)
            except Exception as e:
                from tools.utils import log_message
                log_message(f"[mark_no_bird] failed: {e}")
            finally:
                # 经信号回主线程；QTimer.singleShot 在工作线程里不会触发
                _refresh()

        import threading
        threading.Thread(target=_do, daemon=True).start()

    @Slot()
    def _refresh_after_background_change(self) -> None:
        """
        后台改动落定后重放筛选，让整个浏览器反映新数据（主线程槽）。

        重读库而不是打补丁：标记为无鸟会同时改掉鸟种、星级和文件位置，牵动
        缩略图、鸟种下拉、星级筛选与张数统计。批量改鸟种早就是这么收尾的
        （_execute_batch_species_change），这里沿用同一条路径，免得两处的
        刷新程度各不相同。

        Reload from the DB and re-apply filters so the whole browser reflects
        the change; the batch species flow already ends this way.
        """
        if not self._db:
            return
        self._all_photos = self._db.get_all_photos()
        self._apply_filters(self._filter_panel.get_filters())

    def _batch_species_edit(self, targets: list) -> None:
        """
        多选批量改鸟种：把勾选的若干张一次性改成同一个鸟种。

        与「整种合并」的区别只在范围——这里是用户手动勾选的任意若干张（可跨
        鸟种），合并那边是数据库里某个鸟种的全部照片。执行/刷新/汇报共用
        _execute_batch_species_change。

        勾选集里若含同一连拍组的多张，core 会按 burst_id 去重、整组处理一次，
        组内未勾选的成员也一并改掉——同一组照片分属不同鸟种没有意义。

        纠错样本按每张记录（与单张编辑一致），供「提交本次纠错」使用。

        Batch-retag the checked selection to one species; scope is the only
        difference from the whole-species merge, so execution is shared.

        参数 / Args:
            targets: 勾选的照片列表（current_path 已是绝对路径）
        """
        from ui.bird_species_edit_dialog import BirdSpeciesEditDialog
        from ui.custom_dialogs import StyledMessageBox
        from PySide6.QtWidgets import QDialog
        from advanced_config import get_advanced_config

        if not self._db or not targets:
            return

        i18n = self.i18n
        use_en = i18n.current_lang.startswith("en")

        # 勾选集同属一种时把它排除（改成自己没意义）；混着好几种就都留着，
        # 因为其中任何一种都可能是用户要统一改成的那个。
        # Exclude the current species only when the whole selection shares one.
        current = {(t.get("bird_species_cn") or "").strip() for t in targets}
        exclude = list(current) if len(current) == 1 else []
        dialog = BirdSpeciesEditDialog(
            parent=self, session_species=self._session_species(),
            exclude_species=exclude, reidentify_count=len(targets))
        if dialog.exec() != QDialog.Accepted:
            return
        # 「重新识别这 N 张」：逐张识别、核对后再写（#163）
        # "Re-identify these N": per-photo identification, reviewed before writing (#163)
        if getattr(dialog, "batch_reidentify", False):
            self._batch_reidentify(targets)
            return
        # 「这不是鸟」：整个勾选集一起标掉（勾了一串鳄鱼的情形）。
        # Mark the whole checked selection as having no bird.
        if getattr(dialog, "mark_no_bird", False):
            self._mark_photos_no_bird(targets)
            return
        new_cn = dialog.selected_cn
        new_en = dialog.selected_en
        if not new_cn and not new_en:
            return
        # 显示名与目录名分开取（同整种合并）/ Display vs folder name, as in merge.
        from tools.zh_convert import species_cn, species_folder_name
        new_name = (new_en if use_en else species_cn(new_cn or "")) or ""

        # 确认：把张数、连拍组数与真实目标目录摆出来再动手
        layout = get_advanced_config().folder_layout
        folders = _merge_target_folders(
            targets, species_folder_name(new_cn, new_en, i18n.current_lang), layout)
        burst_count = len({p.get("burst_id") for p in targets if p.get("burst_id")})
        burst_note = (
            i18n.t('browser.merge_burst_note').format(bursts=burst_count)
            if burst_count else ""
        )
        # 无文件移动时改用不提目录的文案（#120）/ No-move wording (#120)
        body_key = ('browser.batch_species_confirm_body' if folders
                    else 'browser.batch_species_confirm_body_no_move')
        body = i18n.t(body_key).format(
            count=len(targets), burst_note=burst_note, new=new_name,
            folders=_merge_folders_display(folders, i18n),
        )
        if StyledMessageBox.question(
            self, i18n.t('browser.batch_species_confirm_title'), body
        ) != StyledMessageBox.Yes:
            return

        # 纠错样本：必须在鸟名被覆盖之前逐张记录（原预测就在 photo 现值里）
        # Record corrections BEFORE the species fields get overwritten.
        for p in targets:
            self._record_correction(p, new_cn, new_en, dialog.selected_latin)

        self._execute_batch_species_change(
            targets, new_cn, new_en, layout,
            getattr(dialog, "selected_latin", "") or "")

    def _batch_reidentify(self, targets: list) -> None:
        """
        多选重新识别（#163）：逐张识别 → 用户在核对弹窗里确认每张的结果 → 按新鸟种分组执行。

        核对弹窗本身就是确认步骤（每张改成什么一目了然），不再另弹确认框。纠错样本按每张
        记录，与单张改鸟种一致；必须在鸟名被覆盖之前记。

        Multi-photo re-identification (#163): identify each photo, let the user
        review every result, then run the changes grouped by new species. The
        review dialog is the confirmation step. Corrections are recorded per
        photo before the names are overwritten.

        参数 / Args:
            targets: 勾选的照片列表（current_path 已是绝对路径）
        """
        from PySide6.QtWidgets import QDialog
        from advanced_config import get_advanced_config
        from ui.batch_reidentify_dialog import BatchReidentifyDialog

        if not self._db or not targets:
            return
        cfg = get_advanced_config()
        dialog = BatchReidentifyDialog(
            targets, threshold=float(getattr(cfg, "birdid_confidence", 50)), parent=self)
        if dialog.exec() != QDialog.Accepted or not dialog.plans:
            return
        for photos, new_cn, new_en, new_latin in dialog.plans:
            for p in photos:
                self._record_correction(p, new_cn, new_en, new_latin)
        self._execute_species_plans(dialog.plans, cfg.folder_layout)

    def _execute_batch_species_change(self, targets: list, new_cn: str,
                                      new_en: str, layout: str,
                                      new_latin: str = "") -> None:
        """
        批量改鸟种的执行体：带进度跑完 → 写元数据 → 刷新界面 → 结果报告。

        「整种合并」与「多选批量改鸟种」共用本方法——两者只是目标集与确认文案
        不同，执行、刷新与汇报完全一致，分开写必然各自漂移。

        连拍组由 core 的 merge_bird_species 按 burst_id 去重整组处理，因此
        即使用户勾了同一组里的好几张，也只会执行一次、且组内每张都被改到。

        Shared execution body for both batch species flows (whole-species merge
        and multi-selection edit): run with progress, write metadata, refresh,
        then report. Burst groups are de-duplicated by core.

        参数 / Args:
            targets:  待改鸟种的照片列表（current_path 已是绝对路径）
            new_cn:   新中文鸟名
            new_en:   新英文鸟名
            layout:   目录布局（species-first / rating-first / flat）
            new_latin: 新鸟种学名，用于重查鸟种级属性（罕见度/IUCN/颜值）。
                      取不到学名时按查不到处理，即把这三个字段清空——留着
                      旧鸟种的值会让整批照片顶着错误徽标进报告。
                      Used to re-resolve the species-level attributes; an empty
                      name clears them rather than keeping the previous ones.
        """
        self._execute_species_plans(
            [(targets, new_cn, new_en, new_latin)], layout)

    def _execute_species_plans(self, plans: list, layout: str) -> None:
        """
        按若干「目标鸟种 → 照片」分组执行改鸟种：共用一个进度框、一次刷新、一份结果报告。

        单一鸟种的批量改（整种合并 / 多选改同一种）是只有一组的特例；多选重新识别
        （#163）每张结果可能不同，按新鸟种分成多组一次执行，免得每组各弹一次报告。

        参数 / Args:
            plans: [(照片列表, 新中文名, 新英文名, 新学名)]
            layout: 目录布局 / folder layout

        Run species changes grouped by target species with one progress dialog,
        one refresh and one result report. The single-species batch is the
        one-group case; multi-photo re-identification (#163) yields several.
        """
        from ui.custom_dialogs import StyledMessageBox
        from core.rating_mover import merge_bird_species
        from core.species_extras import lookup_species_extras

        i18n = self.i18n
        plans = [pl for pl in plans if pl[0]]
        if not plans:
            return
        total = sum(len(pl[0]) for pl in plans)

        progress = StyledProgressDialog(
            i18n.t('browser.merge_progress_title'), i18n.t('buttons.cancel'),
            0, total, self,
        )
        progress.setWindowModality(Qt.WindowModal)
        progress.setMinimumDuration(0)
        progress.setValue(0)

        state = {"offset": 0}

        def _on_progress(done: int, total: int, name: str) -> bool:
            """进度回调；返回 False 表示用户点了取消。Return False to cancel."""
            progress.setValue(state["offset"] + done)
            progress.setLabelText(
                i18n.t('browser.merge_progress_label').format(name=name)
            )
            QApplication.processEvents()
            return not progress.wasCanceled()

        total_moved = 0
        total_db_only = 0
        all_failed: list = []
        cancelled = False

        for targets, new_cn, new_en, new_latin in plans:
            if cancelled:
                break
            # 鸟种级属性每组只查一次：组内全改成同一个鸟种，这三个值完全相同。
            # Resolved once per group; the whole group becomes the same species.
            extras = lookup_species_extras(new_latin)
            changed_files: list = []

            # 合并库的照片分属不同批次目录，按 _base_dir 分组各调一次
            # Photos of a merged library live under different batch dirs.
            by_base: dict = {}
            for p in targets:
                by_base.setdefault(p.get("_base_dir") or self._directory, []).append(p)

            for base_dir, group in by_base.items():
                result = merge_bird_species(
                    base_dir, group, new_cn, new_en, layout,
                    self._db, _photo_db_key, _on_progress, changed_files, extras,
                )
                total_moved += result["moved"]
                total_db_only += result["db_only"]
                all_failed.extend(result["failed"])
                state["offset"] += len(group)
                if result["cancelled"]:
                    cancelled = True
                    break
                # has_bird 置回 1：与单张改鸟种一致——指名了鸟种就等于确认这是鸟，
                # 也是「标记为无鸟」标错之后的批量撤销路径。core 只管鸟名与移动，
                # has_bird 归 UI 层统一收口。
                # Same as the single-photo path: naming a species confirms it is a
                # bird, and this is the batch undo for a wrong "no bird" mark.
                if self._db:
                    for p in group:
                        # 与 has_bird 一同收口：core 只在真正执行了更新的分支里写
                        # 鸟种级属性，移动失败或跳过的照片不会被写到；这里兜底，
                        # 保证「鸟名换了但罕见度没换」的半截状态不会留在库里。
                        # Backstop: core writes the extras only on the paths it
                        # actually updated, leaving skipped photos half-changed.
                        self._db.update_photo(
                            _photo_db_key(p), {"has_bird": 1, **extras})
                        p["has_bird"] = 1
                        p.update(extras)

            # 元数据：旧鸟名不逐张传——批量里每张的旧名各不相同，写入器会从各自
            # 文件现有的 Title 推断出来再删对应的旧关键字。每组新鸟名不同，逐组写。
            # Metadata: the writer infers each file's old species from its own
            # Title; written per group since each group has its own new species.
            if changed_files:
                self._write_species_metadata_in_background(changed_files, new_cn, new_en)

        progress.close()

        # 刷新：重新读库并重放当前筛选（_apply_filters 会顺带刷新鸟种下拉）
        self._all_photos = self._db.get_all_photos()
        self._apply_filters(self._filter_panel.get_filters())

        # 结果报告：不静默，成功和失败都说清楚
        lines: list = []
        if total_moved:
            lines.append(i18n.t('browser.merge_result_moved').format(count=total_moved))
        if total_db_only:
            lines.append(
                i18n.t('browser.merge_result_db_only').format(count=total_db_only)
            )
        if all_failed:
            lines.append(
                i18n.t('browser.merge_result_failed').format(count=len(all_failed))
            )
            for name, reason in all_failed[:20]:
                lines.append(f"  • {name} — {_merge_reason_text(reason)}")
            if len(all_failed) > 20:
                lines.append("  …")
        if cancelled:
            lines.append(i18n.t('browser.merge_result_cancelled'))

        StyledMessageBox.information(
            self, i18n.t('browser.merge_result_title'), "\n".join(lines)
        )

    def _write_species_metadata_in_background(self, files: list, new_cn: str,
                                              new_en: str) -> None:
        """
        批量改鸟种后，把新鸟名写进照片元数据——放到后台线程，进度显示在状态栏。

        此前这一步在主线程逐张调用 ExifTool，移动文件的进度框关掉之后界面就
        卡住、没有任何反馈，照片在外接盘上时要卡很久（#147）。数据库与界面
        此时已经是新鸟种，元数据只是同步到文件，放后台不影响正确性；与单张
        改鸟种、「标记为无鸟」的后台写入节奏一致。

        Write the new species into the photos' metadata on a worker thread,
        with progress in the status bar. It used to run on the UI thread after
        the move dialog closed, freezing the window with no feedback (#147).

        参数 / Args:
            files:  移动后的文件绝对路径 / post-move absolute paths
            new_cn: 新中文鸟名 / new Chinese name
            new_en: 新英文鸟名 / new English name
        """
        from advanced_config import get_advanced_config
        cfg = get_advanced_config()
        files = list(files)
        self.species_metadata_progress.emit(0, len(files))

        # 写入期间浏览器可能已被关闭销毁；_weak_emitter 弱引用窗口并吞掉 RuntimeError
        # The browser may be closed mid-write; _weak_emitter holds it weakly and
        # swallows the RuntimeError of a deleted C++ object.
        _emit = _weak_emitter(self, "species_metadata_progress")

        def _do() -> None:
            try:
                with _SPECIES_METADATA_LOCK:
                    _write_species_metadata(
                        files, new_cn, new_en, "", "", cfg, progress_cb=_emit,
                    )
            except Exception as e:
                from tools.utils import log_message
                log_message(f"[species] background metadata write failed: {e}")
            finally:
                # 无论成败都发一次「写完」，让状态栏恢复张数统计
                # Always signal completion so the status bar returns to the counts.
                _emit(len(files), len(files))

        threading.Thread(target=_do, daemon=True).start()

    @Slot(int, int)
    def _on_species_metadata_progress(self, done: int, total: int) -> None:
        """
        状态栏显示鸟名元数据写入进度；写完后恢复为张数统计（主线程槽）。

        Show the species-metadata write progress in the status bar, then
        restore the photo counts once finished (main-thread slot).
        """
        if total and done < total:
            self._status_bar.showMessage(
                self.i18n.t("browser.species_metadata_progress").format(done=done, total=total)
            )
        else:
            self._update_status(len(self._all_photos), len(self._raw_filtered_photos))

    def _copy_photos_to_folder(self, photos: list) -> None:
        """
        把一组照片复制到用户选的文件夹（右键「复制到文件夹」）。

        流程：解析路径 → 选文件夹（记住上次的）→ 拒绝复制到照片所在文件夹 →
        制定计划（带上 .xmp 边车与配套 JPEG，重名整组编号）→ 检查磁盘空间 →
        后台线程复制，进度框可取消，完成后汇报结果。只复制，不改数据库。

        Copy photos into a user-chosen folder. Resolves paths, asks for the
        folder (remembering the last one), refuses the photos' own folder, plans
        the copy with sidecars and paired JPEGs, checks free space, then copies
        on a worker thread with a cancellable progress dialog. The DB is untouched.

        参数 / Args:
            photos (list): 要复制的照片记录 / photo records to copy.
        """
        import shutil
        from PySide6.QtWidgets import QFileDialog
        from advanced_config import get_advanced_config
        from core.photo_copy import execute_copy_plan, plan_photo_copy, source_folder_conflict
        from ui.detail_panel import _format_file_size

        i18n = self.i18n
        title = i18n.t("browser.copy_title")
        if self._copy_cancel is not None:
            StyledMessageBox.information(self, title, i18n.t("browser.copy_busy"))
            return
        main_paths = [p for p in _external_open_paths(self, photos, self._directory)
                      if os.path.isfile(p)]
        if not main_paths:
            StyledMessageBox.warning(self, title, i18n.t("browser.copy_none"))
            return

        cfg = get_advanced_config()
        start_dir = cfg.get_browser_copy_dir()
        if not start_dir or not os.path.isdir(start_dir):
            start_dir = os.path.expanduser("~")
        dest = QFileDialog.getExistingDirectory(self, i18n.t("browser.copy_pick_title"), start_dir)
        if not dest:
            return
        dest = os.path.normpath(dest)
        cfg.set_browser_copy_dir(dest)
        cfg.save()

        if source_folder_conflict(main_paths, dest):
            StyledMessageBox.warning(self, title, i18n.t("browser.copy_same_folder"))
            return
        plan = plan_photo_copy(main_paths, dest)
        if not plan.jobs:
            StyledMessageBox.warning(self, title, i18n.t("browser.copy_none"))
            return
        try:
            free = shutil.disk_usage(dest).free
        except OSError:
            free = None
        if free is not None and free < plan.total_bytes:
            StyledMessageBox.warning(self, title, i18n.t("browser.copy_no_space").format(
                need=_format_file_size(plan.total_bytes), free=_format_file_size(free)))
            return

        progress = StyledProgressDialog(
            i18n.t("browser.copy_progress").format(
                count=plan.photo_count, size=_format_file_size(plan.total_bytes)),
            i18n.t("buttons.cancel"), 0, 1000, self,
        )
        progress.setWindowTitle(title)
        progress.setWindowModality(Qt.WindowModal)
        progress.setMinimumDuration(0)
        progress.setAutoClose(False)
        progress.setAutoReset(False)
        progress.setValue(0)

        cancel = threading.Event()
        progress.canceled.connect(cancel.set)
        self._copy_cancel = cancel
        self._copy_progress_dialog = progress
        self._copy_dest = dest
        self._copy_plan = plan
        last = {"permille": -1}

        def _emit_progress(done: int, total: int) -> None:
            # 只在千分比变化时发信号，避免每 8 MB 一次地刷界面
            # Emit only when the per-mille value changes
            permille = 1000 if not total else min(1000, done * 1000 // total)
            if permille == last["permille"]:
                return
            last["permille"] = permille
            try:
                self.photo_copy_progress.emit(permille)
            except RuntimeError:
                pass

        def _run() -> None:
            from tools.utils import log_message
            try:
                result = execute_copy_plan(plan, cancel, _emit_progress)
            except Exception as e:  # noqa: BLE001 — 结果必须送回主线程 / the result must reach the GUI
                log_message(f"[Copy] copy to folder crashed: {e}")
                from core.photo_copy import CopyResult
                result = CopyResult(failed=[("", str(e))])
            for src, err in result.failed:
                log_message(f"[Copy] failed: {src}: {err}")
            try:
                self.photo_copy_finished.emit(result)
            except RuntimeError:
                pass

        self._copy_thread = threading.Thread(target=_run, daemon=True)
        self._copy_thread.start()

    @Slot(int)
    def _on_photo_copy_progress(self, permille: int) -> None:
        """
        更新复制进度框（主线程槽）/ Update the copy progress dialog (GUI slot).

        参数 / Args:
            permille (int): 0~1000 的进度 / progress in per mille.
        """
        dialog = self._copy_progress_dialog
        if dialog is not None and not dialog.wasCanceled():
            dialog.setValue(permille)

    @Slot(object)
    def _on_photo_copy_finished(self, result) -> None:
        """
        复制结束：关进度框，汇报复制了几张、重名改名 / 跳过 / 失败各几张，
        并提供「打开文件夹」（主线程槽）。

        Copy finished: close the dialog and report copied / renamed / skipped /
        failed counts, offering "Open Folder" (GUI slot).

        参数 / Args:
            result (core.photo_copy.CopyResult): 复制结果 / the outcome.
        """
        from PySide6.QtCore import QUrl
        from PySide6.QtGui import QDesktopServices

        dialog = self._copy_progress_dialog
        plan = self._copy_plan
        dest = self._copy_dest
        self._copy_cancel = None
        self._copy_thread = None
        self._copy_progress_dialog = None
        self._copy_plan = None
        if dialog is not None:
            dialog.close()
            dialog.deleteLater()

        i18n = self.i18n
        key = "browser.copy_cancelled" if result.cancelled else "browser.copy_done"
        lines = [i18n.t(key).format(count=result.copied_photos, folder=dest)]
        if plan is not None and plan.renamed:
            lines.append(i18n.t("browser.copy_renamed").format(count=plan.renamed))
        if plan is not None and plan.missing:
            lines.append(i18n.t("browser.copy_missing").format(count=plan.missing))
        if result.failed:
            lines.append(i18n.t("browser.copy_failed").format(count=len(result.failed)))

        box = StyledMessageBox(
            parent=self,
            title=i18n.t("browser.copy_title"),
            message="\n\n".join(lines),
            dialog_type=(StyledMessageBox.Warning if result.failed
                         else StyledMessageBox.Information),
            buttons=[
                (i18n.t("buttons.confirm"), StyledMessageBox.Cancel, "secondary"),
                (i18n.t("browser.copy_open_folder"), StyledMessageBox.Ok, "primary"),
            ],
        )
        if box.exec() == StyledMessageBox.Ok and dest and os.path.isdir(dest):
            QDesktopServices.openUrl(QUrl.fromLocalFile(dest))

    def _record_correction(self, photo: dict, new_cn: str, new_en: str,
                            new_latin: str) -> None:
        """
        薄封装：调用模块级共享实现 _record_species_correction，
        ResultsBrowserWindow / ResultsBrowserWidget 两处改鸟种入口共用同一份逻辑，避免发散。

        Thin wrapper delegating to the module-level shared implementation
        _record_species_correction, so both species-edit call sites
        (ResultsBrowserWindow / ResultsBrowserWidget) share one logic path.
        """
        _record_species_correction(self, photo, new_cn, new_en, new_latin)

    def _on_submit_corrections(self):
        """
        「提交本次纠错」：读 corrections 表，按鸟种分组，弹复审窗打包到桌面。
        首次使用先弹一次自愿说明并记住同意。

        "Submit corrections": read the corrections table, group by species,
        and open the review dialog to pack results to the desktop. Shows a
        one-time voluntary consent prompt on first use.
        """
        _open_submission_review(self)

    def _on_crop_advice_requested(self, photo: dict):
        """
        打开全屏「后期工作区」Crop Studio（非破坏性预览 + 裁剪导出）。
        Open the fullscreen Crop Studio (non-destructive preview + crop export).
        """
        # 复用详情面板的显示图解析：优先可解码的 temp JPEG，
        # 避免把 RAW(current_path)喂给工作区——cv2/PIL 解不了 RAW 会报 TIFF 错。
        # Reuse the detail panel's display-path resolution: prefer the decodable
        # temp JPEG, never feed a RAW file (cv2/PIL can't decode it).
        rp = self._resolve_photo_paths(photo)
        path = rp.get("temp_jpeg_path")
        if not path or not os.path.exists(path):
            path = rp.get("debug_crop_path")
        if not path or not os.path.exists(path):
            op = rp.get("original_path") or rp.get("current_path")
            if op and os.path.exists(op) and os.path.splitext(op)[1].lower() in ('.jpg', '.jpeg'):
                path = op
            else:
                path = None
        print(
            f"🪶 [CropStudio] 入口解析: temp_jpeg={rp.get('temp_jpeg_path')!r} "
            f"debug_crop={rp.get('debug_crop_path')!r} current={rp.get('current_path')!r} "
            f"original={rp.get('original_path')!r} → 选用={path!r}"
        )
        if not path or not os.path.exists(path):
            from ui.custom_dialogs import StyledMessageBox
            StyledMessageBox.warning(
                self,
                self.i18n.t("crop_advisor.title"),
                self.i18n.t("crop_advisor.no_decodable_image"),
            )
            return

        # 合并显示字段(鸟种/星级/罕见度/IUCN)与解析出的绝对路径；把可解码图注入
        # temp_jpeg_path 使工作区按同一坐标系分析/导出。
        # Merge display fields with resolved absolute paths; inject the decodable
        # image as temp_jpeg_path so the studio analyzes/exports in one coord space.
        studio_photo = dict(photo)
        for k in ("original_path", "current_path"):
            if rp.get(k):
                studio_photo[k] = rp.get(k)
        studio_photo["temp_jpeg_path"] = path

        from ui.crop_studio import CropStudio
        studio = CropStudio(studio_photo, self.i18n, parent=self)
        studio.closed.connect(lambda: setattr(self, "_crop_studio", None))
        self._crop_studio = studio  # 持有引用,避免被 GC / keep a reference
        studio.showFullScreen()

    @Slot(list)
    def _on_multi_selection_changed(self, photos: list):
        """C3：多选状态变化，更新工具栏显示。"""
        n = len(photos)
        if n > 1:
            self._select_count_label.setText(self.i18n.t("browser.selected_count").format(n=n))
            self._select_count_label.show()
        else:
            self._select_count_label.hide()
        # C5：仅当选中 2 张时显示对比按钮
        self._compare_btn.setVisible(n == 2)

    def _apple_photos_target_photos(self) -> list[dict]:
        """
        返回 Apple Photos 导入目标：明确勾选优先，否则使用当前可见过滤结果。

        折叠连拍组在 ``_filtered_photos`` 中只有封面，因此未展开时只导入用户
        实际看到的代表图；展开后则按每张可见成员导入。只要存在一个或多个
        蓝色勾选项目，就严格按勾选集合导入，不包含双图对比自动补入的锚点。

        Return Apple Photos targets: one or more explicitly checked photos take
        precedence; otherwise use the currently visible filtered list.
        Collapsed bursts contribute only their visible representative. The
        unchecked anchor automatically added for two-photo comparison is never
        included in an import.
        """

        selected = self._thumb_grid.get_explicitly_selected_photos()
        if selected:
            return list(selected)
        return list(self._filtered_photos)

    def _update_apple_photos_button(self) -> None:
        """按结果和任务状态更新 macOS 导入按钮。/ Update import action availability."""

        action = getattr(self, "_apple_photos_action", None)
        if action is None:
            return
        importer = self._apple_photos_importer
        is_running = bool(importer is not None and importer.is_running)
        action.setEnabled(bool(self._filtered_photos) and not is_running)

    @Slot()
    def _start_apple_photos_import(self) -> None:
        """
        预检目标、确认相册名并异步启动 Apple Photos 导入。

        Preflight targets, confirm the album name, and start a non-blocking
        Apple Photos import.
        """

        if sys.platform != "darwin":
            return

        from ui.apple_photos_importer import (
            ApplePhotosImporter,
            ApplePhotosImportRequest,
            default_album_name,
            preflight_photos,
            sanitize_album_name,
        )

        target_photos = self._apple_photos_target_photos()
        preflight = preflight_photos(
            target_photos,
            prefer_english=self.i18n.current_lang.startswith("en"),
        )
        if not preflight.candidates:
            QMessageBox.warning(
                self,
                self.i18n.t("browser.photos_import_unavailable_title"),
                self.i18n.t("browser.photos_import_no_files").format(
                    count=preflight.requested,
                ),
            )
            return

        suggested_name = default_album_name(self._directory)
        album_name, accepted = QInputDialog.getText(
            self,
            self.i18n.t("browser.photos_import_confirm_title"),
            self.i18n.t("browser.photos_import_confirm_message").format(
                count=len(preflight.candidates),
                skipped=preflight.skipped,
            ),
            QLineEdit.Normal,
            suggested_name,
        )
        if not accepted:
            return
        album_name = sanitize_album_name(album_name)
        if not album_name:
            QMessageBox.warning(
                self,
                self.i18n.t("browser.photos_import_unavailable_title"),
                self.i18n.t("browser.photos_import_empty_album"),
            )
            return

        importer = self._apple_photos_importer
        if importer is None:
            importer = ApplePhotosImporter(self)
            importer.progress.connect(self._on_apple_photos_progress)
            importer.completed.connect(self._on_apple_photos_completed)
            self._apple_photos_importer = importer

        request = ApplePhotosImportRequest(
            album_name=album_name,
            candidates=preflight.candidates,
            requested=preflight.requested,
            preflight_skipped=preflight.skipped,
        )
        progress = StyledProgressDialog(
            self.i18n.t("browser.photos_import_progress").format(
                completed=0,
                total=len(preflight.candidates),
            ),
            self.i18n.t("browser.photos_import_cancel"),
            0,
            len(preflight.candidates),
            self,
        )
        progress.setWindowTitle(self.i18n.t("browser.photos_import_confirm_title"))
        progress.setWindowModality(Qt.WindowModal)
        progress.setAutoClose(False)
        progress.setAutoReset(False)
        progress.canceled.connect(importer.cancel)
        self._apple_photos_progress = progress
        progress.show()

        try:
            importer.start(request)
            self._update_apple_photos_button()
        except (RuntimeError, ValueError) as error:
            progress.close()
            progress.deleteLater()
            self._apple_photos_progress = None
            self._update_apple_photos_button()
            QMessageBox.critical(
                self,
                self.i18n.t("browser.photos_import_failed_title"),
                str(error),
            )

    @Slot(int, int)
    def _on_apple_photos_progress(self, completed: int, total: int) -> None:
        """同步批次进度到进度框。/ Synchronize batch progress to the dialog."""

        progress = self._apple_photos_progress
        if progress is None:
            return
        progress.setMaximum(total)
        progress.setValue(completed)
        progress.setLabelText(
            self.i18n.t("browser.photos_import_progress").format(
                completed=completed,
                total=total,
            )
        )

    @Slot(object)
    def _on_apple_photos_completed(self, result) -> None:
        """关闭进度框并展示成功、取消或错误摘要。/ Present the final import summary."""

        progress = self._apple_photos_progress
        if progress is not None:
            progress.close()
            progress.deleteLater()
            self._apple_photos_progress = None
        self._update_apple_photos_button()

        if result.error:
            from ui.apple_photos_importer import is_automation_permission_error

            message = self.i18n.t("browser.photos_import_failed_message").format(
                imported=result.newly_imported,
                not_imported=result.photos_not_imported,
                indeterminate=result.indeterminate,
                remaining=result.remaining,
                metadata_applied=result.metadata_applied,
                metadata_partial=result.metadata_partially_applied,
                metadata_not_applied=result.metadata_not_applied,
                error=result.error,
            )
            if is_automation_permission_error(result.error):
                message += "\n\n" + self.i18n.t("browser.photos_import_permission_help")
            title = self.i18n.t("browser.photos_import_failed_title")
            icon = QMessageBox.Critical
        elif result.cancelled:
            title = self.i18n.t("browser.photos_import_cancelled_title")
            message = self.i18n.t("browser.photos_import_cancelled_message").format(
                imported=result.newly_imported,
                not_imported=result.photos_not_imported,
                indeterminate=result.indeterminate,
                metadata_applied=result.metadata_applied,
                metadata_partial=result.metadata_partially_applied,
                metadata_not_applied=result.metadata_not_applied,
                remaining=result.remaining,
            )
            icon = QMessageBox.Information
        else:
            title = self.i18n.t("browser.photos_import_done_title")
            message = self.i18n.t("browser.photos_import_done_message").format(
                imported=result.newly_imported,
                not_imported=result.photos_not_imported,
                indeterminate=result.indeterminate,
                remaining=result.remaining,
                metadata_applied=result.metadata_applied,
                metadata_partial=result.metadata_partially_applied,
                metadata_not_applied=result.metadata_not_applied,
                skipped=result.preflight_skipped,
            )
            icon = QMessageBox.Information

        if result.retryable_metadata:
            message += "\n\n" + self.i18n.t(
                "browser.photos_import_retry_metadata_message"
            ).format(count=result.retryable_metadata)
            dialog = QMessageBox(icon, title, message, parent=self)
            retry_button = dialog.addButton(
                self.i18n.t("browser.photos_import_retry_metadata"),
                QMessageBox.AcceptRole,
            )
            dialog.addButton(QMessageBox.Close)
            dialog.exec()
            if dialog.clickedButton() is retry_button:
                self._retry_apple_photos_metadata(result.retryable_metadata)
            return

        QMessageBox(icon, title, message, QMessageBox.Ok, self).exec()

    def _retry_apple_photos_metadata(self, count: int) -> None:
        """
        启动仅元数据重试，不再次导入 RAW。

        Start a metadata-only retry without importing RAW files again.
        """

        importer = self._apple_photos_importer
        if importer is None:
            return
        progress = StyledProgressDialog(
            self.i18n.t("browser.photos_import_progress").format(
                completed=0,
                total=count,
            ),
            self.i18n.t("browser.photos_import_cancel"),
            0,
            count,
            self,
        )
        progress.setWindowTitle(self.i18n.t("browser.photos_import_confirm_title"))
        progress.setWindowModality(Qt.WindowModal)
        progress.setAutoClose(False)
        progress.setAutoReset(False)
        progress.canceled.connect(importer.cancel)
        self._apple_photos_progress = progress
        progress.show()
        try:
            importer.retry_metadata()
            self._update_apple_photos_button()
        except RuntimeError as error:
            progress.close()
            progress.deleteLater()
            self._apple_photos_progress = None
            # 与 _start_apple_photos_import 的失败分支保持一致：任务未能启动时
            # 必须把按钮恢复可用，否则导入入口会一直保持禁用。
            # Mirror the failure path in _start_apple_photos_import: re-enable the
            # action when the task fails to start, or it stays disabled forever.
            self._update_apple_photos_button()
            QMessageBox.critical(
                self,
                self.i18n.t("browser.photos_import_failed_title"),
                str(error),
            )

    def _show_context_menu(self, photo: dict, pos):
        base_dir = photo.get('_base_dir', self._directory)
        _show_context_menu_impl(self, photo, pos, base_dir)

    def _open_current_with_app(self, index: int) -> bool:
        """
        用第 index 个外部应用打开照片：全屏为大图那张；网格有勾选时打开全部勾选的
        照片，没有勾选则打开当前那张（与 Delete 键的范围一致）。

        Open photos with external app number `index` (0-based): the fullscreen
        photo, or in the grid every checked photo (falling back to the current
        one) — the same scope as the Delete key.

        参数 / Parameters:
            index (int): 外部应用序号，从 0 开始 / 0-based app index.

        返回 / Returns:
            bool: 是否发起了打开 / whether an open was launched.
        """
        apps = _valid_external_apps()
        if not (0 <= index < len(apps)):
            return False
        if self._stack.currentIndex() == _PAGE_FULLSCREEN:
            current = getattr(self._fullscreen, "_current_photo", None)
            photos = [current] if current else []
        else:
            # 严格勾选集：get_multi_selected_photos 会为对比补入未勾选的锚点
            # Strict checked set; the comparison getter injects an unchecked anchor
            photos = list(self._thumb_grid.get_explicitly_selected_photos() or [])
            if not photos:
                current = getattr(self._detail_panel, "_current_photo", None)
                photos = [current] if current else []
        if not photos:
            return False
        return _open_photos_with_app(self, photos, apps[index], self._directory)

    @Slot(dict, object)
    def _on_fullscreen_context_menu(self, photo: dict, global_pos):
        """全屏大图右键菜单。"""
        _show_context_menu_impl(self, photo, global_pos, self._directory)

    @Slot(dict)
    def _on_delete_photo(self, photo: dict):
        """全屏模式删除当前图片（Delete / X 键、工具栏按钮）。/ Fullscreen delete."""
        if photo:
            self._delete_photos([photo], in_fullscreen=True)

    def _on_permanent_delete_photo(self, photo: dict):
        """全屏模式永久删除当前图片（⌘⌥⌫ / Shift+Delete）。/ Fullscreen permanent delete."""
        if photo:
            self._delete_photos([photo], in_fullscreen=True, permanent=True)

    def _delete_selected_photos(self, permanent: bool = False):
        """
        Delete 键 / Command(Ctrl) + Backspace：删除网格勾选的照片（无勾选则当前
        选中的那张）或全屏当前图片。

        用严格勾选集 get_explicitly_selected_photos：get_multi_selected_photos
        是给双图对比用的，只勾一张时会补入未勾选的锚点，拿它删除会多删一张
        用户没勾的照片。

        Delete key / Cmd(Ctrl)+Backspace: delete the checked grid photos (or the
        current one), or the fullscreen photo. Uses the strict checked set —
        the comparison getter injects an unchecked anchor photo.

        参数 / Parameters:
            permanent (bool): 永久删除快捷键触发(⌘⌥⌫ / Shift+Delete)
                / triggered by the permanent-delete shortcut.
        """
        in_fullscreen = (self._stack.currentIndex() == 1)
        if in_fullscreen:
            current = getattr(self._fullscreen, "_current_photo", None)
            target_photos = [current] if current else []
        else:
            target_photos = self._thumb_grid.get_explicitly_selected_photos()
            if not target_photos and self._detail_panel._current_photo:
                target_photos = [self._detail_panel._current_photo]
        if target_photos:
            self._delete_photos(target_photos, in_fullscreen=in_fullscreen, permanent=permanent)

    def _trash_name(self) -> str:
        """当前平台回收站的叫法(废纸篓 / 回收站)/ the platform's trash name."""
        key = "browser.trash_name_mac" if sys.platform == "darwin" else "browser.trash_name_win"
        return self.i18n.t(key)

    def _delete_summary(self, jobs: list) -> str:
        """
        本次删除的规模说明:照片张数、实际文件数(含 XMP / 配对 JPEG)与总大小。

        Describe the delete: photo count, file count (with sidecars / paired
        JPEGs) and total size.

        参数 / Parameters:
            jobs (list): _photo_delete_job 的结果 / delete jobs.

        返回 / Returns:
            str: 如「45 张照片（共 135 个文件，3.2 GB）」/ e.g. "45 photos (135 files, 3.2 GB)".
        """
        from ui.detail_panel import _format_file_size
        files = 0
        size = 0
        for main, companions, _caches in jobs:
            for path in ([main] if main else []) + list(companions):
                try:
                    size += os.path.getsize(path)
                    files += 1
                except OSError:
                    pass
        return self.i18n.t("browser.delete_summary").format(
            count=len(jobs), files=files, size=_format_file_size(size))

    def _burst_delete_note(self, bursts: list) -> str:
        """
        折叠连拍的删除说明:几组、共几张,以及组内星级分布与皇冠精选张数。

        折叠时组里其它照片看不见,删除前要让用户知道整组里有什么水平的照片,
        例如「3★ 2 张、2★ 3 张，含 👑 精选 1 张」。

        Describe the collapsed bursts being deleted: group / photo counts, the
        star breakdown and how many carry the crown pick — the other members
        are invisible while collapsed.

        参数 / Parameters:
            bursts (list): 折叠的连拍卡片记录(含 burst_photos)/ collapsed cards.

        返回 / Returns:
            str: 说明文字;无连拍时为空串 / note text, "" when no bursts.
        """
        if not bursts:
            return ""
        members = [m for card in bursts for m in (card.get("burst_photos") or [])]
        counts = Counter()
        for m in members:
            try:
                counts[int(m.get("rating") or 0)] += 1
            except (TypeError, ValueError):
                counts[0] += 1
        items = []
        for rating in sorted(counts, reverse=True):
            stars = self.i18n.t("browser.rating_nobird") if rating < 0 else f"{rating}★"
            items.append(self.i18n.t("browser.delete_burst_rating_item").format(
                stars=stars, count=counts[rating]))
        picked = sum(1 for m in members if m.get("picked"))
        picked_text = (self.i18n.t("browser.delete_burst_picked").format(count=picked)
                       if picked else "")
        return self.i18n.t("browser.delete_burst_note").format(
            groups=len(bursts), members=len(members),
            ratings=self.i18n.t("browser.delete_burst_rating_sep").join(items),
            picked=picked_text)

    def _expand_bursts_for_review(self, bursts: list) -> None:
        """
        「展开连拍，逐张挑选」:什么都不删,只在网格里展开这些连拍并清掉勾选,
        让用户逐张勾选要删的再按删除。

        "Expand to choose": delete nothing; expand these bursts in the grid
        and clear the checks so the user can pick members one by one.

        参数 / Parameters:
            bursts (list): 折叠的连拍卡片记录 / collapsed burst cards.
        """
        for card in bursts:
            bid = card.get("burst_id")
            if bid is not None:
                self._expanded_bursts.add(bid)
        self._thumb_grid.clear_multi_select()
        self._update_display_list()

    def _confirm_delete(self, target_photos: list, jobs: list, permanent: bool = False,
                        bursts: Optional[list] = None) -> Optional[str]:
        """
        删除前确认,返回删除方式。

        - permanent=True(快捷键 / 右键「永久删除」):始终弹「永久删除」确认,
          默认按钮是「取消」,不受「删除前确认」设置影响。
        - 设置里关闭了确认:直接按「移到回收站」处理,不弹框。
        - 否则弹三选一:取消 / 永久删除(红色)/ 移到回收站(默认按钮,回车即此项)。
          「以后不再询问」只在选「移到回收站」时生效——永久删除不可撤销,
          永远不能被设成免确认。

        - 涉及折叠连拍(bursts 非空)时也总会弹框,即使关闭了确认:组里其它照片
          看不见,框里列出星级分布,并多一个「展开连拍，逐张挑选」(返回 "expand",
          什么都不删);这种框不提供「不再询问」。

        Confirm a delete and return how to delete. A permanent request always
        asks (default button: Cancel), regardless of the setting. With
        confirmation off, "trash" is returned silently — unless collapsed
        bursts are involved: their other members are hidden, so the dialog
        always shows, lists the star breakdown and offers "Expand to choose"
        ("expand", deletes nothing), without "don't ask again". Otherwise a
        3-way dialog: Cancel / Delete Permanently (red) / Move to Trash
        (default). "Don't ask again" only applies when Trash is chosen — a
        permanent delete can never be made prompt-free.

        参数 / Parameters:
            target_photos (list): 要删除的照片 / photos to delete.
            jobs (list): 对应的删除任务,用于统计文件数与大小 / delete jobs.
            permanent (bool): 是否为永久删除请求 / permanent request.
            bursts (Optional[list]): 本次涉及的折叠连拍卡片 / collapsed burst cards.

        返回 / Returns:
            Optional[str]: "trash" / "permanent" / "expand";取消为 None
            / None on cancel.
        """
        from advanced_config import get_advanced_config
        from ui.custom_dialogs import DeleteConfirmDialog
        cfg = get_advanced_config()
        trash = self._trash_name()
        bursts = bursts or []
        if not permanent and not bursts and not cfg.delete_confirm:
            return "trash"
        summary = self._delete_summary(jobs)
        note = self._burst_delete_note(bursts)
        burst_text = f"\n\n{note}" if note else ""
        t = self.i18n.t
        links = [("expand", t("browser.delete_expand_btn"))] if bursts else None

        if permanent:
            dlg = DeleteConfirmDialog(
                self, t("browser.delete_permanent_title"),
                t("browser.delete_permanent_msg").format(summary=summary, trash=trash, burst=burst_text),
                buttons=[("permanent", t("browser.delete_permanent_btn"), "danger"),
                         ("cancel", t("browser.delete_cancel_btn"), "primary")],
                default_key="cancel", links=links)
            dlg.exec()
            return dlg.choice if dlg.choice in ("permanent", "expand") else None

        dlg = DeleteConfirmDialog(
            self, t("browser.delete_title"),
            t("browser.delete_choice_msg").format(summary=summary, trash=trash, burst=burst_text),
            buttons=[("permanent", t("browser.delete_permanent_btn"), "danger"),
                     ("cancel", t("browser.delete_cancel_btn"), "secondary"),
                     ("trash", t("browser.delete_to_trash_btn").format(trash=trash), "primary")],
            default_key="trash", links=links,
            # 涉及连拍的框不提供「不再询问」/ no "don't ask again" when bursts are involved
            checkbox_text=None if bursts else t("browser.delete_no_ask_trash").format(trash=trash))
        dlg.exec()
        if dlg.choice == "trash":
            if dlg.checked:
                cfg.set_delete_confirm(False)
                cfg.save()
            return "trash"
        if dlg.choice in ("permanent", "expand"):
            return dlg.choice           # 勾选框对永久删除无效 / checkbox ignored
        return None

    def _photo_delete_job(self, photo: dict) -> tuple:
        """
        在主线程算好一张照片的删除任务:本体路径 + 附属文件 + 缓存文件(#131)。

        附属文件必须在本体移走前算:本体走了就无法再确认同名关系。

        Build one photo's delete job on the GUI thread: main path, companions
        and cache files (#131). Companions are collected before the main file
        disappears.

        参数 / Parameters:
            photo (dict): 照片记录 / photo record.

        返回 / Returns:
            tuple: (本体路径或空串, 附属文件列表, 缓存文件列表)
            / (main path or "", companions, caches).
        """
        photo = self._resolve_photo_paths(photo)
        filepath = photo.get("current_path") or photo.get("original_path") or ""
        if not filepath:
            return ("", [], [])
        companions, caches = _photo_companion_files(photo)
        return (filepath, companions, caches)

    def _delete_photos(self, target_photos: list, in_fullscreen: bool,
                       permanent: bool = False) -> None:
        """
        删除照片入口：确认(选择回收站 / 永久删除)→ 删除 → 收尾(_finish_delete)。

        一张照片(全屏 Delete 等)在主线程直接删,一次批量调用约 0.2 秒;多张则
        放到后台线程按批删,显示可取消的进度条,删完由 _on_photo_delete_finished
        回主线程收尾。删除进行中再按删除键直接忽略,避免同一张被删两次。

        Delete entry: confirm → trash → _finish_delete. A single photo is
        trashed inline (~0.2s for one batch call); several go to a worker
        thread in batches with a cancellable progress dialog, finishing on
        the GUI thread. Delete requests during a running delete are ignored.

        参数 / Parameters:
            target_photos (list): 要删除的照片 / photos to delete.
            in_fullscreen (bool): 是否在全屏查看器中删除 / deleting from fullscreen.
            permanent (bool): 永久删除请求(快捷键 / 右键),总会先确认
                / permanent request (shortcut / menu); always confirmed.
        """
        if self._delete_cancel is not None:
            return
        target_photos = [p for p in target_photos if p and p.get("filename")]
        bursts = []
        if not in_fullscreen:
            # 网格里的连拍卡片代表整组:展开成全部成员一起删(全屏只删眼前这一张)
            # A grid burst card stands for the whole burst; fullscreen deletes
            # only the photo on screen.
            bursts = [p for p in target_photos
                      if p.get("is_burst_group") and len(p.get("burst_photos") or []) > 1]
            target_photos = _expand_burst_groups(target_photos)
        if not target_photos:
            return
        jobs = [self._photo_delete_job(p) for p in target_photos]
        mode = self._confirm_delete(target_photos, jobs, permanent=permanent, bursts=bursts)
        if mode == "expand":
            self._expand_bursts_for_review(bursts)
            return
        if mode is None:
            return
        permanent = (mode == "permanent")
        if permanent:
            from tools.utils import log_message
            log_message(f"[Delete] permanent delete requested: {len(jobs)} photos")
        if len(jobs) == 1:
            self._finish_delete(target_photos, _trash_photo_jobs(jobs, permanent=permanent),
                                in_fullscreen)
            return

        label = (self.i18n.t("browser.delete_permanent_progress").format(count=len(jobs))
                 if permanent else
                 self.i18n.t("browser.delete_progress").format(count=len(jobs), trash=self._trash_name()))
        progress = StyledProgressDialog(
            label, self.i18n.t("buttons.cancel"), 0, len(jobs), self,
        )
        progress.setWindowTitle(self.i18n.t("browser.delete_title"))
        progress.setWindowModality(Qt.WindowModal)
        # 永久删除很快,半秒内做完就不闪进度框 / permanent is fast: no flash under 0.5s
        progress.setMinimumDuration(500 if permanent else 0)
        progress.setAutoClose(False)
        progress.setAutoReset(False)
        progress.setValue(0)

        cancel = threading.Event()
        progress.canceled.connect(cancel.set)
        self._delete_cancel = cancel
        self._delete_progress_dialog = progress
        self._delete_pending = (target_photos, in_fullscreen)
        result_box: dict = {}
        self._delete_result_box = result_box

        def _emit_progress(done: int, total: int) -> None:
            try:
                self.photo_delete_progress.emit(done, total)
            except RuntimeError:
                pass

        def _run() -> None:
            from tools.utils import log_message
            try:
                outcome = _trash_photo_jobs(jobs, _emit_progress, cancel.is_set, permanent=permanent)
            except Exception as e:  # noqa: BLE001 — 结果必须送回主线程 / the result must reach the GUI
                log_message(f"[Delete] batch delete crashed: {e}")
                # 崩溃时以磁盘为准判定哪些本体已不在 / on a crash, trust the disk
                outcome = [True if not job[0] else (False if os.path.lexists(job[0]) else True)
                           for job in jobs]
            result_box["outcome"] = outcome
            try:
                self.photo_delete_finished.emit(outcome)
            except RuntimeError:
                pass

        self._delete_thread = threading.Thread(target=_run, daemon=True)
        self._delete_thread.start()

    @Slot(int, int)
    def _on_photo_delete_progress(self, done: int, total: int) -> None:
        """
        更新删除进度框(主线程槽)/ Update the delete progress dialog (GUI slot).

        参数 / Args:
            done (int): 已处理张数 / photos processed.
            total (int): 总张数 / total photos.
        """
        dialog = self._delete_progress_dialog
        if dialog is not None and not dialog.wasCanceled():
            dialog.setValue(done)

    @Slot(object)
    def _on_photo_delete_finished(self, outcome: list) -> None:
        """
        后台删除结束:关进度框,按逐张结果收尾(主线程槽)。取消时已删的照片
        照常从界面与数据库移除,未处理的保持原样。

        Background delete done: close the dialog and finish with the
        per-photo outcome (GUI slot). On cancel the already-trashed photos
        are removed as usual; unprocessed ones are left untouched.

        参数 / Args:
            outcome (list): _trash_photo_jobs 的逐张结果 / per-photo outcome.
        """
        dialog = self._delete_progress_dialog
        pending = self._delete_pending
        self._delete_cancel = None
        self._delete_thread = None
        self._delete_progress_dialog = None
        self._delete_pending = None
        if dialog is not None:
            dialog.close()
            dialog.deleteLater()
        if pending is not None:
            self._finish_delete(pending[0], outcome, pending[1])

    def _finish_delete(self, target_photos: list, outcome: list, in_fullscreen: bool) -> None:
        """
        删除收尾的唯一实现：报失败 → DB → 四份内存列表 → 网格 → 跳到相邻一张。

        此前全屏 Delete 键与 Ctrl+Backspace 各有一份实现，都漏改了全屏方向键
        使用的导航列表 _fullscreen_nav_photos 和第三份缓存 _raw_filtered_photos：
        删掉的照片用方向键还能翻回来，再删一次就报错（#132），展开 / 收起连拍
        后也会重新出现。

        Single delete implementation. The two former copies both missed the
        fullscreen arrow-key list (_fullscreen_nav_photos) and the
        _raw_filtered_photos cache, so a deleted photo came back via the arrow
        keys and a second delete failed (#132).

        参数 / Parameters:
            target_photos (list): 要删除的照片 / photos to delete.
            outcome (list): 与 target_photos 对应的 True/False/None(取消未处理)
                / per-photo True / False / None (not attempted).
            in_fullscreen (bool): 是否在全屏查看器中删除 / deleting from fullscreen.
        """
        deleted_photos = []
        failed_paths = []
        for photo, ok in zip(target_photos, outcome):
            if ok:
                deleted_photos.append(photo)
            elif ok is False:
                failed_paths.append(photo.get("current_path") or photo.get("original_path") or "")
        if failed_paths:
            QMessageBox.warning(
                self,
                self.i18n.t("browser.delete_failed"),
                self.i18n.t("browser.delete_failed_msg").format(error="\n".join(failed_paths))
            )
        if not deleted_photos:
            return

        if self._db:
            for photo in deleted_photos:
                self._db.delete_photo(_photo_db_key(photo))

        deleted = {_photo_identity(p) for p in deleted_photos}

        # 删除后要显示的相邻一张：在当前导航列表里取第一个被删位置上的下一张，
        # 已到末尾则取上一张。全屏按全屏导航列表（可能是连拍序列），网格按显示列表。
        # Neighbour to show next: the item now at the first deleted position in
        # the active navigation list (fullscreen list or grid list).
        nav = list(self._fullscreen_nav_photos) if in_fullscreen else list(self._filtered_photos)
        nav_ids = [_photo_identity(p) for p in nav]
        first_pos = next((i for i, pid in enumerate(nav_ids) if pid in deleted), 0)
        remaining_nav = [p for p in nav if _photo_identity(p) not in deleted]
        next_photo = remaining_nav[min(first_pos, len(remaining_nav) - 1)] if remaining_nav else None

        def _keep(photos: list) -> list:
            return [p for p in photos if _photo_identity(p) not in deleted]

        self._all_photos = _keep(self._all_photos)
        self._raw_filtered_photos = _keep(self._raw_filtered_photos)
        remaining_fullscreen_nav = _keep(self._fullscreen_nav_photos)

        if any(p.get("burst_id") is not None for p in deleted_photos):
            # 删到连拍成员：组的张数 / 代表图都会变，增量删卡片无法正确表达，
            # 按 _raw_filtered_photos 重建显示列表（它会重置全屏导航列表，下面恢复）。
            # Burst members changed: group counts/representatives shift, so
            # rebuild the display list (it resets the fullscreen list; restored below).
            self._update_display_list()
            if next_photo is not None:
                nid = _photo_identity(next_photo)
                next_photo = next(
                    (p for p in (remaining_fullscreen_nav if in_fullscreen else self._filtered_photos)
                     if _photo_identity(p) == nid),
                    next_photo,
                )
        else:
            self._filtered_photos = _keep(self._filtered_photos)
            self._thumb_grid.remove_photos(deleted_photos)
        self._fullscreen_nav_photos = remaining_fullscreen_nav
        self._thumb_grid.clear_multi_select()
        self._fullscreen.set_photo_list(self._fullscreen_nav_photos)
        # 导入按钮的可用性取决于 _filtered_photos 是否为空，删空后必须同步禁用。
        # The import action keys off _filtered_photos; refresh it after deletion.
        self._update_apple_photos_button()

        if in_fullscreen:
            if next_photo:
                self._show_fullscreen_photo(next_photo, nav_photos=self._fullscreen_nav_photos)
            else:
                self._exit_fullscreen()
        elif next_photo:
            self._thumb_grid.select_photo(next_photo)
            self._detail_panel.show_photo(next_photo)
        else:
            self._detail_panel.clear()
        self._refresh_nav_buttons()

        self._update_status(len(self._all_photos), len(self._filtered_photos))

    def _enter_comparison(self):
        """C5：进入 2-up 对比视图（ResultsBrowserWindow）。"""
        photos = self._thumb_grid.get_multi_selected_photos()
        if len(photos) >= 2:
            self._comparison.show_pair(photos[0], photos[1])
            self._detail_panel.hide()   # 对比模式不显示详情面板
            self._stack.setCurrentIndex(2)
            self._comparison.setFocus()

    def _exit_comparison(self):
        """C5：退出对比视图，回到 grid（ResultsBrowserWindow）。"""
        self._detail_panel.show()
        self._stack.setCurrentIndex(0)
        self.setFocus()

    @Slot(int)
    def _on_size_changed(self, value: int):
        self._thumb_grid.set_thumb_size(value)

    # ------------------------------------------------------------------
    #  键盘快捷键
    # ------------------------------------------------------------------


    def _refresh_lab_entries(self) -> None:
        """
        按实验室开关显示/隐藏导出菜单里的「报告」「eBird」两项；菜单里没有任何
        可见项时（如 Windows 且两开关都关）隐藏整个导出按钮。

        Show/hide the report and eBird menu items per the Labs switches; hide
        the whole export button when no menu item is visible.
        """
        from advanced_config import get_advanced_config
        cfg = get_advanced_config()
        self._report_action.setVisible(bool(cfg.lab_report_export))
        self._ebird_action.setVisible(bool(cfg.lab_ebird_export))
        menu = self._export_menu_btn.menu()
        any_visible = any(a.isVisible() for a in menu.actions())
        self._export_menu_btn.setVisible(any_visible)

    def showEvent(self, event) -> None:
        """显示时刷新实验室入口 / refresh Labs entries when shown."""
        super().showEvent(event)
        self._refresh_lab_entries()

    def changeEvent(self, event) -> None:
        """
        窗口重新激活（如设置中心关闭后）时刷新实验室入口。
        Refresh Labs entries when the window is re-activated (e.g. after the
        Settings Center closes).
        """
        super().changeEvent(event)
        if event.type() == QEvent.ActivationChange and self.isActiveWindow():
            self._refresh_lab_entries()

    def keyPressEvent(self, event: QKeyEvent):
        key = event.key()
        in_fullscreen = (self._stack.currentIndex() == 1)

        if key == Qt.Key_Left:
            if in_fullscreen:
                self._fullscreen_prev()
            elif (self._stack.currentIndex() == 0
                  and self._thumb_grid.extend_selection_by_arrow(-1, event.modifiers())):
                # 网格里 Shift+← 向前扩选，不翻图 / Shift+Left extends the range
                pass
            else:
                # 网格里键盘翻图先清多选的勾（#166）；面板上的「上一张」按钮不清，
                # 对比页（index 2）靠勾选集工作，也不清
                # Grid keyboard navigation clears the checks (#166); the panel buttons
                # don't, nor does the compare page, which relies on the selection
                if self._stack.currentIndex() == 0:
                    self._thumb_grid.clear_multi_select_for_arrow(event.modifiers())
                self._prev_photo()
        elif key == Qt.Key_Right:
            if in_fullscreen:
                self._fullscreen_next()
            elif (self._stack.currentIndex() == 0
                  and self._thumb_grid.extend_selection_by_arrow(1, event.modifiers())):
                # 网格里 Shift+→ 向后扩选，不翻图 / Shift+Right extends the range
                pass
            else:
                if self._stack.currentIndex() == 0:
                    self._thumb_grid.clear_multi_select_for_arrow(event.modifiers())
                self._next_photo()
        elif key in _EXTERNAL_APP_KEYS and (event.modifiers() & Qt.ControlModifier):
            # 必须排在打星分支之前：打星分支不看修饰键，否则 Ctrl+1 会被当成打 1 星
            # Must precede the rating branch, which ignores modifiers
            self._open_current_with_app(_EXTERNAL_APP_KEYS.index(key))
        elif key in _RATING_KEYS:
            # 键盘打星(Paul P0-3):Up/Down 由翻图改为星级±1,数字键 0-5 直设。
            # Keyboard rating: Up/Down now step the rating; digits set it.
            photo = (getattr(self._fullscreen, "_current_photo", None) if in_fullscreen
                     else getattr(self._detail_panel, "_current_photo", None))
            if photo and not in_fullscreen and self._apply_batch_rating(photo, key=key):
                # 勾选了多张：整个勾选集一起改（见 _apply_batch_rating）
                # Several photos checked: the whole selection changes
                pass
            elif photo:
                new_rating = _rating_key_action(key, photo.get("rating"))
                if new_rating is not None:
                    self._on_rating_changed(photo, new_rating)
                    if in_fullscreen:
                        self._fullscreen.update_rating_display(photo)
                    else:
                        self._detail_panel.show_photo(photo)
        elif key == Qt.Key_Tab:
            # Tab: 开关右侧详情面板；隐藏期间全屏翻页不解码面板图片，重新显示时补刷一次
            # Tab toggles the panel; refresh its image on re-show (skipped while hidden)
            show = not self._detail_panel.isVisible()
            self._detail_panel.setVisible(show)
            if show:
                self._detail_panel._refresh_image()
        elif key == Qt.Key_Plus or key == Qt.Key_Equal:
            self._size_slider.setValue(min(300, self._size_slider.value() + 20))
        elif key == Qt.Key_Minus:
            self._size_slider.setValue(max(80, self._size_slider.value() - 20))
        elif key == Qt.Key_Escape:
            current_page = self._stack.currentIndex()
            if current_page == 1:
                self._exit_fullscreen()
            elif current_page == 2:
                self._exit_comparison()
            else:
                # grid 模式：有多选时先清选，否则关闭窗口
                if self._thumb_grid.get_multi_selected_photos():
                    self._thumb_grid.clear_multi_select()
                else:
                    self.close()
        elif key == Qt.Key_C:
            if not in_fullscreen and self._stack.currentIndex() == 0:
                photos = self._thumb_grid.get_multi_selected_photos()
                if len(photos) >= 2:
                    self._enter_comparison()
        elif key == Qt.Key_F:
            if in_fullscreen:
                self._fullscreen.toggle_focus()
            else:
                self._detail_panel._switch_view(not self._detail_panel._use_crop_view)
        elif key == Qt.Key_A and (event.modifiers() & Qt.ControlModifier):
            if not in_fullscreen and self._stack.currentIndex() != 2:
                self._thumb_grid.select_all()
        elif is_permanent_delete_shortcut(event):
            # 永久删除:macOS ⌘⌥⌫(同访达「立即删除」)/ Windows Shift+Delete,总会先确认
            # Permanent delete: Cmd+Opt+Backspace / Shift+Delete; always confirmed
            self._delete_selected_photos(permanent=True)
        elif key == Qt.Key_Delete or (key == Qt.Key_Backspace and (event.modifiers() & Qt.ControlModifier)):
            # Delete 键（Windows 用户的习惯，#129）与 macOS 的 Command+Backspace
            # （Qt 在 macOS 上把 Command 映射为 ControlModifier）都删除选中照片。
            # Delete (Windows habit, #129) and Cmd/Ctrl+Backspace both delete.
            self._delete_selected_photos()
        else:
            super().keyPressEvent(event)

    # ------------------------------------------------------------------
    #  工具方法
    # ------------------------------------------------------------------

    def _update_status(self, total: int, filtered: int):
        t = self.i18n.t("browser.total_photos").format(total=total)
        f = self.i18n.t("browser.filtered_photos").format(count=filtered)
        self._status_bar.showMessage(f"{t}  |  {f}")

    def _show_no_db_hint(self, directory: str):
        QMessageBox.information(
            self,
            self.i18n.t("browser.no_db"),
            f"{directory}\n\n{self.i18n.t('browser.no_db_hint')}"
        )

    # ------------------------------------------------------------------
    #  窗口关闭
    # ------------------------------------------------------------------

    def closeEvent(self, event):
        self.cleanup()
        self.closed.emit()
        super().closeEvent(event)

    def cleanup(self):
        """释放线程和 DB 连接。"""
        # 关窗时让后台删除停在当前批之后(一批最多约 1 秒),避免关窗后还在动文件
        # Stop a running delete after its current batch before tearing down
        if self._delete_cancel is not None:
            self._delete_cancel.set()
            thread = self._delete_thread
            if thread is not None:
                thread.join(timeout=10)
            # 排队中的收尾槽要等 DB 关掉之后才跑,这里先把已进回收站的照片从 DB 删掉
            # The queued finish slot would run after the DB closes; drop trashed rows now
            pending = self._delete_pending
            outcome = self._delete_result_box.get("outcome")
            if pending is not None and outcome is not None and self._db:
                for photo, ok in zip(pending[0], outcome):
                    if ok:
                        self._db.delete_photo(_photo_db_key(photo))
            self._delete_pending = None
        # 关窗时取消正在进行的复制，并等当前块写完、临时文件清掉再继续
        # Cancel a running copy and wait briefly so its temp file gets removed
        if self._copy_cancel is not None:
            self._copy_cancel.set()
            thread = self._copy_thread
            if thread is not None:
                thread.join(timeout=5)
        importer = self._apple_photos_importer
        if importer is not None:
            try:
                importer.shutdown()
            except Exception:
                pass
            self._apple_photos_importer = None
        try:
            self._thumb_grid.cleanup()
        except Exception:
            pass
        try:
            self._fullscreen.cleanup()
        except Exception:
            pass
        try:
            self._comparison.cleanup()
        except Exception:
            pass
        try:
            self._detail_panel.cleanup()
        except Exception:
            pass
        if self._db:
            try:
                self._db.close()
            except Exception:
                pass
            self._db = None


# ============================================================
#  ResultsBrowserWidget — 嵌入式浏览器（供主窗口 QStackedWidget 使用）
# ============================================================
