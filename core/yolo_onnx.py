# -*- coding: utf-8 -*-
"""
YOLO11-seg 的 ONNX Runtime 推理（SuperPicky 5，不依赖 torch / ultralytics）。
YOLO11-seg inference on ONNX Runtime (SuperPicky 5; no torch / ultralytics needed).

前后处理逐步复刻 ultralytics 8.4 对 .pt 模型的做法，让检测结果与现在线上一致：
1. LetterBox：按长边缩放到 imgsz（cv2 双线性），**最小矩形补边**（各边只补到 32 的倍数，灰 114，
   居中）——.pt 模型走的是这种 rect 推理，所以 3:2 的图在 imgsz=640 时实际输入是 448×640，不是 640×640。
2. BGR→RGB、/255、NCHW float32。
3. NMS：每框取最高类别分，分数 > conf；按类别偏移 7680 后做贪心 NMS（IoU 0.7），最多 300 个。
4. 掩码：系数 × proto → 双线性放大到**网络输入尺寸**（含补边）→ >0 二值化 → 框外清零；
   空掩码的检测丢弃。框再从网络输入坐标换回原图坐标并裁到图内。
   注意掩码尺寸是网络输入尺寸而非原图尺寸，这与 ultralytics 的 results.masks.data 一致（调用方自己 resize）。

Pre/post-processing mirrors ultralytics 8.4 for .pt models step by step so detections match the
current release: rect letterbox (pad only to a multiple of 32), BGR->RGB /255 NCHW, per-class-offset
greedy NMS, masks upsampled to the network input size (padding included), thresholded at 0 and cropped
to their boxes, empty masks dropped, boxes mapped back to the original image.
"""
from __future__ import annotations

import os
import threading
from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np

# ultralytics 的固定参数 / ultralytics constants
STRIDE = 32
PAD_VALUE = 114
DEFAULT_CONF = 0.25
DEFAULT_IOU = 0.7
MAX_DET = 300
MAX_NMS = 30000
MAX_WH = 7680  # 按类别偏移框坐标，让不同类别互不抑制 / per-class box offset for NMS


@dataclass
class Detections:
    """
    一张图的检测结果（全部是 numpy，坐标在调用方传入的图上）。
    Detections for one image (numpy only, coordinates on the image the caller passed in).

    属性 / Attributes:
        xyxy (np.ndarray): (N, 4) float32 框 / Boxes.
        conf (np.ndarray): (N,) float32 置信度 / Confidences.
        cls (np.ndarray): (N,) float32 类别 id（与 ultralytics 一样是浮点）/ Class ids (float, as ultralytics).
        masks (Optional[np.ndarray]): (N, H_in, W_in) uint8 0/1 掩码（与 ultralytics 相同），尺寸是网络输入尺寸；
            无检测时为 None / uint8 0/1 masks (as ultralytics) at the network input size; None when empty.
    """

    xyxy: np.ndarray
    conf: np.ndarray
    cls: np.ndarray
    masks: Optional[np.ndarray]

    def __len__(self) -> int:
        """检测个数 / Number of detections."""
        return int(self.conf.shape[0])


def rect_input_shape(image_hw: Tuple[int, int], imgsz: int) -> Tuple[Tuple[int, int], Tuple[int, int], Tuple[int, int, int, int]]:
    """
    算 rect 推理的网络输入尺寸、缩放后尺寸与四边补边（与 ultralytics LetterBox(auto=True) 相同）。
    Network input size, resized size and padding for rect inference (same as LetterBox(auto=True)).

    参数 / Parameters:
        image_hw (Tuple[int, int]): 原图 (高, 宽) / Image (height, width).
        imgsz (int): 推理边长（32 的倍数）/ Inference size (multiple of 32).

    返回 / Returns:
        Tuple: ((输入高, 输入宽), (缩放后宽, 缩放后高), (上, 下, 左, 右))
    """
    h0, w0 = image_hw
    r = min(imgsz / h0, imgsz / w0)
    # 与 ultralytics 一样用 Python round（银行家舍入）/ Python round, as ultralytics does
    new_w, new_h = round(w0 * r), round(h0 * r)
    dw = (imgsz - new_w) % STRIDE / 2
    dh = (imgsz - new_h) % STRIDE / 2
    top, bottom = round(dh - 0.1), round(dh + 0.1)
    left, right = round(dw - 0.1), round(dw + 0.1)
    return (new_h + top + bottom, new_w + left + right), (new_w, new_h), (top, bottom, left, right)


def preprocess(image_bgr: np.ndarray, imgsz: int) -> np.ndarray:
    """
    BGR 图 → 网络输入 (1, 3, H_in, W_in) float32 RGB 0-1。
    BGR image to the network input (1, 3, H_in, W_in) float32 RGB in 0-1.

    参数 / Parameters:
        image_bgr (np.ndarray): HWC uint8 BGR
        imgsz (int): 推理边长 / Inference size.

    返回 / Returns:
        np.ndarray
    """
    (_, _), (new_w, new_h), (top, bottom, left, right) = rect_input_shape(image_bgr.shape[:2], imgsz)
    img = image_bgr
    if (img.shape[1], img.shape[0]) != (new_w, new_h):
        img = cv2.resize(img, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
    img = cv2.copyMakeBorder(img, top, bottom, left, right, cv2.BORDER_CONSTANT, value=(PAD_VALUE,) * 3)
    x = img[..., ::-1].transpose(2, 0, 1)[None].astype(np.float32) / 255.0
    return np.ascontiguousarray(x)


def _nms(boxes: np.ndarray, scores: np.ndarray, iou_thres: float) -> np.ndarray:
    """
    贪心 NMS（与 torchvision.ops.nms 同义：按分数降序，IoU 大于阈值的被抑制）。
    Greedy NMS, same semantics as torchvision.ops.nms.

    参数 / Parameters:
        boxes (np.ndarray): (N, 4) xyxy
        scores (np.ndarray): (N,)
        iou_thres (float): IoU 阈值 / IoU threshold.

    返回 / Returns:
        np.ndarray: 保留下来的下标，按分数降序 / Kept indices, by descending score.
    """
    x1, y1, x2, y2 = boxes[:, 0], boxes[:, 1], boxes[:, 2], boxes[:, 3]
    areas = (x2 - x1).clip(0) * (y2 - y1).clip(0)
    order = np.argsort(-scores, kind="stable")
    keep: List[int] = []
    while order.size:
        i = int(order[0])
        keep.append(i)
        rest = order[1:]
        if not rest.size:
            break
        w = (np.minimum(x2[i], x2[rest]) - np.maximum(x1[i], x1[rest])).clip(0)
        h = (np.minimum(y2[i], y2[rest]) - np.maximum(y1[i], y1[rest])).clip(0)
        inter = w * h
        iou = inter / (areas[i] + areas[rest] - inter + 1e-12)
        order = rest[iou <= iou_thres]
    return np.asarray(keep, dtype=np.int64)


def postprocess(output0: np.ndarray, protos: np.ndarray, input_hw: Tuple[int, int], image_hw: Tuple[int, int],
                conf_thres: float = DEFAULT_CONF, iou_thres: float = DEFAULT_IOU,
                classes: Optional[Sequence[int]] = None, num_classes: int = 80) -> Detections:
    """
    网络原始输出 → Detections（NMS、掩码、坐标换算），步骤见模块说明。
    Raw network outputs to Detections (NMS, masks, coordinate mapping); see the module docstring.

    参数 / Parameters:
        output0 (np.ndarray): (1, 4+nc+32, A) 框(xywh, 输入坐标) + 类别分 + 掩码系数 / boxes, scores, coefficients.
        protos (np.ndarray): (1, 32, Hp, Wp) 掩码原型 / Mask prototypes.
        input_hw (Tuple[int, int]): 网络输入 (高, 宽) / Network input size.
        image_hw (Tuple[int, int]): 原图 (高, 宽) / Original image size.
        conf_thres (float): 置信度阈值 / Confidence threshold.
        iou_thres (float): NMS IoU 阈值 / NMS IoU threshold.
        classes (Optional[Sequence[int]]): 只保留这些类别 / Keep only these classes.
        num_classes (int): 类别数 / Number of classes.

    返回 / Returns:
        Detections
    """
    empty = Detections(np.zeros((0, 4), np.float32), np.zeros((0,), np.float32), np.zeros((0,), np.float32), None)
    pred = output0[0].T  # (A, 4+nc+32)
    scores_all = pred[:, 4:4 + num_classes]
    best = scores_all.max(1)
    pred, scores_all, best = pred[best > conf_thres], scores_all[best > conf_thres], best[best > conf_thres]
    if not pred.shape[0]:
        return empty
    cls = scores_all.argmax(1).astype(np.float32)
    if classes is not None:
        sel = np.isin(cls, np.asarray(list(classes), dtype=np.float32))
        pred, best, cls = pred[sel], best[sel], cls[sel]
        if not pred.shape[0]:
            return empty
    if pred.shape[0] > MAX_NMS:
        top = np.argsort(-best, kind="stable")[:MAX_NMS]
        pred, best, cls = pred[top], best[top], cls[top]

    xywh = pred[:, :4]
    boxes = np.empty_like(xywh)
    boxes[:, 0] = xywh[:, 0] - xywh[:, 2] / 2
    boxes[:, 1] = xywh[:, 1] - xywh[:, 3] / 2
    boxes[:, 2] = xywh[:, 0] + xywh[:, 2] / 2
    boxes[:, 3] = xywh[:, 1] + xywh[:, 3] / 2
    keep = _nms(boxes + cls[:, None] * MAX_WH, best, iou_thres)[:MAX_DET]
    boxes, best, cls, coef = boxes[keep], best[keep], cls[keep], pred[keep, 4 + num_classes:]

    # 掩码：系数 × 原型 → 放大到网络输入尺寸 → >0 → 框外清零 / masks at the network input size
    c, ph, pw = protos.shape[1:]
    logits = (coef @ protos[0].reshape(c, -1)).reshape(-1, ph, pw)
    in_h, in_w = input_hw
    masks = np.stack([cv2.resize(m, (in_w, in_h), interpolation=cv2.INTER_LINEAR) for m in logits])
    masks = (masks > 0).astype(np.uint8)
    cols = np.arange(in_w, dtype=np.float32)[None, None, :]
    rows = np.arange(in_h, dtype=np.float32)[None, :, None]
    bx = boxes[:, :, None, None]
    masks *= (cols >= bx[:, 0]) & (cols < bx[:, 2])
    masks *= (rows >= bx[:, 1]) & (rows < bx[:, 3])
    nonempty = masks.reshape(masks.shape[0], -1).max(1) > 0
    if not nonempty.all():
        boxes, best, cls, masks = boxes[nonempty], best[nonempty], cls[nonempty], masks[nonempty]

    # 框：网络输入坐标 → 原图坐标，裁到图内 / boxes back to the original image, clipped
    h0, w0 = image_hw
    gain = min(in_h / h0, in_w / w0)
    pad_x = round((in_w - round(w0 * gain)) / 2 - 0.1)
    pad_y = round((in_h - round(h0 * gain)) / 2 - 0.1)
    boxes = boxes.copy()
    boxes[:, [0, 2]] = ((boxes[:, [0, 2]] - pad_x) / gain).clip(0, w0)
    boxes[:, [1, 3]] = ((boxes[:, [1, 3]] - pad_y) / gain).clip(0, h0)
    if not boxes.shape[0]:
        return empty
    return Detections(boxes.astype(np.float32), best.astype(np.float32), cls, masks)


class OnnxYolo:
    """
    YOLO11-seg 的 ONNX 推理器：detect(image_bgr, imgsz, conf, classes)。业务代码请用 run_yolo，
    它对 ONNX 与 ultralytics 两种模型给出同样的 Detections。
    YOLO11-seg ONNX detector. Business code should call run_yolo, which returns the same Detections
    for both this and an ultralytics model.

    属性 / Attributes:
        onnx_path (str): 模型路径 / Model path.
    """

    # 同时保留的会话数（每个约等于一份权重的内存）/ Sessions kept at once (each holds a copy of the weights).
    MAX_SESSIONS = 4

    def __init__(self, onnx_path: str) -> None:
        """
        参数 / Parameters:
            onnx_path (str): 导出的 yolo11l-seg.onnx / Exported model.

        异常 / Raises:
            FileNotFoundError: 文件不存在 / File missing.
        """
        if not os.path.isfile(onnx_path):
            raise FileNotFoundError(f"[YOLO] ONNX 模型不存在 / model not found: {onnx_path}")
        self.onnx_path = onnx_path
        self._sessions: Dict[Tuple[str, Tuple[int, int]], object] = {}
        self._lock = threading.Lock()

    def detect(self, image_bgr: np.ndarray, imgsz: int = 640, conf: float = DEFAULT_CONF,
               classes: Optional[Sequence[int]] = None, force_cpu: bool = False) -> Detections:
        """
        检测一张图 / Detect one image.

        参数 / Parameters:
            image_bgr (np.ndarray): HWC uint8 BGR
            imgsz (int): 推理边长 / Inference size.
            conf (float): 置信度阈值 / Confidence threshold.
            classes (Optional[Sequence[int]]): 只保留这些类别 / Keep only these classes.
            force_cpu (bool): 强制用 CPU 会话（加速后端推理出错后的重试用）/ Force a CPU session (retry path).

        返回 / Returns:
            Detections
        """
        x = preprocess(image_bgr, imgsz)
        input_hw = (int(x.shape[2]), int(x.shape[3]))
        session = self._session_for(input_hw, cpu_only=force_cpu)
        output0, protos = session.run(None, {session.get_inputs()[0].name: x})
        return postprocess(output0, protos, input_hw, image_bgr.shape[:2], conf_thres=conf, classes=classes)

    def _session_for(self, input_hw: Tuple[int, int], cpu_only: bool):
        """
        取（或建）某个输入尺寸的会话。模型文件是动态尺寸，每种输入尺寸各固化一份再建会话
        （core.onnx_runtime.fix_dimensions，比直接跑动态尺寸快约 1/3）。一次选片通常只出现 2-4 种尺寸
        （横/竖 × 640/1024），最多同时留 MAX_SESSIONS 个，最久没用的先释放。
        Get or create the session for an input size. The file is dynamic; each input size gets its own
        fixed copy (core.onnx_runtime.fix_dimensions, about a third faster than running dynamic shapes).
        A culling run usually sees 2-4 sizes; at most MAX_SESSIONS are kept, least recently used first out.

        参数 / Parameters:
            input_hw (Tuple[int, int]): 网络输入 (高, 宽) / Network input size.
            cpu_only (bool): 只用 CPU / CPU only.

        返回 / Returns:
            onnxruntime.InferenceSession
        """
        from core.onnx_runtime import create_session  # noqa: PLC0415

        key = ("cpu" if cpu_only else "auto", input_hw)
        with self._lock:
            sess = self._sessions.pop(key, None)
            if sess is None:
                h, w = input_hw
                warmup = np.zeros((1, 3, h, w), dtype=np.float32)
                sess, _provider = create_session(
                    self.onnx_path, f"YOLO {h}x{w}", warmup,
                    fixed_dims={"batch": 1, "height": h, "width": w}, cpu_only=cpu_only)
            self._sessions[key] = sess  # 重新插入 = 标记为最近使用 / re-insert marks it most recent
            while len(self._sessions) > self.MAX_SESSIONS:
                self._sessions.pop(next(iter(self._sessions)))
            return sess


def yolo_onnx_path(pt_path: str) -> str:
    """
    与 .pt 同目录、同名的 .onnx；优先查找用户数据目录外置模型（支持无模型轻量更新包）。
    The .onnx next to the .pt (same stem), preferring externalized user-data models first.

    参数 / Parameters:
        pt_path (str): .pt 路径 / Weights path.

    返回 / Returns:
        str
    """
    sibling = os.path.splitext(pt_path)[0] + ".onnx"
    try:
        from core.model_paths import get_user_models_dir  # noqa: PLC0415

        user_candidate = get_user_models_dir() / os.path.basename(sibling)
        if user_candidate.is_file() and user_candidate.stat().st_size > 0:
            return str(user_candidate)
    except Exception:
        pass
    return sibling


def load_yolo(pt_path: str):
    """
    加载 YOLO：同名 .onnx 可用就用 OnnxYolo，否则用 ultralytics 加载 .pt（需要 torch）。
    Load YOLO: OnnxYolo when the sibling .onnx is usable, otherwise ultralytics with the .pt (needs torch).

    参数 / Parameters:
        pt_path (str): yolo11l-seg.pt 路径（ONNX 版按同名找）/ Path of the .pt (the .onnx is found by stem).

    返回 / Returns:
        OnnxYolo | ultralytics.YOLO

    异常 / Raises:
        FileNotFoundError: 两种模型文件都没有 / Neither model file exists.
    """
    from core.onnx_runtime import onnx_model_usable  # noqa: PLC0415

    onnx_path = yolo_onnx_path(pt_path)
    if onnx_model_usable(onnx_path):
        return OnnxYolo(onnx_path)
    if not os.path.exists(pt_path):
        raise FileNotFoundError(f"YOLO model file not found: {pt_path}")
    from ultralytics import YOLO  # noqa: PLC0415

    from config import ensure_cv2_thread_pool  # noqa: PLC0415

    # ultralytics 导入时会全局 cv2.setNumThreads(0)，立即恢复线程池
    # ultralytics globally disables the cv2 thread pool at import; restore it
    ensure_cv2_thread_pool()
    return YOLO(pt_path)


def _to_numpy(value) -> np.ndarray:
    """torch 张量或 numpy → numpy / A torch tensor or numpy array to numpy."""
    if hasattr(value, "cpu"):
        value = value.cpu()
    if hasattr(value, "numpy"):
        value = value.numpy()
    return np.asarray(value)


def run_yolo(model, image_bgr: np.ndarray, imgsz: int = 640, conf: float = DEFAULT_CONF,
             classes: Optional[Sequence[int]] = None, device: Optional[str] = None,
             force_cpu: bool = False) -> Detections:
    """
    跑一次 YOLO，统一返回 Detections（numpy）。OnnxYolo 直接推理；其他模型（ultralytics YOLO，或测试里的
    同接口替身）按 ultralytics 的调用方式跑，再把 results[0] 的 boxes / masks 转成 numpy。
    Run YOLO once and return Detections (numpy). OnnxYolo runs directly; any other model (ultralytics,
    or a test double with its interface) is called the ultralytics way and results[0] is converted.

    参数 / Parameters:
        model: OnnxYolo 或 ultralytics YOLO / Model.
        image_bgr (np.ndarray): HWC uint8 BGR
        imgsz (int): 推理边长，默认 640（与 ultralytics 对 yolo11 的默认一致）/ Inference size (640 default).
        conf (float): 置信度阈值，默认 0.25（同 ultralytics）/ Confidence threshold (0.25 default).
        classes (Optional[Sequence[int]]): 只保留这些类别 / Keep only these classes.
        device (Optional[str]): ultralytics 的推理设备（"mps"/"cuda"/"cpu"）；ONNX 忽略它——没装 torch 时
            get_best_device() 总是报 "cpu"，不能拿它决定 ONNX 用不用 CPU /
            ultralytics device; ignored by ONNX (without torch get_best_device() always says "cpu").
        force_cpu (bool): 强制 CPU：ONNX 改用 CPU 会话，ultralytics 改用 device="cpu"（出错重试用）/
            Force CPU: a CPU session for ONNX, device="cpu" for ultralytics (retry after errors).

    返回 / Returns:
        Detections
    """
    if isinstance(model, OnnxYolo):
        return model.detect(image_bgr, imgsz=imgsz, conf=conf, classes=classes, force_cpu=force_cpu)
    kwargs = {"imgsz": imgsz, "conf": conf, "verbose": False}
    if classes is not None:
        kwargs["classes"] = list(classes)
    if force_cpu:
        kwargs["device"] = "cpu"
    elif device is not None:
        kwargs["device"] = device
    results = model(image_bgr, **kwargs)
    r = results[0]
    boxes = getattr(r, "boxes", None)
    masks_obj = getattr(r, "masks", None)
    if boxes is None or len(boxes) == 0:
        det = Detections(np.zeros((0, 4), np.float32), np.zeros((0,), np.float32), np.zeros((0,), np.float32), None)
    else:
        det = Detections(_to_numpy(boxes.xyxy).astype(np.float32), _to_numpy(boxes.conf).astype(np.float32),
                         _to_numpy(boxes.cls).astype(np.float32),
                         _to_numpy(masks_obj.data) if masks_obj is not None else None)
    del results, r  # 立即释放 GPU 张量 / release GPU tensors right away
    return det
