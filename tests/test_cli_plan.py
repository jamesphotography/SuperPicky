# -*- coding: utf-8 -*-
"""
选片开始前摘要测试：`process DIR --plan`（core/process_plan.py）。

Birdsville 的选片对话框开始前调用它，显示照片数、格式、要不要搬文件、各星级进哪个
目录和各种提示，危险目录或没有照片时禁用「开始」。它必须**只读**：不建 .superpicky、
不写 report.db、不动任何文件。命令行 `process` 只处理所选文件夹本身（不进子文件夹），
摘要也按这个口径算。

Tests for the pre-run summary `process DIR --plan`; it must be read-only and
describe exactly what `process` will do (top-level photos only).
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture
def tmp_path() -> Path:
    """
    放在仓库里的临时目录（覆盖 pytest 自带的 tmp_path）。macOS 的系统临时目录在受保护的
    /private/var 下、Windows 在 AppData 下，都会被判为危险目录，摘要会直接 blocked。
    A temp folder inside the repo: the system temp folders are protected paths
    on macOS (/private/var) and Windows (AppData), so plans there are blocked.
    """
    path = Path(tempfile.mkdtemp(prefix="_tmp_plan_", dir=str(REPO_ROOT / "tests")))
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


def _touch(folder: Path, *names: str) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for name in names:
        (folder / name).write_bytes(b"")


def _snapshot(root: Path) -> List[str]:
    return sorted(str(p.relative_to(root)) for p in root.rglob("*"))


def _args(directory: Path, **kw: Any) -> SimpleNamespace:
    base = dict(directory=str(directory), organize=True, auto_identify=False)
    base.update(kw)
    return SimpleNamespace(**base)


def _plan(directory: Path, **kw: Any) -> Dict[str, Any]:
    from advanced_config import get_advanced_config
    from core.process_plan import build_plan
    from tools.cli_settings import resolve_processing_settings
    from tools.i18n import get_i18n

    args = _args(directory, **kw)
    cfg = get_advanced_config()
    settings = resolve_processing_settings(args, cfg)
    return build_plan(str(directory), settings, organize=args.organize, cfg=cfg, i18n=get_i18n())


def test_counts_top_level_photos_by_format(tmp_path: Path) -> None:
    _touch(tmp_path, "a.NEF", "a.JPG", "b.jpg", "c.CR3", "notes.txt")
    _touch(tmp_path / "sub", "d.NEF")          # 子文件夹不算 / subfolders are not counted
    before = _snapshot(tmp_path)
    plan = _plan(tmp_path)
    assert plan["blocked"] is None
    assert plan["photos"]["total"] == 3
    assert plan["photos"]["by_format"] == {"CR3": 1, "JPG": 1, "NEF": 1}
    assert plan["photos"]["filtered_out"] == 0
    assert _snapshot(tmp_path) == before


def test_format_filter_is_reported(tmp_path: Path) -> None:
    from advanced_config import get_advanced_config

    cfg = get_advanced_config()
    cfg.set_format_filter_mode("selected")
    cfg.set_format_filter_groups(["nikon"])
    _touch(tmp_path, "a.NEF", "b.CR3", "c.jpg")
    plan = _plan(tmp_path)
    assert plan["photos"]["total"] == 1
    assert plan["photos"]["filtered_out"] == 2
    assert any("Nikon" in n for n in plan["notes"])


def test_empty_top_level_is_blocked_and_counts_subfolders(tmp_path: Path) -> None:
    _touch(tmp_path / "day2", "b.NEF")
    _touch(tmp_path / "day1", "a.NEF")
    _touch(tmp_path / "empty_dir", "notes.txt")
    _touch(tmp_path / "nested_only" / "deep", "c.NEF")
    plan = _plan(tmp_path)
    assert plan["blocked"]["code"] == "no_photos"
    assert plan["blocked"]["message"]
    assert plan["subfolders_with_photos"] == 3
    assert plan["subfolders"] == [
        os.path.abspath(str(tmp_path / "day1")),
        os.path.abspath(str(tmp_path / "day2")),
    ]
    assert plan["subfolders_truncated"] is False


def test_subfolders_truncation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import core.process_plan as pp

    monkeypatch.setattr(pp, "MAX_PLAN_SUBFOLDERS", 2)
    _touch(tmp_path / "d1", "a.JPG")
    _touch(tmp_path / "d2", "b.JPG")
    _touch(tmp_path / "d3", "c.JPG")
    plan = _plan(tmp_path)
    assert plan["subfolders"] == [
        os.path.abspath(str(tmp_path / "d1")),
        os.path.abspath(str(tmp_path / "d2")),
    ]
    assert plan["subfolders_truncated"] is True


def test_dangerous_root_is_blocked() -> None:
    protected = os.environ.get("SystemRoot", "C:\\Windows") if sys.platform == "win32" else "/usr"
    plan = _plan(Path(protected))
    assert plan["blocked"]["code"] == "dangerous_dir"
    assert plan["blocked"]["message"]
    assert plan["subfolders"] == []
    assert plan["subfolders_truncated"] is False


def test_organize_off_moves_nothing(tmp_path: Path) -> None:
    _touch(tmp_path, "a.NEF")
    plan = _plan(tmp_path, organize=False)
    assert plan["moves_files"] is False
    assert plan["folders"] == []


def test_folders_follow_layout_and_birdid(tmp_path: Path) -> None:
    from advanced_config import get_advanced_config

    get_advanced_config().set_folder_layout("species-first")
    _touch(tmp_path, "a.NEF")
    plan = _plan(tmp_path, auto_identify=True)
    assert plan["moves_files"] is True
    by_rating = {f["rating"]: f["path"] for f in plan["folders"]}
    assert set(by_rating) == {3, 2, 1, 0}
    assert "<" in by_rating[3]                      # <鸟种>/… species placeholder
    assert "\\" not in by_rating[3]

    get_advanced_config().set_folder_layout("flat")
    plan = _plan(tmp_path, auto_identify=True)
    assert plan["moves_files"] is False and plan["folders"] == []


def test_settings_follow_cli_flags_over_config(tmp_path: Path) -> None:
    from advanced_config import get_advanced_config

    get_advanced_config().set_flight_check(False)
    _touch(tmp_path, "a.NEF")
    plan = _plan(tmp_path, flight=True, auto_identify=True)
    assert plan["settings"]["flight"] is True
    assert plan["settings"]["birdid"]["on"] is True
    assert plan["settings"]["birdid"]["country"] is None
    assert plan["settings"]["birdid"]["label"]


# ---------------------------------------------------------------------------
# 端到端 / End to end
# ---------------------------------------------------------------------------

def _run_cli(home: Path, *argv: str) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env.update({"HOME": str(home), "USERPROFILE": str(home), "PYTHONIOENCODING": "utf-8",
                "PYTHONUTF8": "1"})
    return subprocess.run([sys.executable, str(REPO_ROOT / "engine_main.py"), "--cli", *argv],
                          cwd=str(REPO_ROOT), env=env, capture_output=True,
                          timeout=120, encoding="utf-8")


def _events(stdout: str) -> List[Dict[str, Any]]:
    events = [json.loads(ln) for ln in stdout.splitlines() if ln.strip()]
    assert sum(1 for e in events if e["event"] == "done") == 1
    assert events[-1]["event"] == "done"
    return events


@pytest.fixture
def home(tmp_path: Path) -> Path:
    h = tmp_path / "home"
    h.mkdir()
    return h


def test_cli_plan_is_read_only(home: Path, tmp_path: Path) -> None:
    photos = tmp_path / "photos"
    _touch(photos, "a.NEF", "a.JPG", "b.ARW")
    before = _snapshot(photos)
    proc = _run_cli(home, "--lang", "en", "process", str(photos), "--plan", "--jsonl",
                    "--no-organize", "-i")
    assert proc.returncode == 0, proc.stderr
    ev = _events(proc.stdout)
    plan = [e for e in ev if e["event"] == "plan"][0]
    assert plan["photos"]["total"] == 2
    assert plan["dir"] == str(photos.resolve()) or plan["dir"] == os.path.abspath(str(photos))
    assert plan["settings"]["birdid"]["on"] is True
    assert ev[-1]["status"] == "ok"
    assert not any(e["event"] in ("start", "progress") for e in ev)
    assert _snapshot(photos) == before


def test_cli_version_lists_plan(home: Path) -> None:
    caps = json.loads(_run_cli(home, "version", "--json").stdout)["capabilities"]
    assert "plan" in caps


def test_plan_counts_manually_rated_photos(tmp_path: Path) -> None:
    """重选前的确认要写明会丢掉几张手动星级 / The rerun prompt needs this count."""
    from core.rating_caption import MANUAL_MARK
    from tools.report_db import ReportDB

    _touch(tmp_path, "a.jpg", "b.jpg", "c.jpg")
    db = ReportDB(str(tmp_path))
    for stem, caption in (("a", f"{MANUAL_MARK} 5"), ("b", "auto")):
        db.insert_photo({"filename": stem, "original_path": f"{stem}.jpg",
                         "current_path": f"{stem}.jpg", "rating": 1, "caption": caption})
    db.close()
    assert _plan(tmp_path)["processed"] == {"existing": 2, "new": 1, "manual": 1}


@pytest.mark.parametrize("algo,stored,now,old", [
    ("v2", "35", 75, 35), ("v2", "75", 75, None), ("v2", "0", 35, 0),
    ("v2", None, 35, None), ("v2", None, 75, 35),   # None：旧文件夹没有记录，按默认 35%
    ("v2", "abc", 35, None), ("v1", "35", 75, None),
])
def test_note_when_the_aesthetics_share_changed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, algo: str,
                                                stored: Any, now: int, old: Any) -> None:
    """
    已有结果的文件夹，上次与现在的美学占比不同就提示（V2 才提示）；提示不放最后一条。
    A culled folder whose recorded aesthetics share differs gets a note (V2 only), never as the last one.
    """
    from advanced_config import get_advanced_config
    from tools.i18n import get_i18n
    from tools.report_db import ReportDB

    _touch(tmp_path, "A.NEF", "B.NEF")
    db = ReportDB(str(tmp_path))
    db.insert_photo({"filename": "A", "original_path": "A.NEF", "current_path": "A.NEF", "rating": 2})
    if stored is not None:
        db.set_meta("v2_aesthetics_weight", stored)
    db.close()
    cfg = get_advanced_config()
    monkeypatch.setitem(cfg.config, "rating_algorithm", algo)
    monkeypatch.setitem(cfg.config, "v2_aesthetics_weight", now)

    plan = _plan(tmp_path)
    expected = None if old is None else get_i18n().t("cli.plan_note_aes_weight", old=old, new=now)
    assert [n for n in plan["notes"] if n == expected] == ([] if old is None else [expected])
    assert len([n for n in plan["notes"] if f"{now}%" in n]) == (0 if old is None else 1)
    if old is not None:
        assert f"{old}%" in expected and plan["notes"].index(expected) == 1
    assert plan["settings"]["aesthetics_weight"] == now
    # 桌面版在点「开始」时用它和当前设置比较 / The desktop app compares this when Start is pressed
    recorded = int(stored) if str(stored).isdigit() else 35
    assert plan["previous_aesthetics_weight"] == recorded


def test_first_cull_stopped_halfway_has_no_previous_share(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """第一次选片中途停下、还没有占比记录：不能说成「上次是 35%」。"""
    from advanced_config import get_advanced_config
    from tools.report_db import ReportDB
    from tools.resume_state import ResumeStateManager

    _touch(tmp_path, "A.NEF", "B.NEF")
    db = ReportDB(str(tmp_path))
    db.insert_photo({"filename": "A", "original_path": "A.NEF", "current_path": "A.NEF", "rating": 0})
    db.close()
    state = ResumeStateManager(str(tmp_path))
    assert state.start(["A", "B"]) and state.mark_completed("A")
    monkeypatch.setitem(get_advanced_config().config, "v2_aesthetics_weight", 75)
    plan = _plan(tmp_path)
    assert plan["resume_available"] and plan["previous_aesthetics_weight"] is None
    assert plan["older_rating_formula"] is False
    assert not [n for n in plan["notes"] if "75%" in n]


@pytest.mark.parametrize("algo,stored,share,now,older", [
    ("v2", None, None, 35, True),    # 没有记录：旧版选的 / no record: culled by an older version
    ("v2", "1", "35", 35, True), ("v2", "abc", "35", 35, True),
    ("v2", "current", "35", 35, False), ("v2", "current", "35", 75, False),
    ("v1", None, None, 35, False),
    ("v2", None, "100", 100, False),  # 两次都只看美学，算法没有影响 / aesthetics only both times
])
def test_note_when_the_ranking_formula_changed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, algo: str, stored: Any,
                                               share: Any, now: int, older: bool) -> None:
    """旧照片是用旧排名算法定的星，就提示（V2 才提示）；桌面版用 older_rating_formula 弹窗。"""
    from advanced_config import get_advanced_config
    from core.rating_quota import RATING_FORMULA
    from tools.i18n import get_i18n
    from tools.report_db import ReportDB

    _touch(tmp_path, "A.NEF", "B.NEF")
    db = ReportDB(str(tmp_path))
    db.insert_photo({"filename": "A", "original_path": "A.NEF", "current_path": "A.NEF", "rating": 2})
    if stored is not None:
        db.set_meta("v2_rating_formula", str(RATING_FORMULA) if stored == "current" else stored)
    if share is not None:
        db.set_meta("v2_aesthetics_weight", share)
    db.close()
    cfg = get_advanced_config()
    monkeypatch.setitem(cfg.config, "rating_algorithm", algo)
    monkeypatch.setitem(cfg.config, "v2_aesthetics_weight", now)
    plan = _plan(tmp_path)
    note = get_i18n().t("cli.plan_note_formula")
    assert note != "cli.plan_note_formula"
    assert plan["notes"].count(note) == int(older)
    # 桌面版自己结合当前设置判断，这里只报告旧照片的事实
    # The desktop app weighs the current settings itself; this only states the fact
    assert plan["older_rating_formula"] is (stored != "current")


def test_no_share_note_for_a_folder_never_culled(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from advanced_config import get_advanced_config

    _touch(tmp_path, "A.NEF")
    monkeypatch.setitem(get_advanced_config().config, "v2_aesthetics_weight", 75)
    assert not [n for n in _plan(tmp_path)["notes"] if "75%" in n]


def test_photos_moved_by_the_last_run_can_be_culled_again(tmp_path: Path) -> None:
    """
    选片后照片已移进子文件夹：仍可重选，张数按现存照片算；文件都不在了才拦。
    After a run moved the photos into subfolders the folder can be culled again;
    only when the files are gone is it blocked.
    """
    from tools.report_db import ReportDB

    moved = {"a": "Robin/3star/a.NEF", "b": "Robin/2star/b.NEF", "gone": "Robin/2star/gone.NEF"}
    _touch(tmp_path / "Robin" / "3star", "a.NEF")
    _touch(tmp_path / "Robin" / "2star", "b.NEF")
    db = ReportDB(str(tmp_path))
    for name, rel in moved.items():
        db.insert_photo({"filename": name, "original_path": name + ".NEF",
                         "current_path": rel, "rating": 2})
    db.close()
    plan = _plan(tmp_path)
    assert plan["blocked"] is None
    assert plan["photos"]["total"] == 2 and plan["photos"]["by_format"] == {"NEF": 2}
    assert plan["processed"]["new"] == 0

    _touch(tmp_path, "c.NEF")
    plan = _plan(tmp_path)
    assert plan["photos"]["total"] == 3 and plan["processed"]["new"] == 1

    for rel in ("Robin/3star/a.NEF", "Robin/2star/b.NEF", "c.NEF"):
        (tmp_path / rel).unlink()
    assert _plan(tmp_path)["blocked"]["code"] == "no_photos"


def _cull_record(root: Path, rows: Dict[str, str]) -> None:
    """写一份选片记录：文件名（无扩展名）→ 现在的相对路径。Write a cull record: stem -> current path."""
    from tools.report_db import ReportDB

    db = ReportDB(str(root))
    for stem, rel in rows.items():
        db.insert_photo({"filename": stem, "original_path": os.path.basename(rel),
                         "current_path": rel, "rating": 2})
    db.close()


def test_photos_renamed_after_the_cull_can_be_culled_again(tmp_path: Path) -> None:
    """
    选片后照片被改名（都带上 -2），记录里的路径全部失配：重置会按目录结构把它们移回来，
    所以摘要也要数到它们，张数与重置后根目录里的一致；RAW+JPG 算一张，用户自己的目录不算。
    Photos renamed after the cull no longer match the record, but a reset still brings them
    back by folder structure, so the plan counts exactly what the reset will restore.
    """
    from tools.find_bird_util import force_flatten_directory

    _cull_record(tmp_path, {"a": "旧鸟名/3星_优选/a.NEF", "b": "旧鸟名/2星_良好/b.NEF",
                            "c": "0星_放弃/c.CR3"})
    _touch(tmp_path / "旧鸟名" / "3星_优选", "a-2.NEF", "a-2.JPG", "a-2.xmp", "._a-2.NEF")
    _touch(tmp_path / "旧鸟名" / "2星_良好" / "burst_001", "b-2.NEF")
    _touch(tmp_path / "0星_放弃", "c-2.CR3")
    _touch(tmp_path / "我的导出", "x.JPG")
    # SQLite 读取时自己的 -shm / -wal 不算改动 / SQLite's own files while reading do not count
    def files() -> List[str]:
        return [p for p in _snapshot(tmp_path) if not p.startswith(".superpicky")]

    before = files()

    plan = _plan(tmp_path)

    assert plan["blocked"] is None
    assert plan["photos"]["total"] == 3
    assert plan["photos"]["by_format"] == {"CR3": 1, "NEF": 2}
    assert plan["processed"]["new"] == 0
    assert files() == before                        # 只读 / read-only

    force_flatten_directory(str(tmp_path), log_callback=lambda _m: None)
    assert _plan(tmp_path)["photos"]["total"] == 3


def test_partly_renamed_photos_are_counted_once(tmp_path: Path) -> None:
    """只改了一部分名：每张只数一次；根目录里已有同名文件的不重复数。"""
    _cull_record(tmp_path, {"a": "Robin/3星_优选/a.NEF", "b": "Robin/3星_优选/b.NEF"})
    _touch(tmp_path / "Robin" / "3星_优选", "a.NEF", "b-2.NEF", "c.NEF")
    _touch(tmp_path, "c.NEF")
    assert _plan(tmp_path)["photos"]["total"] == 3


def test_renamed_photos_follow_the_format_filter(tmp_path: Path) -> None:
    from advanced_config import get_advanced_config

    cfg = get_advanced_config()
    cfg.set_format_filter_mode("selected")
    cfg.set_format_filter_groups(["nikon"])
    _cull_record(tmp_path, {"a": "3星_优选/a.NEF"})
    _touch(tmp_path / "3星_优选", "a-2.NEF", "b-2.CR3", "b-2.JPG")
    assert _plan(tmp_path)["photos"]["by_format"] == {"NEF": 1}


def test_photos_a_reset_would_not_touch_stay_uncounted(tmp_path: Path) -> None:
    """单独选过片的子目录重置时不动，不算；没有选片记录的文件夹也不会先重置，照旧拦下。"""
    _cull_record(tmp_path, {"a": "3星_优选/a.NEF"})
    _touch(tmp_path / "猴子" / "3星_优选", "m.NEF")
    _cull_record(tmp_path / "猴子", {"m": "3星_优选/m.NEF"})
    assert _plan(tmp_path)["blocked"]["code"] == "no_photos"

    fresh = tmp_path / "fresh"
    _touch(fresh / "3星_优选", "a.NEF")
    assert _plan(fresh)["blocked"]["code"] == "no_photos"


# ---------------------------------------------------------------------------
# 整理过、但选片记录没跟过来（用 Lightroom 移动照片时就会这样）
# Organized before, but the cull record did not come along (as when moved in Lightroom)
# ---------------------------------------------------------------------------

def test_organized_folder_without_record_can_be_culled_again(tmp_path: Path) -> None:
    """仍报 blocked（旧外壳不会直接开始），另给出会移回的张数和文件夹 / Still blocked, plus what would move back."""
    _touch(tmp_path / "2星_良好" / "家燕" / "burst_001", "a.NEF", "a.xmp", "b.NEF")
    _touch(tmp_path / "3星_优选" / "其他鸟类", "c.NEF")
    _touch(tmp_path / "袋鼠", "k.NEF")          # 用户自己的文件夹不算 / the user's own folder stays
    before = _snapshot(tmp_path)
    plan = _plan(tmp_path)
    assert plan["blocked"]["code"] == "no_photos"
    assert plan["unrecorded"] == {"photos": 3, "folders": ["2星_良好", "3星_优选"]}
    assert plan["processed"] is None
    assert _snapshot(tmp_path) == before


def test_species_first_folders_without_record(tmp_path: Path) -> None:
    _touch(tmp_path / "家燕" / "3星_优选", "a.NEF")
    assert _plan(tmp_path)["unrecorded"] == {"photos": 1, "folders": ["家燕"]}


@pytest.mark.parametrize("day", ["2026-12-31", "2026-10-22晚", "20260712-0719 3", "墨尔本"])
def test_library_root_is_not_offered(tmp_path: Path, day: str) -> None:
    """上级图库里是一个个选过片的文件夹，绝不能提议摊平 / A library of culled folders must never be offered."""
    _touch(tmp_path / day / "3星_优选", "a.NEF")
    _touch(tmp_path / "3星_优选", "b.NEF")
    assert _plan(tmp_path)["unrecorded"] is None


def test_unrecorded_needs_rating_folders_and_photos(tmp_path: Path) -> None:
    """只按鸟名建的文件夹是用户自己整理的；空的星级文件夹没有可移回的 / Plain species folders are the user's own."""
    _touch(tmp_path / "家燕", "a.NEF")
    assert _plan(tmp_path)["unrecorded"] is None
    (tmp_path / "3星_优选").mkdir()
    assert _plan(tmp_path)["unrecorded"] is None


def test_new_photos_at_the_top_are_culled_as_usual(tmp_path: Path) -> None:
    _touch(tmp_path, "new.NEF")
    _touch(tmp_path / "3星_优选", "a.NEF")
    plan = _plan(tmp_path)
    assert plan["blocked"] is None and plan["unrecorded"] is None and plan["photos"]["total"] == 1
