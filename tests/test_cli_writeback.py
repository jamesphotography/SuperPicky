# -*- coding: utf-8 -*-
"""
命令行写回命令测试：set-rating / set-species / merge-species / reidentify。

Birdsville 当结果浏览器以后，经这些命令把修改写回 SuperPicky。它们必须与旧浏览器
得到同样的结果：report.db、元数据、文件目录三者一致；stdout 在 --jsonl 下只有 JSON 行。

Tests for the CLI write-back commands Birdsville uses; they must leave the DB,
metadata and folders exactly as the legacy browser does.
"""
import argparse
import io
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent


class FakeWriter:
    """记录元数据写入的假写入器 / Fake metadata writer recording each call."""

    def __init__(self):
        self.ratings = []
        self.picks = []
        self.species = []

    def set_rating_and_pick(self, path, rating, pick=0, caption=None, **_):
        self.ratings.append((path, rating, caption))
        self.picks.append(pick)
        return True

    def update_species_metadata(self, path, title, old_title=None, write_keywords=False):
        self.species.append((path, title, old_title))
        return True

    def clear_species_metadata(self, path, old_title=None, write_keywords=False):
        return True


@pytest.fixture
def writer(monkeypatch):
    """把常驻 ExifTool 换成假写入器 / Replace the resident ExifTool with a fake."""
    import tools.exiftool_manager
    fake = FakeWriter()
    monkeypatch.setattr(tools.exiftool_manager, "get_exiftool_manager", lambda: fake)
    return fake


def _folder(rating, cn, en):
    """按当前设置与语言算出整理后的目录 / The organized folder for these values."""
    from advanced_config import get_advanced_config
    from core.folder_layout import compute_target_folder
    from tools.i18n import get_i18n
    from tools.zh_convert import species_folder_name
    bird = species_folder_name(cn, en, get_i18n().current_lang)
    return compute_target_folder(rating, bird, get_advanced_config().folder_layout)


def _make_batch(root: Path, photos):
    """
    建一个已整理的批次：每张照片放进它星级对应的目录并写进 report.db。

    photos: [(filename, rating, cn, en, burst_id)]
    """
    from tools.report_db import ReportDB
    db = ReportDB(str(root))
    for name, rating, cn, en, burst in photos:
        rel_dir = _folder(rating, cn, en)
        if burst is not None:
            rel_dir = os.path.join(rel_dir, f"burst_{burst:03d}")
        os.makedirs(root / rel_dir, exist_ok=True)
        rel = os.path.join(rel_dir, f"{name}.CR3")
        (root / rel).write_bytes(b"raw")
        db.insert_photo({
            "filename": name, "original_path": f"{name}.CR3", "current_path": rel,
            "rating": rating, "has_bird": 1, "bird_species_cn": cn,
            "bird_species_en": en, "caption": "3★ 优选", "burst_id": burst,
        })
    db.close()


def _rows(root: Path):
    """读回全部记录 / Read every row back."""
    from tools.report_db import ReportDB
    db = ReportDB(str(root))
    try:
        return {r["filename"]: r for r in db.get_all_photos()}
    finally:
        db.close()


def _events(buf: io.StringIO):
    """把输出解析成 JSON 事件，每行必须是合法 JSON / Parse every line as JSON."""
    return [json.loads(line) for line in buf.getvalue().splitlines() if line.strip()]


def _args(**kw):
    """拼命令参数 / Build a Namespace."""
    base = dict(jsonl=True, cn="", en="", latin="", files=[], top=5, pick=0)
    base.update(kw)
    return argparse.Namespace(**base)


# ------------------------------------------------------------------ set-rating

def test_set_rating_moves_then_writes_at_new_path(tmp_path, writer):
    """改为 4★：库里星级与题注更新、文件搬进 4★ 目录、元数据写在新路径、旗标清掉。"""
    from tools.cli_writeback import cmd_set_rating
    from tools.report_db import ReportDB
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", None)])
    db = ReportDB(str(tmp_path))
    db.update_photo("IMG_1", {"picked": 1})
    db.close()

    buf = io.StringIO()
    code = cmd_set_rating(_args(directory=str(tmp_path), files=["IMG_1"], rating=4), out=buf)

    assert code == 0
    row = _rows(tmp_path)["IMG_1"]
    assert row["rating"] == 4
    assert row["caption"].splitlines()[0] != "3★ 优选"      # 首行是手动改星说明
    assert "3★ 优选" in row["caption"]                        # 原说明保留在下方
    new_rel = os.path.join(_folder(4, "家燕", "Barn Swallow"), "IMG_1.CR3")
    assert os.path.normpath(row["current_path"]) == os.path.normpath(new_rel)
    assert (tmp_path / new_rel).exists()
    assert writer.ratings == [(str(tmp_path / new_rel), 4, row["caption"])]
    # 手动改星级 = 旗标作废（2026-12-17 用户拍板，与旧浏览器一致）：XMP 写「无旗标」，
    # report.db 的精选也清掉，两边不再一个有皇冠一个没有
    # A manual rating voids the flag (user's decision, as in the legacy browser):
    # the XMP gets "no flag" and report.db's pick is cleared too
    assert writer.picks == [0]
    assert row["picked"] == 0

    events = _events(buf)
    assert [e["event"] for e in events] == ["start", "result", "done"]
    assert events[1]["ok"] and events[1]["moved"] and events[1]["changed"]
    assert events[1]["path"] == str(tmp_path / new_rel)
    assert events[2]["status"] == "ok"
    assert events[2]["summary"] == {"total": 1, "changed": 1, "moved": 1, "failed": 0}


@pytest.mark.parametrize("pick", [-1, 0, 1])
def test_set_rating_writes_the_given_flag_and_still_voids_the_old_pick(tmp_path, writer, pick):
    """
    外壳打星后马上又按了 P / X：`--pick` 给出照片此刻的旗标，元数据写它而不是固定写 0；
    选片时的「精选」照样作废（用户规则：手动改星级 = 旧旗标作废）。

    P / X pressed right after a star: `--pick` carries the photo's flag of the moment and is
    what the metadata gets; the culling pick in report.db is voided all the same.
    """
    from tools.cli_writeback import cmd_set_rating
    from tools.report_db import ReportDB
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", None)])
    db = ReportDB(str(tmp_path))
    db.update_photo("IMG_1", {"picked": 1})
    db.close()

    args = _args(directory=str(tmp_path), files=["IMG_1"], rating=4, pick=pick)
    assert cmd_set_rating(args, out=io.StringIO()) == 0
    assert writer.picks == [pick]
    assert _rows(tmp_path)["IMG_1"]["picked"] == 0


def test_set_rating_parser_takes_a_flag() -> None:
    """`--pick=-1` 能解析，默认 0 / `--pick=-1` parses; the default is 0."""
    from tools.cli_writeback import add_writeback_commands
    parser = argparse.ArgumentParser()
    add_writeback_commands(parser.add_subparsers())
    base = ["set-rating", "/photos", "a.NEF", "--rating", "4"]
    assert parser.parse_args(base).pick == 0
    assert parser.parse_args([*base, "--pick=-1"]).pick == -1


def test_set_rating_unchanged_is_a_noop(tmp_path, writer):
    """星级没变：不改题注、不搬文件、不写元数据。"""
    from tools.cli_writeback import cmd_set_rating
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", None)])

    buf = io.StringIO()
    assert cmd_set_rating(_args(directory=str(tmp_path), files=["IMG_1"], rating=3), out=buf) == 0
    assert _rows(tmp_path)["IMG_1"]["caption"] == "3★ 优选"
    assert writer.ratings == []
    assert _events(buf)[1]["changed"] is False


def test_set_rating_accepts_paths_extensions_and_any_case(tmp_path, writer):
    """Birdsville 传完整路径、带扩展名或大小写不同的文件名都能找到照片。"""
    from tools.cli_writeback import cmd_set_rating
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", None),
                           ("IMG_2", 3, "家燕", "Barn Swallow", None),
                           ("IMG_3", 3, "家燕", "Barn Swallow", None)])
    abs_path = str(tmp_path / _folder(3, "家燕", "Barn Swallow") / "IMG_1.CR3")

    buf = io.StringIO()
    code = cmd_set_rating(_args(directory=str(tmp_path), rating=2,
                                files=[abs_path, "IMG_2.CR3", "img_3", "IMG_1"]), out=buf)
    assert code == 0
    rows = _rows(tmp_path)
    assert [rows[n]["rating"] for n in ("IMG_1", "IMG_2", "IMG_3")] == [2, 2, 2]
    # 同一张被点名两次只处理一次 / A photo named twice is processed once
    assert len([e for e in _events(buf) if e["event"] == "result"]) == 3


def test_set_rating_unknown_photo_is_partial(tmp_path, writer):
    """找不到的照片发 warning，整体 partial，退出码 1；其余照片照常改。"""
    from tools.cli_writeback import cmd_set_rating
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", None)])

    buf = io.StringIO()
    code = cmd_set_rating(_args(directory=str(tmp_path), rating=4,
                                files=["IMG_1", "NOPE_9"]), out=buf)
    assert code == 1
    events = _events(buf)
    assert any(e["event"] == "warning" and e.get("file") == "NOPE_9" for e in events)
    assert events[-1]["status"] == "partial"
    assert _rows(tmp_path)["IMG_1"]["rating"] == 4


def test_set_rating_moves_the_whole_burst(tmp_path, writer):
    """#173：连拍组里一张升到 4★，整组目录随组内最高星级搬。"""
    from tools.cli_writeback import cmd_set_rating
    _make_batch(tmp_path, [("B_1", 3, "家燕", "Barn Swallow", 1),
                           ("B_2", 3, "家燕", "Barn Swallow", 1)])

    assert cmd_set_rating(_args(directory=str(tmp_path), files=["B_1"], rating=4),
                          out=io.StringIO()) == 0
    rows = _rows(tmp_path)
    assert rows["B_1"]["rating"] == 4 and rows["B_2"]["rating"] == 3
    expected_dir = os.path.join(_folder(4, "家燕", "Barn Swallow"), "burst_001")
    for name in ("B_1", "B_2"):
        assert os.path.normpath(os.path.dirname(rows[name]["current_path"])) == \
            os.path.normpath(expected_dir)
        assert (tmp_path / rows[name]["current_path"]).exists()


def test_without_report_db_fails_and_creates_nothing(tmp_path, writer):
    """没选过片的目录：致命错误，且绝不新建空的 .superpicky。"""
    from tools.cli_writeback import cmd_set_rating
    buf = io.StringIO()
    code = cmd_set_rating(_args(directory=str(tmp_path), files=["IMG_1"], rating=4), out=buf)
    assert code == 1
    assert not (tmp_path / ".superpicky").exists()
    events = _events(buf)
    assert events[0]["event"] == "error" and events[0]["fatal"]
    assert events[-1] == {"event": "done", "status": "failed"}


# ------------------------------------------------------------------ species

def test_set_species_updates_db_files_metadata_and_corrections(tmp_path, writer):
    """改鸟种：库里鸟名与 has_bird 更新、文件进新鸟种目录、写元数据、记纠错样本。"""
    from tools.cli_writeback import cmd_set_species
    from tools.report_db import ReportDB
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", None)])

    buf = io.StringIO()
    code = cmd_set_species(_args(directory=str(tmp_path), files=["IMG_1"],
                                 cn="金腰燕", en="Red-rumped Swallow",
                                 latin="Cecropis daurica"), out=buf)
    assert code == 0
    row = _rows(tmp_path)["IMG_1"]
    assert (row["bird_species_cn"], row["bird_species_en"]) == ("金腰燕", "Red-rumped Swallow")
    assert row["has_bird"] == 1
    new_rel = os.path.join(_folder(3, "金腰燕", "Red-rumped Swallow"), "IMG_1.CR3")
    assert os.path.normpath(row["current_path"]) == os.path.normpath(new_rel)
    assert [p for p, _t, _o in writer.species] == [str(tmp_path / new_rel)]
    # 单一旧鸟名传给写入器，用于删除旧关键字 / The single old name is passed on
    assert writer.species[0][2]

    db = ReportDB(str(tmp_path))
    try:
        corrections = db.get_corrections()
    finally:
        db.close()
    assert len(corrections) == 1
    events = _events(buf)
    assert events[-1]["status"] == "ok"
    assert [e for e in events if e["event"] == "result"][0]["cn"] == "金腰燕"


def test_set_species_without_a_name_is_fatal(tmp_path, writer):
    """没给新鸟种（或学名查不到）时直接失败，不改任何东西。"""
    from tools.cli_writeback import cmd_set_species
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", None)])
    buf = io.StringIO()
    code = cmd_set_species(_args(directory=str(tmp_path), files=["IMG_1"],
                                 latin="Nonexistus fakeus"), out=buf)
    assert code == 1
    assert _rows(tmp_path)["IMG_1"]["bird_species_cn"] == "家燕"
    assert _events(buf)[-1]["status"] == "failed"


def test_merge_species_retags_every_photo_of_the_species(tmp_path, writer):
    """整种合并：只改源鸟种的照片，其他鸟种不动。"""
    from tools.cli_writeback import cmd_merge_species
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", None),
                           ("IMG_2", 2, "家燕", "Barn Swallow", None),
                           ("IMG_3", 3, "白鹡鸰", "White Wagtail", None)])

    buf = io.StringIO()
    code = cmd_merge_species(_args(directory=str(tmp_path), from_cn="家燕", from_en="",
                                   cn="金腰燕", en="Red-rumped Swallow"), out=buf)
    assert code == 0
    rows = _rows(tmp_path)
    assert rows["IMG_1"]["bird_species_cn"] == rows["IMG_2"]["bird_species_cn"] == "金腰燕"
    assert rows["IMG_3"]["bird_species_cn"] == "白鹡鸰"
    assert _events(buf)[-1]["summary"]["total"] == 2


@pytest.mark.parametrize("burst", [None, 7])
def test_merge_preview_names_the_folders_the_merge_then_uses(tmp_path, writer, burst):
    """预览只读；它报的文件夹必须就是随后真正合并用到的文件夹。"""
    from tools.cli_writeback import cmd_merge_species
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", burst),
                           ("IMG_2", 3, "家燕", "Barn Swallow", burst),
                           ("IMG_3", 2, "家燕", "Barn Swallow", None),
                           ("IMG_4", 3, "白鹡鸰", "White Wagtail", None)])
    names = dict(directory=str(tmp_path), from_cn="家燕", from_en="",
                 cn="金腰燕", en="Red-rumped Swallow")
    before = _rows(tmp_path)

    buf = io.StringIO()
    assert cmd_merge_species(_args(dry_run=True, **names), out=buf) == 0
    plan = [e for e in _events(buf) if e["event"] == "merge_plan"][0]
    assert (plan["photos"], plan["bursts"]) == (3, 1 if burst else 0)
    assert _rows(tmp_path) == before and not writer.species
    assert all((tmp_path / r["current_path"]).exists() for r in before.values())

    assert cmd_merge_species(_args(**names), out=io.StringIO()) == 0
    used = set()
    for name, row in _rows(tmp_path).items():
        if name != "IMG_4":
            folder = Path(row["current_path"]).parent
            used.add((folder.parent if folder.name.startswith("burst_") else folder).as_posix())
    assert set(plan["folders"]) == used


def test_merge_preview_lists_no_folder_for_photos_left_in_place(tmp_path, writer):
    """照片留在原处（都在根目录）时不列文件夹。"""
    from tools.cli_writeback import cmd_merge_species
    _make_loose_burst(tmp_path)
    buf = io.StringIO()
    cmd_merge_species(_args(directory=str(tmp_path), from_cn="家燕", from_en="", cn="金腰燕",
                            en="Red-rumped Swallow", dry_run=True), out=buf)
    plan = [e for e in _events(buf) if e["event"] == "merge_plan"][0]
    assert (plan["photos"], plan["folders"]) == (4, [])


# ------------------------------------------------------------------ reidentify

def test_reidentify_lists_candidates_and_writes_nothing(tmp_path, writer, monkeypatch):
    """重新识别只输出候选，不改库、不写元数据。"""
    import birdid.bird_identifier as bi
    from tools.cli_writeback import cmd_reidentify
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", None)])
    seen = []

    def fake_identify(path, **params):
        seen.append((path, params["top_k"]))
        return {"results": [{"cn_name": "金腰燕", "en_name": "Red-rumped Swallow",
                             "scientific_name": "Cecropis daurica", "confidence": 91.5}]}

    monkeypatch.setattr(bi, "identify_bird", fake_identify)
    buf = io.StringIO()
    assert cmd_reidentify(_args(directory=str(tmp_path), files=["IMG_1"], top=3), out=buf) == 0
    assert seen and seen[0][1] == 3 and seen[0][0].endswith("IMG_1.CR3")
    ev = [e for e in _events(buf) if e["event"] == "candidates"][0]
    assert ev["current_cn"] == "家燕"
    assert ev["candidates"] == [{"cn": "金腰燕", "en": "Red-rumped Swallow",
                                 "latin": "Cecropis daurica", "confidence": 91.5}]
    assert _rows(tmp_path)["IMG_1"]["bird_species_cn"] == "家燕"
    assert writer.species == [] and writer.ratings == []


# ------------------------------------------------------------------ dispatch

def test_main_dispatch_keeps_stdout_pure_jsonl(tmp_path):
    """
    经 main.py --cli 跑一次 set-rating --jsonl：stdout 每一行都是 JSON。

    子进程不受 conftest 的配置隔离，所以把 HOME 指到临时目录，绝不碰真实设置；
    照片只是占位文件，元数据写入失败也只影响 written，不影响库与目录。
    """
    from tools.report_db import ReportDB
    root = tmp_path / "batch"
    root.mkdir()
    (root / "IMG_1.CR3").write_bytes(b"raw")
    db = ReportDB(str(root))
    db.insert_photo({"filename": "IMG_1", "original_path": "IMG_1.CR3",
                     "current_path": "IMG_1.CR3", "rating": 2, "has_bird": 1})
    db.close()
    home = tmp_path / "home"
    home.mkdir()
    env = dict(os.environ, HOME=str(home), USERPROFILE=str(home),
               APPDATA=str(home), LOCALAPPDATA=str(home))

    proc = subprocess.run(
        [sys.executable, str(REPO_ROOT / "engine_main.py"), "--cli", "set-rating",
         str(root), "IMG_1", "--rating", "3", "--jsonl"],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
        cwd=str(REPO_ROOT), env=env,
    )
    events = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert events[0]["event"] == "start" and events[-1]["event"] == "done", proc.stderr
    # 根目录里未整理的照片不搬，只改库 / Unorganized photos stay; only the DB changes
    assert _rows(root)["IMG_1"]["rating"] == 3

    version = subprocess.run(
        [sys.executable, str(REPO_ROOT / "engine_main.py"), "--cli", "version", "--json"],
        capture_output=True, text=True, encoding="utf-8", timeout=20,
        cwd=str(REPO_ROOT), env=env,
    )
    caps = json.loads(version.stdout.strip().splitlines()[-1])["capabilities"]
    assert {"set-rating", "set-species", "merge-species", "reidentify",
            "forget-missing", "set-rating-pick"} <= set(caps)


def test_set_species_on_a_burst_reports_every_new_path(tmp_path, writer):
    """连拍组整组改鸟种：每张的结果事件都带搬完后的路径与 moved（不只第一张）。"""
    from tools.cli_writeback import cmd_set_species
    _make_batch(tmp_path, [("B_1", 3, "家燕", "Barn Swallow", 1),
                           ("B_2", 3, "家燕", "Barn Swallow", 1)])
    buf = io.StringIO()
    assert cmd_set_species(_args(directory=str(tmp_path), files=["B_1", "B_2"],
                                 cn="金腰燕", en="Red-rumped Swallow"), out=buf) == 0
    results = {e["file"]: e for e in _events(buf) if e["event"] == "result"}
    rows = _rows(tmp_path)
    for name in ("B_1", "B_2"):
        assert results[name]["moved"] is True
        assert results[name]["path"] == str(tmp_path / rows[name]["current_path"])
        assert os.path.exists(results[name]["path"])


# ------------------------------------------------------------------ forget-missing

def test_forget_missing_drops_only_records_whose_file_is_gone(tmp_path, writer):
    """
    外部浏览器删了照片后调 forget-missing：文件已不在的记录删掉；文件还在的
    记录一律保留（防误传）；库里本来就没有的名字也算成功（可重复调用）。

    After an external browser deletes photos: records whose file is gone are
    dropped; records whose file still exists are kept; unknown names are fine.
    """
    from tools.cli_writeback import cmd_forget_missing
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", None),
                           ("IMG_2", 3, "家燕", "Barn Swallow", None)])
    gone = tmp_path / _folder(3, "家燕", "Barn Swallow") / "IMG_1.CR3"
    gone.unlink()

    buf = io.StringIO()
    code = cmd_forget_missing(
        _args(directory=str(tmp_path), files=[str(gone), "IMG_2", "IMG_9"]), out=buf)

    assert code == 0
    assert set(_rows(tmp_path)) == {"IMG_2"}
    events = _events(buf)
    results = {e["file"]: e for e in events if e["event"] == "result"}
    assert results["IMG_1"]["ok"] and results["IMG_1"]["forgotten"]
    assert results["IMG_2"]["ok"] and not results["IMG_2"]["forgotten"]
    assert events[-1]["status"] == "ok"
    assert events[-1]["summary"] == {"total": 2, "forgotten": 1, "kept": 1, "failed": 0}
    assert writer.ratings == [] and writer.species == []


# ---------------------------------------------------------------- --files-from

@pytest.mark.parametrize("command, extra", [
    ("set-rating", ["--rating", "4"]),
    ("set-species", ["--cn", "金腰燕", "--en", "Red-rumped Swallow"]),
    ("mark-no-bird", []),
    ("reidentify", []),
    ("forget-missing", []),
])
def test_files_from_names_the_photos(tmp_path, writer, monkeypatch, command, extra):
    """
    照片很多时命令行放不下（Windows 上限约 3.2 万字符，os error 206），改从 JSON 文件读；
    五个按照片操作的命令都要认，中文路径不乱码。

    Thousands of paths do not fit a Windows command line (os error 206), so they are read
    from a JSON file; every per-photo command takes it, Chinese paths included.
    """
    import birdid.bird_identifier as bi
    import superpicky_cli
    import tools.cli_writeback as wb

    monkeypatch.setattr(bi, "identify_bird", lambda path, **_: {"results": []})
    root = tmp_path / "照片"
    names = [f"图_{i}" for i in range(3)]
    _make_batch(root, [(n, 3, "家燕", "Barn Swallow", None) for n in names])
    listing = tmp_path / "清单.json"
    listing.write_text(json.dumps([str(root / f"{n}.CR3") for n in names], ensure_ascii=False),
                       encoding="utf-8")

    args = superpicky_cli.build_parser().parse_args(
        [command, str(root), "--files-from", str(listing), *extra, "--jsonl"])
    buf = io.StringIO()
    code = getattr(wb, "cmd_" + command.replace("-", "_"))(args, out=buf)

    events = _events(buf)
    assert code == 0, events
    assert events[0]["total"] == 3
    assert {e["file"] for e in events[1:-1]} == set(names)


@pytest.mark.parametrize("content", [None, "not json", '{"a": 1}', "[1]", "[]"])
def test_bad_or_empty_photo_list_is_fatal(tmp_path, writer, content):
    """清单读不出、格式不对或一张都没有：报错，不动照片 / A bad or empty list changes nothing."""
    from tools.cli_writeback import cmd_set_rating
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", None)])
    listing = tmp_path / "list.json"
    if content is not None:
        listing.write_text(content, encoding="utf-8")

    buf = io.StringIO()
    args = _args(directory=str(tmp_path), files_from=str(listing), rating=4)
    assert cmd_set_rating(args, out=buf) == 1
    events = _events(buf)
    assert events[0]["event"] == "error" and events[0]["fatal"]
    assert events[-1]["status"] == "failed"
    assert _rows(tmp_path)["IMG_1"]["rating"] == 3


def test_files_from_is_advertised_and_required():
    """外壳按能力判断；锁文件也要求它 / Advertised by the engine, required by the lock file."""
    import superpicky_cli
    out = io.StringIO()
    superpicky_cli.cmd_version(argparse.Namespace(json=True), out=out)
    assert "files-from" in json.loads(out.getvalue())["capabilities"]
    lock = json.loads((Path(__file__).resolve().parent.parent / "app" / "engine.lock.json")
                      .read_text(encoding="utf-8"))
    assert "files-from" in lock["required_capabilities"]


# ------------------------------------------------- 没有 burst_ 目录的连拍组 / loose bursts

def _make_loose_burst(root: Path, folder: str = "", rating: int = 3):
    """
    建一个连拍组没有归进 burst_NNN 的批次：三张连拍 + 一张单拍，都放在 folder 下
    （空串 = 根目录，即 `process --no-organize` 的结果）。

    A batch whose burst was never filed into a burst_NNN folder: three burst frames
    and one single, all in ``folder`` ("" = the root, as `process --no-organize` leaves it).
    """
    from tools.report_db import ReportDB
    os.makedirs(root / folder, exist_ok=True)
    db = ReportDB(str(root))
    for name, burst in (("B_1", 7), ("B_2", 7), ("B_3", 7), ("S_1", None)):
        rel = os.path.join(folder, f"{name}.CR3")
        (root / rel).write_bytes(name.encode())
        db.insert_photo({
            "filename": name, "original_path": f"{name}.CR3", "current_path": rel,
            "rating": rating, "has_bird": 1, "bird_species_cn": "家燕",
            "bird_species_en": "Barn Swallow", "birdid_confidence": 61.0, "burst_id": burst,
        })
    db.close()


def _run_species(command: str, root: Path, files):
    """跑 set-species 或 merge-species，返回 (退出码, 事件) / Run either command."""
    from tools import cli_writeback
    buf = io.StringIO()
    names = dict(directory=str(root), cn="金腰燕", en="Red-rumped Swallow")
    if command == "merge":
        code = cli_writeback.cmd_merge_species(
            _args(from_cn="家燕", from_en="Barn Swallow", **names), out=buf)
    else:
        code = cli_writeback.cmd_set_species(_args(files=files, **names), out=buf)
    return code, _events(buf)


@pytest.mark.parametrize("command", ["set", "merge"])
def test_unorganized_burst_changes_every_frame_in_place(tmp_path, writer, command):
    """不整理目录的连拍组：每张都改库、写元数据、上锁，文件不动，计入 db_only。"""
    from core.species_locks import load_species_locks
    _make_loose_burst(tmp_path)

    code, events = _run_species(command, tmp_path, ["B_1", "B_2", "B_3", "S_1"])

    assert code == 0
    rows = _rows(tmp_path)
    assert {n: r["bird_species_cn"] for n, r in rows.items()} == dict.fromkeys(rows, "金腰燕")
    assert {r["bird_species_en"] for r in rows.values()} == {"Red-rumped Swallow"}
    assert all(r["species_locked"] == 1 and r["birdid_confidence"] == 100 for r in rows.values())
    for name, row in rows.items():
        assert row["current_path"] == f"{name}.CR3"
        assert (tmp_path / f"{name}.CR3").read_bytes() == name.encode()
    summary = events[-1]["summary"]
    assert (summary["db_only"], summary["moved"], summary["failed"]) == (4, 0, 0)
    assert sorted(p for p, _t, _o in writer.species) == [
        str(tmp_path / f"{n}.CR3") for n in sorted(rows)]
    assert {v["cn"] for v in load_species_locks(str(tmp_path)).values()} == {"金腰燕"}


def test_unorganized_burst_changes_frames_that_were_not_named(tmp_path, writer):
    """只点名组内一张，整组仍一起改（与已整理的连拍组一致），组外的单拍不动。"""
    _make_loose_burst(tmp_path)
    code, events = _run_species("set", tmp_path, ["B_2"])
    assert code == 0
    assert {n: r["bird_species_cn"] for n, r in _rows(tmp_path).items()} == {
        "B_1": "金腰燕", "B_2": "金腰燕", "B_3": "金腰燕", "S_1": "家燕"}
    assert len(writer.species) == 3
    assert events[-1]["summary"]["db_only"] == 1


@pytest.mark.parametrize("command", ["set", "merge"])
def test_organized_burst_without_a_burst_folder_moves_frame_by_frame(tmp_path, writer, command):
    """整理过但没建 burst_ 目录（关了连拍子目录 / 不足 4 张）：逐张搬到新鸟种目录。"""
    _make_loose_burst(tmp_path, _folder(3, "家燕", "Barn Swallow"))
    code, events = _run_species(command, tmp_path, ["B_1", "B_2", "B_3", "S_1"])
    assert code == 0
    target = _folder(3, "金腰燕", "Red-rumped Swallow")
    for name, row in _rows(tmp_path).items():
        assert row["bird_species_cn"] == "金腰燕"
        assert row["current_path"] == os.path.join(target, f"{name}.CR3")
        assert (tmp_path / row["current_path"]).exists()
    assert events[-1]["summary"]["moved"] == 4
    assert all(e["moved"] for e in events if e["event"] == "result")


def test_loose_burst_reports_only_the_frame_that_could_not_move(tmp_path, writer):
    """逐张搬时有一张撞同名：只有它失败，且旧鸟名不得被锁成 100%。"""
    from core.species_locks import load_species_locks
    _make_loose_burst(tmp_path, _folder(3, "家燕", "Barn Swallow"))
    target = tmp_path / _folder(3, "金腰燕", "Red-rumped Swallow")
    target.mkdir(parents=True)
    (target / "B_2.CR3").write_bytes(b"other")

    code, events = _run_species("set", tmp_path, ["B_1", "B_2", "B_3"])

    assert code != 0
    results = {e["file"]: e for e in events if e["event"] == "result"}
    assert {n: e["ok"] for n, e in results.items()} == {"B_1": True, "B_2": False, "B_3": True}
    assert results["B_2"]["error"] == "target_exists"
    row = _rows(tmp_path)["B_2"]
    assert row["bird_species_cn"] == "家燕" and row["birdid_confidence"] == 61.0
    assert not row["species_locked"]
    assert set(load_species_locks(str(tmp_path))) == {"b_1", "b_3"}
    assert (target / "B_2.CR3").read_bytes() == b"other"


def test_loose_burst_still_changes_when_the_first_frame_is_gone(tmp_path, writer):
    """第一张的文件已被删：它报 source_missing，其余照改。"""
    _make_loose_burst(tmp_path)
    (tmp_path / "B_1.CR3").unlink()
    code, events = _run_species("set", tmp_path, ["B_1", "B_2", "B_3"])
    assert code != 0
    results = {e["file"]: e.get("error") for e in events if e["event"] == "result"}
    assert results == {"B_1": "source_missing", "B_2": None, "B_3": None}
    rows = _rows(tmp_path)
    assert rows["B_1"]["bird_species_cn"] == "家燕" and not rows["B_1"]["species_locked"]
    assert rows["B_2"]["bird_species_cn"] == rows["B_3"]["bird_species_cn"] == "金腰燕"


@pytest.mark.parametrize("command", ["set", "merge"])
@pytest.mark.parametrize("case", ["layout", "target"])
def test_burst_folder_that_cannot_move_fails_for_every_frame(tmp_path, writer, command, case):
    """burst_ 目录层级不对、或目标已有同名目录：组内每张都报失败，不改名、不上锁。"""
    if case == "layout":
        _make_loose_burst(tmp_path, os.path.join("随手放", "burst_007"))
        reason = "unexpected_layout"
    else:
        _make_loose_burst(tmp_path, os.path.join(_folder(3, "家燕", "Barn Swallow"), "burst_007"))
        (tmp_path / _folder(3, "金腰燕", "Red-rumped Swallow") / "burst_007").mkdir(parents=True)
        reason = "target_exists"

    code, events = _run_species(command, tmp_path, ["B_1", "B_2", "B_3"])

    assert code != 0
    burst = {e["file"]: e for e in events
             if e["event"] == "result" and e["file"].startswith("B_")}
    assert {n: (e["ok"], e.get("error")) for n, e in burst.items()} == dict.fromkeys(
        ("B_1", "B_2", "B_3"), (False, reason))
    assert events[-1]["summary"]["failed"] == 3
    for name, row in _rows(tmp_path).items():
        if name.startswith("B_"):
            assert row["bird_species_cn"] == "家燕" and row["birdid_confidence"] == 61.0
            assert not row["species_locked"]
            assert (tmp_path / row["current_path"]).exists()


@pytest.mark.parametrize("folder", ["burst_trip", os.path.join("burst_trip", "raw")])
def test_batch_folder_named_like_a_burst_is_not_a_burst_folder(tmp_path, writer, folder):
    """批次文件夹自己（或它的上级）叫 burst_…：照片在根目录，只改库，不算失败。"""
    root = tmp_path / folder
    root.mkdir(parents=True)
    _make_loose_burst(root)

    code, events = _run_species("set", root, ["B_1", "B_2", "B_3"])

    assert code == 0
    assert events[-1]["summary"]["failed"] == 0
    for name, row in _rows(root).items():
        if name.startswith("B_"):
            assert row["bird_species_cn"] == "金腰燕" and row["current_path"] == f"{name}.CR3"
