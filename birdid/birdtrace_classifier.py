# -*- coding: utf-8 -*-
"""
BirdTrace 识鸟模型 / BirdTrace bird-ID model.

BirdTrace FastViT-MA36（作者 Warden，https://huggingface.co/warden123/BirdTrace-FastViT-MA36-10K ，
CC BY-NC 4.0，iNaturalist 数据自训）：10480 类、384×384 RGB 输入、输出原始 logits。

推理：timm 自带的 fastvit_ma36 结构，经 timm 的 Apple 权重转换函数加载 BirdTrace 发布的 safetensors（Apple
ml-fastvit 原始命名），再做 FastViT 推理融合（reparameterize，结果不变、实测 MPS 35→22 ms/张），跑在最佳
设备上（Apple Silicon=MPS，Windows=CUDA，其余 CPU）。softmax 后按 birdtrace_class_map.json 把概率累加到鸟种库
类别号（birdid.class_mapping），之后的取前 K 名、鸟名、地区过滤、罕见度见 bird_identifier。

BirdTrace FastViT-MA36 (by Warden, CC BY-NC 4.0, trained on iNaturalist): 10480 classes, 384x384 RGB input,
raw logits. Built with timm's fastvit_ma36, loaded from the released safetensors (Apple ml-fastvit names) via
timm's checkpoint converter, then reparameterised for inference (same outputs, MPS 35->22 ms per image), on the
best available device. Softmax probabilities are summed onto species-DB class ids via birdtrace_class_map.json.

SuperPicky 5：models/birdtrace_fastvit_ma36_10k_fp16w.onnx 存在且 onnxruntime 可用时改走 ONNX Runtime
（BirdTraceOnnxClassifier，后端见 core.onnx_runtime），否则仍走上面的 PyTorch 路径；SUPERPICKY_BACKEND=torch
强制旧路径，用于逐张对比。ONNX 文件由 scripts_dev/export_onnx.py 从同一份 safetensors 导出（先做推理融合，
否则 CoreML 要把图切成几十段、慢约 6 倍）。两条路径前处理与输出完全相同。

SuperPicky 5: when models/birdtrace_fastvit_ma36_10k_fp16w.onnx exists and onnxruntime is usable, inference runs
on ONNX Runtime (BirdTraceOnnxClassifier, backend in core.onnx_runtime); otherwise the PyTorch path above.
SUPERPICKY_BACKEND=torch forces the old path for A/B runs. The ONNX file is exported from the same
safetensors by scripts_dev/export_onnx.py (reparameterised first; unfused, CoreML splits the graph into
dozens of partitions and runs about 6x slower). Both paths share preprocessing and outputs.
"""
import json
import os
import threading
from typing import List, Optional, Union

import numpy as np
from PIL import Image

from birdid.class_mapping import aggregate_probs

BIRDTRACE_INPUT = 384
BIRDTRACE_ARCH = "fastvit_ma36"
BIRDTRACE_WEIGHTS_FILE = "birdtrace_fastvit_ma36_10k.safetensors"
# 权重 FP16 存储、FP32 计算的版本（core.onnx_runtime.FP16W_SUFFIX）/ FP16-stored weights, FP32 compute.
BIRDTRACE_ONNX_FILE = "birdtrace_fastvit_ma36_10k_fp16w.onnx"
BIRDTRACE_CLASS_MAP_FILE = "birdtrace_class_map.json"
IMAGENET_MEAN = (0.485, 0.456, 0.406)
IMAGENET_STD = (0.229, 0.224, 0.225)


def square_input(image: Image.Image, is_yolo_cropped: bool, size: int = BIRDTRACE_INPUT) -> Image.Image:
    """
    取图：YOLO 方形裁剪图（带真实背景）直接缩放；原图先取中心正方形。BirdTrace 未公开训练时的裁法，这种取法
    在 2026-10-21 五批人工核对数据上验证过。

    Framing: resize YOLO square crops (real background) directly; center-square full images first. BirdTrace
    does not publish its training crop; this framing was validated on five hand-checked sets (2026-10-21).

    参数 / Parameters:
        image (Image.Image): 输入图 / Input image.
        is_yolo_cropped (bool): 是否已是 YOLO 方形裁剪 / Whether already a YOLO square crop.
        size (int): 输出边长 / Output side length.

    返回 / Returns:
        Image.Image: size×size 的 RGB 图 / RGB image of size x size.
    """
    if image.mode != "RGB":
        image = image.convert("RGB")
    if not is_yolo_cropped:
        w, h = image.size
        side = min(w, h)
        image = image.crop(((w - side) // 2, (h - side) // 2, (w - side) // 2 + side, (h - side) // 2 + side))
    return image.resize((size, size), Image.BICUBIC)


def prepare_input(image: Image.Image, is_yolo_cropped: bool) -> np.ndarray:
    """
    单张图 → 模型输入：取方图、除以 255、按 ImageNet 均值方差归一化，NCHW float32。
    One image to model input: square framing, /255, ImageNet normalisation, NCHW float32.

    PyTorch 与 ONNX 两条路径共用，保证喂给模型的数完全一样。
    Shared by the PyTorch and ONNX paths so both models see identical numbers.

    参数 / Parameters:
        image (Image.Image): 输入图 / Input image.
        is_yolo_cropped (bool): 是否已是 YOLO 方形裁剪 / Whether already a YOLO square crop.

    返回 / Returns:
        np.ndarray: (1, 3, 384, 384) float32
    """
    x = np.asarray(square_input(image, is_yolo_cropped), dtype=np.float32) / 255.0
    mean = np.asarray(IMAGENET_MEAN, dtype=np.float32)
    std = np.asarray(IMAGENET_STD, dtype=np.float32)
    x = (x - mean) / std
    return np.ascontiguousarray(x.transpose(2, 0, 1)[None], dtype=np.float32)


def softmax_to_species(logits: np.ndarray, class_map: List[int]) -> np.ndarray:
    """
    BirdTrace 原始 logits → softmax → 累加到鸟种库类别 / Logits to softmax, summed onto species-DB classes.

    参数 / Parameters:
        logits (np.ndarray): (10480,) 原始 logits / Raw logits.
        class_map (List[int]): BirdTrace 类别 → 鸟种库类别号（-1 为没对上）/ BirdTrace class to DB class id.

    返回 / Returns:
        np.ndarray: (NUM_CLASSES,)
    """
    logits = logits.astype(np.float64)
    e = np.exp(logits - logits.max())
    return aggregate_probs(e / e.sum(), class_map)


def birdtrace_available(weights_path: str, class_map_path: str, onnx_path: Optional[str] = None) -> bool:
    """
    对照表在，且当前要走的那条路径的模型文件在，才算可用。
    Available when the class map exists and the model file of the path in use exists.

    ONNX 可用（onnx_path 给了、文件在、onnxruntime 能用）时看 .onnx，否则看 safetensors。
    With ONNX usable (onnx_path given, file present, onnxruntime importable) the .onnx counts,
    otherwise the safetensors.

    参数 / Parameters:
        weights_path (str): safetensors 权重路径 / Weights path.
        class_map_path (str): 对照表 JSON 路径 / Class-map JSON path.
        onnx_path (Optional[str]): ONNX 模型路径 / ONNX model path.

    返回 / Returns:
        bool
    """
    if not os.path.isfile(class_map_path):
        return False
    if use_onnx(onnx_path):
        return True
    return os.path.isfile(weights_path)


def use_onnx(onnx_path: Optional[str]) -> bool:
    """
    是否走 ONNX 路径：给了路径、文件在、onnxruntime 能用且没被强制走 torch。
    Whether to use ONNX: a path is given, the file exists, and core.onnx_runtime allows it.

    参数 / Parameters:
        onnx_path (Optional[str]): ONNX 模型路径 / ONNX model path.

    返回 / Returns:
        bool
    """
    from core.onnx_runtime import onnx_model_usable  # noqa: PLC0415

    return onnx_model_usable(onnx_path)


def load_class_map(class_map_path: str) -> List[int]:
    """
    读 BirdTrace 类别 → 鸟种库类别号对照表 / Load the BirdTrace-to-species-DB class map.

    参数 / Parameters:
        class_map_path (str): 对照表 JSON 路径 / Class-map JSON path.

    返回 / Returns:
        List[int]

    异常 / Raises:
        FileNotFoundError: 文件不存在 / File missing.
    """
    if not os.path.isfile(class_map_path):
        raise FileNotFoundError(f"BirdTrace: 缺少文件 / missing: {class_map_path}")
    with open(class_map_path, encoding="utf-8") as f:
        return json.load(f)["class_map"]


def build_torch_model(weights_path: str, num_classes: int):
    """
    在 CPU 上建 BirdTrace 的 PyTorch 模型：加载 safetensors、对上 timm 命名、推理融合、eval。
    Build the BirdTrace PyTorch model on CPU: load safetensors, map to timm names, reparameterise, eval.

    PyTorch 推理路径与 scripts_dev/export_onnx.py 共用，保证导出的 ONNX 与线上 PyTorch 是同一个模型。
    Shared by the PyTorch path and scripts_dev/export_onnx.py, so the exported ONNX is the same model.

    参数 / Parameters:
        weights_path (str): safetensors 权重路径 / Weights path.
        num_classes (int): 类别数（对照表长度）/ Number of classes (class-map length).

    返回 / Returns:
        torch.nn.Module: CPU 上、已融合、eval 模式的模型 / Reparameterised eval model on CPU.

    异常 / Raises:
        FileNotFoundError: 缺权重 / Weights missing.
        RuntimeError: 权重与模型结构对不上 / Weights do not match the architecture.
    """
    import timm  # noqa: PLC0415  只在用到时导入 / lazy import
    from safetensors.torch import load_file  # noqa: PLC0415
    from timm.models.fastvit import checkpoint_filter_fn  # noqa: PLC0415
    from timm.utils.model import reparameterize_model  # noqa: PLC0415

    if not os.path.isfile(weights_path):
        raise FileNotFoundError(f"BirdTrace: 缺少文件 / missing: {weights_path}")
    state = load_file(weights_path, device="cpu")
    state = {k[len("backbone."):] if k.startswith("backbone.") else k: v for k, v in state.items()}
    model = timm.create_model(BIRDTRACE_ARCH, pretrained=False, num_classes=num_classes)
    # 发布的是 Apple ml-fastvit 原始命名，timm 的转换函数换成 timm 命名；strict 保证一一对上
    # Released with Apple ml-fastvit names; timm's converter renames them, strict=True checks a full match.
    model.load_state_dict(checkpoint_filter_fn(state, model), strict=True)
    return reparameterize_model(model.eval())


class BirdTraceClassifier:
    """
    BirdTrace 推理 + 类别映射 / BirdTrace inference plus class mapping.
    """

    def __init__(self, weights_path: str, class_map_path: str) -> None:
        """
        先在 CPU 上建模型、加载权重、推理融合，再搬到最佳设备（get_best_device）；搬设备或首推失败时退回 CPU。
        Build, load and reparameterise on CPU first, then move to the best device; fall back to CPU on failure.

        参数 / Parameters:
            weights_path (str): safetensors 权重路径 / Weights path.
            class_map_path (str): 对照表 JSON 路径 / Class-map JSON path.

        异常 / Raises:
            FileNotFoundError: 缺权重或对照表 / Weights or class map missing.
            RuntimeError: 权重与模型结构对不上 / Weights do not match the architecture.
        """
        import torch  # noqa: PLC0415  只在用到时导入 / lazy import

        from config import get_best_device  # noqa: PLC0415

        self.class_map: List[int] = load_class_map(class_map_path)
        model = build_torch_model(weights_path, len(self.class_map))

        device = torch.device(str(get_best_device()))
        try:
            model = model.to(device)
            with torch.no_grad():
                model(torch.zeros(1, 3, BIRDTRACE_INPUT, BIRDTRACE_INPUT, device=device))
        except Exception as e:  # noqa: BLE001
            print(f"[BirdTrace] {device} 初始化失败，改用 CPU / {device} init failed, falling back to CPU: {e}")
            device = torch.device("cpu")
            model = model.to(device)
        self._model = model
        self._device = device
        self._lock = threading.Lock()
        mapped = len({c for c in self.class_map if c >= 0})
        print(f"[BirdTrace] {len(self.class_map)} 类，对上鸟种库 {mapped} 类，设备 / device {device}")

    def logits(self, image: Image.Image, is_yolo_cropped: bool) -> np.ndarray:
        """
        单张图 → BirdTrace 自己 10480 类的原始 logits / Raw logits over BirdTrace's own classes.

        参数 / Parameters:
            image (Image.Image): 输入图 / Input image.
            is_yolo_cropped (bool): 是否已是 YOLO 方形裁剪 / Whether already a YOLO square crop.

        返回 / Returns:
            np.ndarray: (10480,) float64
        """
        import torch  # noqa: PLC0415

        t = torch.from_numpy(prepare_input(image, is_yolo_cropped))
        with self._lock, torch.no_grad():
            out = self._model(t.to(self._device))[0].float().cpu().numpy()
        return out.astype(np.float64)

    def probs(self, image: Image.Image, is_yolo_cropped: bool) -> np.ndarray:
        """
        单张图 → 鸟种库类别上的概率 / Probabilities over species-DB classes.

        参数 / Parameters:
            image (Image.Image): 输入图 / Input image.
            is_yolo_cropped (bool): 是否已是 YOLO 方形裁剪 / Whether already a YOLO square crop.

        返回 / Returns:
            np.ndarray: (NUM_CLASSES,)
        """
        return softmax_to_species(self.logits(image, is_yolo_cropped), self.class_map)


class BirdTraceOnnxClassifier:
    """
    BirdTrace 的 ONNX Runtime 推理 + 类别映射；接口与 BirdTraceClassifier 相同。
    BirdTrace on ONNX Runtime plus class mapping; same interface as BirdTraceClassifier.
    """

    def __init__(self, onnx_path: str, class_map_path: str) -> None:
        """
        建 ORT 会话（加速后端失败自动退回 CPU，见 core.onnx_runtime.create_session）并预热一次。
        Create the ORT session (CPU fallback on accelerator failure) and warm it up once.

        参数 / Parameters:
            onnx_path (str): .onnx 路径 / ONNX model path.
            class_map_path (str): 对照表 JSON 路径 / Class-map JSON path.

        异常 / Raises:
            FileNotFoundError: 缺模型或对照表 / Model or class map missing.
            ValueError: 模型输出类别数与对照表长度不符 / Output size does not match the class map.
        """
        from core.onnx_runtime import create_session  # noqa: PLC0415

        self.class_map: List[int] = load_class_map(class_map_path)
        warmup = np.zeros((1, 3, BIRDTRACE_INPUT, BIRDTRACE_INPUT), dtype=np.float32)
        self._session, self.provider = create_session(onnx_path, "BirdTrace", warmup)
        self._input = self._session.get_inputs()[0].name
        out_dim = self._session.get_outputs()[0].shape[-1]
        if isinstance(out_dim, int) and out_dim != len(self.class_map):
            raise ValueError(f"BirdTrace: ONNX 输出 {out_dim} 类，对照表 {len(self.class_map)} 类 / "
                             f"ONNX outputs {out_dim} classes, class map has {len(self.class_map)}")
        self._lock = threading.Lock()
        mapped = len({c for c in self.class_map if c >= 0})
        print(f"[BirdTrace] {len(self.class_map)} 类，对上鸟种库 {mapped} 类，ONNX / {self.provider}")

    def logits(self, image: Image.Image, is_yolo_cropped: bool) -> np.ndarray:
        """
        单张图 → BirdTrace 自己 10480 类的原始 logits / Raw logits over BirdTrace's own classes.

        参数 / Parameters:
            image (Image.Image): 输入图 / Input image.
            is_yolo_cropped (bool): 是否已是 YOLO 方形裁剪 / Whether already a YOLO square crop.

        返回 / Returns:
            np.ndarray: (10480,) float64
        """
        x = prepare_input(image, is_yolo_cropped)
        with self._lock:
            out = self._session.run(None, {self._input: x})[0][0]
        return np.asarray(out, dtype=np.float64)

    def probs(self, image: Image.Image, is_yolo_cropped: bool) -> np.ndarray:
        """
        单张图 → 鸟种库类别上的概率 / Probabilities over species-DB classes.

        参数 / Parameters:
            image (Image.Image): 输入图 / Input image.
            is_yolo_cropped (bool): 是否已是 YOLO 方形裁剪 / Whether already a YOLO square crop.

        返回 / Returns:
            np.ndarray: (NUM_CLASSES,)
        """
        return softmax_to_species(self.logits(image, is_yolo_cropped), self.class_map)


BirdTraceModel = Union[BirdTraceClassifier, BirdTraceOnnxClassifier]

_BIRDTRACE: Optional[BirdTraceModel] = None
_BIRDTRACE_LOCK = threading.Lock()


def get_birdtrace_classifier(weights_path: str, class_map_path: str,
                             onnx_path: Optional[str] = None) -> BirdTraceModel:
    """
    懒加载单例：ONNX 可用就走 ONNX，否则走 PyTorch（见 use_onnx）。
    Lazily created singleton: ONNX when usable (see use_onnx), otherwise PyTorch.

    参数 / Parameters:
        weights_path (str): safetensors 权重路径 / Weights path.
        class_map_path (str): 对照表 JSON 路径 / Class-map JSON path.
        onnx_path (Optional[str]): ONNX 模型路径 / ONNX model path.

    返回 / Returns:
        BirdTraceModel
    """
    global _BIRDTRACE
    with _BIRDTRACE_LOCK:
        if _BIRDTRACE is None:
            if use_onnx(onnx_path):
                _BIRDTRACE = BirdTraceOnnxClassifier(onnx_path, class_map_path)
            else:
                _BIRDTRACE = BirdTraceClassifier(weights_path, class_map_path)
        return _BIRDTRACE
