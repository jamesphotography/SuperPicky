# -*- coding: utf-8 -*-
"""引擎打包时附带各 Python 依赖的许可证文件（SuperPicky_engine.spec 调用）。

从打包环境里实际安装的包收集，所以和装进引擎的版本一致。

Licence files of the engine's Python dependencies, used by SuperPicky_engine.spec. They are
collected from the packages installed in the build environment, so they match what is shipped.
"""
import importlib.metadata
import re
from pathlib import Path, PurePosixPath
from typing import List, Tuple

_LICENSE_NAME = re.compile(r"licen[cs]e|copying|notice|copyright", re.IGNORECASE)


def license_datas(lock_file: Path) -> List[Tuple[str, str]]:
    """
    锁定依赖里已安装的包的许可证文件，按 PyInstaller datas 的格式返回。

    参数:
    lock_file (Path): requirements_engine_lock.txt

    返回:
    List[Tuple[str, str]]: (源文件, 包内目录)，目录为 licenses/<包名>/…

    Licence files of the locked packages that are installed, as PyInstaller datas. Packages for
    the other platform are not installed and are skipped.

    Parameters:
    lock_file (Path): requirements_engine_lock.txt

    Return:
    List[Tuple[str, str]]: (source file, folder in the package), under licenses/<package>/…
    """
    pairs: List[Tuple[str, str]] = []
    taken = set()
    for line in Path(lock_file).read_text(encoding="utf-8").splitlines():
        match = re.match(r"([\w.-]+)==", line)
        if not match:
            continue
        name = match.group(1)
        try:
            dist = importlib.metadata.distribution(name)
        except importlib.metadata.PackageNotFoundError:
            continue
        for item in dist.files or []:
            path = PurePosixPath(item.as_posix())
            source = Path(str(dist.locate_file(item)))
            if path.suffix in {".py", ".pyc", ".pyi"} or not _LICENSE_NAME.search(path.name) or not source.is_file():
                continue
            # numpy-2.5.5.dist-info/licenses/LICENSE.txt → LICENSE.txt
            parts = list(path.parent.parts)
            if parts and parts[0].endswith(".dist-info"):
                parts = parts[1:]
                if parts and parts[0] == "licenses":
                    parts = parts[1:]
            folder = PurePosixPath("licenses", name, *parts)
            # 同一份文件可能登记两次；Windows 不分大小写 / a file can be listed twice; Windows ignores case
            target = str(folder / path.name).lower()
            if target not in taken:
                taken.add(target)
                pairs.append((str(source), str(folder)))
    return pairs


def extra_binary_license_datas(dir_path: Path, pkg_name: str) -> List[Tuple[str, str]]:
    """
    收集随包第三方二进制（如 Windows FFmpeg）目录中的许可证文件。

    参数:
    dir_path (Path): 含 LICENSE / COPYING 的目录
    pkg_name (str): licenses/<pkg_name>/ 子目录名

    返回:
    List[Tuple[str, str]]: PyInstaller datas 格式的 (源文件, 包内目录) 列表

    Collect licence files for bundled third-party binaries (e.g. Windows FFmpeg).
    """
    root = Path(dir_path)
    if not root.is_dir():
        return []
    out: List[Tuple[str, str]] = []
    for item in sorted(root.iterdir()):
        if item.is_file() and _LICENSE_NAME.search(item.name):
            out.append((str(item), str(PurePosixPath("licenses", pkg_name))))
    return out
