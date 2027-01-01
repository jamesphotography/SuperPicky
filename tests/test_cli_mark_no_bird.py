# -*- coding: utf-8 -*-
"""
mark-no-bird 命令：把 AI 误认成鸟的照片标为「不是鸟」。

库（has_bird / 鸟种 / 星级 / 精选）、文件目录、文件里的鸟名、人工确认的鸟种锁必须一起变，
漏一样错的鸟种就会留在报告、Lightroom 或下一次选片里。

The mark-no-bird command: DB, folder, file metadata and the confirmed-species lock
must all change together, or the wrong species survives somewhere.
"""
import io
import os

from test_cli_writeback import FakeWriter, _args, _events, _folder, _make_batch, _rows, writer  # noqa: F401


def _run(root, files):
    """跑命令，返回 (退出码, 事件) / Run the command; returns (exit code, events)."""
    from tools.cli_writeback import cmd_mark_no_bird
    buf = io.StringIO()
    code = cmd_mark_no_bird(_args(directory=str(root), files=files), out=buf)
    return code, _events(buf)


def test_marks_db_folder_metadata_and_drops_the_lock(tmp_path, writer, monkeypatch):  # noqa: F811
    """库、目录、元数据、鸟种锁一起变；其他照片不受影响。"""
    from core.species_locks import load_species_locks, record_species_locks
    from tools.report_db import ReportDB
    cleared = []
    monkeypatch.setattr(
        FakeWriter, "clear_species_metadata",
        lambda self, path, old_title=None, write_keywords=False: cleared.append((path, old_title)) or True,
        raising=False)
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", None),
                           ("IMG_2", 3, "家燕", "Barn Swallow", None)])
    db = ReportDB(str(tmp_path))
    db.update_photo("IMG_1", {"picked": 1, "species_locked": 1, "alt_species_cn": "金腰燕"})
    db.close()
    record_species_locks(str(tmp_path), ["IMG_1", "IMG_2"], "家燕", "Barn Swallow")

    code, events = _run(tmp_path, ["IMG_1"])

    assert code == 0, events
    row = _rows(tmp_path)["IMG_1"]
    assert (row["has_bird"], row["rating"], row["picked"], row["species_locked"]) == (0, -1, 0, 0)
    assert not any(row[k] for k in ("bird_species_cn", "bird_species_en", "alt_species_cn"))
    assert "3★ 优选" in row["caption"] and row["caption"] != "3★ 优选"
    new_path = tmp_path / _folder(-1, "", "") / "IMG_1.CR3"
    assert new_path.exists()
    assert [p for p, _ in cleared] == [str(new_path)]
    assert cleared[0][1] in ("家燕", "Barn Swallow")
    assert writer.ratings == [(str(new_path), -1, row["caption"])]
    assert set(load_species_locks(str(tmp_path))) == {"img_2"}
    assert _rows(tmp_path)["IMG_2"]["bird_species_cn"] == "家燕"
    result = events[1]
    assert result["ok"] and result["moved"] and os.path.normpath(result["path"]) == str(new_path)


def test_only_the_named_burst_frame_changes_and_species_change_undoes_it(tmp_path, writer, monkeypatch):  # noqa: F811
    """连拍逐张判断，不扩散；改成某个鸟种就是撤销。"""
    from tools.cli_writeback import cmd_set_species
    monkeypatch.setattr(FakeWriter, "clear_species_metadata", lambda self, *a, **k: True, raising=False)
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", 1), ("IMG_2", 2, "家燕", "Barn Swallow", 1),
                           ("IMG_3", 3, "家燕", "Barn Swallow", None)])
    assert _run(tmp_path, ["IMG_1", "IMG_3"])[0] == 0
    rows = _rows(tmp_path)
    assert [rows[n]["has_bird"] for n in ("IMG_1", "IMG_2", "IMG_3")] == [0, 1, 0]

    assert cmd_set_species(_args(directory=str(tmp_path), files=["IMG_3"], cn="金腰燕",
                                 en="Red-rumped Swallow"), out=io.StringIO()) == 0
    row = _rows(tmp_path)["IMG_3"]
    assert row["has_bird"] == 1 and row["bird_species_cn"] == "金腰燕"


def test_metadata_failure_is_reported(tmp_path, writer, monkeypatch):  # noqa: F811
    """文件里的鸟名没清掉时必须报失败，不能说成功。"""
    monkeypatch.setattr(FakeWriter, "clear_species_metadata", lambda self, *a, **k: False, raising=False)
    _make_batch(tmp_path, [("IMG_1", 3, "家燕", "Barn Swallow", None)])
    code, events = _run(tmp_path, ["IMG_1", "NOPE"])
    assert code == 1 and events[-1]["status"] == "partial"
    result = next(e for e in events if e["event"] == "result")
    assert result["ok"] is False and result["error"] == "write_failed"


def test_companion_jpeg_outside_the_folder_is_left_alone(tmp_path, writer, monkeypatch):  # noqa: F811
    """库里的配套 JPEG 指到批次目录外时不写它（库可能是别人给的）。"""
    from tools.report_db import ReportDB
    touched = []
    monkeypatch.setattr(FakeWriter, "clear_species_metadata",
                        lambda self, path, **k: touched.append(path) or True, raising=False)
    root, outside = tmp_path / "batch", tmp_path / "private.jpg"
    root.mkdir()
    outside.write_bytes(b"jpg")
    _make_batch(root, [("IMG_1", 3, "家燕", "Barn Swallow", None)])
    db = ReportDB(str(root))
    db.update_photo("IMG_1", {"temp_jpeg_path": os.path.join("..", "private.jpg")})
    db.close()
    assert _run(root, ["IMG_1"])[0] == 0
    assert outside.exists(), "the file must not be moved into the batch"
    assert len(touched) == 1 and "private.jpg" not in touched[0]
    assert not any("private.jpg" in path for path, _, _ in writer.ratings)


def test_clearing_removes_the_tags_instead_of_leaving_empty_ones(tmp_path):
    """
    清鸟名用真 exiftool 验证：边车里不能留空标题 / 空白关键字，重复清理也算成功。

    With the real exiftool: no empty title or blank keyword stays in the sidecar, and
    clearing again still succeeds.
    """
    import pytest
    from tools.exiftool_manager import get_exiftool_manager
    try:
        mgr = get_exiftool_manager()
    except RuntimeError as e:
        pytest.skip(f"exiftool unavailable: {e}")
    raw = tmp_path / "IMG_1.NEF"
    raw.write_bytes(b"raw")
    assert mgr.clear_species_metadata(str(raw), old_title="家燕", write_keywords=True)
    assert mgr.update_species_metadata(str(raw), "家燕", write_keywords=True)
    sidecar = tmp_path / "IMG_1.xmp"
    assert "家燕" in sidecar.read_text(encoding="utf-8")
    for _ in range(2):
        assert mgr.clear_species_metadata(str(raw), old_title="家燕", write_keywords=True)
        text = sidecar.read_text(encoding="utf-8")
        assert "dc:title" not in text and "dc:subject" not in text
