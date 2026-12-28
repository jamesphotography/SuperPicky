#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SuperPicky V3.2 - 高级配置管理
用于管理所有可配置的硬编码参数
"""

import contextlib
import copy
import json
import os
import shutil
import time
from pathlib import Path
import sys
from typing import Dict, Iterator, List, Optional
from tools.i18n import t as _t
from core.rating_quota import FOCUS_ARBITRATION_SHARPNESS as _V2_FOCUS_ARB_DEFAULT
from core.rating_quota import W_TOPIQ as _V2_AES_WEIGHT_DEFAULT
from config import get_app_config_dir, get_lazy_registry


# 主窗口关闭按钮的合法取值（#123），设置页下拉框的选项与之一一对应
# Valid close-button actions (#123); the settings combo mirrors these
CLOSE_ACTIONS = ("ask", "tray", "quit")



class AdvancedConfig:
    """高级配置类 - 管理所有硬编码参数"""

    # 默认配置
    DEFAULT_CONFIG = {
        # 评分阈值（影响0星判定）
        "min_confidence": 0.5,      # AI置信度最低阈值 (0.3-0.7) - 低于此值判定为0星
        "min_sharpness": 100,       # 锐度最低阈值 - 低于此值判定为0星（头部区域锐度）
        "min_nima": 3.5,            # NIMA美学最低阈值 (3.0-5.0) - 低于此值判定为0星
        # V3.2: 移除 max_brisque（不再使用 BRISQUE 评估）

        # 精选设置
        "picked_top_percentage": 25, # 精选旗标Top百分比 (10-50) - 3星照片中美学+锐度双排名在此百分比内的设为精选
        
        # 曝光检测设置 V3.8
        "exposure_threshold": 0.10,  # 曝光阈值 (0.05-0.20) - 过曝/欠曝像素占比超过此值将降级一星
        
        # 连拍检测设置 V4.0.4
        "burst_fps": 10,  # 连拍速度 (4-20张/秒) - 拍摄速度快于此值视为连拍
        "burst_min_count": 4,         # 连拍最少张数 (3-10) - 至少此数量连续照片才算连拍组
        
        # 鸟种识别设置 V4.2
        "birdid_confidence": 50,      # 识别置信度阈值 (30-95) - 低于此值不写入EXIF

        # 输出设置
        "save_csv": True,           # 是否保存CSV报告
        "log_level": "detailed",    # 日志详细程度: "simple" | "detailed"

        # 语言设置（后续实现）
        "language": None,           # zh_CN | zh_TW | en_US | None (Auto)
        
        # V4.3: 摄影水平预设 (Skill Level Presets)
        "skill_level": "intermediate",  # 摄影水平: "beginner" | "intermediate" | "master" | "custom"
        "is_first_run": True,           # 是否首次运行
        "custom_sharpness": 380,        # 自选模式下的锐度阈值
        "custom_aesthetics": 4.8,       # 自选模式下的美学阈值

        # V4.6: 评星 V2(批内相对+配额) / Rating V2 (batch-relative + quota)
        "rating_algorithm": "v2",       # "v1"(绝对阈值,回滚用) | "v2"(批内相对+配额)
        # 自选档的起点取「大师」标准(3★20/2★30),用户可自行往宽调
        # Custom mode starts from the strictest preset (master); users loosen from there.
        "custom_quota3": 20,            # 自选模式下的 3★ 配额百分比 (5-50)
        "custom_quota2": 30,            # 自选模式下的 2★ 配额百分比 (5-60,且 3★+2★≤95)
        # V2 排名里美学分占多少(0-100%),其余归锐度;不属于档位
        # Aesthetics share of the V2 ranking (0-100%), the rest is sharpness; not part of a preset
        "v2_aesthetics_weight": round(_V2_AES_WEIGHT_DEFAULT * 100),

        # ARW 写入策略:
        #   sidecar: 只写 XMP 侧车，不修改 ARW（最安全，推荐）
        #   embedded: 直接写入 ARW
        #   inplace: 尝试 in-place 写入 ARW（可能失败）
        #   auto: 尝试 embedded/inplace，若检测到结构变化则回退 sidecar
        "arw_write_mode": "embedded",

        # 全局元数据写入模式（覆盖所有文件类型）:
        #   embedded: 默认行为（ARW 走 arw_write_mode，JPG 直写）
        #   sidecar:  所有文件统一写 .xmp 侧车，不修改原文件
        #   none:     跳过所有元数据写入，仅按评分整理目录
        "metadata_write_mode": "embedded",
        # #153 每个元数据字段单独开关，默认全开（升级后行为不变）。字段清单与界面
        # 顺序见 core/metadata_fields.py；关键字沿用下方的 birdid_write_keywords。
        # #153 per-field metadata output switches, all on by default. See
        # core/metadata_fields.py; keywords keep using birdid_write_keywords below.
        "metadata_write_rating": True,
        "metadata_write_pick": True,
        "metadata_write_label": True,
        "metadata_write_title": True,
        "metadata_write_caption": True,
        "metadata_write_sharpness": True,
        "metadata_write_aesthetic": True,
        "metadata_write_focus": True,
        "metadata_write_iucn": True,
        "metadata_write_rarity": True,
        "metadata_write_beauty": True,

        # 专有 RAW（NEF/CR2/CR3/ARW/RAF/ORF/RW2/PEF/3FR/IIQ，DNG 除外）是否也把
        # 元数据写进文件本体。**默认关闭**：这些格式默认只写 XMP 边车，不重写本体，
        # 快得多（~190ms/张 → ~10ms/张）也更安全。
        # 打开它是给「自家软件不读 XMP 边车」的用户留的出口（如尼康 NX Studio），
        # 代价是每张多约 0.2 秒，且写入前会整份复制一次做结构校验——存储卡与
        # ExFAT 外置盘上这次复制是真实全量拷贝，会更慢。
        # Opt-in: also write metadata into proprietary RAW bodies. Off by default
        # because sidecars are much faster and never touch the original; turn it
        # on when your camera maker's software does not read XMP sidecars.
        "raw_embed_metadata": False,
        
        # 临时文件管理 V4.1
        "keep_temp_files": True,        # 保留临时预览图片（统一控制 tmp JPG + debug crops）
        # 只用 CPU，不用显卡（老显卡 / 驱动不稳时打开）。上次用显卡时异常退出会自动打开，
        # 见 core/gpu_guard.py。
        # CPU only, for old or unstable GPUs; core/gpu_guard.py turns it on after a crash.
        "cpu_only": False,
        "completion_sound_enabled": True,  # 处理完成提示音 / Completion sound after processing

        # 鸟种英文名显示格式 V4.x (AviList mapping)
        #   "default"    = species-DB original names
        #   "avilist"    = AviList v2025 English names
        #   "clements"   = Clements / eBird v2024 English names
        #   "birdlife"   = BirdLife v9 English names
        #   "scientific" = Scientific name only
        "name_format": "default",

        # V4.2.7 / V4.3 Phase 4: 分目录布局策略
        # "rating-first"           — 3星_优选/白胸鸲鹟/photo.NEF
        # "species-first" (默认)   — 白胸鸲鹟/3星_优选/photo.NEF
        # 1星/0星/-1星 永远聚到「其他鸟类」分支，与本设置无关
        # V4.3 Phase 4: 默认改为 species-first，让视频和照片共享鸟种目录
        "folder_layout": "species-first",
        "burst_group_folders": True,  # 连拍归入 burst_NNN 子目录(关=按星级/鸟种常规归档,Paul P1)

        # #123: 点主窗口关闭按钮时的行为。"ask"=首次关窗时询问并记住选择；
        # "tray"=隐藏到托盘继续驻留（Lightroom 插件可用）；"quit"=完全退出。
        # #123: what the main window's close button does. "ask" = ask on first
        # close and remember; "tray" = hide to tray (Lightroom plugin keeps
        # working); "quit" = exit the app.
        "close_action": "ask",

        # #126: 处理哪些文件格式。"all"=全部；"selected"=只处理 format_filter_groups
        # 里勾选的分组（分组定义见 core/format_filter.py）。与 RAW 同名的 JPG 跟随 RAW。
        # #126: which file formats to process. "all" = everything; "selected" =
        # only the checked groups (see core/format_filter.py). A JPG paired
        # with a RAW follows that RAW.
        "format_filter_mode": "all",
        "format_filter_groups": None,   # None = 默认勾选（除单独的 JPEG 外全部）/ defaults

        # V4.6: 无鸟补救扫描 (spec: docs/specs/2026-07-14-no-bird-rescue-scan-design.md)
        # V4.6: No-bird rescue scan
        "rescue_scan_enabled": True,   # 判无鸟/低置信度时触发 1024px 重扫 + 识鸟守门
        "rescue_birdid_gate": 10,      # 弱候选的识鸟确认门槛 (0-100, top1 置信度百分比)
        # V2 评星「脱焦判定」锐度线：EXIF 对焦判差但头部锐度达此线则升为合焦 (300-800, 步长 10)
        # V2 focus-arbitration sharpness line (300-800, step 10); default from rating_quota
        "v2_focus_arbitration_sharpness": _V2_FOCUS_ARB_DEFAULT,

        # V4.6: 匿名使用统计 (spec: docs/specs/2026-08-21-usage-analytics-design.md)
        # 默认开启、设置中心可关；上报内容为版本/系统/架构/语言与按日轮换的
        # 匿名 ID，不含任何照片、路径或个人信息。
        # V4.6: Anonymous usage stats — opt-out, no photo/path/personal data.
        "telemetry_enabled": True,

        # 外部编辑应用（右键菜单 "用 X 打开"）
        # 每项格式：{"name": "显示名称", "path": "/Applications/...app"}
        "external_apps": [],

        # 浏览器排序偏好（用户上次选择）
        # 可选值: "rarity_desc" | "filename" | "sharpness_desc" | "aesthetic_desc"
        "browser_sort": "rarity_desc",

        # 浏览器「复制到文件夹」上次选择的目标文件夹（空 = 用户主目录）
        # Last destination of the browser's "Copy to Folder" (empty = home folder)
        "browser_copy_dir": "",

        # 为 0 星/无鸟照片补充详情面板元数据。关闭后保留早期退出以提升速度。
        # Populate detail-panel metadata for 0-star/no-bird photos. Disable to keep faster early exits.
        "detail_metadata_for_rejected": False,

        # 浏览器删除确认弹窗（首次弹窗后可勾选「不再确认」关闭）
        "delete_confirm": True,

        # 更新提醒控制
        "ignored_update_version": None,  # 跳过提醒的版本号，如 "4.3.0"
        "include_prerelease": False,      # 是否接收 Beta/RC 更新提醒
        "auto_check_updates": False,       # 启动时自动检查更新（含补丁）

        # V4.3+: 轻量底包首启初始化状态
        "initialization_completed": False,
        "initialization_manifest_version": "v1",
        "initialization_in_progress": False,
        "last_init_exit_reason": "none",
        "last_init_mode": "none",

        # V4.3+: 运行时选择与能力探测
        "selected_runtime_variant": "auto",   # auto | cpu | cuda | mac
        "detected_cuda_capable": False,
        "runtime_install_location_preference": None,  # None | default | install
        "resolved_runtime_dir": None,

        # V4.3+: 首启启用的功能集与资源记录
        "enabled_feature_set": [
            "core_detection",
            "quality",
            "keypoint",
            "flight",
            "birdid",
        ],
        "downloaded_resources": {},
        "resolved_source_map": {},
        "last_init_error": None,

        # 主界面复选框状态
        "flight_check": False,   # 飞鸟检测默认关闭（开启后速度较慢，用户可手动开启）
        "burst_check": False,    # 连拍检测默认关闭（开启后速度较慢，用户可手动开启）
        "exposure_check": False, # 曝光检测默认关闭

        # 最近选鸟目录历史（最多保留 10 个，按最近使用时间倒序）
        "recent_directories": [],

        # 最近多目录选鸟组（每组 >=2 个目录，最多 10 组，最新在前）
        # Recent multi-folder groups (each >=2 dirs, max 10, newest first)
        "recent_directory_groups": [],

        # 实验室开关（默认关闭，恢复默认时同样关闭）
        # Labs switches (off by default; also turned off by restore-defaults)
        "lab_report_export": False,
        "lab_ebird_export": False,
        "lab_multi_folder": False,
        "lab_incremental_cull": False,

        # 主窗口位置和最大化状态。普通几何与最大化状态分开存储，便于跨屏幕校验。
        # Main-window placement and maximized state. Normal geometry is stored
        # separately from maximized state so it can be validated across monitors.
        "main_window_geometry": None,
        "main_window_maximized": False,

        # V4.3 Phase 1: 视频分析配置 / Video analysis config
        # video_max_frames        : 单视频抽帧总数上限（处理时间与视频时长解耦）
        #                           范围 30-240，默认 60（macOS MPS 下 ~15-25s/视频）
        # video_yolo_threshold    : YOLO 鸟类检测置信度阈值 (0.3-0.9)
        # video_min_segment_frames: 时间段最少帧数（过滤误检），默认 2 帧
        "video_max_frames": 60,
        "video_yolo_threshold": 0.5,
        "video_min_segment_frames": 2,

        # V4.3 Phase 4: 主流程视频集成 / Main-flow video integration
        # video_auto_process_in_main : 选鸟时是否自动分析视频（默认关——大多数用户不拍视频，
        #                              设置中心「实验室」页开启；首页已无视频开关 /
        #                              off by default; enabled only on the Labs page, no home-panel switch）
        # video_species_mode         : 默认识别模式 instant/fast/full（默认 instant 极速）
        # video_enable_species_id    : 是否启用鸟种识别（默认开）
        # video_enable_flight        : 是否启用飞行检测（默认开）
        "video_auto_process_in_main": False,
        "video_species_mode": "instant",
        "video_enable_species_id": True,
        "video_enable_flight": True,

        # V4.4: 识鸟设置统一进 advanced_config(原 birdid_dock_settings.json)
        "birdid_auto_identify": False,
        "birdid_write_keywords": True,  # 识别后写鸟名到 XMP-dc:Subject(LR 关键字,Paul P1-1)
        "birdid_use_geo_filter": True,
        "birdid_country_code": None,
        "birdid_selected_country": "自动检测 (GPS)",
        "birdid_region_code": None,
        "birdid_selected_region": "整个国家",
        "birdid_dock_settings_migrated": False,
        # #143 识鸟国家下拉的「常用国家」；None = 从没调整过、跟随默认 11 国（见 core/country_shortlist.py）
        # #143 Bird-ID country shortlist; None = never edited, follow the defaults
        "birdid_country_shortlist": None,

        # 纠错样本提交：首次是否已弹过「自愿说明」/ Correction submission first-run consent
        "correction_consent_shown": False,

        # 「查看结果」时 Birdsville 未安装 / 太旧的下载提示，用户勾了「不再提示」后为 True
        # True once the user ticks "Don't ask again" on the Birdsville download prompt
        "birdsville_prompt_dismissed": False,
    }

    def __init__(self, config_file: Optional[str] = None) -> None:
        """
        初始化配置并从磁盘载入。

        参数 / Parameters:
            config_file: 配置文件路径；None 时使用用户配置目录下的
                advanced_config.json。测试应显式传入临时路径，避免读写用户的
                真实设置。/ Config file path; tests should inject a temp path
                so the user's real settings are never touched.
        """
        # 如果没有指定配置文件路径，使用用户目录
        if config_file is None:
            config_dir = get_app_config_dir()
            config_dir.mkdir(parents=True, exist_ok=True)
            self.config_file = str(config_dir / "advanced_config.json")
        else:
            self.config_file = config_file

        self.config = self.DEFAULT_CONFIG.copy()
        self.load()

    def load(self) -> None:
        """
        从文件加载配置，缺失的键以 DEFAULT_CONFIG 补齐。

        文件不存在或解析失败时回退到默认配置，不抛异常——配置损坏不应导致
        应用无法启动。/ Falls back to defaults when the file is missing or
        unparsable; a corrupt config must never block startup.
        """
        if os.path.exists(self.config_file):
            try:
                with open(self.config_file, 'r', encoding='utf-8') as f:
                    loaded_config = json.load(f)
                    # 合并配置（保留默认值中有但加载配置中没有的项）
                    self.config.update(loaded_config)
                    # 旧键 birdid_use_ebird 一次性迁移到 birdid_use_geo_filter。
                    # 判断必须基于磁盘上的 loaded_config：self.config 已合并
                    # DEFAULT_CONFIG，新键在其中恒存在，用它判断会让迁移永不触发，
                    # 老用户关闭过的开关会被静默重置为默认 True。
                    # One-time migration from the legacy birdid_use_ebird key.
                    # The check must use loaded_config: self.config has already
                    # merged DEFAULT_CONFIG, so the new key always exists there
                    # and would make this migration dead code, silently resetting
                    # the switch for users who had turned it off.
                    if (
                        "birdid_use_geo_filter" not in loaded_config
                        and "birdid_use_ebird" in loaded_config
                    ):
                        self.config["birdid_use_geo_filter"] = bool(
                            loaded_config["birdid_use_ebird"]
                        )
                    self.config.pop("birdid_use_ebird", None)
                    # 4.6.4 RC 的识鸟模型选择（对比/BirdTrace/OSEA）已随 OSEA 删除下线：
                    # 只剩 BirdTrace，旧值没有意义，丢掉，免得残留配置让人误以为还能切换。
                    # The 4.6.4 RC bird-ID engine choice went away with OSEA; only BirdTrace
                    # remains, so drop the stale value rather than leave a dead setting behind.
                    self.config.pop("birdid_engine", None)
                    # #143：老用户正在用的国家若不在默认常用国家里（从「更多国家」选的），
                    # 加进常用国家，免得下拉里找不到（判断同样基于磁盘上的 loaded_config）。
                    # 开发版曾用过的 birdid_recent_countries 并进来后丢掉。
                    # #143: keep an upgrading user's current non-default country in
                    # the shortlist; fold in the dev-only birdid_recent_countries.
                    if "birdid_country_shortlist" not in loaded_config:
                        from core.country_shortlist import add_country, effective_shortlist, system_country_code
                        picks = [loaded_config.get("birdid_country_code"),
                                 *(loaded_config.get("birdid_recent_countries") or [])]
                        base = effective_shortlist(None, system_country_code())
                        shortlist = base
                        for code in reversed(picks):
                            shortlist = add_country(shortlist, code)
                        self.config["birdid_country_shortlist"] = None if shortlist == base else shortlist
                    self.config.pop("birdid_recent_countries", None)
                print(f"✅ Advanced config loaded: {self.config_file}")
            except Exception as e:
                print(_t("logs.config_load_failed", e=e))

    def save(self) -> bool:
        """
        将当前配置写回文件（UTF-8，ensure_ascii=False 以保留中文原文）。

        写入失败仅记录日志，不抛异常。/ Write failures are logged, not raised.

        返回 / Returns:
            bool: 写入成功为 True / True when written.
        """
        if getattr(self, "_saves_held", 0) > 0:
            # hold_saves() 期间不写盘，由调用方在全部改完后统一保存
            # Inside hold_saves(): the caller saves once when everything is applied.
            return True
        try:
            text = json.dumps(self.config, indent=2, ensure_ascii=False)
            # 先写同目录临时文件再整体替换：写到一半崩溃或断电时，原文件仍完整。
            # Write a temp file in the same folder, then replace: a crash or power
            # loss mid-write never leaves a truncated config behind.
            tmp_path = f"{self.config_file}.tmp-{os.getpid()}"
            with open(tmp_path, 'w', encoding='utf-8') as f:
                f.write(text)
                f.flush()
                os.fsync(f.fileno())
            try:
                os.replace(tmp_path, self.config_file)
            except PermissionError:
                # Windows 上目标文件正被别的进程打开时替换会被拒：退回直接覆盖写
                # On Windows, replacing a file another process holds open is refused:
                # fall back to overwriting it in place.
                os.remove(tmp_path)
                with open(self.config_file, 'w', encoding='utf-8') as f:
                    f.write(text)
            print(_t("logs.config_saved", path=self.config_file))
            return True
        except Exception as e:
            print(_t("logs.config_save_failed", e=e))
            return False

    def reload(self) -> bool:
        """
        丢弃内存里的设置，换成磁盘上的最新内容（对象本身不变，各处持有的引用继续有效）。

        常驻引擎每次任务前调用：设置由另一个进程（`config set`）写盘，不重读就会一直用
        启动时的旧值；同时清掉上一次任务只改内存的命令行覆盖。文件损坏或读不出时保留
        当前设置，不退回默认值。

        返回:
        bool: 已换成磁盘内容为 True；文件读不出、保留原设置为 False

        Replace the in-memory settings with what is on disk, keeping this object. The
        resident engine calls it before every job: settings are written by another
        process (`config set`), and command-line overrides of the previous job only
        live in memory. An unreadable file keeps the current settings.

        Return:
        bool: True when reloaded, False when the file could not be read
        """
        if os.path.exists(self.config_file):
            try:
                with open(self.config_file, 'r', encoding='utf-8') as f:
                    if not isinstance(json.load(f), dict):
                        raise ValueError("not a JSON object")
            except (OSError, ValueError) as e:
                print(_t("logs.config_load_failed", e=e))
                return False
        self.config = AdvancedConfig(config_file=self.config_file).config
        return True

    @contextlib.contextmanager
    def hold_saves(self) -> Iterator[None]:
        """
        在 with 块内暂停写盘：块内所有 setter 自带的 save() 都不落盘。

        用于「一次改多项、要么全生效要么全不生效」的场景（命令行 `config set`）：
        有些 setter 会自己调用 save()，不暂停的话改到一半出错时，前面几项已经写进
        文件。块结束后**不会**自动保存，由调用方确认无误后再调用 save()。
        可以嵌套。

        Suspend saving inside the with-block: setters that call save() write
        nothing. Used by `config set` so a batch of edits is all-or-nothing.
        Nothing is saved on exit; the caller calls save() when the batch is
        good. Nestable.
        """
        self._saves_held = getattr(self, "_saves_held", 0) + 1
        try:
            yield
        finally:
            self._saves_held -= 1

    # 「恢复默认设置」时保留的字段：它们不是用户偏好，而是运行状态、一次性标记或
    # 个人选择（用户 2026-11-07 拍板）。新增此类字段时**必须**加进来，否则恢复默认会：
    #   - 清掉初始化 / 运行库状态 → 程序以为没初始化，Windows 上可能重新下载 CUDA 运行库；
    #   - 把 birdid_dock_settings_migrated 置回 False → 下次启动从旧 json 把旧识鸟设置导回来；
    #   - 把一次性提示标记置回 → 欢迎引导、各种首次提示重新弹出。
    # Fields kept by "Restore defaults": runtime state, one-time flags and personal
    # choices rather than preferences. New fields of that kind MUST be added here,
    # or a restore would re-run initialization (possibly re-downloading the CUDA
    # runtime on Windows), re-import legacy Bird ID settings, or re-show one-time prompts.
    PRESERVE_ON_RESET = frozenset({
        # 个人选择 / personal choices
        "language", "telemetry_enabled",
        # 一次性标记与迁移标记 / one-time and migration flags
        "is_first_run", "correction_consent_shown", "birdsville_prompt_dismissed",
        "birdid_dock_settings_migrated",
        # 安装初始化与运行库状态 / installation and runtime state
        "initialization_completed", "initialization_manifest_version",
        "initialization_in_progress", "last_init_exit_reason", "last_init_mode",
        "selected_runtime_variant", "detected_cuda_capable",
        "runtime_install_location_preference", "resolved_runtime_dir",
        "enabled_feature_set", "downloaded_resources", "resolved_source_map",
        "last_init_error",
        # 更新检查状态 / update-check state
        "ignored_update_version", "include_prerelease", "auto_check_updates",
        # 使用记录与窗口状态 / history and window state
        "recent_directories", "recent_directory_groups", "main_window_geometry", "main_window_maximized",
        "browser_copy_dir",
        # 用户手动整理的常用国家/地区列表：与「最近打开的目录」同属个人整理的内容，
        # 恢复默认时清掉会让用户重新挑一遍。
        # The user's hand-curated country/region shortlist; like recent folders,
        # it is personal curation that Restore Defaults should not wipe.
        "birdid_country_shortlist",
    })

    def reset_to_default(self, keep_preserved: bool = True) -> None:
        """
        重置为默认配置（仅改内存，需调用 save() 才落盘）。

        用深拷贝：浅拷贝会让列表 / 字典类默认值与当前配置共用同一对象，之后改设置
        会把 DEFAULT_CONFIG 本身改掉。

        Reset to defaults in memory only; call save() to persist. Deep-copies
        so list/dict defaults are never shared with (and mutated through) the
        live config.

        参数 / Parameters:
            keep_preserved (bool): 是否保留 PRESERVE_ON_RESET 中的字段
                / keep the PRESERVE_ON_RESET fields.
        """
        fresh = copy.deepcopy(self.DEFAULT_CONFIG)
        if keep_preserved:
            for key in self.PRESERVE_ON_RESET:
                if key in self.config:
                    fresh[key] = copy.deepcopy(self.config[key])
        self.config = fresh

    def backup_config_file(self) -> Optional[str]:
        """
        把当前配置文件另存为同目录下的 advanced_config.json.bak-<时间>。

        Copy the config file to advanced_config.json.bak-<timestamp> beside it.

        返回 / Returns:
            Optional[str]: 备份路径；配置文件不存在时为 None
            / backup path, or None when there is no config file yet.

        异常 / Raises:
            OSError: 复制失败 / when the copy fails.
        """
        if not os.path.isfile(self.config_file):
            return None
        stamp = time.strftime("%Y%m%d-%H%M%S")
        backup = f"{self.config_file}.bak-{stamp}"
        n = 1
        while os.path.exists(backup):           # 同一秒内多次恢复 / several in one second
            backup = f"{self.config_file}.bak-{stamp}-{n}"
            n += 1
        shutil.copy2(self.config_file, backup)
        return backup

    def restore_defaults(self) -> Optional[str]:
        """
        「恢复默认设置」：先备份当前配置文件，再恢复默认（保留 PRESERVE_ON_RESET）并保存。

        备份失败就不恢复；写盘失败则内存也还原——失败时什么都不改，用户的设置
        不会在没有备份、或只恢复了一半的情况下丢失。

        "Restore defaults": back up the config file, reset (keeping
        PRESERVE_ON_RESET) and save. A failed backup changes nothing; a failed
        save restores the in-memory config as well.

        返回 / Returns:
            Optional[str]: 备份文件路径（之前没有配置文件时为 None）
            / the backup path (None when there was no file yet).

        异常 / Raises:
            OSError: 备份或保存失败 / backup or save failed.
        """
        backup = self.backup_config_file()
        previous = copy.deepcopy(self.config)
        self.reset_to_default(keep_preserved=True)
        if not self.save():
            # 写盘失败:内存也还原,免得之后别处一次 save() 把半截恢复写进文件
            # Save failed: restore memory too, so a later save() cannot persist it
            self.config = previous
            raise OSError(f"failed to save {self.config_file}")
        return backup

    # Getter方法
    @property
    def min_confidence(self) -> float:
        """返回AI置信度最低阈值 - 低于此值判定为0星。"""
        return self.config["min_confidence"]

    @property
    def min_sharpness(self) -> int:
        """返回锐度最低阈值 - 低于此值判定为0星（头部区域锐度）。"""
        return self.config["min_sharpness"]

    @property
    def min_nima(self) -> float:
        """返回NIMA美学最低阈值 - 低于此值判定为0星。"""
        return self.config["min_nima"]

    # V3.2: 移除 max_brisque 属性

    @property
    def rating_algorithm(self) -> str:
        """评星算法: "v2"=批内相对+配额(默认) | "v1"=绝对阈值(回滚开关)"""
        value = self.config.get("rating_algorithm", "v2")
        return value if value in ("v1", "v2") else "v2"

    def set_rating_algorithm(self, value: str) -> None:
        """设置评星算法：v2=批内相对+配额（默认），v1=绝对阈值（回滚用）；其他值忽略。"""
        self.config["rating_algorithm"] = value if value in ("v1", "v2") else "v2"
        self.save()

    @property
    def custom_quota3(self) -> float:
        """自选模式下的 3★ 配额百分比 (clamp 5-50,与 UI 滑块范围一致)"""
        return float(self.config.get("custom_quota3", 20))

    def set_custom_quota3(self, value: float) -> None:
        """设置自选模式下的 3★ 配额百分比，取值范围 5–50（超出即截断）。"""
        self.config["custom_quota3"] = max(5, min(50, int(value)))
        self.save()

    @property
    def custom_quota2(self) -> float:
        """自选模式下的 2★ 配额百分比 (clamp 5-60,与 QuotaBar 2★ 段宽范围一致)。

        1★ 为算术余量 (100 − 3★ − 2★),不单独存储;3★+2★≤95 的联合约束由
        QuotaBar 拖动时保证(保留 1★ 最小 5%)。

        Custom-mode 2-star quota percentage (clamp 5-60, matching the QuotaBar
        2-star segment range). 1★ is the remainder (100 − 3★ − 2★) and is not
        stored; the joint 3★+2★≤95 constraint is enforced by QuotaBar on drag.
        """
        return float(self.config.get("custom_quota2", 30))

    def set_custom_quota2(self, value: float) -> None:
        """设置自选模式下的 2★ 配额百分比，取值范围 5–60（超出即截断；3★+2★ 应 ≤95）。"""
        self.config["custom_quota2"] = max(5, min(60, int(value)))
        self.save()

    @property
    def v2_aesthetics_weight(self) -> int:
        """
        V2 排名里美学分的占比 (0-100%),其余归锐度。
        读取时钳制;手改配置文件的无效值回退默认值。

        返回:
        int: 百分比

        Aesthetics share of the V2 ranking in percent (0-100), the rest is
        sharpness. Clamped on read; an invalid hand-edited value falls back to
        the default.
        """
        default = self.DEFAULT_CONFIG["v2_aesthetics_weight"]
        try:
            value = round(float(self.config.get("v2_aesthetics_weight", default)))
        except (TypeError, ValueError, OverflowError):  # 含 NaN / inf
            return default
        return max(0, min(100, value))

    def set_v2_aesthetics_weight(self, value: float) -> None:
        """
        设置 V2 排名里美学分的占比，取值范围 0–100（超出即截断）。

        参数:
        value (float): 百分比

        Set the aesthetics share of the V2 ranking in percent, clamped to 0-100.
        """
        self.config["v2_aesthetics_weight"] = max(0, min(100, int(value)))
        self.save()

    @property
    def picked_top_percentage(self) -> int:
        """返回精选旗标Top百分比 - 3星照片中美学+锐度双排名在此百分比内的设为精选。"""
        return self.config["picked_top_percentage"]
    
    @property
    def exposure_threshold(self) -> float:
        """返回曝光阈值 - 过曝/欠曝像素占比超过此值将降级一星。"""
        return self.config.get("exposure_threshold", 0.10)
    
    @property
    def burst_fps(self) -> int:
        """连拍速度 (4-20张/秒)"""
        return self.config.get("burst_fps", 10)
    
    @property
    def burst_time_threshold(self) -> int:
        """返回连拍时间阈值（毫秒），由 burst_fps 换算：1000 / FPS。"""
        fps = self.burst_fps
        return int(1000 / fps)  # 10 FPS = 100ms
    
    @property
    def burst_min_count(self) -> int:
        """返回连拍最少张数 - 至少此数量连续照片才算连拍组。"""
        return self.config.get("burst_min_count", 4)
    
    @property
    def birdid_confidence(self) -> int:
        """返回识别置信度阈值 - 低于此值不写入EXIF。"""
        return self.config.get("birdid_confidence", 50)

    @property
    def save_csv(self) -> bool:
        """返回是否保存CSV报告。"""
        return self.config["save_csv"]

    @property
    def log_level(self) -> str:
        """返回日志详细程度: "simple" | "detailed"。"""
        return self.config["log_level"]

    @property
    def language(self) -> Optional[str]:
        """返回 zh_CN | zh_TW | en_US | None (Auto)。"""
        return self.config["language"]

    @property
    def correction_consent_shown(self) -> bool:
        """纠错样本提交的首次自愿说明是否已展示过。"""
        return bool(self.config.get("correction_consent_shown", False))

    @property
    def birdsville_prompt_dismissed(self) -> bool:
        """
        用户是否已勾选「不再提示」下载 Birdsville（勾选后「查看结果」直接走旧方式）。
        Whether the user ticked "Don't ask again" on the Birdsville download prompt.
        """
        return bool(self.config.get("birdsville_prompt_dismissed", False))

    @property
    def v2_focus_arbitration_sharpness(self) -> float:
        """
        V2 脱焦判定锐度线 (300-800)。
        V2 focus-arbitration sharpness line (300-800).
        读取时钳制；手改配置文件的非数值回退默认值。
        Clamped on read; a non-numeric hand-edited value falls back to the default.
        """
        try:
            value = float(self.config.get("v2_focus_arbitration_sharpness", _V2_FOCUS_ARB_DEFAULT))
        except (TypeError, ValueError):
            return float(_V2_FOCUS_ARB_DEFAULT)
        if value != value:  # NaN 守卫 / NaN guard
            return float(_V2_FOCUS_ARB_DEFAULT)
        return max(300.0, min(800.0, value))

    @property
    def rescue_scan_enabled(self) -> bool:
        """无鸟补救扫描开关 / No-bird rescue scan toggle."""
        return self.config.get("rescue_scan_enabled", True)

    @property
    def rescue_birdid_gate(self) -> int:
        """补救识鸟确认门槛 (0-100) / Rescue BirdID gate percent (0-100)."""
        return self.config.get("rescue_birdid_gate", 10)

    # Setter方法
    def set_min_confidence(self, value: float) -> None:
        """设置AI置信度阈值 (0.3-0.7)"""
        self.config["min_confidence"] = max(0.3, min(0.7, float(value)))

    def set_min_sharpness(self, value: int) -> None:
        """设置锐度最低阈值 (100-600) - 头部区域锐度"""
        self.config["min_sharpness"] = max(100, min(600, int(value)))

    def set_min_nima(self, value: float) -> None:
        """设置美学最低阈值 (0.0-7.0)"""
        self.config["min_nima"] = max(0.0, min(7.0, float(value)))

    # V3.2: 移除 set_max_brisque 方法

    def set_picked_top_percentage(self, value: int) -> None:
        """设置精选旗标Top百分比 (10-50)"""
        self.config["picked_top_percentage"] = max(10, min(50, int(value)))
    
    def set_exposure_threshold(self, value: float) -> None:
        """设置曝光阈值 (0.05-0.20)"""
        self.config["exposure_threshold"] = max(0.05, min(0.20, float(value)))
    
    def set_burst_fps(self, value: int) -> None:
        """设置连拍速度 (4-20张/秒)"""
        self.config["burst_fps"] = max(4, min(20, int(value)))
    
    def set_burst_min_count(self, value: int) -> None:
        """设置连拍最少张数 (3-10)"""
        self.config["burst_min_count"] = max(3, min(10, int(value)))
    
    def set_birdid_confidence(self, value: int) -> None:
        """设置鸟种识别置信度阈值 (30-95)"""
        self.config["birdid_confidence"] = max(30, min(95, int(value)))

    def set_save_csv(self, value: bool) -> None:
        """设置是否保存CSV"""
        self.config["save_csv"] = bool(value)

    def set_correction_consent_shown(self, value: bool) -> None:
        """设置纠错样本提交首次说明已展示，并持久化。"""
        self.config["correction_consent_shown"] = bool(value)
        self.save()

    def set_birdsville_prompt_dismissed(self, value: bool) -> None:
        """
        记下用户对 Birdsville 下载提示的「不再提示」选择，并持久化。
        Record the "Don't ask again" choice for the Birdsville prompt and save.

        参数 / Parameters:
        value (bool): True 为不再提示 / True to stop asking.
        """
        self.config["birdsville_prompt_dismissed"] = bool(value)
        self.save()

    def set_v2_focus_arbitration_sharpness(self, value: float) -> None:
        """
        设置 V2 脱焦判定锐度线，钳制到 300-800（与 UI 控件范围一致）。

        参数:
        value (float): 锐度线

        Set the V2 focus-arbitration sharpness line, clamped to 300-800
        (matches the UI widget range).

        Parameters:
        value (float): sharpness line
        """
        self.config["v2_focus_arbitration_sharpness"] = max(300.0, min(800.0, float(value)))

    def set_rescue_scan_enabled(self, value: bool) -> None:
        """设置无鸟补救扫描开关 / Toggle the no-bird rescue scan."""
        self.config["rescue_scan_enabled"] = bool(value)

    def set_rescue_birdid_gate(self, value: int) -> None:
        """设置补救识鸟确认门槛 (0-100) / Rescue BirdID gate percent (0-100)."""
        self.config["rescue_birdid_gate"] = max(0, min(100, int(value)))

    def set_log_level(self, value: str) -> None:
        """设置日志详细程度"""
        if value in ["simple", "detailed"]:
            self.config["log_level"] = value

    def set_language(self, value: Optional[str]) -> None:
        """
        设置界面语言；None 表示跟随系统语言。不支持的值忽略。

        参数:
        value (str | None): zh_CN / zh_TW / en_US（兼容旧值 'en'），或 None（跟随系统）

        Set the UI language; None means follow the system language.
        Unsupported values are ignored.
        """
        if value is None:
            self.config["language"] = None
            return
        # 兼容性处理：如果传入 'en'，自动转换为 'en_US'
        if value == 'en':
            value = 'en_US'

        from tools.i18n import SUPPORTED_LANGUAGES
        if value in SUPPORTED_LANGUAGES:
            self.config["language"] = value

    # V4.3: 摄影水平预设 (Skill Level Presets)
    @property
    def skill_level(self) -> str:
        """返回摄影水平: "beginner" | "intermediate" | "master" | "custom"。"""
        return self.config.get("skill_level", "intermediate")
    
    @property
    def is_first_run(self) -> bool:
        """返回是否首次运行。"""
        return self.config.get("is_first_run", True)
    
    @property
    def custom_sharpness(self) -> int:
        """返回自选模式下的锐度阈值。"""
        return self.config.get("custom_sharpness", 380)
    
    @property
    def custom_aesthetics(self) -> float:
        """返回自选模式下的美学阈值。"""
        return self.config.get("custom_aesthetics", 4.8)

    @property
    def arw_write_mode(self) -> str:
        return self.config.get("arw_write_mode", "sidecar")

    def get_arw_write_mode_for_file(self, file_path: Optional[str] = None) -> str:
        """
        获取针对当前文件的 RAW 写入策略，跟随用户的「元数据写入方式」设置。

        专有 RAW（SIDECAR_RAW_EXTENSIONS，DNG 除外）：
        - 默认 → "sidecar"（只写 XMP 侧车，不动 RAW 本体）；
        - 勾选 `raw_embed_metadata` 后 → "auto"（写本体，但先复制、写副本、比对
          RAW 关键结构，一致才原子替换；结构变了回退侧车，原文件永不被写坏）；
        - 主设置选「写入边车」时，即便勾了开关也仍走侧车——那是更强的意思表示。

        2026-07 的性能优化让这里对专有 RAW **无条件**返回 "sidecar"，理由是不重写
        本体快得多（~190ms/张 → ~10ms/张）也更安全。取舍有数据支撑，问题是它没给
        用户留任何出口：尼康等厂商的软件并不读 XMP 侧车，对这些用户等于功能不存在
        （2026-09-23 用户反馈）。

        出口做成**独立开关**而不是复用 `metadata_write_mode`：后者的默认值就是
        "embedded"，直接让它对 RAW 生效等于把从未动过设置的用户全部改成写本体，
        静默撤销上述优化；而把默认值迁成 "sidecar" 又会误伤 JPEG 用户——embedded
        对 JPEG 一直是有效的。新开关默认关闭，升级后行为一字不变。

        走 "auto" 而不是直写 "embedded"/"inplace"：后两者没有结构校验，exiftool
        一旦写坏 RAW 结构，损伤直接落在原始文件上。

        Follow the user's metadata write mode. Proprietary RAW still defaults to
        the sidecar, but "embedded" now routes to the structure-verifying "auto"
        path (copy, write the copy, compare the RAW's key structure, replace
        only on a match) instead of being silently overridden.
        """
        from constants import SIDECAR_RAW_EXTENSIONS
        if file_path and Path(file_path).suffix.lower() in SIDECAR_RAW_EXTENSIONS:
            if self.get_metadata_write_mode() == "sidecar":
                return "sidecar"
            return "auto" if self.raw_embed_metadata else "sidecar"
        return self.config.get("arw_write_mode", "sidecar")

    def set_arw_write_mode(self, value: str) -> None:
        """设置 ARW 写入策略: sidecar | embedded | inplace | auto"""
        if value in ("sidecar", "embedded", "inplace", "auto"):
            self.config["arw_write_mode"] = value

    @property
    def raw_embed_metadata(self) -> bool:
        """
        专有 RAW 是否也写入文件本体（默认 False，只写 XMP 边车）。

        返回 / Returns:
        bool: True 表示把元数据写进 RAW 本体（经复制+结构校验+替换）。

        Whether proprietary RAW bodies also get the metadata written into them.
        """
        return bool(self.config.get("raw_embed_metadata", False))

    def set_raw_embed_metadata(self, value: bool) -> None:
        """
        设置「专有 RAW 也写入文件本体」。

        参数 / Parameters:
        value (bool): 是否开启 / Whether to enable body writes for RAW.

        返回 / Return:
        None

        Set the proprietary-RAW body-write opt-in.
        """
        self.config["raw_embed_metadata"] = bool(value)

    def metadata_field_enabled(self, field_id: str) -> bool:
        """
        某个元数据输出字段是否要写入照片（#153）。

        参数:
        field_id (str): core.metadata_fields 里的字段 id，如 "sharpness"

        返回:
        bool: 开着为 True；配置里缺这个键时按默认开处理

        异常:
        KeyError: field_id 不是已知字段

        Whether a metadata output field is written to photos (#153).

        Parameters:
        field_id (str): field id from core.metadata_fields, e.g. "sharpness"

        Return:
        bool: True when on; a missing config key counts as on (the default)

        Raises:
        KeyError: unknown field_id
        """
        from core.metadata_fields import FIELDS_BY_ID
        key = FIELDS_BY_ID[field_id].config_key
        return bool(self.config.get(key, True))

    def enabled_metadata_fields(self) -> frozenset:
        """
        返回所有开着的元数据输出字段 id。

        返回:
        frozenset: 开着的字段 id 集合

        Return the ids of all enabled metadata output fields.

        Return:
        frozenset: ids of the enabled fields
        """
        from core.metadata_fields import FIELD_IDS
        return frozenset(f for f in FIELD_IDS if self.metadata_field_enabled(f))

    def set_metadata_fields(self, values: Dict[str, bool]) -> None:
        """
        批量设置元数据输出字段开关，并保存一次。

        参数:
        values (Dict[str, bool]): 字段 id → 是否写入；未列出的字段保持原值

        异常:
        KeyError: 含未知字段 id

        Set several metadata output switches and save once.

        Parameters:
        values (Dict[str, bool]): field id -> write or not; unlisted fields keep
            their current value

        Raises:
        KeyError: an unknown field id
        """
        from core.metadata_fields import FIELDS_BY_ID
        for field_id, value in values.items():
            self.config[FIELDS_BY_ID[field_id].config_key] = bool(value)
        self.save()

    def get_metadata_write_mode(self) -> str:
        """获取全局元数据写入模式: embedded | sidecar | none"""
        return self.config.get("metadata_write_mode", "embedded")

    def set_metadata_write_mode(self, value: str) -> None:
        """设置全局元数据写入模式: embedded | sidecar | none"""
        if value in ("embedded", "sidecar", "none"):
            self.config["metadata_write_mode"] = value
    
    def set_skill_level(self, value: str) -> None:
        """设置摄影水平: beginner | intermediate | master | custom"""
        if value in ["beginner", "intermediate", "master", "custom"]:
            self.config["skill_level"] = value
    
    def set_is_first_run(self, value: bool) -> None:
        """设置是否首次运行"""
        self.config["is_first_run"] = bool(value)
    
    def set_custom_sharpness(self, value: int) -> None:
        """设置自选模式下的锐度阈值 (100-600) - 与 set_min_sharpness clamp 对齐"""
        # V4.8: 下限 200→100,与 set_min_sharpness 及 UI 滑块(100-600)一致。
        # 此前 200 会在拖到 100-199 时静默截断,导致 custom 档恢复时默认值漂移。
        self.config["custom_sharpness"] = max(100, min(600, int(value)))
    
    def set_custom_aesthetics(self, value: float) -> None:
        """设置自选模式下的美学阈值 (0.0-7.0) - 与 set_min_nima clamp 对齐"""
        # V4.6: 下限 4.0→0.0,与 set_min_nima 及 UI 滑块(0-70,即 0.0-7.0)一致。
        # 此前 4.0 会在拖到 0.0-3.9 时静默截断(滑块下半段 56% 行程失效),
        # 导致 custom 档恢复时把用户阈值改写回 4.0,GUI 与 CLI 评星结果同时受影响。
        # V4.6: lower bound 4.0→0.0, matching set_min_nima and the UI slider
        # (0-70 => 0.0-7.0). The old 4.0 floor silently truncated the lower 56%
        # of the slider, so restoring the custom preset overwrote the user's
        # threshold back to 4.0 — affecting both GUI and CLI ratings.
        self.config["custom_aesthetics"] = max(0.0, min(7.0, float(value)))

    # V4.1: 临时文件管理 getter/setter
    @property
    def keep_temp_files(self) -> bool:
        """返回保留临时预览图片（统一控制 tmp JPG + debug crops）。"""
        return self.config.get("keep_temp_files", True)

    def set_keep_temp_files(self, value: bool) -> None:
        """设置保留临时预览图片（统一控制 tmp JPG + debug crops）。"""
        self.config["keep_temp_files"] = bool(value)

    @property
    def cpu_only(self) -> bool:
        """是否只用 CPU、不用显卡加速。/ Whether to run models on the CPU only."""
        return bool(self.config.get("cpu_only", False))

    def set_cpu_only(self, value: bool) -> None:
        """设置是否只用 CPU（不自动存盘）。/ Set CPU-only mode (does not save)."""
        self.config["cpu_only"] = bool(value)

    @property
    def completion_sound_enabled(self) -> bool:
        """返回处理完成提示音 / Completion sound after processing。"""
        return self.config.get("completion_sound_enabled", True)

    def set_completion_sound_enabled(self, value: bool) -> None:
        """设置处理完成提示音 / Completion sound after processing。"""
        self.config["completion_sound_enabled"] = bool(value)

    @property
    def telemetry_enabled(self) -> bool:
        """
        返回是否上报匿名使用统计。

        返回:
        bool: True 表示上报（默认），False 表示完全不发起网络请求。

        Return whether anonymous usage stats are reported.

        Return:
        bool: True to report (default); False disables all network calls.
        """
        return self.config.get("telemetry_enabled", True)

    def set_telemetry_enabled(self, value: bool) -> None:
        """
        设置是否上报匿名使用统计。

        参数:
        value (bool): True 开启，False 关闭。强制转 bool，
                      以免 Qt 的 int 状态值（0/2）直接落库。

        Set whether anonymous usage stats are reported.

        Parameters:
        value (bool): Coerced to bool so Qt's int check states never persist.
        """
        self.config["telemetry_enabled"] = bool(value)

    # V4.x: 鸟种英文名显示格式
    @property
    def name_format(self) -> str:
        return self.config.get("name_format", "default")

    def set_name_format(self, value: str) -> None:
        """设置鸟种英文名显示格式: default | avilist | clements | birdlife | scientific"""
        if value in ("default", "avilist", "clements", "birdlife", "scientific"):
            self.config["name_format"] = value

    # V4.2.7: 分目录布局 (rating-first 或 species-first)
    # V4.2.7: Output folder layout (rating-first or species-first)
    @property
    def folder_layout(self) -> str:
        from core.folder_layout import normalize_layout
        return normalize_layout(self.config.get("folder_layout"))

    def set_folder_layout(self, value: str) -> None:
        """设置分目录布局: rating-first / species-first / flat(平铺,不移动文件)。"""
        from core.folder_layout import VALID_LAYOUTS, DEFAULT_LAYOUT
        self.config["folder_layout"] = value if value in VALID_LAYOUTS else DEFAULT_LAYOUT

    @property
    def burst_group_folders(self) -> bool:
        """
        连拍照片是否归入独立 burst_NNN 子目录(默认 True=现状)。
        关闭后连拍照片按各自星级/鸟种走常规归档;连拍检测、DB burst 列、
        评分阶段连拍 3★ 封顶均不受影响。

        Whether burst groups get their own burst_NNN subfolder (default
        True). When off, burst shots are filed like normal photos; burst
        detection, DB columns and the 3-star burst cap are unaffected.
        """
        return bool(self.config.get("burst_group_folders", True))

    def set_burst_group_folders(self, value: bool) -> None:
        """
        设置「连拍归入独立子文件夹」开关(不内部 save,由设置页统一保存)。

        参数:
        value (bool): 是否分子文件夹

        Set the burst-subfolder toggle (no internal save; the settings
        page persists via its own cfg.save()).

        Parameters:
        value (bool): Whether to group bursts into subfolders.
        """
        self.config["burst_group_folders"] = bool(value)

    # 外部应用配置 getter/setter
    def get_external_apps(self) -> list:
        """返回外部编辑应用列表，每项 {"name": str, "path": str}。"""
        return list(self.config.get("external_apps", []))

    def set_external_apps(self, apps: list) -> None:
        """保存外部编辑应用列表。"""
        self.config["external_apps"] = list(apps)

    def get_browser_sort(self) -> str:
        """返回浏览器排序偏好: rarity_desc | filename | sharpness_desc | rating_desc |
        aesthetic_desc | species_beauty_desc"""
        return self.config.get("browser_sort", "rarity_desc")

    def set_browser_sort(self, value: str) -> None:
        """保存浏览器排序偏好。"""
        # 须与 ui/filter_panel.py 排序下拉的选项一致，否则选了不会被记住
        # （test_browser_sort_persist.py 会逐项核对）
        # Must match the sort combo's options, or the choice is silently not saved
        if value in ("rarity_desc", "filename", "sharpness_desc", "rating_desc",
                     "aesthetic_desc", "species_beauty_desc"):
            self.config["browser_sort"] = value

    def get_browser_copy_dir(self) -> str:
        """
        返回「复制到文件夹」上次的目标文件夹；空串表示没选过。

        Return the last "Copy to Folder" destination; "" when never chosen.
        """
        value = self.config.get("browser_copy_dir", "")
        return value if isinstance(value, str) else ""

    def set_browser_copy_dir(self, value: str) -> None:
        """
        保存「复制到文件夹」的目标文件夹 / Save the "Copy to Folder" destination.

        参数 / Parameters:
            value (str): 文件夹路径 / folder path.
        """
        self.config["browser_copy_dir"] = str(value or "")

    def get_detail_metadata_for_rejected(self) -> bool:
        """
        返回是否为 0 星/无鸟照片补充详情面板元数据。

        开启后，处理器会为早期拒绝照片写入可获得的相机 EXIF；对于低置信度但检测到鸟的照片，
        还会继续执行必要的质量分析，以便结果浏览器显示锐度、美学、飞行和对焦信息。

        Return whether detail-panel metadata should be populated for 0-star/no-bird photos.

        When enabled, the processor writes available camera EXIF for early
        rejects. For low-confidence photos where a bird is detected, it also
        continues the needed quality analysis so the result browser can show
        sharpness, aesthetics, flying, and focus information.
        """
        return bool(
            self.config.get(
                "detail_metadata_for_rejected",
                self.DEFAULT_CONFIG["detail_metadata_for_rejected"],
            )
        )

    def set_detail_metadata_for_rejected(self, enabled: bool) -> None:
        """
        保存 0 星/无鸟照片详情元数据补充开关。

        参数:
        enabled (bool): True 表示补充可获得的详情元数据，False 表示保留快速早期退出。

        Save the detail-metadata population flag for 0-star/no-bird photos.

        Parameters:
        enabled (bool): True to populate available detail metadata, False to
        keep the faster early-exit behavior.
        """
        self.config["detail_metadata_for_rejected"] = bool(enabled)

    @property
    def delete_confirm(self) -> bool:
        return self.config.get("delete_confirm", True)

    @property
    def ignored_update_version(self) -> Optional[str]:
        """返回跳过提醒的版本号，如 "4.3.0"。"""
        return self.config.get("ignored_update_version", None)

    @property
    def include_prerelease(self) -> bool:
        """返回是否接收 Beta/RC 更新提醒。"""
        return self.config.get("include_prerelease", False)

    def set_delete_confirm(self, value: bool) -> None:
        self.config["delete_confirm"] = bool(value)

    @property
    def lab_report_export(self) -> bool:
        """实验室：报告导出开关 / Labs: report export switch."""
        return bool(self.config.get("lab_report_export", False))

    @property
    def lab_ebird_export(self) -> bool:
        """实验室：eBird 导出开关 / Labs: eBird export switch."""
        return bool(self.config.get("lab_ebird_export", False))

    @property
    def lab_multi_folder(self) -> bool:
        """实验室：多目录选鸟开关 / Labs: multi-folder culling switch."""
        return bool(self.config.get("lab_multi_folder", False))

    @property
    def lab_incremental_cull(self) -> bool:
        """实验室：增量选片开关 / Labs: incremental culling switch."""
        return bool(self.config.get("lab_incremental_cull", False))

    def set_lab_report_export(self, value: bool) -> None:
        self.config["lab_report_export"] = bool(value)

    def set_lab_ebird_export(self, value: bool) -> None:
        self.config["lab_ebird_export"] = bool(value)

    def set_lab_multi_folder(self, value: bool) -> None:
        self.config["lab_multi_folder"] = bool(value)

    def set_lab_incremental_cull(self, value: bool) -> None:
        self.config["lab_incremental_cull"] = bool(value)

    @property
    def close_action(self) -> str:
        """
        主窗口关闭按钮的行为（#123）："ask" / "tray" / "quit"；非法值按 "ask" 处理。

        Close-button behavior (#123): "ask" / "tray" / "quit"; invalid
        values fall back to "ask".
        """
        value = self.config.get("close_action", "ask")
        return value if value in CLOSE_ACTIONS else "ask"

    def set_close_action(self, value: str) -> None:
        """
        设置主窗口关闭按钮的行为（不内部 save，由调用方保存）。

        参数:
        value (str): "ask" / "tray" / "quit"；其他值存为 "ask"

        Set the close-button behavior (no internal save; the caller saves).

        Parameters:
        value (str): "ask" / "tray" / "quit"; anything else is stored as "ask"
        """
        self.config["close_action"] = value if value in CLOSE_ACTIONS else "ask"

    @property
    def format_filter_mode(self) -> str:
        """
        处理文件格式筛选模式（#126）："all" / "selected"；非法值按 "all" 处理。

        File-format filter mode (#126): "all" / "selected"; invalid -> "all".
        """
        from core.format_filter import FORMAT_FILTER_MODES
        value = self.config.get("format_filter_mode", "all")
        return value if value in FORMAT_FILTER_MODES else "all"

    def set_format_filter_mode(self, value: str) -> None:
        """
        设置文件格式筛选模式（不内部 save，由调用方保存）。

        参数:
        value (str): "all" / "selected"；其他值存为 "all"

        Set the file-format filter mode (no internal save).
        """
        from core.format_filter import FORMAT_FILTER_MODES
        self.config["format_filter_mode"] = value if value in FORMAT_FILTER_MODES else "all"

    @property
    def format_filter_groups(self) -> List[str]:
        """
        「只处理勾选的格式」时勾选的分组 id；从未设置过时返回默认勾选
        （除「单独的 JPEG」外全部）。

        Checked format groups for "selected" mode; defaults to every group
        except standalone JPEG when never set.
        """
        from core.format_filter import DEFAULT_FORMAT_GROUPS, normalize_groups
        value = self.config.get("format_filter_groups")
        if not isinstance(value, list):
            return list(DEFAULT_FORMAT_GROUPS)
        return normalize_groups(value)

    def set_format_filter_groups(self, groups: List[str]) -> None:
        """
        设置勾选的格式分组（去掉未知 id；不内部 save，由调用方保存）。

        参数:
        groups (List[str]): 分组 id 列表，允许为空（此时不处理任何照片）

        Set the checked format groups (unknown ids dropped; no internal save).
        """
        from core.format_filter import normalize_groups
        self.config["format_filter_groups"] = normalize_groups(groups)

    def get_allowed_extensions(self):
        """
        当前设置下允许处理的扩展名集合；None 表示不筛选。

        Allowed extensions under the current setting; None = no filtering.
        """
        from core.format_filter import allowed_extensions
        return allowed_extensions(self.format_filter_mode, self.format_filter_groups)

    def set_ignored_update_version(self, value: Optional[str]) -> None:
        """设置要跳过提醒的版本号，传 None 清除。"""
        self.config["ignored_update_version"] = value if isinstance(value, str) else None

    def set_include_prerelease(self, value: bool) -> None:
        """设置是否接收预发布版本提醒。"""
        self.config["include_prerelease"] = bool(value)

    @property
    def auto_check_updates(self) -> bool:
        """返回启动时自动检查更新（含补丁）。"""
        return self.config.get("auto_check_updates", False)

    def set_auto_check_updates(self, value: bool) -> None:
        """设置启动时是否自动检查更新。"""
        self.config["auto_check_updates"] = bool(value)

    # V4.3+: 首启初始化状态 getter/setter
    def _set_init_config(self, key: str, value: object) -> None:
        """写入一个首启初始化状态字段。/ Set one first-run initialization field."""
        self.config[key] = value

    @property
    def initialization_completed(self) -> bool:
        return self.config.get("initialization_completed", False)

    def set_initialization_completed(self, value: bool) -> None:
        self._set_init_config("initialization_completed", bool(value))

    @property
    def initialization_manifest_version(self) -> str:
        return str(self.config.get("initialization_manifest_version", "v1"))

    def set_initialization_manifest_version(self, value: str) -> None:
        self._set_init_config("initialization_manifest_version", str(value or "v1"))

    @property
    def initialization_in_progress(self) -> bool:
        return self.config.get("initialization_in_progress", False)

    def set_initialization_in_progress(self, value: bool) -> None:
        self._set_init_config("initialization_in_progress", bool(value))

    @property
    def last_init_exit_reason(self) -> str:
        value = str(self.config.get("last_init_exit_reason", "none") or "none")
        return value if value in ("none", "interrupted", "failed") else "none"

    def set_last_init_exit_reason(self, value: str) -> None:
        normalized = value if value in ("none", "interrupted", "failed") else "none"
        self._set_init_config("last_init_exit_reason", normalized)

    @property
    def last_init_mode(self) -> str:
        value = str(self.config.get("last_init_mode", "none") or "none")
        return value if value in ("none", "init", "repair") else "none"

    def set_last_init_mode(self, value: str) -> None:
        normalized = value if value in ("none", "init", "repair") else "none"
        self._set_init_config("last_init_mode", normalized)

    @property
    def selected_runtime_variant(self) -> str:
        """返回auto | cpu | cuda | mac。"""
        return str(self.config.get("selected_runtime_variant", "auto"))

    def set_selected_runtime_variant(self, value: str) -> None:
        """设置运行时变体：auto | cpu | cuda | mac；其他值忽略。"""
        if value in ("auto", "cpu", "cuda", "mac"):
            self._set_init_config("selected_runtime_variant", value)

    @property
    def detected_cuda_capable(self) -> bool:
        return self.config.get("detected_cuda_capable", False)

    def set_detected_cuda_capable(self, value: bool) -> None:
        self._set_init_config("detected_cuda_capable", bool(value))

    @property
    def runtime_install_location_preference(self) -> Optional[str]:
        """返回None | default | install。"""
        value = self.config.get("runtime_install_location_preference", None)
        return value if value in ("default", "install", None) else None

    def set_runtime_install_location_preference(self, value: str) -> None:
        """设置运行时安装位置偏好：default | install，None 表示未选择。"""
        normalized = value if value in ("default", "install") else None
        self._set_init_config("runtime_install_location_preference", normalized)

    @property
    def resolved_runtime_dir(self) -> Optional[str]:
        value = self.config.get("resolved_runtime_dir", None)
        return None if value in (None, "") else str(value)

    def set_resolved_runtime_dir(self, value: str) -> None:
        self._set_init_config("resolved_runtime_dir", None if not value else str(value))

    @property
    def enabled_feature_set(self) -> list:
        return list(self.config.get("enabled_feature_set", []))

    def set_enabled_feature_set(self, features: list) -> None:
        self._set_init_config("enabled_feature_set", list(features))

    @property
    def downloaded_resources(self) -> dict:
        return dict(self.config.get("downloaded_resources", {}))

    def set_downloaded_resources(self, resources: dict) -> None:
        self._set_init_config("downloaded_resources", dict(resources))

    @property
    def resolved_source_map(self) -> dict:
        return dict(self.config.get("resolved_source_map", {}))

    def set_resolved_source_map(self, source_map: dict) -> None:
        self._set_init_config("resolved_source_map", dict(source_map))

    @property
    def last_init_error(self) -> Optional[str]:
        return self.config.get("last_init_error", None)

    def set_last_init_error(self, value: str) -> None:
        self._set_init_config("last_init_error", value if value is None else str(value))

    # 主界面复选框状态 getter/setter
    @property
    def flight_check(self) -> bool:
        """返回飞鸟检测开关（默认关闭，开启后处理较慢）。"""
        return self.config.get("flight_check", False)

    @property
    def burst_check(self) -> bool:
        """返回连拍检测开关（默认关闭，开启后处理较慢）。"""
        return self.config.get("burst_check", False)

    @property
    def exposure_check(self) -> bool:
        """返回曝光检测默认关闭。"""
        return self.config.get("exposure_check", False)

    def set_flight_check(self, value: bool) -> None:
        """设置飞鸟检测默认关闭（开启后速度较慢，用户可手动开启）。"""
        self.config["flight_check"] = bool(value)

    def set_burst_check(self, value: bool) -> None:
        """设置连拍检测默认关闭（开启后速度较慢，用户可手动开启）。"""
        self.config["burst_check"] = bool(value)

    def set_exposure_check(self, value: bool) -> None:
        """设置曝光检测默认关闭。"""
        self.config["exposure_check"] = bool(value)

    # ──────────────────────────────────────────────
    # 主窗口位置状态
    # ──────────────────────────────────────────────
    def get_main_window_geometry(self) -> Optional[Dict[str, int]]:
        """
        获取主窗口普通状态下的几何信息。

        返回:
        Optional[Dict[str, int]]: 包含 x/y/width/height 的字典；缺失或格式异常时返回 None。

        Get the main window normal-state geometry.

        Return:
        Optional[Dict[str, int]]: Dict with x/y/width/height, or None when missing/invalid.
        """
        value = self.config.get("main_window_geometry")
        if not isinstance(value, dict):
            return None

        required_keys = ("x", "y", "width", "height")
        if not all(key in value for key in required_keys):
            return None

        try:
            return {key: int(value[key]) for key in required_keys}
        except (TypeError, ValueError):
            return None

    def set_main_window_geometry(self, value: Optional[Dict[str, int]]) -> None:
        """
        保存主窗口普通状态下的几何信息。

        参数:
        value (Optional[Dict[str, int]]): 包含 x/y/width/height 的字典；None 表示清空。

        Save the main window normal-state geometry.

        Parameters:
        value (Optional[Dict[str, int]]): Dict with x/y/width/height, or None to clear.
        """
        if value is None:
            self.config["main_window_geometry"] = None
            return

        self.config["main_window_geometry"] = {
            "x": int(value["x"]),
            "y": int(value["y"]),
            "width": int(value["width"]),
            "height": int(value["height"]),
        }

    @property
    def main_window_maximized(self) -> bool:
        return bool(self.config.get("main_window_maximized", False))

    def set_main_window_maximized(self, value: bool) -> None:
        self.config["main_window_maximized"] = bool(value)

    # ──────────────────────────────────────────────
    # 最近选鸟目录历史
    # ──────────────────────────────────────────────
    def get_recent_directories(self) -> list:
        """返回全部历史目录列表（不过滤），最多 10 条，供菜单使用。"""
        return list(self.config.get("recent_directories", []))

    def get_available_recent_directories(self, n: int = 3) -> list:
        """返回当前可访问的最近目录（os.path.isdir 过滤），最多 n 条，供地址栏弹出使用。"""
        return [
            d for d in self.config.get("recent_directories", [])
            if os.path.isdir(d)
        ][:n]

    def add_recent_directory(self, directory: str) -> None:
        """将目录插入历史列表头部，去重，最多保留 10 条，并保存。"""
        dirs = [d for d in self.config.get("recent_directories", []) if d != directory]
        dirs.insert(0, directory)
        self.config["recent_directories"] = dirs[:10]
        self.save()

    def get_recent_directory_groups(self) -> list:
        """
        返回最近多目录组列表（最新在前）。只保留「list[str] 且长度>=2」的条目，
        防御手改坏的配置。

        Return recent multi-folder groups (newest first), keeping only entries
        that are list[str] with >= 2 items, to guard against hand-edited configs.
        """
        raw = self.config.get("recent_directory_groups", [])
        if not isinstance(raw, list):
            return []
        return [
            list(g) for g in raw
            if isinstance(g, list) and len(g) >= 2 and all(isinstance(x, str) for x in g)
        ]

    def add_recent_directory_group(self, dirs: list) -> None:
        """
        记录一组目录：按集合判重（不论顺序），保留本次顺序并插到最前，
        最多 10 组；少于 2 个目录时忽略；写完保存。

        Record a directory group: dedup by set (order-insensitive), keep this
        call's order at the front, cap at 10; ignore groups of < 2; then save().
        """
        group = [d for d in dirs if isinstance(d, str)]
        if len(group) < 2:
            return
        key = set(group)
        groups = [g for g in self.get_recent_directory_groups() if set(g) != key]
        groups.insert(0, group)
        self.config["recent_directory_groups"] = groups[:10]
        self.save()

    def get_dict(self) -> Dict[str, object]:
        """返回配置字典的浅拷贝（供其他模块只读使用，改动不会影响本对象）。"""
        return self.config.copy()

    # V4.4: 识鸟设置 (Bird Identification Settings)
    @property
    def birdid_auto_identify(self) -> bool:
        """
        获取自动识鸟开关。

        返回:
        bool: 是否启用自动识鸟

        Get the auto bird identification flag.

        Return:
        bool: Whether auto bird identification is enabled.
        """
        return bool(self.config.get("birdid_auto_identify", False))

    @property
    def birdid_write_keywords(self) -> bool:
        """
        识别成功后是否把鸟名写入照片关键字(XMP-dc:Subject,Lightroom Keywords)。

        返回:
        bool: 是否写入关键字,默认 True

        Whether to write the species name into the photo's keywords
        (XMP-dc:Subject) after identification.

        Return:
        bool: Defaults to True.
        """
        return bool(self.config.get("birdid_write_keywords", True))

    def set_birdid_write_keywords(self, value: bool) -> None:
        """
        设置「识别后写入关键字」开关并保存。

        参数:
        value (bool): 是否写入关键字

        Set the write-keywords toggle and save.

        Parameters:
        value (bool): Whether to write species keywords.
        """
        self.config["birdid_write_keywords"] = bool(value)
        self.save()

    @property
    def birdid_use_geo_filter(self) -> bool:
        """
        获取是否启用 eBird 区域过滤：有 GPS 时按定位到的省州（仅中澳美加）或国家的
        eBird 清单过滤，否则按手选的国家/省州过滤。

        该开关控制整个地理过滤链路，而非仅某个数据源；旧键 `birdid_use_ebird`
        的迁移在 `load()` 中完成，此处只读新键。

        返回:
        bool: 是否启用（默认 True）

        Get whether eBird region filtering is enabled: with GPS, candidates come
        from the eBird list of the located state/province (CN/AU/US/CA only) or
        country; otherwise from the manually selected country/province.
        The switch governs the whole geo-filter pipeline, not one data source;
        migration from the legacy `birdid_use_ebird` key happens in `load()`.

        Return:
        bool: Whether enabled (default True).
        """
        return bool(self.config.get("birdid_use_geo_filter", True))

    @property
    def birdid_country_code(self) -> Optional[str]:
        """
        获取识鸟国家代码。

        返回:
        str or None: ISO 国家代码（如 "AU"），无选择时为 None

        Get the bird identification country code.

        Return:
        str or None: ISO country code (e.g., "AU"), None if not set.
        """
        return self.config.get("birdid_country_code")

    @property
    def birdid_selected_country(self) -> str:
        """
        获取识鸟国家显示名称。

        返回:
        str: 用户选择的国家显示名称（默认 "自动检测 (GPS)"）

        Get the bird identification country display name.

        Return:
        str: User-selected country name (default "自动检测 (GPS)").
        """
        return self.config.get("birdid_selected_country", "自动检测 (GPS)")

    @property
    def birdid_region_code(self) -> Optional[str]:
        """
        获取识鸟地区代码。

        返回:
        str or None: 地区代码（如 "AU-QLD"），无选择时为 None

        Get the bird identification region code.

        Return:
        str or None: Region code (e.g., "AU-QLD"), None if not set.
        """
        return self.config.get("birdid_region_code")

    @property
    def birdid_selected_region(self) -> str:
        """
        获取识鸟地区显示名称。

        返回:
        str: 用户选择的地区显示名称（默认 "整个国家"）

        Get the bird identification region display name.

        Return:
        str: User-selected region name (default "整个国家").
        """
        return self.config.get("birdid_selected_region", "整个国家")

    def set_birdid_auto_identify(self, value: bool) -> None:
        """
        设置自动识鸟开关并保存。

        参数:
        value (bool): 是否启用自动识鸟

        Set the auto bird identification flag and save.

        Parameters:
        value (bool): Whether to enable auto bird identification.
        """
        self.config["birdid_auto_identify"] = bool(value)
        self.save()

    # V4.3 Phase 4: 主流程视频总开关 (Main-flow video auto-process toggle)
    @property
    def video_auto_process_in_main(self) -> bool:
        """
        获取选鸟时是否自动分析视频。

        返回:
        bool: 是否启用主流程视频自动处理（默认 False）

        Get whether videos are auto-processed during the main culling flow.

        Return:
        bool: Whether main-flow video auto-processing is enabled (default False).
        """
        return bool(self.config.get("video_auto_process_in_main", False))

    def set_video_auto_process_in_main(self, value: bool) -> None:
        """
        设置选鸟时是否自动分析视频并保存。

        参数:
        value (bool): 是否启用主流程视频自动处理

        Set whether videos are auto-processed during the main culling flow, and save.

        Parameters:
        value (bool): Whether to enable main-flow video auto-processing.
        """
        self.config["video_auto_process_in_main"] = bool(value)
        self.save()

    # 视频分析选项（设置中心「实验室」页；范围与该页控件一致）
    # Video analysis options (Labs page; ranges match its widgets)
    VIDEO_SPECIES_MODES = ("instant", "fast", "full")

    @property
    def video_species_mode(self) -> str:
        """视频鸟种识别模式：instant / fast / full。/ Video species-ID mode."""
        value = self.config.get("video_species_mode", "instant")
        return value if value in self.VIDEO_SPECIES_MODES else "instant"

    def set_video_species_mode(self, value: str) -> None:
        """
        设置视频鸟种识别模式；不认识的值忽略。

        参数:
        value (str): instant（极速）/ fast（标准）/ full（完整）

        Set the video species-ID mode; unknown values are ignored.
        """
        if value in self.VIDEO_SPECIES_MODES:
            self.config["video_species_mode"] = value

    @property
    def video_max_frames(self) -> int:
        """单个视频抽帧上限 (30-240)。/ Max frames sampled per video (30-240)."""
        return int(self.config.get("video_max_frames", 60))

    def set_video_max_frames(self, value: int) -> None:
        """设置抽帧上限，限制在 30-240（与实验室页控件一致）。/ Clamp to 30-240."""
        self.config["video_max_frames"] = max(30, min(240, int(value)))

    @property
    def video_yolo_threshold(self) -> float:
        """视频鸟类检测置信度 (0.3-0.9)。/ Video bird-detection confidence (0.3-0.9)."""
        return float(self.config.get("video_yolo_threshold", 0.5))

    def set_video_yolo_threshold(self, value: float) -> None:
        """设置视频鸟类检测置信度，限制在 0.3-0.9（实验室页 30-90）。/ Clamp to 0.3-0.9."""
        self.config["video_yolo_threshold"] = max(0.3, min(0.9, float(value)))

    @property
    def video_enable_species_id(self) -> bool:
        """视频是否识别鸟种。/ Whether videos get species ID."""
        return bool(self.config.get("video_enable_species_id", True))

    def set_video_enable_species_id(self, value: bool) -> None:
        """设置视频是否识别鸟种。/ Set whether videos get species ID."""
        self.config["video_enable_species_id"] = bool(value)

    @property
    def video_enable_flight(self) -> bool:
        """视频是否做飞行 / 停栖检测。/ Whether videos get flight detection."""
        return bool(self.config.get("video_enable_flight", True))

    def set_video_enable_flight(self, value: bool) -> None:
        """设置视频是否做飞行 / 停栖检测。/ Set whether videos get flight detection."""
        self.config["video_enable_flight"] = bool(value)

    def set_birdid_use_geo_filter(self, value: bool) -> None:
        """
        只改识鸟数据源（eBird 区域过滤 / 全球），国家与省州不动。

        参数:
        value (bool): True = eBird 区域过滤；False = 全球不限地区

        Change only the Bird ID data source (eBird regional filter vs global),
        leaving the country and region alone.
        """
        self.config["birdid_use_geo_filter"] = bool(value)

    def set_birdid_region(
        self,
        use_geo_filter: bool,
        country_code: Optional[str],
        selected_country: str,
        region_code: Optional[str],
        selected_region: str,
    ) -> None:
        """
        一次性设置全部识鸟地区相关字段并保存。

        参数:
        use_geo_filter (bool): 是否启用地理过滤
        country_code (str or None): ISO 国家代码
        selected_country (str): 国家显示名称
        region_code (str or None): 地区代码
        selected_region (str): 地区显示名称

        Set all bird identification region settings at once and save.

        Parameters:
        use_geo_filter (bool): Whether geographic filtering is enabled.
        country_code (str or None): ISO country code.
        selected_country (str): Country display name.
        region_code (str or None): Region code.
        selected_region (str): Region display name.
        """
        self.config["birdid_use_geo_filter"] = bool(use_geo_filter)
        self.config["birdid_country_code"] = country_code
        self.config["birdid_selected_country"] = selected_country
        self.config["birdid_region_code"] = region_code
        # 没选省/州（整个国家/地区）时存固定的默认值，不存当前语言的显示文字：
        # 否则改措辞或换界面语言后，同一个「整个国家/地区」在配置里有好几种写法，
        # 关闭设置中心时还会把默认值改掉。是否选了省/州一律看 region_code。
        # With no state/province chosen, store the fixed default rather than the
        # current translation; otherwise one "entire country/region" ends up
        # spelled several ways across languages and wordings. Whether a region is
        # chosen is always decided by region_code.
        self.config["birdid_selected_region"] = (
            selected_region if region_code else self.DEFAULT_CONFIG["birdid_selected_region"]
        )
        # #143：所有选国家的入口最后都到这里；选了常用国家以外的（来自「更多国家」）就加进常用
        # #143: every picker ends here; a country outside the shortlist gets added
        from core.country_shortlist import add_country, effective_shortlist, system_country_code
        current = effective_shortlist(self.birdid_country_shortlist, system_country_code())
        updated = add_country(current, country_code)
        if updated != current:
            self.config["birdid_country_shortlist"] = updated
        self.save()

    @property
    def birdid_country_shortlist(self) -> Optional[list]:
        """
        识鸟常用国家；None 表示从没调整过、跟随默认 / Shortlist; None = follow defaults.
        """
        value = self.config.get("birdid_country_shortlist")
        if value is None:
            return None
        return [c for c in value if isinstance(c, str)]

    def set_birdid_country_shortlist(self, codes: Optional[list]) -> None:
        """
        设置常用国家（编辑框用）：None 恢复默认；否则去重、去掉非国家项、最多 20 个，并保存。

        参数:
        codes (list or None): 国家代码，按显示顺序；None 表示恢复默认

        Set the shortlist (used by the editor): None restores the defaults;
        otherwise dedupe, drop non-countries, cap at 20, then save.
        """
        if codes is None:
            self.config["birdid_country_shortlist"] = None
        else:
            from core.country_shortlist import MAX_SHORTLIST, effective_shortlist
            self.config["birdid_country_shortlist"] = effective_shortlist(list(codes), None)[:MAX_SHORTLIST]
        self.save()

    def migrate_birdid_dock_settings(self, legacy_path: str = None) -> bool:
        """
        一次性把旧 birdid_dock_settings.json 搬入 advanced_config。幂等(哨兵字段);旧文件保留。

        参数:
        legacy_path (str, optional): 旧配置文件路径。如果为 None，使用默认应用配置目录下的文件

        返回:
        bool: 若成功迁移返回 True，若已迁移或文件不存在或读取失败返回 False

        Migrate legacy birdid_dock_settings.json to advanced_config. Idempotent (sentinel field); legacy file is kept.

        Parameters:
        legacy_path (str, optional): Path to legacy config file. If None, uses default app config directory.

        Return:
        bool: True if migration succeeded, False if already migrated, file not found, or read failed.
        """
        from config import get_app_config_dir

        # 哨兵检查:已迁移过则直接返回 False / Sentinel check: skip if already migrated
        if self.config.get("birdid_dock_settings_migrated", False):
            return False

        if legacy_path is None:
            legacy_path = os.path.join(
                str(get_app_config_dir()), "birdid_dock_settings.json"
            )

        if not os.path.exists(legacy_path):
            # 全新用户无旧文件:标记已处理,避免每次启动重复探测
            # New user has no legacy file: mark as processed to avoid repeated detection on startup
            self.config["birdid_dock_settings_migrated"] = True
            self.save()
            return False

        try:
            with open(legacy_path, "r", encoding="utf-8") as f:
                old = json.load(f)
        except Exception:
            return False  # 读失败不置位,下次重试 / Don't set flag on read failure; retry next time

        self.config["birdid_use_geo_filter"] = bool(old.get("use_ebird", True))
        self.config["birdid_country_code"] = old.get("country_code")
        self.config["birdid_selected_country"] = old.get(
            "selected_country", "自动检测 (GPS)"
        )
        self.config["birdid_region_code"] = old.get("region_code")
        self.config["birdid_selected_region"] = old.get("selected_region", "整个国家")
        self.config["birdid_dock_settings_migrated"] = True
        self.save()
        return True


def get_advanced_config():
    """获取全局配置实例（单例模式）"""
    registry = get_lazy_registry()
    return registry.get_or_create("advanced_config.instance", AdvancedConfig)
