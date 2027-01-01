#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
专有 RAW 写本体的完整性校验（#165）/ RAW in-place write verification (#165).

现象（Al，4.6.5 RC4，CR3）：勾了「同时写入专有 RAW 本体」，一批 113 张里却有几张
冒出了 .xmp 边车，日志显示全部写入成功、0 失败。

根因：auto 路径写完副本后比对「结构」，判据有两处错：
1. 要求数据块**偏移量**写入前后相等。exiftool 改写 CR2 / NEF / RAF 时会正常挪动
   预览图与 RAW 数据（实测偏移全变、内容一字节不变），于是这些格式 100% 回退边车，
   开关从未生效；
2. CR3 没有那些偏移标签，只剩不带 ``-n`` 读出的 FileSize 文本（如 "20 MB"），
   写入让大小变了几十 KB、恰好跨过 MB 取整边界的照片被判「结构变了」——随机回退。
回退还完全静默，算作成功。

修复：比较每个数据块的**长度与字节内容**、图像宽高、索尼 ARW 无长度可配对的偏移；
回退记录原因并进用户日志。

Al reported stray .xmp files next to a few CR3s with "write into proprietary RAW"
on. The verification compared block offsets (which exiftool legitimately moves
for CR2/NEF/RAF, so those always fell back) and a rounded "20 MB" FileSize
string (random fallbacks for CR3), silently. It now compares block content.
"""

import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from tools.exiftool_manager import (
    RAW_LAYOUT_TAGS,
    ExifToolManager,
    compare_raw_fingerprints,
    raw_layout_fingerprint,
)


def _write(path: str, data: bytes) -> None:
    """把字节写入文件 / write bytes to a file."""
    with open(path, "wb") as handle:
        handle.write(data)


class TestFingerprintComparison(unittest.TestCase):
    """纯函数层：指纹只认数据块内容，不认位置。"""

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="sp_rawfp_")
        self.raw = b"R" * 4000 + b"\x01\x02\x03" * 500      # 「RAW 图像数据」
        self.preview = b"\xff\xd8" + b"P" * 900 + b"\xff\xd9"  # 「内嵌预览」

    def _file(self, name: str, header: bytes, gap: bytes = b"") -> tuple:
        """
        造一个「元数据头 + 预览 + 间隔 + RAW 数据」的假 RAW，返回 (路径, 标签)。
        header 的长度变化就模拟了「写入元数据后数据块整体后挪」。
        """
        path = os.path.join(self.dir, name)
        body = header + self.preview + gap + self.raw
        _write(path, body)
        preview_at = len(header)
        raw_at = preview_at + len(self.preview) + len(gap)
        tags = {
            "PreviewImageStart": preview_at, "PreviewImageLength": len(self.preview),
            "StripOffsets": raw_at, "StripByteCounts": len(self.raw),
            "ImageWidth": 6000, "ImageHeight": 4000,
        }
        return path, tags

    def test_blocks_moved_but_identical_is_safe(self):
        """
        **#165 核心**：元数据变长、数据块整体后挪，但内容一字节没变 → 安全。

        旧判据（偏移相等）在这里会判失败，CR2/NEF/RAF 因此永远写不进本体。
        """
        before = raw_layout_fingerprint(*self._file("a.cr2", b"H" * 100))
        after = raw_layout_fingerprint(*self._file("b.cr2", b"H" * 4321))

        self.assertIsNone(compare_raw_fingerprints(before, after))

    def test_changed_raw_bytes_are_rejected(self):
        """RAW 数据哪怕只变一个字节，也必须拒绝替换原文件。"""
        path_a, tags_a = self._file("a.nef", b"H" * 100)
        before = raw_layout_fingerprint(path_a, tags_a)
        path_b, tags_b = self._file("b.nef", b"H" * 100)
        with open(path_b, "r+b") as handle:
            handle.seek(tags_b["StripOffsets"] + 10)
            handle.write(b"X")

        reason = compare_raw_fingerprints(before, raw_layout_fingerprint(path_b, tags_b))

        self.assertIsNotNone(reason)
        self.assertIn("StripOffsets", reason)

    def test_changed_preview_length_is_rejected(self):
        """预览长度变了（预览被截断/替换）同样拒绝。"""
        path_a, tags_a = self._file("a.cr2", b"H" * 100)
        path_b, tags_b = self._file("b.cr2", b"H" * 100)
        tags_b["PreviewImageLength"] -= 1

        reason = compare_raw_fingerprints(raw_layout_fingerprint(path_a, tags_a),
                                          raw_layout_fingerprint(path_b, tags_b))

        self.assertIsNotNone(reason)

    def test_nothing_verifiable_is_not_safe(self):
        """
        一个数据块都没校验到 → 按「无法确认」回退边车，不能因为「没比出差异」就改写原图。

        旧代码在 CR3 上正是这样：没有一个偏移标签，判据退化成只比文件大小。
        """
        path, _ = self._file("a.cr3", b"H" * 100)
        empty = raw_layout_fingerprint(path, {"ImageWidth": 6000, "ImageHeight": 4000})

        self.assertEqual(compare_raw_fingerprints(empty, empty), "no data block to verify")

    def test_cr3_media_data_block_is_verified(self):
        """CR3 的图像数据在 mdat：MediaDataOffset/MediaDataSize 必须参与校验。"""
        path_a, tags_a = self._file("a.cr3", b"H" * 100)
        path_b, tags_b = self._file("b.cr3", b"H" * 900)
        for tags in (tags_a, tags_b):
            tags["MediaDataOffset"] = tags.pop("StripOffsets")
            tags["MediaDataSize"] = tags.pop("StripByteCounts")
            del tags["PreviewImageStart"], tags["PreviewImageLength"]

        before = raw_layout_fingerprint(path_a, tags_a)
        self.assertIn("MediaDataOffset", before["blocks"])
        self.assertIsNone(compare_raw_fingerprints(before, raw_layout_fingerprint(path_b, tags_b)))

    def test_multi_strip_values_are_supported(self):
        """多条带 RAW：exiftool -n 输出空格分隔的数列，逐段哈希。"""
        path, tags = self._file("a.raf", b"H" * 100)
        start, count = tags["StripOffsets"], tags["StripByteCounts"]
        half = count // 2
        tags["StripOffsets"] = f"{start} {start + half}"
        tags["StripByteCounts"] = f"{half} {count - half}"

        fp = raw_layout_fingerprint(path, tags)

        lengths, digest = fp["blocks"]["StripOffsets"]
        self.assertEqual(lengths, (half, count - half))
        self.assertIsNotNone(digest)

    def test_out_of_range_block_is_unreadable_not_safe(self):
        """标签指到文件外（文件被截断）→ 无法确认，回退。"""
        path, tags = self._file("a.nef", b"H" * 100)
        tags["StripByteCounts"] += 10_000

        fp = raw_layout_fingerprint(path, tags)

        self.assertIsNotNone(compare_raw_fingerprints(fp, fp))

    def test_image_size_change_is_rejected(self):
        """图像宽高变化 → 拒绝。"""
        path, tags = self._file("a.arw", b"H" * 100)
        before = raw_layout_fingerprint(path, tags)

        resized = dict(tags, ImageWidth=5999)
        self.assertEqual(compare_raw_fingerprints(before, raw_layout_fingerprint(path, resized)),
                         "image size changed")

    # ---- 索尼 ARW（#172 yblpoi 报告：写本体 100% 回退边车）-------------------
    # exiftool 改写 ARW 时 SR2SubIFD 会被解密、重写、再用原密钥加密，偏移与长度都变；
    # 只有解码后的内容不变。旧判据要求 SR2SubIFDOffset 不变，于是 ARW 永远回退。
    # Sony ARW (#172): exiftool decrypts, rewrites and re-encrypts SR2SubIFD, so
    # its offset and length change and only the decoded values stay equal.

    _SR2 = {"BlackLevel": "512 512 512 512", "WB_RGGBLevels": "2430 1024 1024 1667",
            "WhiteLevel": "16383 16383 16383"}

    def test_sony_sr2_moved_but_same_content_is_safe(self):
        """**#172 核心**：SR2SubIFD 偏移挪了、解码内容一致 → 安全，写进本体。"""
        path, tags = self._file("a.arw", b"H" * 100)
        before = raw_layout_fingerprint(path, dict(tags, SR2SubIFDOffset=65866), dict(self._SR2))
        after = raw_layout_fingerprint(path, dict(tags, SR2SubIFDOffset=80348), dict(self._SR2))

        self.assertIsNone(compare_raw_fingerprints(before, after))

    def test_sony_sr2_content_changed_is_rejected(self):
        """SR2 里的黑电平/白平衡等解码值变了 → 拒绝（相机校准数据被改坏）。"""
        path, tags = self._file("a.arw", b"H" * 100)
        before = raw_layout_fingerprint(path, dict(tags, SR2SubIFDOffset=5000), dict(self._SR2))
        broken = dict(self._SR2, BlackLevel="0 0 0 0")
        after = raw_layout_fingerprint(path, dict(tags, SR2SubIFDOffset=5000), broken)

        self.assertEqual(compare_raw_fingerprints(before, after), "SR2 data changed")

    def test_sony_sr2_unreadable_is_not_safe(self):
        """文件有 SR2 但解码值读不到（None / 空）→ 无法确认，回退。"""
        path, tags = self._file("a.arw", b"H" * 100)
        before = raw_layout_fingerprint(path, dict(tags, SR2SubIFDOffset=5000), dict(self._SR2))
        for unreadable in (None, {}):
            after = raw_layout_fingerprint(path, dict(tags, SR2SubIFDOffset=5004), unreadable)
            self.assertEqual(compare_raw_fingerprints(before, after), "SR2 data unreadable")

    def test_sony_sr2_disappearing_is_rejected(self):
        """写入后 SR2 整个不见了 → 拒绝。"""
        path, tags = self._file("a.arw", b"H" * 100)
        before = raw_layout_fingerprint(path, dict(tags, SR2SubIFDOffset=5000), dict(self._SR2))
        after = raw_layout_fingerprint(path, dict(tags), None)

        self.assertEqual(compare_raw_fingerprints(before, after), "SR2 data differ")

    def test_sony_hidden_data_is_verified_by_bytes(self):
        """
        HiddenData 被 exiftool 原样拷到文件末尾：位置挪了、字节不变 → 安全；字节变了 → 拒绝。
        exiftool copies HiddenData verbatim to the end: moved + same bytes is safe.
        """
        hidden = b"\x55\x26\x11\x05\x00" + b"S" * 300
        path_a, tags_a = self._file("a.arw", b"H" * 100)
        with open(path_a, "ab") as handle:
            at_a = handle.tell()
            handle.write(hidden)
        path_b, tags_b = self._file("b.arw", b"H" * 700)
        with open(path_b, "ab") as handle:
            at_b = handle.tell()
            handle.write(hidden)
        tags_a.update(HiddenDataOffset=at_a, HiddenDataLength=len(hidden))
        tags_b.update(HiddenDataOffset=at_b, HiddenDataLength=len(hidden))
        before = raw_layout_fingerprint(path_a, tags_a)

        self.assertIn("HiddenDataOffset", before["blocks"])
        self.assertIsNone(compare_raw_fingerprints(before, raw_layout_fingerprint(path_b, tags_b)))

        with open(path_b, "r+b") as handle:
            handle.seek(at_b + 10)
            handle.write(b"X")
        self.assertEqual(compare_raw_fingerprints(before, raw_layout_fingerprint(path_b, tags_b)),
                         "HiddenDataOffset content changed")

    def test_sony_hidden_data_without_length_is_not_safe(self):
        """只有 HiddenDataOffset、没有长度 → 无法校验其内容，回退（不能静默跳过）。"""
        path, tags = self._file("a.arw", b"H" * 100)
        fp = raw_layout_fingerprint(path, dict(tags, HiddenDataOffset=50))

        self.assertEqual(compare_raw_fingerprints(fp, fp), "HiddenDataOffset unreadable")

    # ---- 多 IFD：数据块按 IFD 分别校验（Nikon NEF 原先只校验了 0 字节）-------------
    # 不带组名读取时 exiftool 只给「优先」的那个 StripOffsets；Z9 NEF 给的是空的 SubIFD5
    # （偏移 0、长度 0），真正 23 MB 的 RAW 数据（SubIFD1）从未被校验。改用 -a -G1 读取，
    # 键形如 "SubIFD1:StripOffsets"，每个 IFD 的数据块各自比对。
    # Without a group exiftool returns only the priority StripOffsets; for a Z9
    # NEF that was the empty SubIFD5, so the real RAW data was never checked.

    def _nef_tags(self, path_header: bytes, name: str) -> tuple:
        """造一个带「空 SubIFD5 + 真实 SubIFD1」的 NEF，返回 (路径, -a -G1 风格标签)。"""
        path, tags = self._file(name, path_header)
        grouped = {
            "SubIFD1:StripOffsets": tags["StripOffsets"],
            "SubIFD1:StripByteCounts": tags["StripByteCounts"],
            "SubIFD5:StripOffsets": 0, "SubIFD5:StripByteCounts": 0,
            "PreviewIFD:PreviewImageStart": tags["PreviewImageStart"],
            "PreviewIFD:PreviewImageLength": tags["PreviewImageLength"],
            "SubIFD1:ImageWidth": 6000, "SubIFD1:ImageHeight": 4000,
            "SubIFD5:ImageWidth": 0, "SubIFD5:ImageHeight": 0,
        }
        return path, grouped

    def test_grouped_raw_data_block_is_really_verified(self):
        """**NEF 核心**：SubIFD1 的 RAW 数据参与校验，改一个字节就拒绝。"""
        path_a, tags_a = self._nef_tags(b"H" * 100, "a.nef")
        path_b, tags_b = self._nef_tags(b"H" * 900, "b.nef")
        before = raw_layout_fingerprint(path_a, tags_a)

        self.assertIn("StripOffsets[SubIFD1]", before["blocks"])
        self.assertEqual(before["blocks"]["StripOffsets[SubIFD1]"][0], (len(self.raw),))
        self.assertIsNone(compare_raw_fingerprints(before, raw_layout_fingerprint(path_b, tags_b)))

        with open(path_b, "r+b") as handle:
            handle.seek(tags_b["SubIFD1:StripOffsets"] + 10)
            handle.write(b"X")
        self.assertEqual(compare_raw_fingerprints(before, raw_layout_fingerprint(path_b, tags_b)),
                         "StripOffsets[SubIFD1] content changed")

    def test_zero_length_blocks_are_skipped(self):
        """长度为 0 的块（空 IFD、占位值）没有可比的字节，不进指纹。"""
        path, tags = self._nef_tags(b"H" * 100, "a.nef")
        fp = raw_layout_fingerprint(path, tags)

        self.assertNotIn("StripOffsets[SubIFD5]", fp["blocks"])
        self.assertIsNone(compare_raw_fingerprints(fp, fp))

    def test_only_zero_length_blocks_is_not_safe(self):
        """全是 0 长度块 → 一个都没校验到 → 回退。"""
        path, _ = self._file("a.nef", b"H" * 100)
        fp = raw_layout_fingerprint(path, {"SubIFD5:StripOffsets": 0, "SubIFD5:StripByteCounts": 0})

        self.assertEqual(compare_raw_fingerprints(fp, fp), "no data block to verify")

    # ---- 松下 RW2：StripOffsets 是占位值，RAW 数据从 RawDataOffset 一直到文件末尾 --------
    # Panasonic RW2: StripOffsets is a 0xFFFFFFFF/0 placeholder; the raw data
    # runs from RawDataOffset to the end of the file.

    def _rw2(self, name: str, header: bytes, trailer: bytes = b"") -> tuple:
        """造一个 RW2：头部元数据 + RAW 数据（直到文件末尾）+ 可选尾部。"""
        path = os.path.join(self.dir, name)
        _write(path, header + self.raw + trailer)
        tags = {"IFD0:StripOffsets": 4294967295, "IFD0:StripByteCounts": 0,
                "IFD0:RawDataOffset": len(header),
                "IFD0:ImageWidth": 4608, "IFD0:ImageHeight": 3456}
        return path, tags

    def test_rw2_moved_raw_data_is_safe(self):
        """**RW2 核心**：RAW 数据随元数据后挪、字节不变 → 安全，写进本体。"""
        before = raw_layout_fingerprint(*self._rw2("a.rw2", b"H" * 100))
        after = raw_layout_fingerprint(*self._rw2("b.rw2", b"H" * 2686))

        self.assertIn("RawDataOffset[IFD0]", before["blocks"])
        self.assertIsNone(compare_raw_fingerprints(before, after))

    def test_rw2_changed_raw_data_is_rejected(self):
        """RW2 的 RAW 数据改了一个字节 → 拒绝。"""
        before = raw_layout_fingerprint(*self._rw2("a.rw2", b"H" * 100))
        path_b, tags_b = self._rw2("b.rw2", b"H" * 100)
        with open(path_b, "r+b") as handle:
            handle.seek(100 + 10)
            handle.write(b"X")

        self.assertEqual(compare_raw_fingerprints(before, raw_layout_fingerprint(path_b, tags_b)),
                         "RawDataOffset[IFD0] content changed")

    def test_rw2_data_appended_after_raw_is_rejected(self):
        """写入后 RAW 数据后面多出了东西（「到文件末尾」长度变了）→ 无法确认，按变化拒绝。"""
        before = raw_layout_fingerprint(*self._rw2("a.rw2", b"H" * 100))
        after = raw_layout_fingerprint(*self._rw2("b.rw2", b"H" * 100, trailer=b"XMP" * 10))

        self.assertIsNotNone(compare_raw_fingerprints(before, after))

    def test_unreadable_layout_is_not_safe(self):
        """读不到布局（exiftool 超时/失败）→ 回退。"""
        self.assertEqual(compare_raw_fingerprints(None, None), "layout unreadable")

    def test_rounded_file_size_is_no_longer_compared(self):
        """
        #165 随机回退的直接来源：FileSize 不再参与比较（写入元数据本来就会改变大小）。
        """
        self.assertNotIn("FileSize", RAW_LAYOUT_TAGS)


class TestLayoutQuery(unittest.TestCase):
    """读取层：布局标签必须按 IFD 全量读取（-a -G1），SR2 标志按组名键也能识别。"""

    def _manager(self, reply: dict):
        manager = object.__new__(ExifToolManager)
        self.sent = []

        def fake_query(args):
            self.sent.append(list(args))
            return dict(reply)

        manager._query_first_json = fake_query
        return manager

    def test_layout_is_read_from_every_ifd(self):
        """不带 -a -G1 时 exiftool 只给优先值（NEF 的空 SubIFD5），RAW 数据会漏检。"""
        manager = self._manager({"SourceFile": "x.nef", "SubIFD1:StripOffsets": 3240448,
                                 "SubIFD5:StripOffsets": 0})

        tags = manager._read_raw_layout_tags("x.nef")

        self.assertIn("-a", self.sent[0])
        self.assertIn("-G1", self.sent[0])
        self.assertEqual(tags, {"SubIFD1:StripOffsets": 3240448, "SubIFD5:StripOffsets": 0})

    def test_grouped_sr2_marker_triggers_sr2_read(self):
        """布局里出现 "SR2:SR2SubIFDOffset" 时要去读 SR2 解码值。"""
        manager = object.__new__(ExifToolManager)
        manager._read_raw_layout_tags = lambda path: {"SR2:SR2SubIFDOffset": 65866}
        calls = []
        manager._read_raw_sr2_tags = lambda path: calls.append(path) or {"BlackLevel": "512"}

        fp = manager._read_raw_fingerprint(__file__)

        self.assertEqual(calls, [__file__])
        self.assertTrue(fp["sr2_present"])
        self.assertEqual(fp["sr2"], {"BlackLevel": "512"})


class TestAutoWritePath(unittest.TestCase):
    """写入层：auto 路径的替换 / 回退 / 记录。不启动真实 exiftool。"""

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="sp_rawauto_")
        self.nef = os.path.join(self.dir, "DSC_0001.NEF")
        self.data = b"H" * 64 + b"RAWDATA" * 200
        _write(self.nef, self.data)
        self.sidecar = os.path.splitext(self.nef)[0] + ".xmp"

    def _manager(self, tamper: bool = False, write_ok: bool = True):
        """
        造替身：写副本时在文件头插入「元数据」（数据块后挪），tamper=True 时再改坏 RAW 数据。
        布局标签按文件内容现算，模拟 exiftool 的 -n 输出。
        """
        manager = object.__new__(ExifToolManager)
        manager._raw_embed_fallbacks = []
        import threading
        manager._raw_embed_fallback_lock = threading.Lock()
        manager._get_arw_write_mode = lambda path=None: "auto"
        manager._apply_field_switches = lambda item: item
        self.sidecar_writes = []

        def fake_sidecar(item):
            self.sidecar_writes.append(item["file"])
            _write(self.sidecar, b"<x:xmpmeta/>")
            return True

        def fake_write(item, in_place=True):
            if not write_ok:
                return False
            with open(item["file"], "rb") as handle:
                body = handle.read()
            body = b"META" * 30 + body
            if tamper:
                body = body[:-1] + b"!"
            _write(item["file"], body)
            return True

        def fake_layout(path):
            with open(path, "rb") as handle:
                body = handle.read()
            start = body.index(b"RAWDATA")
            return {"StripOffsets": start, "StripByteCounts": len(body) - start,
                    "ImageWidth": 6000, "ImageHeight": 4000}

        manager._write_metadata_xmp_sidecar = fake_sidecar
        manager._write_metadata_subprocess = fake_write
        manager._read_raw_layout_tags = fake_layout
        return manager

    def _item(self):
        return {"file": self.nef, "rating": 3, "pick": 0}

    def test_moved_but_intact_raw_is_written_in_place(self):
        """数据块后挪但内容不变 → 替换原文件，不产生边车（#165 修复前 NEF 永远走边车）。"""
        manager = self._manager()

        self.assertTrue(manager._write_metadata_arw(self._item()))

        with open(self.nef, "rb") as handle:
            self.assertTrue(handle.read().startswith(b"META"))
        self.assertFalse(os.path.exists(self.sidecar))
        self.assertEqual(manager.drain_raw_embed_fallbacks(), [])
        self.assertEqual([n for n in os.listdir(self.dir) if n != "DSC_0001.NEF"], [],
                         "临时副本没有清理")

    def _sony_manager(self, sr2_after: dict):
        """
        索尼替身：布局里带 SR2SubIFDOffset（随元数据后挪而变），SR2 解码值原文件固定、
        副本返回 sr2_after。用来模拟 exiftool 重写并重新加密 SR2SubIFD。
        Sony stand-in: SR2SubIFDOffset moves with the metadata; the copy's
        decoded SR2 values are sr2_after.
        """
        manager = self._manager()
        plain_layout = manager._read_raw_layout_tags
        sr2_before = {"BlackLevel": "512 512 512 512", "WhiteLevel": "16383"}

        def sony_layout(path):
            tags = plain_layout(path)
            tags["SR2SubIFDOffset"] = tags["StripOffsets"] - 20
            return tags

        manager._read_raw_layout_tags = sony_layout
        manager._read_raw_sr2_tags = (
            lambda path: dict(sr2_before) if path == self.nef else dict(sr2_after))
        return manager, sr2_before

    def test_sony_arw_with_moved_sr2_is_written_in_place(self):
        """**#172**：ARW 的 SR2 偏移挪了但解码值一致 → 写进本体，不再 100% 回退边车。"""
        manager, sr2 = self._sony_manager({"BlackLevel": "512 512 512 512", "WhiteLevel": "16383"})

        self.assertTrue(manager._write_metadata_arw(self._item()))

        with open(self.nef, "rb") as handle:
            self.assertTrue(handle.read().startswith(b"META"))
        self.assertFalse(os.path.exists(self.sidecar))
        self.assertEqual(manager.drain_raw_embed_fallbacks(), [])

    def test_sony_arw_with_changed_sr2_falls_back(self):
        """SR2 解码值被改了 → 原文件不动，回退边车并记录原因。"""
        manager, _ = self._sony_manager({"BlackLevel": "0 0 0 0", "WhiteLevel": "16383"})

        self.assertTrue(manager._write_metadata_arw(self._item()))

        with open(self.nef, "rb") as handle:
            self.assertEqual(handle.read(), self.data, "原文件被改动了")
        self.assertEqual(self.sidecar_writes, [self.nef])
        self.assertIn("SR2 data changed", manager.drain_raw_embed_fallbacks()[0][1])

    def test_damaged_copy_falls_back_and_is_recorded(self):
        """副本 RAW 数据被改坏 → 原文件保持原样，写边车，并记录原因供日志汇总。"""
        manager = self._manager(tamper=True)

        self.assertTrue(manager._write_metadata_arw(self._item()))

        with open(self.nef, "rb") as handle:
            self.assertEqual(handle.read(), self.data, "原文件被改动了")
        self.assertEqual(self.sidecar_writes, [self.nef])
        events = manager.drain_raw_embed_fallbacks()
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0][0], self.nef)
        self.assertIn("content changed", events[0][1])
        self.assertEqual(manager.drain_raw_embed_fallbacks(), [], "drain 后应清空")

    def test_write_failure_falls_back_and_is_recorded(self):
        """exiftool 写副本失败 → 回退边车并记录。"""
        manager = self._manager(write_ok=False)

        self.assertTrue(manager._write_metadata_arw(self._item()))

        with open(self.nef, "rb") as handle:
            self.assertEqual(handle.read(), self.data)
        self.assertEqual(manager.drain_raw_embed_fallbacks()[0][1], "write failed")

    def test_existing_sidecar_is_kept_in_step(self):
        """
        已有边车（旧版本或此前回退留下的）在写本体成功后同步更新——Lightroom 对专有
        RAW 优先读边车，不同步会一直显示旧星级。
        """
        _write(self.sidecar, b"<old/>")
        manager = self._manager()

        manager._write_metadata_arw(self._item())

        self.assertEqual(self.sidecar_writes, [self.nef])

    def test_no_sidecar_is_created_when_none_existed(self):
        """写本体成功且原本没有边车 → 不新建边车（#165 用户要的就是不要多余 .xmp）。"""
        manager = self._manager()

        manager._write_metadata_arw(self._item())

        self.assertEqual(self.sidecar_writes, [])


class TestOtherBodyWritePaths(unittest.TestCase):
    """
    set_metadata（标题/题注/关键字/改鸟种）与重置也必须走同一套校验（#165 后续）。

    此前 set_metadata 在开关打开时直写 RAW 本体、没有任何校验；重置只清边车，
    而 #165 修好之后星级真的落进了本体，只清边车会留下旧星级。
    """

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="sp_rawpaths_")
        self.nef = os.path.join(self.dir, "DSC_0002.NEF")
        self.data = b"H" * 64 + b"RAWDATA" * 200
        _write(self.nef, self.data)
        self.sidecar = os.path.splitext(self.nef)[0] + ".xmp"

    def _manager(self, tamper: bool = False, probe: dict = None):
        """
        替身：exiftool 写入 = 在文件头插入一段「元数据」（数据块后挪）；tamper=True 时
        顺带改坏 RAW 数据。记录每次写入的目标路径。
        """
        import threading
        manager = object.__new__(ExifToolManager)
        manager._raw_embed_fallbacks = []
        manager._raw_embed_fallback_lock = threading.Lock()
        manager._get_metadata_write_mode = lambda: "embedded"
        manager._raw_embed_enabled = lambda: True
        manager._cleanup_sidecar_tmp = lambda path: None
        manager._filter_reset_args = lambda args: list(args)
        manager.read_metadata = lambda path, extra_args=None: (
            probe if probe is not None else {"SourceFile": path, "Rating": 4})
        manager._reset_xmp_sidecar = lambda path, preserve_species=False: True
        self.targets = []

        def mutate(path):
            self.targets.append(path)
            if path.endswith(".xmp"):
                _write(path, b"<x:xmpmeta/>")
                return
            with open(path, "rb") as handle:
                body = handle.read()
            body = b"META" * 30 + body
            if tamper:
                body = body[:-1] + b"!"
            _write(path, body)

        def fake_send(args, timeout=30.0):
            mutate(args[-1])
            return True

        class _Proc:
            @staticmethod
            def send_command(args, timeout=30.0):
                mutate(args[-1])
                return b"    1 image files updated\n"

        def fake_layout(path):
            with open(path, "rb") as handle:
                body = handle.read()
            start = body.index(b"RAWDATA")
            return {"StripOffsets": start, "StripByteCounts": len(body) - start,
                    "ImageWidth": 6000, "ImageHeight": 4000}

        manager._send_to_process = fake_send
        manager._write_proc = _Proc()
        manager._read_raw_layout_tags = fake_layout
        return manager

    def _body(self) -> bytes:
        with open(self.nef, "rb") as handle:
            return handle.read()

    def test_set_metadata_writes_the_body_through_a_verified_copy(self):
        """写的是同目录临时副本，校验通过后才替换原文件；不产生边车。"""
        manager = self._manager()

        self.assertTrue(manager.set_metadata(self.nef, {"Title": "环嘴鸥"}))

        self.assertNotEqual(self.targets[0], self.nef, "直接写了原文件，没有经过副本校验")
        self.assertTrue(self._body().startswith(b"META"))
        self.assertFalse(os.path.exists(self.sidecar))

    def test_set_metadata_falls_back_to_sidecar_when_copy_is_damaged(self):
        """副本被写坏 → 原文件保持原样，标题改写进边车，并记录回退。"""
        manager = self._manager(tamper=True)

        self.assertTrue(manager.set_metadata(self.nef, {"Title": "环嘴鸥"}))

        self.assertEqual(self._body(), self.data)
        self.assertEqual(self.targets[-1], self.sidecar)
        self.assertEqual(len(manager.drain_raw_embed_fallbacks()), 1)

    def test_set_metadata_keeps_an_existing_sidecar_in_step(self):
        """已有边车时同步更新（Lightroom 优先读边车）。"""
        _write(self.sidecar, b"<old/>")
        manager = self._manager()

        manager.set_metadata(self.nef, {"Title": "环嘴鸥"})

        self.assertEqual(self.targets[-1], self.sidecar)
        self.assertTrue(self._body().startswith(b"META"))

    def test_reset_clears_the_body_too(self):
        """开关打开时重置要清本体（经副本校验），不能只清边车。"""
        manager = self._manager()

        self.assertTrue(manager.reset_metadata(self.nef))

        self.assertNotEqual(self.targets[0], self.nef)
        self.assertTrue(self._body().startswith(b"META"), "本体没有被清理")

    def test_batch_reset_clears_the_body_too(self):
        """批量重置同理。"""
        manager = self._manager()

        stats = manager.batch_reset_metadata([self.nef], log_callback=lambda msg: None)

        self.assertEqual(stats, {"success": 1, "failed": 0})
        self.assertTrue(self._body().startswith(b"META"))

    def test_reset_skips_bodies_with_only_the_camera_rating(self):
        """
        本体只有相机原厂写的 Rating=0（Nikon/Canon 实测都有）→ 不复制、不改动原文件。
        """
        manager = self._manager(probe={"SourceFile": self.nef, "Rating": 0})

        self.assertTrue(manager.reset_metadata(self.nef))

        self.assertEqual(self.targets, [])
        self.assertEqual(self._body(), self.data)

    def test_reset_reports_failure_when_body_cannot_be_verified(self):
        """清本体的副本被写坏 → 原文件不动，重置报失败（星级仍在本体里，不能报成功）。"""
        manager = self._manager(tamper=True)

        self.assertFalse(manager.reset_metadata(self.nef))

        self.assertEqual(self._body(), self.data)
        self.assertIn("reset:", manager.drain_raw_embed_fallbacks()[0][1])


if __name__ == "__main__":
    unittest.main()
