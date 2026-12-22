# -*- coding: utf-8 -*-
"""
选片结果的写回操作：改星级、改鸟种（含整种合并）——无 Qt 依赖。

旧的结果浏览器（ui/results_browser_window.py）与命令行写回命令
（superpicky_cli.py 的 set-rating / set-species / merge-species）共用这里的实现。
SuperPicky 5 把 Birdsville 当结果浏览器以后，Birdsville 经命令行写回，
两条入口必须得到完全相同的结果：report.db、照片元数据、文件所在目录三者一致。

每个写回操作都按同一个顺序：先写库 → 再搬文件（连拍组按 #173 整组搬）→
最后在搬完后的新路径上写元数据。顺序不能反：以前写元数据与搬文件并发，
搬走的 .xmp 边车还是旧星级（见 move_then_write_rating）。

Write-back operations on culling results: change rating and change species
(including whole-species merge), with no Qt dependency. The legacy results
browser and the CLI write-back commands share this code, so both entry points
leave report.db, the photo metadata and the folder layout in the same state.
Every operation writes the DB, then moves files (bursts move as a group, #173),
then writes metadata at the post-move path.
"""

import json
import os
import unicodedata
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

# report.db 里存相对路径的字段；解析时统一拼成绝对路径
# Path columns stored relative in report.db; resolved to absolute paths
PATH_KEYS = ('original_path', 'current_path', 'temp_jpeg_path',
             'debug_crop_path', 'yolo_debug_path')

# 写回命令允许的星级：0-5。-1（无鸟）不是星级，是「标记为无鸟」——它还要清鸟名、
# 改 has_bird，走的是另一条流程，这里不接受。
# Ratings accepted by the write-back: 0-5. -1 ("no bird") is a separate flow
# that also clears the species and has_bird, so it is not accepted here.
MIN_RATING = 0
MAX_RATING = 5

Logger = Callable[[str], None]


def _default_log(message: str) -> None:
    """
    写一行日志（走 tools.utils.log_message，打包版也能在日志文件里看到）。

    参数 / Parameters:
        message (str): 日志内容 / The log line.

    Write one log line through tools.utils.log_message.
    """
    from tools.utils import log_message
    log_message(message)


# ============================================================
#  定位照片 / Locating photos
# ============================================================

def resolve_photo_paths(row: Dict[str, Any], base_dir: str) -> Dict[str, Any]:
    """
    把 report.db 的一行转成「路径都是绝对路径」的照片字典。

    与浏览器 _resolve_photo_paths 的单库分支一致：相对路径拼到批次根目录上，
    并记下 ``_base_dir``，搬文件时用它当根。

    参数 / Parameters:
        row (Dict[str, Any]): report.db 的一行 / One report.db row.
        base_dir (str): 批次根目录（.superpicky 所在目录）/ Batch root.

    返回 / Returns:
        Dict[str, Any]: 新字典，原行不变 / A new dict; the row is untouched.

    Turn a report.db row into a photo dict with absolute paths, matching the
    browser's single-DB resolution, and remember the batch root as _base_dir.
    """
    resolved = dict(row)
    resolved['_base_dir'] = base_dir
    for key in PATH_KEYS:
        val = row.get(key)
        if val and not os.path.isabs(val):
            resolved[key] = os.path.join(base_dir, val)
    return resolved


def _name_candidates(name: str) -> List[str]:
    """
    由用户给的名字推出可能的 report.db 主键（filename 列存的是不带扩展名的文件名）。

    依次尝试：原样、去掉目录、去掉扩展名。传进来的可能是文件名、带扩展名的
    文件名或完整路径（Birdsville 传路径最方便）。

    参数 / Parameters:
        name (str): 文件名、主干或路径 / A filename, stem or path.

    返回 / Returns:
        List[str]: 去重后的候选键，按优先级排列 / De-duplicated candidate keys.

    Candidate report.db keys for a user-given name: as given, its basename,
    and its basename without extension.
    """
    out: List[str] = []
    raw = (name or "").strip()
    base = os.path.basename(raw.replace('\\', '/').rstrip('/')) if raw else ""
    stem = os.path.splitext(base)[0] if base else ""
    for key in (raw, base, stem):
        if key and key not in out:
            out.append(key)
    return out


def find_photos(report_db, base_dir: str,
                names: Iterable[str]) -> Tuple[List[Dict[str, Any]], List[str]]:
    """
    按名字在 report.db 里找照片，返回解析好路径的照片字典与找不到的名字。

    先按主键精确找；找不到再不分大小写比一次（Birdsville 按小写主干匹配记录，
    Windows 上大小写也不可靠）。同一张照片被重复点名只返回一次。

    参数 / Parameters:
        report_db: ReportDB 实例 / A ReportDB instance.
        base_dir (str): 批次根目录 / Batch root.
        names (Iterable[str]): 文件名、主干或路径 / Filenames, stems or paths.

    返回 / Returns:
        Tuple[List[Dict[str, Any]], List[str]]: (照片列表, 找不到的名字)
            / (photos, names that matched nothing).

    Look photos up by name (exact key first, then case-insensitive); each
    photo is returned once even if named twice.
    """
    photos: List[Dict[str, Any]] = []
    missing: List[str] = []
    seen = set()
    lower_index: Optional[Dict[str, Dict[str, Any]]] = None

    for name in names:
        row = None
        candidates = _name_candidates(name)
        for key in candidates:
            row = report_db.get_photo(key)
            if row:
                break
        if row is None and candidates:
            if lower_index is None:
                lower_index = {}
                for r in report_db.get_all_photos():
                    fn = (r.get("filename") or "").lower()
                    if fn and fn not in lower_index:
                        lower_index[fn] = r
            for key in candidates:
                row = lower_index.get(key.lower())
                if row:
                    break
        if row is None:
            missing.append(name)
            continue
        key = row.get("filename")
        if key in seen:
            continue
        seen.add(key)
        photos.append(resolve_photo_paths(row, base_dir))
    return photos, missing


def photos_of_species(photos: List[Dict[str, Any]], species_cn: str,
                      species_en: str) -> List[Dict[str, Any]]:
    """
    从照片池里挑出某个鸟种的全部照片（整种合并的目标集）。

    中文名优先匹配；没有中文名时（英文环境处理的批次）退回英文名。两个名字
    都为空时返回空列表——空名不是一个鸟种。

    参数 / Parameters:
        photos (List[Dict[str, Any]]): 照片字典列表 / Photo dicts.
        species_cn (str): 中文鸟名 / Chinese name.
        species_en (str): 英文鸟名 / English name.

    返回 / Returns:
        List[Dict[str, Any]]: 同鸟种的照片，保持原顺序 / Matches, in order.

    Pick every photo of one species; the Chinese name wins, falling back to
    the English name. Empty names never match.
    """
    cn = (species_cn or "").strip()
    en = (species_en or "").strip()
    if cn:
        key, expected = "bird_species_cn", cn
    elif en:
        key, expected = "bird_species_en", en
    else:
        return []
    return [p for p in photos if (p.get(key) or "").strip() == expected]


def species_folder_bird_name(photo: Dict[str, Any], lang: str) -> str:
    """
    按界面语言取鸟种目录名，与处理流程建目录的规则一致。

    参数 / Parameters:
        photo (Dict[str, Any]): 照片字典 / Photo dict.
        lang (str): 界面语言代码，如 zh_CN / Language code such as zh_CN.

    返回 / Returns:
        str: 目录名，无鸟名时为空串 / Folder name, "" without a species.

    The species folder name in the UI language, matching the pipeline.
    """
    from tools.zh_convert import species_folder_name
    return species_folder_name(photo.get("bird_species_cn"),
                               photo.get("bird_species_en"), lang)


# ============================================================
#  改星级 / Change rating
# ============================================================

def _outside_folder(dir_path: str, photo: Dict[str, Any]) -> bool:
    """
    照片文件存在、但在照片文件夹之外（report.db 被改过，或文件夹是别人给的）。

    参数 / Parameters:
        dir_path (str): 批次根目录 / Batch root.
        photo (Dict[str, Any]): 路径为绝对路径的照片字典 / Photo with absolute paths.

    返回 / Returns:
        bool: True 表示不能搬也不能写 / True when it must be left alone.

    The photo's file exists but lies outside the photo folder.
    """
    from core.directory_reset import lies_inside
    path = photo.get("current_path") or photo.get("original_path") or ""
    return bool(path) and os.path.exists(path) and not lies_inside(path, dir_path)


def move_then_write_rating(
    dir_path: str,
    photo: Dict[str, Any],
    new_rating: int,
    bird_name: str,
    layout: str,
    report_db,
    db_key,
    caption: Optional[str] = None,
    writer=None,
    log: Optional[Logger] = None,
    pick: Optional[int] = 0,
) -> Dict[str, Any]:
    """
    先按新星级搬文件，再在搬完后的路径上写星级与题注（同步执行，调用方负责串行）。

    两步必须在同一线程里按这个顺序做：以前写元数据与移动是两个并发线程，移动常常
    先把 RAW 和 .xmp 边车搬进「4星_精华」，exiftool 却还在写旧目录的 .xmp——于是
    搬走的边车仍是 3★（Lightroom 读到 3★），旧目录只留下 ``*.xmp_exiftool_tmp``
    或一个孤儿 .xmp（2026-10-20 实拍批次 5 张全中）。移动后 core 会把
    photo["current_path"] 更新为新路径，写元数据用的就是它。

    搬文件规则见 core.rating_mover.move_photo_on_metadata_change：未整理（根目录）
    的照片不动；连拍组整组随组内最高星级搬（#173）。写元数据遵守
    metadata_write_mode 与各字段开关（set_rating_and_pick 内部判断）。

    参数 / Parameters:
        dir_path (str): 批次根目录 / Batch root.
        photo (Dict[str, Any]): 照片字典（current_path 为绝对路径，会被就地更新）
            / Photo dict, updated in place with the new path.
        new_rating (int): 新星级 / New rating.
        bird_name (str): 鸟种目录名 / Species folder name.
        layout (str): 目录布局 / Folder layout.
        report_db: 搬完后更新路径 / DB that receives the new path.
        db_key: DB 主键 / DB key.
        caption (Optional[str]): 新题注，None 表示不改 / New caption, None = unchanged.
        writer: 元数据写入器，默认取常驻 ExifToolManager / Metadata writer.
        log (Optional[Logger]): 日志函数，默认 log_message / Log function.
        pick (Optional[int]): 旗标。0（默认，旧浏览器一直如此）写「无旗标」，会清掉
            已有的留用 / 排除旗标；None 表示不碰旗标——命令行写回用它，否则用户在
            Birdsville 里打的旗标会被改星级顺手抹掉。
            Flag to write: 0 (default, the legacy browser's behaviour) writes
            "no flag" and clears an existing one; None leaves flags alone, which
            the CLI write-back uses so Birdsville flags survive a rating change.

    返回 / Returns:
        Dict[str, Any]: ``{"moved": bool, "path": str, "written": bool,
            "error": Optional[str]}``；error 为 move_failed / file_missing /
            write_failed / outside_folder 之一。

    Move by the new rating, then write rating + caption at the post-move path,
    synchronously (callers serialize). Never raises; failures are logged and
    reported in the result.
    """
    from core.rating_mover import move_photo_on_metadata_change

    log = log or _default_log
    result: Dict[str, Any] = {"moved": False, "path": "", "written": False, "error": None}
    try:
        result["moved"] = bool(move_photo_on_metadata_change(
            dir_path, photo, new_rating, bird_name, layout, report_db, db_key
        ))
    except Exception as e:
        log(f"[rating_mover] move failed: {e}")
        result["error"] = "move_failed"
    # 移动失败或无需移动时 current_path 不变，照样写在原处
    # On a failed or skipped move current_path is unchanged; write in place
    path = photo.get("current_path") or photo.get("original_path") or ""
    result["path"] = path
    if not path or not os.path.exists(path):
        log(f"[rating_mover] metadata write skipped, file missing: {path}")
        result["error"] = result["error"] or "file_missing"
        return result
    if _outside_folder(dir_path, photo):
        log(f"[rating_mover] metadata write skipped, outside the photo folder: {path}")
        result.update(path="", error="outside_folder")
        return result
    try:
        if writer is None:
            from tools.exiftool_manager import get_exiftool_manager
            writer = get_exiftool_manager()
        # pick 为默认 0 时不显式传，调用形状与旧浏览器完全相同
        # The default pick (0) is not passed, keeping the legacy call shape
        extra = {} if pick == 0 else {"pick": pick}
        result["written"] = bool(writer.set_rating_and_pick(
            path, new_rating, caption=caption, **extra))
        if not result["written"]:
            result["error"] = result["error"] or "write_failed"
    except Exception as e:
        log(f"[rating_mover] metadata write failed for {path}: {e}")
        result["error"] = result["error"] or "write_failed"
    return result


def set_rating(
    dir_path: str,
    photo: Dict[str, Any],
    new_rating: int,
    report_db,
    translate: Callable[..., str],
    lang: str,
    layout: str,
    writer=None,
    log: Optional[Logger] = None,
    pick: Optional[int] = 0,
) -> Dict[str, Any]:
    """
    把一张照片改为新星级：写库（星级 + 题注首行）→ 搬文件 → 写元数据。

    与浏览器 _on_rating_changed 的结果一致：题注首行插入「手动改为 N★」，原评分
    说明保留在下方，否则题注还写着「3★ 优选」，与改后的星级自相矛盾。星级是逐张的，
    不扩散到连拍组其余照片；但连拍组的目录按组内最高星级整组搬（#173）。
    星级没变时什么都不做（不改题注、不碰文件）。

    参数 / Parameters:
        dir_path (str): 批次根目录 / Batch root.
        photo (Dict[str, Any]): find_photos 返回的照片字典，就地更新
            / A photo from find_photos, updated in place.
        new_rating (int): 新星级 0-5 / New rating 0-5.
        report_db: ReportDB 实例 / A ReportDB instance.
        translate (Callable[..., str]): 语言包取词函数（i18n.t）/ i18n.t.
        lang (str): 界面语言代码 / UI language code.
        layout (str): 目录布局 / Folder layout.
        writer: 元数据写入器 / Metadata writer.
        log (Optional[Logger]): 日志函数 / Log function.
        pick (Optional[int]): 旗标，见 move_then_write_rating；None 表示不碰旗标。
            默认 0：手动改星级 = 旗标作废（2026-12-17 用户拍板），XMP 写「无旗标」，
            report.db 的 picked（精选）也一并清 0，避免库里还是精选、Lightroom 里
            皇冠却没了。1 / -1 是用户改星级之后新打的旗标：XMP 照写，库里旧的精选
            仍然作废
            / Flag; see move_then_write_rating. None leaves flags alone. The
            default 0 voids the flag on a manual rating: the XMP gets "no flag"
            and report.db's picked is cleared too, so the two never disagree.
            1 / -1 is a flag set after the new rating: it goes to the XMP, and the
            old pick in report.db is voided all the same.

    返回 / Returns:
        Dict[str, Any]: ``{"file", "rating", "previous", "changed", "moved",
            "path", "written", "error"}``。

    异常 / Raises:
        ValueError: 星级不在 0-5 / Rating outside 0-5.

    Change one photo's rating: DB (rating + caption first line), then move,
    then metadata. A no-op when the rating is unchanged.
    """
    rating = int(new_rating)
    if not MIN_RATING <= rating <= MAX_RATING:
        raise ValueError(f"rating must be {MIN_RATING}-{MAX_RATING}, got {new_rating}")

    db_key = photo.get("filename")
    previous = photo.get("rating")
    outcome: Dict[str, Any] = {
        "file": db_key, "rating": rating, "previous": previous,
        "changed": False, "moved": False,
        "path": photo.get("current_path") or photo.get("original_path") or "",
        "written": False, "error": None,
    }
    if previous is not None and int(previous) == rating:
        return outcome
    if _outside_folder(dir_path, photo):
        outcome["error"] = "outside_folder"
        return outcome

    from core.rating_caption import mark_manual_change
    caption = mark_manual_change(photo.get("caption"), rating, translate)
    update: Dict[str, Any] = {"rating": rating, "caption": caption}
    if pick is not None:
        update["picked"] = 0
    report_db.update_photo(db_key, update)
    photo.update(update)
    outcome["changed"] = True

    io = move_then_write_rating(
        dir_path, photo, rating, species_folder_bird_name(photo, lang),
        layout, report_db, db_key, caption=caption, writer=writer, log=log,
        pick=pick,
    )
    outcome.update(io)
    return outcome


# ============================================================
#  标记「不是鸟」/ Mark as not a bird
# ============================================================

def mark_no_bird(
    dir_path: str,
    photo: Dict[str, Any],
    report_db,
    translate: Callable[..., str],
    lang: str,
    layout: str,
    write_keywords: bool,
    writer=None,
    log: Optional[Logger] = None,
) -> Dict[str, Any]:
    """
    把一张照片标为「不是鸟」：写库 → 搬文件 → 清掉文件里的鸟名并写星级。

    has_bird、鸟种、星级必须一起改：只改一样，误认的鸟种照样留在报告或目录里。
    人工确认过的鸟种锁也去掉，否则下次选片又会套回这个鸟名。只改这一张，不扩散到
    连拍组（同组别的帧可能真有鸟）。撤销方法是改成某个鸟种（change_species 会把
    has_bird 置回 1）。不记纠错样本。

    参数 / Parameters:
        dir_path (str): 批次根目录 / Batch root.
        photo (Dict[str, Any]): find_photos 返回的照片，就地更新
            / A photo from find_photos, updated in place.
        report_db: ReportDB 实例 / A ReportDB instance.
        translate (Callable[..., str]): 语言包取词函数（i18n.t）/ i18n.t.
        lang (str): 界面语言代码 / UI language code.
        layout (str): 目录布局 / Folder layout.
        write_keywords (bool): 是否同步清理关键字 / Whether species keywords are written.
        writer: 元数据写入器 / Metadata writer.
        log (Optional[Logger]): 日志函数 / Log function.

    返回 / Returns:
        Dict[str, Any]: ``{"file", "moved", "path", "error"}``；error 为 move_failed /
            file_missing / write_failed / outside_folder 之一或 None。

    Mark one photo as not a bird: DB, then move, then clear the species from the file and
    write the rating. Its confirmed-species lock goes too. Burst members are untouched;
    changing the species undoes it.
    """
    from core.directory_reset import lies_inside
    from core.rating_caption import mark_manual_change
    from core.rating_mover import _is_internal_cache_path
    from core.species_locks import remove_species_locks

    log = log or _default_log
    db_key = photo.get("filename")
    if _outside_folder(dir_path, photo):
        return {"file": db_key, "moved": False, "path": "", "error": "outside_folder"}
    # 清空之前先记下旧鸟名，写入器靠它认出该删哪个关键字
    # Keep the old name: the writer needs it to find the keyword to drop
    old_title = species_metadata_title(photo.get("bird_species_cn") or "",
                                       photo.get("bird_species_en") or "", lang)
    caption = mark_manual_change(photo.get("caption"), -1, translate)
    update: Dict[str, Any] = {
        "has_bird": 0, "rating": -1, "picked": 0, "species_locked": 0, "caption": caption,
        "bird_species_cn": None, "bird_species_en": None,
        "alt_species_cn": None, "alt_species_en": None, "alt_confidence": None,
        "burst_species_source": None,
    }
    report_db.update_photo(db_key, update)
    photo.update(update)
    error: Optional[str] = None
    try:
        remove_species_locks(dir_path, [db_key])
    except OSError as e:
        log(f"[species] lock removal failed: {e}")
        error = "write_failed"

    if writer is None:
        from tools.exiftool_manager import get_exiftool_manager
        writer = get_exiftool_manager()
    io = move_then_write_rating(dir_path, photo, -1, "", layout, report_db, db_key,
                                caption=caption, writer=writer, log=log)
    error = io["error"] or error
    # 配套 JPEG 是用户的文件才清；内部缓存预览不算。路径来自库，指到批次目录外的一律不写
    # The companion JPEG too, unless it is SuperPicky's own cached preview. The path comes
    # from the DB, so one that leaves the batch folder is never written
    files = [io["path"]]
    jpeg = photo.get("temp_jpeg_path") or ""
    if jpeg and jpeg != io["path"] and not _is_internal_cache_path(jpeg) and lies_inside(jpeg, dir_path):
        files.append(jpeg)
    for path in files:
        if not path or not os.path.exists(path):
            continue
        try:
            if path != io["path"]:
                writer.set_rating_and_pick(path, -1, caption=caption)
            if not writer.clear_species_metadata(path, old_title=old_title or None,
                                                 write_keywords=write_keywords):
                error = error or "write_failed"
        except Exception as e:
            log(f"[mark_no_bird] metadata write failed for {path}: {e}")
            error = error or "write_failed"
    return {"file": db_key, "moved": io["moved"], "path": io["path"], "error": error}


# ============================================================
#  删除后清记录 / Forget deleted photos
# ============================================================

def photo_file_exists(photo: Dict[str, Any]) -> bool:
    """
    照片文件是否还在磁盘上（current_path 优先，没有时用 original_path）。

    参数 / Parameters:
        photo (Dict[str, Any]): resolve_photo_paths 处理过的照片字典
            / A photo dict with absolute paths.

    返回 / Returns:
        bool: 文件存在为 True；两个路径都没有记录时也按「还在」处理（不敢删）
            / True if the file exists; also True when no path is recorded
            (unknown means keep).

    Whether the photo's file is still on disk (current_path first).
    """
    path = photo.get("current_path") or photo.get("original_path")
    if not path:
        return True
    return os.path.exists(path)


def forget_missing(report_db, photos: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    删掉「文件已不在磁盘上」的照片记录；文件还在的记录原样保留。

    给外部浏览器（Birdsville）删除照片之后用：它把照片移到废纸篓或永久删除，
    再调这里让 report.db 跟上，否则报告、eBird 导出、鸟种统计还会算进已删的
    照片。只删文件确实不在的记录，所以传错名字、或删除只成功了一部分，都不会
    误删还在的照片的记录；同一批照片重复调用也安全。与旧浏览器删除后的
    report_db.delete_photo 相同，只删这一行，不动连拍组其余成员。

    参数 / Parameters:
        report_db: ReportDB 实例 / A ReportDB instance.
        photos (List[Dict[str, Any]]): find_photos 返回的照片 / Photos from find_photos.

    返回 / Returns:
        List[Dict[str, Any]]: 每张一条 ``{"file", "forgotten", "error"}``
            / One outcome per photo.

    Drop the records of photos whose file is gone; keep the rest. Used after an
    external browser deleted photos, so reports and eBird exports stop counting
    them. Safe to repeat and safe against wrong names.
    """
    outcomes: List[Dict[str, Any]] = []
    for photo in photos:
        key = photo.get("filename")
        outcome = {"file": key, "forgotten": False, "error": None}
        if not photo_file_exists(photo):
            try:
                outcome["forgotten"] = bool(report_db.delete_photo(key))
            except Exception as e:
                outcome["error"] = f"error:{e}"
        outcomes.append(outcome)
    return outcomes


# ============================================================
#  照片改名 / Renamed photos
# ============================================================

def _path_id(path: str) -> str:
    """
    用来比较两个路径是否同一个文件的键：统一分隔符、大小写与 Unicode 组合形式。

    A key for comparing paths: separators, case and Unicode form are normalized.
    """
    return unicodedata.normalize("NFC", os.path.normpath(path)).lower()


def _rename_in_manifest(base_dir: str, targets: Dict[str, str]) -> None:
    """
    把整理清单里的文件名改成新名字，否则重置时找不到文件、搬不回来。

    参数 / Parameters:
        base_dir (str): 批次根目录 / Batch root.
        targets (Dict[str, str]): 旧路径键 → 新绝对路径 / Old path id -> new path.

    Update file names in the organize manifest, or a reset could not move them back.
    """
    path = os.path.join(base_dir, ".superpicky_manifest.json")
    if not os.path.isfile(path):
        return
    with open(path, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    changed = False
    for entry in manifest.get("files") or []:
        if not isinstance(entry, dict) or not entry.get("filename"):
            continue
        new = targets.get(_path_id(os.path.join(
            base_dir, entry.get("folder") or "", entry["filename"])))
        if new:
            entry["filename"] = os.path.basename(new)
            changed = True
    if not changed:
        return
    tmp = f"{path}.{os.getpid()}.tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def rename_photos(report_db, base_dir: str,
                  pairs: Iterable[Tuple[str, str]]) -> List[Dict[str, Any]]:
    """
    外部浏览器给照片改名之后，让选片结果跟着走：report.db 的主键与路径、纠错样本、
    人工确认的鸟种锁、整理清单。文件此时已经改完名，这里只改记录。

    记录按「库里登记的文件路径」认领，所以别的子文件夹里同名但没选过的照片不会
    牵连到它；登记的路径已失效时才退回按文件名认。目标名已被另一张还在的照片
    占用时（例如 A.JPG 改成 X.JPG 而 X.NEF 是另一张），这张报 ``name_taken`` 并保持
    原记录，等着用它旧名字的照片也一起报失败；其余照常更新。

    参数 / Parameters:
        report_db: ReportDB 实例 / A ReportDB instance.
        base_dir (str): 批次根目录 / Batch root.
        pairs (Iterable[Tuple[str, str]]): 改过名的全部文件（含 JPG、XMP 等伴随文件）
            的 (旧绝对路径, 新绝对路径) / Every renamed file, companions included.

    返回 / Returns:
        List[Dict[str, Any]]: 每条有记录的照片 ``{"file", "to", "error"}``
            / One outcome per photo that has a record.

    After an external browser renamed photos, move the culling results to the new
    names: report.db keys and paths, corrections, confirmed species locks and the
    organize manifest. Records are claimed by their stored path, so an unculled photo
    of the same name in another folder never drags them along; the name is used only
    when the stored path is dead. A target name held by another existing photo gives
    ``name_taken`` for that photo (and for any photo waiting for its old name).
    """
    targets: Dict[str, str] = {}
    by_stem: Dict[str, str] = {}
    for old, new in pairs:
        targets[_path_id(old)] = new
        # 照片本体排在伴随文件前面，取第一个 / The photo itself comes before its companions
        by_stem.setdefault(os.path.splitext(os.path.basename(old))[0].lower(), new)
    new_ids = {_path_id(b) for b in targets.values()}
    rows = report_db.get_all_photos()

    moves: Dict[str, Tuple[str, Dict[str, Optional[str]]]] = {}
    for row in rows:
        key = row.get("filename") or ""
        photo = resolve_photo_paths(row, base_dir)
        main = photo.get("current_path") or photo.get("original_path")
        new = next((targets[_path_id(p)] for p in (main, photo.get("temp_jpeg_path"))
                    if p and _path_id(p) in targets), None)
        if new is None and not (main and os.path.exists(main)) and key.lower() in by_stem:
            new = by_stem[key.lower()]
        if new is None:
            continue
        new_key, new_ext = os.path.splitext(os.path.basename(new))
        paths: Dict[str, Optional[str]] = {}
        for column in ("original_path", "current_path", "temp_jpeg_path"):
            old = row.get(column)
            if not old:
                continue
            hit = targets.get(_path_id(photo[column]))
            if hit:
                paths[column] = hit if os.path.isabs(old) else os.path.relpath(hit, base_dir)
            elif column == "original_path":
                # 整理前的位置：目录不变，只换名字 / Where it was before organizing
                same = [os.path.splitext(b)[1] for a, b in targets.items()
                        if os.path.basename(a) == _path_id(os.path.basename(old))]
                ext = same[0] if same else (os.path.splitext(old)[1] or new_ext)
                paths[column] = os.path.join(os.path.dirname(old), new_key + ext)
        moves[key] = (new_key, paths)

    # 目标名被占用的退出；它一退出，等它旧名字的也得退出，直到稳定
    # Drop moves whose target is taken; that may block others in turn, so repeat
    others = {(r.get("filename") or ""): r for r in rows}
    failed: Dict[str, str] = {}
    dead: List[str] = []
    while True:
        blocked = []
        dead = []
        for key, (new_key, _paths) in moves.items():
            holder = others.get(new_key)
            if new_key in moves or holder is None:
                continue
            photo = resolve_photo_paths(holder, base_dir)
            path = photo.get("current_path") or photo.get("original_path")
            # 占着名字的记录，文件早已不在（现在那个位置是改名过来的照片）→ 失效记录
            # The holder's own file is gone (what is there now is a renamed photo)
            if new_key not in failed and path and (
                    _path_id(path) in new_ids or not os.path.exists(path)):
                dead.append(new_key)
            else:
                blocked.append(key)
        if not blocked:
            break
        for key in blocked:
            failed[key] = "name_taken"
            del moves[key]

    if moves:
        report_db.rename_photos([(k, n, p) for k, (n, p) in moves.items()], tuple(dead))

    outcomes = [{"file": k, "to": n, "error": None} for k, (n, _p) in moves.items()]
    outcomes += [{"file": k, "to": None, "error": e} for k, e in failed.items()]
    from core.species_locks import rename_species_locks
    try:
        rename_species_locks(base_dir, {k: n for k, (n, _p) in moves.items()})
        _rename_in_manifest(base_dir, targets)
    except (OSError, ValueError) as e:
        _default_log(f"[rename-photos] species locks / manifest not updated: {e}")
        outcomes.append({"file": "", "to": None, "error": f"error:{e}"})
    return outcomes


# ============================================================
#  改鸟种 / Change species
# ============================================================

def species_metadata_title(bird_cn: str, bird_en: str, lang: str) -> str:
    """
    按界面语言选写进元数据的鸟名，与主流程 bird_title 的取法一致。

    参数 / Parameters:
        bird_cn (str): 中文鸟名 / Chinese name.
        bird_en (str): 英文鸟名 / English name.
        lang (str): 界面语言代码 / UI language code.

    返回 / Returns:
        str: 写进 XMP:Title 的鸟名 / The name written to XMP:Title.

    Pick the species name written to metadata, matching the main pipeline.
    """
    from tools.zh_convert import species_display
    return species_display((bird_cn or "").strip(), (bird_en or "").strip(),
                           lang).strip()


def write_species_metadata(
    files: List[str],
    new_bird_cn: str,
    new_bird_en: str,
    old_bird_cn: str,
    old_bird_en: str,
    write_keywords: bool,
    lang: str,
    writer=None,
    progress_cb: Optional[Callable[[int, int], None]] = None,
    log: Optional[Logger] = None,
) -> int:
    """
    把新鸟名写进这些文件的 XMP 元数据（Title，按开关同步关键字）。

    单个文件写失败不影响其余文件——元数据是附加价值，不能因为一张写不进去
    就让整批纠错半途而废；失败只记日志。

    参数 / Parameters:
        files (List[str]): 需要写入的文件绝对路径 / Absolute paths to write.
        new_bird_cn / new_bird_en (str): 新鸟名 / New names.
        old_bird_cn / old_bird_en (str): 旧鸟名，用于删除旧关键字；为空时写入器
            按文件现有 Title 推断 / Old names; inferred from Title when empty.
        write_keywords (bool): 是否同步关键字（birdid_write_keywords）
            / Whether to sync keywords.
        lang (str): 界面语言代码 / UI language code.
        writer: 写入器，None 时取常驻 ExifToolManager / Metadata writer.
        progress_cb: 每写完一个文件调用一次 (已写, 总数)，可能在工作线程里调用
            / Called as (done, total) after each file.
        log (Optional[Logger]): 日志函数 / Log function.

    返回 / Returns:
        int: 写入失败的文件数 / Number of files that failed.

    Write the corrected species into each file's XMP metadata; a per-file
    failure never aborts the rest.
    """
    new_title = species_metadata_title(new_bird_cn, new_bird_en, lang)
    if not new_title:
        return 0
    old_title = species_metadata_title(old_bird_cn, old_bird_en, lang)
    log = log or _default_log

    if writer is None:
        from tools.exiftool_manager import get_exiftool_manager
        writer = get_exiftool_manager()

    failed = 0
    total = len(files)
    for done, path in enumerate(files, 1):
        try:
            writer.update_species_metadata(
                path, new_title, old_title=old_title or None,
                write_keywords=bool(write_keywords),
            )
        except Exception as e:
            failed += 1
            log(f"[species] metadata write failed [{os.path.basename(path)}]: {e}")
        if progress_cb is not None:
            try:
                progress_cb(done, total)
            except Exception:
                pass
    return failed


def record_species_corrections(report_db, photos: List[Dict[str, Any]], new_cn: str,
                               new_en: str, new_latin: str,
                               log: Optional[Logger] = None) -> None:
    """
    记录纠错样本（供「提交本次纠错」使用），必须在覆盖鸟名之前调用。

    与浏览器 _record_species_correction 一致：每张照片记一条（原预测 → 新鸟种）。
    记录失败不阻断改鸟种，只写日志。

    参数 / Parameters:
        report_db: ReportDB 实例 / A ReportDB instance.
        photos (List[Dict[str, Any]]): 覆盖前的照片（含原预测）/ Pre-edit photos.
        new_cn / new_en / new_latin (str): 新鸟种 / The new species.

    Record one correction sample per photo before the species is overwritten;
    a failure is logged and never blocks the change.
    """
    log = log or _default_log
    try:
        from core.correction_tracker import CorrectionTracker
        from birdid.bird_database_manager import BirdDatabaseManager
        tracker = CorrectionTracker(report_db, BirdDatabaseManager())
        for p in photos:
            tracker.record_correction(
                filename=p.get("filename"),
                wrong_cn=p.get("bird_species_cn"),
                wrong_en=p.get("bird_species_en"),
                corrected_cn=new_cn,
                corrected_en=new_en,
                corrected_latin=new_latin,
                birdid_confidence=p.get("birdid_confidence"),
                photo_key=p.get("filename"),
            )
    except Exception as e:
        log(f"[Correction] 记录纠错失败(不阻断改鸟种) / correction not recorded: {e}")


def change_species(
    dir_path: str,
    photos: List[Dict[str, Any]],
    new_cn: str,
    new_en: str,
    new_latin: str,
    report_db,
    layout: str,
    lang: str,
    write_keywords: bool,
    writer=None,
    progress_cb: Optional[Callable[[int, int, str], Any]] = None,
    species_extras: Optional[Dict[str, Any]] = None,
    record_corrections: bool = True,
    log: Optional[Logger] = None,
) -> Dict[str, Any]:
    """
    把一批照片改为同一个新鸟种：纠错记录 → 写库并搬文件 → 写鸟名元数据。

    与浏览器 _execute_species_plans 的单组情形一致：
      - 文件与库由 core.rating_mover.merge_bird_species 处理，连拍组按 burst_id
        去重整组改（勾了同组好几张也只做一次，组内每张都改到）；
      - 鸟种级属性（罕见度 / IUCN / 颜值）按新学名重查，查不到就清空——留着旧
        鸟种的值，照片会顶着错误徽标进报告；
      - has_bird 置回 1：指名了鸟种就等于确认这是鸟（也是误标无鸟的撤销路径）；
      - 元数据在搬完后的路径上写。整批只有一个旧鸟名时把它传给写入器以删除旧关键字，
        否则由写入器按每个文件现有的 Title 推断。

    参数 / Parameters:
        dir_path (str): 批次根目录 / Batch root.
        photos (List[Dict[str, Any]]): find_photos 返回的照片 / Photos from find_photos.
        new_cn / new_en / new_latin (str): 新鸟种中文名 / 英文名 / 学名
            / New species names.
        report_db: ReportDB 实例 / A ReportDB instance.
        layout (str): 目录布局 / Folder layout.
        lang (str): 界面语言代码 / UI language code.
        write_keywords (bool): 是否同步关键字 / Whether to sync keywords.
        writer: 元数据写入器 / Metadata writer.
        progress_cb: (已处理, 总数, 文件名) -> bool，返回 False 表示取消
            / Return False to cancel.
        species_extras: 预先查好的鸟种级属性；None 时按 new_latin 查
            / Pre-resolved species attributes; looked up when None.
        record_corrections (bool): 是否记录纠错样本 / Record correction samples.
        log (Optional[Logger]): 日志函数 / Log function.

    返回 / Returns:
        Dict[str, Any]: ``{"moved", "db_only", "failed": [(文件名, 原因码)],
            "cancelled", "metadata_failed", "files": [移动后的绝对路径]}``。

    Retag a batch of photos to one new species; mirrors the browser's
    single-group species change.
    """
    from core.rating_mover import merge_bird_species

    log = log or _default_log
    if not photos:
        return {"moved": 0, "db_only": 0, "failed": [], "cancelled": False,
                "metadata_failed": 0, "files": []}

    old_names = {((p.get("bird_species_cn") or "").strip(),
                  (p.get("bird_species_en") or "").strip()) for p in photos}
    old_cn, old_en = next(iter(old_names)) if len(old_names) == 1 else ("", "")

    if record_corrections:
        record_species_corrections(report_db, photos, new_cn, new_en, new_latin, log=log)

    if species_extras is None:
        from core.species_extras import lookup_species_extras
        species_extras = lookup_species_extras(new_latin)
    extras = dict(species_extras)

    changed_files: List[str] = []
    result = merge_bird_species(
        dir_path, photos, new_cn, new_en, layout, report_db,
        lambda p: p.get("filename"), progress_cb, changed_files, extras,
    )
    # 兜底：core 只在真正执行了更新的分支里写鸟种级属性，跳过的照片会留下
    # 「鸟名换了但罕见度没换」的半截状态；has_bird 与 species_locked 也在这里统一收口，
    # 并将同连拍组全部成员一起写入 `.superpicky_locks.json`，避免重置或重跑选鸟时丢失。
    # Backstop: core writes extras only where it updated; consolidate has_bird and
    # species_locked here and persist all affected burst members to `.superpicky_locks.json`.
    locked_update = {
        "has_bird": 1,
        "species_locked": 1,
        "birdid_confidence": 100.0,
        "alt_species_cn": None,
        "alt_species_en": None,
        "alt_confidence": None,
        **extras,
    }
    locked_names: List[str] = []
    burst_ids = {p.get("burst_id") for p in photos if p.get("burst_id") is not None}
    for p in photos:
        fn = p.get("filename")
        if fn:
            report_db.update_photo(fn, locked_update)
            locked_names.append(fn)
        p.update(locked_update)
    if burst_ids:
        try:
            for row in report_db.get_all_photos():
                if row.get("burst_id") in burst_ids:
                    rfn = row.get("filename")
                    if rfn and rfn not in locked_names:
                        report_db.update_photo(rfn, {
                            "bird_species_cn": new_cn,
                            "bird_species_en": new_en,
                            **locked_update,
                        })
                        locked_names.append(rfn)
        except Exception as _be:
            log(f"[species] burst lock sync skipped: {_be}")
    for cf in changed_files:
        if cf:
            locked_names.append(cf)
    if locked_names and (new_cn or new_en or new_latin):
        try:
            from core.species_locks import record_species_locks
            record_species_locks(dir_path, locked_names, new_cn, new_en, new_latin)
        except Exception as _le:
            log(f"[species] lock file write failed: {_le}")

    metadata_failed = 0
    if changed_files:
        metadata_failed = write_species_metadata(
            changed_files, new_cn, new_en, old_cn, old_en,
            write_keywords, lang, writer=writer, log=log,
        )
    return {
        "moved": result["moved"],
        "db_only": result["db_only"],
        "failed": list(result["failed"]),
        "cancelled": result["cancelled"],
        "metadata_failed": metadata_failed,
        "files": changed_files,
    }
