# -*- coding: utf-8 -*-
"""
TOPIQ 模型文件的路径查找（不依赖 torch）。iqa_scorer 走 ONNX 时只导入本模块；topiq_model 转出同名接口。
Path lookup for the TOPIQ model files, free of torch. iqa_scorer imports only this module on the ONNX
path; topiq_model re-exports the same names.
"""

import os
import sys

# 美学权重文件名，按优先级排列：半精度存储版（scripts_dev/convert_weights_fp16.py 生成，随包分发）、原版 fp32。
# Aesthetic weight filenames by priority: fp16-stored (shipped; see scripts_dev/convert_weights_fp16.py), original fp32.
TOPIQ_WEIGHT_NAMES = ('cfanet_iaa_ava_res50_fp16.pth', 'cfanet_iaa_ava_res50-3cd62bb3.pth')


def get_topiq_weight_path():
    """
    获取 TOPIQ 权重文件路径
    
    支持:
    - PyInstaller 打包后的路径
    - 开发环境的 models/ 目录

    优先找半精度存储的权重（随包分发的版本，体积减半，GPU 上分数与原权重逐位一致），
    找不到再退回原版 fp32 权重（尚未重新下载模型的源码环境）。
    Prefers the fp16-stored weights (what ships; half the size, bit-identical scores on GPU),
    then falls back to the original fp32 file for source checkouts that have not re-downloaded.
    """
    weight_names = TOPIQ_WEIGHT_NAMES
    search_paths = _model_search_paths(weight_names)

    for path in search_paths:
        if os.path.exists(path):
            return path

    raise FileNotFoundError(
        f"TOPIQ 权重文件未找到。请确保 models/{weight_names[0]} 存在。\n"
        f"搜索路径: {search_paths}"
    )


# SuperPicky 5：TOPIQ 的 ONNX 版（scripts_dev/export_onnx.py topiq 导出；权重 FP16 存储、FP32 计算，
# 见 core.onnx_runtime.FP16W_SUFFIX）
# SuperPicky 5: the ONNX build of TOPIQ (export_onnx.py topiq; FP16-stored weights, FP32 compute).
TOPIQ_ONNX_NAME = "cfanet_iaa_ava_res50_fp16w.onnx"


def get_topiq_onnx_path():
    """
    找 TOPIQ 的 ONNX 模型，搜索位置与权重相同（打包目录、models/、sys.path、exe 旁）。
    Locate the TOPIQ ONNX model in the same places as the weights.

    返回 / Returns:
        Optional[str]: 找到返回路径，否则 None / The path, or None when absent.
    """
    for path in _model_search_paths((TOPIQ_ONNX_NAME,)):
        if os.path.exists(path):
            return path
    return None


def _model_search_paths(names):
    """
    按优先级列出 TOPIQ 模型文件的候选路径（names 里靠前的文件名优先）。
    Candidate paths for TOPIQ model files in priority order (earlier names first).

    参数 / Parameters:
        names (Sequence[str]): 文件名 / File names.

    返回 / Returns:
        List[str]
    """
    base_dir = os.path.dirname(os.path.abspath(__file__))
    exe_dir = os.path.dirname(os.path.abspath(sys.executable))
    user_models_dir = None
    try:
        from core.model_paths import get_user_models_dir
        user_models_dir = str(get_user_models_dir())
    except Exception:
        pass
    search_paths = []
    for weight_name in names:
        candidates = []
        if user_models_dir:
            candidates.append(os.path.join(user_models_dir, weight_name))
        if hasattr(sys, '_MEIPASS'):
            candidates.append(os.path.join(sys._MEIPASS, 'models', weight_name))
        candidates.append(os.path.join(base_dir, 'models', weight_name))
        candidates.append(os.path.join(base_dir, weight_name))
        # 热补丁/开发overlay场景：__file__ 指向 code_updates/，遍历 sys.path 找项目根
        for p in sys.path:
            if p and os.path.isdir(p):
                candidates.append(os.path.join(p, 'models', weight_name))
        # 热补丁冻结场景：exe 目录 / macOS .app bundle Resources/
        candidates.append(os.path.join(exe_dir, 'models', weight_name))
        candidates.append(os.path.normpath(os.path.join(exe_dir, '..', 'Resources', 'models', weight_name)))
        for c in candidates:
            if c not in search_paths:
                search_paths.append(c)
    return search_paths
