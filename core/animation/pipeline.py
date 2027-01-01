"""
动图分析与出图：逐帧找鸟和眼、配准求解、按裁剪框写出 GIF。原片只读。
Animation analysis and export: find bird and eye per frame, register and solve, write a GIF.
Source photos are only read.
"""

from __future__ import annotations

import math
import os
import shutil
import subprocess
import sys
import threading
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Mapping, Optional, Sequence, Tuple

import cv2
import numpy as np
from PIL import Image

from core.animation.align import EYE_AT, MIN_QUALITY, Roi, crop_rects, link_sigma, register, solve

MAX_FRAMES = 100
# GIF 每帧 256 色里留给小块鲜艳颜色的名额，以及分几轮补
# Of the 256 colours of a GIF frame, those kept for small vivid areas, and the rounds they are given in
VIVID_COLORS = 64
VIVID_ROUNDS = 2
EYE_VISIBLE = 0.3
FRAMING = 1.15
# 取景值从 TIGHT 到 1 之间，画面中心由鸟眼过渡到整只鸟 / between TIGHT and 1 the centre moves from eye to whole bird
TIGHT = 0.6
MIN_SHRINK = 1 / 1.6
ASPECTS = {"1:1": (1, 1), "4:5": (4, 5), "16:9": (16, 9)}
FORMATS = ("gif", "mp4")
# 社交平台常忽略极短 MP4 的循环标记，默认循环至至少 3 秒 / loop MP4 to at least 3 s for social platforms
MIN_MP4_SECONDS = 3.0
BIRD_CLASS = 14

Point = Tuple[float, float]
Box = Tuple[float, float, float, float]


class AnimationError(Exception):
    """带错误代号的失败：too_few、too_many、size_mismatch、bad_request / failure with a code."""


class Cancelled(Exception):
    """用户取消 / cancelled by the user."""


def _load(path: str) -> np.ndarray:
    from birdid.bird_identifier import load_image  # noqa: PLC0415

    return np.array(load_image(path).convert("RGB"))


# 方向号到「原始像素 → 显示画面」的操作：(先左右翻转, 再逆时针转 90° 的次数)
# EXIF orientation to the stored-to-shown operation: (flip left-right first, counter-clockwise quarter turns)
_ORIENT = {1: (False, 0), 2: (True, 0), 3: (False, 2), 4: (True, 2),
           5: (True, 1), 6: (False, 3), 7: (True, 3), 8: (False, 1)}


def _turn(rgb: np.ndarray, turn: Tuple[int, int]) -> np.ndarray:
    """
    把按文件自身方向摆好的画面换成软件里看到的方向。
    Turn a picture already upright by the file's own orientation into the one the shell shows.

    参数 / Parameters:
        rgb: 按文件方向摆正的图 / The image upright by the file's orientation.
        turn: (文件方向, 目标方向)，均为 EXIF 1-8 / (file orientation, shown orientation), EXIF 1-8.

    返回 / Returns:
        np.ndarray: 按目标方向摆放的图（连续内存）/ The image in the shown orientation, contiguous.
    """
    flip, quarters = _ORIENT[turn[0]]
    stored = np.rot90(rgb, -quarters)
    if flip:
        stored = stored[:, ::-1]
    flip, quarters = _ORIENT[turn[1]]
    if flip:
        stored = stored[:, ::-1]
    return np.ascontiguousarray(np.rot90(stored, quarters))


def _turns(orientations: Optional[Mapping[str, Sequence[int]]]) -> Dict[str, Tuple[int, int]]:
    """校验外壳传来的方向表 / validate the shell's orientation table."""
    out: Dict[str, Tuple[int, int]] = {}
    for path, pair in (orientations or {}).items():
        if not (isinstance(pair, (list, tuple)) and len(pair) == 2 and all(v in _ORIENT for v in pair)):
            raise AnimationError("bad_request")
        out[path] = (pair[0], pair[1])
    return out


class _Models:
    """引擎里现成的 YOLO 与关键点模型，首次用到才加载 / the engine's models, loaded on first use."""

    def __init__(self) -> None:
        self._yolo: Any = None

    def boxes(self, rgb: np.ndarray) -> List[Tuple[float, Box]]:
        from ai_model import load_yolo_model  # noqa: PLC0415
        from core.yolo_onnx import run_yolo  # noqa: PLC0415

        if self._yolo is None:
            self._yolo = load_yolo_model()
        found = run_yolo(self._yolo, rgb[:, :, ::-1].copy(), imgsz=1024)
        return [(float(c), tuple(float(v) for v in b))
                for b, c, k in zip(found.xyxy, found.conf, found.cls) if int(k) == BIRD_CLASS]

    def pose(self, rgb: np.ndarray, box: Box) -> Tuple[Point, float, Point]:
        """眼（像素）、可见度、喙（像素）/ eye px, visibility, beak px."""
        from core.keypoint_detector import get_keypoint_detector  # noqa: PLC0415

        x0, y0, x1, y1 = (int(v) for v in box)
        r = get_keypoint_detector().detect(rgb[y0:y1, x0:x1].copy(), box=(x0, y0, x1, y1))
        if r is None:
            return (0.0, 0.0), 0.0, (0.0, 0.0)
        eye, vis = max([(r.left_eye, r.left_eye_vis), (r.right_eye, r.right_eye_vis)], key=lambda t: t[1])

        def px(p: Point) -> Point:
            return float(x0 + p[0] * (x1 - x0)), float(y0 + p[1] * (y1 - y0))

        return px(eye), float(vis), px(r.beak)


def _centre(box: Box) -> np.ndarray:
    return np.array([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2])


def _contains(box: Box, p: np.ndarray) -> bool:
    return box[0] <= p[0] <= box[2] and box[1] <= p[1] <= box[3]


def _area(box: Box) -> float:
    return (box[2] - box[0]) * (box[3] - box[1])


class Animator:
    """
    按文件缓存模型结果和鸟周围的灰度图，改眼点、删帧后只重做配准与求解。只留当前这组照片的。
    Caches model output and a grey cut-out per file, so edits only redo registration and solving.
    Only the current group of photos is kept.
    """

    def __init__(self, load: Callable[[str], np.ndarray] = _load, boxes: Optional[Callable] = None,
                 pose: Optional[Callable] = None) -> None:
        models = _Models()
        self._load = load
        self._boxes = boxes or models.boxes
        self._pose = pose or models.pose
        self._frames: Dict[str, Dict[str, Any]] = {}
        self._links: Dict[tuple, Tuple[np.ndarray, float]] = {}
        self._last: Optional[Tuple[str, np.ndarray]] = None
        self._turned: Dict[str, Tuple[int, int]] = {}
        self._proc_lock = threading.Lock()
        self._active_proc: Optional[subprocess.Popen] = None

    def terminate_active_process(self) -> None:
        """
        确定性结束当前正在运行的外部编码进程（如 Windows FFmpeg），用于取消或引擎退出。
        Deterministically terminate any active external encoder process (e.g. Windows FFmpeg) on cancel or exit.
        """
        with self._proc_lock:
            proc = self._active_proc
        if proc is None or proc.poll() is not None:
            return
        try:
            proc.terminate()
            proc.wait(timeout=2.0)
        except Exception:
            try:
                proc.kill()
                proc.wait(timeout=2.0)
            except Exception:
                pass

    def _upright(self, path: str) -> np.ndarray:
        """读图并换到软件里看到的方向 / load a photo in the orientation the shell shows."""
        turn = self._turned.get(path)
        rgb = self._load(path)
        return _turn(rgb, turn) if turn else rgb

    def _read(self, path: str) -> np.ndarray:
        """
        分析时只留最近一张，找鸟和找眼共用一次读图。
        Keep only the latest photo while analysing, so both models share one decode.
        """
        if self._last is None or self._last[0] != path:
            self._last = (path, self._upright(path))
        return self._last[1]

    def _detect(self, path: str) -> Dict[str, Any]:
        key = (os.path.getmtime(path), self._turned.get(path))
        hit = self._frames.get(path)
        if hit is None or hit["key"] != key:
            rgb = self._read(path)
            hit = {"key": key, "size": (rgb.shape[1], rgb.shape[0]), "boxes": self._boxes(rgb),
                   "poses": {}, "rois": {}, "click": None}
            self._frames[path] = hit
            self._links = {k: v for k, v in self._links.items() if path not in k[:2]}
        return hit

    def _pose_of(self, path: str, frame: Dict[str, Any], i: int) -> Tuple[Point, float, Point]:
        """同时取好关键点和灰度小图 / keypoints and the cut-out from the same pixels."""
        if i not in frame["poses"]:
            rgb = self._read(path)
            box = frame["boxes"][i][1]
            frame["poses"][i] = self._pose(rgb, box)
            frame["rois"][i] = self._roi(rgb, box)
        return frame["poses"][i]

    @staticmethod
    def _roi(rgb: np.ndarray, box: Box) -> Roi:
        gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        pad = max(box[2] - box[0], box[3] - box[1]) / 2
        return Roi.cut(gray, (box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad))

    def _choose(self, frame: Dict[str, Any], click: Optional[np.ndarray],
                previous: Optional[np.ndarray]) -> Optional[int]:
        """点过的以包住该点的框为准，否则跟住上一帧那只 / the clicked bird, else the one we were on."""
        boxes = frame["boxes"]
        if not boxes:
            return None
        if click is not None:
            inside = [i for i, (_, b) in enumerate(boxes) if _contains(b, click)]
            if inside:
                return min(inside, key=lambda i: _area(boxes[i][1]))
            return min(range(len(boxes)), key=lambda i: np.linalg.norm(_centre(boxes[i][1]) - click))
        strong = [i for i, (c, _) in enumerate(boxes) if c >= 0.5] or list(range(len(boxes)))
        if previous is None:
            return max(strong, key=lambda i: boxes[i][0] * _area(boxes[i][1]) ** 0.5)
        return min(strong, key=lambda i: np.linalg.norm(_centre(boxes[i][1]) - previous))

    def analyze(self, paths: Sequence[str], edits: Optional[Mapping[str, Point]] = None,
                removed: Sequence[str] = (), aspect: str = "1:1", framing: float = FRAMING,
                on_progress: Optional[Callable[[int, int], None]] = None,
                cancelled: Callable[[], bool] = lambda: False,
                orientations: Optional[Mapping[str, Sequence[int]]] = None) -> Dict[str, Any]:
        """
        逐帧识别并求出裁剪框。
        Detect every frame and work out its crop rectangle.

        参数 / Parameters:
            paths: 按拍摄顺序的照片 / Photos in capture order.
            edits: 手动点的眼 {path: (x, y) 归一化} / Clicked eyes, normalised.
            removed: 不参与的照片 / Photos left out.
            aspect: "1:1" | "4:5" | "16:9"
            framing: 1 = 整只鸟刚好装下，更小则以鸟眼为中心拉近 / 1 just fits the whole bird,
                smaller values zoom towards the eye.
            orientations: 软件里旋转过的照片 {path: (文件方向, 显示方向)}，EXIF 1-8
                Photos rotated in the shell: {path: (file orientation, shown orientation)}.

        返回 / Returns:
            dict: frames（status、eye、rect、manual 均按归一化坐标）、usable、width、height、crop_long

        异常 / Raises:
            AnimationError: too_many、bad_request、size_mismatch
            Cancelled: 用户取消
        """
        if len(paths) > MAX_FRAMES:
            raise AnimationError("too_many")
        if aspect not in ASPECTS:
            raise AnimationError("bad_request")
        self._turned = _turns(orientations)
        keep = set(paths)
        self._frames = {p: f for p, f in self._frames.items() if p in keep}
        self._links = {k: v for k, v in self._links.items() if k[0] in keep and k[1] in keep}
        try:
            return self._analyze(paths, edits or {}, set(removed), aspect, framing, on_progress, cancelled)
        finally:
            self._last = None  # 整图很大，不跨请求保留 / a full image is large; never kept between requests

    def _analyze(self, paths: Sequence[str], edits: Mapping[str, Point], skip: set, aspect: str,
                 framing: float, on_progress: Optional[Callable[[int, int], None]],
                 cancelled: Callable[[], bool]) -> Dict[str, Any]:
        out: List[Dict[str, Any]] = []
        used: List[Dict[str, Any]] = []
        size: Optional[Tuple[int, int]] = None
        previous: Optional[np.ndarray] = None
        for n, path in enumerate(paths):
            if cancelled():
                raise Cancelled()
            item: Dict[str, Any] = {"path": path, "status": "ok", "eye": None, "rect": None,
                                    "manual": path in edits}
            out.append(item)
            if on_progress:
                on_progress(n + 1, len(paths))
            if path in skip:
                item["status"] = "removed"
                continue
            try:
                frame = self._detect(path)
                size = size or frame["size"]
                if frame["size"] != size:
                    raise AnimationError("size_mismatch")
                click = np.array(edits[path], float) * size if path in edits else None
                chosen = self._choose(frame, click, previous)
                if chosen is None and click is None:
                    item["status"] = "no_bird"
                    continue
                if chosen is None:
                    # 没认出鸟，但用户点了眼：框只跟着这次点击，另存一份，挪动或撤销后不留痕迹
                    # No bird found but the eye was clicked: this box belongs to the click and is kept
                    # apart from the found birds, so moving or undoing the click leaves nothing behind
                    side = 0.1 * max(size)
                    box = (click[0] - side, click[1] - side, click[0] + side, click[1] + side)
                    if frame["click"] is None or frame["click"][0] != box:
                        rgb = self._read(path)
                        frame["click"] = (box, self._pose(rgb, box), self._roi(rgb, box))
                    _, (eye, vis, beak), roi = frame["click"]
                else:
                    eye, vis, beak = self._pose_of(path, frame, chosen)
                    box, roi = frame["boxes"][chosen][1], frame["rois"][chosen]
            except (AnimationError, Cancelled):
                raise
            except Exception as exc:  # noqa: BLE001 - 一张读不出不拖垮整组 / one bad file is not fatal
                print(f"[Animation] {path}: {exc}")
                item["status"] = "error"
                continue
            previous = _centre(box)
            if click is None and vis < EYE_VISIBLE:
                item["status"] = "no_eye"
                continue
            point = click if click is not None else np.array(eye, float)
            used.append({"item": item, "path": path, "eye": point, "box": box, "roi": roi,
                         "head": float(np.linalg.norm(np.array(eye) - beak)) if vis >= EYE_VISIBLE else None,
                         "manual": click is not None})
        result = {"frames": out, "usable": len(used), "width": size[0] if size else 0,
                  "height": size[1] if size else 0, "crop_long": 0.0}
        if used:
            self._place(used, result, aspect, framing)
        return result

    def _place(self, used: List[Dict[str, Any]], result: Dict[str, Any], aspect: str, framing: float) -> None:
        """配准、求解、取景，写回每帧 / register, solve, frame; written back into each item."""
        bird = float(np.median([max(u["box"][2] - u["box"][0], u["box"][3] - u["box"][1]) for u in used]))
        heads = [u["head"] * 1.6 for u in used if u["head"]]
        head = float(np.clip(np.median(heads) if heads else 0.25 * bird, 0.12 * bird, 0.5 * bird))
        patch = max(2.0 * head, 64.0)
        n = len(used)
        points = np.array([u["eye"] for u in used])
        sigma = np.array([0.5 if u["manual"] else 0.05 * head + 0.7 for u in used])
        links = np.zeros((n, 2))
        links_sigma = np.full(n, 1e6)
        for i in range(1, n):
            a, b = used[i - 1], used[i]
            key = (a["path"], b["path"], tuple(a["eye"].round(1)), tuple(b["eye"].round(1)), round(patch))
            if key not in self._links:
                self._links[key] = register(a["roi"], b["roi"], a["eye"], b["eye"], patch)
            delta, quality = self._links[key]
            if quality >= MIN_QUALITY:
                links[i] = delta
                links_sigma[i] = link_sigma(patch, quality)
        solved = solve(points, sigma, links, links_sigma)
        width, height = result["width"], result["height"]
        side, anchor, floor = _frame(solved, [u["box"] for u in used], ASPECTS[aspect], framing)
        rects, _ = crop_rects(solved, (width, height), side, ASPECTS[aspect], floor, anchor)
        for u, eye, (x, y, w, h) in zip(used, solved, rects):
            u["item"]["eye"] = [float(eye[0]) / width, float(eye[1]) / height]
            u["item"]["rect"] = [x / width, y / height, w / width, h / height]
            result["crop_long"] = max(w, h)

    def render(self, paths: Sequence[str], out_dir: str, edits: Optional[Mapping[str, Point]] = None,
               removed: Sequence[str] = (), aspect: str = "1:1", framing: float = FRAMING,
               long_edge: int = 1080, fps: int = 8, fmt: str = "gif",
               overlays: Optional[Mapping[str, str]] = None,
               on_progress: Optional[Callable[[int, int], None]] = None,
               cancelled: Callable[[], bool] = lambda: False,
               orientations: Optional[Mapping[str, Sequence[int]]] = None) -> str:
        """
        写出循环 GIF 或 MP4，返回路径；重名加序号，取消时不留半成品。
        Write a looping GIF or MP4 and return its path; never overwrites, leaves nothing when cancelled.

        参数 / Parameters:
            fmt: 输出格式 "gif" | "mp4" / Output format "gif" or "mp4".
            overlays: 可选每帧透明 RGBA PNG 叠加层 {照片路径: 叠加层文件路径}，在量化/编码前合成。
                Optional per-frame transparent RGBA PNG overlays {photo_path: png_path},
                composited before quantization/encoding.

        异常 / Raises:
            AnimationError: too_few、bad_request、mp4_failed 及 analyze 的各项
            Cancelled: 用户取消
        """
        fmt = (fmt or "gif").lower()
        if fmt not in FORMATS:
            raise AnimationError("bad_request")
        result = self.analyze(paths, edits, removed, aspect, framing, cancelled=cancelled,
                              orientations=orientations)
        used = [f for f in result["frames"] if f["rect"]]
        if len(used) < 2:
            raise AnimationError("too_few")
        long_edge = int(np.clip(long_edge, 64, 2160))
        fps = int(np.clip(fps, 1, 30))
        width, height = result["width"], result["height"]
        w, h = used[0]["rect"][2] * width, used[0]["rect"][3] * height
        scale = long_edge / max(w, h)
        if fmt == "mp4":
            # H.264 yuv420p 要求宽高为偶数 / H.264 yuv420p requires even width and height
            out_w = max(2, round(w * scale) // 2 * 2)
            out_h = max(2, round(h * scale) // 2 * 2)
        else:
            out_w, out_h = max(1, round(w * scale)), max(1, round(h * scale))

        os.makedirs(out_dir, exist_ok=True)
        stem = "-".join(os.path.splitext(os.path.basename(used[i]["path"]))[0] for i in (0, -1))
        ext = ".mp4" if fmt == "mp4" else ".gif"
        target = os.path.join(out_dir, f"{stem}{ext}")
        serial = 2
        while os.path.exists(target):
            target = os.path.join(out_dir, f"{stem}_{serial}{ext}")
            serial += 1

        if fmt == "mp4":
            return self._render_mp4(used, target, (out_w, out_h), fps, overlays, on_progress, cancelled)
        return self._render_gif(used, target, (out_w, out_h), fps, overlays, on_progress, cancelled)

    def _render_gif(self, used: Sequence[Dict[str, Any]], target: str, size: Tuple[int, int],
                    fps: int, overlays: Optional[Mapping[str, str]],
                    on_progress: Optional[Callable[[int, int], None]],
                    cancelled: Callable[[], bool]) -> str:
        """写出循环 GIF（保留原并发调色板量化逻辑）/ Write a looping GIF with threaded palette quantization."""
        # 调色板量化占编码耗时的大头，且释放 GIL，边读下一张边在其他线程做
        # Palette quantization dominates encoding and releases the GIL, so it runs beside the next read
        jobs: List[Future] = []
        images: List[Image.Image] = []

        def _alive() -> None:
            """编码阶段每做完一张就响应取消并报一次 / honour cancel and report after every encoded frame."""
            if cancelled():
                raise Cancelled()
            if on_progress:
                on_progress(len(used), len(used))

        def _rest() -> Iterator[Image.Image]:
            for image in images[1:]:
                _alive()
                yield image

        overlay_cache: Dict[str, np.ndarray] = {}
        shared_overlays = _shared_overlay_paths(overlays)
        with ThreadPoolExecutor(max_workers=min(8, os.cpu_count() or 1)) as pool:
            for n, frame in enumerate(used):
                if cancelled():
                    raise Cancelled()
                cut = _crop(self._upright(frame["path"]), frame["rect"], size)
                ov_path = overlays.get(frame["path"]) if overlays else None
                if ov_path:
                    cut = _composite_overlay(cut, ov_path, overlay_cache, cacheable=ov_path in shared_overlays)
                jobs.append(pool.submit(_palette, Image.fromarray(cut)))
                if on_progress:
                    on_progress(n + 1, len(used))
            try:
                for job in jobs:
                    images.append(job.result())
                    _alive()
            finally:
                for job in jobs:
                    job.cancel()
        part = target + ".part"
        try:
            images[0].save(part, format="GIF", save_all=True, append_images=_rest(),
                           duration=round(1000 / fps), loop=0)
            if cancelled():
                raise Cancelled()
            os.replace(part, target)
        finally:
            if os.path.exists(part):
                os.remove(part)
        return target

    def _render_mp4(self, used: Sequence[Dict[str, Any]], target: str, size: Tuple[int, int],
                    fps: int, overlays: Optional[Mapping[str, str]],
                    on_progress: Optional[Callable[[int, int], None]],
                    cancelled: Callable[[], bool]) -> str:
        """
        写出 H.264 MP4：macOS 用系统编码器（OpenCV avc1），Windows 用随包 FFmpeg stdin 管道。
        默认循环至至少 3 秒；先写 `.part.mp4` 再原子替换，取消或出错时结束进程并删除半成品。

        Write an H.264 MP4: system encoder (OpenCV avc1) on macOS, bundled FFmpeg pipe on Windows.
        Loops to at least 3 s; writes to `.part.mp4` first and removes it on cancel or error.
        """
        overlay_cache: Dict[str, np.ndarray] = {}
        shared_overlays = _shared_overlay_paths(overlays)
        frames: List[np.ndarray] = []
        for n, frame in enumerate(used):
            if cancelled():
                raise Cancelled()
            cut = _crop(self._upright(frame["path"]), frame["rect"], size)
            ov_path = overlays.get(frame["path"]) if overlays else None
            if ov_path:
                cut = _composite_overlay(cut, ov_path, overlay_cache, cacheable=ov_path in shared_overlays)
            frames.append(cut)
            if on_progress:
                on_progress(n + 1, len(used))

        def _stop() -> bool:
            """编码器逐帧询问是否取消，顺带报一次进度 / asked per encoded frame, so it reports as well."""
            if on_progress:
                on_progress(len(used), len(used))
            return cancelled()

        repeats = max(1, math.ceil(MIN_MP4_SECONDS * fps / len(frames)))
        # OpenCV 按扩展名识别容器，临时文件必须以 .mp4 结尾 / OpenCV picks container by suffix
        base, _ = os.path.splitext(target)
        part = f"{base}.part.mp4"
        try:
            if sys.platform == "darwin" and not os.environ.get("SUPERPICKY_FORCE_FFMPEG"):
                self._encode_mp4_opencv(frames, repeats, part, size, fps, _stop)
            else:
                self._encode_mp4_ffmpeg(frames, repeats, part, size, fps, _stop)
            if cancelled():
                raise Cancelled()
            if not os.path.isfile(part) or os.path.getsize(part) == 0:
                raise AnimationError("mp4_failed")
            os.replace(part, target)
        finally:
            if os.path.exists(part):
                try:
                    os.remove(part)
                except OSError:
                    pass
        return target

    @staticmethod
    def _encode_mp4_opencv(frames: Sequence[np.ndarray], repeats: int, part: str,
                           size: Tuple[int, int], fps: int,
                           cancelled: Callable[[], bool]) -> None:
        """macOS 系统编码器：OpenCV VideoWriter + avc1 / macOS system encoder via OpenCV avc1."""
        fourcc = cv2.VideoWriter_fourcc(*"avc1")
        writer = cv2.VideoWriter(part, fourcc, float(fps), size)
        if not writer.isOpened():
            raise AnimationError("mp4_failed")
        try:
            for _ in range(repeats):
                for rgb in frames:
                    if cancelled():
                        raise Cancelled()
                    writer.write(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
        finally:
            writer.release()

    def _encode_mp4_ffmpeg(self, frames: Sequence[np.ndarray], repeats: int, part: str,
                           size: Tuple[int, int], fps: int,
                           cancelled: Callable[[], bool]) -> None:
        """Windows 随包 FFmpeg 管道编码：yuv420p、H.264、+faststart / FFmpeg pipe encoder."""
        ffmpeg = _find_ffmpeg()
        if not ffmpeg:
            raise AnimationError("mp4_failed")
        out_w, out_h = size
        cmd = [
            ffmpeg, "-y",
            "-f", "rawvideo", "-pix_fmt", "rgb24",
            "-s", f"{out_w}x{out_h}", "-r", str(fps),
            "-i", "pipe:0",
            "-an",
            "-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            "-f", "mp4", part,
        ]
        flags = 0x08000000 if sys.platform == "win32" else 0  # CREATE_NO_WINDOW
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            creationflags=flags,
        )
        with self._proc_lock:
            self._active_proc = proc
        stderr_chunks: List[bytes] = []

        def _drain_err() -> None:
            if proc.stderr is not None:
                stderr_chunks.append(proc.stderr.read())

        err_thread = threading.Thread(target=_drain_err, daemon=True)
        err_thread.start()
        def _report_ffmpeg_error(reason: str) -> None:
            err_thread.join(timeout=5)
            detail = b"".join(stderr_chunks).decode("utf-8", "replace").strip()[-500:]
            print(f"[Animation] FFmpeg {reason}: {detail or '(no stderr)'}")

        try:
            assert proc.stdin is not None
            try:
                for _ in range(repeats):
                    for rgb in frames:
                        if cancelled():
                            raise Cancelled()
                        proc.stdin.write(np.ascontiguousarray(rgb).tobytes())
                proc.stdin.close()
            except Cancelled:
                raise
            except (BrokenPipeError, OSError) as exc:
                # 取消时另一线程结束 FFmpeg 会导致写管道 BrokenPipe；一律按已取消处理
                # Killing FFmpeg from the cancel thread triggers BrokenPipe on stdin.write; treat as Cancelled
                if cancelled():
                    raise Cancelled() from exc
                self.terminate_active_process()
                _report_ffmpeg_error(f"pipe error ({exc})")
                raise AnimationError("mp4_failed") from exc

            try:
                proc.wait(timeout=120)
            except subprocess.TimeoutExpired as exc:
                self.terminate_active_process()
                if cancelled():
                    raise Cancelled() from exc
                _report_ffmpeg_error("timeout (120s)")
                raise AnimationError("mp4_failed") from exc

            if cancelled():
                raise Cancelled()
            if proc.returncode != 0:
                _report_ffmpeg_error(f"failed ({proc.returncode})")
                raise AnimationError("mp4_failed")
        except Exception:
            self.terminate_active_process()
            raise
        finally:
            try:
                if proc.stdin and not proc.stdin.closed:
                    proc.stdin.close()
            except OSError:
                pass
            if proc.poll() is None:
                self.terminate_active_process()
            with self._proc_lock:
                if self._active_proc is proc:
                    self._active_proc = None


def _find_ffmpeg() -> Optional[str]:
    """
    查找 FFmpeg 可执行文件：优先环境变量 SUPERPICKY_FFMPEG，再查随包目录，最后查 PATH。
    Locate the FFmpeg binary: SUPERPICKY_FFMPEG env var, then bundled engine folder, then PATH.
    """
    override = os.environ.get("SUPERPICKY_FFMPEG", "").strip()
    if override and os.path.isfile(override):
        return override
    exe_name = "ffmpeg.exe" if sys.platform == "win32" else "ffmpeg"
    candidates: List[Path] = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "ffmpeg" / exe_name)
    exe_dir = Path(sys.executable).resolve().parent
    candidates.extend([
        exe_dir / "_internal" / "ffmpeg" / exe_name,
        exe_dir / "ffmpeg" / exe_name,
    ])
    for cand in candidates:
        if cand.is_file():
            return str(cand)
    return shutil.which(exe_name)


def _palette(image: Image.Image) -> Image.Image:
    """
    选出这一帧的 256 色；Pillow 写 GIF 时原样使用。
    中位切分按面积分配颜色，红眼圈、红嘴这类小块会被并进旁边的褐色，所以留出
    VIVID_COLORS 个名额，分两轮补给误差最大的像素。

    Pick the 256 colours of a frame; Pillow writes the result as is. Median cut shares colours out by
    area, so a red eye ring or bill merges into the browns: VIVID_COLORS slots are kept back and given,
    in two rounds, to the pixels that came out worst.

    参数 / Parameters:
        image (Image.Image): RGB 图 / the RGB frame.

    返回 / Returns:
        Image.Image: 调色板图（P 模式）/ the frame in palette mode.
    """
    small = image
    if min(image.size) >= 256:
        # 隔点抽样选色，够准且快一倍 / Every other pixel is enough to pick from, and twice as fast
        small = image.resize((image.width // 2, image.height // 2), Image.Resampling.NEAREST)
    pixels = np.asarray(small, np.int32).reshape(-1, 3)
    shown = small.quantize(256 - VIVID_COLORS, method=Image.Quantize.MEDIANCUT)
    colours = (shown.getpalette() or [])[:3 * (256 - VIVID_COLORS)]
    chosen = Image.new("P", (1, 1))
    share = VIVID_COLORS // VIVID_ROUNDS
    for _ in range(VIVID_ROUNDS):
        error = ((pixels - np.asarray(shown.convert("RGB"), np.int32).reshape(-1, 3)) ** 2).sum(axis=1)
        count = min(len(pixels), max(share * 8, len(pixels) // 200))
        worst = pixels[np.argpartition(error, -count)[-count:]].astype(np.uint8)
        extra = Image.fromarray(worst[None]).quantize(share, method=Image.Quantize.MEDIANCUT)
        colours += (extra.getpalette() or [])[:3 * share]
        chosen.putpalette(colours)
        shown = small.quantize(palette=chosen, dither=Image.Dither.NONE)
    return image.quantize(palette=chosen, dither=Image.Dither.NONE)


def _frame(eyes: np.ndarray, boxes: Sequence[Box], aspect: Tuple[int, int],
           framing: float) -> Tuple[float, Tuple[float, float], float]:
    """
    按整段里鸟相对鸟眼伸出的最大范围定画幅。
    Size the clip from how far the bird reaches around its eye over all frames.

    返回 / Returns:
        Tuple: 裁剪短边、鸟眼在画面里的位置、允许收紧到的比例（收紧后鸟仍完整）
            Short side, where the eye sits, and how far the clip may shrink without cutting the bird.
    """
    b = np.array(boxes, float)
    before = np.maximum((eyes - b[:, :2]).max(axis=0), 0)
    after = np.maximum((b[:, 2:] - eyes).max(axis=0), 0)
    bird = before + after
    unit = np.array([max(1.0, aspect[0] / aspect[1]), max(1.0, aspect[1] / aspect[0])])
    side = float((bird / unit).max()) * framing
    crop = unit * side
    whole = np.clip(0.5 - (after - before) / 2 / crop, 0.02, 0.98)
    t = float(np.clip((framing - TIGHT) / (1 - TIGHT), 0, 1))
    anchor = np.array(EYE_AT) * (1 - t) + whole * t
    off = np.abs(after - before) / 2
    floor = float(((off + bird / 2) / (crop / 2 + off)).max())
    return side, (float(anchor[0]), float(anchor[1])), float(np.clip(floor, MIN_SHRINK, 1.0))


def _shared_overlay_paths(overlays: Optional[Mapping[str, str]]) -> set:
    """
    找出被多帧共用的叠加层文件路径（例如所有帧共享的纯水印 PNG）。
    单帧专用的叠加层（含各自对焦框）不进缓存，避免长连拍时占满内存。

    Return overlay file paths referenced by more than one frame (e.g. a shared watermark PNG)
    so per-frame overlays are not retained in memory.
    """
    if not overlays:
        return set()
    counts: Dict[str, int] = {}
    for path in overlays.values():
        counts[path] = counts.get(path, 0) + 1
    return {path for path, n in counts.items() if n > 1}


def _composite_overlay(rgb: np.ndarray, overlay_path: str,
                       cache: Dict[str, np.ndarray], *, cacheable: bool = True) -> np.ndarray:
    """
    将透明 RGBA PNG 叠加层按 straight-alpha 合成到 RGB 帧上（支持中文路径与共用缓存）。

    参数:
    rgb (np.ndarray): (H, W, 3) uint8 裁剪后的 RGB 帧
    overlay_path (str): 透明 RGBA PNG 文件路径
    cache (Dict[str, np.ndarray]): 共享叠加层的解码缓存
    cacheable (bool): 仅被多帧共用的叠加层置 True；单帧专用置 False，用完即释放

    返回:
    np.ndarray: 合成后的 (H, W, 3) uint8 RGB 帧

    Composite a transparent RGBA PNG overlay onto an RGB frame using straight alpha
    (supports Chinese paths; only caches overlays shared across multiple frames).
    """
    h, w = rgb.shape[:2]
    rgba = cache.get(overlay_path) if cacheable else None
    if rgba is None or rgba.shape[:2] != (h, w):
        with Image.open(overlay_path) as im:
            im_rgba = im.convert("RGBA")
            if im_rgba.size != (w, h):
                im_rgba = im_rgba.resize((w, h), Image.Resampling.BILINEAR)
            rgba = np.asarray(im_rgba, dtype=np.uint8)
        if cacheable:
            cache[overlay_path] = rgba
    alpha = rgba[:, :, 3:4].astype(np.float32) * (1.0 / 255.0)
    blended = rgba[:, :, :3].astype(np.float32) * alpha + rgb.astype(np.float32) * (1.0 - alpha)
    return np.clip(np.rint(blended), 0, 255).astype(np.uint8)


def _crop(rgb: np.ndarray, rect: Sequence[float], out: Tuple[int, int]) -> np.ndarray:
    """按归一化框取图并缩放，框外填黑 / resample a normalised rectangle; black outside."""
    height, width = rgb.shape[:2]
    x, y = rect[0] * width, rect[1] * height
    kx, ky = rect[2] * width / out[0], rect[3] * height / out[1]
    matrix = np.float32([[kx, 0, x + (kx - 1) / 2], [0, ky, y + (ky - 1) / 2]])
    src = cv2.GaussianBlur(rgb, (0, 0), 0.4 * kx) if kx > 1.5 else rgb
    return cv2.warpAffine(src, matrix, out, flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP,
                          borderMode=cv2.BORDER_CONSTANT, borderValue=0)
