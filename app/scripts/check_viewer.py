#!/usr/bin/env python3
"""
检查看图版安装包：不能带选鸟的模型、引擎、数据和代码，必需文件要在，体积不能超。

Checks a built viewer package: no culling models, engine, data or code; the needed files are
present; and the size stays under the limit.

用法 / Usage: python3 scripts/check_viewer.py --app PATH [--max-mb 100]
有问题时退出码为 1 / Exits with 1 when anything is wrong.
"""

import argparse
import plistlib
import re
import sys
from pathlib import Path

# 文件或文件夹名里出现这些（不分大小写）就算带了选鸟内容 / Names that mean culling content was packed.
FORBIDDEN_NAMES = (".onnx", "superpickyengine", "species_ref.sqlite", "superbirdidplugin", "done.wav")
# 程序本体里只有 SuperPicky 的代码才会用到的字样 / Strings only SuperPicky's own code puts into the program.
FORBIDDEN_CODE = (b"SuperPickyEngine", b"birdstats.sqlite", b"SuperBirdIDPlugin", b"/System/Applications/Photos.app")
# 纯净版自己的名字，检查字样前先去掉 / The viewer's own names, removed before looking for words.
OWN_NAMES = re.compile(r"SuperPicky Viewer|superpicky[-.]viewer")
# 系统弹窗里不该出现的字样 / Words that must not show up in system prompts.
FORBIDDEN_WORDS = re.compile(r"superpicky|species|bird|鸟|鳥", re.IGNORECASE)
REQUIRED = ("geo_ref.sqlite", "exiftool")


def is_program(path: Path) -> bool:
    """是不是应用程序本体（Mac 在 Contents/MacOS，Windows 是 .exe）/ Whether this is the app's own program."""
    return path.parent.name == "MacOS" or path.suffix.lower() == ".exe"


def problems(app: Path, max_mb: float) -> list[str]:
    """
    列出安装目录里的全部问题，没有问题时返回空列表。

    参数 / Parameters:
    app (Path): .app 或 Windows 安装目录 / The .app or the Windows install folder.
    max_mb (float): 体积上限（MB，1 MB = 1,000,000 字节）/ Size limit in MB (1,000,000 bytes).

    返回 / Return:
    list[str]: 每个问题一行 / One line per problem.
    """
    if not app.is_dir():
        return [f"找不到安装目录 / not a folder: {app}"]
    found: list[str] = []
    entries = sorted(app.rglob("*"))
    files = [p for p in entries if p.is_file() and not p.is_symlink()]
    for p in entries:
        rel = p.relative_to(app)
        if any(bad in str(rel).lower() for bad in FORBIDDEN_NAMES) and p.is_file():
            found.append(f"不该带的文件 / must not be packed: {rel}")
    programs = [p for p in files if is_program(p)]
    if not programs:
        found.append("找不到程序本体 / no program found")
    for p in programs:
        data = p.read_bytes()
        for code in FORBIDDEN_CODE:
            if code in data:
                found.append(f"程序里有 SuperPicky 专用代码 / SuperPicky-only code in the program: {code.decode()} ({p.relative_to(app)})")
    names = {p.stem if p.suffix.lower() == ".exe" else p.name for p in files}
    for need in REQUIRED:
        if need not in names:
            found.append(f"缺少文件 / missing: {need}")
    plist = app / "Contents" / "Info.plist"
    if plist.is_file():
        info = plistlib.loads(plist.read_bytes())
        if "NSAppleEventsUsageDescription" in info:
            found.append("申请了控制其他程序的权限 / asks to control other apps: NSAppleEventsUsageDescription")
        for key, value in info.items():
            if isinstance(value, str) and FORBIDDEN_WORDS.search(OWN_NAMES.sub("", value)):
                found.append(f"Info.plist 提到选鸟 / culling words in Info.plist: {key}")
    size = sum(p.stat().st_size for p in files) / 1_000_000
    if size > max_mb:
        found.append(f"体积 {size:.1f} MB 超过上限 {max_mb:g} MB / over the size limit")
    print(f"体积 / size: {size:.1f} MB, {len(files)} files")
    return found


def main() -> int:
    """命令行入口 / Command-line entry."""
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--app", type=Path, required=True)
    ap.add_argument("--max-mb", type=float, default=100)
    args = ap.parse_args()
    found = problems(args.app, args.max_mb)
    for line in found:
        print(f"✗ {line}")
    if not found:
        print("✓ 看图版安装包检查通过 / viewer package OK")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
