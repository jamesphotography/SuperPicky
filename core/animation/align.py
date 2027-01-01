"""
动图对齐核心：相位相关配准、稳健最小二乘求解、取景。只依赖 numpy 与 OpenCV。
对齐思路参考 cyandee/BirdLock（AGPL-3.0），代码自行编写。

Alignment core for burst animations: phase-correlation registration, robust least squares
and framing (numpy + OpenCV only). The approach follows cyandee/BirdLock (AGPL-3.0);
this code is our own.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import List, Sequence, Tuple

import cv2
import numpy as np

PATCH = 128
MIN_QUALITY = 12.0
EYE_AT = (0.5, 0.45)

_YY, _XX = np.mgrid[0:PATCH, 0:PATCH]
_HALF = (PATCH - 1) / 2
_WINDOW = np.exp(-0.5 * ((_XX - _HALF) ** 2 + (_YY - _HALF) ** 2) / (PATCH / 5) ** 2) * np.sqrt(
    np.outer(np.hanning(PATCH), np.hanning(PATCH)))
_FREQ = np.fft.fftfreq(PATCH) * PATCH
_LOWPASS = np.exp(-0.5 * (_FREQ[None, :] ** 2 + _FREQ[:, None] ** 2) * (2 * np.pi * 1.1 / PATCH) ** 2)


@dataclass
class Roi:
    """
    一帧里鸟周围的灰度小图，坐标仍按原图像素给出。
    A grey cut-out around the bird, addressed in source pixels.

    属性 / Attributes:
        gray (np.ndarray): uint8 灰度图，用时才转浮点，省四分之三内存
            Grey uint8 pixels, made float only when sampled, for a quarter of the memory.
        origin (Tuple[float, float]): 左上角在原图中的位置 / Top-left in the source.
        scale (float): 小图像素 / 原图像素 / Cut-out px per source px.
    """

    gray: np.ndarray
    origin: Tuple[float, float]
    scale: float

    @staticmethod
    def whole(gray: np.ndarray) -> "Roi":
        return Roi(gray.astype(np.float32), (0.0, 0.0), 1.0)

    @staticmethod
    def cut(gray: np.ndarray, rect: Sequence[float], max_side: int = 2000) -> "Roi":
        """按 (x0, y0, x1, y1) 裁出并限制大小 / cut a rectangle and cap its size."""
        h, w = gray.shape[:2]
        x0, y0 = max(0, int(rect[0])), max(0, int(rect[1]))
        x1, y1 = min(w, int(np.ceil(rect[2]))), min(h, int(np.ceil(rect[3])))
        part = gray[y0:y1, x0:x1]
        scale = min(1.0, max_side / max(part.shape[:2]))
        if scale < 1.0:
            part = cv2.resize(part, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        return Roi(part.copy(), (float(x0), float(y0)), scale)

    def patch(self, centre: np.ndarray, side: float) -> np.ndarray:
        """以 centre 为中心、边长 side（原图像素）的方块，缩到 PATCH / square patch, resampled."""
        cx, cy = (np.asarray(centre, float) - self.origin + 0.5) * self.scale - 0.5
        k = side * self.scale / PATCH
        matrix = np.float32([[k, 0, cx - k * _HALF], [0, k, cy - k * _HALF]])
        src = self.gray.astype(np.float32)
        if k > 1.5:
            src = cv2.GaussianBlur(src, (0, 0), 0.4 * k)
        return cv2.warpAffine(src, matrix, (PATCH, PATCH), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP,
                              borderMode=cv2.BORDER_REPLICATE).astype(np.float64)


def _spectrum(p: np.ndarray) -> np.ndarray:
    return np.fft.fft2((p - (p * _WINDOW).sum() / _WINDOW.sum()) * _WINDOW)


def _sub(low: float, mid: float, high: float) -> float:
    low, mid, high = np.log(np.maximum([low, mid, high], 1e-9))
    d = low - 2 * mid + high
    return 0.0 if abs(d) < 1e-12 else float(np.clip(0.5 * (low - high) / d, -0.5, 0.5))


def _peak(a: np.ndarray, b: np.ndarray) -> Tuple[np.ndarray, float]:
    cross = np.conj(_spectrum(a)) * _spectrum(b)
    corr = np.real(np.fft.ifft2(cross * _LOWPASS / (np.abs(cross) + 1e-9)))
    py, px = np.unravel_index(np.argmax(corr), corr.shape)
    shift = np.array([px + _sub(corr[py, px - 1], corr[py, px], corr[py, (px + 1) % PATCH]),
                      py + _sub(corr[py - 1, px], corr[py, px], corr[(py + 1) % PATCH, px])])
    shift[shift > PATCH / 2] -= PATCH
    dx = np.minimum(np.abs(_XX - px), PATCH - np.abs(_XX - px))
    dy = np.minimum(np.abs(_YY - py), PATCH - np.abs(_YY - py))
    rest = corr[(dx > 4) | (dy > 4)]
    return shift, float((corr[py, px] - rest.mean()) / (rest.std() + 1e-12))


def register(a: Roi, b: Roi, ca: np.ndarray, cb: np.ndarray, side: float) -> Tuple[np.ndarray, float]:
    """
    头部从 a 到 b 的位移（原图像素）与可信度。
    Head displacement from frame a to frame b in source px, and its quality.

    参数 / Parameters:
        a, b (Roi): 相邻两帧 / Two neighbouring frames.
        ca, cb (np.ndarray): 两帧的眼点估计 / Eye estimates in each frame.
        side (float): 头部方块边长 / Head patch side in source px.

    返回 / Returns:
        Tuple[np.ndarray, float]: (dx, dy) 与峰值可信度 / displacement and peak quality.
    """
    patch_a = a.patch(ca, side)
    centre = np.asarray(cb, float).copy()
    quality = 0.0
    for step in range(4):
        shift, q = _peak(patch_a, b.patch(centre, side))
        if step == 0:
            quality = q
        centre = centre + shift * side / PATCH
        if np.hypot(*shift) < 0.01 or np.hypot(*(centre - cb)) > side / 3:
            break
    return centre - ca, quality


def link_sigma(side: float, quality: float) -> float:
    return side / PATCH * (0.05 + 12.0 / quality)


def solve(points: np.ndarray, sigma: np.ndarray, links: np.ndarray, links_sigma: np.ndarray) -> np.ndarray:
    """
    稳健最小二乘：眼点（绝对位置，Huber）与帧间位移（Cauchy）一起解。
    Robust least squares over eye points (absolute, Huber) and frame links (Cauchy).

    参数 / Parameters:
        points (np.ndarray): (n, 2) 眼点 / Eye points.
        sigma (np.ndarray): (n,) 眼点误差 / Their std-dev.
        links (np.ndarray): (n, 2)，links[i] 是 i-1 到 i 的位移 / Displacement from i-1 to i.
        links_sigma (np.ndarray): (n,)；很大表示没有配准 / Huge means no registration.

    返回 / Returns:
        np.ndarray: (n, 2) 解出的眼位置 / Solved eye positions.
    """
    n = len(points)
    w0, l0 = 1 / sigma ** 2, 1 / links_sigma ** 2
    w, l = w0.copy(), l0.copy()
    x = points.astype(float)
    for _ in range(12):
        lhs = np.diag(w)
        rhs = w[:, None] * points
        for i in range(1, n):
            lhs[i, i] += l[i]
            lhs[i - 1, i - 1] += l[i]
            lhs[i, i - 1] -= l[i]
            lhs[i - 1, i] -= l[i]
            rhs[i] += l[i] * links[i]
            rhs[i - 1] -= l[i] * links[i]
        x = np.linalg.solve(lhs, rhs)
        err = np.linalg.norm(x - points, axis=1)
        w = w0 * np.minimum(1, 1.5 * sigma / (err + 1e-9))
        if n > 1:
            link_err = np.linalg.norm(np.diff(x, axis=0) - links[1:], axis=1)
            l[1:] = l0[1:] / (1 + (link_err / (3 * links_sigma[1:])) ** 2)
    return x


def crop_rects(eyes: np.ndarray, size: Tuple[int, int], side: float, aspect: Tuple[int, int],
               min_shrink: float, anchor: Tuple[float, float] = EYE_AT) -> Tuple[List[Tuple[float, float, float, float]], float]:
    """
    整段同一尺寸的裁剪框，鸟眼固定在 `anchor`（默认横向正中、纵向 45%）。超出原图先整体收紧，仍超出的部分留给调用方填黑。
    Same-sized crop rectangles with the eye at `anchor` (default 50%, 45%). The whole clip shrinks to stay inside
    the photo; whatever still sticks out is left for the caller to fill with black.

    返回 / Returns:
        Tuple[list, float]: 每帧的 (x, y, w, h) 与收紧后的短边 / rectangles and the final short side.
    """
    ax, ay = aspect
    w, h = side * max(1.0, ax / ay), side * max(1.0, ay / ax)
    width, height = size
    fit = 1.0
    for x, y in eyes:
        fit = min(fit, x / (w * anchor[0]), (width - x) / (w * (1 - anchor[0])),
                  y / (h * anchor[1]), (height - y) / (h * (1 - anchor[1])))
    fit = max(fit, min_shrink)
    w, h = w * fit, h * fit
    rects = [(float(x - w * anchor[0]), float(y - h * anchor[1]), float(w), float(h)) for x, y in eyes]
    return rects, float(side * fit)
