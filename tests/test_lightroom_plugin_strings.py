# -*- coding: utf-8 -*-
"""
Lightroom 插件的翻译与菜单：语言文件名、键是否齐全、有没有重新定义 LOC。

Lightroom plug-in translations and menus: file names, complete keys, LOC not redefined.
"""
import re
from pathlib import Path

PLUGIN = Path(__file__).resolve().parent.parent / "SuperBirdIDPlugin.lrplugin"
LANGS = ("en", "zh_cn", "zh_tw")


def _table(lang: str) -> dict[str, str]:
    """读一份语言文件 / Read one language file; keys map to their text."""
    text = (PLUGIN / f"TranslatedStrings_{lang}.txt").read_text(encoding="utf-8")
    rows = [re.fullmatch(r'"(\$\$\$/[^=]+)=(.*)"', line) for line in text.splitlines()]
    assert all(rows)
    return {m[1]: m[2] for m in rows if m}


def test_language_file_names_are_lower_case() -> None:
    """Lightroom 按小写语言代码找文件 / Lightroom looks files up by lower-case language code."""
    names = sorted(p.name for p in PLUGIN.glob("TranslatedStrings_*"))
    assert names == [f"TranslatedStrings_{lang}.txt" for lang in LANGS]


def test_every_text_is_translated() -> None:
    """代码里用到的文字三种语言都有，占位符一致 / Every text exists in all languages."""
    code = "\n".join(p.read_text(encoding="utf-8") for p in PLUGIN.glob("*.lua"))
    used = set(re.findall(r'LOC\s*\(?\s*"(\$\$\$/[^=]+)=', code))
    tables = {lang: _table(lang) for lang in LANGS}
    for lang, table in tables.items():
        assert set(table) == used, lang
        for key, text in table.items():
            assert sorted(re.findall(r"\^\d", text)) == sorted(re.findall(r"\^\d", tables["en"][key])), (lang, key)


def test_loc_is_not_redefined() -> None:
    """自造的 LOC 曾让弹窗永远是英文 / A home-made LOC once kept every dialog in English."""
    for path in PLUGIN.glob("*.lua"):
        assert not re.search(r"local LOC\b|LrL10n|function LOC\b", path.read_text(encoding="utf-8")), path.name


def test_menu_item_is_in_library_and_file_menus() -> None:
    """「图库」与「文件」菜单都有识鸟入口 / The item is in both the Library and File menus."""
    info = (PLUGIN / "Info.lua").read_text(encoding="utf-8")
    assert "LrLibraryMenuItems" in info and "LrExportMenuItems" in info
