#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
评分/鸟种变化时的文件移动工具。
File-move helper triggered by rating or bird-name changes in the result browser.
"""

from __future__ import annotations

import json
import os
import shutil
import threading
from typing import Optional

from core.directory_reset import _inside, lies_inside
from core.folder_layout import compute_target_folder, normalize_layout

# Manifest 并发写保护 / concurrent-write guard for manifest JSON
_manifest_lock = threading.Lock()


def _cleanup_empty_dirs(dir_path: str, old_folder_abs: str) -> None:
    """
    从 old_folder_abs 开始，逐级向上删除空目录，直到 dir_path（根目录）为止。
    Walk up from old_folder_abs, removing empty directories until dir_path is reached.

    Args:
        dir_path:       批处理根目录（绝对路径），不会被删除
        old_folder_abs: 刚才移走文件的那个目录（绝对路径）
    """
    # 委托 core.folder_cleanup：同级的空目录、.DS_Store、exFAT 上的 ._ 伴生文件
    # 不再把清理链挡住（此前只认「一样东西都没有」，整种合并后会留下空鸟种目录）。
    # Delegate to core.folder_cleanup so empty siblings and OS junk no longer
    # stop the walk (it used to require a completely empty folder).
    from core.folder_cleanup import prune_upwards
    try:
        prune_upwards(dir_path, old_folder_abs)
    except Exception:
        pass


def _is_in_burst(rel_path: str) -> bool:
    """
    检查相对路径中是否含有 burst_ 段。
    Return True if any path segment starts with 'burst_'.
    """
    parts = os.path.normpath(rel_path).split(os.sep)
    return any(p.startswith("burst_") for p in parts)


def _is_in_root(rel_path: str) -> bool:
    """
    文件是否直接在根目录（无子目录）。
    Return True if the file sits directly in the root (no sub-directory).
    """
    return os.path.dirname(os.path.normpath(rel_path)) in ("", ".")


def _dop_files(*images: Optional[str]) -> list[tuple[str, str]]:
    """
    这些图片的 DxO 修图文件（A.NEF.dop），搬照片时跟着走。

    参数:
    images (Optional[str]): 图片路径，None 忽略

    返回:
    list[tuple[str, str]]: [("dop", 路径)]，只含存在的

    The DxO edit files of these images, which move with the photo.
    """
    paths = [p + ".dop" for p in images if p]
    return [("dop", p) for p in paths if os.path.exists(p)]


def move_photo_on_metadata_change(
    dir_path: str,
    photo: dict,
    new_rating: int,
    new_bird_name: str,
    layout: str,
    report_db,
    db_key,
) -> bool:
    """
    因星等或鸟种变化，将照片（及配套 JPEG / XMP sidecar）移动到新目录。

    连拍组（burst_xxx 目录）内的照片不单张拆出，而是整组随「组内最高星级」移动，
    见 _move_burst_on_rating_change（#173）；report_db 为 None 时连拍照片不动。
    Burst members move as a whole folder following the group's highest rating
    (see _move_burst_on_rating_change, #173); skipped when report_db is None.

    参数 / Args:
        dir_path:      批处理根目录（绝对路径）
        photo:         来自 DB 的 photo 字典，current_path 已解析为绝对路径
        new_rating:    新星等
        new_bird_name: 新鸟种名（改星等时传原值；改鸟种时传新值）
        layout:        "species-first" | "rating-first"
        report_db:     ReportDB / MergedReportDB 实例，或 None
        db_key:        _photo_db_key(photo) 的结果，直接透传给 report_db.update_photo

    返回 / Returns:
        True 表示实际发生了文件移动，False 表示跳过
    """
    # 1. 获取当前文件绝对路径。有 DB 时先按 DB 修正失效路径：批量改星时同组前一张
    #    可能已把整个连拍目录搬走，这张手里的 current_path 已指向旧位置（#173）。
    # 1. Resolve the current path; with a DB, refresh a stale one first — an
    #    earlier photo of the same batch may already have moved the burst (#173).
    if report_db is not None:
        _ensure_current_path(dir_path, photo, report_db, db_key)
    current_abs = photo.get("current_path") or photo.get("original_path") or ""
    if not current_abs or not os.path.exists(current_abs):
        return False
    # 路径来自 report.db，指到照片文件夹外的绝不搬
    # The path comes from report.db: never move a file outside the photo folder
    if not lies_inside(current_abs, dir_path):
        return False

    # 2. 计算相对路径（用于 burst / root 检测）
    try:
        current_rel = os.path.relpath(current_abs, dir_path)
    except ValueError:
        return False  # Windows 跨盘符

    # 3. 连拍组内的照片：整组随「组内最高星级」移动（#173）；没有 DB 无从得知
    #    组内其余照片的星级，只能不动。
    # 3. Burst members move as a whole folder following the group's highest
    #    rating (#173); without a DB the other ratings are unknown, so skip.
    if _is_in_burst(current_rel):
        if report_db is None:
            return False
        return _move_burst_on_rating_change(
            dir_path, photo, current_abs, new_rating, new_bird_name, layout, report_db
        )

    # 4. 根目录检测：未整理的文件不移动
    if _is_in_root(current_rel):
        return False

    # 5. 计算新目标目录
    layout = normalize_layout(layout)
    new_rel_folder = compute_target_folder(
        new_rating, new_bird_name or None, layout
    )
    old_rel_folder = os.path.dirname(current_rel)

    # 6. 新旧目录相同：no-op
    if os.path.normpath(new_rel_folder) == os.path.normpath(old_rel_folder):
        return False

    # 7. 收集需要移动的文件：RAW + 配套 JPEG + XMP sidecar
    files_to_move: list[tuple[str, str]] = []  # [(kind, abs_path)]

    raw_stem = os.path.splitext(os.path.basename(current_abs))[0]

    # RAW
    files_to_move.append(("raw", current_abs))

    # 配套 JPEG（同 change_bird_species：内部缓存预览不搬，见那里的说明；
    # 纯 JPEG 照片的 temp_jpeg_path 就是它自己，不能再搬第二次，issue #171）
    # Companion JPEG only; never relocate the internal cache preview, and
    # never move a JPEG-only photo twice (issue #171).
    jpeg_abs, jpeg_is_body = _companion_jpeg(current_abs, photo, dir_path)
    if jpeg_abs:
        files_to_move.append(("jpeg", jpeg_abs))

    # XMP sidecar（与 RAW 同目录同 stem）
    xmp_abs = os.path.join(os.path.dirname(current_abs), raw_stem + ".xmp")
    if os.path.exists(xmp_abs):
        files_to_move.append(("xmp", xmp_abs))
    files_to_move += _dop_files(current_abs, jpeg_abs)

    # 8. 执行移动
    new_abs_folder = os.path.join(dir_path, new_rel_folder)
    if not _inside(new_abs_folder, dir_path):
        return False  # 库里的鸟名带路径 / a stored species name that is a path
    os.makedirs(new_abs_folder, exist_ok=True)

    moved_raw_rel: Optional[str] = None
    moved_jpeg_rel: Optional[str] = None

    for kind, src in files_to_move:
        basename = os.path.basename(src)
        dst = os.path.join(new_abs_folder, basename)
        if os.path.exists(dst):
            continue  # 目标已存在，跳过不覆盖
        try:
            shutil.move(src, dst)
            rel = os.path.join(new_rel_folder, basename)
            if kind == "raw":
                moved_raw_rel = rel
            elif kind == "jpeg":
                moved_jpeg_rel = rel
        except Exception:
            pass

    # RAW 没搬走就整体判失败：与 change_bird_species 同一约定。只要 JPEG 搬
    # 成功就继续，会让 DB 记着新位置而 RAW 留在旧目录，两边说法从此不一致
    # （现网已出现 RAW 被永久落在旧鸟种目录的实例）。JPEG 得单独回滚，否则
    # 它会孤零零躺在新目录里。
    # Treat "RAW stayed behind" as failure, matching change_bird_species; a
    # JPEG-only move desynchronizes DB and disk. Roll the JPEG back so it does
    # not linger alone in the new folder.
    if moved_raw_rel is None:
        if moved_jpeg_rel is not None:
            try:
                shutil.move(os.path.join(dir_path, moved_jpeg_rel), jpeg_abs)
            except Exception:
                pass
        return False

    # 纯 JPEG 照片：temp_jpeg_path 就是原图本体，随本体一起指向新位置，
    # 否则它会留着已不存在的旧路径（issue #171）。
    # JPEG-only photo: temp_jpeg_path is the body, so it follows the body.
    if jpeg_is_body:
        moved_jpeg_rel = moved_raw_rel

    # 9. 更新 DB
    if report_db is not None:
        update: dict = {}
        if moved_raw_rel:
            update["current_path"] = moved_raw_rel
        if moved_jpeg_rel:
            update["temp_jpeg_path"] = moved_jpeg_rel
        if update:
            report_db.update_photo(db_key, update)

    # 10. 更新内存中的 photo dict（供同一会话内后续 UI 操作使用）
    if moved_raw_rel:
        photo["current_path"] = os.path.join(dir_path, moved_raw_rel)
    if moved_jpeg_rel:
        photo["temp_jpeg_path"] = os.path.join(dir_path, moved_jpeg_rel)

    # 11. 更新 manifest
    raw_basename = os.path.basename(current_abs)
    _update_manifest(dir_path, raw_basename, new_rel_folder)
    if jpeg_abs and moved_jpeg_rel and not jpeg_is_body:
        _update_manifest(dir_path, os.path.basename(jpeg_abs), new_rel_folder)

    # 12. 清理旧目录（若已空）
    _cleanup_empty_dirs(dir_path, os.path.dirname(current_abs))

    return True


def _burst_members(report_db, burst_id, dir_path: str) -> list:
    """
    取连拍组全部成员的 DB 记录；合并报告模式按所在目录过滤（burst_id 各目录会撞号）。

    参数 / Args:
        report_db: ReportDB / MergedReportDB 实例
        burst_id:  连拍组 ID
        dir_path:  批处理根目录（绝对路径）

    返回 / Returns:
        list: 成员记录（dict），查询失败时为空列表

    Fetch every member row of a burst group; merged mode filters by directory
    because burst ids collide across batches. Empty list on failure.
    """
    getter = getattr(report_db, "get_photos_by_burst_id", None)
    if not callable(getter) or burst_id in (None, ""):
        return []
    try:
        if hasattr(report_db, "root_dir"):
            return getter(burst_id, dir_path)
        return getter(burst_id)
    except Exception:
        return []


def _move_burst_on_rating_change(
    dir_path: str,
    photo: dict,
    current_abs: str,
    new_rating: int,
    new_bird_name: str,
    layout: str,
    report_db,
) -> bool:
    """
    连拍组内某张照片改星级后，让整个 burst_xxx 目录跟随「组内最高星级」移动（#173）。

    处理流程建连拍目录时就是按组内最高星级放的（photo_processor 连拍整理段：
    compute_target_folder(highest_rating, 鸟种, layout)），这里沿用同一规则：
    - 组内最高星级对应的目录没变 → 不动（例如组里还有别的 3★）；
    - 变了 → 整个目录搬过去，组内每张的 DB current_path 与 manifest 一并更新；
    - 目标位置已有同名 burst 目录 → 整组不动，不覆盖。
    全组降到 2★ 以下时也整组搬（进「其他鸟类/1星_普通」等），不拆散连拍组，
    之后再升回来还能整组搬回。

    批量改星时浏览器对每张都调用一次，且先把整批星级写进 DB；每次都按 DB 现算目标，
    所以无论调用顺序如何，最后一次调用看到的都是最终星级，结果收敛且幂等。

    参数 / Args:
        dir_path:      批处理根目录（绝对路径）
        photo:         改星级的照片（current_path 为绝对路径，移动后就地更新）
        current_abs:   该照片当前的绝对路径（在 burst_xxx 目录内）
        new_rating:    该照片的新星级（DB 里可能尚未写入，以此为准）
        new_bird_name: 该照片的鸟种目录名，组内取不到鸟名时兜底
        layout:        "species-first" | "rating-first"
        report_db:     ReportDB / MergedReportDB 实例（非 None）

    返回 / Returns:
        bool: True 表示整组实际移动了，False 表示无需移动或移动失败

    After a rating change inside a burst, move the whole burst_xxx folder so it
    follows the group's highest rating — the same rule processing used to place
    it. No move when that folder is unchanged or the target already holds a
    folder of the same name. Recomputed from the DB on every call, so a batch
    converges regardless of call order.
    """
    burst_folder_abs = os.path.dirname(current_abs)
    burst_folder_name = os.path.basename(burst_folder_abs)
    if not burst_folder_name.startswith("burst_"):
        return False  # 非预期层级（burst 目录下再套子目录）/ unexpected nesting
    old_parent_abs = os.path.dirname(burst_folder_abs)
    try:
        old_parent_rel = os.path.relpath(old_parent_abs, dir_path)
    except ValueError:
        return False

    burst_id = photo.get("burst_id")
    if burst_id in (None, ""):
        row = _db_row(report_db, photo.get("filename"))
        burst_id = (row or {}).get("burst_id")
    members = _burst_members(report_db, burst_id, dir_path)
    if not members:
        return False

    # 组内最高星级：这张以 new_rating 为准，其余按 DB
    # Highest rating in the group: this photo uses new_rating, the rest the DB
    own = photo.get("filename")

    def _rating_of(row: dict) -> int:
        if row.get("filename") == own:
            return int(new_rating)
        try:
            return int(row.get("rating") if row.get("rating") is not None else 0)
        except (TypeError, ValueError):
            return 0

    leader = max(members, key=_rating_of)
    highest = _rating_of(leader)
    # 目录鸟名取最高星那张的（与处理流程一致），取不到再用调用方给的
    # Folder species from the top-rated member (as processing does), else the caller's
    bird_name = _folder_bird_name(
        leader.get("bird_species_cn") or "", leader.get("bird_species_en") or ""
    ) or new_bird_name

    new_parent_rel = compute_target_folder(highest, bird_name or None, normalize_layout(layout))
    if not new_parent_rel:
        return False  # 平铺布局：不分目录 / flat layout keeps files in place
    if os.path.normpath(new_parent_rel) == os.path.normpath(old_parent_rel):
        return False

    new_parent_abs = os.path.join(dir_path, new_parent_rel)
    new_burst_abs = os.path.join(new_parent_abs, burst_folder_name)
    if not _inside(new_burst_abs, dir_path):
        return False  # 库里的鸟名带路径 / a stored species name that is a path
    if os.path.exists(new_burst_abs):
        from tools.utils import log_message
        log_message(f"[rating_mover] burst move skipped, target exists: {new_burst_abs}")
        return False
    try:
        os.makedirs(new_parent_abs, exist_ok=True)
        shutil.move(burst_folder_abs, new_burst_abs)
    except Exception as exc:
        from tools.utils import log_message
        log_message(f"[rating_mover] burst move failed {burst_folder_abs}: {exc}")
        return False

    new_burst_rel = os.path.join(new_parent_rel, burst_folder_name)
    is_merged = hasattr(report_db, "root_dir")
    for row in members:
        cur = row.get("current_path") or ""
        if not cur:
            continue
        basename = os.path.basename(cur)
        update = {"current_path": os.path.join(new_burst_rel, basename)}
        # 配套 JPEG 若也在这个连拍目录里，路径一并改（内部缓存预览不在这里，不受影响）
        # A companion JPEG inside the same burst folder follows too
        jpeg = row.get("temp_jpeg_path") or ""
        if jpeg and not os.path.isabs(jpeg) and \
                os.path.normpath(os.path.dirname(jpeg)) == os.path.normpath(
                    os.path.join(old_parent_rel, burst_folder_name)):
            update["temp_jpeg_path"] = os.path.join(new_burst_rel, os.path.basename(jpeg))
        key = (row.get("source_dir", ""), row["filename"]) if is_merged else row["filename"]
        try:
            report_db.update_photo(key, update)
        except Exception as exc:
            from tools.utils import log_message
            log_message(f"[rating_mover] DB path update failed for {row['filename']}: {exc}")
        _update_manifest(dir_path, basename, new_burst_rel)
        if row.get("filename") == own:
            photo["current_path"] = os.path.join(dir_path, update["current_path"])
            if "temp_jpeg_path" in update:
                photo["temp_jpeg_path"] = os.path.join(dir_path, update["temp_jpeg_path"])

    _cleanup_empty_dirs(dir_path, old_parent_abs)
    return True


def _db_row(report_db, filename) -> Optional[dict]:
    """
    按文件名取一条 DB 记录；没有 get_photo 或查询失败时返回 None。
    Fetch one DB row by filename; None when unavailable.
    """
    getter = getattr(report_db, "get_photo", None)
    if not callable(getter) or not filename:
        return None
    try:
        return getter(filename)
    except Exception:
        return None


def change_bird_species(
    dir_path: str,
    photo: dict,
    new_bird_cn: str,
    new_bird_en: str,
    layout: str,
    report_db,
    db_key,
    failures: Optional[list] = None,
    changed_files: Optional[list] = None,
    species_extras: Optional[dict] = None,
    group: Optional[list] = None,
    outcomes: Optional[dict] = None,
) -> bool:
    """
    因鸟种变化，将照片（含连拍组整体）移动到新鸟种目录，并更新 DB 的双语鸟名字段。

    参数 / Args:
        dir_path:    批处理根目录（绝对路径）
        photo:       来自 DB 的 photo 字典，current_path 已解析为绝对路径
        new_bird_cn: 新中文鸟名
        new_bird_en: 新英文鸟名
        layout:      "species-first" | "rating-first"
        report_db:   ReportDB / MergedReportDB 实例，或 None
        db_key:      透传给 report_db.update_photo 的稳定键
        failures:    可选列表；移动失败时追加 (文件名, 原因代码)，供批量操作汇报
                     Optional list collecting (basename, reason_code) on failure.
        changed_files: 可选列表；追加所有鸟名已变的用户文件**移动后的绝对路径**，
                     供调用方据此同步写 XMP Title/关键字。本模块只管文件与 DB，
                     元数据写入留给上层（与浏览器改星级写 EXIF 同层）。
                     Optional list collecting post-move absolute paths of user
                     files whose species changed, so the caller can update
                     their XMP metadata; this module stays IO/DB-only.
        species_extras: 可选的鸟种级属性（`core.species_extras.lookup_species_extras`
                     的返回值：罕见度 / IUCN / 颜值）。这三个值属于**鸟种**而非
                     照片，鸟种一变就必须整条跟着换；传 None 表示调用方不改它们
                     （老调用方与只改目录的场景），传字典则整体写入——包括值为
                     None 的键，用于清掉上一个鸟种的残值。
                     Optional species-level attributes written alongside the
                     names; None values are written too, clearing stale ones.
        group:       可选；调用方手里同一连拍组的 photo 字典（含 photo 自己），
                     逐张处理时就地更新它们的路径与鸟名。
                     Optional photo dicts of the same burst held by the caller.
        outcomes:    可选字典；登记每张真正改成功的照片 {filename: 是否搬了文件}，
                     连拍组含组内未被点名的成员。没登记的就是没改成。
                     Optional dict filled with {filename: file moved?} for every
                     photo that really changed, unnamed burst members included.

    返回 / Returns:
        True 表示执行了更新（含仅 DB 更新），False 表示完全跳过或移动失败；
        连拍组逐张处理时，只要有一张改成功就是 True，逐张结果看 outcomes
    """
    if not _ensure_current_path(dir_path, photo, report_db, db_key, failures):
        return False
    # 路径来自 report.db，指到照片文件夹外的既不搬也不写
    # The path comes from report.db: a photo outside the folder is neither moved nor written
    current_abs = photo.get("current_path") or photo.get("original_path") or ""
    if not lies_inside(current_abs, dir_path):
        _record_failure(failures, os.path.basename(current_abs), "outside_folder")
        return False

    if photo.get("burst_id"):
        # 有 burst_id 不等于有 burst_xxx 目录：不整理、关掉连拍子目录、不足 4 张或
        # 整组低星时都没建，那就逐张处理，不能指望整组搬目录。
        # A burst_id does not imply a burst_xxx folder (no organizing, burst folders
        # off, under 4 frames, all low-star): such frames are handled one by one.
        if _in_burst_folder(dir_path, current_abs):
            return _change_bird_species_burst(
                dir_path, photo, new_bird_cn, new_bird_en, layout, report_db, failures,
                changed_files, species_extras, group, outcomes,
            )
        return _change_bird_species_loose_burst(
            dir_path, photo, new_bird_cn, new_bird_en, layout, report_db, db_key,
            failures, changed_files, species_extras, group, outcomes,
        )
    ok = _change_bird_species_single(
        dir_path, photo, new_bird_cn, new_bird_en, layout, report_db, db_key, failures,
        changed_files, species_extras,
    )
    if ok and outcomes is not None:
        outcomes[photo.get("filename")] = photo.get("current_path") != current_abs
    return ok


def _in_burst_folder(dir_path: str, path: str) -> bool:
    """
    照片直接所在的文件夹是不是批次目录里的 burst_xxx（批次根目录自己叫这个名字不算）。

    参数 / Args:
        dir_path (str): 批处理根目录（绝对路径）/ batch root
        path (str):     照片绝对路径 / absolute photo path

    返回 / Returns:
        bool: True 表示在 burst_xxx 目录里 / True when inside a burst_xxx folder

    Whether the photo sits directly in a burst_xxx folder below the batch root;
    the root's own name does not count.
    """
    try:
        rel_dir = os.path.dirname(os.path.relpath(path, dir_path))
    except ValueError:  # Windows 跨盘符 / different drives
        return False
    return os.path.basename(rel_dir).startswith("burst_")


def _change_bird_species_loose_burst(
    dir_path: str,
    photo: dict,
    new_bird_cn: str,
    new_bird_en: str,
    layout: str,
    report_db,
    db_key,
    failures: Optional[list] = None,
    changed_files: Optional[list] = None,
    species_extras: Optional[dict] = None,
    group: Optional[list] = None,
    outcomes: Optional[dict] = None,
) -> bool:
    """
    没有归进 burst_xxx 目录的连拍组改鸟种：组内每张按单张规则处理。

    根目录下的只改 DB，已按星级/鸟种归档的逐张搬到新鸟种目录；一张失败不影响
    其余。与整组搬目录时一样，组内没被点名的成员也一起改。

    参数 / Args:
        见 change_bird_species / see change_bird_species

    返回 / Returns:
        bool: 至少一张改成功为 True / True when at least one frame changed

    Change the species of a burst that was never filed into a burst_xxx folder:
    each member follows the single-photo rules (DB only in the root, moved on its
    own when organized), and one failure does not stop the others.
    """
    held = {p.get("filename"): p for p in (group or [])}
    held[photo.get("filename")] = photo
    is_merged = hasattr(report_db, "root_dir")
    rows = {r["filename"]: r
            for r in _burst_members(report_db, photo.get("burst_id"), dir_path)}

    changed = False
    for name in [*held, *(n for n in rows if n not in held)]:
        row = rows.get(name) or {}
        if name == photo.get("filename"):
            key = db_key
        else:
            key = (row.get("source_dir", ""), name) if is_merged else name

        member = held.get(name)
        if member is None:
            member = dict(row)
            for path_key in ("current_path", "original_path", "temp_jpeg_path"):
                if row.get(path_key):  # 绝对路径原样保留 / absolute stays as is
                    member[path_key] = os.path.join(dir_path, row[path_key])
            path = member.get("current_path") or member.get("original_path") or ""
            if not os.path.exists(path):
                # 没点名的成员文件已被删：记录跟着整组走，不算这次操作的失败
                # An unnamed member whose file is gone: keep its row in step with
                # the group; it is no failure of this edit
                report_db.update_photo(key, _species_update_fields(
                    new_bird_cn, new_bird_en, species_extras))
                if outcomes is not None:
                    outcomes[name] = False
                changed = True
                continue

        if not _ensure_current_path(dir_path, member, report_db, key, failures):
            continue
        before = member.get("current_path") or member.get("original_path") or ""
        if not lies_inside(before, dir_path):
            _record_failure(failures, os.path.basename(before), "outside_folder")
            continue
        if _in_burst_folder(dir_path, before):
            # 同组一部分在 burst_ 目录、一部分不在：单独抽走会拆散目录
            # Half-filed group: pulling this frame out would break up its folder
            _record_failure(failures, os.path.basename(before), "unexpected_layout")
            continue
        if _change_bird_species_single(
                dir_path, member, new_bird_cn, new_bird_en, layout, report_db, key,
                failures, changed_files, species_extras):
            changed = True
            if outcomes is not None:
                after = member.get("current_path") or before
                outcomes[name] = after != before
    return changed


def _db_current_path(dir_path: str, report_db, db_key) -> str:
    """
    从 DB 取该照片当前的绝对路径；取不到返回空串。

    DB 是文件位置的权威来源：调用方手里的 photo 可能是若干次操作之前的
    副本（浏览器多处各持一份），其 current_path 早已指向被移走的旧位置。

    MergedReportDB 未实现 get_photo，此处以 getattr 优雅降级（返回空串），
    行为退回到「按内存路径判断」，不会因缺方法抛异常。

    Return the photo's absolute path according to the DB (authoritative for
    file location), or "" when unavailable. Degrades gracefully for
    MergedReportDB, which does not implement get_photo.

    参数 / Args:
        dir_path:  批处理根目录（绝对路径）
        report_db: ReportDB / MergedReportDB 实例，或 None
        db_key:    filename 或 (source_dir, filename)

    返回 / Returns:
        str: 绝对路径，无记录/无该方法时为 ""
    """
    getter = getattr(report_db, "get_photo", None)
    if not callable(getter):
        return ""
    filename = db_key[1] if isinstance(db_key, tuple) else db_key
    if not filename:
        return ""
    try:
        row = getter(filename)
    except Exception:
        return ""
    rel = (row or {}).get("current_path") or ""
    if not rel:
        return ""
    return rel if os.path.isabs(rel) else os.path.join(dir_path, rel)


def _ensure_current_path(
    dir_path: str,
    photo: dict,
    report_db,
    db_key,
    failures: Optional[list] = None,
) -> bool:
    """
    保证 photo["current_path"] 指向磁盘上真实存在的文件，必要时按 DB 修正。

    2026-09-05 现网缺陷的防御层：改鸟种移动文件后，浏览器里若还有一份未同步
    的 photo 副本，下一次操作就会带着已失效的旧路径进来——原先直接
    ``return False``，既不移动也不报错，用户只看到「改了没反应」。现在改为
    先按 DB 重新解析；确实找不到文件才回报 ``source_missing``。

    Defensive layer: refresh a stale ``current_path`` from the DB before
    giving up, and report ``source_missing`` instead of failing silently.

    参数 / Args:
        dir_path:  批处理根目录（绝对路径）
        photo:     照片字典，就地修正其 current_path
        report_db: ReportDB / MergedReportDB 实例，或 None
        db_key:    透传给 DB 的稳定键
        failures:  可选列表；文件确实缺失时追加 (文件名, "source_missing")

    返回 / Returns:
        bool: True 表示 current_path 现在可用；False 表示文件确实不在
    """
    current_abs = photo.get("current_path") or photo.get("original_path") or ""
    if current_abs and os.path.exists(current_abs):
        return True

    fresh = _db_current_path(dir_path, report_db, db_key)
    if fresh and os.path.exists(fresh):
        photo["current_path"] = fresh
        return True

    basename = os.path.basename(current_abs or fresh)
    if not basename:
        filename = db_key[1] if isinstance(db_key, tuple) else (db_key or "")
        basename = str(filename or photo.get("filename") or "?")
    _record_failure(failures, basename, "source_missing")
    return False


def _is_internal_cache_path(path: str) -> bool:
    """
    判断路径是否指向 .superpicky 内部缓存（预览图等），而非用户的照片。

    改鸟种后要给「用户的照片」写新鸟名，缓存预览图既不该被写，也不该被
    当成配套 JPEG 一起搬走；主处理流程写 Title 时同样明确排除它
    （见 photo_processor 的 is_temp_file 判断）。

    Return True for paths inside the internal .superpicky cache (previews),
    which are neither user photos nor metadata-write targets.

    参数 / Args:
        path: 待判断的路径 / path to classify

    返回 / Returns:
        bool: True 表示内部缓存 / True when it is an internal cache file
    """
    if not path:
        return False
    normalized = os.path.normpath(path).replace(os.sep, "/")
    basename = os.path.basename(normalized)
    # 逐段比对，绝对路径与相对路径（DB 里就存 ".superpicky/cache/…"，没有前导
    # 斜杠）一视同仁——只按 "/.superpicky/" 匹配会漏掉相对写法。
    # Compare path segments so relative paths (as stored in the DB) match too.
    if ".superpicky" in normalized.split("/"):
        return True
    return basename.startswith(("tmp_", "tmp."))


def _same_file(a: str, b: str) -> bool:
    """
    判断两个路径是否指向磁盘上的同一个文件。

    macOS / Windows 默认文件系统不区分大小写，「X.JPG」和「X.jpg」是同一个
    文件，只比字符串会判错；两边都存在时用 os.path.samefile 认身份，
    否则退回 normcase + normpath 比对。

    参数 / Args:
        a: 路径一 / first path
        b: 路径二 / second path

    返回 / Returns:
        bool: True 表示同一文件 / True when both name the same file

    Whether two paths name the same file on disk (case-insensitive file
    systems included).
    """
    if not a or not b:
        return False
    try:
        if os.path.exists(a) and os.path.exists(b):
            return os.path.samefile(a, b)
    except OSError:
        pass
    return os.path.normcase(os.path.normpath(a)) == os.path.normcase(os.path.normpath(b))


def _companion_jpeg(current_abs: str, photo: dict, dir_path: str) -> tuple[str, bool]:
    """
    找出需要跟原图一起搬的「真配套 JPEG」。

    temp_jpeg_path 有三种来源：RAW+JPEG 双格式拍摄的那张 JPEG（要一起搬）、
    .superpicky 内部缓存预览（绝不能搬，见 change_bird_species 的说明）、
    以及纯 JPEG 照片**自己**——此时它和 current_path 是同一个文件。最后这种
    以前会被当成第二个文件再搬一次，第一次搬完后目标目录里已有「它自己」，
    于是误报「目标目录已有同名文件」，且 temp_jpeg_path 留着旧路径（issue #171）。

    参数 / Args:
        current_abs: 原图本体的绝对路径 / absolute path of the image body
        photo:       照片记录（读取 temp_jpeg_path）/ the photo record
        dir_path:    批次根目录；指到它外面的 JPEG 不搬 / batch root; a JPEG outside it stays put

    返回 / Returns:
        tuple[str, bool]: (要单独搬的配套 JPEG 路径，没有则为空串;
                           temp_jpeg_path 是否就是原图本体)

    Return (companion JPEG to move separately or "", whether temp_jpeg_path is
    the image body itself). A JPEG-only photo's temp_jpeg_path is the body, and
    moving it twice produced a false "target exists" failure (issue #171).
    """
    jpeg_abs = photo.get("temp_jpeg_path") or ""
    if not jpeg_abs or _is_internal_cache_path(jpeg_abs):
        return "", False
    if _same_file(jpeg_abs, current_abs):
        return "", True
    # 路径来自 report.db（文件夹可能是别人给的）：绝不搬走批次目录之外的文件
    # The path comes from report.db, which may be someone else's: never move a file
    # that lies outside the batch folder
    if not os.path.exists(jpeg_abs) or not lies_inside(jpeg_abs, dir_path):
        return "", False
    return jpeg_abs, False


def _collect_changed(changed_files: Optional[list], path: str) -> None:
    """
    登记一个「鸟名已变、需要同步元数据」的文件（去重，排除内部缓存）。

    Record a file whose species changed so the caller can update its
    metadata; internal cache files are skipped and duplicates ignored.
    """
    if changed_files is None or not path or _is_internal_cache_path(path):
        return
    if path not in changed_files:
        changed_files.append(path)


def _record_failure(failures: Optional[list], basename: str, reason: str) -> None:
    """
    记录一条移动失败。reason 是稳定的原因代码（target_exists / move_error /
    source_missing / outside_folder / unexpected_layout），由 UI 层翻译成本地化文案，避免把中文写进 core。

    Append one failure as a stable reason code; the UI localizes it.
    """
    if failures is not None:
        failures.append((basename, reason))


def _folder_bird_name(new_bird_cn: str, new_bird_en: str) -> str:
    """
    根据当前界面语言选择用于目录命名的鸟名，与处理流程建目录的规则一致
    （tools.zh_convert.species_folder_name：英文空格换下划线，繁体 TW 用台湾鸟名）。

    Folder name for the species in the current UI language, matching how the
    processing pipeline names folders.
    """
    from tools.zh_convert import species_folder_name
    return species_folder_name(new_bird_cn, new_bird_en)


def _species_update_fields(
    new_bird_cn: str, new_bird_en: str, species_extras: Optional[dict]
) -> dict:
    """
    组装一次鸟种变更要写进 DB 的字段：双语鸟名 + 可选的鸟种级属性。

    参数 / Parameters:
    new_bird_cn (str): 新中文鸟名，空串写 None。
    new_bird_en (str): 新英文鸟名，空串写 None。
    species_extras (Optional[dict]): 罕见度 / IUCN / 颜值；None 表示不动这三项。

    返回 / Returns:
    dict: 可直接交给 `report_db.update_photo` 的更新字典。

    Build the DB update for one species change: the two names plus, when
    provided, the species-level attributes (written verbatim, None included).
    """
    update = {
        "bird_species_cn": new_bird_cn or None,
        "bird_species_en": new_bird_en or None,
        # 用户指定的鸟种不再是连拍统一来的（#162）/ no longer burst-unified (#162)
        "burst_species_source": None,
    }
    if species_extras:
        update.update(species_extras)
    return update


def _apply_species_to_photo(
    photo: dict, new_bird_cn: str, new_bird_en: str,
    species_extras: Optional[dict],
) -> None:
    """
    把鸟种变更就地写进内存里的 photo 字典（DB 之外的那一份）。

    参数 / Parameters:
    photo (dict): 会被就地修改的照片记录。
    new_bird_cn (str): 新中文鸟名。
    new_bird_en (str): 新英文鸟名。
    species_extras (Optional[dict]): 鸟种级属性；None 表示不动。

    返回 / Return:
    None: 就地修改。

    Mirror the species change onto the in-memory photo dict.
    """
    photo["bird_species_cn"] = new_bird_cn
    photo["bird_species_en"] = new_bird_en
    photo["burst_species_source"] = None      # #162
    if species_extras:
        photo.update(species_extras)


def _change_bird_species_single(
    dir_path: str,
    photo: dict,
    new_bird_cn: str,
    new_bird_en: str,
    layout: str,
    report_db,
    db_key,
    failures: Optional[list] = None,
    changed_files: Optional[list] = None,
    species_extras: Optional[dict] = None,
) -> bool:
    """
    非连拍照片的鸟名变更：更新 DB 双语字段 + 按需移动文件。

    根目录下的照片（未整理）只更新 DB，不移动。
    changed_files 收集鸟名已变的用户文件路径（移动后），供上层写元数据。
    """
    current_abs = photo.get("current_path") or photo.get("original_path") or ""
    if not current_abs or not os.path.exists(current_abs):
        return False

    # 计算相对路径
    try:
        current_rel = os.path.relpath(current_abs, dir_path)
    except ValueError:
        return False

    # DB 更新内容（无论是否移动都写入）
    species_update: dict = _species_update_fields(
        new_bird_cn, new_bird_en, species_extras)

    # 根目录文件（未整理）：仅更新 DB 不移动
    if _is_in_root(current_rel):
        if report_db is not None:
            report_db.update_photo(db_key, species_update)
        _apply_species_to_photo(photo, new_bird_cn, new_bird_en, species_extras)
        # 没移动不等于不用改元数据：鸟名变了，Title/关键字照样要更新
        # Not moving does not mean not retagging: the species still changed.
        _collect_changed(changed_files, current_abs)
        return True

    # 计算新目标目录
    folder_name = _folder_bird_name(new_bird_cn, new_bird_en)
    rating = photo.get("rating") or 0
    layout = normalize_layout(layout)
    new_rel_folder = compute_target_folder(rating, folder_name or None, layout)
    old_rel_folder = os.path.dirname(current_rel)

    path_update: dict = {}
    if os.path.normpath(new_rel_folder) != os.path.normpath(old_rel_folder):
        # 移动 RAW + 配套 JPEG + XMP sidecar
        raw_stem = os.path.splitext(os.path.basename(current_abs))[0]
        files_to_move: list = [("raw", current_abs)]

        # 只搬「真配套 JPEG」(RAW+JPEG 双格式拍摄的那张)。temp_jpeg_path 常指向
        # .superpicky 里的内部缓存预览，把它搬进鸟种目录会造成真实损坏：再处理
        # 该目录时它与 RAW 同 prefix，organize 阶段会用它覆盖 RAW 的
        # current_path，RAW 从此被永久落在旧目录(2026-09-05 现网确认)。
        # Move only a real companion JPEG; temp_jpeg_path usually points at the
        # internal cache preview, and relocating that corrupts the library.
        # 纯 JPEG 照片的 temp_jpeg_path 就是它自己，只搬一次（issue #171）。
        # A JPEG-only photo's temp_jpeg_path is the body: move it once (#171).
        jpeg_abs, jpeg_is_body = _companion_jpeg(current_abs, photo, dir_path)
        if jpeg_abs:
            files_to_move.append(("jpeg", jpeg_abs))

        xmp_abs = os.path.join(os.path.dirname(current_abs), raw_stem + ".xmp")
        if os.path.exists(xmp_abs):
            files_to_move.append(("xmp", xmp_abs))
        files_to_move += _dop_files(current_abs, jpeg_abs)

        new_abs_folder = os.path.join(dir_path, new_rel_folder)
        if not _inside(new_abs_folder, dir_path):
            _record_failure(failures, os.path.basename(current_abs), "outside_folder")
            return False
        os.makedirs(new_abs_folder, exist_ok=True)

        raw_moved = False
        for kind, src in files_to_move:
            basename = os.path.basename(src)
            dst = os.path.join(new_abs_folder, basename)
            if os.path.exists(dst):
                # 目标已有同名文件：不覆盖，但必须回报（原来是静默 continue）
                _record_failure(failures, basename, "target_exists")
                continue
            try:
                shutil.move(src, dst)
                rel = os.path.join(new_rel_folder, basename)
                if kind == "raw":
                    raw_moved = True
                    path_update["current_path"] = rel
                    photo["current_path"] = os.path.join(dir_path, rel)
                    _collect_changed(changed_files, photo["current_path"])
                    if jpeg_is_body:
                        # 纯 JPEG：temp_jpeg_path 随本体指向新位置（#171）
                        # JPEG-only: temp_jpeg_path follows the body (#171).
                        path_update["temp_jpeg_path"] = rel
                        photo["temp_jpeg_path"] = photo["current_path"]
                elif kind == "jpeg":
                    path_update["temp_jpeg_path"] = rel
                    photo["temp_jpeg_path"] = os.path.join(dir_path, rel)
                    _collect_changed(changed_files, photo["temp_jpeg_path"])
            except Exception as exc:
                _record_failure(
                    failures, basename, f"move_error:{exc.__class__.__name__}"
                )

        # RAW 没搬走就不改 DB 鸟种，避免 DB 与磁盘目录说法不一致
        # Leave the species untouched when the RAW stayed behind.
        if not raw_moved:
            return False

        # 更新 manifest
        raw_basename = os.path.basename(current_abs)
        _update_manifest(dir_path, raw_basename, new_rel_folder)
        if jpeg_abs and "temp_jpeg_path" in path_update:
            _update_manifest(dir_path, os.path.basename(jpeg_abs), new_rel_folder)

        # 清理旧目录（若已空）
        _cleanup_empty_dirs(dir_path, os.path.dirname(current_abs))

    # 目录未变(例如低星照片一律归「其他鸟类」)时上面不会登记，这里补上：
    # 只要鸟名变了就得改元数据。
    # When the folder did not change, still retag: the species changed.
    _collect_changed(changed_files, photo.get("current_path") or current_abs)

    # 合并写入 DB
    all_updates = {**species_update, **path_update}
    if report_db is not None:
        report_db.update_photo(db_key, all_updates)

    _apply_species_to_photo(photo, new_bird_cn, new_bird_en, species_extras)
    return True


def _change_bird_species_burst(
    dir_path: str,
    photo: dict,
    new_bird_cn: str,
    new_bird_en: str,
    layout: str,
    report_db,
    failures: Optional[list] = None,
    changed_files: Optional[list] = None,
    species_extras: Optional[dict] = None,
    group: Optional[list] = None,
    outcomes: Optional[dict] = None,
) -> bool:
    """
    连拍组的鸟名变更：整组文件夹整体移动，批量更新组内所有照片的 DB 记录。

    鸟种级属性（罕见度/IUCN/颜值）同样整组写：报告的鸟种块是从组内**锐度最高**
    的那张取这些值的，只写代表图的话，取到的很可能仍是旧鸟种的数据。
    The species-level attributes are written to every member, because the
    report picks a block's badges from the sharpest frame, not the leader.

    changed_files 收集组内每一张的新路径——整组都改成了新鸟种，元数据也得
    整组更新，只写代表图会让组内其余照片留着错误鸟名。

    目录变换规则：只替换鸟名父目录，星等子目录保持不变。

    整组要么都改要么都不改：失败以这张照片的文件名回报，由 merge_bird_species
    摊到组内每张；成功时把组内每张登记进 outcomes（见 change_bird_species）。
    All or nothing: a failure is recorded under this photo's name and spread over
    the group by merge_bird_species; on success outcomes lists every member.
    """
    current_abs = photo.get("current_path") or photo.get("original_path") or ""
    if not current_abs or not os.path.exists(current_abs):
        return False

    photo_name = os.path.basename(current_abs)
    burst_folder_abs = os.path.dirname(current_abs)
    burst_folder_name = os.path.basename(burst_folder_abs)
    if not burst_folder_name.startswith("burst_"):
        # burst 目录下又套了子目录 / a sub-folder nested inside the burst folder
        _record_failure(failures, photo_name, "unexpected_layout")
        return False

    rating_folder_abs = os.path.dirname(burst_folder_abs)
    try:
        rating_folder_rel = os.path.relpath(rating_folder_abs, dir_path)
    except ValueError:  # Windows 跨盘符 / different drives
        _record_failure(failures, photo_name, "outside_folder")
        return False

    parts = os.path.normpath(rating_folder_rel).split(os.sep)
    if len(parts) != 2:
        # 不是「鸟种/星级」两层，认不出哪一段是鸟名，不能乱搬
        # Not the two-level species/rating layout: no telling which part is the species
        _record_failure(failures, photo_name, "unexpected_layout")
        return False

    layout_norm = normalize_layout(layout)
    folder_name = _folder_bird_name(new_bird_cn, new_bird_en)

    if layout_norm == "species-first":
        old_bird_part, rating_part = parts[0], parts[1]
        new_rating_folder_rel = os.path.join(folder_name or old_bird_part, rating_part)
    else:  # rating-first
        rating_part, old_bird_part = parts[0], parts[1]
        new_rating_folder_rel = os.path.join(rating_part, folder_name or old_bird_part)

    # 执行移动（仅在目录实际改变时）
    moved = False
    if os.path.normpath(new_rating_folder_rel) != os.path.normpath(rating_folder_rel):
        new_burst_parent_abs = os.path.join(dir_path, new_rating_folder_rel)
        if not _inside(new_burst_parent_abs, dir_path):
            _record_failure(failures, photo_name, "outside_folder")
            return False
        os.makedirs(new_burst_parent_abs, exist_ok=True)
        new_burst_abs = os.path.join(new_burst_parent_abs, burst_folder_name)
        if os.path.exists(new_burst_abs):
            # 目标已有同名连拍文件夹：整组不动，回报失败
            _record_failure(failures, photo_name, "target_exists")
            return False
        try:
            shutil.move(burst_folder_abs, new_burst_parent_abs)
            moved = True
            # burst 文件夹移走后，清理旧星等目录和鸟种目录（若已空）
            _cleanup_empty_dirs(dir_path, rating_folder_abs)
        except Exception as exc:
            _record_failure(
                failures, photo_name, f"move_error:{exc.__class__.__name__}"
            )
            return False

    # 批量更新组内所有照片的 DB 记录
    burst_id = photo.get("burst_id")
    is_merged = hasattr(report_db, "root_dir")
    burst_photos = (
        report_db.get_photos_by_burst_id(burst_id, dir_path)
        if is_merged
        else report_db.get_photos_by_burst_id(burst_id)
    ) if report_db is not None else []

    species_update = _species_update_fields(
        new_bird_cn, new_bird_en, species_extras)

    for bp in burst_photos:
        bp_filename = bp["filename"]
        update = dict(species_update)

        bp_cur_path = bp.get("current_path") or ""
        if moved:
            if bp_cur_path:
                bp_basename = os.path.basename(bp_cur_path)
                new_cur_rel = os.path.join(
                    new_rating_folder_rel, burst_folder_name, bp_basename
                )
                update["current_path"] = new_cur_rel
                bp_abs = os.path.join(dir_path, new_cur_rel)
                if lies_inside(bp_abs, dir_path):
                    _collect_changed(changed_files, bp_abs)
                _update_manifest(
                    dir_path, bp_basename,
                    os.path.join(new_rating_folder_rel, burst_folder_name),
                )
                if bp_filename == photo.get("filename"):
                    photo["current_path"] = os.path.join(dir_path, new_cur_rel)

        if not moved and bp_cur_path:
            # 目录没变（同名鸟种目录）也要更新元数据
            # Folder unchanged, but the species did change — still retag.
            bp_abs = os.path.join(dir_path, bp_cur_path)  # 绝对路径原样保留 / absolute stays as is
            if lies_inside(bp_abs, dir_path):
                _collect_changed(changed_files, bp_abs)

        if is_merged:
            bp_key = (bp.get("source_dir", ""), bp_filename)
        else:
            bp_key = bp_filename

        if report_db is not None:
            report_db.update_photo(bp_key, update)

        if bp_filename == photo.get("filename"):
            _apply_species_to_photo(photo, new_bird_cn, new_bird_en, species_extras)

    if outcomes is not None:
        for member in [photo, *(group or []), *burst_photos]:
            outcomes[member.get("filename")] = moved
    return True


def _update_manifest(dir_path: str, basename: str, new_folder: str) -> None:
    """
    更新 .superpicky_manifest.json 中指定文件的 folder 字段。
    Update the 'folder' field for the given file in the manifest JSON.
    """
    manifest_path = os.path.join(dir_path, ".superpicky_manifest.json")
    if not os.path.exists(manifest_path):
        return
    with _manifest_lock:
        try:
            with open(manifest_path, "r", encoding="utf-8") as f:
                manifest = json.load(f)
            changed = False
            for entry in manifest.get("files", []):
                if entry.get("filename") == basename:
                    entry["folder"] = new_folder
                    changed = True
                    break
            if changed:
                with open(manifest_path, "w", encoding="utf-8") as f:
                    json.dump(manifest, f, ensure_ascii=False, indent=2)
        except Exception:
            pass


def merge_bird_species(
    dir_path: str,
    photos: list,
    new_bird_cn: str,
    new_bird_en: str,
    layout: str,
    report_db,
    db_key_of,
    progress_cb=None,
    changed_files: Optional[list] = None,
    species_extras: Optional[dict] = None,
) -> dict:
    """
    整种合并：把一批照片（通常是同一个被识别错的鸟种的全部照片）统一改为新鸟种。

    参数 / Args:
        dir_path:    批处理根目录（绝对路径）
        photos:      待改鸟种的 photo 字典列表，current_path 已解析为绝对路径
        new_bird_cn: 新中文鸟名
        new_bird_en: 新英文鸟名
        layout:      "species-first" | "rating-first"
        report_db:   ReportDB / MergedReportDB 实例，或 None
        db_key_of:   callable(photo) -> db_key，由调用方提供，避免 core 依赖 ui
        progress_cb: callable(done, total, filename) -> bool，返回 False 表示用户取消
        changed_files: 可选列表；收集所有鸟名已变的用户文件（移动后的绝对路径），
                     供调用方统一写 XMP Title/关键字。连拍组由
                     change_bird_species 整组登记，组内每张都会进来。
                     Optional list collecting post-move paths for the caller's
                     metadata write; burst members are included as a group.
        species_extras: 可选的鸟种级属性（罕见度/IUCN/颜值），整批统一写入——
                     合并的目标是同一个鸟种，这三个值对全批完全相同。
                     Optional species-level attributes, identical for the batch.

    返回 / Returns:
        {
            "moved":     实际移动了文件的照片数,
            "db_only":   只更新了 DB 鸟名、未移动文件的照片数（未整理的根目录照片）,
            "failed":    [(文件名, 原因代码)]，传入的照片凡是没改成的都在里面,
            "changed":   真正改成功的 filename 列表，含连拍组里没传进来的成员,
            "cancelled": 是否被用户中途取消,
        }

    Merge a whole species: retag every given photo to the new species.
    """
    moved = 0
    db_only = 0
    failed: list = []
    changed: list = []
    total = len(photos)
    done = 0
    cancelled = False

    for first, members in _group_by_burst(photos):
        # 代表图的文件若已不在，换一张还在的，免得它一张拖累整组
        # Lead with a frame that still exists, so one deleted file cannot fail the group
        leader = next((m for m in members
                       if os.path.exists(m.get("current_path") or "")), first)
        group_failures: list = []
        outcomes: dict = {}
        paths = {id(m): m.get("current_path") or m.get("original_path") or ""
                 for m in members}
        change_bird_species(
            dir_path, leader, new_bird_cn, new_bird_en, layout,
            report_db, db_key_of(leader), group_failures, changed_files,
            species_extras, members, outcomes,
        )
        changed.extend(outcomes)
        reported = {name for name, _reason in group_failures}
        for member in members:
            name = member.get("filename")
            if name in outcomes:
                if outcomes[name]:
                    moved += 1
                else:
                    db_only += 1
                _apply_species_to_photo(
                    member, new_bird_cn, new_bird_en, species_extras)
                continue
            # 没改成的每张都要有交代：整组失败时只记了代表图，这里补齐其余成员
            # Every unchanged photo is accounted for: a whole-group failure was
            # recorded for the leader only
            basename = os.path.basename(paths[id(member)]) or str(name or "?")
            if basename not in reported:
                reason = group_failures[0][1] if group_failures else "unexpected_layout"
                _record_failure(group_failures, basename, reason)
                reported.add(basename)
        failed.extend(group_failures)
        done += len(members)
        if progress_cb is not None:
            if progress_cb(done, total, leader.get("filename", "")) is False:
                cancelled = True
                break

    return {
        "moved": moved,
        "db_only": db_only,
        "failed": failed,
        "changed": changed,
        "cancelled": cancelled,
    }


def plan_species_merge(dir_path: str, photos: list, new_bird_cn: str, new_bird_en: str,
                       layout: str) -> dict:
    """
    整种合并的预览：会改几张、几个连拍组、照片会到哪些文件夹。只读，不动文件和库。

    目录算法与 merge_bird_species 实际搬动时一致：已归进 burst_xxx 的整组只换鸟种那一级，
    其余按星级和布局计算；直接在根目录下的照片不搬，不计入文件夹。

    参数 / Args:
        dir_path (str):    批处理根目录（绝对路径）/ batch root
        photos (list):     待改的 photo 字典，current_path 已是绝对路径 / photos, absolute paths
        new_bird_cn (str): 新中文鸟名 / new Chinese name
        new_bird_en (str): 新英文鸟名 / new English name
        layout (str):      目录布局 / folder layout

    返回 / Returns:
        dict: {"photos": 张数, "bursts": 连拍组数, "folders": [相对目录]}；目录用 "/" 分隔，
            空串表示批次根目录 / folders use "/", and "" is the batch root

    Preview of a whole-species merge (read-only). Folders follow the rules the real
    move uses; photos sitting directly in the root do not move and add no folder.
    """
    layout = normalize_layout(layout)
    name = _folder_bird_name(new_bird_cn, new_bird_en)
    folders: set = set()
    for photo in photos:
        current = photo.get("current_path") or photo.get("original_path") or ""
        if not current or not lies_inside(current, dir_path):
            continue
        rel = os.path.relpath(current, dir_path)
        if _is_in_root(rel):
            continue
        parts = os.path.normpath(os.path.dirname(rel)).split(os.sep)
        if photo.get("burst_id") and _in_burst_folder(dir_path, current) and len(parts) == 3:
            species_at = 0 if layout == "species-first" else 1
            parts[species_at] = name or parts[species_at]
            folders.add("/".join(parts[:2]))
        else:
            folders.add(compute_target_folder(
                photo.get("rating") or 0, name or None, layout).replace(os.sep, "/"))
    return {
        "photos": len(photos),
        "bursts": len({p.get("burst_id") for p in photos if p.get("burst_id")}),
        "folders": sorted(folders),
    }


def _group_by_burst(photos: list) -> list:
    """
    把照片按 burst_id 分组：同一连拍组只保留一个代表用于调用移动逻辑，
    因为 change_bird_species 会整组处理——重复调用时第二张的 current_path
    已失效，会被误判为失败。

    返回 / Returns:
        [(代表 photo, [组内全部 photo])]，非连拍照片自成一组。

    Group photos by burst_id; a burst folder is moved as a whole, so calling
    the mover once per member would fail on the second one.
    """
    groups: list = []
    burst_members: dict = {}
    for photo in photos:
        burst_id = photo.get("burst_id")
        if not burst_id:
            groups.append((photo, [photo]))
            continue
        if burst_id in burst_members:
            burst_members[burst_id].append(photo)
            continue
        members = [photo]
        burst_members[burst_id] = members
        groups.append((photo, members))
    return groups
