#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
IQA (Image Quality Assessment) 评分器
使用 TOPIQ 美学评分模型

V3.7: 切换到 TOPIQ 模型，更好的鸟类摄影美学评估
- TOPIQ 使用 Top-down 语义理解，对主体识别更准确
- 比 NIMA 快约 40%
- 基于 ResNet50 + CFANet 架构
"""

import os
from typing import Tuple, Optional
import numpy as np
from PIL import Image

# 使用 TOPIQ 模型。SuperPicky 5：有 models/cfanet_iaa_ava_res50_fp16w.onnx 且 onnxruntime 可用时走 ONNX Runtime
# （FP32），否则走 PyTorch（MPS/CUDA 上 FP16）；SUPERPICKY_BACKEND=torch 强制旧路径。
# TOPIQ model. SuperPicky 5: ONNX Runtime (FP32) when the .onnx is present and usable, otherwise PyTorch
# (FP16 on MPS/CUDA); SUPERPICKY_BACKEND=torch forces the old path.
# 只导入不依赖 torch 的路径查找；CFANet 等 PyTorch 代码在走旧路径时才导入。
# Only the torch-free path lookup is imported here; CFANet is imported on the PyTorch path only.
from topiq_paths import get_topiq_weight_path, get_topiq_onnx_path
from tools.i18n import t as _t

from config import get_best_device, get_lazy_registry

import cv2

# V4.5: TOPIQ 输入尺寸固定 384x384；源图明显更大时先用 cv2 INTER_AREA
# 快速预降，再交给 PIL LANCZOS 做最终精修，避免直接对几千万像素的原图
# 做 LANCZOS(耗时随源图像素数线性增长)。
# V4.5: TOPIQ's input size is fixed at 384x384. When the source is much
# larger, fast-shrink with cv2 INTER_AREA first, then hand off to PIL
# LANCZOS for the final pass — avoids running LANCZOS directly on a
# multi-megapixel source, whose cost scales with source pixel count.
_TOPIQ_INPUT_SIZE = 384
_TOPIQ_PRESHRINK_SIZE = _TOPIQ_INPUT_SIZE * 4  # 1536


def _preshrink_if_large(img_array: np.ndarray) -> np.ndarray:
    """
    源图明显大于 TOPIQ 输入尺寸时，用 cv2 INTER_AREA 快速降到中间尺寸。

    INTER_AREA 是专为降采样设计的区域平均算法，比 PIL LANCZOS 快得多，
    用它先降到约 4 倍最终目标尺寸，再由调用方做最后一步 PIL LANCZOS 精修，
    实测（棋盘图案 + 真实 45MP 鸟类照片）显示最终评分误差 < 0.02
    (1-10 分制)，可忽略。每个维度只降不升：小图整体原样返回；长宽比极端的
    图（长边超阈值、短边低于阈值）只降长边——INTER_AREA 在放大时会退化为
    近似最近邻引入块状伪影，且后续 LANCZOS 精修无法修复。

    If the source is much larger than the TOPIQ input size, fast-shrink it
    with cv2 INTER_AREA first. INTER_AREA is an area-averaging algorithm
    designed for downscaling and is much faster than PIL LANCZOS; shrinking
    to ~4x the final target size here, then letting the caller do a final
    PIL LANCZOS pass, keeps the measured score drift under 0.02 (on a 1-10
    scale) on both a synthetic checkerboard pattern and a real 45MP bird
    photo. Each dimension is only ever shrunk, never enlarged: small images
    are returned unchanged, and for extreme aspect ratios (long side above
    the threshold, short side below) only the long side is reduced —
    INTER_AREA degrades to near-nearest-neighbor when upscaling and the
    resulting block artifacts survive the final LANCZOS pass.

    Args:
        img_array: HWC numpy array，通道顺序不限（BGR 或 RGB 均可，只做
            空间 resize，不涉及颜色通道）。

    Returns:
        resize 后（或原样，小图时）的 HWC numpy array。
    """
    height, width = img_array.shape[:2]
    if max(height, width) > _TOPIQ_PRESHRINK_SIZE:
        img_array = cv2.resize(
            img_array,
            # cv2.resize 的 dsize 是 (宽, 高) / dsize is (width, height)
            (min(width, _TOPIQ_PRESHRINK_SIZE), min(height, _TOPIQ_PRESHRINK_SIZE)),
            interpolation=cv2.INTER_AREA,
        )
    return img_array




def _t(key: str, **params) -> str:
    """延迟导入 i18n，取当前界面语言的文案 / Lazily translate with the UI language."""
    from tools.i18n import t
    return t(key, **params)

class IQAScorer:
    """IQA 评分器 - 使用 TOPIQ 美学评分"""

    def __init__(self, device='mps'):
        """
        初始化 IQA 评分器

        Args:
            device: 计算设备 ('mps', 'cuda', 'cpu')
        """
        self.device = get_best_device()
        from core.onnx_runtime import inference_backend_label  # noqa: PLC0415

        # 走 ONNX 时显示实际后端；没装 torch 时 self.device 总是 cpu，不代表实际在用 CPU
        # Show the real backend on the ONNX path (without torch self.device always reads cpu)
        onnx_label = inference_backend_label() if get_topiq_onnx_path() else None
        print(_t("logs.iqa_init", device=onnx_label or self.device))

        # 延迟加载模型（第一次使用时才加载）；ONNX 路径下 _topiq_model 是 ORT 会话
        # Loaded lazily; on the ONNX path _topiq_model holds the ORT session.
        self._topiq_model = None
        self._session = None
        self._use_fp16 = False

        print(_t("logs.iqa_ready"))

    def _load_topiq(self):
        """延迟加载 TOPIQ 模型"""
        if self._topiq_model is None:
            print(_t("logs.topiq_loading"))
            from core.onnx_runtime import create_session, onnx_model_usable  # noqa: PLC0415

            onnx_path = get_topiq_onnx_path()
            if onnx_model_usable(onnx_path):
                warmup = np.zeros((1, 3, _TOPIQ_INPUT_SIZE, _TOPIQ_INPUT_SIZE), dtype=np.float32)
                try:
                    self._session, _provider = create_session(onnx_path, "TOPIQ", warmup)
                except Exception as e:
                    raise RuntimeError(f"[TOPIQ] 模型加载失败 / model load failed: {e}")
                self._topiq_model = self._session
                print(_t("logs.topiq_model_loaded"))
                return self._topiq_model
            try:
                # 获取权重路径
                weight_path = get_topiq_weight_path()
                
                # 初始化 TOPIQ 模型：先在 CPU 上加载权重，再搬到目标设备；GPU 出错时
                # 退回 CPU（见 move_model_to_device）。局部变量构建，成功后才赋值。
                # Load weights on the CPU, then move (CPU fallback on GPU errors);
                # assigned only on success.
                import torch
                from config import move_model_to_device
                from topiq_model import CFANet, load_topiq_weights
                model = CFANet()
                load_topiq_weights(model, weight_path, torch.device("cpu"))

                # V4.0.5: MPS/CUDA 上用 FP16 半精度推理，提速约 30-50%
                # V4.0.5: FP16 inference on MPS/CUDA (~30-50% faster)
                model, self.device, self._use_fp16 = move_model_to_device(
                    model, self.device, "TOPIQ", half=True)
                model.eval()
                self._topiq_model = model
                print(_t("logs.topiq_model_loaded"))
            except Exception as e:
                self._topiq_model = None
                raise RuntimeError(f"[TOPIQ] 模型加载失败 / model load failed: {e}")
        return self._topiq_model

    def preload(self) -> None:
        """
        预热:立即加载 TOPIQ 权重(供启动预加载调用),避免首次评分时才现加载。
        Warm up: load TOPIQ weights now (called by startup preload) so the first
        scoring call (e.g. crop advisor / bird selection) doesn't trigger a load.
        """
        self._load_topiq()

    def calculate_nima(self, image_path: str) -> Optional[float]:
        """
        计算美学评分 (使用 TOPIQ，保持接口名称兼容)

        Args:
            image_path: 图片路径

        Returns:
            美学分数 (1-10, 越高越好) 或 None (失败时)
        """
        return self.calculate_aesthetic(image_path)

    def _score_pil_image(self, img: Image.Image) -> float:
        """
        共享推理路径：对 RGB PIL 图像计算 TOPIQ 美学评分。

        calculate_aesthetic()（路径入口）与 calculate_from_array()（数组入口）
        都委托到这里，推理细节（预降、LANCZOS 精修、transform、FP16、
        inference_mode、clamp）只维护一处，避免两个入口静默分叉。

        预降只在图像明显大于阈值时触发：先用零拷贝的 img.size 判断，小图
        不再付出 np.array/Image.fromarray 两次整图拷贝的代价。

        参数:
        img (Image.Image): RGB 模式的 PIL 图像。

        返回:
        float: 美学分数，已 clamp 到 [1, 10]。

        Shared inference path: TOPIQ aesthetic score for an RGB PIL image.

        Both calculate_aesthetic() (path entry) and calculate_from_array()
        (array entry) delegate here so inference details (pre-shrink, LANCZOS
        finishing, transform, FP16, inference_mode, clamp) live in exactly
        one place. The pre-shrink only engages when the image is clearly
        above the threshold — checked via the zero-copy img.size first, so
        small images no longer pay two full-frame pixel copies.

        Parameters:
        img (Image.Image): PIL image in RGB mode.

        Return:
        float: Aesthetic score clamped to [1, 10].
        """
        self._load_topiq()  # 先加载：模型出错在缩放前就报 / load first so model errors surface early

        # 零拷贝判断：只有大图才转 numpy 走 cv2 INTER_AREA 预降
        # Zero-copy check: only large images take the numpy/cv2 pre-shrink
        if max(img.size) > _TOPIQ_PRESHRINK_SIZE:
            img = Image.fromarray(_preshrink_if_large(np.array(img)))
        img = img.resize((_TOPIQ_INPUT_SIZE, _TOPIQ_INPUT_SIZE), Image.LANCZOS)

        # 分数范围 [1, 10] / Scores are clamped to [1, 10]
        return max(1.0, min(10.0, self._infer(img)))

    def _infer(self, img: Image.Image) -> float:
        """
        对已缩放到 384×384 的 RGB 图跑一次 TOPIQ，返回未 clamp 的分数。两种后端共用同一份输入：
        0-1 的 RGB 像素（与原 torchvision ToTensor 逐位一致；ImageNet 归一化在模型内部做）。
        Run TOPIQ once on a 384x384 RGB image and return the unclamped score. Both backends share the
        same input: RGB pixels in 0-1 (bit-identical to torchvision's ToTensor; the model normalises).

        参数 / Parameters:
            img (Image.Image): 384×384 RGB 图 / 384x384 RGB image.

        返回 / Returns:
            float: 原始 MOS 分数 / Raw MOS score.
        """
        topiq_model = self._load_topiq()
        x = np.ascontiguousarray(
            (np.asarray(img, dtype=np.float32) / 255.0).transpose(2, 0, 1)[None])

        if self._session is not None:
            out = self._session.run(None, {self._session.get_inputs()[0].name: x})[0]
            return float(np.asarray(out).ravel()[0])

        import torch  # noqa: PLC0415

        img_tensor = torch.from_numpy(x).to(self.device)
        # V4.0.5: 使用 FP16 和 inference_mode 优化推理
        if self._use_fp16:
            img_tensor = img_tensor.half()
        with torch.inference_mode():
            score = topiq_model(img_tensor, return_mos=True)
        return float(score.item() if isinstance(score, torch.Tensor) else score)

    def calculate_aesthetic(self, image_path: str) -> Optional[float]:
        """
        计算 TOPIQ 美学评分

        Args:
            image_path: 图片路径

        Returns:
            美学分数 (1-10, 越高越好) 或 None (失败时)
        """
        if not os.path.exists(image_path):
            print(f"❌ 图片不存在: {image_path}")
            return None

        try:
            img = Image.open(image_path).convert('RGB')
            return self._score_pil_image(img)
        except Exception as e:
            print(f"❌ TOPIQ 计算失败: {e}")
            return None

    def calculate_from_array(self, img_bgr: np.ndarray) -> Optional[float]:
        """
        V4.0.5: 从已加载的 BGR numpy array 计算 TOPIQ 美学评分
        
        避免二次磁盘读取：主流程 cv2.imread 已读过图片，
        直接传入 numpy array 复用，省去 Image.open 的 JPEG 解码。
        
        Args:
            img_bgr: OpenCV BGR 格式的 numpy array
            
        Returns:
            美学分数 (1-10, 越高越好) 或 None (失败时)
        """
        if img_bgr is None or img_bgr.size == 0:
            return None

        try:
            # V4.5: 输入已是 numpy，先在 numpy 侧完成 cv2 INTER_AREA 预降
            # （大图才生效），再转 PIL 交给共享推理路径；预降后的图必然小于
            # 阈值，_score_pil_image 内部的预降判断自动跳过，不会重复。
            # V4.5: The input is already numpy, so pre-shrink on the numpy
            # side (large sources only), then hand a PIL image to the shared
            # inference path; the pre-shrunk image is below the threshold so
            # _score_pil_image's own check is a no-op — no double work.
            img_bgr = _preshrink_if_large(img_bgr)
            # del img_rgb 在评分前释放全分辨率副本，避免 50-70 MB 驻留到推理结束
            img_rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)
            img = Image.fromarray(img_rgb)
            del img_rgb
            return self._score_pil_image(img)
        except Exception as e:
            print(f"❌ TOPIQ (from array) 计算失败: {e}")
            return None

    def calculate_brisque(self, image_input) -> Optional[float]:
        """
        计算 BRISQUE 技术质量评分 (已弃用，返回 None)
        
        保留此方法以保持接口兼容性
        """
        # BRISQUE 已弃用
        return None

    def calculate_both(self,
                       full_image_path: str,
                       crop_image) -> Tuple[Optional[float], Optional[float]]:
        """
        计算美学评分 (BRISQUE 已弃用)

        Args:
            full_image_path: 全图路径 (用于美学评分)
            crop_image: 不再使用

        Returns:
            (aesthetic_score, None) 元组
        """
        aesthetic_score = self.calculate_aesthetic(full_image_path)
        return aesthetic_score, None


def get_iqa_scorer(device='mps') -> IQAScorer:
    """
    获取 IQA 评分器单例

    Args:
        device: 计算设备

    Returns:
        IQAScorer 实例
    """
    registry = get_lazy_registry()
    return registry.get_or_create(f"iqa_scorer.instance::{device}", lambda: IQAScorer(device=device))


# 便捷函数 (保持向后兼容)
def calculate_nima(image_path: str) -> Optional[float]:
    """计算美学评分的便捷函数 (使用 TOPIQ)"""
    scorer = get_iqa_scorer()
    return scorer.calculate_aesthetic(image_path)


def calculate_brisque(image_input) -> Optional[float]:
    """计算 BRISQUE 评分 (已弃用)"""
    return None


if __name__ == "__main__":
    # 测试代码
    print("=" * 70)
    print("IQA 评分器测试 (TOPIQ)")
    print("=" * 70)

    # 初始化评分器
    scorer = IQAScorer(device='mps')

    # 测试图片路径
    test_image = "img/_Z9W0960.jpg"

    if os.path.exists(test_image):
        print(f"\n📷 测试图片: {test_image}")

        import time
        start = time.time()
        score = scorer.calculate_aesthetic(test_image)
        elapsed = time.time() - start

        if score is not None:
            print(f"   ✅ TOPIQ 分数: {score:.2f} / 10")
            print(f"   ⏱️  耗时: {elapsed*1000:.0f}ms")
        else:
            print(f"   ❌ 评分计算失败")

    else:
        print(f"\n⚠️  测试图片不存在: {test_image}")
        print("   请提供有效的测试图片路径")

    print("\n" + "=" * 70)
