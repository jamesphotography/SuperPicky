# -*- coding: utf-8 -*-
"""
随包模型清单 / Bundled model manifest.

SuperPicky 5 起 Mac 包只带 ONNX 模型。守住三件事：
1. 下载清单 MODELS_TO_DOWNLOAD 里只有 .onnx，没有 torch 权重（.pt/.pth/.safetensors）；
2. build_release_mac.py 的兜底清单与下载清单一致（否则解析失败时会去找不存在的文件）；
3. SuperPicky.spec 按清单逐个打包，不再整目录打包 models/（那里有约 1.4 GB 的开发用 torch 权重）。

Since SuperPicky 5 the Mac package ships ONNX only: the download manifest lists only .onnx files,
build_release_mac.py's fallback list matches it, and the spec bundles models per manifest instead of
the whole models/ directory (which holds ~1.4 GB of dev-only torch weights).
"""
import ast
import os
import re
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)


def _manifest_names() -> list:
    """下载清单里的文件名 / Filenames in MODELS_TO_DOWNLOAD."""
    from scripts.download_models import MODELS_TO_DOWNLOAD
    return [item["filename"] for item in MODELS_TO_DOWNLOAD]


def test_manifest_ships_only_onnx():
    """五个模型都是 .onnx，没有 torch 权重 / Five models, all .onnx."""
    names = _manifest_names()
    assert len(names) == 5
    assert all(n.endswith(".onnx") for n in names), names


import pytest  # noqa: E402


@pytest.mark.parametrize("script", ["build_release_mac.py", "build_release_win.py"])
def test_build_fallback_matches_manifest(script):
    """
    Mac 与 Windows 构建脚本的兜底清单都与下载清单同步。
    Both the Mac and Windows build scripts' fallback lists match the manifest.
    """
    with open(os.path.join(REPO, script), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    fallback = None
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "fallback":
            fallback = [d["filename"] for d in ast.literal_eval(node.value)]
            break
    assert fallback is not None
    assert sorted(fallback) == sorted(_manifest_names())


def test_spec_bundles_models_per_manifest():
    """引擎 spec 按清单排除 torch 栈 / Engine spec excludes the torch stack."""
    with open(os.path.join(REPO, "SuperPicky_engine.spec"), encoding="utf-8") as f:
        spec = f.read()
    assert not re.search(r"\(os\.path\.join\(base_path,\s*'models'\),\s*'models'\)", spec)
    for mod in ("'torch'", "'ultralytics'", "'timm'"):
        assert mod in spec, mod


def test_windows_requirements_use_directml_without_torch():
    """
    Windows 依赖装 onnxruntime-directml，且不再装 torch / ultralytics / timm。
    Windows requirements install onnxruntime-directml and no torch / ultralytics / timm.
    """
    with open(os.path.join(REPO, "requirements.txt"), encoding="utf-8") as f:
        lines = [ln.split("#", 1)[0].strip() for ln in f]
    reqs = [ln for ln in lines if ln]
    assert any(r.startswith("onnxruntime-directml") and 'sys_platform == "win32"' in r for r in reqs)
    for r in reqs:
        name = re.split(r"[=<>;\s\[]", r, maxsplit=1)[0].lower()
        assert name not in {"torch", "torchvision", "ultralytics", "timm", "lap"}, r


def test_windows_bundle_check(tmp_path):
    """
    build_release_win 的包内容校验：齐全时通过；缺 DirectML.dll、缺模型或带了 torch 都会报出来。
    The Windows bundle check passes a complete bundle and reports a missing DirectML.dll,
    a missing model, or a bundled torch.
    """
    import build_release_win as bw

    internal = tmp_path / "_internal"
    (internal / "onnxruntime" / "capi").mkdir(parents=True)
    (internal / "onnxruntime" / "capi" / "DirectML.dll").write_bytes(b"x")
    for model in bw.REQUIRED_MODELS:
        dest = internal / model["dest_dir"]
        dest.mkdir(parents=True, exist_ok=True)
        (dest / model["filename"]).write_bytes(b"x")
    assert bw.bundle_content_problems(tmp_path) == []

    (internal / "torch").mkdir()
    (internal / "onnxruntime" / "capi" / "DirectML.dll").unlink()
    first = bw.REQUIRED_MODELS[0]
    (internal / first["dest_dir"] / first["filename"]).unlink()
    problems = bw.bundle_content_problems(tmp_path)
    assert len(problems) == 3, problems

