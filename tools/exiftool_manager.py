#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ExifTool管理器
用于设置照片评分和锐度值到EXIF/IPTC元数据
"""

import json
import os
import re
import subprocess
import sys
import tempfile
import shutil
from typing import Any, Callable, Iterable, Optional, List, Dict, Set, Tuple
from pathlib import Path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from constants import ALL_RATING_FOLDER_NAMES, SIDECAR_RAW_EXTENSIONS
from core.metadata_fields import ALL_FIELDS, filter_item, has_payload
from core.location_guard import (
    IPTC_LOCATION_RESET_ARGS, LOCATION_READ_ARGS, LOCATION_RESET_ARGS, SCORE_ITEM_KEYS,
    XMP_LOCATION_RESET_ARGS, group_is_real, groups_from_exiftool_json, has_real_location,
    is_tool_written,
)
import time
import threading
import queue

from tools import exit_hooks


def merge_keyword_lists(existing: List[str], additions: List[str]) -> Optional[List[str]]:
    """
    合并关键字列表(merge-add 语义):保留 existing 全量与顺序,追加
    additions 中缺失项(输入自身去重);无新增返回 None(调用方跳过写入)。

    Merge keyword lists (merge-add): keep all of `existing` in order,
    append items from `additions` not yet present (deduping the input);
    return None when nothing new needs writing.

    参数 / Parameters:
        existing (List[str]): 文件中已有关键字 / keywords already on file.
        additions (List[str]): 需确保存在的关键字 / keywords to ensure.

    返回 / Returns:
        Optional[List[str]]: 合并后完整列表;None=无需写入。
    """
    merged = list(existing)
    seen = set(existing)
    for kw in additions:
        kw = (kw or "").strip()
        if kw and kw not in seen:
            merged.append(kw)
            seen.add(kw)
    return merged if len(merged) != len(existing) else None


#: exiftool 处理多个文件后的统计行，如「    3 image files read」。它走 stderr，结果超过约 8 KB 时
#: 会插到 JSON 中间。JSON 字符串里不会有裸换行，去掉它不会误伤内容。
#: exiftool's summary lines ("    3 image files read") go to stderr and land inside the JSON
#: once the output passes about 8 KB. A JSON string never holds a bare newline, so removing
#: them cannot touch the content.
_SUMMARY_LINE = re.compile(rb' {2,}\d+ (?:image |output )?(?:files|directories) [a-z ()]+\r?\n')


def parse_exiftool_json(output: bytes) -> Optional[List[Dict[str, Any]]]:
    """
    从常驻进程的输出里取出 ``-json`` 结果；前后的警告行和 {ready} 忽略。

    stderr 并进了 stdout，警告里常有方括号（``Warning: [minor] …``），所以不能取
    「第一个 [ 到最后一个 ]」，要从 ``[{`` 处按 JSON 语法解析出完整的一段。

    参数:
    output (bytes): exiftool 输出

    返回:
    Optional[List[Dict[str, Any]]]: 每个文件一个字典；没有 JSON 时为 None

    Extract the ``-json`` result from resident-process output, ignoring warning
    lines and {ready}. stderr is merged into stdout and warnings carry brackets
    ("[minor]"), so parse a real JSON array starting at "[{" instead of slicing
    from the first "[" to the last "]". Returns None when there is no JSON.
    """
    output = _SUMMARY_LINE.sub(b'', output)
    decoder = json.JSONDecoder()
    for encoding in ('utf-8', 'gbk', 'gb2312', 'latin-1'):
        try:
            text = output.decode(encoding)
        except UnicodeDecodeError:
            continue
        for match in re.finditer(r'\[\s*\{', text):
            try:
                return decoder.raw_decode(text, match.start())[0]
            except ValueError:
                continue
    return None


def has_line_break(text: str) -> bool:
    """
    文本里是否有换行。常驻进程按行读参数，带换行的文件名会被拆成额外的参数。

    Whether the text holds a line break. The resident process reads one argument
    per line, so such a file name would be split into extra arguments.
    """
    return '\n' in text or '\r' in text


def replace_keyword_in_list(
    existing: List[str], old_kw: Optional[str], new_kw: str
) -> Optional[List[str]]:
    """
    在关键字列表中把旧鸟名换成新鸟名(就地保序);无旧名则追加新名。

    与 merge_keyword_lists 的 merge-add 语义不同:改鸟种是**纠正**,旧鸟名
    必须消失,否则同一张照片会同时挂着「白喉抚蜜鸟」和「家燕」两个关键字,
    按关键字检索时两边都能搜到,反而比不写更糟。

    Swap the old species keyword for the new one (order preserved), or append
    when the old one is absent. Unlike merge_keyword_lists' merge-add
    semantics, a species correction must REMOVE the wrong name — otherwise the
    photo ends up tagged with both the wrong and the right species.

    参数 / Parameters:
        existing (List[str]): 文件中已有关键字 / keywords already on file.
        old_kw (Optional[str]): 要移除的旧鸟名;None/空表示没有旧名可删。
                                The species name to drop; None when unknown.
        new_kw (str): 要写入的新鸟名 / the corrected species name.

    返回 / Returns:
        Optional[List[str]]: 变更后的完整列表;与原列表一致时返回 None
                             (调用方据此跳过写入)。
                             None when nothing would change.
    """
    new_kw = (new_kw or "").strip()
    old_kw = (old_kw or "").strip()
    if not new_kw:
        return None

    result: List[str] = []
    seen = set()
    replaced = False
    for kw in existing:
        if old_kw and kw == old_kw:
            # 旧鸟名的位置让给新鸟名，保持关键字原有顺序
            # The new name takes the old one's slot, preserving order.
            if new_kw not in seen:
                result.append(new_kw)
                seen.add(new_kw)
            replaced = True
            continue
        if kw not in seen:
            result.append(kw)
            seen.add(kw)
    if not replaced and new_kw not in seen:
        result.append(new_kw)

    return result if result != list(existing) else None


# ---------------------------------------------------------------------------
# 专有 RAW 写本体的完整性校验（#165）
# Integrity check for writing metadata into proprietary RAW bodies (#165)
#
# 「同时写入专有 RAW 本体」走 auto 路径：复制 → 写副本 → 校验 → 原子替换。
# 原校验要求数据块「偏移量」写入前后相等，并比较 exiftool 取整后的 FileSize
# 文本（如 "20 MB"）。实测这两个判据都是错的：
#   - exiftool 改写 CR2 / NEF / RAF 时会正常地整体挪动预览图与 RAW 数据，偏移量
#     必变，于是这些格式 100% 静默回退成 .xmp 边车，开关从未生效；
#   - CR3 没有那些偏移标签，只剩 FileSize 文本，文件大小跨过 MB 取整边界的少数
#     照片被判「结构变了」→ 同一批里只有部分照片冒出 .xmp（#165 现象）。
# 改为校验真正不能变的东西：每个数据块（RAW 图像数据、内嵌预览、缩略图、CR3 的
# mdat、索尼 HiddenData）的长度与字节内容；图像宽高；索尼 SR2 的解码内容。
#
# 索尼 ARW（#172，yblpoi 报告并实测 97/97 回退）：#165 曾要求 HiddenDataOffset /
# SR2SubIFDOffset 写入前后不变，但 exiftool 的写法决定了它们必然会动——
#   - HiddenData 被原样拷贝到新文件末尾（WriteExif.pl「write Sony HiddenData」），
#     位置变、字节不变，且有 HiddenDataLength 可配对 → 按数据块比字节；
#   - SR2SubIFD 被解密、重写目录、再用原密钥加密（WriteExif.pl「recrypt SR2」），
#     偏移与长度都变，只有解码后的值（黑电平、白平衡、校正参数）不变 → 比解码值。
# 于是 ARW 永远回退边车，还白付每张约 1 秒的复制+写入开销。Sony A1 实测：写入后
# SR2 解码 23 项全等、LibRaw 解出的原始像素一致。另：exiftool 13.61 才修好「写过的
# ARW 在 Sony Imaging Edge 中不兼容」，本校验放开 ARW 以随包 13.66 为前提。
#
# 同期（2026-12）真机核查又发现两处：
#   - 布局标签原先不带组名读取，exiftool 只给「优先」的那一份。Nikon Z9/Z8 NEF 给的是
#     空的 SubIFD5（偏移 0、长度 0），真正的 RAW 数据（SubIFD1）从未被校验，只有预览
#     在把关。改为 ``-a -G1`` 按 IFD 全量读取、逐块比对；0 长度块跳过。
#   - 松下 RW2 的 StripOffsets 是 0xFFFFFFFF/0 占位，真实 RAW 数据从 RawDataOffset
#     延伸到文件末尾（无长度标签），原先被判「读不到」→ 100% 回退边车。现按「偏移到
#     文件末尾」比字节；GH4 样张实测写入后 RAW 数据后挪 2586 字节、内容不变。
# Also found on real files (2026-12): layout tags read without a group gave only
# the priority copy — an empty SubIFD5 for Z9/Z8 NEFs, so the raw data itself
# was never verified; they are now read per IFD with ``-a -G1``. Panasonic RW2
# raw data (StripOffsets is a placeholder) is now hashed from RawDataOffset to
# end of file instead of always falling back.
#
# The auto path copies the RAW, writes the copy, verifies it and only then
# atomically replaces the original. The old check demanded identical block
# *offsets* plus an equal, human-rounded FileSize string ("20 MB"). exiftool
# legitimately relocates preview and raw data in CR2 / NEF / RAF, so those
# formats always fell back to a sidecar; CR3 has no such offsets, leaving only
# the rounded size, so photos whose size crossed an MB boundary fell back at
# random (#165). We now verify what must not change: the length and bytes of
# every data block (Sony HiddenData included), the image dimensions, and the
# decoded Sony SR2 values. Sony ARW (#172): #165 still required the HiddenData
# and SR2SubIFD offsets to stay put, but exiftool copies HiddenData verbatim to
# the end of the file and decrypts / rewrites / re-encrypts SR2SubIFD, so both
# always move and every ARW fell back. Relies on the bundled exiftool >= 13.61
# (Sony Imaging Edge compatibility fix for written ARW files).
# ---------------------------------------------------------------------------

# 成对的（偏移量, 长度）标签：按偏移+长度读出字节做哈希。CR3 的 mdat 用
# MediaDataOffset/MediaDataSize；索尼隐藏数据用 HiddenDataOffset/HiddenDataLength。
# (offset, length) tag pairs whose bytes are hashed; CR3's mdat uses
# MediaDataOffset/MediaDataSize, Sony hidden data HiddenDataOffset/Length.
RAW_DATA_BLOCK_TAGS: Tuple[Tuple[str, str], ...] = (
    ('StripOffsets', 'StripByteCounts'),
    ('PreviewImageStart', 'PreviewImageLength'),
    ('JpgFromRawStart', 'JpgFromRawLength'),
    ('ThumbnailOffset', 'ThumbnailLength'),
    ('MediaDataOffset', 'MediaDataSize'),
    ('HiddenDataOffset', 'HiddenDataLength'),
)
# 没有长度标签、数据一直延伸到文件末尾的块：松下 RW2 的 RAW 数据（它的 StripOffsets
# 只是 0xFFFFFFFF/0 占位）。exiftool 写入时把元数据插在前面、RAW 数据整体后挪；若在
# 其后追加了内容，「到末尾的长度」随之改变 → 判为变化而回退，方向是安全的。
# Blocks with no length tag that run to end of file: Panasonic RW2 raw data
# (its StripOffsets is a 0xFFFFFFFF/0 placeholder). Anything appended after
# it changes the to-EOF length and fails safe.
RAW_TO_EOF_BLOCK_TAGS: Tuple[str, ...] = ('RawDataOffset',)
# 出现了偏移却读不到长度时必须按「无法校验」处理的数据块（不能静默跳过）。
# 只对 HiddenData 这样做：其他块在某些格式里本就可能缺长度，收紧会造成新的回退。
# Blocks whose offset without a length means "cannot verify" rather than
# "skip"; limited to HiddenData so other formats see no new fallbacks.
RAW_STRICT_BLOCK_TAGS: Tuple[str, ...] = ('HiddenDataOffset',)
# 文件含索尼 SR2 加密区的标志；它的内容由 SR2SubIFD 解码值校验，偏移本身不比。
# Marks a file carrying a Sony SR2 block; its decoded values are compared, not
# the offset itself.
RAW_SR2_MARKER_TAG = 'SR2SubIFDOffset'
RAW_DIMENSION_TAGS: Tuple[str, ...] = ('ImageWidth', 'ImageHeight')
RAW_LAYOUT_TAGS: Tuple[str, ...] = tuple(
    [t for pair in RAW_DATA_BLOCK_TAGS for t in pair]
    + list(RAW_TO_EOF_BLOCK_TAGS) + [RAW_SR2_MARKER_TAG] + list(RAW_DIMENSION_TAGS)
)


def _group_layout_tags(tags: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    """
    把布局标签按组（IFD）归类：``{"SubIFD1": {"StripOffsets": ...}, "": {...}}``。

    布局标签以 ``-a -G1`` 读取，键形如 ``"SubIFD1:StripOffsets"``——同一标签会在多个
    IFD 各出现一次（Nikon NEF 的 RAW 数据在 SubIFD1，SubIFD4/5 是空块）。不带组名的
    旧式键（测试替身仍在用）归入空组 ``""``。

    参数:
    tags (Dict[str, Any]): 布局标签，键为 ``组:标签`` 或 ``标签``

    返回:
    Dict[str, Dict[str, Any]]: 组名 → {标签: 值}

    Group layout tags by IFD. Tags are read with ``-a -G1`` so keys look like
    ``"SubIFD1:StripOffsets"`` and one tag may appear in several IFDs (a Nikon
    NEF keeps its raw data in SubIFD1 and empty blocks in SubIFD4/5). Plain
    keys go to the "" group.
    """
    groups: Dict[str, Dict[str, Any]] = {}
    for key, value in tags.items():
        group, _, name = key.rpartition(':')
        groups.setdefault(group, {})[name] = value
    return groups


def _block_id(tag: str, group: str) -> str:
    """数据块在指纹里的名字：无组名时就是标签名，否则 ``标签[组]`` / block name in the fingerprint."""
    return f"{tag}[{group}]" if group else tag


def _as_int_list(value: Any) -> Optional[List[int]]:
    """
    把 exiftool ``-n -json`` 输出的数值标签统一成整数列表。

    参数:
    value (Any): 单个数字、空格分隔的数字串（多条带时）或数字列表

    返回:
    Optional[List[int]]: 整数列表；无法解析时返回 None

    Normalize a numeric tag from ``exiftool -n -json`` (a number, a
    space-separated string for multi-strip images, or a list) to ints;
    None when it cannot be parsed.
    """
    if value is None:
        return None
    items = value if isinstance(value, list) else str(value).split()
    try:
        return [int(float(v)) for v in items]
    except (TypeError, ValueError):
        return None


def _hash_byte_ranges(file_path: str, ranges: List[Tuple[int, int]]) -> Optional[str]:
    """
    按（偏移, 长度）顺序读取文件字节并求 BLAKE2b 摘要。

    参数:
    file_path (str): 文件路径
    ranges (List[Tuple[int, int]]): 要读取的字节区间

    返回:
    Optional[str]: 十六进制摘要；区间越界或读不全时返回 None（视为无法校验）

    Hash the given (offset, length) byte ranges with BLAKE2b. Returns None when
    a range falls outside the file or cannot be read in full.
    """
    import hashlib
    try:
        size = os.path.getsize(file_path)
        h = hashlib.blake2b(digest_size=20)
        with open(file_path, 'rb') as f:
            for offset, length in ranges:
                if offset < 0 or length < 0 or offset + length > size:
                    return None
                f.seek(offset)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(remaining, 4 * 1024 * 1024))
                    if not chunk:
                        return None
                    h.update(chunk)
                    remaining -= len(chunk)
        return h.hexdigest()
    except OSError:
        return None


def raw_layout_fingerprint(file_path: str, tags: Dict[str, Any],
                           sr2_tags: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """
    由 exiftool 读出的布局标签，计算一份与「数据块位置」无关的 RAW 指纹。

    参数:
    file_path (str): RAW 文件路径（读取数据块字节用）
    tags (Dict[str, Any]): ``exiftool -n -json`` 读出的 RAW_LAYOUT_TAGS
    sr2_tags (Optional[Dict[str, Any]]): 索尼 SR2SubIFD 的解码值（标签名 → 值）；
        文件不含 SR2 时忽略；含 SR2 却传 None / 空时，比较按「读不到」回退

    返回:
    Dict[str, Any]: {'blocks': {块名（``标签[组]``）: (长度元组, 摘要或 None)},
                     'sr2_present': bool, 'sr2': {标签: 值} 或 None,
                     'dims': {标签: 值}}。
                     某块区间越界/读不全时摘要为 None，比较时按「无法确认」处理。

    Build a position-independent fingerprint of a RAW: each data block's
    lengths and byte digest (None when unreadable), whether a Sony SR2 block
    exists plus its decoded values, and the image dimensions.

    Parameters:
    file_path (str): RAW path, used to read the data-block bytes.
    tags (Dict[str, Any]): RAW_LAYOUT_TAGS as read with ``exiftool -n -json``.
    sr2_tags (Optional[Dict[str, Any]]): Decoded Sony SR2SubIFD values; ignored
        when the file has no SR2 block, treated as unreadable when missing.
    """
    groups = _group_layout_tags(tags)
    blocks: Dict[str, Tuple[Tuple[int, ...], Optional[str]]] = {}
    for group, gtags in groups.items():
        for off_tag, len_tag in RAW_DATA_BLOCK_TAGS:
            offsets = _as_int_list(gtags.get(off_tag))
            lengths = _as_int_list(gtags.get(len_tag))
            bid = _block_id(off_tag, group)
            if offsets and not lengths and off_tag in RAW_STRICT_BLOCK_TAGS:
                # 有数据块却量不出长度：无法校验，按「读不到」处理而不是跳过
                # A block we cannot size cannot be verified: unreadable, not skipped
                blocks[bid] = ((), None)
                continue
            if not offsets or not lengths:
                continue
            if sum(lengths) == 0:
                # 0 长度：空 IFD（NEF 的 SubIFD4/5）或占位（RW2 的 0xFFFFFFFF/0），没有可比的字节
                # Zero length: an empty IFD or a placeholder, nothing to compare
                continue
            if len(offsets) != len(lengths):
                blocks[bid] = (tuple(lengths), None)
                continue
            digest = _hash_byte_ranges(file_path, list(zip(offsets, lengths)))
            blocks[bid] = (tuple(lengths), digest)
        for off_tag in RAW_TO_EOF_BLOCK_TAGS:
            offsets = _as_int_list(gtags.get(off_tag))
            if not offsets:
                continue
            bid = _block_id(off_tag, group)
            try:
                length = os.path.getsize(file_path) - offsets[0]
            except OSError:
                length = -1
            if len(offsets) != 1 or length <= 0:
                blocks[bid] = ((), None)
                continue
            blocks[bid] = ((length,), _hash_byte_ranges(file_path, [(offsets[0], length)]))
    sr2_present = any(gtags.get(RAW_SR2_MARKER_TAG) is not None for gtags in groups.values())
    dims = {_block_id(t, group): gtags[t]
            for group, gtags in groups.items() for t in RAW_DIMENSION_TAGS
            if gtags.get(t) is not None}
    return {
        'blocks': blocks,
        'sr2_present': sr2_present,
        'sr2': dict(sr2_tags) if (sr2_present and sr2_tags) else None,
        'dims': dims,
    }


def compare_raw_fingerprints(before: Optional[Dict[str, Any]],
                             after: Optional[Dict[str, Any]]) -> Optional[str]:
    """
    比较写入前后的 RAW 指纹，判断写入是否只动了元数据。

    参数:
    before (Optional[Dict[str, Any]]): 原文件指纹
    after (Optional[Dict[str, Any]]): 写入后副本的指纹

    返回:
    Optional[str]: None 表示安全（可以替换原文件）；否则是不安全的原因，供日志使用。
                   一个数据块都没校验到也算不安全——宁可回退边车，也不在无法确认时改写原图。

    Compare the fingerprints taken before and after the write. Returns None
    when only metadata changed (safe to replace the original), otherwise a
    short reason for the log. Verifying no data block at all is unsafe too:
    when in doubt, fall back to the sidecar instead of rewriting the original.
    """
    if before is None or after is None:
        return "layout unreadable"
    b_blocks, a_blocks = before.get('blocks') or {}, after.get('blocks') or {}
    if not b_blocks:
        return "no data block to verify"
    if set(b_blocks) != set(a_blocks):
        return "data blocks differ: " + ",".join(sorted(set(b_blocks) ^ set(a_blocks)))
    for tag in sorted(b_blocks):
        b_len, b_digest = b_blocks[tag]
        a_len, a_digest = a_blocks[tag]
        if b_digest is None or a_digest is None:
            return f"{tag} unreadable"
        if b_len != a_len or b_digest != a_digest:
            return f"{tag} content changed"
    # 索尼 SR2：只比解码值，偏移/长度被 exiftool 重写加密时必然变化（#172）
    # Sony SR2: compare decoded values only; exiftool re-encrypts it, so its
    # offset and length always change (#172)
    if before.get('sr2_present') or after.get('sr2_present'):
        if bool(before.get('sr2_present')) != bool(after.get('sr2_present')):
            return "SR2 data differ"
        if not before.get('sr2') or not after.get('sr2'):
            return "SR2 data unreadable"
        if before['sr2'] != after['sr2']:
            return "SR2 data changed"
    if (before.get('dims') or {}) != (after.get('dims') or {}):
        return "image size changed"
    return None


class _ExifToolProcess:
    """
    单个 exiftool -stay_open 常驻进程的封装（进程句柄 + stdout 读取线程 + 锁）。

    读写分离：ExifToolManager 持有 read/write 两个实例，读操作（read_metadata/
    extract_binary/对焦点读取等）与写操作（batch_set_metadata 等）各走一个进程，
    互不阻塞。此前读写共用一个进程和一把锁，批量写 64 个文件会持锁约 3 秒，
    导致主流程的对焦点/ISO 读取被卡住（表现为每约 30 张照片停顿 3 秒）。

    A wrapper around one exiftool -stay_open persistent process (process handle
    + stdout reader thread + lock). ExifToolManager keeps two instances
    (read/write) so read calls are never queued behind a long batch write,
    which previously stalled the main pipeline ~3s every ~30 photos because
    both paths shared one process and one lock.
    """

    def __init__(self, exiftool_path: str, cwd: str, role: str):
        """
        参数 / Parameters:
            exiftool_path (str): exiftool 可执行文件路径 / exiftool executable path
            cwd (str): 进程工作目录（Windows 需在 exiftool 目录下运行）/ working dir
            role (str): 'read' 或 'write'，仅用于日志标识 / log label only
        """
        self.exiftool_path = exiftool_path
        self._cwd = cwd
        self.role = role
        # RLock：批量写方法需要在持锁期间调用 start()/read_until_ready()
        # RLock: batch writers call start()/read_until_ready() while holding it
        self.lock = threading.RLock()
        self.process = None
        self._stdout_queue = None
        self._reader_thread = None

    @staticmethod
    def _read_stdout_to_queue(out_pipe, q):
        """后台线程读取 stdout / Background thread draining stdout into a queue"""
        try:
            for line in iter(out_pipe.readline, b''):
                q.put(line)
        except:
            pass
        finally:
            try:
                out_pipe.close()
            except:
                pass

    def is_alive(self) -> bool:
        """进程是否存活 / Whether the process is running"""
        return self.process is not None and self.process.poll() is None

    def start(self):
        """启动常驻 ExifTool 进程（幂等）/ Start the persistent process (idempotent)"""
        with self.lock:
            if self.is_alive():
                return

            try:
                # 启动命令（不在此处使用 -fast/-ignoreMinorErrors，避免 ARW 写入后 Image Edge Viewer 无法打开）
                # 旧版 SuperPickyOsk 写入时未使用这两项，ARW 在 Sony 软件中可正常查看
                cmd = [
                    self.exiftool_path,
                    '-stay_open', 'True',
                    '-@', '-',
                    '-common_args',
                    '-charset', 'utf8',
                    '-overwrite_original_in_place',  # 保留文件 Birth Time（inode 不变）
                ]

                creationflags = subprocess.CREATE_NO_WINDOW if sys.platform.startswith('win') else 0

                # 将 stderr 合并到 stdout，避免 stderr 缓冲区塞满导致死锁
                self.process = subprocess.Popen(
                    cmd,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    cwd=self._cwd,
                    creationflags=creationflags
                )

                # 启动读取线程
                self._stdout_queue = queue.Queue()
                self._reader_thread = threading.Thread(
                    target=self._read_stdout_to_queue,
                    args=(self.process.stdout, self._stdout_queue),
                    daemon=True
                )
                self._reader_thread.start()

                print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] 🚀 ExifTool persistent process started ({self.role}, PID: {self.process.pid}, threaded read)")
            except Exception as e:
                print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] ❌ Failed to start ExifTool process ({self.role}): {e}")
                self.process = None

    def stop(self):
        """停止常驻进程 / Stop the persistent process"""
        with self.lock:
            if not self.process:
                return

            process = self.process
            reader_thread = self._reader_thread
            pid = process.pid
            try:
                if process.poll() is None and process.stdin:
                    process.stdin.write(b'-stay_open\nFalse\n')
                    process.stdin.flush()
                    process.wait(timeout=2)
                    print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] ✅ ExifTool process ({self.role}, PID: {pid}) stopped gracefully")
            except Exception as e:
                print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] ⚠️  ExifTool process ({self.role}, PID: {pid}) stop failed: {e}")
            finally:
                if process.poll() is None:
                    try:
                        process.kill()
                        process.wait(timeout=2)
                        print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] ✅ ExifTool process ({self.role}, PID: {pid}) killed")
                    except Exception as e:
                        print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] ⚠️  ExifTool process ({self.role}, PID: {pid}) kill failed: {e}")
                for pipe_name in ('stdin', 'stdout', 'stderr'):
                    pipe = getattr(process, pipe_name, None)
                    if pipe is None:
                        continue
                    try:
                        pipe.close()
                    except Exception:
                        pass
                if reader_thread is not None and reader_thread.is_alive():
                    try:
                        reader_thread.join(timeout=2)
                    except Exception:
                        pass
                self.process = None
                self._stdout_queue = None
                self._reader_thread = None

    def read_until_ready(self, timeout=10.0) -> bytes:
        """从队列读取直到 {ready}，支持超时 / Read stdout lines until {ready} or timeout"""
        if not self._stdout_queue:
            return b""

        output = b""
        start_time = time.time()

        while True:
            # 计算剩余时间
            elapsed = time.time() - start_time
            remaining = timeout - elapsed

            if remaining <= 0:
                raise TimeoutError(f"ExifTool timeout ({timeout}s)")

            try:
                line = self._stdout_queue.get(timeout=remaining)
                output += line
                if b'{ready}' in line:
                    return output
            except queue.Empty:
                raise TimeoutError(f"ExifTool timeout ({timeout}s)")

    def send_command(self, args: List[str], timeout=30.0) -> bytes:
        """
        发送一条命令（单个 -execute）到常驻进程并返回输出。
        出错时打印日志、停止进程（下次调用自动重启）并抛出异常。

        Send one command (single -execute) to the persistent process and return
        its output. On failure: log, stop the process (auto-restart on next
        call), and re-raise.
        """
        if any(has_line_break(arg) for arg in args):
            raise ValueError(f"ExifTool argument contains a line break ({self.role})")
        with self.lock:
            self.start()
            if not self.process:
                raise RuntimeError(f"ExifTool process not available ({self.role})")

            try:
                # 确保命令以 -execute 结尾
                if '-execute' not in args:
                    cmd_str = '\n'.join(args) + '\n-execute\n'
                else:
                    cmd_str = '\n'.join(args) + '\n'

                self.process.stdin.write(cmd_str.encode('utf-8'))
                self.process.stdin.flush()

                # 读取直到 {ready}
                return self.read_until_ready(timeout)
            except (TimeoutError, Exception) as e:
                # 记录错误并停止进程，下次会自动重新启动
                print(f"❌ ExifTool persistent error ({self.role}): {e}")
                self.stop()
                raise


def _path_inside(path: str, root: str) -> bool:
    """
    path 解析符号链接后是否仍在 root 之内（重置恢复文件前的保险）。

    Whether path, with symlinks resolved, still lies inside root.
    """
    try:
        real, base = os.path.realpath(path), os.path.realpath(root)
        return os.path.commonpath([real, base]) == base
    except ValueError:  # Windows 上不同盘符 / different drives on Windows
        return False


def inline_text_arg(tag: str, value: Any) -> str:
    """
    临时文件写不出来时的退回写法：把文本直接放进 ExifTool 参数，但先把换行压成空格。

    常驻 ExifTool 用 `-@ -` 逐行读参数，评分题注本身带换行；不压平的话，题注的每一行
    都会被当成独立的参数或文件名。正常路径（`-TAG<=临时文件`）不受影响。

    参数:
    tag (str): 标签名，如 "XMP:Title"
    value (Any): 要写入的文本

    返回:
    str: 单行的 `-TAG=值` 参数

    Fallback when the UTF-8 temp file cannot be created: pass the text inline,
    collapsing line breaks first. The persistent ExifTool reads one argument per
    line (`-@ -`) and rating captions contain newlines, so each line would
    otherwise become a separate argument or file name.
    """
    text = " ".join(str(value).splitlines())
    print(f"⚠️ [ExifTool] {tag} 临时文件不可用，改为单行内联写入 / temp file unavailable, "
          f"writing inline on one line")
    return f"-{tag}={text}"


def pick_flag_args(pick) -> List[str]:
    """
    把旗标写成 Lightroom 认的两个 XMP 字段（与 Lightroom 自己写的完全一致）。

    Lightroom Classic 13.2 起从 XMP 读写旗标，但**读取时只看 xmpDM:good**：
    "True" = 留用、"False" = 排除、没有该字段 = 无旗标；xmpDM:pick（1 / -1 / 0）是
    Lightroom 同时写的配套字段。SuperPicky 此前只写 xmpDM:pick，所以精选（皇冠）
    在 Lightroom Classic 里从未显示为留用旗标。依据：Lightroom 写出的 XMP
    （immich discussion #12198），以及 riffle 项目在 Lightroom Classic 15.5.1
    上的实测（只写 xmpDM:good 即可被识别，Classic 跟随 xmpDM:good）。

    参数:
    pick: 1 = 留用，-1 = 排除，0 = 无旗标

    返回:
    List[str]: exiftool 写入参数

    Write the flag the way Lightroom does: xmpDM:pick (1/-1/0) plus
    xmpDM:good ("True"/"False", removed when unflagged). Lightroom Classic
    (13.2+) reads only xmpDM:good; writing xmpDM:pick alone never showed a
    flag there.
    """
    pick = int(pick)
    good = {1: "True", -1: "False"}.get(pick, "")
    return [f'-XMP-xmpDM:Pick={pick}', f'-XMP-xmpDM:Good={good}']


# 清除旗标时一并清掉的字段 / Flag fields cleared together on reset
PICK_FLAG_CLEAR_ARGS = ['-XMP:Pick=', '-XMP-xmpDM:Good=']

# 重置时每个清除参数属于哪个输出字段（#153：重置只清开着的字段——关掉的字段里
# 可能是用户自己的真实数据，比如真实的城市名）。不在表里的参数一律照清。
# Which output field each reset argument belongs to (#153: reset clears only
# enabled fields, since a switched-off field may hold the user's own data such
# as a real city name). Arguments not listed here are always kept.
RESET_ARG_FIELDS = {
    '-Rating=': 'rating',
    '-XMP:Rating=': 'rating',
    '-XMP:Pick=': 'pick',
    '-XMP-xmpDM:Good=': 'pick',
    '-XMP:Label=': 'label',
    '-XMP:Title=': 'title',
    '-XMP:Description=': 'caption',
    '-XMP:City=': 'sharpness',
    '-IPTC:City=': 'sharpness',
    '-XMP:State=': 'aesthetic',
    '-IPTC:Province-State=': 'aesthetic',
    '-XMP:Country=': 'focus',
    '-IPTC:Country-PrimaryLocationName=': 'focus',
    '-XMP-iptcCore:IntellectualGenre=': 'iucn',
    '-XMP-iptcExt:Event=': 'rarity',
    '-XMP-iptcExt:AdditionalModelInformation=': 'beauty',
}

# 只由 SuperPicky 写的边车里会有的字段（exiftool -G1 的名字）。出现别的字段，就说明里面有
# Lightroom 的修图参数、用户转过的方向等，重置时不能整个删掉。
# The only fields in a sidecar SuperPicky alone wrote (names as in exiftool -G1). Anything
# else means develop settings, a rotation and so on, so a reset must not delete the file.
OWN_SIDECAR_TAGS = frozenset({
    'SourceFile', 'XMP-x:XMPToolkit', 'XMP-rdf:About',
    'XMP-xmp:Rating', 'XMP-xmp:Label', 'XMP-xmpDM:Pick', 'XMP-xmpDM:Good',
    'XMP-photoshop:City', 'XMP-photoshop:State', 'XMP-photoshop:Country',
    'XMP-dc:Title', 'XMP-dc:Description', 'XMP-dc:Subject',
    'XMP-iptcCore:IntellectualGenre', 'XMP-iptcExt:Event', 'XMP-iptcExt:AdditionalModelInformation',
})


def is_own_sidecar(tags: Dict[str, Any]) -> bool:
    """
    边车里是不是只有 SuperPicky 写的内容。

    真实地名、鸟种名以外的关键字算用户的内容。

    参数:
    tags (Dict[str, Any]): ``-G1 -XMP:all -json`` 读出的一条记录

    返回:
    bool: 只有 SuperPicky 的内容为 True

    Whether a sidecar holds nothing but what SuperPicky writes. A real place name and
    keywords other than the species name count as the user's.
    """
    if any(k not in OWN_SIDECAR_TAGS for k in tags):
        return False
    if group_is_real(groups_from_exiftool_json(tags)[0]):
        return False
    subject = tags.get('XMP-dc:Subject') or []
    keywords = subject if isinstance(subject, list) else [subject]
    title = str(tags.get('XMP-dc:Title') or '')
    return all(str(k) == title for k in keywords)

# 批量写入的空闲超时：两个文件结果之间最多等多少秒（慢不算卡，真卡才放弃）
# Batch-write idle timeout: max seconds between two file results
BATCH_IDLE_TIMEOUT = 60.0

# 写入前预读缓存的条数上限（照片 + 边车）；要装得下一次选片的全部照片，否则预读白做
# Cap on the pre-write read cache (photos + sidecars); must hold a whole run
WRITE_READ_CACHE_MAX = 100_000


class ExifToolManager:
    """ExifTool管理器 - 使用本地打包的exiftool"""

    def __init__(self):
        """初始化ExifTool管理器"""
        # 获取exiftool路径（支持PyInstaller打包）
        self.exiftool_path = self._get_exiftool_path()
        # Windows 下 exiftool.exe 需在其所在目录运行才能找到 exiftool_files 中的 DLL/perl
        self._exiftool_cwd = os.path.dirname(os.path.abspath(self.exiftool_path))

        # 验证exiftool可用性
        if not self._verify_exiftool():
            raise RuntimeError(f"ExifTool不可用: {self.exiftool_path}")

        print(f"✅ ExifTool loaded: {self.exiftool_path}")
        
        # V4.5: 读写分离的两个常驻进程。读操作（对焦点/ISO/GPS/预览提取）走
        # read 进程，写操作（星级/题注批量写入）走 write 进程，读延迟不再受
        # 批量写持锁时长影响（原共用进程时每 ~30 张照片主流程停顿 ~3 秒）。
        # V4.5: Two persistent processes, one for reads (focus point / ISO /
        # GPS / preview extraction) and one for writes (rating/caption
        # batches), so read latency no longer depends on batch-write duration
        # (sharing one process used to stall the pipeline ~3s every ~30 photos).
        self._read_proc = _ExifToolProcess(self.exiftool_path, self._exiftool_cwd, 'read')
        self._write_proc = _ExifToolProcess(self.exiftool_path, self._exiftool_cwd, 'write')
        self._session_lock = threading.Lock()
        self._persistent_session_count = 0
        self._shutdown_lock = threading.Lock()
        self._is_shutdown = False
        # 写本体未通过校验而回退边车的记录（#165），由处理流程汇总时取走
        # RAW body writes that fell back to a sidecar (#165), drained by the pipeline
        self._raw_embed_fallbacks: List[Tuple[str, str]] = []
        self._raw_embed_fallback_lock = threading.Lock()
        # 因已有真实地名而未写锐度/美学/对焦的照片，由处理流程汇总时取走
        # Photos whose scores were skipped to keep a real place name, drained by the pipeline
        self._location_protected_paths: List[str] = []
        self._location_protected_lock = threading.Lock()
        # 元数据写成功后的缓存失效回调（由 core 侧注册，见 set_metadata_cache_invalidator）
        # Callback fired after a successful metadata write; registered from the core side
        self._metadata_cache_invalidator: Optional[Callable[[List[str]], None]] = None
        self._metadata_cache_invalidator_lock = threading.Lock()
        # 地点读取缓存（路径, 修改时间, 大小）→ 两组地点 / location read cache
        self._location_cache: Dict[Tuple[str, int, int], List[Tuple[str, str, str]]] = {}

        # 注册退出清理（经 exit_hooks：GUI 以 os._exit 结束时也会执行）
        # Register exit cleanup via exit_hooks so it also runs before the GUI's os._exit
        exit_hooks.register(self.shutdown)

    def set_metadata_cache_invalidator(
            self, callback: Optional[Callable[[List[str]], None]]) -> None:
        """
        注册「元数据写成功后失效 EXIF 读取缓存」的回调（由 core 侧注入）。

        为什么放在这里而不是 core 侧直接 import：core.focus_point_detector 已经
        import 了本模块，本模块若反向 import 会形成循环导入，因此这里只保留一个
        无依赖的钩子，由持有管理器实例的 core 侧注入实现。

        参数:
            callback (Optional[Callable[[List[str]], None]]): 接收一批文件路径的
                失效函数；传 None 表示注销。

        Register the callback fired after a successful metadata write.

        This module never imports core (core.focus_point_detector already imports
        us), so the core side injects the implementation once it holds the manager
        instance.

        Parameters:
            callback (Optional[Callable[[List[str]], None]]): Invalidator taking a
                batch of file paths, or None to unregister.
        """
        # 用锁保护赋值；实例缺锁时（object.__new__ 绕过 __init__ 的测试替身）
        # 直接赋值即可，钩子只是可选优化。
        # Guard the assignment with the lock; instances built via object.__new__
        # (tests) have no lock, and a direct assignment is fine for an optional hook.
        lock = getattr(self, "_metadata_cache_invalidator_lock", None)
        if lock is None:
            self._metadata_cache_invalidator = callback
            return
        with lock:
            self._metadata_cache_invalidator = callback

    def _notify_metadata_cache_invalidator(self, file_paths: List[str]) -> None:
        """
        写成功后通知 core 侧：这些文件的 EXIF 读取缓存已过期（best-effort）。

        未注册回调、回调自身抛异常都静默忽略——缓存失效只是性能优化，绝不能因此
        影响元数据写入结果。重复失效是幂等的，调用方无需精确筛出真正成功的那几张。

        参数:
            file_paths (List[str]): 已写入（或尝试写入）的文件路径列表。

        Notify the core side that these files' EXIF read cache is stale (best-effort).

        A missing callback or a raising callback is swallowed: cache invalidation is
        only an optimization and must never affect the write result. Repeated
        invalidation is idempotent, so callers need not filter exact successes.

        Parameters:
            file_paths (List[str]): Paths that were written (or attempted).
        """
        if not file_paths:
            return
        # getattr 兜底：测试与历史代码用 object.__new__ 绕过 __init__，实例上
        # 可能没有这两个属性；缺锁时退化为无锁读取回调。
        # getattr fallbacks: object.__new__ bypasses __init__ in tests, so these
        # attributes may be absent; without a lock we just read the callback.
        lock = getattr(self, "_metadata_cache_invalidator_lock", None)
        if lock is None:
            callback = getattr(self, "_metadata_cache_invalidator", None)
        else:
            with lock:
                callback = getattr(self, "_metadata_cache_invalidator", None)
        if callback is None:
            return
        paths = [p for p in file_paths if isinstance(p, str) and p]
        if not paths:
            return
        try:
            callback(paths)
        except Exception:
            # 缓存失效失败不影响写入结果 / cache invalidation never breaks a write
            pass

    def _get_exiftool_path(self) -> str:
        """ExifTool 路径，见 core.exiftool_locator / ExifTool path, see core.exiftool_locator."""
        from core.exiftool_locator import find_exiftool

        return find_exiftool()


    def _verify_exiftool(self) -> bool:
        """验证exiftool是否可用"""
        print(f"\n🧪 Verifying ExifTool...")
        print(f"   Path: {self.exiftool_path}")
        print(f"   Test command: {self.exiftool_path} -ver")

        try:
            # V3.9.4: 在 Windows 上隐藏控制台窗口
            creationflags = subprocess.CREATE_NO_WINDOW if sys.platform.startswith('win') else 0
            
            result = subprocess.run(
                [self.exiftool_path, '-ver'],
                capture_output=True,
                text=False,  # 使用 bytes 模式，避免自动解码
                timeout=5,
                creationflags=creationflags,
                cwd=self._exiftool_cwd  # Windows: 使 exiftool.exe 能找到 exiftool_files 中的 DLL
            )
            print(f"   Return code: {result.returncode}")
            
            # 解码输出
            stdout_bytes = result.stdout
            stderr_bytes = result.stderr
            
            # 尝试多种编码解码
            decoded_stdout = None
            decoded_stderr = None
            for encoding in ['utf-8', 'gbk', 'gb2312', 'latin-1']:
                try:
                    if stdout_bytes and decoded_stdout is None:
                        decoded_stdout = stdout_bytes.decode(encoding)
                    if stderr_bytes and decoded_stderr is None:
                        decoded_stderr = stderr_bytes.decode(encoding)
                except UnicodeDecodeError:
                    continue
            
            if decoded_stdout is None and stdout_bytes:
                decoded_stdout = stdout_bytes.decode('latin-1')
            if decoded_stderr is None and stderr_bytes:
                decoded_stderr = stderr_bytes.decode('latin-1')
            
            print(f"   stdout: {decoded_stdout.strip() if decoded_stdout else ''}")
            if decoded_stderr:
                print(f"   stderr: {decoded_stderr.strip()}")

            if result.returncode == 0:
                print(f"   ✅ ExifTool verified")
                return True
            else:
                print(f"   ❌ ExifTool returned non-zero exit code")
                return False

        except subprocess.TimeoutExpired:
            print(f"   ❌ ExifTool timeout (5s)")
            return False
        except Exception as e:
            print(f"   ❌ ExifTool error: {type(e).__name__}: {e}")
            return False

    def _start_process(self):
        """启动读/写两个常驻 ExifTool 进程 / Start both persistent processes"""
        self._read_proc.start()
        self._write_proc.start()

    def _stop_process(self):
        """停止读/写两个常驻进程 / Stop both persistent processes"""
        self._read_proc.stop()
        self._write_proc.stop()

    def shutdown(self):
        """关闭ExifTool管理器，停止所有相关进程"""
        global exiftool_manager
        with self._shutdown_lock:
            if self._is_shutdown:
                return
            self._is_shutdown = True
            with self._session_lock:
                self._persistent_session_count = 0

            print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] 🔄 ExifToolManager shutting down...")
            self._stop_process()
            if exiftool_manager is self:
                exiftool_manager = None
            print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] ✅ ExifToolManager shutdown completed")

    def __del__(self):
        """析构函数，确保进程被关闭"""
        try:
            self.shutdown()
        except Exception:
            pass

    def open_persistent_session(self, owner: str = "") -> None:
        """开启显式常驻会话，确保处理阶段内 ExifTool 进程保持存活。"""
        should_start = False
        with self._session_lock:
            self._persistent_session_count += 1
            should_start = self._persistent_session_count == 1

        if not should_start:
            return

        self._start_process()
        if not (self._read_proc.is_alive() and self._write_proc.is_alive()):
            with self._session_lock:
                self._persistent_session_count = max(0, self._persistent_session_count - 1)
            owner_suffix = f" ({owner})" if owner else ""
            raise RuntimeError(f"ExifTool persistent session start failed{owner_suffix}")

    def close_persistent_session(self, owner: str = "") -> None:
        """关闭显式常驻会话；最后一个会话结束时停止 ExifTool 进程。"""
        should_stop = False
        with self._session_lock:
            if self._persistent_session_count <= 0:
                return
            self._persistent_session_count -= 1
            should_stop = self._persistent_session_count == 0

        if should_stop:
            self._stop_process()

    def _send_command(self, args: List[str], timeout=30.0) -> bytes:
        """
        发送只读命令到 read 常驻进程并返回输出 (V4.5: 读写分离)。
        仅供读取类方法（read_metadata/extract_binary/_read_arw_structure）使用，
        写入类方法请走 _send_to_process（write 进程）。

        Send a read-only command to the persistent read process (V4.5 split).
        For read-style methods only; write-style methods must use
        _send_to_process (write process).
        """
        return self._read_proc.send_command(args, timeout)

    def _send_to_process(self, args: List[str], timeout=30.0) -> bool:
        """发送写入命令到 write 常驻进程并等待结果，返回成功标志"""
        try:
            output = self._write_proc.send_command(args, timeout)
            decoded = output.decode('utf-8', errors='replace')
            # 通过 exiftool 的实际更新计数判断成功，避免路径名含"Error"或
            # 同时出现 Warning+Error 时的误判
            if '1 image files updated' in decoded or '1 image files created' in decoded:
                return True
            # 要写的值与现有的一样（或要删的标签本来就没有）：没有错误，算成功
            # Nothing to change (same value, or the tag to delete is absent): not an error
            if '1 image files unchanged' in decoded and "weren't updated due to errors" not in decoded:
                return True
            if '0 image files updated' in decoded or '0 image files created' in decoded:
                return False
            # 回退：exiftool 未输出计数行时（如 XMP sidecar 创建），检查是否有 Error
            if 'Error' in decoded:
                return False
            return True
        except Exception:
            return False

    def _get_arw_write_mode(self, file_path: Optional[str] = None) -> str:
        """获取 ARW 写入策略；若传入 file_path 且为 ARW 则强制返回 sidecar（只写 XMP）。"""
        try:
            from advanced_config import get_advanced_config
            cfg = get_advanced_config()
            mode = cfg.get_arw_write_mode_for_file(file_path)
        except Exception:
            mode = "auto"
        mode = str(mode).strip().lower()
        if mode not in {"sidecar", "embedded", "inplace", "auto"}:
            mode = "auto"
        return mode

    def _enabled_fields(self) -> frozenset:
        """
        读取开着的元数据输出字段（#153）。读配置失败时按全开处理并打日志——
        宁可多写，也不能因为读配置出错而静默丢掉用户要的字段。

        返回:
        frozenset: 开着的字段 id

        Read the enabled metadata output fields (#153). On a config error, fall
        back to all fields with a log line rather than silently dropping fields.

        Return:
        frozenset: enabled field ids
        """
        try:
            from advanced_config import get_advanced_config
            return get_advanced_config().enabled_metadata_fields()
        except Exception as e:
            print(f"[ExifTool] metadata field switches unreadable, writing all fields: {e}")
            return ALL_FIELDS

    def _apply_field_switches(self, item: Dict[str, Any]) -> Dict[str, Any]:
        """
        去掉 item 里被用户关掉的字段（#153），返回新字典。

        参数:
        item (Dict[str, Any]): 写入器 item

        返回:
        Dict[str, Any]: 过滤后的副本

        Drop the switched-off fields from a writer item (#153).

        Parameters:
        item (Dict[str, Any]): writer item

        Return:
        Dict[str, Any]: filtered copy
        """
        return filter_item(item, self._enabled_fields())

    def _filter_reset_args(self, args: List[str]) -> List[str]:
        """
        按开关过滤重置用的清除参数：只清开着的字段（#153，维护者 2026-11-04 拍板）。

        参数:
        args (List[str]): 清除参数，如 ['-Rating=', '-XMP:City=']

        返回:
        List[str]: 只保留开着字段（以及不属于任何字段）的参数

        Filter reset arguments so only enabled fields are cleared (#153).

        Parameters:
        args (List[str]): clearing arguments

        Return:
        List[str]: arguments of enabled fields, plus any not tied to a field
        """
        enabled = self._enabled_fields()
        return [a for a in args
                if RESET_ARG_FIELDS.get(a) is None or RESET_ARG_FIELDS[a] in enabled]

    def _get_metadata_write_mode(self) -> str:
        """获取全局元数据写入模式: embedded | sidecar | none"""
        try:
            from advanced_config import get_advanced_config
            cfg = get_advanced_config()
            mode = cfg.get_metadata_write_mode()
        except Exception:
            mode = "embedded"
        mode = str(mode).strip().lower()
        if mode not in {"embedded", "sidecar", "none"}:
            mode = "embedded"
        return mode

    def _raw_embed_enabled(self) -> bool:
        """
        读「专有 RAW 也写入文件本体」开关（默认 False）。

        返回 / Returns:
        bool: 用户是否要求把元数据写进 RAW 本体 / Whether RAW bodies get written.

        取不到配置时按 False 处理：默认只写边车，不动用户的 RAW 本体——
        配置读失败不该导致我们去改写原始文件。
        Falls back to False: a config read failure must never escalate into
        rewriting the user's original RAW files.
        """
        try:
            from advanced_config import get_advanced_config
            return bool(get_advanced_config().raw_embed_metadata)
        except Exception:
            return False

    def _read_raw_fingerprint(self, file_path: str) -> Optional[Dict[str, Any]]:
        """
        读取 RAW 布局标签并计算位置无关的指纹（#165），供写本体前后比较。

        参数:
        file_path (str): RAW 文件路径

        返回:
        Optional[Dict[str, Any]]: raw_layout_fingerprint 的结果；读不到标签时返回 None

        Read the RAW layout tags through the resident read process and build a
        position-independent fingerprint (#165); None when the tags cannot be read.
        """
        tags = self._read_raw_layout_tags(file_path)
        if tags is None:
            return None
        # 只有索尼 SR2 文件才多读一次（其他格式不增加开销）；读不到时传 None，比较时回退
        # Only Sony SR2 files pay for the extra read; None makes the comparison fall back
        has_sr2 = any(g.get(RAW_SR2_MARKER_TAG) is not None
                      for g in _group_layout_tags(tags).values())
        sr2 = self._read_raw_sr2_tags(file_path) if has_sr2 else None
        return raw_layout_fingerprint(file_path, tags, sr2)

    def _record_raw_embed_fallback(self, file_path: str, reason: str) -> None:
        """
        记下一次「写本体未通过校验、改写边车」，供处理流程在汇总时告诉用户（#165）。

        参数:
        file_path (str): 回退的 RAW 文件
        reason (str): 回退原因（英文短语，进日志）

        Remember that a RAW body write was rejected and a sidecar written
        instead, so the pipeline can report it in its summary (#165). Before
        this the fallback was silent and counted as a plain success.
        """
        print(f"⚠️ [ExifTool] RAW in-place write fell back to .xmp sidecar "
              f"({reason}): {os.path.basename(file_path)}")
        with self._raw_embed_fallback_lock:
            self._raw_embed_fallbacks.append((file_path, reason))

    def drain_raw_embed_fallbacks(self) -> List[Tuple[str, str]]:
        """
        取出并清空已记录的「写本体回退边车」事件。

        返回:
        List[Tuple[str, str]]: (文件路径, 原因) 列表

        Return and clear the recorded RAW-body-write fallbacks as
        (file path, reason) pairs.
        """
        with self._raw_embed_fallback_lock:
            events = list(self._raw_embed_fallbacks)
            self._raw_embed_fallbacks.clear()
        return events

    def _location_state(self):
        """
        地点保护用的锁、缓存与记录列表；没经过 __init__ 构造的实例（测试替身）也能用。

        Lock, cache and record list for the location guard; also works on
        instances built without __init__ (test doubles).
        """
        state = self.__dict__
        if '_location_protected_lock' not in state:
            state['_location_protected_lock'] = threading.Lock()
            state.setdefault('_location_protected_paths', [])
            state.setdefault('_location_cache', {})
            state.setdefault('_subject_cache', {})
        return state['_location_protected_lock'], state['_location_cache'], state['_location_protected_paths']

    def _read_location_groups(self, path: str) -> Optional[List[Tuple[str, str, str]]]:
        """
        读取一个文件现有的 [XMP 组, IPTC 组] 城市/省份/国家；按（路径, 修改时间, 大小）缓存。

        文件改过后缓存自然失效，所以同一张照片在一次写入里的多层判断只读一次（终审 I3）。
        文件不存在返回 []；读取失败返回 None（不缓存），由调用方按「受保护」处理。

        参数:
        path (str): 照片本体或 .xmp 边车路径

        返回:
        Optional[List[Tuple[str, str, str]]]: 两组地点；文件不存在为 []；读取失败为 None

        Read a file's [XMP group, IPTC group] City/State/Country, cached by
        (path, mtime, size) so one write decision reads each file once. []
        for a missing file; None (not cached) when the read fails.
        """
        if not path or not os.path.exists(path):
            return []
        key = self._file_version_key(path)
        if key is None:
            return None
        lock, cache, _ = self._location_state()
        with lock:
            cached = cache.get(key)
        if cached is not None:
            return cached
        data = self.read_metadata(path, extra_args=list(LOCATION_READ_ARGS))
        if data is None:
            return None
        groups = groups_from_exiftool_json(data)
        with lock:
            if len(cache) > WRITE_READ_CACHE_MAX:
                cache.clear()
            cache[key] = groups
        return groups

    @staticmethod
    def _file_version_key(path: str) -> Optional[Tuple[str, int, int]]:
        """
        文件当前版本的缓存键（绝对路径, 修改时间, 大小）；文件一改键就变。取不到为 None。

        Cache key for the file's current version (absolute path, mtime, size);
        None when the file cannot be stat'ed.
        """
        try:
            st = os.stat(path)
        except OSError:
            return None
        return os.path.abspath(path), st.st_mtime_ns, st.st_size

    def prefetch_write_reads(self, photo_paths: Iterable[str]) -> bool:
        """
        用一条命令读好这些照片写入前要看的内容（现有地点与关键字），放进缓存。

        写入前逐张读两次曾占收尾写入的八成以上时间。这里整批一次读完，并用 -fast2 跳过
        厂商私有数据（地点、关键字不在里面）。走 write 进程：评分时它闲着，不挡对焦点读取。
        缓存按文件版本记，之后文件被改过会自动重读；这里没读到的文件，写入时照旧单独读。

        参数:
        photo_paths (Iterable[str]): 照片路径；旁边的 .xmp 边车会一起读

        返回:
        bool: 读取成功（或本来就都读过）为 True；ExifTool 出错或超时为 False

        Read what a write needs to know first (existing place and keywords) for
        many photos with one command, into the caches. Two reads per photo used
        to take over 80% of the final write pass. -fast2 skips maker notes, which
        hold neither. Runs on the write process, idle while photos are scored.
        Entries are keyed by file version; anything missed is read singly later.
        Returns False when ExifTool failed or timed out.
        """
        lock, cache, _ = self._location_state()
        subjects = self.__dict__.setdefault('_subject_cache', {})
        wanted: Dict[str, Tuple[str, int, int]] = {}
        for photo in dict.fromkeys(photo_paths):
            for source in self._photo_location_sources(photo):
                key = self._file_version_key(source)
                # 带换行的文件名跳过，别让它拖累整批 / skip, so it cannot fail the batch
                if key is None or has_line_break(key[0]):
                    continue
                with lock:
                    known = key in cache and key in subjects
                if not known:
                    wanted[os.path.normcase(key[0])] = key
        if not wanted:
            return True
        args = ['-json', '-fast2', *LOCATION_READ_ARGS, '-XMP-dc:Subject',
                *(key[0] for key in wanted.values())]
        try:
            rows = parse_exiftool_json(
                self._write_proc.send_command(args, timeout=BATCH_IDLE_TIMEOUT))
        except Exception as e:
            print(f"⚠️ [ExifTool] batch read before writing failed, reading one by one: {e}")
            return False
        for row in rows or []:
            key = wanted.get(os.path.normcase(os.path.abspath(str(row.get('SourceFile', '')))))
            if key is None:
                continue
            subject = row.get('XMP-dc:Subject')
            values = [] if subject is None else subject if isinstance(subject, list) else [subject]
            with lock:
                if len(cache) > WRITE_READ_CACHE_MAX:
                    cache.clear()
                    subjects.clear()
                cache[key] = groups_from_exiftool_json(row)
                subjects[key] = [str(v) for v in values]
        return True

    def _photo_location_sources(self, photo_path: str) -> List[str]:
        """
        一张照片要看的地点来源：本体，加上旁边的 .xmp 边车（存在时）。

        Lightroom 给 RAW 填的地点在边车里，只看本体会漏。

        Where a photo's location may live: the file and its .xmp sidecar.
        """
        sources = [photo_path]
        sidecar = os.path.splitext(photo_path)[0] + '.xmp'
        if sidecar != photo_path and os.path.exists(sidecar):
            sources.append(sidecar)
        return sources

    def _scores_blocked(self, photo_path: str, target_path: str) -> bool:
        """
        写入 target_path 时是否该跳过锐度/美学/对焦（它们写进 XMP 的城市/省份/国家）。

        按写入目标判断（终审 I1）：
        - 目标自己的 XMP 地点组已经是 SuperPicky 的分数 → 照常用新分数覆盖，不丢任何真实信息；
        - 否则照片（本体或边车）任何一组是真实地名 → 跳过；
        - 任何一次读取失败 → 跳过（宁可不写分数，也不冒险覆盖真实地名，终审 I2）。

        参数:
        photo_path (str): 照片本体路径
        target_path (str): 这次实际写入的文件（本体或 .xmp 边车）

        返回:
        bool: 该跳过为 True

        Decide per write target: refresh scores already in the target's XMP
        group; otherwise skip when any group anywhere holds a real name; a
        failed read counts as protected.
        """
        target_groups = self._read_location_groups(target_path)
        if target_groups is None:
            print(f"⚠️ [ExifTool] location read failed, keeping place fields: {os.path.basename(target_path)}")
            return True
        if target_groups and is_tool_written(*target_groups[0]):
            return False
        sources = self._photo_location_sources(photo_path)
        if target_path not in sources:
            sources.append(target_path)
        for source in sources:
            groups = self._read_location_groups(source)
            if groups is None:
                print(f"⚠️ [ExifTool] location read failed, keeping place fields: {os.path.basename(source)}")
                return True
            if has_real_location(groups):
                return True
        return False

    def _drop_scores_if_located(self, item: Dict[str, Any],
                                target_path: Optional[str] = None) -> Dict[str, Any]:
        """
        写入前判断一次：该跳过时去掉锐度/美学/对焦，其余字段照写；结果打上标记，内层写入不再重复判断。

        item 里没有这三项时不读文件。受保护的照片记入列表，由 drain_location_protected 取走。

        参数:
        item (Dict[str, Any]): 写入器 item（已经过字段开关过滤）
        target_path (Optional[str]): 实际写入的文件；默认为照片本体（item['file']）

        返回:
        Dict[str, Any]: 带 _location_checked 标记的 item（受保护时去掉了三项）

        Decide once before writing: drop the three scores when blocked, keep
        everything else, and mark the item so inner writers skip the check.
        Reads nothing when the item carries none of the three.
        """
        if item.get('_location_checked'):
            return item
        if not any(item.get(k) is not None for k in SCORE_ITEM_KEYS):
            return item
        photo_path = item.get('file')
        target = target_path or photo_path
        checked = dict(item)
        checked['_location_checked'] = True
        if not photo_path or not self._scores_blocked(photo_path, target):
            return checked
        lock, _, paths = self._location_state()
        with lock:
            paths.append(photo_path)
        return {k: v for k, v in checked.items() if k not in SCORE_ITEM_KEYS}

    def drain_location_protected(self) -> List[str]:
        """
        取出并清空「因已有真实地名而未写分数」的照片路径。

        返回:
        List[str]: 照片路径列表

        Return and clear the photos whose scores were skipped to keep a real
        place name.
        """
        lock, _, recorded = self._location_state()
        with lock:
            paths = list(recorded)
            recorded.clear()
        return paths

    def _drop_location_reset_args(self, args: List[str], target_path: str) -> List[str]:
        """
        重置 target_path 时按组决定清不清地点：XMP 组、IPTC 组各自判断，真实地名那组保留（终审 I1）。

        参数里没有地点项时不读文件；读取失败时地点项一律保留（终审 I2）。

        参数:
        args (List[str]): 已按字段开关过滤的清除参数
        target_path (str): 这次实际清除的文件（本体或 .xmp 边车）

        返回:
        List[str]: 去掉了该保留的地点项的参数

        Decide per group for the reset target: keep whichever of the XMP / IPTC
        groups holds a real name; keep all location items when the read fails.
        Reads nothing when args carry no location item.
        """
        if not LOCATION_RESET_ARGS.intersection(args):
            return args
        groups = self._read_location_groups(target_path)
        if groups is None:
            print(f"⚠️ [ExifTool] location read failed, keeping place fields: {os.path.basename(target_path)}")
            return [a for a in args if a not in LOCATION_RESET_ARGS]
        keep = set()
        if groups and group_is_real(groups[0]):
            keep |= XMP_LOCATION_RESET_ARGS
        if len(groups) > 1 and group_is_real(groups[1]):
            keep |= IPTC_LOCATION_RESET_ARGS
        return [a for a in args if a not in keep]

    def _read_raw_layout_tags(self, file_path: str) -> Optional[Dict[str, Any]]:
        """
        经 read 常驻进程以 ``-n -json`` 读取 RAW_LAYOUT_TAGS。

        必须带 ``-n``：不带时 exiftool 输出人类可读值，原先比较的 FileSize 就是
        「20 MB」这样的取整文本（#165 的随机回退正源于此）。

        参数:
        file_path (str): RAW 文件路径

        返回:
        Optional[Dict[str, Any]]: ``组:标签`` → 数值（每个 IFD 各一份）；读不到时返回 None

        Read RAW_LAYOUT_TAGS as numbers (``-n``) from every IFD (``-a -G1``,
        keys like ``"SubIFD1:StripOffsets"``) via the resident read process.
        Without ``-n`` exiftool prints human-readable values — the old FileSize
        comparison saw rounded text like "20 MB", the cause of #165.
        """
        # -a -G1：同一标签在每个 IFD 各取一次（键形如 "SubIFD1:StripOffsets"）。不带时
        # exiftool 只给优先值——Nikon Z9 NEF 给的是空的 SubIFD5（0/0），真正的 RAW 数据
        # 从未被校验。
        # -a -G1 returns every IFD's copy ("SubIFD1:StripOffsets"); without it a
        # Z9 NEF yields only the empty SubIFD5 (0/0) and the raw data went unchecked.
        args = ['-json', '-n', '-a', '-G1'] + [f'-{t}' for t in RAW_LAYOUT_TAGS] + [file_path]
        try:
            info = self._query_first_json(args)
            if info is None:
                return None
            return {k: v for k, v in info.items() if k != 'SourceFile'}
        except Exception as e:
            print(f"⚠️ [ExifTool] RAW layout read failed: {e}")
            return None

    def _read_raw_sr2_tags(self, file_path: str) -> Optional[Dict[str, Any]]:
        """
        读取索尼 SR2SubIFD 解码后的值（黑电平、白平衡、校正参数等），供写本体前后比对（#172）。

        exiftool 读取时自动解密 SR2；写入时会重写并用原密钥重新加密，所以加密字节与偏移
        都会变，只有这些解码值必须保持不变。名字含 Offset 的标签（若有）不参与比较。

        参数:
        file_path (str): ARW 文件路径

        返回:
        Optional[Dict[str, Any]]: 标签名（去掉 ``SR2SubIFD:`` 前缀）→ 数值；读不到时 None

        Read the decoded Sony SR2SubIFD values (black level, white balance,
        correction parameters) for the before/after comparison (#172). exiftool
        decrypts SR2 on read and re-encrypts it on write, so only these decoded
        values must stay equal. Tags named *Offset* (if any) are skipped.

        Parameters:
        file_path (str): The ARW path.

        Return:
        Optional[Dict[str, Any]]: Tag (without ``SR2SubIFD:``) to value, or None.
        """
        args = ['-json', '-n', '-G1', '-SR2SubIFD:all', file_path]
        try:
            info = self._query_first_json(args)
        except Exception as e:
            print(f"⚠️ [ExifTool] Sony SR2 read failed: {e}")
            return None
        if info is None:
            return None
        prefix = 'SR2SubIFD:'
        values = {k[len(prefix):]: v for k, v in info.items()
                  if k.startswith(prefix) and 'Offset' not in k}
        return values or None

    def _query_first_json(self, args: List[str]) -> Optional[Dict[str, Any]]:
        """
        经 read 常驻进程执行一条 ``-json`` 查询，返回第一个文件的结果字典。

        参数:
        args (List[str]): exiftool 参数（须含 ``-json`` 与文件路径）

        返回:
        Optional[Dict[str, Any]]: 第一个文件的标签字典；无输出或解析不到 JSON 时 None

        异常:
        exiftool 通信失败或 JSON 解析失败时抛出，由调用方记录组件名后处理。

        Run one ``-json`` query through the resident read process and return
        the first file's dict; None when there is no output or no JSON. Raises
        on process or JSON errors so the caller can log its own component name.
        """
        data = parse_exiftool_json(self._send_command(args, timeout=10))
        return data[0] if data else None

    @staticmethod
    def _is_sidecar_raw(file_path: str) -> bool:
        """
        判断是否为「元数据强制走 XMP 侧车」的专有 RAW 格式（DNG 除外）。

        原先仅 ARW 强制侧车；现扩展到全部专有 RAW：不重写 RAW 本体既快
        （~190ms/张 → ~10ms/张）又安全，且符合 LR/C1 的侧车优先惯例。

        Whether this file is a proprietary RAW whose metadata must be
        written to an XMP sidecar (DNG excluded). Previously only ARW was
        forced; now all proprietary RAW formats are — skipping the body
        rewrite is faster (~190ms → ~10ms per photo), safer, and matches
        the LR/C1 sidecar-first convention.
        """
        return Path(file_path).suffix.lower() in SIDECAR_RAW_EXTENSIONS

    # exiftool 对无组前缀标签按内置优先级分组：以下裸标签名会落到 IPTC IIM。
    # 写这些标签需要 UTF-8 字符集声明（见 set_metadata），未列出的冷门 IPTC
    # 标签请显式写组前缀（如 'IPTC:FixtureIdentifier'）。
    # exiftool assigns bare tag names to groups by built-in priority; these
    # bare names resolve to IPTC IIM and need the UTF-8 charset declaration
    # (see set_metadata). For uncommon IPTC tags not listed here, pass an
    # explicit group prefix (e.g. 'IPTC:FixtureIdentifier').
    _IPTC_BARE_TAGS = {
        'caption-abstract', 'writer-editor', 'headline', 'keywords',
        'object-name', 'city', 'sub-location', 'province-state',
        'country-primarylocationname', 'country-primarylocationcode',
        'by-line', 'by-linetitle', 'credit', 'source', 'copyrightnotice',
        'specialinstructions', 'category', 'supplementalcategories',
    }

    @classmethod
    def _is_iptc_tag(cls, tag_name: str) -> bool:
        """
        判断标签是否写入 IPTC IIM（需要 UTF-8 字符集声明）。

        Whether the tag targets IPTC IIM (and therefore needs the UTF-8
        charset declaration when written).
        """
        group, sep, bare = tag_name.partition(':')
        if sep:
            return group.strip().lower().startswith('iptc')
        return tag_name.strip().lower() in cls._IPTC_BARE_TAGS

    def _write_metadata_subprocess(self, item: Dict[str, Any], in_place: bool = False) -> bool:
        """写入元数据 (V4.0.6: 使用常驻进程)"""
        file_path = item.get('file')
        if not file_path or not os.path.exists(file_path):
            return False
        # #153 关掉的字段不写；什么都不剩就是「按配置跳过」，算成功
        # #153 skip switched-off fields; nothing left counts as a configured skip
        item = self._apply_field_switches(item)
        item = self._drop_scores_if_located(item)
        if not has_payload(item):
            return True

        args = []
        if item.get('rating') is not None:
            args.append(f'-Rating={item["rating"]}')
        if item.get('pick') is not None:
            args.extend(pick_flag_args(item["pick"]))
        if item.get('sharpness') is not None:
            args.append(f'-XMP:City={item["sharpness"]:06.2f}')
        if item.get('nima_score') is not None:
            args.append(f'-XMP:State={item["nima_score"]:05.2f}')
        if item.get('label') is not None:
            args.append(f'-XMP:Label={item["label"]}')
        if item.get('focus_status') is not None:
            args.append(f'-XMP:Country={item["focus_status"]}')
        # V4.2.7: IUCN 红色名录等级。借用 XMP-iptcCore:IntellectualGenre（"智识题材"
        # IPTC NewsCodes 体裁字段），同样冷门、LR/C1 主面板不显示、ExifTool 原生可写。
        # V4.2.7: IUCN Red List category in XMP-iptcCore:IntellectualGenre — another
        # rarely-used IPTC field invisible in LR/C1 main panels, writable natively.
        if item.get('iucn_category'):
            args.append(f'-XMP-iptcCore:IntellectualGenre={item["iucn_category"]}')
        # V4.2.7: GBIF 全球罕见度 0-100。借用 XMP-iptcExt:Event（IPTC Extension
        # 事件字段，LR/C1 主面板不显示，几乎无人手动写入）。
        # V4.2.7: GBIF global rarity 0-100. Uses XMP-iptcExt:Event — IPTC Extension
        # "Event" field, invisible in LR/C1 main panels, rarely used in the wild.
        if item.get('gbif_rarity_100') is not None:
            args.append(f'-XMP-iptcExt:Event={item["gbif_rarity_100"]:.2f}')
        # iRateBird 鸟种颜值 0-100。借用 XMP-iptcExt:AdditionalModelInformation
        # （IPTC Extension 附加模特信息字段，LR/C1 主面板不显示，几乎无人手动写入），
        # 与罕见度 Event 同命名空间的冷门扁平文本字段。
        # iRateBird species beauty 0-100 in XMP-iptcExt:AdditionalModelInformation —
        # an obscure flat IPTC Extension text field, invisible in LR/C1 main panels,
        # same namespace family as the rarity Event borrowing.
        if item.get('aesthetic_index') is not None:
            args.append(f'-XMP-iptcExt:AdditionalModelInformation={item["aesthetic_index"]:.2f}')
        temp_files: List[str] = []

        # 鸟名关键字(merge-add,Paul P1-1) / species keywords (merge-add)
        args.extend(self._keywords_args(item, file_path, temp_files))

        title = item.get('title')
        if title is not None:
            try:
                fd, title_tmp_path = tempfile.mkstemp(suffix='.txt', prefix='sp_title_')
                with os.fdopen(fd, 'w', encoding='utf-8', newline='') as f:
                    f.write(str(title))
                temp_files.append(title_tmp_path)
                args.append(f'-XMP:Title<={title_tmp_path}')
            except Exception:
                args.append(inline_text_arg('XMP:Title', title))

        caption = item.get('caption')
        if caption is not None:
            try:
                fd, caption_tmp_path = tempfile.mkstemp(suffix='.txt', prefix='sp_caption_')
                with os.fdopen(fd, 'w', encoding='utf-8', newline='') as f:
                    f.write(caption)
                temp_files.append(caption_tmp_path)
                args.append(f'-XMP:Description<={caption_tmp_path}')
            except Exception:
                args.append(inline_text_arg('XMP:Description', caption))

        # V4.3.0: 统一用 -overwrite_original_in_place（原地写，不创建 temp、不 rename）。
        # 旧的裸 -overwrite_original 在 ExFAT 外置盘/存储卡上 rename() 失败时会导致
        # 原文件被删后无法恢复（b6d4d77 当年只修了 EXIF reset，此写入路径残留隐患）。
        # _in_place 对所有格式安全，且保留文件 inode / Birth Time。in_place 形参保留以兼容调用。
        # V4.3.0: Always use -overwrite_original_in_place to avoid the ExFAT rename-failure
        # data loss that bare -overwrite_original can cause on memory cards.
        args.append('-overwrite_original_in_place')
        args.append(file_path)

        try:
            ok = self._send_to_process(args, timeout=60)
            if ok:
                self._notify_metadata_cache_invalidator([file_path])
            return ok
        except Exception as e:
            print(f"❌ ExifTool error: {e}")
            return False
        finally:
            for temp_path in temp_files:
                if not os.path.exists(temp_path):
                    continue
                try:
                    os.remove(temp_path)
                except Exception:
                    pass

    def _read_subject_list(self, file_path: str) -> List[str]:
        """
        读取文件现有 XMP-dc:Subject 关键字列表(经常驻读进程)。
        文件不存在/无标签/读取失败均返回空列表。

        Read the current XMP-dc:Subject list via the resident read
        process; returns [] when missing/absent/unreadable.
        """
        if not file_path or not os.path.exists(file_path):
            return []
        cached = self.__dict__.get('_subject_cache', {}).get(self._file_version_key(file_path))
        if cached is not None:
            return list(cached)
        try:
            data = self.read_metadata(file_path, extra_args=['-XMP-dc:Subject']) or {}
        except Exception:
            return []
        subj = data.get('Subject')
        if subj is None:
            return []
        return [subj] if isinstance(subj, str) else [str(s) for s in subj]

    def _keywords_args(self, item: Dict[str, Any], read_target: str,
                       temp_files: List[str]) -> List[str]:
        """
        为 item['keywords'](若有)生成 merge-add 写入参数。

        读 read_target 现有关键字 → merge_keyword_lists 合并 → 无新增返回 [];
        有新增则把完整列表以 ";;" 连接写入 UTF-8 临时文件,返回
        ['-sep', ';;', '-XMP-dc:Subject<=<tmp>'](临时文件挂入 temp_files
        由调用方统一清理)。整表赋值经临时文件,符合中文 UTF-8 铁律;
        exiftool 不支持 '+=<file' 追加(2026-07-12 实验验证),故用
        读-合并-整表回写实现幂等追加。

        Build merge-add write args for item['keywords']: read the current
        list from read_target, merge, and when something new is needed
        write the full ";;"-joined list through a UTF-8 temp file
        (-sep ';;' -XMP-dc:Subject<=tmp). exiftool has no '+=<file'
        append form (verified 2026-07-12), hence read-merge-rewrite.
        """
        keywords = item.get('keywords')
        if not keywords:
            return []
        merged = merge_keyword_lists(self._read_subject_list(read_target), keywords)
        if merged is None:
            return []
        try:
            fd, tmp_path = tempfile.mkstemp(suffix='.txt', prefix='sp_keywords_')
            with os.fdopen(fd, 'w', encoding='utf-8', newline='') as f:
                f.write(';;'.join(merged))
            temp_files.append(tmp_path)
            return ['-sep', ';;', f'-XMP-dc:Subject<={tmp_path}']
        except Exception as e:
            print(f"⚠️ Keywords temp file failed: {e}, skip keywords write")
            return []

    def _write_metadata_xmp_sidecar(self, item: Dict[str, Any]) -> bool:
        """写入 XMP 侧车文件 (V4.0.6: 使用常驻进程)"""
        file_path = item.get('file')
        if not file_path:
            return False
        # #153 关掉的字段不写；什么都不剩就不碰（也不新建）侧车
        # #153 skip switched-off fields; with nothing left, don't touch or create the sidecar
        item = self._apply_field_switches(item)
        xmp_path = os.path.splitext(file_path)[0] + '.xmp'
        # 写入目标是边车：按边车自己的地点组判断（终审 I1）/ the target is the sidecar
        item = self._drop_scores_if_located(item, target_path=xmp_path)
        if not has_payload(item):
            return True
        self._cleanup_sidecar_tmp(xmp_path)

        args = [] # 使用常驻进程的参数模式

        if item.get('rating') is not None:
            args.append(f'-XMP:Rating={item["rating"]}')
        if item.get('pick') is not None:
            args.extend(pick_flag_args(item["pick"]))
        if item.get('sharpness') is not None:
            args.append(f'-XMP:City={item["sharpness"]:06.2f}')
        if item.get('nima_score') is not None:
            args.append(f'-XMP:State={item["nima_score"]:05.2f}')
        if item.get('label') is not None:
            args.append(f'-XMP:Label={item["label"]}')
        if item.get('focus_status') is not None:
            args.append(f'-XMP:Country={item["focus_status"]}')
        # V4.2.7: IUCN 等级同样写入侧车 / IUCN category mirrored into sidecar
        if item.get('iucn_category'):
            args.append(f'-XMP-iptcCore:IntellectualGenre={item["iucn_category"]}')
        # V4.2.7: GBIF 罕见度同样写入侧车 / GBIF rarity mirrored into sidecar
        if item.get('gbif_rarity_100') is not None:
            args.append(f'-XMP-iptcExt:Event={item["gbif_rarity_100"]:.2f}')
        # iRateBird 鸟种颜值 0-100，同样写入侧车。借用 XMP-iptcExt:AdditionalModelInformation
        # （IPTC Extension 附加模特信息字段，LR/C1 主面板不显示，几乎无人手动写入），
        # 与罕见度 Event 同命名空间的冷门扁平文本字段。
        # iRateBird species beauty 0-100 mirrored into sidecar, using
        # XMP-iptcExt:AdditionalModelInformation — an obscure flat IPTC Extension
        # text field, invisible in LR/C1 main panels, same namespace family as
        # the rarity Event borrowing.
        if item.get('aesthetic_index') is not None:
            args.append(f'-XMP-iptcExt:AdditionalModelInformation={item["aesthetic_index"]:.2f}')
        temp_files: List[str] = []

        # 鸟名关键字:侧车存在读侧车,否则读文件本体(LR 惯例侧车优先)
        # Species keywords: read the sidecar when present, else the file
        # itself (LR gives sidecars precedence for proprietary RAW).
        kw_read_target = xmp_path if os.path.exists(xmp_path) else file_path
        args.extend(self._keywords_args(item, kw_read_target, temp_files))

        # UTF-8 temp file for Title/Caption
        title = item.get('title')
        if title is not None:
            try:
                fd, title_tmp_path = tempfile.mkstemp(suffix='.txt', prefix='sp_title_')
                with os.fdopen(fd, 'w', encoding='utf-8', newline='') as f:
                    f.write(str(title))
                temp_files.append(title_tmp_path)
                args.append(f'-XMP:Title<={title_tmp_path}')
            except Exception as e:
                args.append(inline_text_arg('XMP:Title', title))

        caption = item.get('caption')
        if caption is not None:
            try:
                fd, caption_tmp_path = tempfile.mkstemp(suffix='.txt', prefix='sp_caption_')
                with os.fdopen(fd, 'w', encoding='utf-8', newline='') as f:
                    f.write(caption)
                temp_files.append(caption_tmp_path)
                args.append(f'-XMP:Description<={caption_tmp_path}')
            except Exception as e:
                args.append(inline_text_arg('XMP:Description', caption))

        args.extend(['-overwrite_original_in_place', xmp_path])  # V4.3.0: ExFAT 安全，避免 rename 删文件

        try:
            success = self._send_to_process(args, timeout=30)
            if success:
                self._notify_metadata_cache_invalidator([file_path])
            return success
        except Exception as e:
            print(f"❌ XMP sidecar write error: {e}")
            return False
        finally:
            for temp_path in temp_files:
                if not os.path.exists(temp_path):
                    continue
                try:
                    os.remove(temp_path)
                except Exception:
                    pass

    @staticmethod
    def _cleanup_sidecar_tmp(xmp_path: str) -> None:
        """
        清理侧车残留的 exiftool 临时文件。

        exiftool 异常退出会遗留 {xmp}_exiftool_tmp，之后对该侧车的所有写入
        都报 "Temporary file already exists" 静默失败（cleanup_temp_files
        只按原文件路径清理，覆盖不到侧车路径）。侧车 tmp 是纯 scratch 文件，
        无论侧车本体是否存在都应删除。

        Remove a leftover {xmp}_exiftool_tmp scratch file. When exiftool
        exits abnormally it leaves this behind, and every later write to
        that sidecar fails with "Temporary file already exists"
        (cleanup_temp_files only covers the original file's path, not the
        sidecar's). Safe to delete regardless of whether the sidecar exists.
        """
        tmp_path = f"{xmp_path}_exiftool_tmp"
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
                print(f"🧹 Cleaned up residual sidecar temp file: {tmp_path}")
            except OSError as e:
                print(f"⚠️ Failed to clean sidecar temp file: {tmp_path} - {e}")

    # 重置文件本体时清除的字段（与 batch_reset_metadata 的本体清单一致）
    # Fields cleared from a file body on reset (same list as batch_reset_metadata)
    _BODY_RESET_ARGS: Tuple[str, ...] = (
        '-Rating=',
        *PICK_FLAG_CLEAR_ARGS,
        '-XMP:Label=',
        '-XMP:City=',
        '-XMP:State=',
        '-XMP:Country=',
        '-XMP:Description=',
        '-XMP:Title=',
        '-IPTC:City=',
        '-IPTC:Country-PrimaryLocationName=',
        '-IPTC:Province-State=',
    )
    # 判断本体里是否有 SuperPicky 写过的字段（没有就不必整份复制去清）
    # Probe for SuperPicky fields in a body (skip the full-file copy when none)
    _BODY_RESET_PROBE_TAGS: Tuple[str, ...] = (
        '-XMP:Rating', '-XMP:Pick', '-XMP-xmpDM:Good', '-XMP:Label', '-XMP:City',
        '-XMP:State', '-XMP:Country', '-XMP:Description', '-XMP:Title',
        '-IPTC:City', '-IPTC:Province-State', '-IPTC:Country-PrimaryLocationName',
    )

    def _reset_raw_body(self, file_path: str, preserve_species: bool = False) -> bool:
        """
        清除专有 RAW 本体里的评分相关字段（仅「同时写入专有 RAW 本体」打开时调用）。

        #165 之前 NEF/CR2/RAF 从未真正写进本体，重置只清边车也就够了；修好之后星级
        真的落进了本体，只清边车会让重新选片和 NX Studio 一直读到旧星级。与写入一样
        走 _verified_raw_inplace，原文件只有在校验通过后才被替换。本体里没有任何
        相关字段时直接跳过，避免为每张没写过的 RAW 整份复制一次。

        参数:
        file_path (str): 专有 RAW 路径

        返回:
        bool: 已清除或本来就没有为 True；校验未通过（字段仍留在本体）为 False

        Clear the rating fields from a proprietary RAW body (only with the
        "write into proprietary RAW" switch on). Before #165 such bodies were
        never written, so clearing the sidecar was enough; now they are, and a
        sidecar-only reset would leave stale stars for re-culls and NX Studio.
        Goes through _verified_raw_inplace; skips files that carry none of
        these fields so untouched RAWs are not copied for nothing.
        """
        base_args = [
            a for a in self._BODY_RESET_ARGS
            if not (preserve_species and a == '-XMP:Title=')
        ]
        clear_args = self._drop_location_reset_args(
            self._filter_reset_args(base_args), file_path)
        if not clear_args:
            return True
        try:
            existing = self.read_metadata(file_path, extra_args=list(self._BODY_RESET_PROBE_TAGS)) or {}
        except Exception:
            existing = None
        # 相机原厂就写 XMP:Rating=0（实测 Nikon Z6III / Canon CR2 / CR3），它不是
        # SuperPicky 写的，等同「无评分」：只有它时不必复制整份 RAW 去清，也不该抹掉原厂标签。
        # Cameras write XMP:Rating=0 themselves (seen on Nikon Z6III, Canon CR2/CR3);
        # it means "unrated", so a body carrying only that needs no copy and keeps it.
        if existing is not None and not any(
                k != 'SourceFile' and not (k == 'Rating' and str(v).strip() in ('0', ''))
                for k, v in existing.items()):
            return True

        def write_copy(tmp_path: str) -> bool:
            output = self._write_proc.send_command(
                clear_args + ['-overwrite_original_in_place', tmp_path], 30)
            decoded = output.decode('utf-8', errors='replace')
            # 「unchanged」也算成功：字段本来就不在，副本与原文件一致
            # "unchanged" is fine too: nothing to clear, the copy equals the original
            return ('1 image files updated' in decoded
                    or '1 image files unchanged' in decoded)

        try:
            reason = self._verified_raw_inplace(file_path, write_copy)
        except Exception as e:
            reason = f"reset failed: {e}"
        if reason is not None:
            self._record_raw_embed_fallback(file_path, f"reset: {reason}")
            return False
        # 本体字段确实被清掉了（或本来就没有）：读取缓存里的旧星级必须失效
        # The body was really cleared: drop the stale rating from the read cache
        self._notify_metadata_cache_invalidator([file_path])
        return True

    def _reset_xmp_sidecar(self, file_path: str, preserve_species: bool = False) -> bool:
        """清理 XMP 侧车中的评分相关字段 (V4.0.6: 使用常驻进程)"""
        xmp_path = os.path.splitext(file_path)[0] + '.xmp'
        self._cleanup_sidecar_tmp(xmp_path)
        if not os.path.exists(xmp_path):
            return True

        ok = self._clear_sidecar(xmp_path, preserve_species)
        if ok:
            self._notify_metadata_cache_invalidator([file_path])
        return ok

    def _clear_sidecar(self, xmp_path: str, preserve_species: bool = False) -> bool:
        """
        清掉一个边车里 SuperPicky 写的字段，别的内容不动。

        参数:
        xmp_path (str): 边车路径
        preserve_species (bool): 保留用户确认过的鸟种标题

        返回:
        bool: 已清除或本来就没有为 True

        Clear what SuperPicky wrote in one sidecar and leave the rest alone.
        """
        # #153 只清开着的字段；preserve_species=True 时保留用户确认锁定的鸟种标题
        # #153 clear enabled fields only; keep XMP:Title when preserve_species=True
        raw_clear_args = [
            '-XMP:Rating=',
            *PICK_FLAG_CLEAR_ARGS,
            '-XMP:Label=',
            '-XMP:City=',
            '-XMP:State=',
            '-XMP:Country=',
            '-XMP:Description=',
            '-XMP-iptcCore:IntellectualGenre=',
            '-XMP-iptcExt:Event=',
            '-XMP-iptcExt:AdditionalModelInformation=',
        ]
        if not preserve_species:
            raw_clear_args.append('-XMP:Title=')
        clear_args = self._filter_reset_args(raw_clear_args)
        # 清的是边车：按边车自己的地点组判断（终审 I1）/ the sidecar is the target
        clear_args = self._drop_location_reset_args(clear_args, xmp_path)
        if not clear_args:
            return True
        args = [
            *clear_args,
            '-overwrite_original_in_place',  # V4.3.0: ExFAT 安全，避免 rename 删文件
            xmp_path
        ]
        try:
            return self._send_to_process(args, timeout=30)
        except Exception as e:
            print(f"❌ XMP sidecar reset error: {e}")
            return False

    def _read_sidecars(self, xmp_paths: List[str], batch_size: int = 100) -> Dict[str, Dict[str, Any]]:
        """
        成批读取边车的全部 XMP 字段。读不了的（损坏、空文件）不在结果里。

        参数:
        xmp_paths (List[str]): 边车绝对路径
        batch_size (int): 每次交给 exiftool 的文件数

        返回:
        Dict[str, Dict[str, Any]]: 路径 → 字段

        Read every XMP field of the sidecars in batches; unreadable files are left out.
        """
        wanted = {os.path.normcase(os.path.normpath(p)): p for p in xmp_paths}
        found: Dict[str, Dict[str, Any]] = {}

        def read(paths: List[str]) -> List[Dict[str, Any]]:
            args = ['-json', '-G1', '-XMP:all', '-Error', '-Warning', *paths]
            try:
                records = parse_exiftool_json(self._send_command(args, timeout=60))
            except Exception as e:
                print(f"⚠️ [ExifTool] sidecar read failed: {e}")
                return []
            if records is None and len(paths) > 1:
                # 警告行也可能插进结果里：逐个再读，不让一个坏文件连累整批
                # A warning line can land inside too: read one by one, so one bad file
                # does not cost the whole batch
                return [tags for path in paths for tags in read([path])]
            return records or []

        for start in range(0, len(xmp_paths), batch_size):
            records = read(xmp_paths[start:start + batch_size])
            for tags in records:
                path = wanted.get(os.path.normcase(os.path.normpath(str(tags.get('SourceFile', '')))))
                if path and len(tags) > 1 and not any(k.endswith((':Error', ':Warning')) for k in tags):
                    found[path] = tags
        return found

    def reset_sidecars(self, xmp_paths: List[str], locked: Iterable[str] = ()) -> Dict[str, int]:
        """
        重置边车：只有 SuperPicky 内容的删掉；还有别的内容的（Lightroom 修图参数、用户填的
        地点等）保留文件，只清 SuperPicky 写的字段。读不了的不动。

        参数:
        xmp_paths (List[str]): 边车路径
        locked (Iterable[str]): 其中鸟种由用户确认过的，保留文件和鸟种标题

        返回:
        Dict[str, int]: deleted 删除数、kept 保留数、failed 失败数

        Reset sidecars: delete the ones holding only SuperPicky's fields; keep files with
        anything else (develop settings, a place the user typed in) and clear only our
        fields there. Unreadable files are left alone. Locked ones keep the file and title.
        """
        stats = {'deleted': 0, 'kept': 0, 'failed': 0}
        # 文件名带换行的不能交给常驻进程 / names with line breaks are unsafe for the resident process
        paths = [os.path.abspath(p) for p in xmp_paths if not has_line_break(p)]
        stats['failed'] = len(xmp_paths) - len(paths)
        locked_paths = {os.path.abspath(p) for p in locked}
        tags = self._read_sidecars(paths)
        for path in paths:
            if path not in tags:
                print(f"⚠️ [ExifTool] unreadable sidecar left alone: {os.path.basename(path)}")
                stats['failed'] += 1
                continue
            self._cleanup_sidecar_tmp(path)
            if path not in locked_paths and is_own_sidecar(tags[path]):
                try:
                    os.remove(path)
                    stats['deleted'] += 1
                except OSError as e:
                    print(f"❌ [ExifTool] sidecar delete failed: {os.path.basename(path)} - {e}")
                    stats['failed'] += 1
            elif self._clear_sidecar(path, preserve_species=path in locked_paths):
                stats['kept'] += 1
            else:
                stats['failed'] += 1
        return stats

    def _write_metadata_arw(self, item: Dict[str, Any]) -> bool:
        """ARW 写入策略（embedded / inplace / sidecar / auto）；ARW 格式强制走 sidecar（XMP）"""
        file_path = item.get('file')
        mode = self._get_arw_write_mode(file_path)
        if not file_path or not os.path.exists(file_path):
            return False
        # #153 先过滤：什么都不剩时，auto 模式也不必复制整张 RAW 去试写
        # #153 filter first, so auto mode doesn't copy a whole RAW for nothing
        item = self._apply_field_switches(item)
        # 地点判断不在这里做：边车与本体写入各按自己的目标判断（终审 I1/I3）
        # No location decision here: the sidecar and body writers decide per target
        if not has_payload(item):
            return True

        if mode == 'sidecar':
            return self._write_metadata_xmp_sidecar(item)
        if mode == 'embedded':
            return self._write_metadata_subprocess(item, in_place=False)
        if mode == 'inplace':
            return self._write_metadata_subprocess(item, in_place=True)

        # auto: 经校验写本体；任一步不通过都回退边车，原文件永远不会被写坏（#165）
        # auto: verified body write; any failure falls back to the sidecar (#165)
        def write_copy(tmp_path: str) -> bool:
            # 按真正的 RAW 本体判断地点（临时副本旁没有边车），结果随标记带进副本写入
            # Decide on the real RAW body (the temp copy has no sidecar); the mark carries over
            tmp_item = dict(self._drop_scores_if_located(item, target_path=file_path))
            tmp_item['file'] = tmp_path
            return self._write_metadata_subprocess(tmp_item, in_place=True)

        reason = self._verified_raw_inplace(file_path, write_copy)
        if reason is not None:
            self._record_raw_embed_fallback(file_path, reason)
            return self._write_metadata_xmp_sidecar(item)
        # 已有的边车（旧版本或此前回退留下的）同步更新，只更新不新建：Lightroom 对专有
        # RAW 优先读边车，不同步的话它会一直显示旧星级。
        # Keep an existing sidecar (left by an older run or an earlier fallback)
        # in step — update only, never create: Lightroom prefers the sidecar for
        # proprietary RAW and would otherwise keep showing stale stars.
        if os.path.exists(os.path.splitext(file_path)[0] + '.xmp'):
            self._write_metadata_xmp_sidecar(item)
        return True

    def _verified_raw_inplace(self, file_path: str,
                              write_copy: Callable[[str], bool]) -> Optional[str]:
        """
        经校验地改写专有 RAW 本体：复制 → 在副本上执行写入 → 比对数据块字节 → 原子替换。

        这是所有「写 RAW 本体」路径（批量评星、浏览器改星级、set_metadata 写标题/题注/
        关键字、重置）的唯一入口，保证原文件只有在「只动了元数据」被证实时才会被替换。

        参数:
        file_path (str): 原 RAW 文件路径
        write_copy (Callable[[str], bool]): 对副本路径执行写入，成功返回 True

        返回:
        Optional[str]: None 表示已替换成功；否则是未替换的原因（原文件保持原样）

        The single entry point for every write into a proprietary RAW body
        (batch ratings, browser edits, set_metadata titles/captions/keywords,
        resets): copy, write the copy, compare data-block bytes, then atomically
        replace. Returns None on success, otherwise the reason the original was
        left untouched.
        """
        original_fp = self._read_raw_fingerprint(file_path)
        reason = compare_raw_fingerprints(original_fp, original_fp)
        if reason is not None:
            return reason

        # 在与原文件相同目录创建临时文件，确保 os.replace 是同目录 rename（保留 Birth Time）
        # Temp copy in the same folder so os.replace is a same-directory rename
        tmp_fd, tmp_path = tempfile.mkstemp(suffix=Path(file_path).suffix, dir=os.path.dirname(file_path))
        os.close(tmp_fd)
        try:
            shutil.copy2(file_path, tmp_path)
            if not write_copy(tmp_path):
                return "write failed"
            reason = compare_raw_fingerprints(original_fp, self._read_raw_fingerprint(tmp_path))
            if reason is not None:
                return reason
            os.replace(tmp_path, file_path)
            return None
        except OSError as e:
            return f"copy/replace failed: {e}"
        finally:
            if os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except Exception:
                    pass

    def _raw_body_writable(self, file_path: str) -> bool:
        """
        这个文件是否要（经校验地）写 RAW 本体：专有 RAW + 勾了「同时写入专有 RAW 本体」
        + 主模式不是「写入边车」。

        参数:
        file_path (str): 文件路径

        返回:
        bool: True 表示走 _verified_raw_inplace

        Whether this file's metadata goes into the RAW body (via
        _verified_raw_inplace): a proprietary RAW, the opt-in switch on, and the
        main mode not set to "sidecar".
        """
        return (self._is_sidecar_raw(file_path)
                and self._raw_embed_enabled()
                and self._get_metadata_write_mode() != "sidecar")

    def set_rating_and_pick(
        self,
        file_path: str,
        rating: int,
        pick: int = 0,
        sharpness: float = None,
        nima_score: float = None,
        caption: Optional[str] = None,
    ) -> bool:
        """
        设置照片评分和旗标 (Lightroom标准)

        Args:
            file_path: 文件路径
            rating: 评分 (-1=拒绝, 0=无评分, 1-5=星级)
            pick: 旗标 (-1=排除旗标, 0=无旗标, 1=精选旗标)
            sharpness: 锐度值（可选，写入IPTC:City字段，用于Lightroom排序）
            nima_score: NIMA美学评分（可选，写入IPTC:Province-State字段）
            caption: 评分说明（可选，写入 XMP:Description 即 Lightroom「题注」；
                经 UTF-8 临时文件传入，避免中文乱码）。浏览器手动改星级时用它同步题注。
            # V3.2: 移除 brisque_score 参数

        Returns:
            是否成功
        """
        if not os.path.exists(file_path):
            print(f"❌ File not found: {file_path}")
            return False

        # 用户把元数据写入设为「不写」时一律跳过，返回 True 表示「按配置跳过」
        # 而非失败——与 set_metadata / batch_set_metadata 的约定一致。
        #
        # 这里原本没有这道检查，是唯一一条绕过该设置的写入路径：浏览器里改星级
        # （_on_rating_changed）和标记为无鸟（_run_mark_no_bird）都走它，于是用户
        # 明明关掉了元数据写入，专有 RAW 旁边仍不断冒出 .xmp 边车（2026-09-23 用户
        # 反馈；尼康自家软件并不读 XMP 边车，这些文件对他既无用又碍眼）。
        #
        # Honor the "none" write mode here too. This was the one write path that
        # ignored the setting, so changing a star rating or marking a photo as
        # having no bird kept emitting XMP sidecars for proprietary RAW even
        # after the user had switched metadata writing off.
        if self._get_metadata_write_mode() == "none":
            return True

        # 统一组装成 item，交给与批量写入相同的写入函数：字段开关（#153）、题注的
        # UTF-8 临时文件、ExFAT 安全的原地写都在那里一处处理。此前这里另拼了一套
        # 参数，开关和格式都得在两处同步。
        # Build one item and hand it to the same writers the batch path uses, so
        # field switches (#153), the UTF-8 caption temp file and in-place writes
        # live in one place instead of a second hand-built argument list.
        item = {
            'file': file_path,
            'rating': rating,
            'pick': pick,
            'sharpness': sharpness,
            'nima_score': nima_score,
        }
        if caption is not None:
            item['caption'] = caption

        try:
            # 专有 RAW 强制走 XMP 侧车路由 / proprietary RAW routes to XMP sidecar
            if self._is_sidecar_raw(file_path):
                return self._write_metadata_arw(item)
            return self._write_metadata_subprocess(item, in_place=True)
        except Exception as e:
            print(f"❌ Error setting rating/pick: {e}")
            return False

    def _read_title(self, file_path: str) -> str:
        """
        读取文件现有的 XMP:Title(经常驻读进程);读不到返回空串。

        Read the current XMP:Title via the resident read process, "" if absent.
        """
        if not file_path or not os.path.exists(file_path):
            return ""
        try:
            data = self.read_metadata(file_path, extra_args=['-XMP:Title']) or {}
        except Exception:
            return ""
        return str(data.get('Title') or "").strip()

    def _sidecar_read_target(self, file_path: str) -> str:
        """
        读关键字时该看哪个文件：走侧车的格式看 .xmp，否则看本体。

        Pick the file to read existing keywords from: the sidecar when this
        file is written via sidecar, otherwise the file itself.
        """
        # 与写入端同一条判定：写进本体却仍去侧车读旧关键字，merge-add 会基于一份
        # 过期清单计算，结果是关键字丢失或重复。
        # Mirrors the write-side decision; reading keywords from the wrong file
        # would make the merge-add work off a stale list.
        write_mode = self._get_metadata_write_mode()
        use_sidecar = write_mode == "sidecar" or (
            self._is_sidecar_raw(file_path) and not self._raw_embed_enabled())
        if not use_sidecar:
            return file_path
        sidecar = os.path.splitext(file_path)[0] + '.xmp'
        return sidecar if os.path.exists(sidecar) else file_path

    def update_species_metadata(
        self,
        file_path: str,
        new_title: str,
        old_title: Optional[str] = None,
        write_keywords: bool = False,
    ) -> bool:
        """
        因用户纠正鸟种而更新单个文件的鸟名元数据。

        写入内容与主处理流程保持一致（见 photo_processor 的 title_targets 段）:
        - ``XMP:Title`` 覆盖为新鸟名;
        - ``write_keywords`` 为真时,把 ``XMP-dc:Subject`` 里的旧鸟名**替换**成
          新鸟名(不是 merge-add——纠错必须让错误鸟名消失,否则一张照片同时挂着
          两个鸟种关键字,检索时两边都能搜到,比不写还糟)。

        写入策略沿用 set_metadata：遵守全局 metadata_write_mode(none 跳过、
        sidecar/专有 RAW 走侧车),值一律经 UTF-8 临时文件重定向。

        Update one file's species metadata after a user correction: overwrite
        XMP:Title, and (optionally) REPLACE the stale species keyword in
        XMP-dc:Subject rather than merge-adding it.

        参数 / Parameters:
            file_path (str): 目标文件(已移动到新目录后的路径)。
            new_title (str): 新鸟名 / corrected species name.
            old_title (Optional[str]): 原鸟名,用于从关键字里删除;None 表示不删。
            write_keywords (bool): 是否同步 XMP-dc:Subject 关键字。

        返回 / Returns:
            bool: 全部写入成功(或按配置跳过)为 True。
        """
        if not file_path or not os.path.exists(file_path):
            return False
        new_title = (new_title or "").strip()
        if not new_title:
            return False

        read_target = self._sidecar_read_target(file_path)
        # 调用方给不出旧鸟名时(批量改鸟种里每张的旧名各不相同)，就用文件现有的
        # Title —— 那正是主流程写进去的旧鸟名，比任何猜测都准。必须在覆盖
        # Title **之前**读，否则读到的已经是新名，旧关键字就删不掉了。
        # Fall back to the file's current Title as the old species name; read it
        # BEFORE overwriting, or the stale keyword can no longer be identified.
        if write_keywords and not (old_title or "").strip():
            old_title = self._read_title(read_target)

        # #153 用户关掉「鸟种名（标题）」时不碰 Title；关键字仍按 write_keywords 处理
        # #153 leave Title alone when the title field is off; keywords still follow write_keywords
        ok = True
        if 'title' in self._enabled_fields():
            ok = self.set_metadata(file_path, {'Title': new_title})

        if write_keywords:
            existing = self._read_subject_list(read_target)
            updated = replace_keyword_in_list(existing, old_title, new_title)
            if updated is not None:
                # 整表回写：exiftool 不支持 '+=<file' 追加（2026-07-12 实验
                # 验证），故读-替换-整表赋值；多值由 set_metadata 加 -sep 处理。
                # Whole-list rewrite (exiftool has no '+=<file'); set_metadata
                # adds -sep for the multi-value tag.
                ok = self.set_metadata(
                    file_path, {'XMP-dc:Subject': updated}
                ) and ok
        return ok

    def clear_species_metadata(
        self,
        file_path: str,
        old_title: Optional[str] = None,
        write_keywords: bool = False,
    ) -> bool:
        """
        把鸟名从文件元数据里清掉——照片被标记为「不是鸟」时用。

        与 update_species_metadata 对称：那边是把 Title 换成新鸟名，这边是
        整个清空。误检（比如把鳄鱼认成鸟）没有正确的鸟名可写，留着旧名会让
        Lightroom 和按关键字检索继续把它当成那种鸟。

        - ``XMP:Title`` 置空（exiftool 写空值即清除该标签，已实测）；
        - ``write_keywords`` 为真时，从 ``XMP-dc:Subject`` 里删掉旧鸟名这一
          项，其余关键字保持原样原序。

        replace_keyword_in_list 在新鸟名为空时按设计返回 None（不改动），所以
        这里不能复用它，必须自己做删除。

        Clear the species from a file's metadata when the photo is marked as
        "not a bird". Symmetric to update_species_metadata: Title is emptied
        (an empty exiftool value removes the tag) and the stale species keyword
        is dropped from XMP-dc:Subject, leaving other keywords untouched.
        replace_keyword_in_list cannot be reused: it intentionally no-ops when
        the new keyword is empty.

        参数 / Parameters:
            file_path (str): 目标文件（已移动到新目录后的路径）。
            old_title (Optional[str]): 要删除的旧鸟名；None 时从文件现有
                Title 读取（必须在清空之前读）。
            write_keywords (bool): 是否同步清理 XMP-dc:Subject 关键字。

        返回 / Returns:
            bool: 全部写入成功（或按配置跳过）为 True，失败为 False。
        """
        if not file_path or not os.path.exists(file_path):
            return False

        read_target = self._sidecar_read_target(file_path)
        # 旧鸟名必须在清空 Title **之前**读，否则就再也认不出该删哪个关键字。
        # Read the old name BEFORE clearing Title, or the keyword is unidentifiable.
        if write_keywords and not (old_title or "").strip():
            old_title = self._read_title(read_target)

        # #153 关掉「鸟种名（标题）」时 Title 可能是用户自己写的，不清
        # #153 with the title field off, Title may be the user's own text: keep it
        ok = True
        if 'title' in self._enabled_fields():
            ok = self.set_metadata(file_path, {'Title': ''})

        old = (old_title or "").strip()
        if write_keywords and old:
            existing = self._read_subject_list(read_target)
            updated = [kw for kw in existing if kw != old]
            if len(updated) != len(existing):
                # 整表回写（exiftool 不支持逐项删除的追加语法）；空列表写空值即清空。
                # Whole-list rewrite; an empty value clears the tag.
                ok = self.set_metadata(
                    file_path, {'XMP-dc:Subject': updated or ''}
                ) and ok
        return ok

    def set_metadata(self, file_path: str, tags: Dict[str, str]) -> bool:
        """
        通用单文件元数据写入（V4.5，走 write 常驻进程）。

        供 LR 插件服务器（birdid_server 的 /exif/write-title、/exif/write-caption）
        和 birdid_cli 的 --write-exif 使用；此前两处调用的本方法并不存在（历史
        重构中遗失），会抛 AttributeError 被上层 except 吞掉，功能一直失效。

        写入策略与批量写路径保持一致：
        - 全局 metadata_write_mode == "none" → 跳过写入并返回 True（用户配置意图）；
        - ARW 或全局 sidecar 模式 → 只写 XMP 侧车，不动 RAW 本体；
        - 所有值一律经 UTF-8 临时文件重定向（-TAG<=tmp.txt），满足仓库
          「ExifTool 中文元数据必须走 UTF-8 临时文件」的硬性约定，
          同时避免值中的换行破坏 -@ 参数流；
        - 涉及 IPTC 标签（如 Caption-Abstract）时自动附加
          -charset iptc=utf8 与 -CodedCharacterSet=UTF8，避免中文按
          Latin-1 存储/误读（IPTC IIM 默认字符集陷阱）。

        参数 / Parameters:
            file_path (str): 目标文件路径 / target file path
            tags (Dict[str, str]): 标签名→值，如 {'Title': '黑尾塍鹬 (Black-tailed Godwit)'}。
                标签名可带组前缀（如 'XMP:Title'）；侧车模式下无组前缀自动补 XMP:。

        返回 / Returns:
            bool: 写入成功（或按配置跳过）为 True，失败为 False（不抛异常）。

        Generic single-file metadata write routed to the persistent write
        process. Used by the LR-plugin server endpoints and birdid_cli; this
        method was previously missing (lost in a refactor) so those callers
        always failed with a swallowed AttributeError. Policy matches the
        batch path: honor metadata_write_mode "none", force XMP sidecar for
        ARW / sidecar mode, and write every value via a UTF-8 temp file.
        """
        if not file_path or not os.path.exists(file_path) or not tags:
            return False
        # 同 read_metadata：常驻进程的 cwd 是 exiftool 二进制目录，相对路径
        # 会在此处的 exists 检查通过却在 exiftool 侧解析失败。
        # As in read_metadata: the persistent process runs with the exiftool
        # binary's cwd, so a relative path passes the check above yet fails to
        # resolve on the exiftool side.
        file_path = os.path.abspath(file_path)

        global_mode = self._get_metadata_write_mode()
        if global_mode == "none":
            print(f"[ExifTool] metadata_write_mode=none, 跳过 set_metadata: {os.path.basename(file_path)}")
            return True

        # 专有 RAW 默认只写 XMP 侧车；用户勾了「专有 RAW 也写入文件本体」才写本体
        # （2026-09-23，给尼康这类不读边车的软件留的出口），且必须经
        # _verified_raw_inplace 校验（#165：此前这里直写本体、没有任何校验）。
        # 全局 sidecar 模式下所有格式都走侧车。
        # Proprietary RAW defaults to the sidecar; with the opt-in it goes into
        # the body, always through _verified_raw_inplace (#165: this path used to
        # write the body unverified). Global sidecar mode routes everything to one.
        raw_body = self._raw_body_writable(file_path)
        use_sidecar = global_mode == "sidecar" or (
            self._is_sidecar_raw(file_path) and not raw_body)
        sidecar_path = os.path.splitext(file_path)[0] + '.xmp'

        temp_files: List[str] = []

        def build_args(for_sidecar: bool) -> List[str]:
            """
            按目标（边车 / 文件本体）拼出写入参数，不含目标路径；没有可写的值时返回空列表。
            Build the write arguments for a sidecar or a file body (target path
            not included); empty when there is nothing to write.
            """
            # 侧车只支持 XMP 组：IPTC 题注映射到 XMP:Description，无组前缀的标签补 XMP:
            # Sidecars are XMP-only: map the IPTC caption tag to XMP:Description
            # and add the XMP: group to bare tag names
            sidecar_alias = {'caption-abstract': 'XMP:Description'}
            args: List[str] = []
            writes_iptc = False
            writes_list = False
            for tag, value in tags.items():
                if value is None:
                    continue
                tag_name = str(tag).strip()
                if for_sidecar:
                    tag_name = sidecar_alias.get(tag_name.lower(), tag_name)
                    if ':' not in tag_name:
                        tag_name = f'XMP:{tag_name}'
                elif self._is_iptc_tag(tag_name):
                    writes_iptc = True
                # 列表值 = 多值标签（XMP-dc:Subject 等）：用 ';;' 连接并声明
                # -sep，否则 exiftool 会把整串当成**一个**关键字。
                # A list means a multi-value tag: join with ';;' and declare
                # -sep, or exiftool stores the whole string as ONE keyword.
                if isinstance(value, (list, tuple)):
                    if not value:
                        continue
                    writes_list = True
                    text = ';;'.join(str(v) for v in value)
                else:
                    text = str(value)
                if not text:
                    # 空值 = 删除标签。经临时文件写空内容会在边车里留下空标签
                    # （Lightroom 里多一个空白关键字），必须用 -TAG=
                    # Empty = delete the tag; redirecting an empty file would leave an
                    # empty tag in a sidecar (a blank keyword in Lightroom)
                    args.append(f'-{tag_name}=')
                    continue
                fd, tmp_path = tempfile.mkstemp(suffix='.txt', prefix='sp_tag_')
                with os.fdopen(fd, 'w', encoding='utf-8', newline='') as f:
                    f.write(text)
                temp_files.append(tmp_path)
                args.append(f'-{tag_name}<={tmp_path}')

            if not args:
                return []
            if writes_list:
                args = ['-sep', ';;'] + args
            # IPTC IIM 默认字符集是 Latin-1：写 IPTC 标签必须声明 UTF-8 并写入
            # CodedCharacterSet 标记，否则中文按 Latin-1 存储变 '?'，或存成
            # UTF-8 字节但被第三方软件（LR 等）按 Latin-1 误读（已实测验证）。
            # XMP 原生 UTF-8，无此问题。
            # IPTC IIM defaults to Latin-1: when writing IPTC tags we must both
            # declare UTF-8 and write the CodedCharacterSet marker, otherwise
            # Chinese becomes '?' (or unmarked UTF-8 bytes that third-party
            # readers such as LR decode as Latin-1). Verified empirically.
            # XMP is natively UTF-8 and unaffected.
            if writes_iptc:
                args = ['-charset', 'iptc=utf8', '-CodedCharacterSet=UTF8'] + args
            return args

        def write_sidecar() -> bool:
            """写（或新建）XMP 边车 / write (or create) the XMP sidecar."""
            self._cleanup_sidecar_tmp(sidecar_path)
            sidecar_args = build_args(True)
            if not sidecar_args:
                return False
            if not temp_files and not os.path.exists(sidecar_path):
                return True  # 只删标签而边车还没有 / only deletions, and no sidecar yet
            ok = self._send_to_process(
                sidecar_args + ['-overwrite_original_in_place', sidecar_path], timeout=30)
            if ok:
                # set_metadata 自己拼参数直调 _send_to_process，不经过底层 writer，
                # 因此这里必须显式失效读取缓存，否则改完 Title 仍读到旧值。
                # set_metadata builds args and calls _send_to_process directly,
                # bypassing the low-level writers, so invalidate the read cache here.
                self._notify_metadata_cache_invalidator([file_path])
            return ok

        try:
            if use_sidecar:
                return write_sidecar()

            body_args = build_args(False)
            if not body_args:
                return False

            if not raw_body:
                # JPEG / HEIF / DNG 等：直接写本体（与其余写入路径一致，ExFAT 安全、保留 inode）
                # JPEG / HEIF / DNG: write the body directly (ExFAT-safe, keeps the inode)
                ok = self._send_to_process(
                    body_args + ['-overwrite_original_in_place', file_path], timeout=30)
                if ok:
                    # 同上：直调 _send_to_process，需显式失效读取缓存
                    # Same as above: direct _send_to_process call, invalidate explicitly
                    self._notify_metadata_cache_invalidator([file_path])
                return ok

            reason = self._verified_raw_inplace(
                file_path,
                lambda tmp: self._send_to_process(
                    body_args + ['-overwrite_original_in_place', tmp], timeout=30))
            if reason is not None:
                self._record_raw_embed_fallback(file_path, reason)
                return write_sidecar()
            # 已有边车同步更新（不新建），理由同 _write_metadata_arw
            # Keep an existing sidecar in step (never create one), as in _write_metadata_arw
            if os.path.exists(sidecar_path):
                write_sidecar()
            # 本体已写成功：失效读取缓存（与上面两条直调路径保持一致）
            # The body was written: invalidate the read cache, as on the two paths above
            self._notify_metadata_cache_invalidator([file_path])
            return True
        except Exception as e:
            print(f"❌ set_metadata error [{os.path.basename(file_path)}]: {e}")
            return False
        finally:
            for tmp_path in temp_files:
                try:
                    if os.path.exists(tmp_path):
                        os.remove(tmp_path)
                except Exception:
                    pass

    @staticmethod
    def _collect_batch_results(read_until_ready: Callable[..., bytes], num_executes: int,
                               idle_timeout: float) -> Tuple[int, int, bool]:
        """
        逐个读取批量写入的 {ready} 结果；每一张都要在 idle_timeout 秒内写完才算还在进展。

        此前用整批总时长（张数 × 5 秒，64 张即 320 秒）：ExifTool 一直无响应的机器上每批都
        等满 5 分多钟；而慢但在进展的机器（大文件、网络盘）反倒可能被总时长误判超时。
        改为空闲超时：慢不算卡，真卡 idle_timeout 秒内就发现。

        参数:
        read_until_ready: 读到下一个 {ready} 为止的函数，超时抛 TimeoutError
        num_executes (int): 本批 -execute 数（文件数）
        idle_timeout (float): 两个结果之间最多等多少秒

        返回:
        tuple: (出错张数, 已完成张数, 是否超时)

        Read one {ready} per file; each must arrive within idle_timeout seconds.
        Returns (errors, completed, timed_out). Replaces the old whole-batch
        budget, which waited 320 s per stuck batch yet could misjudge a slow
        but progressing machine.
        """
        errors = 0
        for done in range(num_executes):
            try:
                output = read_until_ready(timeout=idle_timeout)
            except TimeoutError:
                return errors, done, True
            decoded = output.decode('utf-8', errors='replace')
            if "Error" in decoded and "Warning" not in decoded:
                errors += 1
        return errors, num_executes, False

    def batch_set_metadata(
        self,
        files_metadata: List[Dict[str, Any]]
    ) -> Dict[str, int]:
        """
        批量设置元数据（使用-execute分隔符，支持不同文件不同参数）

        Args:
            files_metadata: 文件元数据列表
                [
                    {'file': 'path1.NEF', 'rating': 3, 'pick': 1, 'sharpness': 95.3, 'nima_score': 7.5, 'label': 'Green', 'focus_status': '精准'},
                    {'file': 'path2.NEF', 'rating': 2, 'pick': 0, 'sharpness': 78.5, 'nima_score': 6.8, 'focus_status': '偏移'},
                    {'file': 'path3.NEF', 'rating': -1, 'pick': -1, 'sharpness': 45.2, 'nima_score': 5.2},
                ]
                # V3.4: 添加 label 参数（颜色标签，如 'Green' 用于飞鸟）
                # V3.9: 添加 focus_status 参数（对焦状态）

        Returns:
            统计结果 {'success': 成功数, 'failed': 失败数}
        """
        stats = {'success': 0, 'failed': 0}

        # 全局写入模式检查
        global_mode = self._get_metadata_write_mode()
        if global_mode == "none":
            print("[ExifTool] metadata_write_mode=none, 跳过所有元数据写入")
            return stats

        # #153 先按字段开关过滤；过滤后没有可写内容的条目是「按配置跳过」，计为成功、
        # 不交给 exiftool（空命令会报 nothing to do，被误计为失败）。
        # #153 apply the field switches first; items left with nothing to write
        # are configured skips, counted as success and never sent to exiftool
        # (an empty command fails with "nothing to do").
        enabled = self._enabled_fields()
        filtered = [filter_item(it, enabled) for it in files_metadata]
        files_metadata = [it for it in filtered if has_payload(it)]
        stats['success'] += len(filtered) - len(files_metadata)
        if not files_metadata:
            return stats

        # 写入前要看的内容整批读一次；读不成就由下面逐张读，结果一样只是慢
        # Read what the writes need in one go; on failure each write reads its own
        self.prefetch_write_reads(
            it['file'] for it in files_metadata
            if it.get('file') and (it.get('keywords') or any(it.get(k) is not None for k in SCORE_ITEM_KEYS)))

        if global_mode == "sidecar":
            from tools.i18n import t as _t
            print(_t("logs.exif_sidecar_mode", count=len(files_metadata)))
            for item in files_metadata:
                if self._write_metadata_xmp_sidecar(item):
                    stats['success'] += 1
                else:
                    stats['failed'] += 1
            return stats

        caption_temp_files: List[str] = []  # 用于写入 caption/title 的临时 UTF-8 文件，执行后删除
        num_with_caption = sum(1 for it in files_metadata if it.get('caption'))

        # 前置日志：批量写入前先给出反馈，避免大批量时看起来像卡住
        print(
            f"[ExifTool] preparing batch_set_metadata: {len(files_metadata)} 条, "
            f"其中 {num_with_caption} 条带 caption"
        )

        # V4.0.3: 预先清理可能存在的残留 _exiftool_tmp 文件，防止 ExifTool 报错
        # "Error: Temporary file already exists"
        files_to_process = [item['file'] for item in files_metadata]
        self.cleanup_temp_files(files_to_process)

        # 诊断：本次调用有多少条带 caption（若无则不会出现 [ExifTool Caption] 详细日志）
        print(f"[ExifTool] batch_set_metadata: {len(files_metadata)} 条, 其中 {num_with_caption} 条带 caption")

        # 专有 RAW 逐条走侧车写入；其余（JPG/DNG/HEIF）走常驻进程批量写本体
        # Proprietary RAW items go to per-item sidecar writes; the rest
        # (JPG/DNG/HEIF) use the persistent-process embedded batch path.
        arw_items = [it for it in files_metadata if self._is_sidecar_raw(it.get('file', ''))]
        other_items = [it for it in files_metadata if it not in arw_items]
        # 本体批量写入在这里判断地点（专有 RAW 与边车模式在各自写入函数里判断）；
        # 去掉分数后什么都不剩的条目按「跳过」计成功，不交给 exiftool
        # The body batch decides here (RAW and sidecar writers decide themselves);
        # items left empty after dropping scores count as skipped successes
        other_items = [self._drop_scores_if_located(it) for it in other_items]
        emptied = [it for it in other_items if not has_payload(it)]
        if emptied:
            stats['success'] += len(emptied)
            other_items = [it for it in other_items if has_payload(it)]

        for item in arw_items:
            if not os.path.exists(item.get('file', '')):
                stats['failed'] += 1
                continue
            if self._write_metadata_arw(item):
                stats['success'] += 1
            else:
                stats['failed'] += 1

        # V4.0.5: 非 ARW 使用常驻进程处理提升速度
        # 构建参数列表 (每行一个参数)
        args_list = []
        other_missing = 0
        
        for item in other_items:
            file_path = item['file']
            if not os.path.exists(file_path) or has_line_break(file_path):
                other_missing += 1
                continue
                
            # Rating
            if item.get('rating') is not None:
                args_list.append(f'-Rating={item["rating"]}')
            
            # Pick
            if item.get('pick') is not None:
                args_list.extend(pick_flag_args(item["pick"]))
            
            # Sharpness -> XMP:City
            if item.get('sharpness') is not None:
                args_list.append(f'-XMP:City={item["sharpness"]:06.2f}')
                
            # NIMA -> XMP:State
            if item.get('nima_score') is not None:
                args_list.append(f'-XMP:State={item["nima_score"]:05.2f}')
            
            # Label
            if item.get('label') is not None:
                args_list.append(f'-XMP:Label={item["label"]}')
                
            # Focus Status -> XMP:Country
            if item.get('focus_status') is not None:
                args_list.append(f'-XMP:Country={item["focus_status"]}')

            # V4.2.7: IUCN 红色名录等级。借用 XMP-iptcCore:IntellectualGenre（同上，
            # 与 _write_metadata_subprocess/_write_metadata_xmp_sidecar 保持一致）。
            # 补丁说明：本内联批量路径（默认 embedded 模式下非 ARW 文件的实际写入路径）
            # 此前遗漏了 iucn/gbif/aesthetic 三个字段，导致这些值从未写入默认模式下
            # 大多数照片（非 ARW）的 XMP，现补齐与另外两处写入路径一致。
            # V4.2.7: IUCN Red List category in XMP-iptcCore:IntellectualGenre —
            # kept consistent with _write_metadata_subprocess/_write_metadata_xmp_sidecar.
            # Patch note: this inlined batch path (the actual write path for non-ARW
            # files under the default "embedded" mode) previously omitted the
            # iucn/gbif/aesthetic fields entirely, so they never reached XMP for most
            # photos; now aligned with the other two write paths.
            if item.get('iucn_category'):
                args_list.append(f'-XMP-iptcCore:IntellectualGenre={item["iucn_category"]}')
            # V4.2.7: GBIF 全球罕见度 0-100 -> XMP-iptcExt:Event
            # V4.2.7: GBIF global rarity 0-100 -> XMP-iptcExt:Event
            if item.get('gbif_rarity_100') is not None:
                args_list.append(f'-XMP-iptcExt:Event={item["gbif_rarity_100"]:.2f}')
            # iRateBird 鸟种颜值 0-100 -> XMP-iptcExt:AdditionalModelInformation
            # iRateBird species beauty 0-100 -> XMP-iptcExt:AdditionalModelInformation
            if item.get('aesthetic_index') is not None:
                args_list.append(f'-XMP-iptcExt:AdditionalModelInformation={item["aesthetic_index"]:.2f}')

            # 鸟名关键字(merge-add,Paul P1-1) / species keywords (merge-add)
            args_list.extend(self._keywords_args(item, file_path, caption_temp_files))

            # Title（使用临时 UTF-8 文件，与 Caption 保持一致，避免非 ASCII 编码风险）
            if item.get('title') is not None:
                try:
                    fd, tmp_path = tempfile.mkstemp(suffix='.txt', prefix='sp_title_')
                    with os.fdopen(fd, 'w', encoding='utf-8', newline='') as f:
                        f.write(item['title'])
                    caption_temp_files.append(tmp_path)
                    args_list.append(f'-XMP:Title<={tmp_path}')
                except Exception as e:
                    print(f"⚠️ Title temp file failed: {e}, fallback to inline")
                    args_list.append(inline_text_arg('XMP:Title', item['title']))
                
            # Caption (使用临时 UTF-8 文件，避免换行破坏 -@ 参数流)
            caption = item.get('caption')
            if caption is not None:
                try:
                    fd, tmp_path = tempfile.mkstemp(suffix='.txt', prefix='sp_caption_')
                    with os.fdopen(fd, 'w', encoding='utf-8', newline='') as f:
                        f.write(caption)
                    caption_temp_files.append(tmp_path)
                    args_list.append(f'-XMP:Description<={tmp_path}')
                except Exception as e:
                    print(f"⚠️ Caption temp file failed: {e}, fallback to inline")
                    args_list.append(inline_text_arg('XMP:Description', caption))

            # 文件路径
            args_list.append(file_path)
            
            # 每个文件执行一次 (相当于 -execute)
            args_list.append('-execute')
        
        stats['failed'] += other_missing

        if not args_list:
            return stats

        # 从列表末尾移除多余的 -execute (因为 _send_to_process 会自动添加最后的 -execute)
        # 不，_send_to_process 添加的是针对这一批次指令的结束符
        # ExifTool -stay_open 模式下，每个 -execute 对应一次处理
        # 我们可以把这一大批指令一次性发过去
        
        # 修正：我们需要把 args_list 连接起来，最后再由 _send_to_process 发送
        # 但是 _send_to_process 目前设计是发一次 -execute
        
        # 让我们修改一下策略：
        # ExifTool 文档说：Send a series of commands ... terminated by -execute
        # 如果我们发送多个文件操作，每个后面跟 -execute，exiftool 会依次处理
        # 最后我们需要等待所有处理完成。
        
        # 简化策略验证：每个文件操作都单独送入 _send_to_process 太慢了吗？
        # 不，还是批量送入比较好。
        
        # 让我们把 _send_to_process 改名为 _send_raw_command 更贴切
        
        num_executes = 0
        total_timeout = 30.0
        # V4.5: 批量写只占用 write 进程；read 进程保持空闲，主流程的
        # 对焦点/ISO/GPS 读取不再被整批写入持锁阻塞。
        # V4.5: The batch only occupies the write process; the read process
        # stays free so focus/ISO/GPS reads are no longer blocked for the
        # whole batch duration.
        wp = self._write_proc
        try:
            with wp.lock:
                wp.start()
                if not wp.process:
                    raise Exception("Process not started")

                cmd_str = '\n'.join(args_list) + '\n' # 注意这里不加 -execute，因为 args_list 里已经包含了 N 个 -execute

                # 写入大量数据
                wp.process.stdin.write(cmd_str.encode('utf-8'))
                wp.process.stdin.flush()

                # 读取输出：我们需要读取 N 次 {ready}
                num_executes = args_list.count('-execute')
                total_timeout = BATCH_IDLE_TIMEOUT
                error_count, done_count, timed_out = self._collect_batch_results(
                    wp.read_until_ready, num_executes, BATCH_IDLE_TIMEOUT)
                stats['success'] += done_count - error_count
                stats['failed'] += error_count + (num_executes - done_count)
                if timed_out:
                    # 卡住的进程停掉，下一批重新拉起 / stop the stuck process; next batch restarts it
                    stats['timed_out'] = True
                    raise TimeoutError(f"no file finished within {BATCH_IDLE_TIMEOUT}s")

        except TimeoutError:
            print(f"❌ Batch ExifTool timeout (no progress for {total_timeout}s)")
            wp.stop()
        except Exception as e:
            print(f"❌ Batch persistent error: {e}")
            wp.stop()
            stats['failed'] += num_executes
        finally:
            for tmp_path in caption_temp_files:
                try:
                    if os.path.exists(tmp_path):
                        os.remove(tmp_path)
                except Exception as e:
                    print(f"⚠️ Caption temp file cleanup failed: {tmp_path} - {e}")

        # RAF/ORF 补侧车已冗余：专有 RAW（含 RAF/ORF）现统一走侧车路由，
        # 上面的 arw_items 分支已写过侧车，再调用会重复写同一批文件。
        # The RAF/ORF sidecar backfill is now redundant: proprietary RAW
        # (incl. RAF/ORF) routes through the sidecar branch above, so calling
        # _create_xmp_sidecars_for_raf here would double-write those files.

        # 批量写结束后一次性失效这批文件的 EXIF 读取缓存：失效幂等，不必精确筛出
        # 成功项；sidecar 分支由 _write_metadata_xmp_sidecar 逐条通知，这里再兜一次。
        # Invalidate the EXIF read cache for the whole batch once it is written;
        # invalidation is idempotent, so exact successes need not be filtered out.
        self._notify_metadata_cache_invalidator([it.get('file') for it in files_metadata])

        return stats
        
    def cleanup_temp_files(self, file_paths: List[str]):
        """
        清理由于 ExifTool 异常退出可能残留的 _exiftool_tmp 文件
        只有当原文件存在且大小时才删除临时文件
        """
        for path in file_paths:
            tmp_path = f"{path}_exiftool_tmp"
            if os.path.exists(tmp_path):
                # 只有当原文件存在时才删除临时文件
                if os.path.exists(path):
                    try:
                        os.remove(tmp_path)
                        print(f"🧹 Cleaned up residual temp file: {tmp_path}")
                    except OSError as e:
                        print(f"⚠️ Failed to clean temp file: {tmp_path} - {e}")
                else:
                    print(f"⚠️ Original file missing, keeping temp file: {tmp_path}")
    
    def _create_xmp_sidecars_for_raf(self, files_metadata: List[Dict[str, Any]]):
        """
        V3.9.2: 为 RAF/ORF 等需要侧车文件的格式创建 XMP 文件
        
        Lightroom 可以读取嵌入在大多数 RAW 格式中的 XMP，
        但 Fujifilm RAF 需要单独的 .xmp 侧车文件
        """
        needs_sidecar_extensions = {'.raf', '.orf'}  # Fujifilm, Olympus
        
        for item in files_metadata:
            file_path = item.get('file', '')
            if not file_path:
                continue
            
            ext = os.path.splitext(file_path)[1].lower()
            if ext not in needs_sidecar_extensions:
                continue
            
            # 构建 XMP 侧车文件路径
            xmp_path = os.path.splitext(file_path)[0] + '.xmp'
            
            try:
                # 使用常驻进程从 RAW 文件提取 XMP 到侧车文件 (V4.0.6: 使用常驻进程)
                args = [
                    '-o', xmp_path,
                    '-TagsFromFile', file_path,
                    '-XMP:all<XMP:all'
                ]
                self._send_to_process(args, timeout=30)
            except Exception:
                pass  # 侧车文件创建失败不影响主流程

    def read_metadata(self, file_path: str, extra_args: List[str] = None) -> Optional[Dict]:
        """
        读取文件的元数据 (V4.0.7: 使用常驻进程，支持 extra_args)

        路径必须转成绝对路径后再交给常驻进程：该进程的 cwd 被设为 exiftool
        二进制所在目录（Windows 需在此找 DLL，见 __init__ 中 _exiftool_cwd），
        与 Python 进程的 cwd 不同。相对路径会在 os.path.exists 这一关通过
        （用 Python 的 cwd 判断），却在 exiftool 侧找不到文件而静默返回空 —
        CLI 传相对目录时曾因此让整条 GPS/地理过滤链路失效。

        The path must be absolute before reaching the persistent process: its
        cwd is the exiftool binary's directory (needed on Windows to locate the
        DLLs — see _exiftool_cwd in __init__), which differs from the Python
        process cwd. A relative path passes the os.path.exists check here (which
        uses Python's cwd) but silently resolves to nothing on the exiftool
        side — this once disabled the whole GPS / geo-filter chain whenever the
        CLI was given a relative directory.
        """
        if not os.path.exists(file_path):
            return None
        file_path = os.path.abspath(file_path)

        # 如果没有指定额外的参数，则默认读取几个常用评分标签
        if extra_args is None:
            args = [
                '-Rating',
                '-XMP:Pick',
                '-XMP:Label',
                '-IPTC:City',
                '-IPTC:Country-PrimaryLocationName',
                '-IPTC:Province-State',
                '-json',
                file_path
            ]
        else:
            args = ['-json'] + extra_args + [file_path]

        try:
            data = parse_exiftool_json(self._send_command(args, timeout=15))
            return data[0] if data else None

        except Exception as e:
            # print(f"❌ Read metadata failed: {e}")
            return None

    def extract_binary(self, file_path: str, tag: str) -> Optional[bytes]:
        """
        利用常驻进程提取二进制数据 (V4.0.7)
        例如: tag='-JpgFromRaw' 或 tag='-PreviewImage'
        """
        if not os.path.exists(file_path):
            return None

        # 需要 -b 模式，且提取二进制时不带 JSON/execute 等混淆
        # 注意：_send_command 会自动追加 -execute，这在 -b 模式下可能导致输出混乱
        # 但 exiftool 持久模式必须靠 -execute 分隔。
        # ExifTool -b 模式下，-execute 会输出 "{ready}\n" 字符串，这可以被 _read_until_ready 正确处理
        args = ['-b', tag, file_path]
        try:
            # _send_command 返回的是直到 {ready} 的原始字节
            raw_output = self._send_command(args, timeout=20)
            if not raw_output:
                return None
            
            # 二进制模式下，输出末尾会多出 "\n{ready}\n" (由 _send_command/exiftool 产生)
            # 我们需要移除这个尾巴。
            ready_marker = b"\n{ready}\n"
            if raw_output.endswith(ready_marker):
                return raw_output[:-len(ready_marker)]
            
            # 有时可能只有 {ready} 没有前置换行
            ready_marker_short = b"{ready}\n"
            if raw_output.endswith(ready_marker_short):
                return raw_output[:-len(ready_marker_short)]
                
            return raw_output
        except Exception as e:
            print(f"❌ Error extracting binary: {e}")
            return None

    def copy_exif(self, src_path: str, dst_path: str) -> bool:
        """
        用 -TagsFromFile 把 src 的 EXIF 复制到 dst(裁剪导出用)。
        跳过会与裁剪结果冲突的尺寸/方向标签,避免导出图被错误旋转或标错尺寸。

        Copy EXIF from src onto dst via -TagsFromFile (for crop export); skip
        orientation/size tags that would conflict with the cropped output.

        参数 / Parameters:
            src_path (str): 原图路径。
            dst_path (str): 导出图路径(将被写入 EXIF)。

        返回 / Returns:
            bool: 成功为 True,失败为 False(不抛异常)。
        """
        import subprocess
        if not (os.path.exists(src_path) and os.path.exists(dst_path)):
            return False
        try:
            subprocess.run(
                [self.exiftool_path, "-overwrite_original", "-TagsFromFile", src_path,
                 "-all:all", "-x", "Orientation", "-x", "ImageWidth", "-x", "ImageHeight",
                 dst_path],
                check=True, capture_output=True, cwd=self._exiftool_cwd,
                timeout=60,   # 单文件全标签复制；大 RAW 也远够用
            )
            return True
        except Exception as e:
            print(f"⚠️ copy_exif failed: {e}")
            return False

    def reset_metadata(self, file_path: str) -> bool:
        """重置照片的评分和旗标 (V4.0.6: 使用常驻进程)"""
        if not os.path.exists(file_path):
            print(f"❌ File not found: {file_path}")
            return False

        # 专有 RAW 清 XMP 侧车；勾了「同时写入专有 RAW 本体」时本体也要清（#165）
        # Proprietary RAW: clear the sidecar, and the body too when it is written (#165)
        if self._is_sidecar_raw(file_path):
            ok = self._reset_xmp_sidecar(file_path)
            if self._raw_body_writable(file_path):
                ok = self._reset_raw_body(file_path) and ok
            return ok

        # 删除Rating、Pick、City、Country和Province-State字段；#153 只清开着的字段
        # Clear rating/flag/location-borrowed fields; #153 enabled fields only
        clear_args = self._filter_reset_args([
            '-Rating=',
            *PICK_FLAG_CLEAR_ARGS,
            '-XMP:Label=',
            '-XMP:City=',
            '-XMP:State=',
            '-XMP:Country=',
            '-XMP:Title=',
            '-IPTC:City=',
            '-IPTC:Country-PrimaryLocationName=',
            '-IPTC:Province-State=',
        ])
        clear_args = self._drop_location_reset_args(clear_args, file_path)
        if not clear_args:
            return True
        args = [
            *clear_args,
            '-overwrite_original_in_place',
            file_path
        ]

        try:
            success = self._send_to_process(args, timeout=30)
            if success:
                self._notify_metadata_cache_invalidator([file_path])
                filename = os.path.basename(file_path)
                # print(f"✅ EXIF reset: {filename}")
            return success
        except Exception as e:
            print(f"❌ ExifTool error: {e}")
            return False

    def batch_reset_metadata(
        self,
        file_paths: List[str],
        batch_size: int = 50,
        log_callback=None,
        i18n=None,
        preserve_species: bool = False,
    ) -> Dict[str, int]:
        """
        批量重置元数据（强制清除所有EXIF评分字段）

        Args:
            file_paths: 文件路径列表
            batch_size: 每批处理的文件数量（默认50，避免命令行过长）
            log_callback: 日志回调函数（可选，用于UI显示）
            i18n: I18n instance for internationalization (optional)

        Returns:
            统计结果 {'success': 成功数, 'failed': 失败数}
        """
        # 没传 i18n 时取当前界面语言；此前退回写死的中英文，或把键名原样显示出来
        # Fall back to the UI language (previously hard-coded text or raw keys)
        if i18n is None:
            from tools.i18n import get_i18n
            i18n = get_i18n()
        def log(msg):
            """统一日志输出"""
            if log_callback:
                log_callback(msg)
            else:
                print(msg)

        stats = {'success': 0, 'failed': 0}
        total = len(file_paths)

        log(i18n.t("logs.batch_reset_start", total=total))

        # 分批处理
        for batch_start in range(0, total, batch_size):
            batch_end = min(batch_start + batch_size, total)
            batch_files = file_paths[batch_start:batch_end]

            # 过滤不存在的文件，以及文件名带换行、不能安全交给常驻进程的
            # Drop missing files and names with line breaks (unsafe for the resident process)
            valid_files = [f for f in batch_files if os.path.exists(f) and not has_line_break(f)]
            stats['failed'] += len(batch_files) - len(valid_files)

            if not valid_files:
                continue

            # V4.0.3: 预先清理可能存在的残留 _exiftool_tmp 文件
            self.cleanup_temp_files(valid_files)

            # 专有 RAW 清 XMP 侧车；勾了「同时写入专有 RAW 本体」时本体也要清（#165）
            # Proprietary RAW: clear the sidecar, and the body too when it is written (#165)
            arw_files = [f for f in valid_files if self._is_sidecar_raw(f)]
            if arw_files:
                for f in arw_files:
                    ok = self._reset_xmp_sidecar(f, preserve_species=preserve_species)
                    if self._raw_body_writable(f):
                        ok = self._reset_raw_body(f, preserve_species=preserve_species) and ok
                    if ok:
                        stats['success'] += 1
                    else:
                        stats['failed'] += 1
                valid_files = [f for f in valid_files if f not in arw_files]
                if not valid_files:
                    continue

            # 构建单次批量 execute：所有文件共用一个 -execute，避免 N 次往返。
            # 标志位列出一次，所有文件路径追加在后，最后跟 -execute。
            # -overwrite_original_in_place 已在 _start_process 的 -common_args 中；
            # 此处不重复，减少参数量。
            # Build a single -execute for all files to avoid N round-trips.
            # Flags are listed once; all file paths follow; one -execute at the end.
            # #153 只清开着的字段；全部关掉时这批不用动，直接算成功
            # #153 clear enabled fields only; with all off, the batch is a no-op
            base_body_args = [
                a for a in self._BODY_RESET_ARGS
                if not (preserve_species and a == '-XMP:Title=')
            ]
            batch_args = self._filter_reset_args(base_body_args)
            if not batch_args:
                stats['success'] += len(valid_files)
                continue
            # 已有真实地名的照片单独一组，用去掉城市/省份/国家的清除参数（一批共用一套参数，
            # 不能逐张区分）；没有地点项时不读文件，整批一组
            # Photos with a real place name form their own group with the location
            # items removed (one argument set is shared per execute); with no
            # location item nothing is read and the batch stays whole.
            by_args: Dict[Tuple[str, ...], List[str]] = {}
            for f in valid_files:
                by_args.setdefault(tuple(self._drop_location_reset_args(batch_args, f)), []).append(f)
            groups = [(list(a), fs) for a, fs in by_args.items()]
            kept = sum(len(fs) for a, fs in by_args.items() if len(a) < len(batch_args))
            if kept:
                log(i18n.t("logs.location_reset_kept", count=kept))
            for group_args, group_files in groups:
                if not group_files:
                    continue
                if not group_args:
                    stats['success'] += len(group_files)
                    continue
                group_cmd = [*group_args, *group_files, '-execute']

                try:
                    # V4.5: 批量重置走 write 进程，与批量写入同一路由
                    # V4.5: Batch reset uses the write process, same route as batch writes
                    wp = self._write_proc
                    with wp.lock:
                        wp.start()
                        if not wp.process:
                            raise RuntimeError("Process not started")

                        cmd_str = '\n'.join(group_cmd) + '\n'
                        wp.process.stdin.write(cmd_str.encode('utf-8'))
                        wp.process.stdin.flush()

                        # 单次 -execute，读一次 {ready} / Single -execute, one {ready} read.
                        output = wp.read_until_ready(timeout=60)
                        decoded = output.decode('utf-8', errors='replace')

                    # 锁已释放，再做日志和统计，不阻塞其他 ExifTool 调用。
                    # Lock released; compute stats and log without holding it.
                    import re as _re
                    m = _re.search(r'(\d+)\s+image files?\s+updated', decoded)
                    updated_count = int(m.group(1)) if m else 0
                    error_lines = [
                        ln for ln in decoded.splitlines()
                        if 'Error' in ln and 'Warning' not in ln and ln.strip()
                    ]
                    error_count = len(error_lines)
                    # 未能解析更新数（文件本已无元数据可清除）时按全成功算。
                    # If updated count cannot be parsed, treat all files as success.
                    batch_success = updated_count if (updated_count > 0 or error_count > 0) else len(group_files)

                    stats['success'] += batch_success
                    stats['failed'] += error_count

                    log(i18n.t("logs.batch_progress", start=batch_start+1, end=batch_end, success=batch_success, skipped=0))

                except Exception as e:
                    stats['failed'] += len(group_files)
                    self._write_proc.stop()
                    log(f"  ❌ {i18n.t('logs.batch_error', start=batch_start+1, end=batch_end, error=str(e))}")

        # V4.0.3: 清理潜在残留的临时文件
        self.cleanup_temp_files(file_paths)

        log(f"\n{i18n.t('logs.batch_complete', success=stats['success'], skipped=0, failed=stats['failed'])}")
        # 重置完成后一次性失效这批文件的 EXIF 读取缓存（幂等）/ idempotent batch invalidation
        self._notify_metadata_cache_invalidator(file_paths)
        return stats

    def restore_files_from_manifest(self, dir_path: str, log_callback=None, i18n=None) -> Dict[str, int]:
        """
        V3.3: 根据 manifest 将文件恢复到原始位置
        V3.3.1: 增强版 - 也处理不在 manifest 中的文件
        V4.0: 支持多层目录恢复（鸟种子目录、连拍子目录）
        
        Args:
            dir_path: str, 原始目录路径
            log_callback: callable, 日志回调函数
            i18n: I18n instance for internationalization (optional)
        
        Returns:
            dict: {'restored': int, 'failed': int, 'not_found': int}
        """
        # 没传 i18n 时取当前界面语言；此前退回写死的中英文，或把键名原样显示出来
        # Fall back to the UI language (previously hard-coded text or raw keys)
        if i18n is None:
            from tools.i18n import get_i18n
            i18n = get_i18n()
        import json
        import shutil
        
        def log(msg):
            if log_callback:
                log_callback(msg)
            else:
                print(msg)
        
        def t(key, **kwargs):
            """Get translation or fallback to key"""
            if i18n:
                return i18n.t(key, **kwargs)
            return key  # Fallback
        
        stats = {'restored': 0, 'failed': 0, 'not_found': 0}
        manifest_path = os.path.join(dir_path, ".superpicky_manifest.json")
        folders_to_check = set()
        missing: Set[str] = set()  # 不在清单所记位置的文件 / files not where the manifest says
        
        # 第一步：从 manifest 恢复文件（如果存在）
        if os.path.exists(manifest_path):
            try:
                with open(manifest_path, 'r', encoding='utf-8') as f:
                    manifest = json.load(f)
                
                files = manifest.get('files', [])
                if files:
                    log(t("logs.manifest_restoring", count=len(files)))
                    
                    for file_info in files:
                        filename = file_info['filename']
                        folder = file_info['folder']

                        # 跳过 macOS AppleDouble 元数据文件（._xxx），由系统自动管理
                        if filename.startswith('._'):
                            continue

                        src_path = os.path.join(dir_path, folder, filename)
                        dst_path = os.path.join(dir_path, filename)

                        # V4.0: 记录所有涉及的目录（包括多层）
                        folders_to_check.add(os.path.join(dir_path, folder))
                        # 添加父目录（如 3星_优选/红嘴蓝鹊 → 也需要检查 3星_优选）
                        parts = folder.split(os.sep)
                        if len(parts) > 1:
                            folders_to_check.add(os.path.join(dir_path, parts[0]))

                        if not os.path.exists(src_path):
                            missing.add(filename)
                            continue

                        # 只恢复照片目录里的真实文件：符号链接、解析后在目录外的一律不动
                        # Only real files inside the photo folder; never symlinks or
                        # paths that resolve outside it
                        if os.path.islink(src_path) or not _path_inside(src_path, dir_path):
                            stats['not_found'] += 1
                            continue

                        if os.path.exists(dst_path):
                            stats['failed'] += 1
                            log(t("logs.restore_skipped_exists", filename=filename))
                            continue
                        
                        try:
                            shutil.move(src_path, dst_path)
                            stats['restored'] += 1
                        except Exception as e:
                            stats['failed'] += 1
                            log(t("logs.restore_failed", filename=filename, error=e))
                
                # V4.0: 删除临时转换的 JPEG 文件
                temp_jpegs = manifest.get('temp_jpegs', [])
                if temp_jpegs:
                    log(t("logs.temp_jpeg_cleanup", count=len(temp_jpegs)))
                    deleted_temp = 0
                    abs_dir_path = os.path.abspath(dir_path)
                    for jpeg_filename in temp_jpegs:
                        if not isinstance(jpeg_filename, str):
                            continue

                        normalized_name = os.path.normpath(jpeg_filename)
                        if (
                            os.path.isabs(normalized_name)
                            or os.path.splitdrive(normalized_name)[0]
                            or normalized_name == '..'
                            or normalized_name.startswith(f'..{os.sep}')
                        ):
                            log(t("logs.temp_jpeg_delete_failed", filename=jpeg_filename, error="invalid_path"))
                            continue
                        # 临时 JPEG 可能在根目录或子目录中
                        # jpeg_path = os.path.join(dir_path, jpeg_filename)
                        jpeg_path = os.path.abspath(os.path.join(abs_dir_path, normalized_name))
                        if os.path.commonpath([abs_dir_path, jpeg_path]) != abs_dir_path:
                            log(t("logs.temp_jpeg_delete_failed", filename=jpeg_filename, error="invalid_path"))
                            continue
                        
                        if os.path.exists(jpeg_path):
                            try:
                                os.remove(jpeg_path)
                                deleted_temp += 1
                            except Exception as e:
                                log(t("logs.temp_jpeg_delete_failed", filename=jpeg_filename, error=e))
                    if deleted_temp > 0:
                        log(t("logs.temp_jpeg_deleted", count=deleted_temp))
                
                # 删除 manifest 文件
                try:
                    os.remove(manifest_path)
                    log(t("logs.manifest_deleted"))
                except Exception as e:
                    log(t("logs.manifest_delete_failed", error=e))
                    
            except Exception as e:
                log(t("logs.manifest_read_failed", error=e))
        else:
            log(t("logs.manifest_not_found"))
        
        # 第二步：递归扫描评分子目录，恢复任何剩余文件（V4.0: 支持多层）
        log(t("logs.scan_subdirs"))
        
        # V3.3: 添加旧版目录到扫描列表（兼容旧版本）
        legacy_folders = ["2星_良好_锐度", "2星_良好_美学"]
        # 三种界面语言建的评分目录都要扫（此前只扫简体，英文/繁体目录里的残留不会复原）
        # Scan rating folders of all UI languages (previously Simplified only).
        all_folders = sorted(ALL_RATING_FOLDER_NAMES) + legacy_folders
        
        # 函数内导入：find_bird_util 会导入本模块 / imported here: that module imports this one
        from tools.find_bird_util import has_own_cull_record

        def restore_from_folder(folder_path: str, relative_path: str = ""):
            """递归恢复文件夹中的文件"""
            nonlocal stats
            
            # 符号链接一律不跟随、不移动：否则一个指向外部文件夹的链接会让这里
            # 递归进去，把外部文件全搬进照片目录
            # Never follow or move symlinks: a link to an outside folder would make
            # this recurse into it and pull its files into the photo folder
            if not os.path.exists(folder_path) or os.path.islink(folder_path):
                return
            # 单独选过片的目录（自带选片记录）不属于这次重置
            # A folder culled on its own is not part of this reset
            if has_own_cull_record(folder_path):
                return
            
            for entry in os.listdir(folder_path):
                entry_path = os.path.join(folder_path, entry)

                if os.path.islink(entry_path):
                    continue
                if os.path.isdir(entry_path):
                    # V4.0: 递归处理子目录（鸟种目录、连拍目录）
                    folders_to_check.add(entry_path)
                    restore_from_folder(entry_path, os.path.join(relative_path, entry) if relative_path else entry)
                else:
                    # 跳过 macOS AppleDouble 元数据文件（._xxx），由系统自动管理
                    if entry.startswith('._'):
                        continue

                    # 移动文件回主目录
                    dst_path = os.path.join(dir_path, entry)

                    if os.path.exists(dst_path):
                        log(t("logs.restore_skipped_exists", filename=entry))
                        continue
                    
                    try:
                        shutil.move(entry_path, dst_path)
                        stats['restored'] += 1
                        display_path = os.path.join(relative_path, entry) if relative_path else entry
                        log(t("logs.restore_success", folder=os.path.basename(folder_path), filename=entry))
                    except Exception as e:
                        stats['failed'] += 1
                        log(t("logs.restore_failed", filename=entry, error=e))
        
        for folder_name in set(all_folders):  # 使用 set 去重
            folder_path = os.path.join(dir_path, folder_name)
            folders_to_check.add(folder_path)
            restore_from_folder(folder_path, folder_name)
        
        # 第三步：删除空的分类文件夹（从最深层开始删除）
        # V4.0: 按路径深度排序，确保子目录先于父目录删除
        sorted_folders = sorted(folders_to_check, key=lambda x: x.count(os.sep), reverse=True)
        for folder_path in sorted_folders:
            if os.path.exists(folder_path):
                try:
                    if not os.listdir(folder_path):
                        os.rmdir(folder_path)
                        folder_name = os.path.relpath(folder_path, dir_path)
                        log(t("logs.empty_folder_deleted", folder=folder_name))
                except Exception as e:
                    log(t("logs.folder_delete_failed", error=e))
        
        # 清单里的位置可能已过期（连拍、改星级后又搬过，或上一步已摊平）：文件夹里哪儿都
        # 找不到的才算丢失，免得成功了还报「未找到」
        # The manifest may be stale (moved again by bursts or a new star, or flattened by the
        # step before): only a file that is nowhere in the folder is really missing
        if missing:
            for _root, dirs, names in os.walk(dir_path):
                dirs[:] = [d for d in dirs if d != ".superpicky"]
                missing.difference_update(names)
            stats['not_found'] += len(missing)

        log(t("logs.restore_complete", count=stats['restored']))
        if stats['not_found'] > 0:
            log(t("logs.restore_not_found", count=stats['not_found']))
        if stats['failed'] > 0:
            log(t("logs.restore_failed_count", count=stats['failed']))
        
        return stats


# 全局实例
exiftool_manager = None


def get_exiftool_manager() -> ExifToolManager:
    """获取ExifTool管理器单例"""
    global exiftool_manager
    if exiftool_manager is None:
        exiftool_manager = ExifToolManager()
    return exiftool_manager


# 便捷函数
def set_photo_metadata(file_path: str, rating: int, pick: int = 0, sharpness: float = None,
                      nima_score: float = None) -> bool:
    """设置照片元数据的便捷函数 (V3.2: 移除brisque_score)"""
    manager = get_exiftool_manager()
    return manager.set_rating_and_pick(file_path, rating, pick, sharpness, nima_score)


if __name__ == "__main__":
    # 测试代码
    print("=== ExifTool管理器测试 ===\n")

    # 初始化管理器
    manager = ExifToolManager()

    print("✅ ExifTool管理器初始化完成")

    # 如果提供了测试文件路径，执行实际测试
    test_files = [
        "/Volumes/990PRO4TB/2025/2025-08-19/_Z9W6782.NEF",
        "/Volumes/990PRO4TB/2025/2025-08-19/_Z9W6783.NEF",
        "/Volumes/990PRO4TB/2025/2025-08-19/_Z9W6784.NEF"
    ]

    # 检查测试文件是否存在
    available_files = [f for f in test_files if os.path.exists(f)]

    if available_files:
        print(f"\n🧪 发现 {len(available_files)} 个测试文件，执行实际测试...")

        # 0️⃣ 先重置所有测试文件
        print("\n0️⃣ 重置测试文件元数据:")
        reset_stats = manager.batch_reset_metadata(available_files)
        print(f"   结果: {reset_stats}\n")

        # 单个文件测试 - 优秀照片
        print("\n1️⃣ 单个文件测试 - 优秀照片 (3星 + 精选旗标):")
        success = manager.set_rating_and_pick(
            available_files[0],
            rating=3,
            pick=1
        )
        print(f"   结果: {'✅ 成功' if success else '❌ 失败'}")

        # 批量测试
        if len(available_files) >= 2:
            print("\n2️⃣ 批量处理测试:")
            batch_data = [
                {'file': available_files[0], 'rating': 3, 'pick': 1},
                {'file': available_files[1], 'rating': 2, 'pick': 0},
            ]
            if len(available_files) >= 3:
                batch_data.append(
                    {'file': available_files[2], 'rating': -1, 'pick': -1}
                )

            stats = manager.batch_set_metadata(batch_data)
            print(f"   结果: {stats}")

        # 读取元数据验证
        print("\n3️⃣ 读取元数据验证:")
        for i, file_path in enumerate(available_files, 1):
            metadata = manager.read_metadata(file_path)
            filename = os.path.basename(file_path)
            if metadata:
                print(f"   {filename}:")
                print(f"      Rating: {metadata.get('Rating', 'N/A')}")
                print(f"      Pick: {metadata.get('Pick', 'N/A')}")
                print(f"      Label: {metadata.get('Label', 'N/A')}")
    else:
        print("\n⚠️  未找到测试文件，跳过实际测试")
