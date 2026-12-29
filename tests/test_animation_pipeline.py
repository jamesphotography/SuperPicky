# -*- coding: utf-8 -*-
"""动图分析与出图（识别用假实现）/ animation analysis and export with a fake detector."""
import io
import os

import cv2
import numpy as np
import pytest
from PIL import Image

from core.animation.pipeline import AnimationError, Animator, Cancelled, _palette


class FakeBirds:
    """鸟是一块固定纹理，位置按文件名里的平移量 / a textured square moved as the file name says."""

    def __init__(self):
        self.shifts, self.wrong_eye, self.no_eye, self.pose_calls = {}, set(), set(), 0

    def boxes(self, rgb):
        dx, dy = self.shifts[rgb[0, 0, 0]]
        return [(0.9, (200.0 + dx, 150.0 + dy, 600.0 + dx, 450.0 + dy))]

    def pose(self, rgb, box):
        self.pose_calls += 1
        key = rgb[0, 0, 0]
        dx, dy = self.shifts[key]
        if key in self.wrong_eye:
            return (560.0 + dx, 420.0 + dy), 0.9, (600.0 + dx, 420.0 + dy)
        return (350.0 + dx, 260.0 + dy), 0.0 if key in self.no_eye else 0.9, (300.0 + dx, 270.0 + dy)


@pytest.fixture
def clip(tmp_path):
    fake = FakeBirds()
    base = cv2.GaussianBlur(np.random.default_rng(3).integers(0, 255, (600, 800)).astype(np.float32), (0, 0), 3)
    paths = []
    for i, (dx, dy) in enumerate([(0, 0), (12, 5), (25, -4), (31, 8)]):
        img = cv2.warpAffine(base, np.float32([[1, 0, dx], [0, 1, dy]]), (800, 600),
                             borderMode=cv2.BORDER_REFLECT).astype(np.uint8)
        img[0, 0] = i
        path = tmp_path / f"帧_{i}.png"  # 中文路径 / non-ASCII path
        Image.fromarray(np.dstack([img] * 3)).save(path)
        fake.shifts[i] = (dx, dy)
        paths.append(str(path))
    return fake, paths


def animator(fake):
    return Animator(load=lambda p: np.array(Image.open(p).convert("RGB")), boxes=fake.boxes, pose=fake.pose)


def eye_px(frame, size=(800, 600)):
    return np.array(frame["eye"]) * size


def test_analyze_returns_rects_that_follow_the_bird(clip):
    fake, paths = clip
    result = animator(fake).analyze(paths)
    assert [f["status"] for f in result["frames"]] == ["ok"] * 4
    xs = [f["rect"][0] * 800 for f in result["frames"]]
    assert np.allclose(np.diff(xs), [12, 13, 6], atol=0.5)
    assert (result["usable"], result["width"], result["height"]) == (4, 800, 600)


def test_clicked_eye_redoes_registration_and_second_call_skips_the_models(clip):
    fake, paths = clip
    fake.wrong_eye.add(2)
    anim = animator(fake)
    anim.analyze(paths)
    calls = fake.pose_calls
    result = anim.analyze(paths, edits={paths[2]: ((350 + 25) / 800, (260 - 4) / 600)})
    assert fake.pose_calls == calls
    assert result["frames"][2]["manual"] is True
    assert np.allclose(eye_px(result["frames"][2]), [375, 256], atol=1.0)
    assert np.allclose(eye_px(result["frames"][3]) - eye_px(result["frames"][2]), [6, 12], atol=0.5)


def test_missing_eye_is_left_out_until_clicked_and_removed_frames_are_skipped(clip):
    fake, paths = clip
    fake.no_eye.add(1)
    anim = animator(fake)
    result = anim.analyze(paths, removed=[paths[3]])
    assert [f["status"] for f in result["frames"]] == ["ok", "no_eye", "ok", "removed"]
    assert result["usable"] == 2 and result["frames"][1]["rect"] is None
    again = anim.analyze(paths, edits={paths[1]: (362 / 800, 265 / 600)})
    assert [f["status"] for f in again["frames"]] == ["ok"] * 4


def test_render_writes_a_looping_gif_and_never_overwrites(clip, tmp_path):
    fake, paths = clip
    anim = animator(fake)
    out = tmp_path / "导出"
    first = anim.render(paths, str(out), aspect="4:5", long_edge=250, fps=8)
    with Image.open(first) as gif:
        assert gif.size == (200, 250) and gif.info["loop"] == 0
        # 对齐后相同的帧会被编码器合并、时长相加 / identical aligned frames are merged with summed time
        total = 0
        for i in range(gif.n_frames):
            gif.seek(i)
            total += gif.info["duration"]
        # GIF 时长按 10ms 取整 / GIF stores durations in 10 ms steps
        assert 4 * 120 <= total <= 4 * 130
    second = anim.render(paths, str(out), aspect="4:5", long_edge=250, fps=8)
    assert second != first and os.path.exists(first)
    assert not [p for p in os.listdir(out) if p.endswith(".part")]


def test_errors_and_cancel(clip, tmp_path):
    fake, paths = clip
    anim = animator(fake)
    with pytest.raises(AnimationError, match="too_few"):
        anim.render(paths, str(tmp_path), removed=paths[1:])
    with pytest.raises(AnimationError, match="too_many"):
        anim.analyze(paths * 26)
    with pytest.raises(Cancelled):
        anim.render(paths, str(tmp_path / "c"), cancelled=lambda: True)
    bad = tmp_path / "bad.png"
    bad.write_bytes(b"not an image")
    result = anim.analyze(paths + [str(bad)])
    assert result["frames"][-1]["status"] == "error" and result["usable"] == 4


@pytest.mark.parametrize("aspect", ["1:1", "4:5", "16:9"])
def test_default_framing_keeps_the_whole_bird_and_the_eye_still(clip, aspect):
    """默认取景留全鸟身，鸟眼在每帧同一位置 / the default shows the whole bird with a fixed eye."""
    fake, paths = clip
    frames = animator(fake).analyze(paths, aspect=aspect)["frames"]
    anchors = []
    for i, frame in enumerate(frames):
        dx, dy = fake.shifts[i]
        x, y, w, h = np.array(frame["rect"]) * [800, 600, 800, 600]
        assert x <= 200 + dx + 1 and y <= 150 + dy + 1
        assert x + w >= 600 + dx - 1 and y + h >= 450 + dy - 1
        anchors.append((eye_px(frame) - [x, y]) / [w, h])
    assert np.allclose(anchors, anchors[0], atol=1e-3)


def test_analyze_reads_each_photo_once(clip):
    """找鸟和找眼共用一次读图 / finding the bird and the eye share one decode."""
    fake, paths = clip
    reads = []

    def load(path):
        reads.append(path)
        return np.array(Image.open(path).convert("RGB"))

    Animator(load=load, boxes=fake.boxes, pose=fake.pose).analyze(paths)
    assert reads == paths


def test_quantizing_ahead_gives_the_same_bytes_as_pillow():
    """提前量化与 Pillow 自己量化结果一致 / converting early must not change a single byte."""
    rng = np.random.default_rng(1)
    frames = [Image.fromarray(cv2.GaussianBlur(rng.integers(0, 255, (90, 120, 3)).astype(np.uint8), (0, 0), 2))
              for _ in range(3)]

    def save(images):
        buf = io.BytesIO()
        images[0].save(buf, format="GIF", save_all=True, append_images=images[1:], duration=120, loop=0)
        return buf.getvalue()

    assert save([_palette(f) for f in frames]) == save(frames)


def test_render_composites_rgba_overlays_with_chinese_path(clip, tmp_path):
    """叠加透明 RGBA PNG（中文路径）在量化前生效 / RGBA overlays on Chinese paths are composited before quantizing."""
    fake, paths = clip
    anim = animator(fake)
    ov_dir = tmp_path / "叠加层"
    ov_dir.mkdir()
    ov_path = ov_dir / "水印对焦.png"
    # 左上角画纯红不透明块，其余透明 / solid red patch in top-left, transparent elsewhere
    ov = np.zeros((250, 200, 4), dtype=np.uint8)
    ov[0:20, 0:20] = [255, 0, 0, 255]
    Image.fromarray(ov, mode="RGBA").save(ov_path)

    out = tmp_path / "导出"
    gif_path = anim.render(
        paths,
        str(out),
        aspect="4:5",
        long_edge=250,
        fps=8,
        overlays={paths[0]: str(ov_path)},
    )
    with Image.open(gif_path) as gif:
        gif.seek(0)
        px = np.array(gif.convert("RGB"))[5, 5]
        assert px[0] > 220 and px[1] < 40 and px[2] < 40, f"expected red overlay at (5,5), got {px}"


def test_render_mp4_even_dimensions_loop_and_chinese_path(clip, tmp_path):
    """MP4 导出强制偶数宽高、至少循环 3 秒、支持中文路径与叠加层，且不留半成品。"""
    fake, paths = clip
    anim = animator(fake)
    out = tmp_path / "导出视频"
    # 4:5 与奇数长边 251，宽高都必须取偶数 / odd long_edge must still produce even width and height
    mp4_path = anim.render(paths, str(out), aspect="4:5", long_edge=251, fps=8, fmt="mp4")
    assert mp4_path.endswith(".mp4") and os.path.isfile(mp4_path)
    assert not [p for p in os.listdir(out) if ".part" in p]
    cap = cv2.VideoCapture(mp4_path)
    try:
        w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        frames = 0
        while cap.read()[0]:
            frames += 1
    finally:
        cap.release()
    assert w % 2 == 0 and h % 2 == 0 and w > 0 and h > 0
    # 4 帧 @ 8fps = 0.5s，至少循环到 3 秒 => >= 24 帧 / looped to at least 3 seconds
    assert frames >= 24


def test_render_mp4_cancel_leaves_no_part_file(clip, tmp_path):
    """MP4 取消时不留 .part.mp4 半成品 / cancelling MP4 leaves no partial file."""
    fake, paths = clip
    anim = animator(fake)
    out = tmp_path / "取消测试"
    calls = 0

    def cancel_midway() -> bool:
        nonlocal calls
        calls += 1
        return calls >= 6

    with pytest.raises(Cancelled):
        anim.render(paths, str(out), aspect="1:1", long_edge=200, fps=8, fmt="mp4", cancelled=cancel_midway)
    if out.exists():
        assert not [p for p in os.listdir(out) if ".part" in p or p.endswith(".mp4")]


def test_render_mp4_ffmpeg_pipe_and_chinese_path(clip, tmp_path, monkeypatch):
    """验证 FFmpeg stdin 管道编码路径（Windows 使用此路径）在中文目录下输出有效 MP4。"""
    import shutil

    if not shutil.which("ffmpeg"):
        pytest.skip("ffmpeg not installed on host")
    monkeypatch.setenv("SUPERPICKY_FORCE_FFMPEG", "1")
    fake, paths = clip
    anim = animator(fake)
    out = tmp_path / "管道导出"
    mp4_path = anim.render(paths, str(out), aspect="16:9", long_edge=251, fps=8, fmt="mp4")
    assert mp4_path.endswith(".mp4") and os.path.isfile(mp4_path)
    assert b"ftyp" in open(mp4_path, "rb").read(16)
    assert not [p for p in os.listdir(out) if ".part" in p]


def test_render_mp4_ffmpeg_killed_on_cancel_raises_cancelled(clip, tmp_path, monkeypatch):
    """R1: FFmpeg 路径中途被强杀取消（模拟 Windows TerminateProcess）必须抛 Cancelled 且不留半成品。"""
    import shutil
    import threading
    import time

    if not shutil.which("ffmpeg"):
        pytest.skip("ffmpeg not installed on host")
    monkeypatch.setenv("SUPERPICKY_FORCE_FFMPEG", "1")
    fake, paths = clip
    anim = animator(fake)
    out = tmp_path / "强杀取消"
    cancel = threading.Event()

    def killer() -> None:
        # 等 FFmpeg 启动后立即标记取消并直接 kill()（等同 Windows TerminateProcess）
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            with anim._proc_lock:
                proc = anim._active_proc
            if proc is not None and proc.poll() is None:
                cancel.set()
                proc.kill()
                return
            time.sleep(0.005)

    t = threading.Thread(target=killer, daemon=True)
    t.start()
    try:
        with pytest.raises(Cancelled):
            # fps=30 让循环次数变多，保证写管道期间触发 kill
            anim.render(paths, str(out), aspect="1:1", long_edge=400, fps=30, fmt="mp4", cancelled=cancel.is_set)
    finally:
        t.join(timeout=5.0)
    if out.exists():
        assert not [p for p in os.listdir(out) if ".part" in p or p.endswith(".mp4")]


def test_render_mp4_ffmpeg_failure_raises_mp4_failed_with_stderr(clip, tmp_path, monkeypatch, capsys):
    """R1: 未取消而 FFmpeg 自己退出/写管道失败，必须打印带 [Animation] FFmpeg 的 stderr 并抛 mp4_failed。"""
    import stat
    import sys

    if sys.platform == "win32":
        fake_ffmpeg = tmp_path / "fake_ffmpeg.cmd"
        fake_ffmpeg.write_text(
            "@echo off\r\n"
            "echo simulated libx264 encoder boom 1>&2\r\n"
            "exit /b 1\r\n",
            encoding="utf-8",
        )
    else:
        fake_ffmpeg = tmp_path / "fake_ffmpeg.py"
        fake_ffmpeg.write_text(
            f"#!{sys.executable}\n"
            "import sys\n"
            "sys.stderr.write('simulated libx264 encoder boom\\n')\n"
            "sys.stderr.flush()\n"
            "sys.exit(1)\n",
            encoding="utf-8",
        )
        fake_ffmpeg.chmod(fake_ffmpeg.stat().st_mode | stat.S_IXUSR)
    monkeypatch.setenv("SUPERPICKY_FORCE_FFMPEG", "1")
    monkeypatch.setenv("SUPERPICKY_FFMPEG", str(fake_ffmpeg))

    fake, paths = clip
    anim = animator(fake)
    out = tmp_path / "编码失败"
    with pytest.raises(AnimationError, match="mp4_failed"):
        anim.render(paths, str(out), aspect="1:1", long_edge=400, fps=30, fmt="mp4")
    captured = capsys.readouterr().out
    assert "[Animation] FFmpeg" in captured and "simulated libx264 encoder boom" in captured
    if out.exists():
        assert not [p for p in os.listdir(out) if ".part" in p or p.endswith(".mp4")]


def test_overlay_cache_only_keeps_shared_overlays(tmp_path):
    """R4: 仅被多帧共用的叠加层（如统一样式水印）进入缓存，单帧专用叠加层合成完即释放。"""
    from core.animation.pipeline import _composite_overlay, _shared_overlay_paths

    shared_png = tmp_path / "watermark.png"
    frame1_png = tmp_path / "frame_1.png"
    frame2_png = tmp_path / "frame_2.png"
    arr = np.zeros((20, 20, 4), dtype=np.uint8)
    arr[0:5, 0:5] = [0, 255, 0, 255]
    for p in (shared_png, frame1_png, frame2_png):
        Image.fromarray(arr, mode="RGBA").save(p)

    overlays = {
        "a.jpg": str(shared_png),
        "b.jpg": str(shared_png),
        "c.jpg": str(frame1_png),
        "d.jpg": str(frame2_png),
    }
    shared = _shared_overlay_paths(overlays)
    assert shared == {str(shared_png)}

    rgb = np.zeros((20, 20, 3), dtype=np.uint8)
    cache = {}
    _composite_overlay(rgb, str(shared_png), cache, cacheable=str(shared_png) in shared)
    _composite_overlay(rgb, str(frame1_png), cache, cacheable=str(frame1_png) in shared)
    _composite_overlay(rgb, str(frame2_png), cache, cacheable=str(frame2_png) in shared)
    assert list(cache.keys()) == [str(shared_png)]


@pytest.mark.parametrize("source,target", [(1, 6), (1, 8), (1, 3), (8, 1), (6, 8), (1, 2), (1, 5), (1, 7)])
def test_turn_matches_what_the_shell_shows(source, target):
    """R3: 由文件方向换到软件里看到的方向，结果须与对原始像素直接按目标方向摆放一致。"""
    from PIL import ImageOps

    from core.animation.pipeline import _turn

    stored = np.random.default_rng(1).integers(0, 255, (6, 10, 3)).astype(np.uint8)

    def shown(orientation):
        img = Image.fromarray(stored)
        exif = img.getexif()
        exif[274] = orientation
        return np.array(ImageOps.exif_transpose(img))

    assert np.array_equal(_turn(shown(source), (source, target)), shown(target))


def test_orientations_turn_analysis_and_output_and_refresh_the_cache(clip, tmp_path):
    """R3: 旋转过的照片按显示方向识别和出图；改了方向后缓存失效。"""
    fake, paths = clip
    anim = Animator(load=lambda p: np.array(Image.open(p).convert("RGB")),
                    boxes=lambda rgb: [(0.9, (rgb.shape[1] * 0.25, rgb.shape[0] * 0.25,
                                              rgb.shape[1] * 0.75, rgb.shape[0] * 0.75))],
                    pose=lambda rgb, box: ((rgb.shape[1] * 0.45, rgb.shape[0] * 0.45), 0.9,
                                           (rgb.shape[1] * 0.4, rgb.shape[0] * 0.45)))
    upright = anim.analyze(paths)
    assert (upright["width"], upright["height"]) == (800, 600)
    turned = {p: (1, 6) for p in paths}
    result = anim.analyze(paths, orientations=turned)
    assert (result["width"], result["height"]) == (600, 800)
    out = anim.render(paths, str(tmp_path / "旋转"), aspect="4:5", long_edge=250, orientations=turned)
    with Image.open(out) as gif:
        assert gif.size == (200, 250)
    again = anim.analyze(paths)
    assert (again["width"], again["height"]) == (800, 600)


@pytest.mark.parametrize("bad", [(0, 6), (1, 9), (1,), "6"])
def test_bad_orientations_are_rejected(clip, bad):
    fake, paths = clip
    with pytest.raises(AnimationError, match="bad_request"):
        animator(fake).analyze(paths, orientations={paths[0]: bad})
