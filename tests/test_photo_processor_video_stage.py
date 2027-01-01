# -*- coding: utf-8 -*-
"""
主选片流程视频自动联动（PhotoProcessor._process_directory_videos）回归测试。
Regression tests for in-run automatic video processing gated by video_auto_process_in_main.
"""

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from core.folder_layout import LAYOUT_FLAT
from core.photo_processor import PhotoProcessor


def _make_stub_processor(dir_path: Path, *, enabled: bool, layout: str = "rating-first"):
    proc = object.__new__(PhotoProcessor)
    proc.dir_path = str(dir_path)
    proc.stats = {}
    proc.i18n = MagicMock()
    proc.i18n.t.side_effect = lambda key, **kw: key
    proc._log = MagicMock()
    proc._status = MagicMock()
    proc._is_cancelled = lambda: False
    proc.config = SimpleNamespace(
        video_auto_process_in_main=enabled,
        folder_layout=layout,
        config={
            "video_max_frames": 30,
            "video_yolo_threshold": 0.5,
            "video_min_segment_frames": 2,
            "video_species_mode": "instant",
            "video_enable_species_id": True,
            "video_enable_flight": False,
        },
    )
    return proc


def test_video_stage_skips_when_disabled_or_flat(tmp_path: Path) -> None:
    """开关关闭或扁平布局时不调用 VideoBatchEngine。"""
    (tmp_path / "clip1.mp4").write_bytes(b"fake-mp4")

    with patch("core.video_batch_engine.VideoBatchEngine") as mock_cls:
        proc_off = _make_stub_processor(tmp_path, enabled=False)
        proc_off._process_directory_videos(organize_files=True)
        mock_cls.assert_not_called()

        proc_flat = _make_stub_processor(tmp_path, enabled=True, layout=LAYOUT_FLAT)
        proc_flat._process_directory_videos(organize_files=True)
        mock_cls.assert_not_called()


def test_video_stage_runs_and_merges_stats_when_enabled(tmp_path: Path) -> None:
    """开启 video_auto_process_in_main 时自动调用 VideoBatchEngine 并合并统计。"""
    clip = tmp_path / "clip1.mp4"
    clip.write_bytes(b"fake-mp4")

    fake_stats = SimpleNamespace(
        total=1,
        organized=1,
        failed=0,
        species_counts={"笑翠鸟": 1},
        total_wall_ms=1500.0,
    )
    fake_engine = MagicMock()
    fake_engine.process.return_value = fake_stats

    with patch("core.video_batch_engine.VideoBatchEngine", return_value=fake_engine) as mock_cls:
        proc = _make_stub_processor(tmp_path, enabled=True)
        proc._process_directory_videos(organize_files=True)

        mock_cls.assert_called_once()
        _, kwargs = fake_engine.process.call_args
        assert kwargs["video_paths"] == [str(clip)]
        assert proc.stats["video_total"] == 1
        assert proc.stats["video_organized"] == 1
        assert proc.stats["video_species_counts"] == {"笑翠鸟": 1}
