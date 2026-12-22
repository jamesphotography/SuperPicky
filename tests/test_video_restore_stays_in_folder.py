# -*- coding: utf-8 -*-
"""重置要把归类过的视频移回原位、恢复原名，而且绝不碰照片文件夹以外的文件。

归类清单随照片文件夹走，可能是别人给的，里面的路径不可全信。

Reset puts organized videos back under their original names and never touches a file
outside the photo folder: the manifest travels with the folder and cannot be trusted.
"""
import json
import os
from pathlib import Path
from typing import Any, List, Optional

import pytest

from core.directory_reset import reset_single_directory
from tools.i18n import get_i18n
from tools.video_organizer import (
    VIDEO_MANIFEST_NAME,
    OrganizeResult,
    record_organized_results,
    restore_organized_videos,
)

NAME = "白鹭_20261010_飞行.mp4"


class _ExifTool:
    """重置用到的 ExifTool 接口，不做任何事。/ The ExifTool calls a reset makes, as no-ops."""

    def restore_files_from_manifest(self, *_a: Any, **_k: Any) -> dict:
        return {"restored": 0, "failed": 0, "not_found": 0}


def _link(link: Path, target: Path, directory: bool = False) -> None:
    try:
        link.symlink_to(target, target_is_directory=directory)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks unavailable")


def _write(root: Path, entries: Any) -> Path:
    manifest = root / VIDEO_MANIFEST_NAME
    manifest.write_text(json.dumps({"version": 1, "entries": entries}, ensure_ascii=False),
                        encoding="utf-8")
    return manifest


def _organized(root: Path) -> Path:
    """一个已归类的视频和它的清单。/ One organized video with its manifest."""
    video = root / "白鹭" / NAME
    video.parent.mkdir(parents=True)
    video.write_bytes(b"clip")
    assert record_organized_results([OrganizeResult(
        source_path=str(root / "飞行.mp4"), target_video_path=str(video), success=True)])
    return video


@pytest.fixture
def root(tmp_path: Path) -> Path:
    folder = tmp_path / "照片"
    folder.mkdir()
    return folder


def _reset(root: Path, **kwargs: Any) -> List[str]:
    log: List[str] = []
    reset_single_directory(str(root), get_i18n(), log.append, exiftool_mgr=_ExifTool(), **kwargs)
    return log


@pytest.mark.parametrize("quick", [False, True])
def test_reset_puts_videos_back_under_their_own_names(root: Path, quick: bool) -> None:
    _organized(root)
    _reset(root, skip_exif_reset=quick)
    assert (root / "飞行.mp4").read_bytes() == b"clip"
    assert sorted(p.name for p in root.iterdir()) == ["飞行.mp4"]


def test_restore_works_after_the_folder_was_moved(root: Path, tmp_path: Path) -> None:
    _organized(root)
    moved = tmp_path / "备份盘"
    root.rename(moved)
    assert restore_organized_videos(str(moved))["restored"] == 1
    assert (moved / "飞行.mp4").read_bytes() == b"clip"
    assert not root.exists()


def test_restore_reads_a_manifest_written_on_windows(root: Path) -> None:
    video = root / "白鹭" / NAME
    video.parent.mkdir()
    video.write_bytes(b"clip")
    _write(root, [{"original": "D:\\鸟\\飞行.mp4", "video": f"D:\\鸟\\白鹭\\{NAME}"}])
    assert restore_organized_videos(str(root))["restored"] == 1
    assert (root / "飞行.mp4").read_bytes() == b"clip"


@pytest.mark.parametrize("srt", [None, "outside"])
def test_outside_files_are_never_moved_or_deleted(
        root: Path, tmp_path: Path, srt: Optional[str]) -> None:
    other = tmp_path / "别处"
    (other / "白鹭").mkdir(parents=True)
    victim = other / "白鹭" / "a.mp4"
    victim.write_bytes(b"mine")
    subtitle = other / "白鹭" / "a.srt"
    subtitle.write_bytes(b"srt")
    empty = other / "空"
    empty.mkdir()
    entries = [
        {"original": str(root / "a.mp4"), "video": str(victim)},
        {"original": str(other / "b.mp4"), "video": str(victim)},
        {"original": str(root / "a.mp4"),
         "video": os.path.join(str(root), "..", "别处", "白鹭", "a.mp4")},
        {"original": str(root / "c.mp4"), "video": str(empty / "c.mp4")},
    ]
    for entry in entries:
        entry["srt"] = str(subtitle) if srt else None
    _write(root, entries)
    assert restore_organized_videos(str(root))["restored"] == 0
    assert victim.read_bytes() == b"mine"
    assert subtitle.read_bytes() == b"srt"
    assert empty.is_dir()
    assert not (root / "a.mp4").exists() and not (other / "b.mp4").exists()


def test_a_linked_species_folder_is_left_alone(root: Path, tmp_path: Path) -> None:
    other = tmp_path / "别处"
    other.mkdir()
    (other / NAME).write_bytes(b"mine")
    _link(root / "白鹭", other, directory=True)
    _write(root, [{"original": str(root / "飞行.mp4"), "video": str(root / "白鹭" / NAME),
                   "srt": str(root / "白鹭" / "x.srt")}])
    assert restore_organized_videos(str(root))["restored"] == 0
    assert (other / NAME).read_bytes() == b"mine"


def test_only_videos_can_be_moved(root: Path) -> None:
    """清单不能借机改名或搬走照片和数据库。/ The manifest cannot rename photos or the database."""
    hidden = root / ".superpicky"
    hidden.mkdir()
    (hidden / "report.db").write_bytes(b"db")
    (hidden / "x.mp4").write_bytes(b"x")
    (root / "白鹭").mkdir()
    (root / "白鹭" / "A.NEF").write_bytes(b"raw")
    _write(root, [
        {"original": str(root / "r.db"), "video": str(hidden / "report.db")},
        {"original": str(root / "x.mp4"), "video": str(hidden / "x.mp4")},
        {"original": str(root / "B.NEF"), "video": str(root / "白鹭" / "A.NEF")},
        {"original": str(root / "B.mp4"), "video": str(root / "白鹭" / "A.NEF"),
         "srt": str(root / "白鹭" / "A.NEF")},
    ])
    assert restore_organized_videos(str(root))["restored"] == 0
    assert (hidden / "report.db").exists() and (hidden / "x.mp4").exists()
    assert (root / "白鹭" / "A.NEF").read_bytes() == b"raw"


@pytest.mark.parametrize("name", [
    "..\\..\\别处\\a.mp4", "C:\\别处\\a.mp4", "C:a.mp4", "\\\\server\\share\\a.mp4",
])
def test_windows_never_reads_a_name_as_a_path(
        root: Path, monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    """按 Mac 写法解析出的「文件名」到了 Windows 可能是一条路径，必须拒绝。

    A single name in a Mac-style path can be a whole path on Windows; refuse it.
    """
    from tools import video_organizer

    monkeypatch.setattr(video_organizer, "_ON_WINDOWS", True)
    video = root / "白鹭" / NAME
    video.parent.mkdir()
    video.write_bytes(b"clip")
    odd = root / "白鹭" / name
    if os.name != "nt":
        odd.write_bytes(b"clip")
    _write(root, [{"original": f"/x/{name}", "video": f"/x/白鹭/{NAME}"},
                  {"original": "/x/b.mp4", "video": f"/x/白鹭/{name}"}])
    assert restore_organized_videos(str(root))["restored"] == 0
    assert video.read_bytes() == b"clip"


def test_never_overwrites_the_original_place(root: Path, tmp_path: Path) -> None:
    video = _organized(root)
    _link(root / "飞行.mp4", tmp_path / "不存在.mp4")  # 断开的链接也算占用 / a dangling link counts
    assert restore_organized_videos(str(root))["restored"] == 0
    assert video.read_bytes() == b"clip"
    assert (root / "飞行.mp4").is_symlink()


def test_old_manifest_subtitle_is_removed(root: Path) -> None:
    """4.3 的清单带字幕路径。/ Manifests from 4.3 also list the subtitle."""
    video = root / "白鹭" / NAME
    video.parent.mkdir()
    video.write_bytes(b"clip")
    video.with_suffix(".srt").write_bytes(b"srt")
    _write(root, [{"original": str(root / "飞行.mp4"), "video": str(video),
                   "srt": str(video.with_suffix(".srt"))}])
    stats = restore_organized_videos(str(root))
    assert (stats["restored"], stats["srt_removed"], stats["dirs_removed"]) == (1, 1, 1)
    assert sorted(p.name for p in root.iterdir()) == ["飞行.mp4"]


@pytest.mark.parametrize("entries", [None, "x", {"a": 1}, ["x", None, {"original": 1, "video": []}]])
def test_broken_manifest_does_not_stop_the_reset(root: Path, entries: Any) -> None:
    (root / "a.mp4").write_bytes(b"clip")
    _write(root, entries)
    _reset(root)
    assert (root / "a.mp4").read_bytes() == b"clip"


def test_recording_never_writes_through_a_linked_manifest(root: Path, tmp_path: Path) -> None:
    victim = tmp_path / "别处.json"
    victim.write_text('{"mine": 1}', encoding="utf-8")
    _link(root / VIDEO_MANIFEST_NAME, victim)
    _organized(root)
    assert victim.read_text(encoding="utf-8") == '{"mine": 1}'
    assert restore_organized_videos(str(root))["restored"] == 1


def test_main_flow_does_not_organize_into_a_linked_folder(
        root: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """选片时自动归类视频也不能写出照片文件夹。/ In-run organizing stays inside too."""
    from types import SimpleNamespace

    import core.video_analyzer
    from core.video_batch_engine import VideoBatchEngine
    from tools import video_organizer

    outside = tmp_path / "别处"
    outside.mkdir()
    clip = root / "飞行.mp4"
    clip.write_bytes(b"clip")
    _link(root / video_organizer.sanitize_path_component(get_i18n().t("video.folder_no_bird")),
          outside, directory=True)

    class _Analyzer:
        def __init__(self, **_k: Any) -> None: ...

        def analyze(self, *_a: Any, **_k: Any) -> Any:
            return SimpleNamespace(cancelled=False, segments=[])

    monkeypatch.setattr(core.video_analyzer, "VideoAnalyzer", _Analyzer)
    monkeypatch.setattr(video_organizer, "_locate_exiftool", lambda: None)
    engine = VideoBatchEngine()
    engine._yolo = object()
    monkeypatch.setattr(engine, "_lazy_load_models", lambda *_a: None)
    monkeypatch.setattr(engine, "_log_summary", lambda *_a: None)
    assert engine.process([str(clip)]).organized == 0
    assert clip.read_bytes() == b"clip"
    assert list(outside.iterdir()) == []
