# -*- coding: utf-8 -*-
"""生成 app/THIRD_PARTY_NOTICES.txt 和纯净版的 THIRD_PARTY_NOTICES.viewer.txt：外壳用到的 Rust 和前端包、随包附带的其他软件的许可声明。

升级依赖后重跑：`cd app && python3 scripts/build_third_party_notices.py`（需要 cargo 和装好的
node_modules）。引擎的 Python 依赖不在这里，由 engine_licenses.py 在打包时直接放进引擎包。

Writes app/THIRD_PARTY_NOTICES.txt and THIRD_PARTY_NOTICES.viewer.txt (viewer edition): the licences of the shell's Rust and frontend packages and of
the other software shipped with the app. Run it again after upgrading dependencies. The engine's
Python packages are not in here; engine_licenses.py puts their licences into the engine package.
"""
import json
import re
import subprocess
from collections import defaultdict
from pathlib import Path
from typing import Dict, List, Set, Tuple

APP = Path(__file__).resolve().parent.parent
TARGETS = ("aarch64-apple-darwin", "x86_64-pc-windows-msvc")
LICENSE_FILE = re.compile(r"^(licen[cs]e|copying|notice|unlicense|copyright)", re.IGNORECASE)
# 只在打包时用的前端工具，不进安装包 / build tools that are not shipped
BUILD_ONLY = {"vite", "tailwindcss", "@tailwindcss/vite"}

HEADER = """SuperPicky — Third-Party Notices
================================

SuperPicky is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
Source code: https://github.com/jamesphotography/SuperPicky

It includes the software below. The licences of the Python packages in the culling engine
(NumPy, OpenCV, ONNX Runtime, LibRaw/rawpy, Pillow, libheif and others) are in the
"licenses" folder of the engine package.

ExifTool by Phil Harvey — https://exiftool.org
  Free software, under the same terms as Perl itself (GNU GPL or the Artistic License).
  The Windows version includes Strawberry Perl; its licences are in exiftool/exiftool_files.

libjpeg-turbo — https://libjpeg-turbo.org
  This software is based in part on the work of the Independent JPEG Group.
  Licensed under the IJG License and the Modified (3-clause) BSD License.

SQLite — https://sqlite.org — public domain.

BirdTrace FastViT-MA36 (Warden) — CC BY-NC 4.0
  https://huggingface.co/warden123/BirdTrace-FastViT-MA36-10K
  Notices: birdid/data/birdtrace_THIRD_PARTY_NOTICES.txt in the engine package.

AviList v2025 — https://doi.org/10.2173/avilist.v2025
Maps and place search: © OpenStreetMap contributors (ODbL).
Flask-Cors (MIT) and FlatBuffers (Apache-2.0) are part of the engine; their packages carry no
licence file. Texts: https://github.com/corydolphin/flask-cors/blob/main/LICENSE and
https://github.com/google/flatbuffers/blob/master/LICENSE
"""

VIEWER_HEADER = """SuperPicky Viewer — Third-Party Notices
=======================================

SuperPicky Viewer is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
Source code: https://github.com/jamesphotography/SuperPicky

It includes the software below.

ExifTool by Phil Harvey — https://exiftool.org
  Free software, under the same terms as Perl itself (GNU GPL or the Artistic License).
  The Windows version includes Strawberry Perl; its licences are in exiftool/exiftool_files.

libjpeg-turbo — https://libjpeg-turbo.org
  This software is based in part on the work of the Independent JPEG Group.
  Licensed under the IJG License and the Modified (3-clause) BSD License.

SQLite — https://sqlite.org — public domain.

Maps and place search: © OpenStreetMap contributors (ODbL).
"""

Package = Tuple[str, str, str, Path]


def rust_packages(viewer: bool) -> List[Package]:
    """进安装包的 Rust 包（不含构建和测试依赖）。/ Rust packages that end up in the app."""
    features = ["--no-default-features"] if viewer else []
    found: Dict[str, Package] = {}
    for target in TARGETS:
        raw = subprocess.run(
            ["cargo", "metadata", "--format-version", "1", "--locked", "--filter-platform", target, *features],
            cwd=APP, capture_output=True, check=True,
        ).stdout
        meta = json.loads(raw.decode("utf-8"))
        packages = {p["id"]: p for p in meta["packages"]}
        nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}
        todo = [i for i, p in packages.items() if p["name"] == "superpicky"]
        seen: Set[str] = set()
        while todo:
            current = todo.pop()
            if current in seen:
                continue
            seen.add(current)
            todo += [d["pkg"] for d in nodes[current]["deps"] if any(k["kind"] is None for k in d["dep_kinds"])]
        for i in seen:
            p = packages[i]
            if p["source"]:
                found[i] = (p["name"], p["version"], p["license"] or "see below", Path(p["manifest_path"]).parent)
    return sorted(found.values())


def npm_packages() -> List[Package]:
    """进安装包的前端包。/ Frontend packages that end up in the app."""
    root = json.loads((APP / "package.json").read_text(encoding="utf-8"))
    todo = [(APP / "node_modules", n) for n in root["dependencies"] if n not in BUILD_ONLY]
    found: Dict[Path, Package] = {}
    while todo:
        modules, name = todo.pop()
        folder = (modules / name).resolve()
        if folder in found or not (folder / "package.json").is_file():
            continue
        info = json.loads((folder / "package.json").read_text(encoding="utf-8"))
        found[folder] = (info["name"], info["version"], info.get("license", "see below"), folder)
        siblings = folder.parents[len(Path(name).parts) - 1]
        todo += [(siblings, n) for n in info.get("dependencies", {}) if not n.startswith("@types/")]
    return sorted(found.values())


def section(title: str, packages: List[Package]) -> str:
    """一节：先列清单，再列许可证原文，相同的只写一次。/ A list, then each distinct licence text once."""
    texts: Dict[str, List[str]] = defaultdict(list)
    lines = [title, "=" * len(title), ""]
    for name, version, license_name, folder in packages:
        lines.append(f"{name} {version} — {license_name}")
        files = sorted(f for f in folder.iterdir() if f.is_file() and LICENSE_FILE.match(f.name))
        for f in files:
            text = f.read_text(encoding="utf-8", errors="replace").replace("\r\n", "\n").strip()
            if text:
                texts[text].append(f"{name} {version}")
    for text, users in sorted(texts.items(), key=lambda kv: kv[1][0]):
        lines += ["", "-" * 80, "Used by: " + ", ".join(dict.fromkeys(users)), "", text]
    return "\n".join(lines) + "\n"


def main() -> None:
    """写出声明文件。/ Write the notices file."""
    npm = npm_packages()
    for name, header, viewer in (("THIRD_PARTY_NOTICES.txt", HEADER, False),
                                 ("THIRD_PARTY_NOTICES.viewer.txt", VIEWER_HEADER, True)):
        rust, out = rust_packages(viewer), APP / name
        body = "\n\n".join([header, section("Frontend packages", npm), section("Rust packages", rust)])
        out.write_text(body, encoding="utf-8", newline="\n")
        print(f"{out}: {len(rust)} Rust + {len(npm)} npm, {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
