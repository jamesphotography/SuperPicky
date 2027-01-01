# -*- coding: utf-8 -*-
"""
人工确认鸟种锁定（core/species_locks.py）与重置保护的回归测试。
Regression tests for user-confirmed species locks and reset preservation.
"""

from pathlib import Path
from unittest.mock import MagicMock, patch

from core.directory_reset import reset_single_directory
from core.species_locks import (
    SPECIES_LOCKS_FILENAME,
    clear_species_locks,
    load_species_locks,
    lookup_species_lock,
    normalize_stem,
    record_species_locks,
)


def test_species_locks_roundtrip_and_utf8(tmp_path: Path) -> None:
    """测试中文鸟名锁定写入、大小写无关 stem 查找以及清除。"""
    count = record_species_locks(
        str(tmp_path),
        ["DSC0001.NEF", "sub/DSC0002.JPG", "dsc0001.jpg"],
        cn="白腹海雕",
        en="White-bellied Sea Eagle",
        latin="Icthyophaga leucogaster",
    )
    assert count == 2
    assert (tmp_path / SPECIES_LOCKS_FILENAME).is_file()

    locks = load_species_locks(str(tmp_path))
    assert normalize_stem("DSC0001.NEF") in locks
    hit = lookup_species_lock(locks, "DSC0001.xmp")
    assert hit is not None
    assert hit["cn"] == "白腹海雕"
    assert hit["en"] == "White-bellied Sea Eagle"
    assert hit["latin"] == "Icthyophaga leucogaster"

    assert clear_species_locks(str(tmp_path)) is True
    assert not (tmp_path / SPECIES_LOCKS_FILENAME).exists()
    assert load_species_locks(str(tmp_path)) == {}


def test_reset_preserves_locked_species_unless_explicitly_cleared(tmp_path: Path) -> None:
    """常规重置保留 .superpicky_locks.json 并向 reset() 传递 locked_stems；勾选清除时删除锁定。"""
    record_species_locks(
        str(tmp_path),
        ["IMG_1001.CR3", "IMG_1002.CR3"],
        cn="笑翠鸟",
        en="Laughing Kookaburra",
        latin="Dacelo novaeguineae",
    )
    i18n = MagicMock()
    i18n.t.side_effect = lambda key, **kw: key
    exif_mgr = MagicMock()
    exif_mgr.restore_files_from_manifest.return_value = {"restored": 0}

    with patch("tools.find_bird_util.reset", return_value=True) as mock_reset:
        res = reset_single_directory(
            str(tmp_path),
            i18n,
            lambda _m: None,
            exiftool_mgr=exif_mgr,
            clear_species_locks=False,
        )
        assert res["success"] is True
        assert (tmp_path / SPECIES_LOCKS_FILENAME).is_file()
        _, kwargs = mock_reset.call_args
        assert kwargs["locked_stems"] == {"img_1001", "img_1002"}

    with patch("tools.find_bird_util.reset", return_value=True) as mock_reset:
        res2 = reset_single_directory(
            str(tmp_path),
            i18n,
            lambda _m: None,
            exiftool_mgr=exif_mgr,
            clear_species_locks=True,
        )
        assert res2["success"] is True
        assert not (tmp_path / SPECIES_LOCKS_FILENAME).exists()
        _, kwargs2 = mock_reset.call_args
        assert kwargs2["locked_stems"] == set()
