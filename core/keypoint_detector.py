"""
关键点检测器模块
使用 CUB-200 训练的 ResNet50 模型检测鸟类关键点（左眼、右眼、喙）

SuperPicky 5：模型文件旁边有 `<权重名>_fp16w.onnx`（scripts_dev/export_onnx.py keypoint 导出，权重 FP16 存储、FP32 计算）
且 onnxruntime 可用时，
走 ONNX Runtime（core.onnx_runtime），否则仍走 PyTorch；SUPERPICKY_BACKEND=torch 强制旧路径。
torch 只在走 PyTorch 路径时才导入，ONNX 路径不需要装 torch。
注意：PyTorch 路径在 MPS/CUDA 上用半精度（FP16），ONNX 路径一律 FP32，两者结果有细微差别。

Keypoint detector (CUB-200 ResNet-50: left eye, right eye, beak). SuperPicky 5: when `<weights>_fp16w.onnx`
(FP16-stored weights, FP32 compute) sits next to the weights and onnxruntime is usable, inference runs on ONNX Runtime; otherwise PyTorch.
SUPERPICKY_BACKEND=torch forces the old path. torch is imported only on the PyTorch path. Note the
PyTorch path runs FP16 on MPS/CUDA while ONNX is always FP32, so results differ slightly.
"""

import os
import math
from pathlib import Path
from PIL import Image
import numpy as np
import cv2
from dataclasses import dataclass
from typing import Optional, Tuple


@dataclass
class KeypointResult:
    """关键点检测结果"""
    left_eye: Tuple[float, float]      # (x, y) 归一化坐标
    right_eye: Tuple[float, float]
    beak: Tuple[float, float]
    left_eye_vis: float                # 可见性概率 0-1
    right_eye_vis: float
    beak_vis: float
    
    # 派生属性
    both_eyes_hidden: bool             # 双眼是否都不可见（保留兼容）
    all_keypoints_hidden: bool         # 所有关键点（双眼+鸟喙）都不可见
    best_eye_visibility: float         # 双眼中较高的置信度 max(左眼, 右眼)
    visible_eye: Optional[str]         # 'left', 'right', 'both', None
    head_sharpness: float              # 头部区域锐度


def _part_localizer_class():
    """
    关键点定位模型类（ResNet-50 主干 + 坐标/可见度两个头）。放在函数里定义，torch 只在用到时导入。
    The keypoint model class (ResNet-50 backbone plus coordinate and visibility heads), defined inside a
    function so torch is imported only when needed.

    返回 / Returns:
        type: torch.nn.Module 子类 / A torch.nn.Module subclass.
    """
    import torch  # noqa: PLC0415
    import torch.nn as nn  # noqa: PLC0415
    import torchvision.models as models  # noqa: PLC0415

    class PartLocalizer(nn.Module):
        """关键点定位模型 / Keypoint localisation model."""

        def __init__(self, num_parts=3, hidden_dim=512, dropout=0.2):
            super().__init__()
            self.num_parts = num_parts
            self.backbone = models.resnet50(weights=None)
            in_features = self.backbone.fc.in_features
            self.backbone.fc = nn.Identity()

            self.head = nn.Sequential(
                nn.Linear(in_features, hidden_dim),
                nn.BatchNorm1d(hidden_dim),
                nn.ReLU(),
                nn.Dropout(dropout),
                nn.Linear(hidden_dim, hidden_dim // 2),
                nn.BatchNorm1d(hidden_dim // 2),
                nn.ReLU(),
                nn.Dropout(dropout),
            )
            self.coord_head = nn.Linear(hidden_dim // 2, num_parts * 2)
            self.vis_head = nn.Linear(hidden_dim // 2, num_parts)

        def forward(self, x):
            features = self.head(self.backbone(x))
            coords = torch.sigmoid(self.coord_head(features)).view(-1, self.num_parts, 2)
            vis = torch.sigmoid(self.vis_head(features))
            return coords, vis

    return PartLocalizer


def build_torch_model(model_path: str):
    """
    在 CPU 上建关键点模型并加载权重（eval 模式）。PyTorch 推理路径与 scripts_dev/export_onnx.py 共用。
    Build the keypoint model on CPU and load its weights (eval mode). Shared by the PyTorch path and
    scripts_dev/export_onnx.py so the exported ONNX is the same model.

    参数 / Parameters:
        model_path (str): .pth 权重路径 / Weights path.

    返回 / Returns:
        torch.nn.Module

    异常 / Raises:
        FileNotFoundError: 权重不存在 / Weights missing.
    """
    import torch  # noqa: PLC0415

    if not os.path.exists(model_path):
        raise FileNotFoundError(f"关键点模型不存在: {model_path}")
    model = _part_localizer_class()()
    checkpoint = torch.load(model_path, map_location="cpu", weights_only=True)
    if isinstance(checkpoint, dict) and 'model_state_dict' in checkpoint:
        model.load_state_dict(checkpoint['model_state_dict'])
    else:
        model.load_state_dict(checkpoint)
    return model.eval()


class KeypointDetector:
    """鸟类关键点检测器"""
    
    # 默认配置
    IMG_SIZE = 416
    VISIBILITY_THRESHOLD = 0.3  # 至少一个关键点可见性需≥0.3才不算"全部不可见"
    RADIUS_MULTIPLIER = 1.2         # 有喙时的半径系数
    NO_BEAK_RADIUS_RATIO = 0.15     # 无喙时用检测框的15%
    # ---- 锐度尺寸补偿 / sharpness size compensation ----
    # Tenengrad 是梯度密度 mean(g²),不是总量:同一只鸟拍得越小,边缘跨越的像素
    # 越少、梯度幅值越高,密度就越高——远拍小鸟的锐度分被系统性虚抬。受控缩放
    # 实验(40 张 ROI≥600px 的样本缩放到 512~45px,画质无任何真实变化)实测
    # raw ∝ s^-0.641;log 归一化系数 1000/ln(154016/100)=136.25,故纯几何伪影
    # 为 0.641×136.25 ≈ 87.4 分/e倍尺寸。此处按此值扣除,只减不加:
    # ROI ≥ REF 的照片一分不动,故阈值语义对多数照片不变、无需重标。
    # K=0 即完全关闭,等价于旧公式(单参数回滚)。
    # 详见 docs/plans/2026-07-24-sharpness-size-compensation.md
    # Tenengrad is a gradient *density*; smaller ROIs inflate it because edges
    # span fewer pixels. A controlled rescaling experiment measured
    # raw ∝ s^-0.641, i.e. 87.4 score-points per e-fold of ROI size. We subtract
    # exactly that geometric artifact, downward only: ROI >= REF is untouched,
    # so existing thresholds keep their meaning. K=0 disables the whole thing.
    SIZE_COMP_K = 87.4      # 分/e倍尺寸 / points per e-fold of size
    SIZE_COMP_REF = 300.0   # 参考尺寸(px),ROI ≥ 此值不补偿 / no penalty above this
    
    @staticmethod
    def _get_default_model_path() -> str:
        """获取默认模型路径（支持 PyInstaller 打包）"""
        import sys
        if hasattr(sys, '_MEIPASS'):
            # PyInstaller 打包后的路径
            return os.path.join(sys._MEIPASS, 'models', 'cub200_keypoint_resnet50_slim.pth')
        else:
            # 开发环境：优先使用 main.py 注入的真实 app 根目录（补丁覆盖层兼容）
            project_root = getattr(sys, '_SUPERPICKY_APP_ROOT',
                                   os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
            return os.path.join(project_root, 'models', 'cub200_keypoint_resnet50_slim.pth')
    
    def __init__(self, model_path: str = None):
        """
        初始化关键点检测器
        
        Args:
            model_path: 模型文件路径，默认使用自动检测的路径
        """
        self.model_path = model_path or self._get_default_model_path()
        # PyTorch 路径的目标设备；None 表示加载时再取 get_best_device()（ONNX 路径用不到）
        # Target device for the PyTorch path; None means get_best_device() at load time (unused by ONNX).
        self.device = None
        self.model = None
        # ONNX Runtime 会话；有值即表示走 ONNX 路径 / ORT session; set when the ONNX path is used.
        self._session = None
        self._use_fp16 = False
        
    @property
    def onnx_path(self) -> str:
        """
        与权重同目录的 ONNX 模型：文件名 = 权重文件名 + FP16W_SUFFIX + .onnx（权重 FP16 存储、FP32 计算）。
        The ONNX model next to the weights: weight stem + FP16W_SUFFIX + .onnx (FP16-stored, FP32 compute).

        返回 / Returns:
            str
        """
        from core.onnx_runtime import FP16W_SUFFIX  # noqa: PLC0415

        weights = Path(self.model_path)
        onnx_name = weights.stem + FP16W_SUFFIX + ".onnx"
        try:
            from core.model_paths import get_user_models_dir  # noqa: PLC0415

            user_candidate = get_user_models_dir() / onnx_name
            if user_candidate.is_file() and user_candidate.stat().st_size > 0:
                return str(user_candidate)
        except Exception:
            pass
        return str(weights.with_name(onnx_name))

    def load_model(self):
        """
        加载模型（懒加载）：有可用的 .onnx 就建 ONNX 会话，否则加载 PyTorch 权重。
        Load lazily: an ONNX session when the .onnx is usable, otherwise the PyTorch weights.
        """
        if self.model is not None or self._session is not None:
            return

        from core.onnx_runtime import create_session, onnx_model_usable  # noqa: PLC0415

        if onnx_model_usable(self.onnx_path):
            warmup = np.zeros((1, 3, self.IMG_SIZE, self.IMG_SIZE), dtype=np.float32)
            self._session, _provider = create_session(self.onnx_path, "Keypoint", warmup)
            return

        if not os.path.exists(self.model_path):
            raise FileNotFoundError(f"关键点模型不存在: {self.model_path}")
        
        # 先在 CPU 上加载权重，再搬到目标设备；GPU 出错时退回 CPU（见 move_model_to_device）。
        # 用局部变量构建，全部成功后才赋给 self.model：中途出错时 self.model 仍为 None，
        # 下次调用会重新加载，而不是拿到一个没加载完的模型。
        # Load weights on the CPU, then move (falling back to the CPU on GPU errors).
        # Built in a local and assigned only on success, so a failure never leaves a
        # half-loaded model behind for the next call.
        from config import get_best_device, move_model_to_device
        model = build_torch_model(self.model_path)
        if self.device is None:
            self.device = get_best_device()

        # V4.0.5: MPS/CUDA 上用 FP16 半精度推理，提速约 30-50%
        # V4.0.5: FP16 inference on MPS/CUDA (~30-50% faster)
        model, self.device, self._use_fp16 = move_model_to_device(
            model, self.device, "Keypoint", half=True)
        model.eval()
        self.model = model
    
    def detect(self, bird_crop: np.ndarray, box: Tuple[int, int, int, int] = None, 
               seg_mask: np.ndarray = None) -> Optional[KeypointResult]:
        """
        检测鸟类关键点并计算头部锐度
        
        Args:
            bird_crop: 裁剪的鸟区域图像 (RGB格式)
            box: 原始检测框 (x1, y1, x2, y2)，用于fallback半径计算
            seg_mask: 分割掩码（原图尺寸），用于精确计算头部区域
            
        Returns:
            KeypointResult 或 None（如果检测失败）
        """
        self.load_model()
        
        if bird_crop is None or bird_crop.size == 0:
            return None
        
        # 转换为PIL并进行推理；预处理两条路径共用（与原 torchvision 变换逐位一致）
        # To PIL and infer; preprocessing is shared (bit-identical to the former torchvision transform)
        from core.onnx_runtime import pil_to_normalized  # noqa: PLC0415

        x = pil_to_normalized(Image.fromarray(bird_crop), self.IMG_SIZE)

        if self._session is not None:
            coords, vis = self._session.run(None, {self._session.get_inputs()[0].name: x})
            coords = np.asarray(coords[0], dtype=np.float32)
            vis = np.asarray(vis[0], dtype=np.float32)
        else:
            import torch  # noqa: PLC0415

            tensor = torch.from_numpy(x).to(self.device)
            # V4.0.5: 使用 FP16 和 inference_mode 优化推理
            if self._use_fp16:
                tensor = tensor.half()
            with torch.inference_mode():
                coords, vis = self.model(tensor)
            coords = coords[0].float().cpu().numpy()
            vis = vis[0].float().cpu().numpy()
            del tensor  # 立即释放 MPS/CUDA 显存，避免长批次累积
        
        # 解析结果
        left_eye = (float(coords[0, 0]), float(coords[0, 1]))
        right_eye = (float(coords[1, 0]), float(coords[1, 1]))
        beak = (float(coords[2, 0]), float(coords[2, 1]))
        
        left_eye_vis = float(vis[0])
        right_eye_vis = float(vis[1])
        beak_vis = float(vis[2])
        
        # 判断可见性
        left_visible = left_eye_vis >= self.VISIBILITY_THRESHOLD
        right_visible = right_eye_vis >= self.VISIBILITY_THRESHOLD
        beak_visible = beak_vis >= self.VISIBILITY_THRESHOLD
        
        # 保留旧属性（兼容）
        both_eyes_hidden = not left_visible and not right_visible
        # 新逻辑：只有当双眼和鸟喙都不可见时才算"全部不可见"
        all_keypoints_hidden = not left_visible and not right_visible and not beak_visible
        
        if left_visible and right_visible:
            visible_eye = 'both'
        elif left_visible:
            visible_eye = 'left'
        elif right_visible:
            visible_eye = 'right'
        else:
            visible_eye = None
        
        # 计算头部锐度
        # V4.8: 无条件计算。此前有 `if visible_eye is not None` 守卫，
        # 双眼可见度均 <0.3 时直接返回 0.0，与低可见度分支的 LOW_VIS_PENALTY
        # 逻辑互斥（那段分支因此永不可达）。实测 495 张批次中 23% 的照片
        # 双眼 <0.3，其中绝大多数鸟喙清晰可见、画面本身锐利，却被 0 锐度
        # 送进 0★ 判废。现改为总是计算，可见度不足时由内部惩罚系数降分。
        # V4.8: always compute. The old `if visible_eye is not None` guard made
        # the LOW_VIS_PENALTY branch unreachable and forced sharpness to 0 for
        # every photo whose eyes both scored <0.3 — 23% of a real 495-shot
        # batch, most of them sharp shots with a clearly visible beak. Low
        # visibility is now handled by the penalty factor, not by zeroing.
        head_sharpness = self._calculate_head_sharpness(
            bird_crop, left_eye, right_eye, beak,
            left_eye_vis, right_eye_vis, beak_vis,
            box, seg_mask
        )
        
        # V3.8: 计算双眼中较高的置信度，用于评分封顶逻辑
        best_eye_visibility = max(left_eye_vis, right_eye_vis)
        
        return KeypointResult(
            left_eye=left_eye,
            right_eye=right_eye,
            beak=beak,
            left_eye_vis=left_eye_vis,
            right_eye_vis=right_eye_vis,
            beak_vis=beak_vis,
            both_eyes_hidden=both_eyes_hidden,
            all_keypoints_hidden=all_keypoints_hidden,
            best_eye_visibility=best_eye_visibility,
            visible_eye=visible_eye,
            head_sharpness=head_sharpness
        )
    
    def _calculate_head_sharpness(
        self, 
        bird_crop: np.ndarray,
        left_eye: Tuple[float, float],
        right_eye: Tuple[float, float],
        beak: Tuple[float, float],
        left_eye_vis: float,
        right_eye_vis: float,
        beak_vis: float,
        box: Tuple[int, int, int, int] = None,
        seg_mask: np.ndarray = None
    ) -> float:
        """
        计算头部区域锐度。

        以眼睛为圆心、眼喙距离×1.2 为半径画圆，与 seg 掩码取交集后做 Tenengrad。

        参数:
        bird_crop (np.ndarray): 鸟的裁剪区域 (RGB)
        left_eye / right_eye / beak (Tuple[float, float]): 归一化关键点坐标
        left_eye_vis / right_eye_vis / beak_vis (float): 对应可见性 0-1
            V4.8 起 beak_vis 为 float（此前误声明为 bool 且低可见度分支
            引用未定义的 beak_vis，该分支一旦可达即 NameError）
        box (Tuple[int, int, int, int]): 原始检测框 (x, y, w, h)，无喙时定半径用
        seg_mask (np.ndarray): 分割掩码，与 bird_crop 同尺寸时取交集

        返回:
        float: 0-1000 的头部锐度；双眼可见度均 <0.3 时结果 ×0.8 作为惩罚

        Compute head-region sharpness. beak_vis is a float since V4.8 — it was
        declared as a bool while the low-visibility branch referenced an
        undefined `beak_vis`, which would have raised NameError once reachable.
        """
        h, w = bird_crop.shape[:2]

        # 如果双眼都不可见（如鸟侧面、头部转向等）：
        # 模型坐标仍然大致指向头部位置，用置信度较高的那只眼做 fallback
        # 沿用与正常流程完全相同的"圆形区域 Sobel"算法，结果 ×0.8 作为惩罚
        # 这样与正常眼睛检测的锐度值在同一量级，不会因用全身 Sobel 而虚高
        if left_eye_vis < self.VISIBILITY_THRESHOLD and right_eye_vis < self.VISIBILITY_THRESHOLD:
            eye = left_eye if left_eye_vis >= right_eye_vis else right_eye
            eye_px = (int(eye[0] * w), int(eye[1] * h))
            beak_px = (int(beak[0] * w), int(beak[1] * h))
            if beak_vis >= self.VISIBILITY_THRESHOLD:
                radius = int(self._distance(eye_px, beak_px) * self.RADIUS_MULTIPLIER)
            elif box is not None:
                box_size = max(box[2], box[3])
                radius = int(box_size * self.NO_BEAK_RADIUS_RATIO)
            else:
                radius = int(max(w, h) * self.NO_BEAK_RADIUS_RATIO)
            radius = max(10, min(radius, min(w, h) // 2))
            circle_mask = np.zeros((h, w), dtype=np.uint8)
            cv2.circle(circle_mask, eye_px, radius, 255, -1)
            if seg_mask is not None and seg_mask.shape[:2] == (h, w):
                head_mask = cv2.bitwise_and(circle_mask, seg_mask)
            else:
                head_mask = circle_mask
            LOW_VIS_PENALTY = 0.8  # 眼睛不可见时降分但不误杀
            return self._calculate_sharpness(bird_crop, head_mask) * LOW_VIS_PENALTY


        # 选择眼睛：用更远离喙的那只眼
        if left_eye_vis >= self.VISIBILITY_THRESHOLD and right_eye_vis >= self.VISIBILITY_THRESHOLD:
            # 两眼都可见，选更远离喙的
            left_dist = self._distance(left_eye, beak)
            right_dist = self._distance(right_eye, beak)
            eye = left_eye if left_dist >= right_dist else right_eye
        elif left_eye_vis >= self.VISIBILITY_THRESHOLD:
            eye = left_eye
        else:
            # 只有一只眼可见（右眼）
            eye = right_eye
        
        # 转换为像素坐标
        eye_px = (int(eye[0] * w), int(eye[1] * h))
        beak_px = (int(beak[0] * w), int(beak[1] * h))
        
        # 计算半径
        if beak_vis >= self.VISIBILITY_THRESHOLD:
            radius = int(self._distance(eye_px, beak_px) * self.RADIUS_MULTIPLIER)
        elif box is not None:
            # 无喙时用检测框的15%
            # box 格式是 (x, y, w, h)，所以 box[2]=width, box[3]=height
            box_size = max(box[2], box[3])
            radius = int(box_size * self.NO_BEAK_RADIUS_RATIO)
        else:
            # 最后fallback：用裁剪区域的15%
            radius = int(max(w, h) * self.NO_BEAK_RADIUS_RATIO)
        
        # 确保半径合理
        radius = max(10, min(radius, min(w, h) // 2))
        
        # 创建圆形掩码
        circle_mask = np.zeros((h, w), dtype=np.uint8)
        cv2.circle(circle_mask, eye_px, radius, 255, -1)
        
        # 如果有seg掩码，取交集
        if seg_mask is not None:
            # seg_mask可能需要裁剪到bird_crop区域
            # 这里假设bird_crop已经是裁剪后的，seg_mask也已相应处理
            if seg_mask.shape[:2] == (h, w):
                head_mask = cv2.bitwise_and(circle_mask, seg_mask)
            else:
                head_mask = circle_mask
        else:
            head_mask = circle_mask
        
        # 计算锐度
        return self._calculate_sharpness(bird_crop, head_mask)
    
    def _calculate_sharpness(self, image: np.ndarray, mask: np.ndarray) -> float:
        """
        计算掩码区域的锐度（Tenengrad + 对数归一化）
        
        V3.7 改动: 使用 Tenengrad (Sobel梯度) 替代 Laplacian以减少噪点干扰
        并使用对数归一化将结果映射到 0-1000 范围
        """
        if image is None or mask is None:
            return 0.0

        mask_u8 = mask.astype(np.uint8, copy=False)
        if cv2.countNonZero(mask_u8) == 0:
            return 0.0

        x, y, width, height = cv2.boundingRect(mask_u8)
        if width <= 0 or height <= 0:
            return 0.0

        roi = image[y:y + height, x:x + width]
        roi_mask = mask_u8[y:y + height, x:x + width]
        if cv2.countNonZero(roi_mask) == 0:
            return 0.0

        # ROI 长边,用于尺寸补偿(见 _size_compensation)。不改动图像本身。
        # ROI long side, used by the size compensation below; the image itself
        # is never resampled.
        roi_side = max(roi.shape[:2])

        if len(roi.shape) == 3:
            gray = cv2.cvtColor(roi, cv2.COLOR_RGB2GRAY)
        else:
            gray = roi

        gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
        gradient_magnitude = cv2.add(cv2.multiply(gx, gx), cv2.multiply(gy, gy))
        raw_sharpness = float(cv2.mean(gradient_magnitude, mask=roi_mask)[0])
        
        # 对数归一化到 0-1000
        # V4.0 修复: 降低 MIN_VAL，之前 1460 太高导致锐利照片也返回 0
        # 测试显示: 锐利照片梯度平均值约 800-2000
        MIN_VAL = 100.0   # 降低阈值，保留更多低锐度信息
        MAX_VAL = 154016.0
        
        if raw_sharpness <= MIN_VAL:
            return 0.0
        if raw_sharpness >= MAX_VAL:
            score = 1000.0
        else:
            log_val = math.log(raw_sharpness) - math.log(MIN_VAL)
            log_max = math.log(MAX_VAL) - math.log(MIN_VAL)
            score = (log_val / log_max) * 1000.0

        # 扣除小 ROI 的几何虚高。放在这里(log 归一化之后、返回之前)是因为
        # 伪影发生在像素层面、与 ISO 无关,必须先扣伪影再由下游乘 ISO 系数。
        # Subtract the small-ROI geometric inflation here — after log
        # normalisation and before the caller applies its ISO factor.
        return self._size_compensation(score, roi_side)

    @classmethod
    def _size_compensation(cls, score: float, roi_side: int) -> float:
        """
        按头部 ROI 尺寸扣除 Tenengrad 的几何虚高。

        Tenengrad 是梯度密度,ROI 越小密度越高(实测 raw ∝ s^-0.641),
        导致远拍小鸟锐度虚高。这里按对数曲线扣回,只减不加:
        ROI ≥ SIZE_COMP_REF 的照片原样返回。

        参数:
        score (float): log 归一化后的锐度分 (0-1000)
        roi_side (int): 头部 ROI 的长边像素数

        返回:
        float: 补偿后的锐度分,下限 0

        Remove the size-driven inflation of the Tenengrad density. Downward
        only: an ROI at or above SIZE_COMP_REF is returned unchanged. Result
        is clamped at 0 because very small ROIs can overshoot.
        """
        if cls.SIZE_COMP_K <= 0 or roi_side <= 0 or roi_side >= cls.SIZE_COMP_REF:
            return score
        penalty = cls.SIZE_COMP_K * math.log(cls.SIZE_COMP_REF / roi_side)
        return max(0.0, score - penalty)


    @staticmethod
    def _distance(p1: Tuple[float, float], p2: Tuple[float, float]) -> float:
        """计算两点距离"""
        return math.sqrt((p1[0] - p2[0])**2 + (p1[1] - p2[1])**2)


# 便捷函数
_detector_instance = None

def get_keypoint_detector() -> KeypointDetector:
    """获取全局关键点检测器实例"""
    global _detector_instance
    if _detector_instance is None:
        _detector_instance = KeypointDetector()
    return _detector_instance
