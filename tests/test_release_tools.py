# -*- coding: utf-8 -*-
"""
5.0 发布辅助脚本 app/scripts/release_tools.py 的回归测试。
Regression tests for the 5.0 release helper app/scripts/release_tools.py.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location("release_tools", REPO_ROOT / "app" / "scripts" / "release_tools.py")
rt = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(rt)


def _fake_repo(root: Path, versions: dict[str, str]) -> None:
    """
    造一个只含四个版本文件的假仓库 / Make a fake repo with only the four version files.
    """

    (root / "app" / "src-tauri").mkdir(parents=True)
    (root / "constants.py").write_text(f'APP_VERSION = "{versions["constants.py"]}"\n', encoding="utf-8")
    for name in ("tauri.conf.json", "package.json", "engine.lock.json"):
        path = root / rt.VERSION_SOURCES[name]
        path.write_text(json.dumps({"version": versions[name]}), encoding="utf-8")


def test_repo_versions_are_consistent_with_each_other() -> None:
    """仓库当前四处版本号必须相同 / The repo's four version fields agree."""
    versions = rt.read_versions(REPO_ROOT)
    assert len(set(versions.values())) == 1, versions


def test_mismatch_is_reported_per_file(tmp_path: Path) -> None:
    """有一处没改就逐个报出来 / A stale field is named."""
    vs = dict.fromkeys(rt.VERSION_SOURCES, "5.0.0-rc1")
    vs["engine.lock.json"] = "5.0.0-rc0"
    _fake_repo(tmp_path, vs)
    problems = rt.version_mismatches("v5.0.0-rc1", rt.read_versions(tmp_path))
    assert problems == ["engine.lock.json: '5.0.0-rc0' != '5.0.0-rc1'"]


def test_all_matching_passes(tmp_path: Path) -> None:
    """全部一致时无问题 / All matching: no problems."""
    _fake_repo(tmp_path, dict.fromkeys(rt.VERSION_SOURCES, "5.0.0"))
    assert rt.version_mismatches("v5.0.0", rt.read_versions(tmp_path)) == []


def test_non_v5_tag_is_refused() -> None:
    """4.x 或乱写的 tag 不能走 5.0 发布 / 4.x or malformed tags are refused."""
    vs = dict.fromkeys(rt.VERSION_SOURCES, "4.7.0")
    assert rt.version_mismatches("v4.7.0", vs)
    vs = dict.fromkeys(rt.VERSION_SOURCES, "5.0.0-RC1")
    assert rt.version_mismatches("v5.0.0-RC1", vs)


def test_prerelease_flag() -> None:
    """RC 是预发布，正式版不是 / RC is a prerelease, final is not."""
    assert rt.is_prerelease("v5.0.0-rc1")
    assert not rt.is_prerelease("v5.0.0")


def test_prepare_renames_hashes_and_lists_downloads(tmp_path: Path) -> None:
    """改名、合并校验值、下载清单带直链和镜像 / Rename, sums, links and mirror."""
    mac = tmp_path / "mac" / "superpicky-app-mac-x"
    win = tmp_path / "win" / "superpicky-app-windows-x"
    mac.mkdir(parents=True)
    win.mkdir(parents=True)
    (mac / "SuperPicky_v5.0.0-rc1_arm64_abc1234.pkg").write_bytes(b"pkg")
    (mac / "SHA256SUMS.txt").write_text("old\n", encoding="utf-8")
    (win / "SuperPicky_5.0.0-rc1_x64-setup.exe").write_bytes(b"exe")
    notes = tmp_path / "notes.md"
    notes.write_text("# SuperPicky 5.0.0\n\n中文说明\n", encoding="utf-8")
    out = tmp_path / "out"
    body = tmp_path / "body.md"
    rc = rt.main([
        "prepare", "--tag", "v5.0.0-rc1", "--repo", "o/r",
        "--mac-dir", str(tmp_path / "mac"), "--win-dir", str(tmp_path / "win"),
        "--out-dir", str(out), "--notes-in", str(notes), "--notes-out", str(body),
        "--short-notes-dir", str(tmp_path / "short"),
    ])
    assert rc == 0
    names = sorted(p.name for p in out.iterdir())
    assert names == [
        "SHA256SUMS.txt",
        "SuperPicky_v5.0.0-rc1_Full_Mac_arm64.pkg",
        "SuperPicky_v5.0.0-rc1_Full_Windows_x64_setup.exe",
    ]
    sums = (out / "SHA256SUMS.txt").read_text(encoding="utf-8")
    assert sums.count("\n") == 2 and "_setup.exe" in sums
    text = body.read_text(encoding="utf-8")
    assert text.startswith("## Download / 下载\n") and "# SuperPicky 5.0.0\n\n中文说明" in text
    url = "https://github.com/o/r/releases/download/v5.0.0-rc1/SuperPicky_v5.0.0-rc1_Full_Mac_arm64.pkg"
    assert f"({url})" in text and f"(https://gh-proxy.com/{url})" in text
    assert "Intel Mac" in text


def test_repo_models_are_the_ones_the_engine_needs() -> None:
    """轻量包声明的模型必须就是引擎要用的那几个，且都有校验值 / Declared models match the engine's."""
    from core.model_paths import CORE_ONNX_MODELS

    models = rt.read_models(REPO_ROOT)
    assert set(models) == set(CORE_ONNX_MODELS)
    assert all(len(v) == 64 for v in models.values())


def test_prepare_adds_update_packages_and_site_manifest(tmp_path: Path) -> None:
    """轻量包改名、进校验表，并生成可直接贴进官网清单的 JSON / Update packages and the site manifest."""
    for name, file in (("mac", "a_arm64.pkg"), ("macu", "a_arm64.pkg"),
                       ("win", "a_x64-setup.exe"), ("winu", "a_x64-setup.exe")):
        (tmp_path / name).mkdir()
        (tmp_path / name / file).write_bytes(name.encode())
    notes = tmp_path / "notes.md"
    notes.write_text("说明\n", encoding="utf-8")
    out = tmp_path / "out"
    body = tmp_path / "body.md"
    assert rt.main([
        "prepare", "--tag", "v5.0.0-rc2", "--repo", "o/r",
        "--mac-dir", str(tmp_path / "mac"), "--win-dir", str(tmp_path / "win"),
        "--mac-update-dir", str(tmp_path / "macu"), "--win-update-dir", str(tmp_path / "winu"),
        "--out-dir", str(out), "--notes-in", str(notes), "--notes-out", str(body),
        "--short-notes-dir", str(tmp_path / "short"),
    ]) == 0
    pkg, exe = "SuperPicky_v5.0.0-rc2_Update_Mac_arm64.pkg", "SuperPicky_v5.0.0-rc2_Update_Windows_x64.exe"
    assert (out / pkg).read_bytes() == b"macu" and (out / exe).read_bytes() == b"winu"
    sums = (out / "SHA256SUMS.txt").read_text(encoding="utf-8")
    assert pkg in sums and exe in sums and sums.count("\n") == 4
    packages = json.loads((out / "update_packages.json").read_text(encoding="utf-8"))["update_packages"]
    assert set(packages) == {"macos_arm64", "windows_x64"}
    entry = packages["macos_arm64"]
    assert entry["filename"] == pkg and entry["size"] == 4
    assert entry["url"] == f"https://github.com/o/r/releases/download/v5.0.0-rc2/{pkg}"
    assert entry["sha256"] == rt.sha256_of(out / pkg)
    assert entry["models"] == rt.read_models(REPO_ROOT)
    text = body.read_text(encoding="utf-8")
    assert f"/{pkg})" not in text and "`Update`" in text


def test_short_notes_win_over_changelog(tmp_path: Path) -> None:
    """有简短说明就用它并附完整说明链接，RC 与正式版共用一份 / Short notes win and link the full list."""
    fallback = tmp_path / "notes.md"
    fallback.write_text("很长的说明\n", encoding="utf-8")
    (tmp_path / "5.1.0.md").write_text("简短说明\n", encoding="utf-8")
    for tag in ("v5.1.0", "v5.1.0-rc2"):
        text = rt.release_notes(tag, "o/r", tmp_path, fallback)
        assert text.startswith("简短说明") and "很长的说明" not in text
        assert f"https://github.com/o/r/blob/{tag}/ChangeLog.md" in text


def test_missing_short_notes_falls_back_with_warning(tmp_path: Path, capsys) -> None:
    """没写简短说明时退回 ChangeLog 并给出警告 / Missing short notes: ChangeLog text plus a warning."""
    fallback = tmp_path / "notes.md"
    fallback.write_text("很长的说明\n", encoding="utf-8")
    assert rt.release_notes("v5.1.0", "o/r", tmp_path, fallback) == "很长的说明"
    assert "::warning::" in capsys.readouterr().out


def test_current_version_has_bilingual_short_notes() -> None:
    """当前版本的简短说明已写好，且中英文都有 / The current version has short notes in both languages."""
    version = rt.read_versions(REPO_ROOT)["constants.py"]
    text = rt.short_notes_path(f"v{version}", REPO_ROOT / "docs" / "release-notes").read_text(encoding="utf-8")
    # 修复版的中文标题写「更新内容」/ Patch releases use 更新内容 as the Chinese heading
    assert "What's new" in text and ("新功能" in text or "更新内容" in text)


def test_prepare_adds_the_viewer_edition(tmp_path: Path) -> None:
    """纯净版进同一个发布页和同一份清单，单独一段、不带模型 / The viewer joins the page and manifest, without models."""
    for name, file in (("mac", "a_arm64.pkg"), ("win", "a_x64-setup.exe"),
                       ("macv", "v_arm64.dmg"), ("winv", "v_x64-setup.exe")):
        (tmp_path / name).mkdir()
        (tmp_path / name / file).write_bytes(name.encode())
    notes = tmp_path / "notes.md"
    notes.write_text("说明\n", encoding="utf-8")
    out, body = tmp_path / "out", tmp_path / "body.md"
    assert rt.main([
        "prepare", "--tag", "v5.1.0", "--repo", "o/r",
        "--mac-dir", str(tmp_path / "mac"), "--win-dir", str(tmp_path / "win"),
        "--mac-viewer-dir", str(tmp_path / "macv"), "--win-viewer-dir", str(tmp_path / "winv"),
        "--out-dir", str(out), "--notes-in", str(notes), "--notes-out", str(body),
        "--short-notes-dir", str(tmp_path / "short"),
    ]) == 0
    dmg, exe = "SuperPicky_v5.1.0_Viewer_Mac_arm64.dmg", "SuperPicky_v5.1.0_Viewer_Windows_x64_setup.exe"
    assert (out / dmg).read_bytes() == b"macv" and (out / exe).read_bytes() == b"winv"
    sums = (out / "SHA256SUMS.txt").read_text(encoding="utf-8")
    assert dmg in sums and exe in sums and sums.count("\n") == 4
    site = json.loads((out / "update_packages.json").read_text(encoding="utf-8"))
    assert set(site) == {"viewer_packages"}
    entry = site["viewer_packages"]["macos_arm64"]
    assert entry["sha256"] == rt.sha256_of(out / dmg) and "models" not in entry
    text = body.read_text(encoding="utf-8")
    assert f"/{dmg})" in text and f"/{exe})" in text and "纯净版" in text and "`Update`" not in text
