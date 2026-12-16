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


def test_mac_build_fallback_matches_manifest():
    """build_release_mac.py 的兜底清单与下载清单同步 / Mac build fallback list matches the manifest."""
    with open(os.path.join(REPO, "build_release_mac.py"), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    fallback = None
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "fallback":
            fallback = [d["filename"] for d in ast.literal_eval(node.value)]
            break
    assert fallback is not None
    assert sorted(fallback) == sorted(_manifest_names())


def test_spec_bundles_models_per_manifest():
    """spec 不整目录打包 models/，并排除 torch 栈 / The spec no longer bundles models/ wholesale."""
    with open(os.path.join(REPO, "SuperPicky.spec"), encoding="utf-8") as f:
        spec = f.read()
    assert not re.search(r"\(os\.path\.join\(base_path,\s*'models'\),\s*'models'\)", spec)
    assert "_manifest_model_files()" in spec
    for mod in ("'torch'", "'ultralytics'", "'timm'"):
        assert mod in spec.split("excludes=[", 1)[1].split("]", 1)[0], mod
    assert "'LSMinimumSystemVersion': '14.0'" in spec
