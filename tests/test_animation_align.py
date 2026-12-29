# -*- coding: utf-8 -*-
"""动图对齐核心：配准、求解、取景 / animation alignment: registration, solving, framing."""
import cv2
import numpy as np

from core.animation.align import Roi, crop_rects, register, solve


def _texture(seed: int = 1) -> np.ndarray:
    noise = np.random.default_rng(seed).integers(0, 255, (600, 800)).astype(np.float32)
    return cv2.GaussianBlur(noise, (0, 0), 3)


def _shift(img: np.ndarray, dx: float, dy: float) -> np.ndarray:
    return cv2.warpAffine(img, np.float32([[1, 0, dx], [0, 1, dy]]), (800, 600), flags=cv2.INTER_CUBIC,
                          borderMode=cv2.BORDER_REFLECT)


def test_register_recovers_subpixel_shift_even_with_wrong_centres():
    a = _texture()
    b = _shift(a, 7.4, -3.6)
    # 两帧的眼点估计各有几像素误差 / both eye estimates are a few px off
    ra, rb = Roi.whole(a), Roi.whole(b)
    delta, quality = register(ra, rb, np.array([400.0, 300.0]), np.array([404.0, 299.0]), 128)
    assert np.allclose(delta, [7.4, -3.6], atol=0.2)
    assert quality >= 12


def test_roi_with_offset_and_scale_gives_source_pixel_shift():
    a = _texture()
    b = _shift(a, 10, 6)
    ra = Roi.cut(a, (200, 150, 600, 450), max_side=300)
    rb = Roi.cut(b, (220, 160, 620, 460), max_side=300)
    delta, _ = register(ra, rb, np.array([400.0, 300.0]), np.array([408.0, 305.0]), 160)
    assert np.allclose(delta, [10, 6], atol=0.4)


def test_solve_trusts_links_over_noisy_points_and_keeps_manual_point():
    truth = np.array([[100.0 + 10 * i, 50.0] for i in range(8)])
    noisy = truth + np.random.default_rng(2).normal(0, 6, truth.shape)
    noisy[3] = truth[3]
    sigma = np.full(8, 6.0)
    sigma[3] = 0.5  # 手动点的 / clicked by hand
    links = np.vstack([[0, 0], np.diff(truth, axis=0)])
    out = solve(noisy, sigma, links, np.full(8, 0.2))
    assert np.abs(out - truth).max() < 0.6


def test_crop_rects_keep_eye_position_and_shrink_to_fit():
    eyes = np.array([[500.0, 300.0], [40.0, 300.0]])
    rects, side = crop_rects(eyes, (1000, 800), side=400, aspect=(1, 1), min_shrink=1 / 1.6)
    # 第二帧贴边：整段一起收紧，但最多 1.6 倍 / edge frame: the clip shrinks, at most 1.6x
    assert side == 250
    for (x, y, w, h), eye in zip(rects, eyes):
        assert np.allclose([x + w * 0.5, y + h * 0.45], eye)
        assert (w, h) == (250, 250)
