# -*- coding: utf-8 -*-
"""
选片收尾「把评分写进照片」要快：同一文件只写一遍，写入前的读取整批做一次。

用真实 ExifTool 核对写入结果不变（中文值独立读回），并数清发了几条读取命令。

The end-of-run metadata pass must be fast: one write per file and one batched
read. Uses the real ExifTool, reads Chinese values back independently and
counts read commands.
"""
import json
import os
import subprocess

import pytest
from PIL import Image

from core.metadata_batch import merge_items_by_file
from tools.exiftool_manager import ExifToolManager, get_exiftool_manager


@pytest.fixture
def mgr(monkeypatch):
    m = get_exiftool_manager()
    m.drain_location_protected()
    monkeypatch.setattr(ExifToolManager, "_get_metadata_write_mode", lambda self: "embedded")
    monkeypatch.setattr(ExifToolManager, "_enabled_fields",
                        lambda self: __import__("core.metadata_fields", fromlist=["x"]).ALL_FIELDS)
    return m


def _photos(folder, count, ext=".jpg"):
    paths = []
    for i in range(count):
        p = folder / f"照片{i:02d}.jpg"
        Image.new("RGB", (32, 32), (90, i, 160)).save(p, quality=80)
        paths.append(str(p))
    return paths


def _item(path):
    return {"file": path, "rating": 2, "pick": 0, "sharpness": 612.34, "nima_score": 5.21,
            "focus_status": "BEST", "title": "红脚鹬", "caption": "第一行\n第二行",
            "keywords": ["红脚鹬"]}


def _read(mgr, path, *tags):
    out = subprocess.run([mgr.exiftool_path, "-j", "-charset", "utf8", *tags, path],
                         capture_output=True, check=True).stdout
    return json.loads(out.decode("utf-8"))[0]


def _count_reads(mgr, monkeypatch):
    """数两个常驻进程各收到多少条带 -json 的读取命令 / count -json commands on both processes."""
    seen = []
    for proc in (mgr._read_proc, mgr._write_proc):
        real = proc.send_command

        def spy(args, timeout=30.0, _real=real):
            if "-json" in args:
                seen.append(args)
            return _real(args, timeout)
        monkeypatch.setattr(proc, "send_command", spy)
    return seen


def test_merge_matches_writing_in_order():
    species = {"file": "a", "title": "红脚鹬", "iucn_category": "LC", "keywords": ["红脚鹬"]}
    rating = {"file": "a", "rating": 0, "caption": "题注", "label": None, "iucn_category": ""}
    late = {"file": "a", "title": "鹬（待确定 40%）", "keywords": ["红脚鹬", "鹬"]}
    other = {"file": "b", "rating": 3}
    assert merge_items_by_file([species, rating, other, late]) == [
        {"file": "a", "title": "鹬（待确定 40%）", "iucn_category": "LC",
         "keywords": ["红脚鹬", "鹬"], "rating": 0, "caption": "题注"},
        {"file": "b", "rating": 3},
    ]
    assert species["keywords"] == ["红脚鹬"]


def test_batch_reads_all_files_with_one_command(mgr, monkeypatch, tmp_path):
    paths = _photos(tmp_path, 8)
    seen = _count_reads(mgr, monkeypatch)
    assert mgr.batch_set_metadata([_item(p) for p in paths]) == {"success": 8, "failed": 0}
    assert len(seen) == 1
    for p in paths:
        d = _read(mgr, p, "-XMP:Title", "-XMP:Description", "-XMP-dc:Subject", "-XMP:Rating", "-XMP:Country")
        assert (d["Title"], d["Description"], d["Subject"], d["Rating"], d["Country"]) == (
            "红脚鹬", "第一行\n第二行", "红脚鹬", 2, "BEST")


def test_prefetched_photos_need_no_read_when_writing(mgr, monkeypatch, tmp_path):
    paths = _photos(tmp_path, 4)
    assert mgr.prefetch_write_reads(paths) is True
    seen = _count_reads(mgr, monkeypatch)
    mgr.batch_set_metadata([_item(p) for p in paths])
    assert seen == []


def test_prefetch_goes_stale_when_the_file_changes(mgr, tmp_path):
    """预读之后照片被别的软件填了地名、加了关键字：以新内容为准。"""
    (path,) = _photos(tmp_path, 1)
    mgr.prefetch_write_reads([path])
    subprocess.run([mgr.exiftool_path, "-q", "-overwrite_original", "-XMP-photoshop:City=Sydney",
                    "-XMP-dc:Subject=mine", path], check=True, capture_output=True)
    mgr.batch_set_metadata([_item(path)])
    d = _read(mgr, path, "-XMP:City", "-XMP-dc:Subject")
    assert d["City"] == "Sydney"
    assert d["Subject"] == ["mine", "红脚鹬"]


def test_failed_batch_read_falls_back_to_single_reads(mgr, monkeypatch, tmp_path):
    paths = _photos(tmp_path, 2)
    monkeypatch.setattr(ExifToolManager, "prefetch_write_reads", lambda self, files: False)
    assert mgr.batch_set_metadata([_item(p) for p in paths])["success"] == 2
    assert _read(mgr, paths[0], "-XMP:Country")["Country"] == "BEST"


@pytest.mark.parametrize("noise", [
    "Warning: [minor] Data too short for AutoCaptureOffset - /x/P0.NEF\n",
    "Warning: [Minor] a [b] c\n",
])
def test_warning_with_brackets_does_not_break_reading(mgr, monkeypatch, tmp_path, noise):
    """
    尼康 Z8 高效压缩 NEF 会带一行「[minor]」警告，此前被当成 JSON 开头，读取失败后
    按「有真实地名」处理，锐度 / 美学 / 对焦分数全都没写。

    Nikon Z8 HE NEFs print a "[minor]" warning that used to be taken for the
    start of the JSON, so the scores were silently skipped.
    """
    (path,) = _photos(tmp_path, 1)
    body = noise + '[{\n  "SourceFile": "x",\n  "City": "a]b"\n}]\n' + noise + "{ready}\n"
    monkeypatch.setattr(ExifToolManager, "_send_command", lambda self, args, timeout=30.0: body.encode())
    assert mgr.read_metadata(path) == {"SourceFile": "x", "City": "a]b"}
    assert mgr._query_first_json(["-json", path]) == {"SourceFile": "x", "City": "a]b"}


def test_finishing_text_reaches_the_app():
    """收尾文字要到界面，且不改动照片计数；评分阶段不受影响。"""
    import io
    from tools.cli_processor import CLIProcessor
    from tools.jsonl_events import JsonlEmitter
    out = io.StringIO()
    cli = CLIProcessor.__new__(CLIProcessor)
    cli._jsonl_emitter = JsonlEmitter(out)
    cli._last_done = cli._last_total = 600
    cli._last_current, cli._last_stage = "A.NEF", "detect"
    cli._on_status("不该出现")
    cli._on_stage("labels.stage_exif_write")
    cli._on_status("正在把评分写入照片 16/600…")
    events = [json.loads(line) for line in out.getvalue().splitlines()]
    assert events[-1] == {"event": "progress", "done": 600, "total": 600,
                          "current": "正在把评分写入照片 16/600…", "stage": "write"}
    assert all(e["current"] != "不该出现" for e in events)


@pytest.mark.skipif(os.name == "nt", reason="Windows 文件名不能含换行 / no line breaks in Windows names")
@pytest.mark.parametrize("mode", ["embedded", "sidecar"])
def test_line_break_in_file_name_cannot_add_arguments(mgr, monkeypatch, tmp_path, mode):
    """文件名里的换行不能变成额外的 ExifTool 参数；同批其他照片照常写入。"""
    monkeypatch.setattr(ExifToolManager, "_get_metadata_write_mode", lambda self: mode)
    good, victim, source = _photos(tmp_path, 3)
    evil = os.path.join(str(tmp_path), "x\n-XMP:Title=hacked\n照片01.jpg")
    os.rename(source, evil)
    before = open(evil, "rb").read()
    monkeypatch.chdir(tmp_path)
    assert mgr.batch_set_metadata([_item(evil), _item(good)]) == {"success": 1, "failed": 1}
    assert open(evil, "rb").read() == before
    assert "Title" not in _read(mgr, victim, "-XMP:Title")
    written = good if mode == "embedded" else os.path.splitext(good)[0] + ".xmp"
    assert _read(mgr, written, "-XMP:Title")["Title"] == "红脚鹬"
    assert mgr.batch_reset_metadata([evil], log_callback=lambda _m: None) == {"success": 0, "failed": 1}
    assert open(evil, "rb").read() == before
    assert "Title" not in _read(mgr, victim, "-XMP:Title")
    assert mgr.prefetch_write_reads([evil, good]) is True
    with pytest.raises(ValueError):
        mgr._write_proc.send_command(["-json", evil])
