# -*- coding: utf-8 -*-
"""
引擎体检（无 Qt 依赖）——`--cli doctor [--deep]`，Birdsville 在设置「关于」里显示结果。

只查、不下载、不修复。查的内容与 4.7 起首次启动的就绪判断一致（core/initialization_manager：
onnxruntime 能导入 + 模型文件在），另外加上 ExifTool、识鸟数据、配置目录能不能写。

- 默认快速检查：不加载模型，只看文件在不在、大小、onnxruntime 版本与可用后端、ExifTool 版本。
- ``--deep``：用各模型**真实的加载函数**（与选片时同一条路径，含预热一次）各加载一次，
  报告每个模型实际用的后端；加速后端失败、退回 CPU 时给出警告和原因（CLAUDE.md：加载失败
  退回 CPU 并留日志）；连 CPU 都加载不了时报错，点名是哪个模型。

模型路径一律取自各模型自己的路径函数（不另写一份），所以开发版、Mac 包、Windows 包看到的
都是实际会加载的那个文件。

Engine health check (Qt-free) for `--cli doctor [--deep]`. Read-only: never
downloads or repairs. The quick check loads no model; --deep loads each model
through its real loader (with warm-up) and reports the provider actually
used, warning on a CPU fallback and erroring when even CPU fails.
"""

from __future__ import annotations

import os
import platform
import subprocess
import sys
from typing import Any, Callable, Dict, List, Optional, Tuple

Translator = Callable[..., str]

# 选片必需的模型；其余缺了只是对应功能不可用（与 scripts/download_models.py 的 required 一致）
# Models culling cannot run without; others only disable their feature.
_REQUIRED_MODELS = ("YOLO", "TOPIQ")


def _model_paths() -> List[Tuple[str, str]]:
    """
    各模型实际会加载的 ONNX 文件路径（取自各模型自己的路径函数）。

    返回:
    List[Tuple[str, str]]: (组件名, 路径)，组件名与日志里的一致

    The ONNX file each model would load, taken from the model's own resolver.
    """
    from birdid.bird_identifier import BIRDTRACE_ONNX_PATH, YOLO_MODEL_PATH
    from core.flight_detector import FlightDetector
    from core.keypoint_detector import KeypointDetector
    from core.yolo_onnx import yolo_onnx_path
    from topiq_paths import TOPIQ_ONNX_NAME, get_topiq_onnx_path

    topiq = get_topiq_onnx_path() or os.path.join(os.path.dirname(YOLO_MODEL_PATH), TOPIQ_ONNX_NAME)
    return [
        ("YOLO", yolo_onnx_path(YOLO_MODEL_PATH)),
        ("TOPIQ", topiq),
        ("Keypoint", KeypointDetector().onnx_path),
        ("Flight", str(FlightDetector().onnx_path)),
        ("BirdTrace", BIRDTRACE_ONNX_PATH),
    ]


def _data_paths() -> List[Tuple[str, str, str]]:
    """
    识鸟数据文件。

    返回:
    List[Tuple[str, str, str]]: (组件名, 路径, 缺失时的严重程度)

    Bird ID data files as (component, path, severity when missing).
    """
    from birdid.bird_identifier import BIRDTRACE_CLASS_MAP_PATH, DATABASE_PATH
    from birdid.geo_filter import default_db_path

    return [
        ("BirdID", DATABASE_PATH, "error"),
        ("BirdTrace", BIRDTRACE_CLASS_MAP_PATH, "error"),
        ("BirdID", default_db_path(), "warning"),
    ]


def _file_info(path: str) -> Dict[str, Any]:
    exists = os.path.isfile(path)
    return {"file": os.path.basename(path), "path": path, "exists": exists,
            "bytes": os.path.getsize(path) if exists else None}


def _runtime_info() -> Dict[str, Any]:
    """onnxruntime 版本、可用后端和会选的加速后端（不建会话）/ ORT version and providers."""
    from core.gpu_guard import cpu_only
    from core.onnx_runtime import DML_DISABLE_ENV, _env_flag, onnx_enabled

    if not onnx_enabled():
        return {"ok": False, "onnxruntime": None, "providers": [], "selected": None}
    import onnxruntime as ort

    available = list(ort.get_available_providers())
    selected = "CPUExecutionProvider"
    if cpu_only():
        pass  # 用户打开了「只用 CPU」/ the "CPU only" setting is on
    elif sys.platform == "darwin" and "CoreMLExecutionProvider" in available:
        selected = "CoreMLExecutionProvider"
    elif "DmlExecutionProvider" in available and not _env_flag(DML_DISABLE_ENV):
        selected = "DmlExecutionProvider"
    elif "CUDAExecutionProvider" in available:
        selected = "CUDAExecutionProvider"
    return {"ok": True, "onnxruntime": ort.__version__, "providers": available,
            "selected": selected}


def _exiftool_info() -> Dict[str, Any]:
    """
    ExifTool 路径与版本：取与写元数据相同的路径规则，跑一次 ``-ver``，不启动常驻进程。

    ExifTool path and version via the metadata writer's own path rule; runs
    ``-ver`` once without starting the resident process.
    """
    from tools.exiftool_manager import ExifToolManager

    real_stdout = sys.stdout
    try:
        # 路径函数会 print 诊断信息，打到 stderr，不污染 JSONL / its prints go to stderr
        sys.stdout = sys.stderr
        path = ExifToolManager.__new__(ExifToolManager)._get_exiftool_path()
    finally:
        sys.stdout = real_stdout
    info: Dict[str, Any] = {"path": path, "version": None, "ok": False}
    if not path or not os.path.exists(path):
        return info
    kwargs: Dict[str, Any] = {}
    if sys.platform.startswith("win"):
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW  # type: ignore[attr-defined]
    try:
        proc = subprocess.run([path, "-ver"], capture_output=True, timeout=10,
                              cwd=os.path.dirname(os.path.abspath(path)), **kwargs)
        version = proc.stdout.decode("utf-8", "replace").strip()
        info["version"] = version or None
        info["ok"] = proc.returncode == 0 and bool(version)
    except Exception as exc:  # noqa: BLE001
        info["error"] = f"{type(exc).__name__}: {exc}"
    return info


def _config_info(cfg: Any) -> Dict[str, Any]:
    """配置文件位置与能否写入（只用 os.access 判断，不真写）/ Config path and writability."""
    path = cfg.config_file
    folder = os.path.dirname(path) or "."
    if os.path.exists(path):
        writable = os.access(path, os.W_OK) and os.access(folder, os.W_OK)
    else:
        writable = os.path.isdir(folder) and os.access(folder, os.W_OK)
    return {"path": path, "writable": bool(writable)}


def _deep_load(component: str, path: str) -> None:
    """
    用该模型选片时的真实加载函数加载一次（含预热）。失败抛异常。

    Load one model through its real loader (with warm-up); raises on failure.
    """
    if component == "YOLO":
        from core.yolo_onnx import OnnxYolo

        OnnxYolo(path)._session_for((1024, 1024), cpu_only=False)
    elif component == "TOPIQ":
        from iqa_scorer import IQAScorer

        real_stdout = sys.stdout
        try:
            sys.stdout = sys.stderr
            IQAScorer()._load_topiq()
        finally:
            sys.stdout = real_stdout
    elif component == "Keypoint":
        from core.keypoint_detector import KeypointDetector

        KeypointDetector().load_model()
    elif component == "Flight":
        from core.flight_detector import FlightDetector

        FlightDetector().load_model()
    elif component == "BirdTrace":
        from birdid.bird_identifier import BIRDTRACE_CLASS_MAP_PATH
        from birdid.birdtrace_classifier import BirdTraceOnnxClassifier

        BirdTraceOnnxClassifier(path, BIRDTRACE_CLASS_MAP_PATH)


def run_doctor(cfg: Any, t: Translator, *, version: str, api: int,
               deep: bool = False) -> Dict[str, Any]:
    """
    体检，返回 result 事件的内容（不含 "event"）。``ok`` 为 True 表示没有 error 级问题。

    参数:
    cfg: AdvancedConfig 实例
    t (Translator): 翻译函数（problems 的 message 用当前语言）
    version (str): 引擎版本号
    api (int): JSONL 协议版本
    deep (bool): 是否逐个加载模型

    返回:
    Dict[str, Any]: ok / engine / runtime / models / data / exiftool / config / problems

    Run the health check and return the result body; ``ok`` means no
    error-level problem was found.
    """
    problems: List[Dict[str, str]] = []

    def problem(component: str, severity: str, key: str, **kw: Any) -> None:
        problems.append({"component": component, "severity": severity,
                         "message": t(key, component=component, **kw)})

    engine = {"version": version, "api": api,
              "platform": f"{sys.platform}-{platform.machine().lower()}",
              "frozen": bool(getattr(sys, "frozen", False))}

    runtime = _runtime_info()
    if not runtime["ok"]:
        problem("ONNX Runtime", "error", "cli.doctor_runtime_missing")

    models: List[Dict[str, Any]] = []
    for component, path in _model_paths():
        item = {"component": component, **_file_info(path),
                "required": component in _REQUIRED_MODELS}
        if not item["exists"]:
            problem(component, "error" if item["required"] else "warning",
                    "cli.doctor_model_missing", path=path)
        models.append(item)

    data: List[Dict[str, Any]] = []
    for component, path, severity in _data_paths():
        item = {"component": component, **_file_info(path)}
        if not item["exists"]:
            problem(component, severity, "cli.doctor_data_missing", path=path)
        data.append(item)

    exiftool = _exiftool_info()
    if not exiftool["ok"]:
        problem("ExifTool", "error", "cli.doctor_exiftool_failed", path=exiftool["path"] or "")

    config = _config_info(cfg)
    if not config["writable"]:
        problem("Config", "error", "cli.doctor_config_readonly", path=config["path"])

    if deep and runtime["ok"]:
        from core.onnx_runtime import _BACKEND_LOCK, _BACKENDS

        for item in models:
            if not item["exists"]:
                continue
            component = item["component"]
            try:
                _deep_load(component, item["path"])
            except Exception as exc:  # noqa: BLE001  点名组件，不中断其他模型 / name it, go on
                item["load"] = {"ok": False, "provider": None,
                                "error": f"{type(exc).__name__}: {exc}"}
                problem(component, "error", "cli.doctor_load_failed",
                        error=item["load"]["error"])
                continue
            with _BACKEND_LOCK:
                recorded = [(name, v) for name, v in _BACKENDS.items()
                            if name.split(" ", 1)[0] == component]
            provider, reason = recorded[-1][1] if recorded else (None, None)
            item["load"] = {"ok": True, "provider": provider, "fallback": reason}
            if reason:
                problem(component, "warning", "cli.doctor_cpu_fallback", reason=reason)

    return {
        "ok": not any(p["severity"] == "error" for p in problems),
        "deep": bool(deep),
        "engine": engine, "runtime": runtime, "models": models, "data": data,
        "exiftool": exiftool, "config": config, "problems": problems,
    }
