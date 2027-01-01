#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SuperPicky 5.0 发布辅助脚本（供 .github/workflows/release-app.yml 调用）。

子命令:
- check-version: 核对 tag 与四处版本号一致（constants.py、tauri.conf.json、package.json、
  engine.lock.json），不一致直接失败，避免发出「包名是新版、里面是旧版」的安装包。
- prepare: 把 Mac / Windows 打包工作流的产物整理成 Release 附件（统一命名、合并
  SHA256SUMS；有轻量更新包时另出 update_packages.json，供贴进官网清单），并生成发布页正文：
  「Download / 下载」表格在前，后接 docs/release-notes/ 里的简短说明（没写则用 ChangeLog 截出的说明）。

Release helper for SuperPicky 5.0, used by .github/workflows/release-app.yml.

Subcommands:
- check-version: the tag must match the four version fields (constants.py,
  tauri.conf.json, package.json, engine.lock.json); fail otherwise, so an installer
  named as the new version never contains the old one.
- prepare: turn the mac / Windows build artifacts into release assets (uniform names,
  one SHA256SUMS, plus update_packages.json for the site manifest when update packages
  are given) and write the release page: a "Download" table first, then the short notes
  from docs/release-notes/ (or the text cut from ChangeLog.md when there are none).
"""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

# 版本号所在位置（相对仓库根）/ Where the version lives, relative to the repo root.
VERSION_SOURCES = {
    "constants.py": "constants.py",
    "tauri.conf.json": "app/src-tauri/tauri.conf.json",
    "package.json": "app/package.json",
    "engine.lock.json": "app/engine.lock.json",
}

MIRROR_PREFIX = "https://gh-proxy.com/"

# 发布页用的简短说明 / Short notes for the release page.
SHORT_NOTES_DIR = REPO_ROOT / "docs" / "release-notes"


def read_versions(root: Path) -> dict[str, str]:
    """
    读出四处版本号。

    参数:
    root (Path): 仓库根目录

    返回:
    dict[str, str]: 文件名 → 版本号

    异常:
    ValueError: constants.py 里找不到 APP_VERSION

    Read the four version fields.

    Parameters:
    root (Path): Repository root

    Return:
    dict[str, str]: File name to version

    Raises:
    ValueError: APP_VERSION is missing from constants.py
    """

    versions: dict[str, str] = {}
    text = (root / VERSION_SOURCES["constants.py"]).read_text(encoding="utf-8")
    m = re.search(r'^APP_VERSION\s*=\s*"([^"]+)"', text, re.M)
    if not m:
        raise ValueError("constants.py: APP_VERSION not found")
    versions["constants.py"] = m.group(1)
    for name in ("tauri.conf.json", "package.json", "engine.lock.json"):
        data = json.loads((root / VERSION_SOURCES[name]).read_text(encoding="utf-8"))
        versions[name] = str(data.get("version", ""))
    return versions


def read_models(root: Path) -> dict[str, str]:
    """
    从 scripts/download_models.py 的 MODELS_TO_DOWNLOAD 读出模型文件名和 SHA-256。

    参数:
    root (Path): 仓库根目录

    返回:
    dict[str, str]: 文件名 → SHA-256

    异常:
    ValueError: 找不到清单，或某个模型没有校验值

    Read the model file names and SHA-256 values from MODELS_TO_DOWNLOAD (parsed, not imported:
    the release job installs no dependencies).
    """

    tree = ast.parse((root / "scripts" / "download_models.py").read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "MODELS_TO_DOWNLOAD":
            models = {m["filename"]: m.get("sha256") for m in ast.literal_eval(node.value)}
            break
    else:
        raise ValueError("MODELS_TO_DOWNLOAD not found in scripts/download_models.py")
    missing = [name for name, sha in models.items() if not sha]
    if missing or not models:
        raise ValueError(f"models without sha256: {missing}")
    return models


def update_asset_names(tag: str) -> tuple[str, str]:
    """
    轻量更新包的文件名 / Update package file names.

    参数 / Parameters:
    tag (str): Release tag

    返回 / Return:
    tuple[str, str]: (Mac 安装包, Windows 安装器 / installer)
    """

    return f"SuperPicky_{tag}_Update_Mac_arm64.pkg", f"SuperPicky_{tag}_Update_Windows_x64.exe"


def viewer_asset_names(tag: str) -> tuple[str, str]:
    """
    摄影版安装包的文件名 / Viewer edition file names.

    参数 / Parameters:
    tag (str): Release tag

    返回 / Return:
    tuple[str, str]: (Mac dmg, Windows 安装器 / installer)
    """

    return f"SuperPicky_{tag}_Photo_Mac_arm64.dmg", f"SuperPicky_{tag}_Photo_Windows_x64_setup.exe"


def site_entry(tag: str, repo: str, path: Path) -> dict:
    """
    官网清单里一个安装包的内容 / One package in the site manifest.

    参数 / Parameters:
    tag (str): Release tag
    repo (str): owner/name
    path (Path): 安装包 / Package file

    返回 / Return:
    dict: 文件名、下载地址、校验值、大小 / File name, URL, checksum and size
    """

    return {
        "filename": path.name,
        "url": f"https://github.com/{repo}/releases/download/{tag}/{path.name}",
        "sha256": sha256_of(path),
        "size": path.stat().st_size,
    }


def site_update_packages(tag: str, repo: str, mac: Path, exe: Path, models: dict[str, str]) -> dict:
    """
    官网 downloads_github.json 里 `latest.update_packages` 的内容；客户端用 `models` 判断本机
    模型能否直接沿用（app/src-tauri/src/update_check.rs 的 offered_package）。

    参数:
    tag (str): Release tag
    repo (str): owner/name
    mac (Path): Mac 轻量包
    exe (Path): Windows 轻量包
    models (dict[str, str]): 文件名 → SHA-256

    返回:
    dict: 可直接写成 JSON 的内容

    The `latest.update_packages` value for the site manifest. Clients compare `models` with
    their local files to decide whether the light package can be used.
    """

    def entry(path: Path) -> dict:
        return {**site_entry(tag, repo, path), "models": models}

    return {"update_packages": {"macos_arm64": entry(mac), "windows_x64": entry(exe)}}


def version_mismatches(tag: str, versions: dict[str, str]) -> list[str]:
    """
    列出与 tag 不一致的版本号。

    参数:
    tag (str): Release tag，如 v5.0.0-rc1
    versions (dict[str, str]): read_versions 的结果

    返回:
    list[str]: 每条不一致的说明；空列表表示全部一致

    List the version fields that do not match the tag.

    Parameters:
    tag (str): Release tag, e.g. v5.0.0-rc1
    versions (dict[str, str]): Result of read_versions

    Return:
    list[str]: One line per mismatch; empty when all match
    """

    want = tag[1:] if tag.startswith("v") else tag
    problems = [f"{name}: {got!r} != {want!r}" for name, got in versions.items() if got != want]
    if not re.fullmatch(r"v5\.\d+\.\d+(-rc\d+)?", tag):
        problems.insert(0, f"tag {tag!r} is not v5.X.Y or v5.X.Y-rcN")
    return problems


def is_prerelease(tag: str) -> bool:
    """
    带 -rc 等后缀的 tag 视为预发布 / A tag with a suffix such as -rc1 is a prerelease.

    参数 / Parameters:
    tag (str): Release tag

    返回 / Return:
    bool: 是否预发布 / Whether it is a prerelease
    """

    return "-" in tag


def sha256_of(path: Path) -> str:
    """
    计算文件 SHA-256 / SHA-256 of a file.

    参数 / Parameters:
    path (Path): 文件路径 / File path

    返回 / Return:
    str: 十六进制摘要 / Hex digest
    """

    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def display_size(size: int) -> str:
    """
    给人看的大小（十进制，与 GitHub 页面一致）/ Human size, decimal like GitHub.

    参数 / Parameters:
    size (int): 字节数 / Bytes

    返回 / Return:
    str: 如 "771 MB" / e.g. "771 MB"
    """

    if size >= 10**9:
        return f"{size / 10**9:.2f} GB"
    return f"{size / 10**6:.0f} MB"


def single(directory: Path, pattern: str) -> Path:
    """
    在目录里找唯一一个匹配的文件。

    参数:
    directory (Path): 目录
    pattern (str): glob

    返回:
    Path: 匹配到的文件

    异常:
    FileNotFoundError: 没有或多于一个匹配

    Find exactly one file matching the pattern.

    Raises:
    FileNotFoundError: Zero or several matches
    """

    found = sorted(directory.rglob(pattern))
    if len(found) != 1:
        raise FileNotFoundError(f"{directory}: expected one {pattern}, found {[p.name for p in found]}")
    return found[0]


def asset_names(tag: str) -> tuple[str, str]:
    """
    完整安装包的文件名；`Full` 与轻量更新包的 `Update` 相对，让下载的人一眼分清。
    Full installer file names; `Full` contrasts with `Update` on the light packages.

    参数 / Parameters:
    tag (str): Release tag

    返回 / Return:
    tuple[str, str]: (Mac 安装包, Windows 安装器 / installer)
    """

    return f"SuperPicky_{tag}_Full_Mac_arm64.pkg", f"SuperPicky_{tag}_Full_Windows_x64_setup.exe"


def short_notes_path(tag: str, directory: Path) -> Path:
    """
    某个 tag 的简短说明文件；RC 与正式版共用一份（v5.1.0-rc2 → 5.1.0.md）。
    The short notes file for a tag; RCs share the final version's file.

    参数 / Parameters:
    tag (str): Release tag
    directory (Path): 简短说明目录 / Short notes directory

    返回 / Return:
    Path: 文件路径，不保证存在 / File path, which may not exist
    """

    return directory / f"{tag.removeprefix('v').split('-')[0]}.md"


def release_notes(tag: str, repo: str, directory: Path, fallback: Path) -> str:
    """
    发布页的说明文字：有简短说明就用它并附完整说明的链接，否则用 ChangeLog 截出的全文并警告。

    参数:
    tag (str): Release tag
    repo (str): owner/name
    directory (Path): 简短说明目录
    fallback (Path): 从 ChangeLog.md 截出的说明

    返回:
    str: Markdown，末尾不带换行

    Notes for the release page: the short notes plus a link to the full list, or the text
    cut from ChangeLog.md with a warning when there are no short notes.

    Return:
    str: Markdown without a trailing newline
    """

    short = short_notes_path(tag, directory)
    if not short.is_file():
        print(f"::warning::{short.name} not found in {directory}; using the full ChangeLog text")
        return fallback.read_text(encoding="utf-8").rstrip("\n")
    link = f"https://github.com/{repo}/blob/{tag}/ChangeLog.md"
    text = short.read_text(encoding="utf-8").rstrip("\n")
    return f"{text}\n\n---\n\n[Full change list / 完整更新说明]({link})"


def render_downloads(tag: str, repo: str, files: list[tuple[str, str, int]], has_updates: bool,
                     viewer: list[tuple[str, str, int]] | None = None) -> str:
    """
    生成「Download / 下载」表格（GitHub 直链 + 大陆加速）和 Full / Update 的区别。

    参数:
    tag (str): Release tag
    repo (str): owner/name
    files (list[tuple[str, str, int]]): (平台说明, 文件名, 字节数)
    has_updates (bool): 附件里是否有轻量更新包
    viewer (list | None): 摄影版安装包，格式同 files / Viewer packages, same shape as files

    返回:
    str: Markdown，以换行结尾

    Build the "Download" table (GitHub link + faster link for China) and explain Full / Update.

    Return:
    str: Markdown, newline-terminated
    """

    base = f"https://github.com/{repo}/releases/download/{tag}"
    lines = [
        "## Download / 下载",
        "",
        "**New install or coming from 4.x: get the Full version. / 新安装，或从 4.x 升级：请下载完整版（Full）。**",
        "",
        "| | GitHub | Faster in China / 大陆加速 |",
        "|---|---|---|",
    ]
    for label, name, size in files:
        url = f"{base}/{name}"
        lines.append(f"| {label} | [Full / 完整版 · {display_size(size)}]({url}) | [Faster in China / 大陆加速]({MIRROR_PREFIX}{url}) |")
    for label, name, size in viewer or []:
        url = f"{base}/{name}"
        lines.append(f"| {label} | [Photo / 摄影版 · {display_size(size)}]({url}) | [Faster in China / 大陆加速]({MIRROR_PREFIX}{url}) |")
    lines += ["", "- **`Full` / 完整版**: includes the AI models. / 包含 AI 模型，可以直接使用。"]
    if has_updates:
        lines.append(
            "- **`Update` / 更新版**: no AI models; used by the in-app update, so you don't need to download it "
            "yourself. / 不含 AI 模型，供应用内更新使用，不用自己下载。"
        )
    if viewer:
        lines.append(
            "- **`Photo` / 摄影版**: just a fast photo viewer, without bird culling or AI models; it can be "
            "installed next to the full version. / 只看图，不含选鸟和 AI 模型，可以和完整版同时安装。"
        )
    lines.append("- Intel Macs are not supported; please stay on 4.6. / 不支持 Intel Mac，请继续使用 4.6。")
    return "\n".join(lines) + "\n"


def cmd_check_version(args: argparse.Namespace) -> int:
    """
    check-version 子命令：不一致时打印每一处并返回 1 / Print each mismatch and return 1.
    """

    problems = version_mismatches(args.tag, read_versions(Path(args.root)))
    for p in problems:
        print(f"::error::version mismatch: {p}")
    if problems:
        return 1
    print(f"version ok: {args.tag} (prerelease={str(is_prerelease(args.tag)).lower()})")
    if args.github_output:
        with open(args.github_output, "a", encoding="utf-8") as f:
            f.write(f"prerelease={str(is_prerelease(args.tag)).lower()}\n")
    return 0


def cmd_prepare(args: argparse.Namespace) -> int:
    """
    prepare 子命令：复制并改名两个安装包、写 SHA256SUMS.txt、生成发布页正文。
    The prepare subcommand: copy + rename both installers, write SHA256SUMS.txt and the release page.
    """

    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    pkg_name, exe_name = asset_names(args.tag)
    pkg = out / pkg_name
    exe = out / exe_name
    shutil.copy2(single(Path(args.mac_dir), "*.pkg"), pkg)
    shutil.copy2(single(Path(args.win_dir), "*-setup.exe"), exe)
    packages = [pkg, exe]
    site: dict = {}
    if args.mac_update_dir and args.win_update_dir:
        up_pkg, up_exe = (out / name for name in update_asset_names(args.tag))
        shutil.copy2(single(Path(args.mac_update_dir), "*.pkg"), up_pkg)
        shutil.copy2(single(Path(args.win_update_dir), "*-setup.exe"), up_exe)
        packages += [up_pkg, up_exe]
        site.update(site_update_packages(args.tag, args.repo, up_pkg, up_exe, read_models(REPO_ROOT)))
    viewer: list[tuple[str, str, int]] = []
    if args.mac_viewer_dir and args.win_viewer_dir:
        v_dmg, v_exe = (out / name for name in viewer_asset_names(args.tag))
        shutil.copy2(single(Path(args.mac_viewer_dir), "*.dmg"), v_dmg)
        shutil.copy2(single(Path(args.win_viewer_dir), "*-setup.exe"), v_exe)
        packages += [v_dmg, v_exe]
        site["viewer_packages"] = {
            "macos_arm64": site_entry(args.tag, args.repo, v_dmg),
            "windows_x64": site_entry(args.tag, args.repo, v_exe),
        }
        viewer = [
            ("**Mac** · Apple silicon", v_dmg.name, v_dmg.stat().st_size),
            ("**Windows** · 10/11 64-bit", v_exe.name, v_exe.stat().st_size),
        ]
    if site:
        (out / "update_packages.json").write_text(
            json.dumps(site, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    sums = "".join(f"{sha256_of(p)}  {p.name}\n" for p in packages)
    (out / "SHA256SUMS.txt").write_text(sums, encoding="utf-8", newline="\n")

    notes = release_notes(args.tag, args.repo, Path(args.short_notes_dir), Path(args.notes_in))
    section = render_downloads(
        args.tag,
        args.repo,
        [
            ("**Mac** · Apple silicon, macOS 15+", pkg.name, pkg.stat().st_size),
            ("**Windows** · 10/11 64-bit", exe.name, exe.stat().st_size),
        ],
        has_updates="update_packages" in site,
        viewer=viewer,
    )
    Path(args.notes_out).write_text(f"{section}\n---\n\n{notes}\n", encoding="utf-8", newline="\n")
    print(sums, end="")
    return 0


def build_parser() -> argparse.ArgumentParser:
    """
    命令行解析器 / Command-line parser.
    """

    parser = argparse.ArgumentParser(description="SuperPicky 5.0 release helper")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("check-version", help="tag 与四处版本号一致 / tag matches all version fields")
    p.add_argument("--tag", required=True)
    p.add_argument("--root", default=str(REPO_ROOT))
    p.add_argument("--github-output")
    p.set_defaults(func=cmd_check_version)

    p = sub.add_parser("prepare", help="整理 Release 附件与说明 / assemble assets and notes")
    p.add_argument("--tag", required=True)
    p.add_argument("--repo", required=True)
    p.add_argument("--mac-dir", required=True)
    p.add_argument("--win-dir", required=True)
    p.add_argument("--mac-update-dir", help="Mac 轻量更新包目录 / mac update package dir")
    p.add_argument("--win-update-dir", help="Windows 轻量更新包目录 / Windows update package dir")
    p.add_argument("--mac-viewer-dir", help="Mac 摄影版目录 / mac viewer dir")
    p.add_argument("--win-viewer-dir", help="Windows 摄影版目录 / Windows viewer dir")
    p.add_argument("--out-dir", required=True)
    p.add_argument("--notes-in", required=True, help="ChangeLog 截出的说明，备用 / ChangeLog text, the fallback")
    p.add_argument("--short-notes-dir", default=str(SHORT_NOTES_DIR), help="简短说明目录 / short notes dir")
    p.add_argument("--notes-out", required=True)
    p.set_defaults(func=cmd_prepare)
    return parser


def main(argv: list[str] | None = None) -> int:
    """
    入口 / Entry point.
    """

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    args = build_parser().parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())
