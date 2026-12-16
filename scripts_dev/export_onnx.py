#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 SuperPicky 的 PyTorch 模型导出成 ONNX（SuperPicky 5 线 1，开发期运行，不进安装包）。
Export SuperPicky's PyTorch models to ONNX (SuperPicky 5 line 1; a dev tool, not shipped).

用法 / Usage:
    python3 -m scripts_dev.export_onnx {birdtrace|keypoint|flight|topiq|yolo} [--out models/<文件名>.onnx]

导出规范（每个模型都遵守，原因见 docs/plans/2026-12-12-superpicky5-roadmap.md §3.3 与 core/onnx_runtime.py）：
1. 输入尺寸固定（batch=1），不导出动态维度——2026-03 那版用了动态维度和 CoreML 默认的 NeuralNetwork 格式，
   在 Mac 上并不比 PyTorch 快。
2. 导出前先做推理融合（如 FastViT 的 reparameterize）：BirdTrace 官方发布的未融合 ONNX 在 CoreML 上被切成
   37 段，56 ms/张；融合后只剩 2 段，9 ms/张，结果一样。
3. 用同一份权重、同一段建模代码（各模型模块里的 build_torch_model），导出后与 PyTorch 逐个比对输出，
   超过容差就不写文件。
4. 写入元数据 CACHE_KEY = 模型名（只留字母数字）+ 内容 SHA-256 前 32 位：CoreML 编译缓存靠它识别模型，
   模型内容一变缓存就失效（ORT 默认按路径认缓存，换内容不换路径会静默用旧结果）。

Export rules (all models): static input shapes (batch 1); fuse/reparameterise before export (the
official unfused BirdTrace ONNX runs 6x slower on CoreML); build from the same weights and the same
model-building code as the app, compare against PyTorch and refuse to write on mismatch; embed a
content-hash CACHE_KEY so the CoreML compile cache invalidates when the model changes.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import sys
import tempfile
from typing import Callable, Dict, List, Optional, Tuple

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)

import numpy as np  # noqa: E402

# 导出用的 opset：ORT 1.24 与 CoreML EP 都支持 / Opset supported by ORT 1.24 and the CoreML EP.
OPSET = 17


def cache_key_for(model_bytes: bytes, out_path: str) -> str:
    """
    算 CACHE_KEY：文件名里的字母数字 + 模型内容 SHA-256 前 32 位，总长 < 64（ORT 要求）。
    Compute CACHE_KEY: alphanumerics of the file stem plus the first 32 hex chars of the SHA-256.

    参数 / Parameters:
        model_bytes (bytes): 未写键之前的模型序列化字节 / Serialized model before the key is added.
        out_path (str): 输出路径 / Output path.

    返回 / Returns:
        str
    """
    stem = "".join(ch for ch in os.path.splitext(os.path.basename(out_path))[0] if ch.isalnum())[:30]
    return stem + hashlib.sha256(model_bytes).hexdigest()[:32]


def export_and_check(model, example: np.ndarray, out_path: str, input_name: str, output_names: List[str],
                     checks: List[np.ndarray], compare: Callable[[List[np.ndarray], List[np.ndarray]], float],
                     tolerance: float, postprocess: Optional[Callable] = None) -> None:
    """
    导出 → 与 PyTorch 比对 → 写 CACHE_KEY → 原子写入目标路径。比对不过就报错退出，不写文件。
    Export, compare with PyTorch, embed CACHE_KEY, then write atomically; abort without writing on mismatch.

    参数 / Parameters:
        model: eval 模式的 torch 模型 / torch model in eval mode.
        example (np.ndarray): 导出用的示例输入 / Example input for tracing.
        out_path (str): 目标 .onnx / Target path.
        input_name (str): 输入名 / Input name.
        output_names (List[str]): 输出名 / Output names.
        checks (List[np.ndarray]): 比对用的输入 / Inputs for the comparison.
        compare (Callable): (torch 全部输出, onnx 全部输出) → 差值 / Difference over all outputs.
        tolerance (float): 允许的最大差值 / Maximum allowed difference.
        postprocess (Optional[Callable]): 导出后、比对前对 onnx.ModelProto 的修补（如 TOPIQ 补 pads）；
            比对的就是修补后的模型 / Patch applied to the ModelProto after export and before the check,
            so the patched model is what gets compared.

    异常 / Raises:
        SystemExit: 比对超出容差 / Difference above tolerance.
    """
    import onnx  # noqa: PLC0415
    import onnxruntime as ort  # noqa: PLC0415
    import torch  # noqa: PLC0415

    with tempfile.TemporaryDirectory() as tmp:
        raw = os.path.join(tmp, "raw.onnx")
        torch.onnx.export(model, torch.from_numpy(example), raw, input_names=[input_name],
                          output_names=output_names, opset_version=OPSET, dynamo=False)
        proto = onnx.load(raw)
        if postprocess is not None:
            proto = postprocess(proto)
            onnx.save_model(proto, raw)
        onnx.checker.check_model(proto)

        sess = ort.InferenceSession(raw, providers=["CPUExecutionProvider"])
        worst = 0.0
        with torch.no_grad():
            for x in checks:
                ref = model(torch.from_numpy(x))
                refs = [r.numpy() for r in ref] if isinstance(ref, (tuple, list)) else [ref.numpy()]
                got = sess.run(None, {input_name: x})
                worst = max(worst, compare(refs, got))
        print(f"PyTorch vs ONNX(CPU) 最大差 / max diff: {worst:.3e}（容差 / tolerance {tolerance:.1e}）")
        if worst > tolerance:
            raise SystemExit("差值超出容差，未写文件 / difference above tolerance, nothing written")

        _write_with_cache_key(proto, out_path)


def _write_with_cache_key(proto, out_path: str) -> None:
    """
    写入 CACHE_KEY 元数据后原子写到目标路径（先写 .partial 再改名）。已有 CACHE_KEY 会被替换。
    Embed CACHE_KEY and write atomically (.partial then rename); an existing CACHE_KEY is replaced.

    参数 / Parameters:
        proto (onnx.ModelProto): 模型 / Model.
        out_path (str): 目标路径 / Target path.
    """
    import onnx  # noqa: PLC0415

    kept = [p for p in proto.metadata_props if p.key != "CACHE_KEY"]
    del proto.metadata_props[:]
    proto.metadata_props.extend(kept)
    key = cache_key_for(proto.SerializeToString(), out_path)
    entry = proto.metadata_props.add()
    entry.key, entry.value = "CACHE_KEY", key
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    partial = out_path + ".partial"
    onnx.save_model(proto, partial)
    os.replace(partial, out_path)
    size_mb = os.path.getsize(out_path) / 1e6
    print(f"已写入 / wrote {out_path}（{size_mb:.1f} MB，CACHE_KEY={key}）")


def _softmax(z: np.ndarray) -> np.ndarray:
    """按最后一维 softmax / Softmax over the last axis."""
    z = z.astype(np.float64)
    e = np.exp(z - z.max(axis=-1, keepdims=True))
    return e / e.sum(axis=-1, keepdims=True)


def export_birdtrace(out_path: str) -> None:
    """
    BirdTrace FastViT-MA36：输入 (1,3,384,384) 已归一化 float32，输出 (1,10480) logits。
    BirdTrace FastViT-MA36: input (1,3,384,384) normalized float32, output (1,10480) logits.

    比对口径：softmax 概率最大差 ≤ 1e-4，且前 1 名一致（随机输入）。
    Check: max softmax difference <= 1e-4 and identical top-1 on random inputs.

    参数 / Parameters:
        out_path (str): 输出路径 / Output path.
    """
    from birdid.birdtrace_classifier import BIRDTRACE_INPUT, BIRDTRACE_WEIGHTS_FILE, build_torch_model, load_class_map  # noqa: PLC0415

    class_map = load_class_map(os.path.join(REPO, "birdid", "data", "birdtrace_class_map.json"))
    model = build_torch_model(os.path.join(REPO, "models", BIRDTRACE_WEIGHTS_FILE), len(class_map))
    rng = np.random.default_rng(0)
    shape = (1, 3, BIRDTRACE_INPUT, BIRDTRACE_INPUT)
    checks = [rng.standard_normal(shape).astype(np.float32) for _ in range(5)]

    def compare(refs: List[np.ndarray], gots: List[np.ndarray]) -> float:
        ref, got = refs[0], gots[0]
        if int(ref.argmax()) != int(got.argmax()):
            return float("inf")
        return float(np.abs(_softmax(ref) - _softmax(got)).max())

    export_and_check(model, checks[0], out_path, "input", ["logits"], checks, compare, 1e-4)


def _max_abs_diff(refs: List[np.ndarray], gots: List[np.ndarray]) -> float:
    """所有输出逐元素的最大绝对差 / Max absolute difference over every output."""
    if len(refs) != len(gots):
        return float("inf")
    return max(float(np.abs(r - g).max()) for r, g in zip(refs, gots))


def _image_like_checks(shape: Tuple[int, ...], n: int = 5) -> List[np.ndarray]:
    """
    比对输入：0-1 均匀随机像素经 ImageNet 归一化，接近真实图片的数值范围。
    Check inputs: uniform 0-1 pixels after ImageNet normalisation, close to real images.
    """
    rng = np.random.default_rng(0)
    mean = np.array([0.485, 0.456, 0.406], np.float32).reshape(1, 3, 1, 1)
    std = np.array([0.229, 0.224, 0.225], np.float32).reshape(1, 3, 1, 1)
    return [((rng.random(shape, dtype=np.float32) - mean) / std).astype(np.float32) for _ in range(n)]


def export_keypoint(out_path: str) -> None:
    """
    鸟眼关键点（ResNet-50）：输入 (1,3,416,416) 已归一化 float32；输出 coords (1,3,2)、vis (1,3)，
    都是 sigmoid 后的 0-1 值。比对口径：两个输出逐元素最大差 ≤ 1e-4（可见度门槛 0.3，坐标是比例）。
    Keypoints (ResNet-50): input (1,3,416,416); outputs coords (1,3,2) and vis (1,3), both after
    sigmoid. Check: max element difference <= 1e-4 on both outputs.

    参数 / Parameters:
        out_path (str): 输出路径 / Output path.
    """
    from core.keypoint_detector import KeypointDetector, build_torch_model  # noqa: PLC0415

    model = build_torch_model(KeypointDetector._get_default_model_path())
    checks = _image_like_checks((1, 3, KeypointDetector.IMG_SIZE, KeypointDetector.IMG_SIZE))
    export_and_check(model, checks[0], out_path, "input", ["coords", "vis"], checks, _max_abs_diff, 1e-4)


def export_flight(out_path: str) -> None:
    """
    飞鸟判断（EfficientNet-B3）：输入 (1,3,384,384) 已归一化 float32；输出 prob (1,1)，sigmoid 后的
    飞行概率。比对口径：概率最大差 ≤ 1e-4（门槛 0.5）。
    Flight (EfficientNet-B3): input (1,3,384,384); output prob (1,1) after sigmoid.
    Check: max difference <= 1e-4 (threshold 0.5).

    参数 / Parameters:
        out_path (str): 输出路径 / Output path.
    """
    from core.flight_detector import FlightDetector, build_torch_model  # noqa: PLC0415

    model = build_torch_model(str(FlightDetector().model_path))
    checks = _image_like_checks((1, 3, FlightDetector.IMAGE_SIZE, FlightDetector.IMAGE_SIZE))
    export_and_check(model, checks[0], out_path, "input", ["prob"], checks, _max_abs_diff, 1e-4)


def _explicit_avgpool_pads(proto):
    """
    给没有 pads 属性的 AveragePool 显式写上 pads=0。ONNX 规范里缺省就是 0，结果不变；但 CoreML EP 的
    MLProgram 格式要求这个参数必须写出来，否则建会话时报 "Required param 'pad' is missing"，整张图退回 CPU。
    TOPIQ 的 adaptive_avg_pool2d 在固定 384 输入下被导出成这种 AveragePool。
    Give every AveragePool without a pads attribute an explicit pads=0. That is the ONNX default, so
    results are unchanged, but CoreML's MLProgram format requires the parameter ("Required param 'pad'
    is missing"). TOPIQ's adaptive_avg_pool2d exports to such nodes at the fixed 384 input.

    参数 / Parameters:
        proto (onnx.ModelProto): 导出的模型 / Exported model.

    返回 / Returns:
        onnx.ModelProto: 原地修改后的同一个对象 / The same object, patched in place.
    """
    import onnx  # noqa: PLC0415

    for node in proto.graph.node:
        if node.op_type == "AveragePool" and not any(a.name in ("pads", "auto_pad") for a in node.attribute):
            node.attribute.append(onnx.helper.make_attribute("pads", [0, 0, 0, 0]))
    return proto


def export_topiq(out_path: str) -> None:
    """
    TOPIQ 美学（CFANet，ResNet-50）：输入 (1,3,384,384)，是 0-1 的 RGB 像素（**不做** ImageNet 归一化，
    模型内部自己做）；输出 mos (1,1)，1-10 分（调用方再 clamp）。用随包的半精度存储权重载入 FP32 模型导出。
    比对口径：分数最大差 ≤ 1e-3（展示到小数点后两位）。
    TOPIQ aesthetics (CFANet): input (1,3,384,384) RGB in 0-1 (no ImageNet normalisation; the model
    does it); output mos (1,1) on a 1-10 scale. Exported from the shipped fp16-stored weights loaded into
    an FP32 model. Check: max score difference <= 1e-3.

    参数 / Parameters:
        out_path (str): 输出路径 / Output path.
    """
    import torch  # noqa: PLC0415

    from topiq_model import CFANet, get_topiq_weight_path, load_topiq_weights  # noqa: PLC0415

    class _MosOnly(torch.nn.Module):
        """只输出 MOS 分数的包装 / Wrapper returning only the MOS score."""

        def __init__(self, net: torch.nn.Module) -> None:
            super().__init__()
            self.net = net

        def forward(self, x):
            return self.net(x, return_mos=True)

    net = CFANet()
    load_topiq_weights(net, get_topiq_weight_path(), torch.device("cpu"))
    model = _MosOnly(net.float().eval()).eval()
    rng = np.random.default_rng(0)
    checks = [rng.random((1, 3, 384, 384), dtype=np.float32) for _ in range(5)]
    export_and_check(model, checks[0], out_path, "input", ["mos"], checks, _max_abs_diff, 1e-3,
                     postprocess=_explicit_avgpool_pads)


def export_yolo(out_path: str) -> None:
    """
    YOLO11-seg：用 ultralytics 自带的导出器导出**动态尺寸**（batch/height/width）的原始头（不含 NMS，
    NMS 与掩码由 core.yolo_onnx 用 numpy 做）。动态尺寸是因为线上对 .pt 走 rect 推理，输入尺寸随长宽比变；
    运行时每种尺寸各固化一份（core.onnx_runtime.fix_dimensions），速度与静态导出相同。
    比对口径：在 448×640 与 704×1024 两种尺寸上与 PyTorch 比，框坐标（像素）最大差 ≤ 0.05，
    类别分、掩码系数与原型最大差 ≤ 1e-3。
    YOLO11-seg: ultralytics' own exporter, dynamic batch/height/width, raw head without NMS (NMS and
    masks are done in numpy by core.yolo_onnx). Dynamic because the release runs .pt models with rect
    inference; each size is fixed at runtime. Check at 448x640 and 704x1024: boxes within 0.05 px,
    scores / coefficients / protos within 1e-3.

    参数 / Parameters:
        out_path (str): 输出路径 / Output path.
    """
    import shutil  # noqa: PLC0415

    os.environ.setdefault("YOLO_AUTOINSTALL", "False")
    os.environ.setdefault("YOLO_OFFLINE", "True")
    import onnx  # noqa: PLC0415
    import onnxruntime as ort  # noqa: PLC0415
    import torch  # noqa: PLC0415
    from ultralytics import YOLO  # noqa: PLC0415

    from config import config  # noqa: PLC0415

    pt_path = os.path.abspath(config.ai.get_model_path())
    with tempfile.TemporaryDirectory() as tmp:
        tmp_pt = os.path.join(tmp, os.path.basename(pt_path))
        shutil.copy2(pt_path, tmp_pt)  # 导出器把 .onnx 写在 .pt 旁边 / the exporter writes next to the .pt
        raw = YOLO(tmp_pt).export(format="onnx", dynamic=True, simplify=False, opset=OPSET, nms=False, half=False)
        proto = onnx.load(raw)
        onnx.checker.check_model(proto)

        net = YOLO(pt_path).model.float().eval()
        sess = ort.InferenceSession(raw, providers=["CPUExecutionProvider"])
        rng = np.random.default_rng(0)
        worst_box = worst_rest = 0.0
        for h, w in ((448, 640), (704, 1024)):
            x = rng.random((1, 3, h, w), dtype=np.float32)
            with torch.no_grad():
                ref = net(torch.from_numpy(x))
            # ultralytics 8.4 推理模式输出 ((预测, 原型), 各中间量) / eval output: ((preds, protos), extras)
            refs = [ref[0][0].numpy(), ref[0][1].numpy()]
            got = sess.run(None, {sess.get_inputs()[0].name: x})
            # 前 4 行是像素坐标（到 1024），其余是 0-1 分数、掩码系数与原型，分开比
            # Rows 0-3 are pixel coordinates (up to 1024); the rest are scores, coefficients and protos
            worst_box = max(worst_box, float(np.abs(refs[0][:, :4] - got[0][:, :4]).max()))
            worst_rest = max(worst_rest, float(np.abs(refs[0][:, 4:] - got[0][:, 4:]).max()),
                             float(np.abs(refs[1] - got[1]).max()))
        print(f"PyTorch vs ONNX(CPU) 最大差 / max diff: 框 / boxes {worst_box:.3e} px（容差 0.05）, "
              f"其余 / rest {worst_rest:.3e}（容差 1e-3）")
        if worst_box > 0.05 or worst_rest > 1e-3:
            raise SystemExit("差值超出容差，未写文件 / difference above tolerance, nothing written")
        _write_with_cache_key(proto, out_path)


# 子命令 → (导出函数, 默认输出文件名) / Subcommand to (export function, default output file).
EXPORTERS: Dict[str, Tuple[Callable[[str], None], str]] = {
    "birdtrace": (export_birdtrace, "birdtrace_fastvit_ma36_10k.onnx"),
    "keypoint": (export_keypoint, "cub200_keypoint_resnet50_slim.onnx"),
    "flight": (export_flight, "superFlier_efficientnet.onnx"),
    "topiq": (export_topiq, "cfanet_iaa_ava_res50.onnx"),
    "yolo": (export_yolo, "yolo11l-seg.onnx"),
}


def main(argv: List[str] | None = None) -> int:
    """
    命令行入口 / CLI entry point.

    参数 / Parameters:
        argv (List[str] | None): 命令行参数 / CLI arguments.

    返回 / Returns:
        int: 0 成功 / 0 on success.
    """
    parser = argparse.ArgumentParser(description="Export SuperPicky models to ONNX")
    parser.add_argument("model", choices=sorted(EXPORTERS))
    parser.add_argument("--out", help="输出路径，默认 models/<默认文件名> / output path")
    args = parser.parse_args(argv)
    func, default_name = EXPORTERS[args.model]
    func(args.out or os.path.join(REPO, "models", default_name))
    return 0


if __name__ == "__main__":
    sys.exit(main())
