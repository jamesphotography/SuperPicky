# -*- coding: utf-8 -*-
"""
用户人工确认鸟种的目录级持久化存储（.superpicky_locks.json）。
Directory-level persistence for user-confirmed bird species (.superpicky_locks.json).

当用户在识鸟面板点击「确认」或手动修改鸟种时，除写入 report.db（species_locked=1）
外，还将锁定记录落盘到照片根目录的 `.superpicky_locks.json`。这样即使执行目录
重置（删除 `.superpicky/` 与 `report.db`）或重新运行选鸟，人工确认过的鸟种依然
会被保留并自动沿用，除非用户在重置时显式勾选「同时清除人工确认的鸟种」。

When a user confirms a species in the BirdID panel or manually edits a species,
in addition to marking `species_locked=1` in `report.db`, we persist the lock
in `<photo_dir>/.superpicky_locks.json`. That way, normal directory resets
(which delete `.superpicky/` and `report.db`) and subsequent re-culls preserve
user-confirmed species unless the user explicitly opts to clear locks on reset.
"""

from __future__ import annotations

import json
import os
import tempfile
from datetime import datetime, timezone
from typing import Dict, Iterable, Mapping, Optional

SPECIES_LOCKS_FILENAME = ".superpicky_locks.json"


def lock_file_path(directory: str) -> str:
    """
    返回指定目录下的鸟种锁定文件绝对路径。

    参数:
    directory (str): 照片根目录路径

    返回:
    str: `.superpicky_locks.json` 完整路径

    Return the path to `.superpicky_locks.json` inside `directory`.
    """
    return os.path.join(directory, SPECIES_LOCKS_FILENAME)


def normalize_stem(filename: str) -> str:
    """
    将文件名或路径归一化为小写无扩展名 stem，用于跨 RAW/JPG/XMP 匹配。

    参数:
    filename (str): 文件名、相对路径或绝对路径

    返回:
    str: 小写 stem（不含目录与扩展名）

    Normalize a filename or path to a lowercase extensionless stem for
    cross-format (RAW/JPG/XMP) matching.
    """
    base = os.path.basename(filename.replace("\\", "/")).strip()
    stem, _ = os.path.splitext(base)
    return (stem or base).lower()


def load_species_locks(directory: str) -> Dict[str, Dict[str, str]]:
    """
    读取目录下的用户确认鸟种锁定记录。文件不存在或损坏时安全返回空字典。

    参数:
    directory (str): 照片根目录路径

    返回:
    Dict[str, Dict[str, str]]: `{stem_lower: {"cn": ..., "en": ..., "latin": ..., "locked_at": ...}}`

    Load user-confirmed species locks for `directory`; returns `{}` if missing or unreadable.
    """
    path = lock_file_path(directory)
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            raw = json.load(fh)
        if not isinstance(raw, dict):
            return {}
        entries = raw.get("locks") if isinstance(raw.get("locks"), dict) else raw
        result: Dict[str, Dict[str, str]] = {}
        for k, v in entries.items():
            if not isinstance(k, str) or not isinstance(v, dict):
                continue
            cn = str(v.get("cn") or "").strip()
            en = str(v.get("en") or "").strip()
            latin = str(v.get("latin") or "").strip()
            if not (cn or en or latin):
                continue
            stem = normalize_stem(k)
            if not stem:
                continue
            result[stem] = {
                "cn": cn,
                "en": en,
                "latin": latin,
                "locked_at": str(v.get("locked_at") or ""),
            }
        return result
    except Exception:
        return {}


def save_species_locks(directory: str, locks: Mapping[str, Mapping[str, str]]) -> None:
    """
    原子写入 `.superpicky_locks.json`（UTF-8）。若锁定表为空则删除文件。

    参数:
    directory (str): 照片根目录路径
    locks (Mapping[str, Mapping[str, str]]): 按小写 stem 索引的锁定记录

    Atomically persist `.superpicky_locks.json` (UTF-8), or remove it if empty.
    """
    path = lock_file_path(directory)
    if not locks:
        clear_species_locks(directory)
        return
    os.makedirs(directory, exist_ok=True)
    payload = {
        "version": 1,
        "locks": {
            normalize_stem(k): {
                "cn": str(v.get("cn") or "").strip(),
                "en": str(v.get("en") or "").strip(),
                "latin": str(v.get("latin") or "").strip(),
                "locked_at": str(v.get("locked_at") or ""),
            }
            for k, v in sorted(locks.items())
            if normalize_stem(k)
        },
    }
    fd, tmp_path = tempfile.mkstemp(prefix=".sp_locks_", suffix=".tmp", dir=directory)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=2)
        os.replace(tmp_path, path)
    except Exception:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise


def record_species_locks(
    directory: str,
    filenames: Iterable[str],
    cn: str,
    en: str,
    latin: str = "",
) -> int:
    """
    将一批照片写入目录的人工确认鸟种锁定文件（按 stem 去重合并）。

    参数:
    directory (str): 照片根目录路径
    filenames (Iterable[str]): 照片文件名或路径列表（含连拍组全部成员）
    cn (str): 确认后的中文鸟名
    en (str): 确认后的英文鸟名
    latin (str): 确认后的学名

    返回:
    int: 本次写入/更新的唯一 stem 数量

    Record user-confirmed species locks for a batch of photos (deduplicated by stem).
    """
    cn_s = (cn or "").strip()
    en_s = (en or "").strip()
    latin_s = (latin or "").strip()
    if not (cn_s or en_s or latin_s):
        return 0

    stems = sorted({normalize_stem(f) for f in filenames if f and normalize_stem(f)})
    if not stems:
        return 0

    locks = load_species_locks(directory)
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    for stem in stems:
        locks[stem] = {
            "cn": cn_s,
            "en": en_s,
            "latin": latin_s,
            "locked_at": now,
        }
    save_species_locks(directory, locks)
    return len(stems)


def rename_species_locks(directory: str, stems: Mapping[str, str]) -> int:
    """
    照片改名后，把人工确认的鸟种锁换到新文件名；支持互换与链式改名。

    参数:
    directory (str): 照片根目录路径
    stems (Mapping[str, str]): 旧文件名（或主干）→ 新文件名（或主干）

    返回:
    int: 换了名字的锁数量

    Move user-confirmed species locks to the photos' new names (swaps and chains work).
    """
    locks = load_species_locks(directory)
    mapping = {normalize_stem(a): normalize_stem(b) for a, b in stems.items()}
    moving = {old: locks[old] for old in mapping if old in locks}
    if not moving:
        return 0
    # 目标名上的旧锁属于已经不在的照片，一并去掉 / A lock left on a target name is stale
    gone = set(mapping) | set(mapping.values())
    kept = {stem: lock for stem, lock in locks.items() if stem not in gone}
    kept.update({mapping[old]: lock for old, lock in moving.items()})
    save_species_locks(directory, kept)
    return len(moving)


def remove_species_locks(directory: str, filenames: Iterable[str]) -> int:
    """
    去掉若干照片的人工确认鸟种锁（照片被标为「不是鸟」时用），其余保留。

    参数:
    directory (str): 照片根目录路径
    filenames (Iterable[str]): 照片文件名或路径

    返回:
    int: 去掉的锁数量

    Drop the confirmed-species locks of some photos (marked "not a bird"); keep the rest.
    """
    locks = load_species_locks(directory)
    gone = {normalize_stem(f) for f in filenames if f} & set(locks)
    if gone:
        save_species_locks(directory, {k: v for k, v in locks.items() if k not in gone})
    return len(gone)


def clear_species_locks(directory: str) -> bool:
    """
    彻底删除目录下的 `.superpicky_locks.json`。

    参数:
    directory (str): 照片根目录路径

    返回:
    bool: 若文件原本存在且成功删除返回 True，否则返回 False

    Remove `.superpicky_locks.json` from `directory`.
    """
    path = lock_file_path(directory)
    if not os.path.exists(path):
        return False
    try:
        os.remove(path)
        return True
    except OSError:
        return False


def lookup_species_lock(
    locks: Mapping[str, Dict[str, str]],
    filename: str,
) -> Optional[Dict[str, str]]:
    """
    根据文件名或路径在锁定表中查找对应的人工确认鸟种。

    参数:
    locks (Mapping[str, Dict[str, str]]): `load_species_locks` 返回的字典
    filename (str): 照片文件名或路径

    返回:
    Optional[Dict[str, str]]: 命中时返回锁定记录字典，否则返回 None

    Look up a locked species record by filename or path.
    """
    if not locks or not filename:
        return None
    return locks.get(normalize_stem(filename))
