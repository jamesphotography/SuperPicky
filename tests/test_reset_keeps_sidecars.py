# -*- coding: utf-8 -*-
"""
重置不能删掉别的软件写在 .xmp 里的东西（Lightroom 修图参数、用户填的地点等），
也不能把已经搬回来的文件报成「未找到」。

A reset must not delete what other apps keep in an .xmp (Lightroom develop
settings, a place the user typed in), nor report restored files as missing.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

_HEAD = ("<?xpacket begin='' id='W5M0MpCehiHzreSzNTczkc9d'?>\n"
         "<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>"
         "<rdf:Description rdf:about='' xmlns:xmp='http://ns.adobe.com/xap/1.0/' "
         "xmlns:xmpDM='http://ns.adobe.com/xmp/1.0/DynamicMedia/' xmlns:dc='http://purl.org/dc/elements/1.1/' "
         "xmlns:photoshop='http://ns.adobe.com/photoshop/1.0/' xmlns:tiff='http://ns.adobe.com/tiff/1.0/' "
         "xmlns:Iptc4xmpExt='http://iptc.org/std/Iptc4xmpExt/2008-02-29/' "
         "xmlns:crs='http://ns.adobe.com/camera-raw-settings/1.0/' ")
_TAIL = "</rdf:Description></rdf:RDF></x:xmpmeta>\n<?xpacket end='w'?>"
#: SuperPicky 自己写的那些字段 / the fields SuperPicky writes itself
_OURS = "xmp:Rating='3' xmp:Label='绿色' xmpDM:pick='1' xmpDM:good='True' photoshop:City='648.98' " \
        "photoshop:State='06.19' photoshop:Country='BEST' Iptc4xmpExt:AddlModelInfo='54.90' "
_TITLE = ("<dc:title><rdf:Alt><rdf:li xml:lang='x-default'>黑头鸻</rdf:li></rdf:Alt></dc:title>"
          "<dc:subject><rdf:Bag><rdf:li>{kw}</rdf:li></rdf:Bag></dc:subject>")


def _xmp(attrs: str, body: str = "") -> str:
    return _HEAD + attrs + ">" + body + _TAIL


def _reset(root: Path) -> list[str]:
    from core.directory_reset import reset_single_directory
    from tools.i18n import get_i18n
    logs: list[str] = []
    assert reset_single_directory(str(root), get_i18n(), logs.append)["success"]
    return logs


def _tags(path: Path) -> dict:
    from tools.exiftool_manager import get_exiftool_manager
    return get_exiftool_manager().read_metadata(str(path), ["-G1", "-XMP:all"]) or {}


@pytest.fixture
def photo(tmp_path: Path):
    """放一张 RAW 和它的边车 / put a RAW and its sidecar in the folder."""
    def make(name: str, xmp: str) -> Path:
        (tmp_path / f"{name}.CR3").write_bytes(b"raw")
        side = tmp_path / f"{name}.xmp"
        side.write_text(xmp, encoding="utf-8")
        return side
    return make


def test_lightroom_edits_survive_and_our_marks_go(tmp_path: Path, photo) -> None:
    side = photo("A", _xmp(_OURS + "crs:Exposure2012='+0.50' crs:HasSettings='True'", _TITLE.format(kw="黑头鸻")))
    _reset(tmp_path)
    assert side.exists(), "Lightroom 的修图记录被删掉了"
    tags = _tags(side)
    assert float(tags["XMP-crs:Exposure2012"]) == 0.5
    for gone in ("XMP-xmp:Rating", "XMP-xmp:Label", "XMP-xmpDM:Pick", "XMP-xmpDM:Good", "XMP-dc:Title",
                 "XMP-photoshop:City", "XMP-photoshop:State", "XMP-photoshop:Country",
                 "XMP-iptcExt:AdditionalModelInformation"):
        assert gone not in tags, gone


def test_sidecar_written_only_by_us_is_deleted(tmp_path: Path, photo) -> None:
    side = photo("B", _xmp(_OURS, _TITLE.format(kw="黑头鸻")))
    _reset(tmp_path)
    assert not side.exists()


@pytest.mark.parametrize("extra", [
    _xmp("xmp:Rating='2' photoshop:City='悉尼' photoshop:Country='澳大利亚'"),
    _xmp("xmp:Rating='2'", _TITLE.format(kw="我的关键字")),
    _xmp("xmp:Rating='2' tiff:Orientation='6'"),
], ids=["place", "keyword", "rotation"])
def test_what_the_user_added_survives(tmp_path: Path, photo, extra: str) -> None:
    side = photo("C", extra)
    _reset(tmp_path)
    assert side.exists()
    tags = _tags(side)
    assert "XMP-xmp:Rating" not in tags
    assert {"悉尼", "我的关键字", "6", "Rotate 90 CW"} & {str(v) for v in tags.values()}


def test_many_large_sidecars_are_all_handled(tmp_path: Path, photo) -> None:
    """
    读取结果超过 8 KB 时，exiftool 的「N image files read」会插进 JSON 中间。
    Past 8 KB of output exiftool's "N image files read" line lands inside the JSON.
    """
    long_text = "修图" * 1500
    kept = [photo(f"L{i}", _xmp(_OURS + f"crs:Look='{long_text}'")) for i in range(4)]
    ours = [photo(f"S{i}", _xmp(_OURS)) for i in range(3)]
    _reset(tmp_path)
    assert all("XMP-xmp:Rating" not in _tags(p) for p in kept)
    assert not [p.name for p in ours if p.exists()]


@pytest.mark.parametrize("noise", ["    4 image files read\n", "    1 image files read\n    1 files could not be read\n"])
def test_summary_lines_inside_the_json_are_ignored(noise: str) -> None:
    from tools.exiftool_manager import parse_exiftool_json
    whole = json.dumps([{"SourceFile": "a.xmp", "T": "修图参数"}], ensure_ascii=False, indent=1).encode("utf-8")
    for cut in range(len(whole)):
        assert parse_exiftool_json(whole[:cut] + noise.encode() + whole[cut:]) == [{"SourceFile": "a.xmp", "T": "修图参数"}]


def test_unreadable_sidecar_is_left_alone(tmp_path: Path, photo) -> None:
    side = photo("D", "this is not xml <<<")
    _reset(tmp_path)
    assert side.read_text(encoding="utf-8") == "this is not xml <<<"


def test_sidecars_in_the_users_own_subfolders_are_left_alone(tmp_path: Path) -> None:
    """重置只管这个文件夹，用户自己建的子文件夹不动 / a reset covers this folder only."""
    side = tmp_path / "挑好的" / "E.xmp"
    side.parent.mkdir()
    side.write_text(_xmp(_OURS), encoding="utf-8")
    _reset(tmp_path)
    assert side.exists()


def test_a_locked_species_keeps_its_title(tmp_path: Path, photo) -> None:
    from tools.exiftool_manager import get_exiftool_manager
    side = photo("F", _xmp(_OURS, _TITLE.format(kw="黑头鸻")))
    get_exiftool_manager().reset_sidecars([str(side)], locked=[str(side)])
    tags = _tags(side)
    assert tags["XMP-dc:Title"] == "黑头鸻" and "XMP-xmp:Rating" not in tags


def _organized(root: Path, rel: str, manifest: list[tuple[str, str]]) -> None:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x")
    (root / ".superpicky_manifest.json").write_text(json.dumps(
        {"files": [{"filename": n, "folder": f} for n, f in manifest]}), encoding="utf-8")


def _not_found_line(count: int) -> str:
    from tools.i18n import get_i18n
    return get_i18n().t("logs.restore_not_found", count=count)


@pytest.mark.parametrize("rel,folder", [
    ("3星_优选/黑头鸻/A.NEF", "3星_优选/黑头鸻"),        # 上一步已摊平 / flattened by the step before
    ("黑头鸻/2星_良好/burst_001/A.NEF", "黑头鸻/2星_良好"),  # 连拍子文件夹 / a burst folder
    ("黑头鸻/2星_良好/A.NEF", "黑头鸻/3星_优选"),         # 清单里的位置过期了 / stale manifest folder
])
def test_a_restored_photo_is_not_reported_missing(tmp_path: Path, rel: str, folder: str) -> None:
    _organized(tmp_path, rel, [("A.NEF", folder)])
    logs = _reset(tmp_path)
    assert (tmp_path / "A.NEF").exists()
    assert _not_found_line(1) not in logs


def test_a_photo_that_is_really_gone_is_reported(tmp_path: Path) -> None:
    _organized(tmp_path, "3星_优选/A.NEF", [("A.NEF", "3星_优选"), ("GONE.NEF", "3星_优选")])
    assert _not_found_line(1) in _reset(tmp_path)
