# -*- coding: utf-8 -*-
"""
重置前看一眼选中的文件夹像不像「一天的照片」，防止误选上级。只读。

正常是鸟种、星级两层；连拍和导出文件夹是软件自己建的，不算一层（实测 127 个选过片的文件夹，
不算它们时 123 个在两层以内）。

Before a reset, checks whether the chosen folder looks like one day of photos, to catch a
parent picked by mistake. Read-only. Species and rating make two levels; burst and export
folders are the app's own and do not count.
"""
import os
import re
from typing import Any, Dict, List

NORMAL_DEPTH = 2
MAX_LISTED = 5
_EXPORT_FOLDERS = {"export"}
# 相机自己建的文件夹，如 100NCZ_9 / Folders made by the camera, such as 100NCZ_9
_CAMERA_FOLDER = re.compile(r"\d{3}[A-Za-z0-9_]{5}")


def _is_day_folder(path: str, name: str) -> bool:
    """
    是否像单独选过片的一天：名字带数字（鸟名没有数字），并且有选片记录或星级子文件夹。

    参数:
    path (str): 子文件夹路径
    name (str): 子文件夹名

    返回:
    bool: 像一天的照片为 True

    Whether it looks like a day culled on its own: a digit in the name (species names have
    none) plus a cull record or rating subfolders.
    """
    from tools.find_bird_util import _has_superpicky_children, _is_superpicky_folder, has_own_cull_record

    return (any(c.isdigit() for c in name) and not _CAMERA_FOLDER.fullmatch(name)
            and not _is_superpicky_folder(name)
            and (has_own_cull_record(path) or _has_superpicky_children(path)))


def inspect_reset_scope(directory: str) -> Dict[str, Any]:
    """
    统计照片最深在第几层，并找出里面的日期文件夹。

    参数:
    directory (str): 准备重置的文件夹

    返回:
    Dict[str, Any]: depth 最深层数；deep 是否超过正常层数；deepest 最深的几个子文件夹
        （相对路径，"/" 分隔）；days 两个以上日期文件夹的相对路径，不足两个时为空

    How deep the photos lie, and the day folders inside. `days` is empty with fewer than two.
    """
    from constants import HEIF_EXTENSIONS, JPG_EXTENSIONS, RAW_EXTENSIONS

    photo_exts = {e.lower() for e in (*RAW_EXTENSIONS, *JPG_EXTENSIONS, *HEIF_EXTENSIONS)}
    by_depth: Dict[int, List[str]] = {}
    days: List[str] = []
    for root, dirs, files in os.walk(directory):
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and not os.path.islink(os.path.join(root, d)))
        rel = os.path.relpath(root, directory)
        parts = [] if rel == os.curdir else rel.split(os.sep)
        if parts and _is_day_folder(root, parts[-1]):
            days.append("/".join(parts))
        levels = [p for p in parts if not p.startswith("burst_") and p.lower() not in _EXPORT_FOLDERS]
        if any(os.path.splitext(f)[1].lower() in photo_exts and not f.startswith(".") for f in files):
            names = by_depth.setdefault(len(levels), [])
            if "/".join(levels) not in names:
                names.append("/".join(levels))
    depth = max(by_depth, default=0)
    deep = depth > NORMAL_DEPTH
    return {"depth": depth, "deep": deep, "deepest": by_depth[depth][:MAX_LISTED] if deep else [],
            "days": days if len(days) > 1 else []}
