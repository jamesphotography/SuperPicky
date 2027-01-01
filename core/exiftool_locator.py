# -*- coding: utf-8 -*-
"""
ExifTool 的唯一查找入口 / The one place that locates ExifTool.

安装包里只有一份 ExifTool，放在外壳那边，引擎目录里没有。
The installed app has a single copy, kept by the shell; the engine folder has none.
"""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path
from typing import Iterator, Optional

# 外壳启动引擎时用它传入路径（app/src-tauri/src/superpicky_run.rs 的 engine_command）
# Set by the shell when it starts the engine (engine_command in superpicky_run.rs)
ENV_VAR = "SUPERPICKY_EXIFTOOL"


def _candidates() -> Iterator[Path]:
    """
    按优先级给出 ExifTool 可能的位置，不检查是否存在。

    返回:
    Iterator[Path]: 候选路径，至少一个

    Yield the possible locations in order of preference, without checking them.
    """
    is_windows = sys.platform.startswith("win")
    exe = "exiftool.exe" if is_windows else "exiftool"

    override = os.environ.get(ENV_VAR, "").strip()
    if override:
        yield Path(override)

    if getattr(sys, "frozen", False):
        # .../engine/SuperPickyEngine/SuperPickyEngine(.exe) 往上三级是
        # Contents/Resources（Mac）或安装目录（Windows）
        # Three levels up: Contents/Resources (macOS) or the install folder (Windows)
        yield Path(sys.executable).resolve().parents[2] / "exiftool" / exe
        return

    root = Path(getattr(sys, "_SUPERPICKY_APP_ROOT", Path(__file__).resolve().parents[1]))
    yield root / ("exiftools_win" if is_windows else "exiftools_mac") / exe


def find_exiftool() -> str:
    """
    查找 ExifTool：外壳传入的 → 随包 / 仓库里的 → 系统 PATH 上的。

    返回:
    str: 可执行文件路径；都找不到时返回第一候选，报错时能看出本该在哪里

    Find ExifTool: passed in by the shell, then the bundled or repository copy, then PATH.
    When nothing exists the first candidate is returned, so errors show where it should be.
    """
    first: Optional[Path] = None
    for path in _candidates():
        first = first or path
        if path.is_file():
            return str(path)
    return shutil.which("exiftool") or str(first)
