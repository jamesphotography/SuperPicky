# -*- coding: utf-8 -*-
"""
ONNX Runtime 推理后端 / ONNX Runtime inference backend.

SuperPicky 5 线 1（docs/plans/2026-12-12-superpicky5-roadmap.md §3）：模型推理从 PyTorch 迁到
ONNX Runtime。本模块是所有 ONNX 模型共用的「推理后端层」，负责三件事：

1. 选加速后端：macOS 用 CoreML（MLProgram 格式、强制 FP32），Windows 优先 DirectML，再 CUDA，最后 CPU。
2. 加速失败回退 CPU：建会话或预热失败时退回 CPU，并在日志里点名是哪个模型（如 [BirdTrace]）。
3. CoreML 编译缓存：CoreML 每次建会话都要把模型编译一遍（BirdTrace 222 MB 约 4 秒），缓存后约 0.6 秒。
   ORT 默认按模型文件路径认缓存，模型换内容但路径不变时会静默用旧的编译结果（官方文档原话：
   "ONNX Runtime does NOT have a mechanism to track model changes"）。所以只给导出时写入了内容哈希
   `CACHE_KEY` 元数据的模型开缓存（scripts_dev/export_onnx.py 负责写），没有这个键的模型一律不缓存。

为什么强制 FP32：之前的 FP16 实验让约 10% 的照片评星漂移。CoreML 的 MLComputeUnits=ALL 允许
把子图放到神经网络引擎（ANE），而 ANE 只做半精度运算，所以默认用 CPUAndGPU；
AllowLowPrecisionAccumulationOnGPU=0 让 GPU 也用 float32 累加。

调试开关：环境变量 SUPERPICKY_BACKEND=torch 强制走旧的 PyTorch 路径，用于新旧后端逐张对比；
SUPERPICKY_COREML_UNITS 可改 CoreML 计算单元（ALL / CPUAndGPU / CPUAndNeuralEngine / CPUOnly），仅供评测。

ONNX Runtime backend shared by every ONNX model in SuperPicky 5 (roadmap section 3). It picks the
execution provider (CoreML with MLProgram and FP32 on macOS; DirectML, then CUDA, then CPU on
Windows), falls back to CPU with a log line naming the model when acceleration fails, and manages
the CoreML compile cache. The cache is only enabled for models carrying a content-hash CACHE_KEY
in their metadata, because ORT otherwise keys the cache by file path and silently reuses a stale
compiled model after the file changes. FP32 is forced because an earlier FP16 experiment shifted
about 10% of ratings; CoreML's ALL compute units may route work to the FP16-only Neural Engine, so
the default is CPUAndGPU. Set SUPERPICKY_BACKEND=torch to force the legacy PyTorch path for A/B runs.
"""
from __future__ import annotations

import contextlib
import os
import shutil
import sys
import tempfile
import threading
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple, Union

import numpy as np

from core import gpu_guard

# 强制旧 PyTorch 路径的环境变量 / Env var forcing the legacy PyTorch path.
BACKEND_ENV = "SUPERPICKY_BACKEND"
# CoreML 计算单元覆盖（仅评测用）/ CoreML compute-unit override (evaluation only).
COREML_UNITS_ENV = "SUPERPICKY_COREML_UNITS"
# 默认不用 ANE：ANE 只做半精度 / Default avoids the FP16-only Neural Engine.
DEFAULT_COREML_UNITS = "CPUAndGPU"
_VALID_COREML_UNITS = ("ALL", "CPUAndGPU", "CPUAndNeuralEngine", "CPUOnly")

# DirectML 调试开关（真机排查用）/ DirectML debug switches (field diagnosis).
# =1 关掉 DirectML 的图融合：图优化级别降到 BASIC（ORT 文档：优化级别 <= 1 时 DML 不做融合）。
# =1 disables DirectML graph fusion by lowering graph optimisation to BASIC (DML does not fuse at level <= 1).
DML_NO_FUSION_ENV = "SUPERPICKY_DML_NO_FUSION"
# =1 完全不用 DirectML，全部走 CPU，用于对照 / =1 skips DirectML entirely (CPU only), for comparison.
DML_DISABLE_ENV = "SUPERPICKY_DML_DISABLE"

# 模型元数据里的缓存键名（ORT 文档约定）/ Metadata key ORT reads for the cache hash.
CACHE_KEY_NAME = "CACHE_KEY"

# 权重以 FP16 存储、FP32 计算的模型文件名后缀（scripts_dev/export_onnx.py 第 5 条）。BirdTrace、鸟眼、飞鸟、
# TOPIQ 用这种文件（体积约减半），YOLO 仍是 FP32。换了文件名而不是覆盖同名文件，是因为下载清单按文件名
# 从 HF main 取并校验 sha256：覆盖同名文件会让已发布版本（如 4.7.0-rc2）的 tag 无法重新打包。
# File-name suffix of models whose weights are stored as FP16 and computed in FP32 (export_onnx.py rule 5):
# BirdTrace, keypoint, flight and TOPIQ; YOLO stays FP32. New names instead of overwriting, because the
# download manifest fetches by name from HF main with a sha256 check, so overwriting would break rebuilds
# of released tags such as 4.7.0-rc2.
FP16W_SUFFIX = "_fp16w"

ProviderSpec = Union[str, Tuple[str, Dict[str, str]]]

# ImageNet 均值方差（鸟眼、飞鸟、BirdTrace 都用这一组）/ ImageNet statistics shared by the models.
IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)

_cache_lock = threading.Lock()


def onnx_enabled() -> bool:
    """
    是否走 ONNX 路径：onnxruntime 可导入，且没有用 SUPERPICKY_BACKEND=torch 强制旧路径。
    Whether to use ONNX: onnxruntime imports and SUPERPICKY_BACKEND=torch is not set.

    返回 / Returns:
        bool
    """
    if os.environ.get(BACKEND_ENV, "").strip().lower() == "torch":
        return False
    try:
        import onnxruntime  # noqa: F401, PLC0415
    except Exception:  # noqa: BLE001  任何导入失败都按不可用处理 / any import failure = unavailable
        return False
    return True


def onnx_model_usable(onnx_path: Optional[str]) -> bool:
    """
    这个 ONNX 模型能不能用：给了路径、文件存在，且 onnx_enabled()。各模型据此决定走 ONNX 还是 PyTorch。
    Whether an ONNX model can be used: a path is given, the file exists and onnx_enabled() holds.
    Each model uses this to choose between ONNX and PyTorch.

    参数 / Parameters:
        onnx_path (Optional[str]): .onnx 路径 / Model path.

    返回 / Returns:
        bool
    """
    if not onnx_path or not os.path.isfile(str(onnx_path)):
        return False
    return onnx_enabled()


def pil_to_normalized(image, size: int) -> np.ndarray:
    """
    PIL 图 → 模型输入：缩放到 size×size（PIL 双线性，与 torchvision.transforms.Resize 对 PIL 图的做法相同）、
    除以 255、ImageNet 归一化，NCHW float32。鸟眼与飞鸟模型共用。
    PIL image to model input: resize to size x size with PIL bilinear (what torchvision's Resize does
    for PIL images), /255, ImageNet normalisation, NCHW float32. Shared by the keypoint and flight models.

    参数 / Parameters:
        image (PIL.Image.Image): RGB 图 / RGB image.
        size (int): 边长 / Side length.

    返回 / Returns:
        np.ndarray: (1, 3, size, size) float32
    """
    from PIL import Image  # noqa: PLC0415

    if image.mode != "RGB":
        image = image.convert("RGB")
    x = np.asarray(image.resize((size, size), Image.BILINEAR), dtype=np.float32) / 255.0
    x = (x - IMAGENET_MEAN) / IMAGENET_STD
    return np.ascontiguousarray(x.transpose(2, 0, 1)[None], dtype=np.float32)


def inference_backend_label() -> Optional[str]:
    """
    给日志 / 系统信息看的推理后端名，如 "ONNX Runtime (CoreML)"；不走 ONNX（被关掉或没装 onnxruntime）时返回 None，
    调用方再按 PyTorch 设备显示。没装 torch 时 get_best_device() 一律报 cpu，不能拿它当实际后端。
    Backend label for logs and system info, e.g. "ONNX Runtime (CoreML)"; None when ONNX is off or
    onnxruntime is missing (callers then show the PyTorch device). Without torch, get_best_device()
    always says cpu, so it is not the real backend.

    返回 / Returns:
        Optional[str]
    """
    if not onnx_enabled():
        return None
    try:
        import onnxruntime as ort  # noqa: PLC0415
    except ImportError:
        return None
    available = set(ort.get_available_providers())
    if gpu_guard.cpu_only():
        return "ONNX Runtime (CPU)"
    if sys.platform == "darwin" and "CoreMLExecutionProvider" in available:
        return "ONNX Runtime (CoreML)"
    if "DmlExecutionProvider" in available:
        return "ONNX Runtime (DirectML)"
    return "ONNX Runtime (CPU)"


def coreml_compute_units() -> str:
    """
    CoreML 计算单元：默认 CPUAndGPU；环境变量可改，非法值忽略。
    CoreML compute units: CPUAndGPU by default; the env override is ignored when invalid.

    返回 / Returns:
        str
    """
    value = os.environ.get(COREML_UNITS_ENV, "").strip()
    return value if value in _VALID_COREML_UNITS else DEFAULT_COREML_UNITS


def coreml_cache_root() -> Path:
    """
    CoreML 编译缓存根目录，放在程序配置目录下，不在用户目录散落文件。
    Root of the CoreML compile cache, inside the app config directory.

    返回 / Returns:
        Path: 例如 ~/Library/Application Support/SuperPicky/onnx_cache/coreml
    """
    from config import get_app_config_dir  # noqa: PLC0415

    return get_app_config_dir() / "onnx_cache" / "coreml"


def read_cache_key(model_path: str) -> Optional[str]:
    """
    读模型元数据里的 CACHE_KEY；缺失或格式不合规（非字母数字、长度 ≥ 64）返回 None。
    Read the CACHE_KEY metadata; None when missing or malformed (non-alphanumeric or >= 64 chars).

    只建一个 CPU 会话来读元数据，不做图优化。
    Uses a throwaway CPU session with graph optimization disabled.

    参数 / Parameters:
        model_path (str): .onnx 路径 / Path to the .onnx file.

    返回 / Returns:
        Optional[str]
    """
    import onnxruntime as ort  # noqa: PLC0415

    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    try:
        sess = ort.InferenceSession(model_path, sess_options=so, providers=["CPUExecutionProvider"])
        key = sess.get_modelmeta().custom_metadata_map.get(CACHE_KEY_NAME)
    except Exception:  # noqa: BLE001  读不到就当没有，只是不开缓存 / unreadable = no cache
        return None
    if not key or not key.isalnum() or len(key) >= 64:
        return None
    return key


def _prepare_cache_dir(model_path: str, key: str) -> Path:
    """
    该模型的缓存目录：<根>/<模型文件名>/<键>；同一模型其他键的旧缓存一并删掉（模型更新后不再堆积）。
    文件名带 FP16W_SUFFIX 时，换名前那份 FP32 模型的整个缓存目录（<根>/<去掉后缀的文件名>）也删掉：
    它不会再被用到，留着每个模型要占几百 MB（4.7.0 的五个模型编译缓存合计约 1.7 GB）。
    The model's cache dir <root>/<model file stem>/<key>; stale dirs of other keys are removed. For a
    FP16W_SUFFIX file the whole cache of the FP32 model it replaced (<root>/<stem without the suffix>)
    is removed too: it is never used again and holds hundreds of MB per model.

    参数 / Parameters:
        model_path (str): .onnx 路径 / Model path.
        key (str): CACHE_KEY

    返回 / Returns:
        Path
    """
    stem = Path(model_path).stem
    model_dir = coreml_cache_root() / stem
    target = model_dir / key
    with _cache_lock:
        if stem.endswith(FP16W_SUFFIX) and len(stem) > len(FP16W_SUFFIX):
            retired = coreml_cache_root() / stem[: -len(FP16W_SUFFIX)]
            if retired.is_dir() and not retired.is_symlink():
                shutil.rmtree(retired, ignore_errors=True)
        if model_dir.is_dir():
            for entry in model_dir.iterdir():
                if entry.name != key:
                    shutil.rmtree(entry, ignore_errors=True)
        target.mkdir(parents=True, exist_ok=True)
    return target


def prune_path_keyed_caches(cache_dir: Path) -> None:
    """
    删掉 ORT 按「模型文件路径」编译的旧缓存子目录。

    ORT 的 CoreML EP 在 ModelCacheDirectory 下按模型路径的哈希再分一层子目录，子目录里的
    model.txt 记着那条路径；按字节建会话时 model.txt 为空。5.0 起统一按字节建 CoreML 会话
    （见 create_session），路径版缓存不会再被用到，留着每份几百 MB 到近 1 GB（2026-12-19
    本机因安装路径变化累计 10.7 GB）。没有 model.txt 的子目录（如 cache_tag 尺寸子目录）不认识，不动。

    参数:
    cache_dir (Path): 某个模型、某个 CACHE_KEY（及 cache_tag）对应的 ModelCacheDirectory

    Remove ORT cache folders compiled from a model *path*. ORT's CoreML EP keys a
    subfolder by the model path hash and writes that path into model.txt; sessions
    built from bytes leave model.txt empty. Since 5.0 CoreML sessions are built from
    bytes, so path-keyed folders are never used again (hundreds of MB each; 10.7 GB
    piled up locally on 2026-12-19). Folders without model.txt are left alone.
    """
    if not cache_dir.is_dir():
        return
    for entry in cache_dir.iterdir():
        marker = entry / "model.txt"
        if entry.is_symlink() or not entry.is_dir() or not marker.is_file():
            continue
        try:
            recorded = marker.read_text(encoding="utf-8", errors="replace").strip()
        except OSError:
            continue
        if recorded:
            shutil.rmtree(entry, ignore_errors=True)


def accelerated_providers(model_path: str, cache_tag: Optional[str] = None) -> List[ProviderSpec]:
    """
    当前平台可用的加速后端（不含 CPU）；没有加速后端时返回空列表。
    Accelerated providers for this platform (CPU excluded); empty when none are available.
    cache_tag 用于同一个模型文件按不同固定尺寸建的会话：各自用 <缓存目录>/<cache_tag> 子目录，编译结果互不覆盖。
    cache_tag separates sessions built from one file at different fixed shapes (one cache subfolder each).

    参数 / Parameters:
        model_path (str): .onnx 路径，用于决定 CoreML 缓存 / Model path, used for the CoreML cache.
        cache_tag (Optional[str]): 缓存子目录名（只含字母数字和 x）/ Cache subfolder name.

    返回 / Returns:
        List[ProviderSpec]
    """
    import onnxruntime as ort  # noqa: PLC0415

    available = set(ort.get_available_providers())
    if "DmlExecutionProvider" in available:
        # 上次用显卡时异常退出就先打开「只用 CPU」 / Turn CPU only on after a GPU crash.
        gpu_guard.check_previous_crash()
    if gpu_guard.cpu_only():
        return []
    if sys.platform == "darwin" and "CoreMLExecutionProvider" in available \
            and "CoreMLExecutionProvider" not in _FAILED_PROVIDERS:
        opts: Dict[str, str] = {
            "ModelFormat": "MLProgram",
            "MLComputeUnits": coreml_compute_units(),
            "AllowLowPrecisionAccumulationOnGPU": "0",
        }
        key = read_cache_key(model_path)
        if key:
            cache_dir = _prepare_cache_dir(model_path, key)
            if cache_tag:
                cache_dir = cache_dir / cache_tag
                cache_dir.mkdir(parents=True, exist_ok=True)
            with _cache_lock:
                prune_path_keyed_caches(cache_dir)
            opts["ModelCacheDirectory"] = str(cache_dir)
        return [("CoreMLExecutionProvider", opts)]
    if "DmlExecutionProvider" in available and not _env_flag(DML_DISABLE_ENV) \
            and "DmlExecutionProvider" not in _FAILED_PROVIDERS:
        return ["DmlExecutionProvider"]
    if "CUDAExecutionProvider" in available and "CUDAExecutionProvider" not in _FAILED_PROVIDERS:
        return ["CUDAExecutionProvider"]
    return []


def _session_options(providers: Sequence[ProviderSpec]):
    """
    会话选项：DirectML 不支持内存复用模式和并行执行（ORT 文档要求），用到它时关掉。
    Session options: DirectML needs memory patterns off and sequential execution (per ORT docs).
    """
    import onnxruntime as ort  # noqa: PLC0415

    so = ort.SessionOptions()
    names = [p if isinstance(p, str) else p[0] for p in providers]
    if "DmlExecutionProvider" in names:
        so.enable_mem_pattern = False
        so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        if _env_flag(DML_NO_FUSION_ENV):
            # 只做基础优化，DML 不再把多个算子融合成 DmlFusedNode / Basic only: no DmlFusedNode fusion.
            so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    return so


def _env_flag(name: str) -> bool:
    """
    环境变量是否为开（1 / true / yes / on）/ Whether an env var is set to a truthy value.

    参数 / Parameters:
        name (str): 变量名 / Variable name.

    返回 / Returns:
        bool
    """
    return os.environ.get(name, "").strip().lower() in ("1", "true", "yes", "on")


def _short_error(exc: BaseException) -> str:
    """
    把 ORT 报错压成一行给日志用：保留开头与结尾（结尾有 HRESULT，如 80004005），中间省略。
    Squeeze an ORT error into one log line, keeping the head and the tail (where the HRESULT is).

    参数 / Parameters:
        exc (BaseException): 异常 / The exception.

    返回 / Returns:
        str
    """
    text = " ".join(str(exc).split()) or type(exc).__name__
    if len(text) <= 240:
        return text
    return f"{text[:150]} … {text[-80:]}"


# 运行期出过错的加速后端（本进程内不再使用）/ Accelerators that failed at run time (not used again in this process).
# 显卡出错一次后状态可能已坏，继续往上提交任务可能让驱动层直接崩溃（2026-12-17 Windows 真机：
# 飞鸟模型 DirectML 报 80004005 后，几十张内程序闪退）。所以任何模型在某个加速后端上推理出错，
# 所有模型都改用 CPU，新建的会话也不再用它。
# After one GPU error the device may be in a bad state and further work can crash the driver (seen on
# Windows on 2026-12-17), so one run-time error moves every model off that accelerator for the process.
_FAILED_PROVIDERS: set = set()
_FAILED_LOCK = threading.Lock()
# 所有 DirectML 会话共用的推理锁 / Run lock shared by every DirectML session.
_DML_RUN_LOCK = threading.Lock()


def _mark_provider_failed(provider: str, component: str, reason: str) -> None:
    """
    记下某加速后端运行期出错；第一次出错时立刻写一行诊断日志（不等处理收尾，万一随后崩溃也留得下）。
    Mark an accelerator as failed; the first time, write a diagnostic line right away (before any crash).

    参数 / Parameters:
        provider (str): 出错的后端 / The failing provider.
        component (str): 出错的模型 / The failing model.
        reason (str): 原因 / Why.
    """
    with _FAILED_LOCK:
        first = provider not in _FAILED_PROVIDERS
        _FAILED_PROVIDERS.add(provider)
    if not first:
        return
    message = (f"[{component}] {provider_display_name(provider)} 推理出错，本次运行所有模型改用 CPU / "
               f"{provider_display_name(provider)} run failed, all models switch to CPU: {reason}")
    print(message)
    try:
        from tools.system_logger import write_diagnostic  # noqa: PLC0415
        write_diagnostic(message)
    except Exception:  # noqa: BLE001 — 诊断日志失败不影响推理 / never block inference
        pass


# 本进程里各模型实际用的推理后端（供处理日志汇总）/ Per-model backend actually used in this process.
# 键 = 组件名（如 "YOLO 448x640"、"TOPIQ"）；同一组件 CPU 重试会话另记一条（键加 " (CPU retry)"）。
# Key = component name; a CPU-retry session of the same component gets its own " (CPU retry)" entry.
_BACKEND_LOCK = threading.Lock()
_BACKENDS: Dict[str, Tuple[str, Optional[str]]] = {}

# 后端名 → 给人看的短名 / Provider name to a short display name.
_PROVIDER_SHORT = {
    "CoreMLExecutionProvider": "CoreML",
    "DmlExecutionProvider": "DirectML",
    "CUDAExecutionProvider": "CUDA",
    "CPUExecutionProvider": "CPU",
}


def provider_display_name(provider: str) -> str:
    """
    后端名的短写，如 DmlExecutionProvider → DirectML / Short provider name, e.g. DirectML.

    参数 / Parameters:
        provider (str): ORT 后端名 / ORT provider name.

    返回 / Returns:
        str
    """
    return _PROVIDER_SHORT.get(provider, provider.replace("ExecutionProvider", ""))


def _record_backend(component: str, provider: str, fallback_reason: Optional[str] = None) -> None:
    """
    记下某个模型会话实际用的后端；fallback_reason 非空表示加速后端失败、已退回 CPU。
    Record the provider a model session actually uses; a fallback_reason means the accelerator
    failed and the session fell back to CPU.

    参数 / Parameters:
        component (str): 组件名 / Component name.
        provider (str): 实际后端 / Active provider.
        fallback_reason (Optional[str]): 退回 CPU 的原因（已截短）/ Why it fell back to CPU (shortened).
    """
    with _BACKEND_LOCK:
        _BACKENDS[component] = (provider, fallback_reason)


def backend_report() -> Tuple[Optional[str], List[str]]:
    """
    汇总本进程各模型用的后端，写进处理日志。打包版没有控制台，create_session 的 print 看不到，
    靠这里让 superpicky.log 与界面日志里能看出「到底用没用上显卡」。
    Summarise the backend of every model loaded in this process for the processing log. Packaged
    apps have no console, so create_session's prints are invisible; this puts the answer to "did it
    use the GPU" into superpicky.log and the on-screen log.

    同一模型的多个会话（YOLO 每种输入尺寸一个）合成一项：都用同一后端时写「YOLO DirectML」，
    不同时列出各后端，如「YOLO DirectML/CPU」。
    Sessions of one model (YOLO has one per input size) are merged: "YOLO DirectML" when they agree,
    "YOLO DirectML/CPU" otherwise.

    返回 / Returns:
        Tuple[Optional[str], List[str]]:
            汇总行（还没有任何模型会话时为 None）与退回 CPU 的明细（每条「组件: 原因」）/
            The summary (None before any session exists) and one "component: reason" line per CPU fallback.
    """
    with _BACKEND_LOCK:
        items = list(_BACKENDS.items())
    if not items:
        return None, []
    order: List[str] = []
    providers: Dict[str, List[str]] = {}
    fallbacks: List[str] = []
    for component, (provider, reason) in items:
        base = component.split(" ", 1)[0]
        if base not in providers:
            order.append(base)
            providers[base] = []
        short = provider_display_name(provider)
        if short not in providers[base]:
            providers[base].append(short)
        if reason:
            fallbacks.append(f"{component}: {reason}")
    summary = " · ".join(f"{base} {'/'.join(providers[base])}" for base in order)
    # 调试开关开着时写进汇总，免得对照测试时分不清是哪种设置跑的 / Note active debug switches.
    switches = [name for name in (DML_NO_FUSION_ENV, DML_DISABLE_ENV) if _env_flag(name)]
    notes = [f"{n}=1" for n in switches]
    if gpu_guard.cpu_only():
        notes.append("cpu_only")
    if notes:
        summary += f" [{', '.join(notes)}]"
    return summary, fallbacks


class SerializedSession:
    """
    推理会话的薄包装：DirectML 时 run() 串行；加速后端运行期出错时自动换成 CPU 会话重跑。
    Thin wrapper over an inference session: run() is serialized under DirectML, and a run-time error
    on an accelerator transparently swaps in a CPU session and re-runs.

    串行：ORT 官方文档（DirectML Execution Provider）原话，DirectML 后端 "does not support
    multi-threaded calls to Run on the same inference session"。SuperPicky 的流水线会从多个线程调用
    同一个模型，所以 DirectML 会话必须串行；CoreML 与 CPU 允许并发，不加锁。

    出错换 CPU：2026-12-17 Windows 真机上飞鸟模型在 DirectML 上反复报 80004005（DmlFusedNode /
    DmlCommandRecorder），随后几十张内闪退。现在某个模型第一次在加速后端上推理出错，就把该后端
    标为失败（见 _mark_provider_failed），这个模型当场换 CPU 会话重跑这一张；其余模型下一次调用
    run() 时也发现后端已失败、各自换 CPU，不再往可能已坏的显卡上提交任务。调用方拿到的是正常
    结果，不用自己处理重试。处理日志汇总里该模型显示为 CPU，并写明原因。
    其余属性与方法（get_inputs、get_outputs、get_providers、get_modelmeta 等）转给当前内部会话。

    Serialization: the DirectML docs say Run must not be called concurrently on one session.
    CPU swap: on 2026-12-17 the flight model hit repeated DirectML 80004005 errors on a Windows PC and
    the app crashed soon after. Now the first run-time error marks the accelerator as failed; this
    model re-runs the call on a fresh CPU session, and every other model swaps to CPU on its next
    run() instead of submitting more work to a possibly broken GPU. Callers just get a result.
    """

    def __init__(self, session: "object", provider: str, source: Union[str, bytes, None] = None,
                 component: str = "") -> None:
        """
        参数 / Parameters:
            session (onnxruntime.InferenceSession): 被包装的会话 / The wrapped session.
            provider (str): 实际使用的后端名 / The active provider name.
            source (Union[str, bytes, None]): 建会话用的模型（路径或固化后的字节），换 CPU 时重建用；
                None 时出错不换、原样抛出 / Model used to build the session, for the CPU rebuild;
                None disables the swap.
            component (str): 日志里的模型名 / Component name for logs.
        """
        self._session = session
        self.provider = provider
        self._source = source
        self._component = component
        # 只有 DirectML 需要锁；所有 DML 会话共用一把锁：不同模型在不同线程同时往同一块显卡
        # 提交任务会让 DmlCommandRecorder 报 80004005（2026-12-17 RTX 4090 Laptop 复现）。
        # Only DirectML needs the lock, and every DML session shares one: different models
        # submitting to the same GPU from different threads fail in DmlCommandRecorder (80004005).
        self._run_lock: Optional[threading.Lock] = (
            _DML_RUN_LOCK if provider == "DmlExecutionProvider" else None
        )
        # 换 CPU 时防止两个线程同时重建 / Guards the one-time CPU rebuild.
        self._swap_lock = threading.Lock()

    @property
    def serialized(self) -> bool:
        """run() 是否串行执行 / Whether run() is serialized."""
        return self._run_lock is not None

    def _swap_to_cpu(self, reason: str) -> None:
        """
        换成 CPU 会话（只做一次），并在后端记录里把本模型改记为 CPU。
        Swap in a CPU session (once) and re-record this model as CPU.

        参数 / Parameters:
            reason (str): 换 CPU 的原因 / Why.
        """
        with self._swap_lock:
            if self.provider == "CPUExecutionProvider":
                return
            import onnxruntime as ort  # noqa: PLC0415

            old_provider = self.provider
            self._session = ort.InferenceSession(self._source, providers=["CPUExecutionProvider"])
            self.provider = "CPUExecutionProvider"
            self._run_lock = None
            print(f"[{self._component}] 改用 CPU / switched to CPU: {reason}")
            _record_backend(self._component, "CPUExecutionProvider",
                            f"{provider_display_name(old_provider)}: {reason}")

    def run(self, output_names, input_feed, run_options=None):
        """
        与 InferenceSession.run 相同；DirectML 时持锁执行；加速后端出错时换 CPU 重跑一次。
        Same as InferenceSession.run; locked under DirectML; re-runs once on CPU after an accelerator error.

        异常 / Raises:
            Exception: CPU 上也失败，或没有 source 无法换 CPU 时原样抛出 /
                Re-raised when CPU fails too or no source is available for the swap.
        """
        if self.provider != "CPUExecutionProvider" and self._source is not None \
                and self.provider in _FAILED_PROVIDERS:
            # 别的模型已让这个后端出错：不再碰显卡，直接换 CPU / Another model broke it: go to CPU first.
            self._swap_to_cpu("disabled after an earlier error in another model")
        elif self.provider != "CPUExecutionProvider" and self._source is not None and gpu_guard.cpu_only():
            # 常驻引擎里早先建好的显卡会话：用户打开「只用 CPU」后也要换 / Resident GPU sessions follow the setting.
            self._swap_to_cpu("CPU only is on")
        lock = self._run_lock
        try:
            if lock is None:
                return self._session.run(output_names, input_feed, run_options)
            with lock, gpu_guard.gpu_work():
                return self._session.run(output_names, input_feed, run_options)
        except Exception as exc:  # noqa: BLE001
            if self.provider == "CPUExecutionProvider" or self._source is None:
                raise
            reason = _short_error(exc)
            _mark_provider_failed(self.provider, self._component, reason)
            self._swap_to_cpu(f"run failed: {reason}")
            return self._session.run(output_names, input_feed, run_options)

    def __getattr__(self, name: str):
        """其余属性转给当前内部会话 / Forward everything else to the current wrapped session."""
        return getattr(self._session, name)


# ORT 全局日志只报错误；设一次即可 / ORT default logger: errors only, set once.
_ORT_LOG_QUIETED = False


def _quiet_ort_logs(ort: "object") -> None:
    """
    把 ONNX Runtime 全局默认日志器调到只显示错误（severity 3）。
    Lower ONNX Runtime's default logger to errors only (severity 3).

    CoreML 后端每次建会话都会打一行 [W:onnxruntime:...] GetCapability，说明有几个算子交给
    CPU 执行。这属于正常的拆分，速度与精度测试都已包含它，但用户看到 W 容易以为出错、
    反馈时还会把它当线索。这行来自全局默认日志器（日志 id 为空），只设单个会话的
    log_severity_level 压不住，必须用 set_default_logger_severity。
    实际用了哪个后端、是否回退 CPU，仍由本模块按组件名打印的日志说明，不受影响。

    Every CoreML session prints a [W:onnxruntime:...] GetCapability line saying a few
    nodes run on CPU. That partitioning is normal and already part of the measured speed
    and accuracy, but users read "W" as an error. It comes from the default logger (empty
    logger id), so a per-session level cannot silence it. Our own per-component provider
    and CPU-fallback lines are unaffected.

    参数 / Parameters:
        ort: 已导入的 onnxruntime 模块 / the imported onnxruntime module.
    """
    global _ORT_LOG_QUIETED
    if _ORT_LOG_QUIETED:
        return
    try:
        ort.set_default_logger_severity(3)
    except Exception:  # noqa: BLE001 — 调日志级别失败不影响推理 / never block inference
        pass
    _ORT_LOG_QUIETED = True


def fix_dimensions(model_path: str, dims: Dict[str, int]) -> bytes:
    """
    把动态维度模型按给定尺寸「固化」：维度定死后做一遍 ORT 基础优化（常量折叠等），返回序列化后的模型。
    YOLO 只发一个动态尺寸的 .onnx，每种输入尺寸各固化一份：直接在会话里覆盖维度，CoreML 上要 20.6 ms/张，
    先固化再建会话是 13.8 ms，与导出静态尺寸模型一样快。基础优化与后端无关，固化结果 CoreML/DirectML/CPU 都能用。
    Fix a dynamic-shape model to the given sizes and run ORT's basic (provider-independent) optimisations,
    returning the serialized model. Overriding dims in the session alone runs at 20.6 ms on CoreML; fixing
    first gives 13.8 ms, as fast as a statically exported model.

    参数 / Parameters:
        model_path (str): 动态维度 .onnx / Dynamic-shape model.
        dims (Dict[str, int]): 维度名 → 尺寸，如 {"batch": 1, "height": 448, "width": 640} / Dim name to size.

    返回 / Returns:
        bytes: 固化后的模型（保留原元数据，含 CACHE_KEY）/ Fixed model, metadata (CACHE_KEY) preserved.
    """
    import onnxruntime as ort  # noqa: PLC0415

    _quiet_ort_logs(ort)
    so = ort.SessionOptions()
    for name, size in dims.items():
        so.add_free_dimension_override_by_name(name, int(size))
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    with tempfile.TemporaryDirectory(prefix="sp_onnx_fix_") as tmp:
        out = os.path.join(tmp, "fixed.onnx")
        so.optimized_model_filepath = out
        ort.InferenceSession(model_path, so, providers=["CPUExecutionProvider"])
        with open(out, "rb") as fh:
            return fh.read()


def create_session(model_path: str, component: str, warmup_input: Optional[np.ndarray] = None,
                   fixed_dims: Optional[Dict[str, int]] = None, cpu_only: bool = False):
    """
    建推理会话：先试加速后端并预热一次，失败（建会话或预热）就退回 CPU，并打印点名该模型的日志。
    Create a session: try the accelerated provider and warm it up once; on any failure fall back
    to CPU with a log line naming the component.

    参数 / Parameters:
        model_path (str): .onnx 路径 / Model path.
        component (str): 日志里的模型名，如 "BirdTrace" / Component name for logs, e.g. "BirdTrace".
        warmup_input (Optional[np.ndarray]): 预热输入；给了就跑一次，提前暴露加速后端的运行期错误 /
            Warm-up input; when given, one run surfaces accelerator runtime errors up front.
        fixed_dims (Optional[Dict[str, int]]): 动态维度模型要固化成的尺寸（见 fix_dimensions）；
            每种尺寸的 CoreML 编译缓存放在各自子目录 / Sizes to fix a dynamic model to; one cache subfolder each.
        cpu_only (bool): 只建 CPU 会话（加速后端推理出错后重试用）/ CPU session only (retry after accelerator errors).

    返回 / Returns:
        Tuple[SerializedSession, str]: 会话（DirectML 时 run 串行，见 SerializedSession）与实际使用的后端名 /
            Session (run serialized under DirectML, see SerializedSession) and active provider.

    异常 / Raises:
        FileNotFoundError: 模型文件不存在 / Model file missing.
        Exception: CPU 也建不起来时原样抛出 / Re-raised when even CPU fails.
    """
    import onnxruntime as ort  # noqa: PLC0415

    _quiet_ort_logs(ort)
    if not os.path.isfile(model_path):
        raise FileNotFoundError(f"{component}: 缺少 ONNX 模型 / missing ONNX model: {model_path}")

    source = model_path
    cache_tag = None
    if fixed_dims:
        source = fix_dimensions(model_path, fixed_dims)
        cache_tag = "x".join(str(int(v)) for v in fixed_dims.values())

    accel = [] if cpu_only else accelerated_providers(model_path, cache_tag)
    # 退回 CPU 的原因；cpu_only 是加速后端推理出错后的重试 / Why CPU is used; cpu_only = retry after errors.
    fallback_reason: Optional[str] = "retry after accelerator inference error" if cpu_only else None
    if accel:
        providers = accel + ["CPUExecutionProvider"]
        requested_name = accel[0] if isinstance(accel[0], str) else accel[0][0]
        # DirectML 建会话和预热也要与其他模型的推理串行（懒加载的 Keypoint 常在别的模型推理时建会话）
        # DirectML session creation and warm-up must also be serialized with other models' runs.
        is_dml = requested_name == "DmlExecutionProvider"
        create_lock = _DML_RUN_LOCK if is_dml else contextlib.nullcontext()
        crash_mark = gpu_guard.gpu_work() if is_dml else contextlib.nullcontext()
        # CoreML 开了编译缓存时按模型字节建会话：ORT 按模型路径给缓存再分子目录，路径一变
        # （app 换位置、macOS App Translocation 每次启动的随机路径）就整份重编、缓存无限增长。
        # 按字节建会话时子目录只取决于模型内容。退回 CPU 时仍用 source（路径）。
        # With a CoreML compile cache, build the session from model bytes: ORT keys the cache
        # by model path, so any path change (moved app, App Translocation's random path per
        # launch) recompiles and grows the cache forever. CPU fallback still uses `source`.
        accel_source = source
        if isinstance(accel[0], tuple) and "ModelCacheDirectory" in accel[0][1] \
                and isinstance(source, str):
            with open(source, "rb") as fh:
                accel_source = fh.read()
        try:
            with create_lock, crash_mark:
                sess = ort.InferenceSession(accel_source, sess_options=_session_options(providers),
                                            providers=providers)
                if warmup_input is not None:
                    sess.run(None, {sess.get_inputs()[0].name: warmup_input})
            active = sess.get_providers()[0]
            print(f"[{component}] ONNX Runtime 后端 / provider: {active}")
            requested = accel[0] if isinstance(accel[0], str) else accel[0][0]
            # ORT 的 Python 层在加速后端初始化失败时会自己退回 CPU 重建会话、不抛异常（只在控制台打
            # 「EP Error ... Falling back」），这里按「要的不是 CPU、拿到的是 CPU」认出来，记成退回。
            # ORT's Python layer silently retries on CPU when the accelerator fails to initialise (it only
            # prints "EP Error ... Falling back"); detect that as a fallback here.
            silent_fallback = (
                f"{provider_display_name(requested)}: session fell back to CPU during creation"
                if active == "CPUExecutionProvider" and requested != "CPUExecutionProvider" else None
            )
            _record_backend(component, active, silent_fallback)
            return SerializedSession(sess, active, source, component), active
        except Exception as e:  # noqa: BLE001
            name = accel[0] if isinstance(accel[0], str) else accel[0][0]
            print(f"[{component}] {name} 初始化失败，改用 CPU / {name} init failed, falling back to CPU: {e}")
            # 原因只留首行并截短，避免把整段 C++ 报错塞进日志 / Keep the first line, shortened.
            fallback_reason = f"{provider_display_name(name)}: {_short_error(e)}"

    sess = ort.InferenceSession(source, providers=["CPUExecutionProvider"])
    if warmup_input is not None:
        sess.run(None, {sess.get_inputs()[0].name: warmup_input})
    print(f"[{component}] ONNX Runtime 后端 / provider: CPUExecutionProvider")
    _record_backend(f"{component} (CPU retry)" if cpu_only else component, "CPUExecutionProvider", fallback_reason)
    return SerializedSession(sess, "CPUExecutionProvider", source, component), "CPUExecutionProvider"
