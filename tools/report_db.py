#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SuperPicky ReportDB - SQLite 报告数据库封装
替代原有的 CSV 报告存储，提供更高效的查询和更新操作。

Usage:
    db = ReportDB("/path/to/photos")
    db.insert_photo({"filename": "IMG_1234", "has_bird": 1, ...})
    photo = db.get_photo("IMG_1234")
    db.close()
"""

import os
import sqlite3
import time
import threading
import uuid
from datetime import datetime, timezone
from typing import Optional, List, Dict, Any, Tuple
from .file_utils import ensure_hidden_directory


# Schema 版本，用于未来升级
SCHEMA_VERSION = "10"

# 所有列定义（有序），用于 CREATE TABLE 和数据验证
PHOTO_COLUMNS = [
    # (列名, SQLite 类型, 默认值)
    ("filename",      "TEXT NOT NULL UNIQUE", None),
    ("has_bird",      "INTEGER", 0),          # 0=no, 1=yes
    ("confidence",    "REAL", 0.0),
    ("head_sharp",    "REAL", None),
    ("left_eye",      "REAL", None),
    ("right_eye",     "REAL", None),
    ("beak",          "REAL", None),
    ("nima_score",    "REAL", None),
    ("is_flying",     "INTEGER", 0),          # 0=no, 1=yes
    ("flight_conf",   "REAL", None),
    ("rating",        "INTEGER", 0),          # -1/0/1/2/3
    ("picked",        "INTEGER", 0),          # 精选旗标:选鸟时 3★ 中美学∩锐度 top% 的交集(0/1)
    ("focus_status",  "TEXT", None),           # BEST/GOOD/BAD/WORST
    ("focus_x",       "REAL", None),
    ("focus_y",       "REAL", None),
    ("adj_sharpness", "REAL", None),
    ("adj_topiq",     "REAL", None),
    
    # V2: 相机设置
    ("iso",              "INTEGER", None),
    ("shutter_speed",    "TEXT", None),
    ("aperture",         "TEXT", None),
    ("focal_length",     "REAL", None),
    ("focal_length_35mm","INTEGER", None),
    ("camera_model",     "TEXT", None),
    ("lens_model",       "TEXT", None),
    
    # V2: GPS
    ("gps_latitude",     "REAL", None),
    ("gps_longitude",    "REAL", None),
    ("gps_altitude",     "REAL", None),
    
    # V2: IPTC 元数据
    ("title",            "TEXT", None),
    ("caption",          "TEXT", None),
    ("city",             "TEXT", None),
    ("state_province",   "TEXT", None),
    ("country",          "TEXT", None),
    
    # V2: 时间
    ("date_time_original", "TEXT", None),
    
    # V2: 鸟种识别
    ("bird_species_cn",  "TEXT", None),
    ("bird_species_en",  "TEXT", None),
    ("birdid_confidence","REAL", None),
    
    # V2: 曝光状态
    ("exposure_status",  "TEXT", None),
    
    # V3: 文件路径（相对路径）
    ("original_path",    "TEXT", None),
    ("current_path",     "TEXT", None),
    ("temp_jpeg_path",   "TEXT", None),
    ("debug_crop_path",  "TEXT", None),   # 裁切鸟+mask (crop_debug/)
    ("yolo_debug_path",  "TEXT", None),   # 全图+YOLO框 (yolo_debug/)
    
    # V5: 连拍分组
    ("burst_id",         "INTEGER", None),
    ("burst_position",   "INTEGER", None),

    # V6 遗留：外部罕见指数 (0-10)。当前流程不再写入，罕见度一律用下面的
    # gbif_rarity_100；可选的自定义指数走 core/custom_rarity.py 独立数据源，
    # 不入本表。保留列名以兼容旧库。
    # V6 legacy: external rarity index (0-10), no longer written. Rarity now
    # uses gbif_rarity_100; the optional custom index lives in its own data
    # source. Kept for backward compatibility with older databases.
    ("rarity_index",     "REAL", None),

    # V7: IUCN 红色名录保护级别 (LC/NT/VU/EN/CR/CR(PE)/CR(PEW)/EW/EX/DD/NE)
    # V7: IUCN Red List category
    ("iucn_category",    "TEXT", None),

    # V8: GBIF 全球罕见度 (0-100 分制，越大越罕见，CC0+CC-BY 4.0 子集派生)
    # V8: GBIF-derived global rarity score (0-100, higher = rarer)
    ("gbif_rarity_100",  "REAL", None),

    # V9: iRateBird 鸟种美学(颜值)指数 (0-100，越大越好看，CC-BY 4.0 派生)
    # V9: iRateBird species aesthetic score (0-100, higher = prettier)
    ("aesthetic_index",  "REAL", None),

    # V10: 待确定候选鸟种（识鸟置信度低于阈值时的第一名），仅用于浏览器显示与 EXIF 标题提示，
    # 不参与分目录、报告鸟种名录与 eBird 导出
    # V10: unconfirmed candidate species (top result below the Bird ID threshold),
    # display/EXIF-title hint only; never used for folders, reports or eBird export
    ("alt_species_cn",   "TEXT", None),
    ("alt_species_en",   "TEXT", None),
    ("alt_confidence",   "REAL", None),

    # 连拍统一鸟种的来源帧（#162）：这张照片的鸟种是「同一连拍组里置信度最高的那一帧」
    # 统一过来的，此列记下那一帧的文件名（如 "_T3A2826.CR3"）；birdid_confidence 也是
    # 那一帧的。照片自己的识别结论、手动改鸟种、整种合并、标记无鸟都会把它清空。
    # 由 _reconcile_photo_columns 自动给旧库补列，无需逐版本迁移。
    # Burst-unified species source (#162): the file name of the burst frame whose
    # species (and birdid_confidence) this photo inherited. Cleared whenever the
    # species is set any other way. Old databases get the column via
    # _reconcile_photo_columns, no versioned migration needed.
    ("burst_species_source", "TEXT", None),

    # 批末排名用的综合分 Q（头部清晰度 + 美感 + 飞鸟 / 对焦 / 曝光加减，约 -0.12 ~ 1.10，越大越好），
    # 题注里的「同种第几名」就是按它排的；外壳用它排序（issue #210）。只在同一次选片内可比；
    # 没参加排名的照片（硬门槛淘汰、V1 评星）为 NULL。旧库由 _reconcile_photo_columns 补列。
    # Composite score Q behind the caption's "#1 of 14", used by the shell to sort (issue #210).
    # Comparable within one cull only; NULL for photos that were not ranked (gated out, or V1).
    ("overall_score", "REAL", None),

    # 鸟框：YOLO 选中那只鸟的框，文本 "x,y,w,h,W,H"：前四个按检测图宽高归一化（0-1，4 位
    # 小数），W,H 是检测图像素尺寸（检测图可能是未按 EXIF 转正的内嵌预览，读方据此判断方向）。
    # 见 format_bird_bbox。供外部程序（如 Birdsville）从原片裁出干净的鸟图；本程序不读。
    # 无鸟时为 NULL。旧库由 _reconcile_photo_columns 补列。
    # 坐标系 = cv2.imdecode 解出的检测图：cv2 5.x 会按该 JPEG 自带的 EXIF 方向转正，而 RAW
    # 内嵌预览带不带方向标记因品牌而异，所以框可能在转正前或转正后的画面里。读方（Birdsville
    # stats/bbox.rs）靠 W,H 的横竖判断 90° 转（方向 5-8）；方向 2/3/4（镜像、180°）宽高不变，
    # 无法区分——拍鸟几乎不会出现，已知局限（2026-12-17 审查）。
    # Frame = the detection image as cv2.imdecode decodes it (cv2 5.x applies that JPEG's EXIF
    # orientation; whether a RAW's embedded preview carries one depends on the brand). Readers
    # tell 90° turns (orientations 5-8) apart by the W,H shape; 2/3/4 (mirror, 180°) keep the
    # shape and cannot be told apart: a known limit, reviewed 2026-12-17.
    # Bird box: the chosen bird's YOLO box as text "x,y,w,h,W,H": the first four normalized
    # to the detection image (0-1, 4 decimals), W,H its pixel size (that image may be the
    # embedded preview before EXIF rotation; readers tell the orientation from it). See
    # format_bird_bbox. For other apps (e.g. Birdsville) to crop a clean bird image; not
    # read here. NULL when no bird.
    ("bird_bbox", "TEXT", None),

    # 鸟头位置：文本 "x,y"（眼；只看得见喙时为喙）或 "x,y,bx,by"（眼、喙，可判断朝向），与 bird_bbox
    # 同一画面、归一化 0-1。见 format_bird_head。外壳网格的保头裁剪用它构图；本程序不读。没找到头时为 NULL。
    # Head position: text "x,y" (the eye, or the beak when only that is visible) or "x,y,bx,by"
    # (eye and beak, which gives the facing), normalized to the same frame as bird_bbox. See
    # format_bird_head. The shell's grid crops are framed with it; not read here. NULL when unknown.
    ("bird_head", "TEXT", None),

    # 用户人工确认并锁定的鸟种标记（0=模型自动识别，1=用户确认锁定）：
    # 锁定后的鸟种在常规重置目录和重跑选鸟时都会被保留，除非勾选「同时清除人工确认的鸟种」。
    # User-confirmed species lock flag (0 = auto, 1 = user-confirmed & locked):
    # preserved across normal resets and re-culls unless explicitly cleared.
    ("species_locked", "INTEGER", 0),

    # 已停用：4.6.4 RC 期间识鸟对比模式（BirdTrace 识别、OSEA 验证）存的验证模型第一名。
    # OSEA 已删除、不再写入也不再读取；列保留不删，免得为旧库做迁移。
    # Retired: the check model's top-1 from the 4.6.4 RC Bird-ID compare mode (BirdTrace
    # primary, OSEA check). OSEA is gone, nothing writes or reads these; kept to avoid a migration.
    ("verify_model",      "TEXT", None),
    ("verify_species_cn", "TEXT", None),
    ("verify_species_en", "TEXT", None),
    ("verify_confidence", "REAL", None),

    ("created_at",    "TEXT", None),
    ("updated_at",    "TEXT", None),
]

# 列名集合，用于快速查找
COLUMN_NAMES = {col[0] for col in PHOTO_COLUMNS}


class ReportDB:
    """SQLite 报告数据库封装。

    每个照片处理目录拥有一个独立的数据库文件：
        <directory>/.superpicky/report.db

    线程安全：设置 check_same_thread=False，支持工作线程写入。
    WAL 模式：支持读写并发。
    """

    DB_FILENAME = "report.db"

    def __init__(self, directory: str):
        """
        初始化数据库连接。

        Args:
            directory: 照片目录路径（数据库存储在 .superpicky/ 子目录下）
        """
        self.directory = directory
        self._superpicky_dir = os.path.join(directory, ".superpicky")
        self.db_path = os.path.join(self._superpicky_dir, self.DB_FILENAME)
        # 同一连接会被主线程和后台线程复用，需要串行化访问避免事务冲突
        self._lock = threading.RLock()

        # 确保 .superpicky 目录存在并隐藏（Windows 下设置 Hidden 属性）
        ensure_hidden_directory(self._superpicky_dir)

        # 连接数据库
        self._conn = sqlite3.connect(
            self.db_path,
            check_same_thread=False,
            timeout=30.0
        )
        self._conn.row_factory = sqlite3.Row  # 支持按列名访问

        # 启用 WAL 模式和外键
        self._conn.execute("PRAGMA journal_mode=WAL")
        # WAL 搭配 NORMAL:每次 commit 不再单独 fsync(默认 FULL 每 commit 一次),
        # 仅 checkpoint 时同步。主处理循环每张照片 2-6 次 commit,在 SD 卡/ExFAT/
        # HDD 上每次 fsync 10-30ms;NORMAL 断电最多丢最后一批事务,库不会损坏。
        # WAL + NORMAL: commits no longer fsync individually (default FULL
        # syncs every commit); only checkpoints do. The main loop commits 2-6
        # times per photo, and on SD/ExFAT/HDD each fsync costs 10-30ms.
        # NORMAL may lose the last batch on power loss but never corrupts.
        self._conn.execute("PRAGMA synchronous=NORMAL")
        self._conn.execute("PRAGMA foreign_keys=ON")

        # 初始化 Schema
        self._init_schema()
        # 纠正指向内部缓存的 current_path（issue #118，见方法说明）
        # Repair current_path values that point into the internal cache (#118).
        self._repair_cache_current_paths()

    def _repair_cache_current_paths(self) -> int:
        """
        把指向 .superpicky/cache（缓存预览图）的 current_path 改回 original_path。

        4.6.0～4.6.4RC1 用平铺布局处理的 RAW 照片，current_path 停在缓存预览图上
        （处理时记录的是送进 YOLO 的那张图，平铺布局又不整理文件，没有人纠正它），
        于是打开 / 复制路径 / 改星级 / 删除都作用到预览图。源头已在
        core.photo_processor.build_path_update_data 修正；这里修存量数据，用户不必
        重新处理目录。

        每次打开都执行而不是按 schema 版本只跑一次：条件确定、可重复运行，也能修好
        旧版本在新旧版本来回切换时又写进来的记录。只在 original_path 有值且本身不是
        缓存路径时才改；POSIX 与 Windows 分隔符都认。

        返回 / Returns:
        int: 纠正的行数

        Point current_path back at original_path whenever it names a file inside the
        internal cache. Runs on every open (idempotent) so old databases heal without
        reprocessing.
        """
        cache_like = "REPLACE({col}, '\\', '/') LIKE '%.superpicky/cache/%'"
        sql = (
            "UPDATE photos SET current_path = original_path "
            f"WHERE {cache_like.format(col='current_path')} "
            "AND original_path IS NOT NULL AND TRIM(original_path) != '' "
            f"AND NOT {cache_like.format(col='original_path')}"
        )
        with self._lock:
            with self._conn:
                fixed = self._conn.execute(sql).rowcount
        if fixed:
            print(f"🔧 report.db: 纠正 {fixed} 条指向缓存预览图的 current_path / "
                  f"repaired {fixed} cache current_path value(s)")
        return fixed

    def _init_schema(self):
        """创建表和索引（如果不存在）。"""
        # 构建 CREATE TABLE 语句
        col_defs = []
        for name, type_def, _ in PHOTO_COLUMNS:
            col_defs.append(f"    {name} {type_def}")

        create_sql = (
            "CREATE TABLE IF NOT EXISTS photos (\n"
            "    id INTEGER PRIMARY KEY AUTOINCREMENT,\n"
            + ",\n".join(col_defs)
            + "\n)"
        )

        with self._lock:
            with self._conn:
                self._conn.execute(create_sql)

                # 索引
                self._conn.execute(
                    "CREATE UNIQUE INDEX IF NOT EXISTS idx_photos_filename "
                    "ON photos(filename)"
                )
                self._conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_photos_rating "
                    "ON photos(rating)"
                )
                self._conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_photos_has_bird "
                    "ON photos(has_bird)"
                )

                # 元数据表
                self._conn.execute("""
                    CREATE TABLE IF NOT EXISTS meta (
                        key TEXT PRIMARY KEY,
                        value TEXT
                    )
                """)

                # 纠错样本表（correction submission）：随项目持久化。
                # 记录一次「改鸟种」事件的原预测(wrong_*)与改正结果(corrected_*)。
                # Corrections table for the correction-submission feature.
                self._conn.execute("""
                    CREATE TABLE IF NOT EXISTS corrections (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        filename TEXT NOT NULL,
                        wrong_cn TEXT,
                        wrong_en TEXT,
                        corrected_model_class_id INTEGER,
                        corrected_cn TEXT,
                        corrected_en TEXT,
                        birdid_confidence REAL,
                        created_at TEXT
                    )
                """)
                self._conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_corrections_filename "
                    "ON corrections(filename)"
                )

                # 初始化元数据
                self._conn.execute(
                    "INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)",
                    ("schema_version", SCHEMA_VERSION)
                )
                self._conn.execute(
                    "INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)",
                    ("directory_path", self.directory)
                )

        # Schema 升级在独立事务中执行，避免嵌套 commit 冲突
        self._upgrade_schema_if_needed()
        # 逐版本迁移之后再按 PHOTO_COLUMNS 兜底补列（见该方法说明）
        self._reconcile_photo_columns()

    def _reconcile_photo_columns(self):
        """
        以 PHOTO_COLUMNS 为准补齐 photos 表缺失的列。

        为什么需要这一步：建表走的是 ``CREATE TABLE IF NOT EXISTS``，对已存在
        的旧表不做任何改动；而逐版本迁移只补各自版本显式列出的列。一旦有人往
        PHOTO_COLUMNS 加了列却忘记同步写 ALTER(picked 列正是如此)，旧目录的
        report.db 就永远拿不到该列，读取时抛
        ``sqlite3.OperationalError: no such column``。本方法作为最终兜底，
        使「PHOTO_COLUMNS 是唯一事实源」这一约定对新旧库都成立。

        Reconcile the photos table against PHOTO_COLUMNS. Table creation uses
        CREATE TABLE IF NOT EXISTS (a no-op on existing tables) and the
        versioned migrations only add the columns each version enumerates, so a
        column added to PHOTO_COLUMNS without a matching ALTER (exactly what
        happened to `picked`) never reaches legacy databases and later raises
        "no such column". This final pass makes PHOTO_COLUMNS the single source
        of truth for both new and legacy databases.

        返回 / Returns:
            list[str]: 本次补齐的列名，便于日志与测试断言。
        """

        added = []
        with self._lock:
            existing = {
                row[1] for row in self._conn.execute("PRAGMA table_info(photos)")
            }
            missing = [c for c in PHOTO_COLUMNS if c[0] not in existing]
            if not missing:
                return added

            with self._conn:
                for name, type_def, default in missing:
                    upper = type_def.upper()
                    # SQLite 的 ALTER TABLE ADD COLUMN 不支持 UNIQUE/PRIMARY KEY，
                    # 也不允许在无默认值时添加 NOT NULL 列。这类列只可能出现在
                    # 建表定义里(如 filename)，正常不会缺失；真缺失时只能重建表，
                    # 这里明确告警而不是抛异常，避免整个目录打不开。
                    # SQLite cannot ADD COLUMN with UNIQUE/PRIMARY KEY, nor a
                    # NOT NULL column without a default. Such columns exist only
                    # in the initial definition and should never be missing;
                    # warn instead of raising so the directory still opens.
                    if "UNIQUE" in upper or "PRIMARY KEY" in upper or (
                        "NOT NULL" in upper and default is None
                    ):
                        print(
                            f"⚠️ report.db 缺少列 {name}，但其约束({type_def})"
                            f"无法通过 ALTER 添加，需重建数据库"
                        )
                        continue

                    statement = f"ALTER TABLE photos ADD COLUMN {name} {type_def}"
                    if default is not None:
                        statement += f" DEFAULT {self._sql_literal(default)}"
                    self._conn.execute(statement)
                    added.append(name)

        if added:
            print(f"✅ report.db 补齐缺失列: {', '.join(added)}")
        return added

    @staticmethod
    def _sql_literal(value):
        """
        把默认值渲染成 DDL 字面量。/ Render a default value as a DDL literal.

        DDL 不支持参数占位，只能拼接，因此字符串需转义单引号。
        DDL cannot use placeholders, so strings are quoted and escaped here.
        """

        if isinstance(value, bool):
            return "1" if value else "0"
        if isinstance(value, (int, float)):
            return str(value)
        escaped = str(value).replace("'", "''")
        return f"'{escaped}'"

    def _upgrade_schema_if_needed(self):
        """检查并升级数据库 Schema（支持连续升级 v1 -> v2 -> v3 -> v4）"""
        with self._lock:
            # 获取当前 schema 版本
            cursor = self._conn.execute(
                "SELECT value FROM meta WHERE key = 'schema_version'"
            )
            row = cursor.fetchone()
            current_version = row[0] if row else "1"

            # ----------------------------------------------------------------------
            #  Upgrade: v1 -> v2 (EXIF metadata)
            # ----------------------------------------------------------------------
            if current_version == "1":
                print("🔄 Upgrading database schema from v1 to v2...")
                new_columns = [
                    ("iso", "INTEGER"),
                    ("shutter_speed", "TEXT"),
                    ("aperture", "TEXT"),
                    ("focal_length", "REAL"),
                    ("focal_length_35mm", "INTEGER"),
                    ("camera_model", "TEXT"),
                    ("lens_model", "TEXT"),
                    ("gps_latitude", "REAL"),
                    ("gps_longitude", "REAL"),
                    ("gps_altitude", "REAL"),
                    ("title", "TEXT"),
                    ("caption", "TEXT"),
                    ("city", "TEXT"),
                    ("state_province", "TEXT"),
                    ("country", "TEXT"),
                    ("date_time_original", "TEXT"),
                    ("bird_species_cn", "TEXT"),
                    ("bird_species_en", "TEXT"),
                    ("birdid_confidence", "REAL"),
                    ("exposure_status", "TEXT"),
                ]
                with self._conn:
                    for col_name, col_type in new_columns:
                        try:
                            self._conn.execute(
                                f"ALTER TABLE photos ADD COLUMN {col_name} {col_type}"
                            )
                        except sqlite3.OperationalError:
                            pass  # 列已存在，跳过
                    self._update_schema_version("2")
                current_version = "2"
                print("✅ Database schema upgraded to v2")

            # ----------------------------------------------------------------------
            #  Upgrade: v2 -> v3 (File paths)
            # ----------------------------------------------------------------------
            if current_version == "2":
                print("🔄 Upgrading database schema from v2 to v3...")
                new_columns_v3 = [
                    ("original_path", "TEXT"),
                    ("current_path", "TEXT"),
                    ("temp_jpeg_path", "TEXT"),
                    ("debug_crop_path", "TEXT"),
                ]
                with self._conn:
                    for col_name, col_type in new_columns_v3:
                        try:
                            self._conn.execute(
                                f"ALTER TABLE photos ADD COLUMN {col_name} {col_type}"
                            )
                        except sqlite3.OperationalError:
                            pass  # 列已存在，跳过
                    self._update_schema_version("3")
                current_version = "3"
                print("✅ Database schema upgraded to v3")

            # ----------------------------------------------------------------------
            #  Upgrade: v3 -> v4 (Check debug images)
            # ----------------------------------------------------------------------
            if current_version == "3":
                print("🔄 Upgrading database schema from v3 to v4...")
                new_columns_v4 = [
                    ("yolo_debug_path", "TEXT"),
                ]
                with self._conn:
                    for col_name, col_type in new_columns_v4:
                        try:
                            self._conn.execute(
                                f"ALTER TABLE photos ADD COLUMN {col_name} {col_type}"
                            )
                        except sqlite3.OperationalError:
                            pass  # 列已存在，跳过
                    self._update_schema_version("4")
                current_version = "4"
                print("✅ Database schema upgraded to v4")

            # ----------------------------------------------------------------------
            #  Upgrade: v4 -> v5 (Burst id and position)
            # ----------------------------------------------------------------------
            if current_version == "4":
                print("🔄 Upgrading database schema from v4 to v5...")
                new_columns_v5 = [
                    ("burst_id", "INTEGER"),
                    ("burst_position", "INTEGER"),
                ]
                with self._conn:
                    for col_name, col_type in new_columns_v5:
                        try:
                            self._conn.execute(
                                f"ALTER TABLE photos ADD COLUMN {col_name} {col_type}"
                            )
                        except sqlite3.OperationalError:
                            pass  # 列已存在，跳过
                    self._update_schema_version("5")
                current_version = "5"
                print("✅ Database schema upgraded to v5")

            # ----------------------------------------------------------------------
            #  Upgrade: v5 -> v6 (BirdID rarity index)
            # ----------------------------------------------------------------------
            if current_version == "5":
                print("🔄 Upgrading database schema from v5 to v6...")
                new_columns_v6 = [
                    ("rarity_index", "REAL"),
                ]
                with self._conn:
                    for col_name, col_type in new_columns_v6:
                        try:
                            self._conn.execute(
                                f"ALTER TABLE photos ADD COLUMN {col_name} {col_type}"
                            )
                        except sqlite3.OperationalError:
                            pass  # 列已存在，跳过
                    self._update_schema_version("6")
                current_version = "6"
                print("✅ Database schema upgraded to v6")

            # ----------------------------------------------------------------------
            #  Upgrade: v6 -> v7 (IUCN Red List category)
            # ----------------------------------------------------------------------
            if current_version == "6":
                print("🔄 Upgrading database schema from v6 to v7...")
                new_columns_v7 = [
                    ("iucn_category", "TEXT"),
                ]
                with self._conn:
                    for col_name, col_type in new_columns_v7:
                        try:
                            self._conn.execute(
                                f"ALTER TABLE photos ADD COLUMN {col_name} {col_type}"
                            )
                        except sqlite3.OperationalError:
                            pass  # 列已存在，跳过
                    self._update_schema_version("7")
                current_version = "7"
                print("✅ Database schema upgraded to v7")

            # ----------------------------------------------------------------------
            #  Upgrade: v7 -> v8 (GBIF 0-100 rarity score)
            # ----------------------------------------------------------------------
            if current_version == "7":
                print("🔄 Upgrading database schema from v7 to v8...")
                new_columns_v8 = [
                    ("gbif_rarity_100", "REAL"),
                ]
                with self._conn:
                    for col_name, col_type in new_columns_v8:
                        try:
                            self._conn.execute(
                                f"ALTER TABLE photos ADD COLUMN {col_name} {col_type}"
                            )
                        except sqlite3.OperationalError:
                            pass  # 列已存在，跳过
                    self._update_schema_version("8")
                current_version = "8"
                print("✅ Database schema upgraded to v8")

            # ----------------------------------------------------------------------
            #  Upgrade: v8 -> v9 (iRateBird species aesthetic index)
            # ----------------------------------------------------------------------
            if current_version == "8":
                print("🔄 Upgrading database schema from v8 to v9...")
                new_columns_v9 = [
                    ("aesthetic_index", "REAL"),
                ]
                with self._conn:
                    for col_name, col_type in new_columns_v9:
                        try:
                            self._conn.execute(
                                f"ALTER TABLE photos ADD COLUMN {col_name} {col_type}"
                            )
                        except sqlite3.OperationalError:
                            pass  # 列已存在，跳过
                    self._update_schema_version("9")
                current_version = "9"
                print("✅ Database schema upgraded to v9")

            # ----------------------------------------------------------------------
            #  Upgrade: v9 -> v10 (unconfirmed candidate species)
            # ----------------------------------------------------------------------
            if current_version == "9":
                print("🔄 Upgrading database schema from v9 to v10...")
                new_columns_v10 = [
                    ("alt_species_cn", "TEXT"),
                    ("alt_species_en", "TEXT"),
                    ("alt_confidence", "REAL"),
                ]
                with self._conn:
                    for col_name, col_type in new_columns_v10:
                        try:
                            self._conn.execute(
                                f"ALTER TABLE photos ADD COLUMN {col_name} {col_type}"
                            )
                        except sqlite3.OperationalError:
                            pass  # 列已存在，跳过
                    self._update_schema_version("10")
                current_version = "10"
                print("✅ Database schema upgraded to v10")

    def _update_schema_version(self, version):
        """更新数据库中的版本号（由调用方负责提交事务）"""
        with self._lock:
            self._conn.execute(
                "UPDATE meta SET value = ? WHERE key = 'schema_version'",
                (version,)
            )

    # ==========================================================================
    #  写入操作
    # ==========================================================================

    def insert_photo(self, data: dict) -> None:
        """
        插入或更新一条照片记录。

        如果 filename 已存在则更新，否则插入新记录。
        自动处理 CSV 兼容的数据格式转换（如 "yes"/"no" → 1/0）。

        Args:
            data: 照片数据字典，键为列名
        """
        cleaned = self._clean_data(data)
        now = _now_iso()
        cleaned.setdefault("created_at", now)
        cleaned["updated_at"] = now

        # 仅保留合法列
        columns = [k for k in cleaned if k in COLUMN_NAMES]
        values = [cleaned[k] for k in columns]

        placeholders = ", ".join(["?"] * len(columns))
        col_str = ", ".join(columns)

        # INSERT OR REPLACE
        update_clause = ", ".join(
            f"{c} = excluded.{c}" for c in columns if c != "filename"
        )

        sql = (
            f"INSERT INTO photos ({col_str}) VALUES ({placeholders}) "
            f"ON CONFLICT(filename) DO UPDATE SET {update_clause}"
        )

        with self._lock:
            self._conn.execute(sql, values)
            self._safe_commit()

    def insert_photos_batch(self, photos: List[dict]) -> int:
        """
        批量插入或更新照片记录。

        使用事务包裹，性能优于逐条插入。

        Args:
            photos: 照片数据字典列表

        Returns:
            成功插入/更新的记录数
        """
        if not photos:
            return 0

        now = _now_iso()
        count = 0

        with self._lock:
            with self._conn:
                for data in photos:
                    cleaned = self._clean_data(data)
                    cleaned.setdefault("created_at", now)
                    cleaned["updated_at"] = now

                    columns = [k for k in cleaned if k in COLUMN_NAMES]
                    values = [cleaned[k] for k in columns]

                    placeholders = ", ".join(["?"] * len(columns))
                    col_str = ", ".join(columns)

                    update_clause = ", ".join(
                        f"{c} = excluded.{c}" for c in columns if c != "filename"
                    )

                    sql = (
                        f"INSERT INTO photos ({col_str}) VALUES ({placeholders}) "
                        f"ON CONFLICT(filename) DO UPDATE SET {update_clause}"
                    )

                    self._conn.execute(sql, values)
                    count += 1

        return count

    # ==========================================================================
    #  查询操作
    # ==========================================================================

    def get_photo(self, filename: str) -> Optional[dict]:
        """
        按 filename 查询单条记录。

        Args:
            filename: 照片文件名（不含扩展名）

        Returns:
            照片数据字典，未找到返回 None
        """
        with self._lock:
            cursor = self._conn.execute(
                "SELECT * FROM photos WHERE filename = ?", (filename,)
            )
            row = cursor.fetchone()
            return dict(row) if row else None

    def get_all_photos(self) -> List[dict]:
        """
        获取所有照片记录。

        Returns:
            照片数据字典列表
        """
        with self._lock:
            cursor = self._conn.execute("SELECT * FROM photos ORDER BY filename")
            return [dict(row) for row in cursor.fetchall()]

    def get_bird_photos(self) -> List[dict]:
        """
        获取所有有鸟的照片记录（has_bird=1）。

        Returns:
            有鸟照片数据字典列表
        """
        with self._lock:
            cursor = self._conn.execute(
                "SELECT * FROM photos WHERE has_bird = 1 ORDER BY filename"
            )
            return [dict(row) for row in cursor.fetchall()]

    def get_photos_by_rating(self, rating: int) -> List[dict]:
        """
        按评分查询照片。

        Args:
            rating: 评分 (-1/0/1/2/3)

        Returns:
            照片数据字典列表
        """
        with self._lock:
            cursor = self._conn.execute(
                "SELECT * FROM photos WHERE rating = ? ORDER BY filename",
                (rating,)
            )
            return [dict(row) for row in cursor.fetchall()]

    def get_photos_by_burst_id(self, burst_id: int, **kwargs) -> List[dict]:
        """
        按 burst_id 查询同组所有连拍照片。
        **kwargs 仅用于与 MergedReportDB 签名兼容，在此忽略。

        Args:
            burst_id: 连拍组 ID

        Returns:
            该组所有照片的数据字典列表，按 burst_position / filename 排序
        """
        with self._lock:
            cursor = self._conn.execute(
                "SELECT * FROM photos WHERE burst_id = ? ORDER BY burst_position, filename",
                (burst_id,),
            )
            return [dict(row) for row in cursor.fetchall()]

    def get_distinct_species(self, use_en: bool = False, ratings: list = None,
                             foldered_only: bool = False) -> List[str]:
        """
        获取数据库中去重后的鸟种名称列表（用于结果浏览器筛选下拉框）。

        Args:
            use_en: True 使用英文鸟种列，False 使用中文鸟种列
            ratings: 若提供，只返回在这些星级下有照片的鸟种
            foldered_only: 只返回「磁盘上有自己目录」的鸟种（即有 2★以上照片的），
                与 ratings 叠加。用于结果浏览器下拉，剔除只有低星照片、
                因而从未建目录的鸟种。
                Only species that own a folder on disk (i.e. have a 2★+ photo).

        Returns:
            鸟种名称列表（已去重、去空值）
        """
        column = "bird_species_en" if use_en else "bird_species_cn"
        assert column in {"bird_species_en", "bird_species_cn"}, f"Invalid column: {column}"
        order_clause = f"{column} COLLATE NOCASE" if use_en else column

        where_clauses = [
            f"{column} IS NOT NULL",
            f"TRIM({column}) != ''",
            "rating != -1",
        ]
        params: List[Any] = []

        if isinstance(ratings, list):
            valid = [r for r in ratings if r != -1]
            if valid:
                placeholders = ", ".join(["?"] * len(valid))
                where_clauses.append(f"rating IN ({placeholders})")
                params.extend(valid)

        if foldered_only:
            where_clauses.append(
                f"{column} IN (SELECT {column} FROM photos "
                f"WHERE {column} IS NOT NULL AND TRIM({column}) != '' AND rating >= ?)"
            )
            params.append(_FOLDERED_MIN_RATING)

        where_sql = " AND ".join(where_clauses)
        with self._lock:
            cursor = self._conn.execute(
                f"SELECT DISTINCT {column} FROM photos WHERE {where_sql} ORDER BY {order_clause}",
                params
            )
            return [row[0] for row in cursor.fetchall()]

    def get_photos_by_filters(self, filters: Optional[dict] = None) -> List[dict]:
        """
        按结果浏览器筛选条件查询照片。

        支持的 filters 键：
            - ratings: List[int]
            - focus_statuses: List[str]
            - is_flying: List[int]
            - bird_species_cn / bird_species_en: str
            - sort_by: filename | sharpness_desc | aesthetic_desc
            - picked_only: bool (如果为 True，则在结果集中筛选出 adj_topiq 和 adj_sharpness 均排名前 25% 的照片)
        """
        filters = filters or {}

        where_clauses = []
        params: List[Any] = []

        ratings = filters.get("ratings")

        if isinstance(ratings, list):
            if not ratings:
                return []
            placeholders = ", ".join(["?"] * len(ratings))
            where_clauses.append(f"rating IN ({placeholders})")
            params.extend(ratings)

        # 对焦 / 飞行为 NULL 表示「没有这项信息」（低分照片常见，用户手动把它
        # 改成高星级后依旧是 NULL）。这两个筛选只判断有信息的照片，NULL 一律
        # 放行——此前只在选了 0 星时放行，于是手动改成 4★ 的照片在任何筛选组合
        # 下都不出现（#159）。
        # NULL focus / flight means "no data" (typical of low-rated shots, and it
        # stays NULL after the user re-rates the photo). These filters only judge
        # photos that have the data; NULL always passes. It used to pass only when
        # 0★ was selected, so a photo re-rated 0★→4★ vanished from every filter
        # combination (#159).
        focus_statuses = filters.get("focus_statuses")
        if isinstance(focus_statuses, list):
            if not focus_statuses:
                return []
            placeholders = ", ".join(["?"] * len(focus_statuses))
            where_clauses.append(
                f"(focus_status IN ({placeholders}) OR focus_status IS NULL "
                f"OR focus_status = '')")
            params.extend(focus_statuses)

        is_flying = filters.get("is_flying")
        if isinstance(is_flying, list):
            if not is_flying:
                return []
            placeholders = ", ".join(["?"] * len(is_flying))
            where_clauses.append(
                f"(is_flying IN ({placeholders}) OR is_flying IS NULL)")
            params.extend(is_flying)

        species_col = None
        species_val = None
        if "bird_species_en" in filters:
            species_col = "bird_species_en"
            species_val = filters.get("bird_species_en")
        elif "bird_species_cn" in filters:
            species_col = "bird_species_cn"
            species_val = filters.get("bird_species_cn")

        if isinstance(species_val, str) and species_val.strip():
            assert species_col in {"bird_species_en", "bird_species_cn"}, f"Invalid column: {species_col}"
            if species_val.strip() == SPECIES_FILTER_OTHER:
                # 「其他鸟类」：没有自己鸟种目录的照片——未识别的，加上只有低星
                # 照片、因而从未建目录的鸟种（如仅有一张 0★ 的塞舌尔花蜜鸟）。
                # 与各鸟种条目构成不重不漏的划分，保证没有照片从鸟种维度消失。
                # "Other birds": photos with no species folder of their own —
                # unidentified ones plus species whose photos are all below 2★.
                # Together with the per-species entries this partitions the library.
                where_clauses.append(
                    f"({species_col} IS NULL OR TRIM({species_col}) = '' "
                    f"OR {species_col} NOT IN (SELECT {species_col} FROM photos "
                    f"WHERE {species_col} IS NOT NULL AND TRIM({species_col}) != '' "
                    f"AND rating >= ?))"
                )
                params.append(_FOLDERED_MIN_RATING)
            else:
                where_clauses.append(f"{species_col} = ?")
                params.append(species_val.strip())

        # 精选(picked):直接用选鸟时写入的持久旗标列(3★ 中美学∩锐度 top% 的交集)。
        # 旧目录(未重跑选鸟)该列全为 0,需重跑后才有结果。
        if filters.get("picked_only", False):
            where_clauses.append("picked = 1")

        where_sql = ""
        if where_clauses:
            where_sql = "WHERE " + " AND ".join(where_clauses)

        # Determine sort order
        sort_by = filters.get("sort_by") or "filename"
        # 精选恒置顶：picked 是「3★ 中锐度 top% ∩ 美学 top%」的交集，比任何单项
        # 指标都强，但按单项排序时它必然被"该项很高、另一项不够"的照片挤散
        # （实测 12 张精选在锐度排序下落在第 2/4/8/…/44 名，罕见度排序下更散到
        # 第 120 名），等于把精选这个结论稀释掉了。故把它提为首要排序键，组内
        # 再按用户选择的维度排。
        # 文件名排序不置顶：它的唯一用途是还原拍摄顺序，插队会毁掉这个语义。
        # Picked photos sort first: `picked` is the intersection of the top-%
        # sharpness and aesthetics ranks among 3★ shots — a stronger signal than
        # either axis alone, yet sorting by one axis scatters them (measured:
        # ranks 2/4/8/…/44 by sharpness, up to 120 by rarity). Filename order is
        # left untouched since its whole purpose is chronological browsing.
        picked_first = "COALESCE(picked, 0) DESC, "
        # 锐度/美学排序与详情面板、题注显示的数字同口径（ISO 折算后的头部锐度、原始美学分），
        # 列表里的数字才会按顺序排列。头部锐度的 ISO 折算要用对数，SQLite 不一定编译了
        # 数学函数，故查出后在 Python 里排序（见下方 sharpness_desc 分支）。
        # Sharpness/aesthetics sort on the displayed basis so the numbers line up;
        # the ISO normalization needs log2, so sharpness is sorted in Python below.
        if sort_by in ("sharpness_desc", "rating_desc"):
            order_sql = "ORDER BY filename ASC"
        elif sort_by == "aesthetic_desc":
            order_sql = f"ORDER BY {picked_first}COALESCE(nima_score, -1e99) DESC, filename ASC"
        elif sort_by == "rarity_desc":
            # V4.2.7: 按 GBIF 罕见度降序（最罕见在前）— 无 GBIF 数据的排最后
            order_sql = f"ORDER BY {picked_first}COALESCE(gbif_rarity_100, -1e99) DESC, filename ASC"
        elif sort_by == "species_beauty_desc":
            # V9: 按鸟种颜值(iRateBird)降序 — 无数据排最后
            # V9: sort by species beauty (iRateBird) desc — missing data last
            order_sql = f"ORDER BY {picked_first}COALESCE(aesthetic_index, -1e99) DESC, filename ASC"
        else:
            order_sql = "ORDER BY filename ASC"

        sql = f"SELECT * FROM photos {where_sql} {order_sql}"

        with self._lock:
            cursor = self._conn.execute(sql, params)
            results = [dict(row) for row in cursor.fetchall()]

        if sort_by in ("sharpness_desc", "rating_desc"):
            from core.iso_sharpness import display_head_sharpness

            def _sharp_key(row: dict) -> tuple:
                v = display_head_sharpness(row)
                return (-int(row.get("picked") or 0),
                        -(v if v is not None else -1e99),
                        row.get("filename") or "")

            def _rating_key(row: dict) -> tuple:
                # 星级排序（#137）：星级高→低（缺失按 -1 无鸟），同星级内沿用锐度排序
                # 的键，精选仍在本档最前。手动升的 4★/5★ 因此排在最上面。
                # Rating sort (#137): rating high→low (missing = -1), then the
                # sharpness key within each tier, picked first.
                r = row.get("rating")
                return (-(int(r) if r is not None else -1),) + _sharp_key(row)

            results.sort(key=_rating_key if sort_by == "rating_desc" else _sharp_key)

        return results

    # ==========================================================================
    #  纠错样本（correction submission）
    # ==========================================================================

    def insert_correction(self, data: dict) -> None:
        """
        插入一条纠错记录（每次「改鸟种」事件一条）。

        参数 / Args:
            data: 键含 filename, wrong_cn, wrong_en, corrected_model_class_id,
                  corrected_cn, corrected_en, birdid_confidence。created_at 自动填。
        """
        cols = ("filename", "wrong_cn", "wrong_en", "corrected_model_class_id",
                "corrected_cn", "corrected_en", "birdid_confidence", "created_at")
        row = {k: data.get(k) for k in cols}
        row["created_at"] = _now_iso()
        placeholders = ", ".join(["?"] * len(cols))
        col_str = ", ".join(cols)
        sql = f"INSERT INTO corrections ({col_str}) VALUES ({placeholders})"
        with self._lock:
            self._conn.execute(sql, [row[c] for c in cols])
            self._safe_commit()

    def get_corrections(self) -> List[dict]:
        """返回全部纠错记录，按 created_at 升序。"""
        with self._lock:
            cursor = self._conn.execute(
                "SELECT * FROM corrections ORDER BY created_at, id"
            )
            return [dict(r) for r in cursor.fetchall()]

    def get_photos_by_species(
        self,
        cn: Optional[str] = None,
        en: Optional[str] = None,
        exclude_filename: Optional[str] = None,
    ) -> List[dict]:
        """
        查当前项目内同鸟种、可当正样本的照片（has_bird=1 且 rating!=-1）。

        cn 优先；cn 为空时用 en。exclude_filename 排除被改正图自身。
        """
        col = None
        val = None
        if cn and cn.strip():
            col, val = "bird_species_cn", cn.strip()
        elif en and en.strip():
            col, val = "bird_species_en", en.strip()
        if col is None:
            return []
        assert col in {"bird_species_cn", "bird_species_en"}
        sql = (
            f"SELECT * FROM photos WHERE {col} = ? AND has_bird = 1 "
            "AND rating != -1"
        )
        params: List[Any] = [val]
        if exclude_filename:
            sql += " AND filename != ?"
            params.append(exclude_filename)
        sql += " ORDER BY filename"
        with self._lock:
            cursor = self._conn.execute(sql, params)
            return [dict(r) for r in cursor.fetchall()]

    def get_statistics(self) -> dict:
        """
        获取评分统计信息。

        Returns:
            包含统计数据的字典，如:
            {
                "total": 217,
                "has_bird": 180,
                "flying": 15,
                "by_rating": {0: 50, 1: 60, 2: 45, 3: 25}
            }
        """
        stats = {}

        with self._lock:
            # 总数
            row = self._conn.execute("SELECT COUNT(*) FROM photos").fetchone()
            stats["total"] = row[0]

            # 有鸟数
            row = self._conn.execute(
                "SELECT COUNT(*) FROM photos WHERE has_bird = 1"
            ).fetchone()
            stats["has_bird"] = row[0]

            # 飞行数
            row = self._conn.execute(
                "SELECT COUNT(*) FROM photos WHERE is_flying = 1"
            ).fetchone()
            stats["flying"] = row[0]

            # 按评分统计
            cursor = self._conn.execute(
                "SELECT rating, COUNT(*) as cnt FROM photos GROUP BY rating ORDER BY rating"
            )
            stats["by_rating"] = {row[0]: row[1] for row in cursor.fetchall()}

        return stats

    def count(self) -> int:
        """返回总记录数。"""
        with self._lock:
            row = self._conn.execute("SELECT COUNT(*) FROM photos").fetchone()
            return row[0]

    def max_burst_id(self) -> Optional[int]:
        """
        返回库里最大的连拍组编号（增量选片据此给新连拍组续号）；没有连拍时为 None。
        持锁执行，供业务代码代替直接访问 _conn。

        返回:
        Optional[int]: 最大 burst_id，或 None

        Largest burst_id in the database (incremental culling continues the
        numbering from it), or None when there are no bursts. Runs under the
        lock so business code never touches _conn directly.
        """
        with self._lock:
            row = self._conn.execute(
                "SELECT MAX(burst_id) FROM photos WHERE burst_id IS NOT NULL"
            ).fetchone()
        if row is None or row[0] is None:
            return None
        return int(row[0])

    def exists(self) -> bool:
        """数据库文件是否存在。"""
        return os.path.exists(self.db_path)

    # ==========================================================================
    #  更新操作
    # ==========================================================================

    def update_photo(self, filename: str, data: dict) -> bool:
        """
        按 filename 更新指定字段。

        Args:
            filename: 照片文件名
            data: 要更新的字段字典（仅包含需要更新的字段）

        Returns:
            是否成功更新
        """
        cleaned = self._clean_data(data)
        cleaned["updated_at"] = _now_iso()

        # 仅保留合法列，排除 filename 和 id
        columns = [k for k in cleaned if k in COLUMN_NAMES and k not in ("filename", "id")]
        if not columns:
            return False

        values = [cleaned[k] for k in columns]
        set_clause = ", ".join(f"{c} = ?" for c in columns)

        sql = f"UPDATE photos SET {set_clause} WHERE filename = ?"
        values.append(filename)

        with self._lock:
            cursor = self._conn.execute(sql, values)
            self._safe_commit()
            return cursor.rowcount > 0

    def update_burst_ids(self, burst_map: dict) -> int:
        """
        批量更新照片的 burst_id 和 burst_position。
        
        Args:
            burst_map: 字典，格式为
                {filename: (burst_id, burst_position)} 或
                {(source_dir, filename): (burst_id, burst_position)}
            
        Returns:
            成功更新的记录数
        """
        if not burst_map:
            return 0
            
        updates = []
        now = _now_iso()
        for photo_key, (bid, pos) in burst_map.items():
            if isinstance(photo_key, tuple):
                filename = photo_key[-1]
            else:
                filename = photo_key
            if not filename:
                continue
            updates.append((bid, pos, now, filename))
            
        sql = """
        UPDATE photos 
        SET burst_id = ?, burst_position = ?, updated_at = ? 
        WHERE filename = ?
        """
        
        with self._lock:
            cursor = self._conn.executemany(sql, updates)
            self._safe_commit()
            return cursor.rowcount

    def clear_burst_ids(self) -> int:
        """清空全部连拍分组字段。"""
        sql = """
        UPDATE photos
        SET burst_id = NULL, burst_position = NULL, updated_at = ?
        WHERE burst_id IS NOT NULL OR burst_position IS NOT NULL
        """
        with self._lock:
            cursor = self._conn.execute(sql, [_now_iso()])
            self._safe_commit()
            return cursor.rowcount

    def delete_photo(self, filename: str) -> bool:
        """从 photos 表中删除指定文件名的记录。

        Args:
            filename: 照片文件名

        Returns:
            是否成功删除
        """
        sql = "DELETE FROM photos WHERE filename = ?"
        with self._lock:
            cursor = self._conn.execute(sql, [filename])
            self._safe_commit()
            return cursor.rowcount > 0

    def rename_photos(
        self,
        renames: List[Tuple[str, str, Dict[str, Optional[str]]]],
        drop: Tuple[str, ...] = (),
    ) -> None:
        """
        照片改名后把记录换到新主键，单个事务，全成或全不成。支持互换（A↔B）与链式
        （A→B、B→C）：filename 有唯一约束，先全部换成临时名，再换成目标名。

        参数:
            renames (List[Tuple[str, str, Dict[str, Optional[str]]]]):
                (旧主键, 新主键, 要一并更新的路径字段)
            drop (Tuple[str, ...]): 先删掉的失效记录（文件已不在、占着目标名）

        异常:
            sqlite3.Error: 目标名已被别的记录占用等，数据库保持原样

        Move records to their photos' new names in one transaction (all or nothing).
        Swaps and chains work: filename is UNIQUE, so every record first takes a
        temporary name. `drop` lists dead records that hold a target name. Raises
        sqlite3.Error (e.g. a target is taken) and leaves the database unchanged.
        """
        path_columns = ("original_path", "current_path", "temp_jpeg_path")
        now = _now_iso()
        token = uuid.uuid4().hex
        with self._lock:
            with self._conn:
                for key in drop:
                    self._conn.execute("DELETE FROM photos WHERE filename = ?", (key,))
                for table in ("photos", "corrections"):
                    self._conn.executemany(
                        f"UPDATE {table} SET filename = ? WHERE filename = ?",
                        [(f"{token}:{i}", old) for i, (old, _n, _p) in enumerate(renames)],
                    )
                for i, (_old, new, paths) in enumerate(renames):
                    columns = [c for c in path_columns if c in paths]
                    sets = "".join(f", {c} = ?" for c in columns)
                    self._conn.execute(
                        f"UPDATE photos SET filename = ?, updated_at = ?{sets} WHERE filename = ?",
                        [new, now, *(paths[c] for c in columns), f"{token}:{i}"],
                    )
                    self._conn.execute(
                        "UPDATE corrections SET filename = ? WHERE filename = ?",
                        (new, f"{token}:{i}"),
                    )

    def clear_cache_paths(self) -> int:
        """清空缓存相关路径字段（临时 JPG、调试裁切、YOLO 调试图）。"""
        with self._lock:
            cursor = self._conn.execute(
                "UPDATE photos SET debug_crop_path = NULL, temp_jpeg_path = NULL, yolo_debug_path = NULL"
            )
            self._safe_commit()
            return cursor.rowcount

    def clear_cache_paths_for_prefixes(self, filenames: List[str]) -> int:
        """
        仅清空指定照片前缀的缓存路径字段（用于增量模式清理本次临时缓存，保留历史缓存路径）。

        参数:
            filenames (List[str]): 照片前缀列表（photos.filename 列）

        返回:
            int: 受影响的行数

        Clear cache path columns only for the specified filename stems, preserving
        cached paths belonging to earlier incremental batches.
        """
        if not filenames:
            return 0
        total = 0
        chunk_size = 500
        with self._lock:
            for start in range(0, len(filenames), chunk_size):
                chunk = filenames[start:start + chunk_size]
                placeholders = ", ".join(["?"] * len(chunk))
                cursor = self._conn.execute(
                    f"UPDATE photos SET debug_crop_path = NULL, temp_jpeg_path = NULL, yolo_debug_path = NULL "
                    f"WHERE filename IN ({placeholders})",
                    chunk,
                )
                total += cursor.rowcount
            self._safe_commit()
        return total

    def get_existing_prefixes(self) -> set:
        """
        获取数据库中所有已记录的照片前缀集合。

        返回:
            set: photos.filename 集合

        Return the set of all photo filename stems currently stored in report.db.
        """
        with self._lock:
            cursor = self._conn.execute("SELECT filename FROM photos")
            return {row[0] for row in cursor.fetchall() if row[0]}

    # ==========================================================================
    #  元数据操作
    # ==========================================================================

    def get_meta(self, key: str) -> Optional[str]:
        """获取元数据值。"""
        with self._lock:
            cursor = self._conn.execute(
                "SELECT value FROM meta WHERE key = ?", (key,)
            )
            row = cursor.fetchone()
            return row[0] if row else None

    def set_meta(self, key: str, value: str) -> None:
        """设置元数据值。"""
        with self._lock:
            self._conn.execute(
                "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
                (key, value)
            )
            self._safe_commit()

    # ==========================================================================
    #  同步预留
    # ==========================================================================

    def get_updated_since(self, since: str) -> List[dict]:
        """
        获取指定时间之后更新的记录（增量同步用）。

        Args:
            since: ISO 8601 时间字符串

        Returns:
            更新记录列表
        """
        with self._lock:
            cursor = self._conn.execute(
                "SELECT * FROM photos WHERE updated_at > ? ORDER BY updated_at",
                (since,)
            )
            return [dict(row) for row in cursor.fetchall()]

    # ==========================================================================
    #  连接管理
    # ==========================================================================

    def close(self) -> None:
        """关闭数据库连接。"""
        with self._lock:
            if self._conn:
                self._conn.close()
                self._conn = None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        self.close()
        return False

    # ==========================================================================
    #  内部方法
    # ==========================================================================

    def _safe_commit(self) -> None:
        """仅在存在活动事务时提交，兼容 autocommit 场景。"""
        if not self._conn:
            return
        try:
            if self._conn.in_transaction:
                self._conn.commit()
        except sqlite3.OperationalError as e:
            # 某些运行时在 autocommit 下会抛 "no transaction is active"
            if "no transaction is active" in str(e).lower():
                return
            raise

    @staticmethod
    def _clean_data(data: dict) -> dict:
        """
        清洗输入数据，处理 CSV 兼容格式转换。

        转换规则：
        - "yes"/"no" → 1/0（仅对 has_bird, is_flying 字段）
        - "-" 或空字符串 → None
        - 数值字符串 → 对应的 float/int
        """
        cleaned = {}
        for key, value in data.items():
            # 跳过非法列名
            if key not in COLUMN_NAMES:
                continue

            # 布尔/yes-no 字段（优先处理，"-"/None/空 → 0）
            if key in ("has_bird", "is_flying"):
                if value is None or value == "-" or value == "":
                    cleaned[key] = 0
                elif isinstance(value, str):
                    cleaned[key] = 1 if value.lower() in ("yes", "1", "true") else 0
                else:
                    cleaned[key] = 1 if value else 0
                continue

            # 鸟框只收 format_bird_bbox 生成的文本，其他类型（如列表）存 NULL，免得写库报错
            # bird_bbox only takes format_bird_bbox text; anything else (e.g. a list) becomes NULL
            if key == "bird_bbox" and not isinstance(value, str):
                cleaned[key] = None
                continue

            # 处理 None 和占位符
            if value is None or value == "-" or value == "":
                cleaned[key] = None
                continue

            # 数值字段
            if key in ("confidence", "head_sharp", "left_eye", "right_eye",
                        "beak", "nima_score", "flight_conf", "focus_x",
                        "focus_y", "adj_sharpness", "adj_topiq",
                        # V2: 新增数值字段
                        "focal_length", "gps_latitude", "gps_longitude",
                        "gps_altitude", "birdid_confidence"):
                try:
                    cleaned[key] = float(value)
                except (ValueError, TypeError):
                    cleaned[key] = None
                continue

            # 整数字段
            if key in ("rating", "iso", "focal_length_35mm"):
                try:
                    cleaned[key] = int(float(value))
                except (ValueError, TypeError):
                    cleaned[key] = 0 if key == "rating" else None
                continue

            # 文本字段直接使用（包括 V2 新增的文本字段）
            # shutter_speed, aperture, camera_model, lens_model,
            # title, caption, city, state_province, country,
            # date_time_original, bird_species_cn, bird_species_en, exposure_status
            cleaned[key] = value

        return cleaned


# 鸟种筛选哨兵值：代表「其他鸟类」——没有自己鸟种目录的照片（未识别的，
# 以及只有低星照片、因而从未建目录的鸟种）。用不可能是鸟名的字符串，避免
# 与真实鸟种冲突；中英文界面共用同一个值。
# Sentinel for the "other birds" species filter: photos without a species
# folder of their own (unidentified ones, plus species whose photos are all
# below 2★ and therefore never foldered). Shared by both UI languages.
SPECIES_FILTER_OTHER = "__superpicky_other_birds__"

# 「有目录的鸟种」判据：存在 2★以上照片。与 core/folder_layout.py 的规则
# （低星一律归「其他鸟类」，即使已识别出鸟种）严格对应。
# A species is "foldered" iff it has at least one 2★+ photo, mirroring the
# rule in core/folder_layout.py.
_FOLDERED_MIN_RATING = 2

def format_bird_bbox(x, y, w, h, width, height):
    """
    像素框 → bird_bbox 文本 "x,y,w,h,W,H"（框按图像宽高归一化并裁到 0-1，W,H 为图像像素尺寸）。
    Pixel box to bird_bbox text "x,y,w,h,W,H" (box normalized and clamped to 0-1, W,H the
    image's pixel size).

    返回 / Returns:
        str | None: 输入无效（空值、非正宽高）时为 None / None for invalid input.
    """
    try:
        x, y, w, h, width, height = (float(v) for v in (x, y, w, h, width, height))
    except (TypeError, ValueError):
        return None
    if width <= 0 or height <= 0 or w <= 0 or h <= 0:
        return None
    x0 = min(max(x / width, 0.0), 1.0)
    y0 = min(max(y / height, 0.0), 1.0)
    x1 = min(max((x + w) / width, 0.0), 1.0)
    y1 = min(max((y + h) / height, 0.0), 1.0)
    if x1 <= x0 or y1 <= y0:
        return None
    return f"{x0:.4f},{y0:.4f},{x1 - x0:.4f},{y1 - y0:.4f},{int(width)},{int(height)}"


def format_bird_head(
    eye: Optional[Tuple[float, float]],
    beak: Optional[Tuple[float, float]],
    width: float,
    height: float,
) -> Optional[str]:
    """
    可见的眼、喙像素坐标 → bird_head 文本；看不见的点传 None。
    Visible eye / beak pixel points to bird_head text; pass None for a hidden point.

    参数 / Parameters:
        eye: 眼的像素坐标 / eye point in pixels
        beak: 喙的像素坐标 / beak point in pixels
        width, height: 图像像素尺寸 / image size in pixels

    返回 / Returns:
        Optional[str]: "x,y" 或 "x,y,bx,by"；两点都没有或尺寸无效时为 None /
                       None when neither point is known or the size is invalid
    """
    if not width or not height or width <= 0 or height <= 0:
        return None
    points = [p for p in (eye, beak) if p is not None]
    if not points:
        return None
    return ",".join(
        f"{min(max(v / size, 0.0), 1.0):.4f}" for p in points for v, size in zip(p, (width, height))
    )


def _now_iso() -> str:
    """返回当前 UTC 时间的 ISO 8601 字符串。"""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
