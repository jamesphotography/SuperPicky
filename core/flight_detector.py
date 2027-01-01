#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Flight Detector - 飞版检测模块。
Flight Detector module.

使用 EfficientNet-B3 模型检测鸟类是否处于飞行。
Uses an EfficientNet-B3 model to determine whether a bird is in flight.

SuperPicky 5：权重旁边有 `<权重名>_fp16w.onnx`（scripts_dev/export_onnx.py flight 导出，权重 FP16 存储、FP32 计算）
且 onnxruntime 可用时走 ONNX Runtime（core.onnx_runtime），否则仍走 PyTorch；SUPERPICKY_BACKEND=torch 强制旧路径。
torch 只在走 PyTorch 路径时才导入。两条路径都是 FP32 计算，预处理共用（与原 torchvision 变换逐位一致）。

SuperPicky 5: with `<weights>_fp16w.onnx` (FP16-stored weights, FP32 compute) next to the weights and onnxruntime usable, inference runs on ONNX Runtime;
otherwise PyTorch (SUPERPICKY_BACKEND=torch forces it). torch is imported only on the PyTorch path. Both
paths are FP32 and share preprocessing (bit-identical to the former torchvision transform).
"""

from pathlib import Path
from dataclasses import dataclass
from typing import TYPE_CHECKING, List, Optional, Union
import numpy as np

if TYPE_CHECKING:  # 只用于类型注解，运行时不导入 torch / annotations only, no runtime import
    import torch

from PIL import Image
from config import (
    get_install_scoped_resource_path,
    get_packaged_model_relative_path,
    get_runtime_app_root,
    get_runtime_meipass,
)


@dataclass
class FlightResult:
    """飞版检测结果"""
    is_flying: bool
    confidence: float


class FlightDetector:
    """
    飞版检测器
    使用 EfficientNet-B3 二分类模型判断鸟类是否处于飞行状态
    """

    IMAGE_SIZE = 384
    THRESHOLD = 0.5
    
    def __init__(self, model_path: Optional[str] = None):
        """
        初始化检测器

        Args:
            model_path: 模型文件路径，如果为 None 则使用默认路径
        """
        # PyTorch 路径的模型与设备；走 ONNX 时为 None / PyTorch model and device; None on the ONNX path.
        self.model: Optional["torch.nn.Module"] = None
        self.device: Optional["torch.device"] = None
        # ONNX Runtime 会话；有值即表示走 ONNX 路径 / ORT session; set when the ONNX path is used.
        self._session = None
        self.model_loaded = False

        if model_path is None:
            import sys
            if getattr(sys, 'frozen', False) and sys.platform == 'win32':
                self.model_path = get_install_scoped_resource_path(
                    "models/superFlier_efficientnet.pth",
                    packaged_relative_path=get_packaged_model_relative_path("models/superFlier_efficientnet.pth"),
                )
            else:
                meipass = get_runtime_meipass()
                if meipass is not None:
                    self.model_path = Path(meipass) / "models" / "superFlier_efficientnet.pth"
                else:
                    project_root = get_runtime_app_root()
                    if project_root is None:
                        project_root = str(Path(__file__).parent.parent)
                    self.model_path = Path(project_root) / "models" / "superFlier_efficientnet.pth"
        else:
            self.model_path = Path(model_path)
    
    @property
    def onnx_path(self) -> Path:
        """
        与权重同目录的 ONNX 模型：文件名 = 权重文件名 + FP16W_SUFFIX + .onnx（权重 FP16 存储、FP32 计算）。
        The ONNX model next to the weights: weight stem + FP16W_SUFFIX + .onnx (FP16-stored, FP32 compute).

        返回 / Returns:
            Path
        """
        from core.onnx_runtime import FP16W_SUFFIX  # noqa: PLC0415

        weights = Path(self.model_path)
        onnx_name = weights.stem + FP16W_SUFFIX + ".onnx"
        try:
            from core.model_paths import get_user_models_dir  # noqa: PLC0415

            user_candidate = get_user_models_dir() / onnx_name
            if user_candidate.is_file() and user_candidate.stat().st_size > 0:
                return user_candidate
        except Exception:
            pass
        return weights.with_name(onnx_name)

    def load_model(self) -> None:
        """
        加载模型：有可用的 .onnx 就建 ONNX 会话（加速后端失败自动退回 CPU），否则加载 PyTorch 权重。
        Load the model: an ONNX session when the .onnx is usable (CPU fallback built in), otherwise
        the PyTorch weights.

        Raises:
            FileNotFoundError: 模型文件不存在 / Model file missing.
            RuntimeError: 模型加载失败 / Model failed to load.
        """
        from core.onnx_runtime import create_session, onnx_model_usable  # noqa: PLC0415

        if onnx_model_usable(str(self.onnx_path)):
            warmup = np.zeros((1, 3, self.IMAGE_SIZE, self.IMAGE_SIZE), dtype=np.float32)
            self._session, _provider = create_session(str(self.onnx_path), "Flight", warmup)
            self.model_loaded = True
            return

        if not Path(self.model_path).exists():
            raise FileNotFoundError(f"飞版检测模型未找到: {self.model_path}")

        import torch  # noqa: PLC0415

        from config import get_best_device, move_model_to_device  # noqa: PLC0415
        self.device = torch.device(str(get_best_device()))
        # 先在 CPU 上加载权重，再搬到目标设备；GPU 出错时退回 CPU（见 move_model_to_device）
        # Load weights on the CPU, then move; fall back to the CPU on GPU errors
        model = build_torch_model(str(self.model_path))
        model, self.device, _ = move_model_to_device(model, self.device, "Flight", half=False)
        model.eval()
        self.model = model
        self.model_loaded = True

    @staticmethod
    def _to_pil(image: Union[np.ndarray, Image.Image, str]) -> Optional[Image.Image]:
        """
        各种输入 → RGB PIL 图：路径直接读；numpy 视为 OpenCV 的 BGR（三通道时转 RGB）；PIL 转 RGB。
        Any input to an RGB PIL image: paths are read; numpy arrays are OpenCV BGR (converted when
        3-channel); PIL images are converted to RGB.

        参数 / Parameters:
            image: 输入图像 / Input image.

        返回 / Returns:
            Optional[Image.Image]: 不支持的类型返回 None / None for unsupported types.
        """
        if isinstance(image, str):
            return Image.open(image).convert('RGB')
        if isinstance(image, np.ndarray):
            import cv2  # noqa: PLC0415
            if len(image.shape) == 3 and image.shape[2] == 3:
                return Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGR2RGB))
            return Image.fromarray(image)
        if isinstance(image, Image.Image):
            return image.convert('RGB')
        return None

    def _predict(self, batch: np.ndarray) -> List[float]:
        """
        已归一化的一批输入 → 每张的飞行概率。ONNX 模型是固定 batch=1，逐张跑。
        Normalised batch to per-image flight probabilities. The ONNX model has a fixed batch of 1,
        so it runs image by image.

        参数 / Parameters:
            batch (np.ndarray): (N, 3, 384, 384) float32

        返回 / Returns:
            List[float]
        """
        if self._session is not None:
            name = self._session.get_inputs()[0].name
            return [float(np.asarray(self._session.run(None, {name: batch[i:i + 1]})[0]).ravel()[0])
                    for i in range(batch.shape[0])]
        if self.model is None or self.device is None:
            raise RuntimeError("飞版检测模型尚未初始化")
        import torch  # noqa: PLC0415

        tensor = torch.from_numpy(batch).to(self.device)
        with torch.no_grad():
            probs = self.model(tensor).reshape(-1).float().cpu().numpy()
        del tensor  # 立即释放 MPS/CUDA 显存，避免长批次累积 / release MPS/CUDA memory immediately
        return [float(p) for p in probs]

    def detect(
        self,
        image: Union[np.ndarray, Image.Image, str],
        threshold: Optional[float] = None
    ) -> FlightResult:
        """
        检测图像中的鸟是否处于飞行状态

        Args:
            image: 输入图像，支持 numpy.ndarray（BGR）、PIL.Image 或文件路径
            threshold: 分类阈值，默认使用 self.THRESHOLD (0.5)

        Returns:
            FlightResult: 包含 is_flying 和 confidence

        Raises:
            RuntimeError: 模型未加载
            ValueError: 不支持的图像类型
        """
        if not self.model_loaded:
            raise RuntimeError("飞版检测模型未加载，请先调用 load_model()")

        if threshold is None:
            threshold = self.THRESHOLD

        pil_image = self._to_pil(image)
        if pil_image is None:
            raise ValueError(f"不支持的图像类型: {type(image)}")

        from core.onnx_runtime import pil_to_normalized  # noqa: PLC0415

        prob = self._predict(pil_to_normalized(pil_image, self.IMAGE_SIZE))[0]
        return FlightResult(
            is_flying=prob > threshold,
            confidence=prob
        )

    def detect_batch(
        self,
        images: list,
        threshold: Optional[float] = None,
        batch_size: int = 8
    ) -> list:
        """
        批量检测多张图像（不支持的类型跳过，与原行为一致）

        Args:
            images: 图像列表（支持混合类型）
            threshold: 分类阈值
            batch_size: 批处理大小

        Returns:
            list[FlightResult]: 检测结果列表
        """
        if not self.model_loaded:
            raise RuntimeError("飞版检测模型未加载，请先调用 load_model()")

        if threshold is None:
            threshold = self.THRESHOLD

        from core.onnx_runtime import pil_to_normalized  # noqa: PLC0415

        results = []
        for i in range(0, len(images), batch_size):
            arrays = [pil_to_normalized(p, self.IMAGE_SIZE)
                      for p in (self._to_pil(img) for img in images[i:i + batch_size]) if p is not None]
            if not arrays:
                continue
            for prob in self._predict(np.concatenate(arrays, axis=0)):
                results.append(FlightResult(is_flying=prob > threshold, confidence=prob))
        return results


def build_torch_model(model_path: str):
    """
    在 CPU 上建 EfficientNet-B3 飞行分类模型并加载权重（eval 模式）。PyTorch 路径与
    scripts_dev/export_onnx.py 共用，保证导出的 ONNX 与线上是同一个模型。
    Build the EfficientNet-B3 flight model on CPU and load its weights (eval mode); shared with
    scripts_dev/export_onnx.py.

    参数 / Parameters:
        model_path (str): .pth 权重路径 / Weights path.

    返回 / Returns:
        torch.nn.Module

    异常 / Raises:
        FileNotFoundError: 权重不存在 / Weights missing.
        RuntimeError: 权重加载失败 / Weights failed to load.
    """
    import torch  # noqa: PLC0415
    import torch.nn as nn  # noqa: PLC0415
    from torchvision import models  # noqa: PLC0415

    if not Path(model_path).exists():
        raise FileNotFoundError(f"飞版检测模型未找到: {model_path}")
    model = models.efficientnet_b3(weights=None)
    in_features = model.classifier[1].in_features
    model.classifier = nn.Sequential(
        nn.Dropout(0.2),
        nn.Linear(in_features, 1),
        nn.Sigmoid(),
    )
    try:
        state_dict = torch.load(model_path, map_location="cpu", weights_only=True)
        model.load_state_dict(state_dict)
    except Exception as e:
        raise RuntimeError(f"[Flight] 加载飞版检测模型失败 / failed to load flight model: {e}")
    return model.eval()


_flight_detector_instance: Optional[FlightDetector] = None


def get_flight_detector() -> FlightDetector:
    """
    获取全局飞版检测器实例（单例模式）

    Returns:
        FlightDetector: 全局检测器实例
    """
    global _flight_detector_instance
    if _flight_detector_instance is None:
        _flight_detector_instance = FlightDetector()
    return _flight_detector_instance
