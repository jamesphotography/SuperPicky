# -*- coding: utf-8 -*-
"""
单个目录的重置（把选片整理过的照片移回原位、清掉评分目录与缓存）——界面与命令行共用。

此前界面与命令行各有一份实现：界面版在 V4.3.0 做过数据安全修复（同名跳过不覆盖、
目录确实为空才删除），命令行版没跟上——同名先删、移动失败也无条件 rmtree 子目录与
评分目录，会丢照片。界面的批量重置还会对已处理的子目录调用命令行版。现在两者都走这里。

Reset one directory (move organized photos back, remove rating folders and the
cache), shared by the GUI and the CLI. The CLI used to keep its own copy that
missed the V4.3.0 data-safety fixes (it deleted same-name files and removed
folders unconditionally), and the GUI's batch reset called it for subfolders.
"""
from __future__ import annotations

import os
import shutil
from typing import Callable


def _inside(path: str, root: str) -> bool:
    """
    path 的真实位置（解析符号链接后）是否仍在 root 之内。

    参数:
    path (str): 待检查的路径
    root (str): 照片目录

    返回:
    bool: 在 root 之内为 True

    Whether path, with symlinks resolved, still lies inside root.
    """
    return _inside_real(os.path.realpath(path), os.path.realpath(root))


def _inside_real(real: str, base: str) -> bool:
    """
    已解析的 real 是否在已解析的 base 之内。/ Whether resolved real lies inside resolved base.
    """
    try:
        return os.path.commonpath([real, base]) == base
    except ValueError:  # Windows 上不同盘符 / different drives on Windows
        return False


def lies_inside(path: str, root: str) -> bool:
    """
    改星级、改鸟种能不能搬动并写入 path：它和它的 .xmp 都必须真正在 root 之内。

    report.db 里的路径不可全信（文件夹可能是别人给的）。既查条目放在哪里（搬的是它），
    也查解析链接后落在哪里（写的是它）。path 不能先 normpath：「链接/../」由系统解析时
    落在链接目标的上一级，先化简就和实际访问的不是同一个位置了。

    参数:
    path (str): 照片的绝对路径，不要求存在
    root (str): 照片目录

    返回:
    bool: 可以改动为 True

    Whether an edit may move and write path: it and its .xmp must truly be inside root.
    Paths in report.db cannot be trusted. Both the entry (what a move takes) and its
    resolved target (what a write reaches) are checked. The path is not normalized
    first: the system resolves "link/.." to the parent of the link's target.
    """
    parent, name = os.path.split(path)
    if name in ("", ".", ".."):
        return False
    folder, base = os.path.realpath(parent), os.path.realpath(root)
    names = (name, os.path.splitext(name)[0] + ".xmp")
    return _inside_real(folder, base) and all(
        _inside_real(os.path.realpath(os.path.join(folder, n)), base) for n in names)


def _safe_to_move(src: str, root: str) -> bool:
    """
    重置只移动照片目录里的真实文件：符号链接、解析后落到目录外的路径一律不碰。

    否则评分目录里一个指向外部文件夹的符号链接，会让重置把外部文件「移回」照片目录
    （命令行旧实现有这层保护，统一实现时须保留）。

    Reset moves only real files inside the photo folder: never a symlink or a
    path that resolves outside it, or a symlink in a rating folder would pull
    files from elsewhere into the photo folder.
    """
    return os.path.isfile(src) and not os.path.islink(src) and _inside(src, root)


def reset_single_directory(
    directory_path: str,
    i18n,
    log: Callable[[str], None],
    skip_exif_reset: bool = False,
    exiftool_mgr=None,
    clear_species_locks: bool = False,
) -> dict:
    """
    重置一个目录：按归类清单把视频移回原位 → 摊平连拍/鸟种子目录 → 按清单与目录名把照片移回根目录 → 重置 EXIF
    → 删除已经清空的评分目录 → 删除 .superpicky 与清单文件。

    单独选过片的子目录（自带 report.db 或归类清单）不按目录结构摊平，在星级目录里也一样；
    只有上级清单里明确记着的照片才移回。

    数据安全约定（V4.3.0）：任何一步遇到同名文件都跳过、绝不覆盖；评分目录只在里面
    确实没有文件时才删除，有残留就保留并在日志里列出。

    参数:
    directory_path (str): 要重置的目录
    i18n: 国际化对象（用 logs.* 文案）
    log (Callable[[str], None]): 日志输出（界面传信号发射函数，命令行传 print）
    skip_exif_reset (bool): 「快速复原」时为 True：不重置 EXIF、保留 .superpicky 缓存
    exiftool_mgr: ExifToolManager 实例，缺省时取全局单例

    返回:
    dict: {"success": bool, "restore_stats": dict}

    Reset one directory with the V4.3.0 data-safety rules: never overwrite a
    same-name file, and remove a rating folder only once it is truly empty.
    Subfolders culled on their own are never flattened by structure, inside a rating
    folder either; only photos the parent's manifest lists go back.
    """
    from tools.find_bird_util import has_own_cull_record, reset

    if exiftool_mgr is None:
        from tools.exiftool_manager import get_exiftool_manager
        exiftool_mgr = get_exiftool_manager()
    # 先复原视频归类：后面「按目录名摊平」也会把视频搬回根目录，但恢复不了原来的文件名。
    # 5.0 去掉旧界面时漏了这一步（4.x 由主窗口调用）。
    # Restore organized videos first: the name-based flatten below would also move them
    # back, but without their original names. The 4.x main window used to do this.
    try:
        from tools.video_organizer import restore_organized_videos
        videos = restore_organized_videos(directory_path, log=log)
        if videos["manifest"]:
            log(i18n.t("logs.video_restore_done",
                       restored=videos["restored"], dirs=videos["dirs_removed"]))
    except Exception as e:
        log(i18n.t("logs.video_restore_failed", error=e))

    # 第 0 步：摊平评分目录下的连拍/鸟种子目录 / step 0: flatten burst/species subfolders
    log(i18n.t("logs.reset_step0"))
    from constants import ALL_RATING_FOLDER_NAMES
    rating_dirs = sorted(ALL_RATING_FOLDER_NAMES)
    subdir_stats = {'dirs_removed': 0, 'files_restored': 0}

    for rating_dir in rating_dirs:
        rating_path = os.path.join(directory_path, rating_dir)
        # 评分目录本身是符号链接时不碰（不会是本软件建的）/ skip a symlinked rating folder
        if not os.path.exists(rating_path) or os.path.islink(rating_path):
            continue
        # 星级目录自己又单独选过片：不摊平 / culled again on its own: leave it
        if has_own_cull_record(rating_path):
            continue

        for entry in os.listdir(rating_path):
            entry_path = os.path.join(rating_path, entry)
            if (os.path.isdir(entry_path) and not os.path.islink(entry_path)
                    and not has_own_cull_record(entry_path)):
                # 递归将所有文件移回评分目录（V4.3.0: 同名跳过、绝不覆盖删除；
                # 不进入、不移动符号链接）
                # Move files back (skip same names; never follow or move symlinks)
                for root, dirs, files in os.walk(entry_path):
                    dirs[:] = [d for d in dirs
                               if not os.path.islink(os.path.join(root, d))
                               and not has_own_cull_record(os.path.join(root, d))]
                    for filename in files:
                        src = os.path.join(root, filename)
                        dst = os.path.join(rating_path, filename)
                        if _safe_to_move(src, directory_path):
                            if os.path.exists(dst):
                                continue  # 同名保留两者，不覆盖（数据安全）
                            try:
                                shutil.move(src, dst)
                                subdir_stats['files_restored'] += 1
                            except Exception as e:
                                log(i18n.t("logs.move_failed", filename=filename, error=e))

                # 删除子目录（V4.3.0: 仅当其内已无任何文件，避免误删残留）
                try:
                    if os.path.isdir(entry_path) and not any(
                        fs for _r, _d, fs in os.walk(entry_path)
                    ):
                        shutil.rmtree(entry_path, ignore_errors=True)
                        subdir_stats['dirs_removed'] += 1
                except Exception as e:
                    log(i18n.t("logs.burst_clean_failed", entry=entry, error=e))

    if subdir_stats['dirs_removed'] > 0:
        log(i18n.t("logs.burst_cleaned", dirs=subdir_stats['dirs_removed'], files=subdir_stats['files_restored']))
    else:
        log(i18n.t("logs.burst_no_clean"))

    log(i18n.t("logs.reset_step1"))
    restore_stats = exiftool_mgr.restore_files_from_manifest(
        directory_path, log_callback=log, i18n=i18n
    )

    restored_count = restore_stats.get('restored', 0)
    if restored_count > 0:
        log(i18n.t("logs.restored_files", count=restored_count))

    # V4.0.5: Manifest 可能不包含所有文件，扫描评分目录将残留文件移回根目录
    fallback_restored = 0
    for rating_dir in rating_dirs:
        rating_path = os.path.join(directory_path, rating_dir)
        if not os.path.exists(rating_path) or os.path.islink(rating_path):
            continue
        # 星级目录自己又单独选过片：不摊平 / culled again on its own: leave it
        if has_own_cull_record(rating_path):
            continue

        for filename in os.listdir(rating_path):
            src = os.path.join(rating_path, filename)
            dst = os.path.join(directory_path, filename)
            if _safe_to_move(src, directory_path):
                if os.path.exists(dst):
                    continue  # V4.3.0: 同名不覆盖根目录原文件（数据安全）
                try:
                    shutil.move(src, dst)
                    fallback_restored += 1
                except Exception as e:
                    log(i18n.t("logs.move_failed", filename=filename, error=e))

    if fallback_restored > 0:
        log(i18n.t("logs.restored_files", count=fallback_restored))

    # V4.3.1: 无条件「按目录名摊平」兜底——把仍残留在 鸟种/星级/burst_
    # 子目录里的文件递归移回根目录。manifest 可能不完整（连拍成员未入库等），
    # 仅靠上面的 manifest/根目录评分扫描会遗漏鸟种优先布局下的深层文件。
    # force_flatten 幂等安全（同名不覆盖、只动 SuperPicky 目录、不碰用户目录），
    # 无残留时 moved=0，因此始终执行无副作用。
    # V4.3.1: unconditional name-based flatten safety net — recursively move
    # any files still stranded in species/rating/burst_ subdirs back to root.
    flatten_moved = 0
    try:
        from tools.find_bird_util import force_flatten_directory
        _fstats = force_flatten_directory(directory_path, log_callback=log, i18n=i18n)
        flatten_moved = int(_fstats.get("moved", 0)) if _fstats else 0
    except Exception as _fe:
        log(f"⚠️ flatten fallback failed: {_fe}")

    # 恢复总数 = manifest 恢复 + 评分目录兜底 + 按目录名摊平兜底（合并显示,避免数字与实际不符）
    total_restored = restored_count + fallback_restored + flatten_moved
    if total_restored == 0:
        log(i18n.t("logs.no_files_to_restore"))
    else:
        log(i18n.t("logs.restored_files", count=total_restored))

    # V4.0.4: 根据模式决定是否重置EXIF
    # 读取/清理人工确认鸟种锁定文件（常规重置保留，勾选彻底清除时一并删除）
    # Load or clear user-confirmed species locks (.superpicky_locks.json)
    from core.species_locks import (
        clear_species_locks as _clear_species_locks_file,
        load_species_locks as _load_species_locks,
    )
    if clear_species_locks:
        if _clear_species_locks_file(directory_path):
            log("  ✅ .superpicky_locks.json")
        locked_stems: set = set()
    else:
        locked_stems = set(_load_species_locks(directory_path).keys())

    if skip_exif_reset:
        log("\n" + i18n.t("logs.skip_exif_reset"))
        success = True
    else:
        log("\n" + i18n.t("logs.reset_step2"))
        success = reset(directory_path, log_callback=log, i18n=i18n, locked_stems=locked_stems)

    # V3.9: 删除评分目录（所有文件已移走）
    log(i18n.t("logs.reset_step3"))
    from tools.find_bird_util import cleanup_ignorable_reset_residue
    deleted_dirs = 0
    for rating_dir in rating_dirs:
        rating_path = os.path.join(directory_path, rating_dir)
        if (os.path.exists(rating_path) and os.path.isdir(rating_path)
                and not os.path.islink(rating_path)):
            # 先清理系统元数据残留，再判断是否仍有真实文件需要保留。
            # Remove OS metadata residue first, then preserve any real files that remain.
            cleanup_ignorable_reset_residue(rating_path)
            # V4.3.0: 仅当评分目录内已无任何文件才删除，避免误删残留（数据安全）
            residual_files = []
            for _r, _d, fs in os.walk(rating_path):
                # 指向目录的符号链接在 os.walk 里算目录且不深入，也当作残留保留，
                # 免得用户自己放的链接被一起删掉
                # A symlink to a folder shows up as a directory and is not walked;
                # keep it as a leftover so the user's link is not removed
                _links = [d for d in _d if os.path.islink(os.path.join(_r, d))]
                for _filename in list(fs) + _links:
                    _rel = os.path.relpath(os.path.join(_r, _filename), rating_path)
                    residual_files.append(_rel)
            if residual_files:
                sample = ", ".join(residual_files[:3])
                if len(residual_files) > 3:
                    sample = f"{sample}, ..."
                log(i18n.t("logs.empty_dir_delete_failed",
                                dir=rating_dir,
                                error=i18n.t("logs.reset_dir_has_leftovers", sample=sample)))
                continue
            try:
                shutil.rmtree(rating_path, ignore_errors=True)
                log(i18n.t("logs.empty_dir_deleted", dir=rating_dir))
                deleted_dirs += 1
            except Exception as e:
                log(i18n.t("logs.empty_dir_delete_failed", dir=rating_dir, error=e))

    # V4.0.5: 清理 .superpicky 隐藏目录和 manifest 文件
    # Quick Restore: 重新处理时保留 .superpicky 缓存（预览图复用，节省时间）
    superpicky_dir = os.path.join(directory_path, ".superpicky")
    if not skip_exif_reset and os.path.exists(superpicky_dir):
        # #146：跨平台删除（去只读 + 重试）；原兜底 `rm -rf` 在 Windows 上不存在
        # #146: cross-platform removal; the old `rm -rf` fallback does not exist on Windows
        from core.superpicky_dir import remove_superpicky_dir
        if remove_superpicky_dir(directory_path):
            log("  ✅ .superpicky/")
            deleted_dirs += 1
        else:
            leftovers = ", ".join(sorted(os.listdir(superpicky_dir))[:5])
            log(i18n.t("logs.reset_cache_delete_failed", error=leftovers))
    elif skip_exif_reset:
        log(i18n.t("logs.reset_cache_kept"))

    manifest_file = os.path.join(directory_path, ".superpicky_manifest.json")
    if os.path.exists(manifest_file):
        try:
            os.remove(manifest_file)
            log("  ✅ .superpicky_manifest.json")
        except Exception as e:
            log(i18n.t("logs.manifest_delete_failed", error=e))

    # 清理 macOS ._burst_XXX 残留文件
    for filename in os.listdir(directory_path):
        if filename.startswith('._burst_') or filename.startswith('._其他') or filename.startswith('._栗'):
            try:
                os.remove(os.path.join(directory_path, filename))
            except Exception:
                pass

    if deleted_dirs > 0:
        log(i18n.t("logs.empty_dirs_cleaned", count=deleted_dirs))
    else:
        log(i18n.t("logs.no_empty_dirs"))

    return {"success": success, "restore_stats": restore_stats}
