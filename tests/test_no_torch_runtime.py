# -*- coding: utf-8 -*-
"""
SuperPicky 5：不装 torch 也能选片 / SuperPicky 5 culls without torch installed.

在子进程里把 torch、torchvision、timm、ultralytics、safetensors 的导入全部拦掉（模拟安装包里没有它们），
然后：
1. 导入选片主流程与界面的主要模块——不能因为缺 torch 而导入失败；
2. 有导出的 .onnx 时（缺文件则跳过），五个模型各自按线上方式加载并推理一次，且全程没有加载 torch。

Runs a subprocess with torch / torchvision / timm / ultralytics / safetensors imports blocked (as in a
package that does not ship them): the main modules must import, and, when the exported .onnx files
exist, all five models must load and infer once through the production loaders without torch.
"""
import os
import subprocess
import sys

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(REPO, "models")
ONNX_FILES = ("yolo11l-seg.onnx", "cub200_keypoint_resnet50_slim_fp16w.onnx", "superFlier_efficientnet_fp16w.onnx",
              "cfanet_iaa_ava_res50_fp16w.onnx", "birdtrace_fastvit_ma36_10k_fp16w.onnx")

# 子进程开头：装上导入拦截器 / Subprocess prelude installing the import blocker.
_BLOCKER = r'''
import sys, importlib.abc
BLOCKED = ("torch", "torchvision", "timm", "ultralytics", "safetensors")
class _Blocker(importlib.abc.MetaPathFinder):
    def find_spec(self, name, path=None, target=None):
        if name.split(".")[0] in BLOCKED:
            raise ImportError("blocked for test: " + name)
        return None
sys.meta_path.insert(0, _Blocker())
'''


def _run(code: str, tmp_path) -> subprocess.CompletedProcess:
    """
    在仓库根目录用拦截器跑一段代码；CoreML 缓存指到临时目录 /
    Run code from the repo root with the blocker; the CoreML cache goes to a temp dir.
    """
    prelude = _BLOCKER + (
        "from pathlib import Path\n"
        "import core.onnx_runtime as _orx\n"
        f"_orx.coreml_cache_root = lambda: Path({str(tmp_path / 'onnx_cache')!r})\n"
    )
    env = dict(os.environ, QT_QPA_PLATFORM="offscreen")
    env.pop("SUPERPICKY_BACKEND", None)
    return subprocess.run([sys.executable, "-c", prelude + code], cwd=REPO, env=env,
                          capture_output=True, text=True, encoding="utf-8", timeout=600)


def test_main_modules_import_without_torch(tmp_path):
    """主要模块在没有 torch 的环境下都能导入 / Main modules import without torch."""
    code = (
        "import ai_model, iqa_scorer, core.keypoint_detector, core.flight_detector\n"
        "import birdid.bird_identifier, core.photo_processor, core.crop_advisor, core.video_analyzer\n"
        "import ui.main_window, ui.results_browser_window, ui.crop_studio\n"
        "print('OK', 'torch' in sys.modules)\n"
    )
    r = _run(code, tmp_path)
    assert r.returncode == 0, r.stderr[-3000:]
    assert r.stdout.strip().splitlines()[-1] == "OK False"


@pytest.mark.skipif(not all(os.path.isfile(os.path.join(MODELS, n)) for n in ONNX_FILES),
                    reason="需要五个导出的 .onnx / needs the five exported .onnx files")
def test_all_models_infer_without_torch(tmp_path):
    """五个模型按线上加载方式各推理一次，全程不加载 torch / All five models infer once without torch."""
    pytest.importorskip("onnxruntime")
    code = r'''
import numpy as np
from PIL import Image
rng = np.random.default_rng(0)
img = rng.integers(0, 255, (682, 1024, 3), dtype=np.uint8)

import ai_model
from core.yolo_onnx import OnnxYolo, run_yolo
yolo = ai_model.load_yolo_model()
assert isinstance(yolo, OnnxYolo)
run_yolo(yolo, img)

from core.keypoint_detector import KeypointDetector
kp = KeypointDetector(); kp.load_model(); assert kp._session is not None
kp.detect(img[:300, :300].copy())

from core.flight_detector import FlightDetector
fl = FlightDetector(); fl.load_model(); assert fl._session is not None
fl.detect(img)

from iqa_scorer import IQAScorer
sc = IQAScorer(); assert sc.calculate_from_array(img) is not None and sc._session is not None

from birdid.bird_identifier import predict_bird
assert len(predict_bird(Image.fromarray(img), top_k=3)) > 0

print("OK", "torch" in sys.modules)
'''
    r = _run(code, tmp_path)
    assert r.returncode == 0, r.stderr[-3000:]
    assert r.stdout.strip().splitlines()[-1] == "OK False"
