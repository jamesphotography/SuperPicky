# -*- coding: utf-8 -*-
"""
命令行写回命令：set-rating / set-species / merge-species / mark-no-bird / reidentify /
forget-missing / rename-photos。

供外部浏览器（SuperPicky 5 起是 Birdsville）把用户在浏览器里做的修改写回
SuperPicky 的选片结果。实现全部委托 core.photo_edits，与旧结果浏览器同一份
逻辑：report.db、照片元数据、文件所在目录三者保持一致。

照片用 report.db 的 filename 列定位（不带扩展名的文件名）；也接受带扩展名的
文件名或完整路径，见 core.photo_edits.find_photos。

机器可读输出（``--jsonl``）沿用 process 命令的协议：stdout 只有 JSON Lines
事件，人类可读日志一律走 stderr。事件：
  - ``start``  ``{"event":"start","api":1,"version":...,"dir":...,"total":N}``
  - ``result`` 每张照片一条（reidentify 为 ``candidates``）
  - ``warning`` 找不到的照片等
  - ``error``  致命错误
  - ``done``   ``{"event":"done","status":"ok"|"partial"|"failed","summary":{...}}``

CLI write-back commands used by an external browser (Birdsville since
SuperPicky 5) to write the user's edits back into SuperPicky's results. All
logic is delegated to core.photo_edits, shared with the legacy browser.
"""

import argparse
import json
import os
import sys
from typing import Any, Dict, List, Optional, TextIO, Tuple

from tools.i18n import get_i18n, t


def add_writeback_commands(subparsers: argparse._SubParsersAction) -> None:
    """
    注册写回子命令。

    参数 / Parameters:
        subparsers (argparse._SubParsersAction): 主解析器的子命令集合
            / The main parser's subcommands.

    Register the write-back subcommands.
    """
    def _common(cmd: argparse.ArgumentParser, with_files: bool = True) -> None:
        cmd.add_argument('directory', help=t('cli.help_wb_directory'))
        if with_files:
            cmd.add_argument('files', nargs='*', help=t('cli.help_wb_files'))
            cmd.add_argument('--files-from', help=t('cli.help_wb_files_from'))
        cmd.add_argument('--jsonl', action='store_true', help=t('cli.help_wb_jsonl'))

    def _species_target(cmd: argparse.ArgumentParser) -> None:
        cmd.add_argument('--cn', default='', help=t('cli.help_wb_cn'))
        cmd.add_argument('--en', default='', help=t('cli.help_wb_en'))
        cmd.add_argument('--latin', default='', help=t('cli.help_wb_latin'))

    p_rating = subparsers.add_parser('set-rating', help=t('cli.cmd_set_rating'))
    _common(p_rating)
    p_rating.add_argument('--rating', type=int, required=True,
                          choices=range(0, 6), metavar='0-5',
                          help=t('cli.help_wb_rating'))
    p_rating.add_argument('--pick', type=int, default=0, choices=(-1, 0, 1),
                          help=t('cli.help_wb_pick'))

    p_species = subparsers.add_parser('set-species', help=t('cli.cmd_set_species'))
    _common(p_species)
    _species_target(p_species)

    p_merge = subparsers.add_parser('merge-species', help=t('cli.cmd_merge_species'))
    _common(p_merge, with_files=False)
    p_merge.add_argument('--from-cn', default='', help=t('cli.help_wb_from_cn'))
    p_merge.add_argument('--from-en', default='', help=t('cli.help_wb_from_en'))
    _species_target(p_merge)
    p_merge.add_argument('--dry-run', action='store_true', help=t('cli.help_wb_dry_run'))

    p_no_bird = subparsers.add_parser('mark-no-bird', help=t('cli.cmd_mark_no_bird'))
    _common(p_no_bird)

    p_reid = subparsers.add_parser('reidentify', help=t('cli.cmd_reidentify'))
    _common(p_reid)
    p_reid.add_argument('--top', type=int, default=5, help=t('cli.help_wb_top'))

    p_forget = subparsers.add_parser('forget-missing', help=t('cli.cmd_forget_missing'))
    _common(p_forget)

    p_rename = subparsers.add_parser('rename-photos', help=t('cli.cmd_rename_photos'))
    _common(p_rename, with_files=False)
    p_rename.add_argument('--map', required=True, help=t('cli.help_wb_map'))


class _Output:
    """
    写回命令的输出：``--jsonl`` 时发 JSONL 事件，否则打印人类可读的行。

    Output for the write-back commands: JSONL events with --jsonl, otherwise
    human-readable lines.
    """

    def __init__(self, jsonl: bool, stream: Optional[TextIO]):
        """
        参数 / Parameters:
            jsonl (bool): 是否机器可读输出 / Machine-readable output.
            stream (Optional[TextIO]): 真实 stdout（main 已把 print 重定向到 stderr）
                / The real stdout (main has redirected print to stderr).
        """
        self.emitter = None
        if jsonl:
            from tools.jsonl_events import JsonlEmitter, ensure_cli_stdio
            self.emitter = JsonlEmitter(stream if stream is not None else ensure_cli_stdio())

    def start(self, directory: str, total: int) -> None:
        """发 start 事件 / Emit start."""
        if self.emitter is not None:
            from constants import APP_VERSION
            self.emitter.emit_start(APP_VERSION, directory, total)

    def event(self, payload: Dict[str, Any], human: str) -> None:
        """
        发一条结果事件；非 JSONL 模式打印 human。

        参数 / Parameters:
            payload (Dict[str, Any]): 事件内容 / Event payload.
            human (str): 人类可读的一行 / A human-readable line.
        """
        if self.emitter is not None:
            self.emitter.emit_raw(payload)
        else:
            print(human)

    def warning(self, message: str, file: Optional[str] = None) -> None:
        """发 warning；非 JSONL 模式打到 stderr / Emit a warning."""
        if self.emitter is not None:
            self.emitter.emit_warning(message, file=file)
        else:
            print(message, file=sys.stderr)

    def fatal(self, message: str) -> int:
        """
        致命错误：发 error + done(failed)，返回退出码 1。

        Fatal error: emit error and done(failed); returns exit code 1.
        """
        if self.emitter is not None:
            self.emitter.emit_error(message, fatal=True)
            self.emitter.emit_done("failed")
        else:
            print(message, file=sys.stderr)
        return 1

    def done(self, failed: int, summary: Dict[str, Any], human: str) -> int:
        """
        结束：全部成功为 ok，有失败为 partial；返回退出码（有失败为 1）。

        Finish with ok or partial; returns 1 when anything failed.
        """
        status = "partial" if failed else "ok"
        if self.emitter is not None:
            self.emitter.emit_done(status, summary=summary)
        else:
            print(human)
        return 1 if failed else 0


def _photo_names(args: argparse.Namespace, o: _Output) -> Optional[List[str]]:
    """
    命令要处理的照片：命令行上的 files，加上 ``--files-from`` 指向的 JSON 文件
    （``["路径", ...]``）。Windows 命令行上限约 3.2 万字符，几百张照片就放不下。

    参数 / Parameters:
        args (argparse.Namespace): files / files_from
        o (_Output): 输出，出错时发致命错误 / Output, gets the fatal error.

    返回 / Returns:
        Optional[List[str]]: 照片名；清单读不出或一张都没有时为 None（错误已发出）
            / Photo names, or None when the list is unreadable or empty (already reported).

    The photos to work on: `files` plus the JSON list named by --files-from, since a few
    hundred paths exceed the Windows command-line limit.
    """
    names = list(args.files or [])
    source = getattr(args, "files_from", None)
    if source:
        try:
            with open(source, 'r', encoding='utf-8') as f:
                listed = json.load(f)
            if not isinstance(listed, list) or not all(isinstance(n, str) for n in listed):
                raise ValueError("expected a JSON list of paths")
        except (OSError, ValueError) as e:
            o.fatal(t('cli.wb_bad_files_from', error=e))
            return None
        names.extend(listed)
    if not names:
        o.fatal(t('cli.wb_no_files'))
        return None
    return names


def _open_db(directory: str):
    """
    打开批次目录的 report.db；不存在时返回 None（绝不新建空库）。

    参数 / Parameters:
        directory (str): 批次根目录 / Batch root.

    返回 / Returns:
        Optional[ReportDB]: 数据库，不存在为 None / The DB, or None.

    Open the batch's report.db, or None when there is none (never creates one:
    ReportDB would otherwise create an empty database).
    """
    if not os.path.isfile(os.path.join(directory, ".superpicky", "report.db")):
        return None
    from tools.report_db import ReportDB
    return ReportDB(directory)


def _resolve_species(cn: str, en: str, latin: str) -> Tuple[str, str, str]:
    """
    补全目标鸟种名：只给了学名时从识鸟参考库查中英文名。

    参数 / Parameters:
        cn / en / latin (str): 命令行给的中文名 / 英文名 / 学名.

    返回 / Returns:
        Tuple[str, str, str]: (中文名, 英文名, 学名)，查不到的保持空串
            / Names; missing ones stay empty.

    Fill in the species names: with only the scientific name, look the
    Chinese/English names up in the reference DB.
    """
    cn, en, latin = (cn or "").strip(), (en or "").strip(), (latin or "").strip()
    if latin and not (cn and en):
        try:
            from birdid.bird_database_manager import BirdDatabaseManager
            manager = BirdDatabaseManager()
            class_id = manager.get_class_id_by_scientific_name(latin, en or None)
            info = manager.get_bird_by_class_id(class_id) if class_id is not None else None
        except Exception:
            info = None
        if info:
            cn = cn or (info.get("chinese_simplified") or "").strip()
            en = en or (info.get("english_name") or "").strip()
    return cn, en, latin


def cmd_set_rating(args: argparse.Namespace, *, out: Optional[TextIO] = None) -> int:
    """
    set-rating：把若干照片改为同一星级。

    参数 / Parameters:
        args (argparse.Namespace): directory / files / rating / jsonl
        out (Optional[TextIO]): 真实 stdout / The real stdout.

    返回 / Returns:
        int: 退出码，全部成功为 0 / Exit code, 0 when all succeeded.

    Set the same rating on several photos.
    """
    from advanced_config import get_advanced_config
    from core.photo_edits import find_photos, set_rating

    o = _Output(bool(args.jsonl), out)
    names = _photo_names(args, o)
    if names is None:
        return 1
    db = _open_db(args.directory)
    if db is None:
        return o.fatal(t('cli.wb_no_report_db', directory=args.directory))
    try:
        photos, missing = find_photos(db, args.directory, names)
        o.start(args.directory, len(photos))
        for name in missing:
            o.warning(t('cli.wb_not_found', name=name), file=name)
        i18n = get_i18n()
        layout = get_advanced_config().folder_layout
        changed = moved = failed = 0
        for photo in photos:
            try:
                # 默认 pick=0：手动改星级 = 旗标作废，XMP 与库里的精选一起清掉
                # （2026-12-17 用户拍板，与旧浏览器一致）。外壳打星时已自己清过旧旗标，
                # --pick 传来的是用户打星之后新按的 P / X，写它才不会被这次写回盖掉
                # The default pick=0 voids the flag in the XMP and the DB alike. The shell
                # already cleared the old flag itself, so --pick carries one set after the
                # star; writing it keeps this write-back from wiping it
                r = set_rating(args.directory, photo, args.rating, db,
                               i18n.t, i18n.current_lang, layout, pick=args.pick)
            except Exception as e:
                r = {"file": photo.get("filename"), "rating": args.rating,
                     "changed": False, "moved": False,
                     "path": photo.get("current_path") or "", "error": f"error:{e}"}
            ok = r.get("error") is None
            changed += int(bool(r.get("changed")))
            moved += int(bool(r.get("moved")))
            failed += int(not ok)
            o.event({"event": "result", "file": r.get("file"), "ok": ok,
                     "rating": r.get("rating"), "changed": bool(r.get("changed")),
                     "moved": bool(r.get("moved")), "path": r.get("path") or "",
                     "error": r.get("error")},
                    f"{r.get('file')}: {r.get('previous')} -> {r.get('rating')}"
                    + ("" if ok else f" ({r.get('error')})"))
        failed += len(missing)
        summary = {"total": len(photos), "changed": changed, "moved": moved,
                   "failed": failed}
        return o.done(failed, summary, t('cli.wb_rating_done', **summary))
    finally:
        db.close()


def _run_species_change(args: argparse.Namespace, o: _Output, db,
                        photos: List[Dict[str, Any]], missing: List[str]) -> int:
    """
    set-species / merge-species 共用的执行体：补全鸟名 → 改鸟种 → 汇报。

    参数 / Parameters:
        args (argparse.Namespace): 含 cn / en / latin / directory
        o (_Output): 输出 / Output.
        db: ReportDB 实例 / A ReportDB instance.
        photos (List[Dict[str, Any]]): 目标照片 / Target photos.
        missing (List[str]): 找不到的名字 / Names that matched nothing.

    返回 / Returns:
        int: 退出码 / Exit code.

    Shared body of set-species and merge-species.
    """
    from advanced_config import get_advanced_config
    from core.photo_edits import change_species

    cn, en, latin = _resolve_species(args.cn, args.en, args.latin)
    if not (cn or en):
        return o.fatal(t('cli.wb_no_species'))
    o.start(args.directory, len(photos))
    for name in missing:
        o.warning(t('cli.wb_not_found', name=name), file=name)
    cfg = get_advanced_config()
    i18n = get_i18n()
    before = {p.get("filename"): p.get("current_path") or "" for p in photos}
    result = change_species(
        args.directory, photos, cn, en, latin, db, cfg.folder_layout,
        i18n.current_lang, bool(getattr(cfg, "birdid_write_keywords", False)),
    )
    # core 回报的失败用文件的 basename（带扩展名），映射回 report.db 主键，
    # 调用方才能按主键对上照片。
    # core reports failures by basename (with extension); map them back to
    # the report.db key so the caller can match its photos.
    key_of = {}
    for photo in photos:
        key = photo.get("filename")
        key_of[key] = key
        for path_key in ("current_path", "original_path"):
            base = os.path.basename(photo.get(path_key) or "")
            if base:
                key_of.setdefault(base, key)
    failed_keys = set()
    for name, reason in result["failed"]:
        key = key_of.get(name, name)
        failed_keys.add(key)
        o.event({"event": "result", "file": key, "ok": False, "error": reason},
                f"{key}: {reason}")
    from core.photo_edits import resolve_photo_paths
    for photo in photos:
        name = photo.get("filename")
        if name in failed_keys:
            continue
        # 路径以库为准：连拍组由 core 整组搬，除第一张外内存里的字典不会更新路径
        # The DB is authoritative: core moves a burst as a group and only the
        # first photo's dict gets the new path.
        row = db.get_photo(name)
        path = (resolve_photo_paths(row, args.directory).get("current_path")
                if row else photo.get("current_path")) or ""
        o.event({"event": "result", "file": name, "ok": True, "path": path,
                 "moved": os.path.normpath(path) != os.path.normpath(before.get(name) or ""),
                 "cn": cn, "en": en, "latin": latin},
                f"{name}: {cn or en}")
    failed = len(result["failed"]) + len(missing)
    summary = {"total": len(photos), "moved": result["moved"],
               "db_only": result["db_only"], "failed": failed,
               "metadata_failed": result["metadata_failed"]}
    return o.done(failed, summary, t('cli.wb_species_done', **summary))


def cmd_set_species(args: argparse.Namespace, *, out: Optional[TextIO] = None) -> int:
    """
    set-species：把若干照片改为同一个鸟种（连拍组整组改）。

    参数 / Parameters:
        args (argparse.Namespace): directory / files / cn / en / latin / jsonl
        out (Optional[TextIO]): 真实 stdout / The real stdout.

    返回 / Returns:
        int: 退出码 / Exit code.

    Retag several photos to one species (bursts change as a group).
    """
    from core.photo_edits import find_photos

    o = _Output(bool(args.jsonl), out)
    names = _photo_names(args, o)
    if names is None:
        return 1
    db = _open_db(args.directory)
    if db is None:
        return o.fatal(t('cli.wb_no_report_db', directory=args.directory))
    try:
        photos, missing = find_photos(db, args.directory, names)
        return _run_species_change(args, o, db, photos, missing)
    finally:
        db.close()


def _preview_merge(args: argparse.Namespace, o: _Output, photos: List[Dict[str, Any]]) -> int:
    """
    merge-species --dry-run：只报告会改几张、几个连拍组、搬到哪些文件夹，什么都不改。

    参数 / Parameters:
        args (argparse.Namespace): directory / cn / en / latin
        o (_Output): 输出 / Output.
        photos (List[Dict[str, Any]]): 源鸟种的全部照片 / Every photo of the source species.

    返回 / Returns:
        int: 退出码 / Exit code.

    Reports what a whole-species merge would change, without changing anything.
    """
    from advanced_config import get_advanced_config
    from core.rating_mover import plan_species_merge

    cn, en, _latin = _resolve_species(args.cn, args.en, args.latin)
    if not (cn or en):
        return o.fatal(t('cli.wb_no_species'))
    o.start(args.directory, len(photos))
    plan = plan_species_merge(
        args.directory, photos, cn, en, get_advanced_config().folder_layout)
    o.event({"event": "merge_plan", **plan}, json.dumps(plan, ensure_ascii=False))
    return o.done(0, {"total": len(photos)}, "")


def cmd_merge_species(args: argparse.Namespace, *, out: Optional[TextIO] = None) -> int:
    """
    merge-species：把某个鸟种的全部照片改为另一个鸟种（整种合并）。

    参数 / Parameters:
        args (argparse.Namespace): directory / from_cn / from_en / cn / en / latin / jsonl
        out (Optional[TextIO]): 真实 stdout / The real stdout.

    返回 / Returns:
        int: 退出码 / Exit code.

    Retag every photo of one species to another (whole-species merge).
    """
    from core.photo_edits import photos_of_species, resolve_photo_paths

    o = _Output(bool(args.jsonl), out)
    if not ((args.from_cn or "").strip() or (args.from_en or "").strip()):
        return o.fatal(t('cli.wb_no_source_species'))
    db = _open_db(args.directory)
    if db is None:
        return o.fatal(t('cli.wb_no_report_db', directory=args.directory))
    try:
        rows = photos_of_species(db.get_all_photos(), args.from_cn, args.from_en)
        photos = [resolve_photo_paths(r, args.directory) for r in rows]
        if getattr(args, "dry_run", False):
            return _preview_merge(args, o, photos)
        return _run_species_change(args, o, db, photos, [])
    finally:
        db.close()


def cmd_mark_no_bird(args: argparse.Namespace, *, out: Optional[TextIO] = None) -> int:
    """
    mark-no-bird：把 AI 误认成鸟的照片标为「不是鸟」（清鸟种、降到无鸟档、搬目录）。

    逐张处理，不扩散到连拍组；撤销用 set-species 指定一个鸟种。

    参数 / Parameters:
        args (argparse.Namespace): directory / files / jsonl
        out (Optional[TextIO]): 真实 stdout / The real stdout.

    返回 / Returns:
        int: 退出码，全部成功为 0 / Exit code, 0 when all succeeded.

    Mark photos the AI took for birds as "not a bird". Frame by frame, bursts are not
    affected; set-species undoes it.
    """
    from advanced_config import get_advanced_config
    from core.photo_edits import find_photos, mark_no_bird

    o = _Output(bool(args.jsonl), out)
    names = _photo_names(args, o)
    if names is None:
        return 1
    db = _open_db(args.directory)
    if db is None:
        return o.fatal(t('cli.wb_no_report_db', directory=args.directory))
    try:
        photos, missing = find_photos(db, args.directory, names)
        o.start(args.directory, len(photos))
        for name in missing:
            o.warning(t('cli.wb_not_found', name=name), file=name)
        i18n = get_i18n()
        cfg = get_advanced_config()
        moved = failed = 0
        for photo in photos:
            try:
                r = mark_no_bird(args.directory, photo, db, i18n.t, i18n.current_lang,
                                 cfg.folder_layout,
                                 bool(getattr(cfg, "birdid_write_keywords", False)))
            except Exception as e:
                r = {"file": photo.get("filename"), "moved": False,
                     "path": photo.get("current_path") or "", "error": f"error:{e}"}
            ok = r["error"] is None
            moved += int(r["moved"])
            failed += int(not ok)
            o.event({"event": "result", "file": r["file"], "ok": ok, "moved": r["moved"],
                     "path": r["path"], "error": r["error"]},
                    f"{r['file']}: " + ("no bird" if ok else str(r["error"])))
        failed += len(missing)
        summary = {"total": len(photos), "moved": moved, "failed": failed}
        return o.done(failed, summary, t('cli.wb_no_bird_done', **summary))
    finally:
        db.close()


def cmd_reidentify(args: argparse.Namespace, *, out: Optional[TextIO] = None) -> int:
    """
    reidentify：重新识别若干照片，输出候选鸟种（只读，不写库、不动文件）。

    识别参数与浏览器「多选重新识别」（#163）一致，取自设置中心的识鸟设置。
    选定后由调用方再用 set-species 写回——识别与写回分开，候选由用户自己判断。

    参数 / Parameters:
        args (argparse.Namespace): directory / files / top / jsonl
        out (Optional[TextIO]): 真实 stdout / The real stdout.

    返回 / Returns:
        int: 退出码 / Exit code.

    Re-identify photos and output candidate species (read-only); the caller
    writes the chosen one back with set-species.
    """
    from advanced_config import get_advanced_config
    from core.photo_edits import find_photos

    o = _Output(bool(args.jsonl), out)
    names = _photo_names(args, o)
    if names is None:
        return 1
    db = _open_db(args.directory)
    if db is None:
        return o.fatal(t('cli.wb_no_report_db', directory=args.directory))
    try:
        photos, missing = find_photos(db, args.directory, names)
    finally:
        db.close()

    o.start(args.directory, len(photos))
    for name in missing:
        o.warning(t('cli.wb_not_found', name=name), file=name)

    cfg = get_advanced_config()
    params = dict(
        top_k=max(1, int(args.top)),
        use_gps=True,
        use_geo_filter=bool(getattr(cfg, "birdid_use_geo_filter", True)),
        country_code=getattr(cfg, "birdid_country_code", None),
        region_code=getattr(cfg, "birdid_region_code", None),
        name_format=cfg.name_format,
    )
    failed = 0
    for photo in photos:
        name = photo.get("filename")
        path = photo.get("current_path") or photo.get("original_path") or ""
        if not path or not os.path.exists(path):
            failed += 1
            o.event({"event": "candidates", "file": name, "ok": False,
                     "error": "file_missing", "candidates": []},
                    f"{name}: file_missing")
            continue
        try:
            from birdid.bird_identifier import identify_bird
            result = identify_bird(path, **params) or {}
        except Exception as e:
            failed += 1
            o.event({"event": "candidates", "file": name, "ok": False,
                     "error": f"BirdID: {e}", "candidates": []},
                    f"{name}: BirdID: {e}")
            continue
        candidates = [{
            "cn": (it.get("cn_name") or "").strip(),
            "en": (it.get("en_name") or "").strip(),
            "latin": (it.get("scientific_name") or "").strip(),
            "confidence": it.get("confidence"),
        } for it in (result.get("results") or [])]
        top = candidates[0] if candidates else {}
        o.event({"event": "candidates", "file": name, "ok": True,
                 "current_cn": photo.get("bird_species_cn") or "",
                 "current_en": photo.get("bird_species_en") or "",
                 "candidates": candidates},
                f"{name}: " + (f"{top.get('cn') or top.get('en')} "
                               f"({top.get('confidence')})" if top else "-"))
    failed += len(missing)
    summary = {"total": len(photos), "failed": failed}
    return o.done(failed, summary, t('cli.wb_reidentify_done', **summary))


def cmd_forget_missing(args: argparse.Namespace, *, out: Optional[TextIO] = None) -> int:
    """
    forget-missing：删掉「文件已不在磁盘上」的照片记录（外部浏览器删除照片之后调用）。

    文件还在的照片记录保留，算成功（kept），不算失败；库里本来就没有的名字也
    不算失败——这样调用方可以把「刚才要删的全部照片」原样传进来，删除只成功
    一部分、或重复调用都不会出错。

    参数 / Parameters:
        args (argparse.Namespace): directory / files / jsonl
        out (Optional[TextIO]): 真实 stdout / The real stdout.

    返回 / Returns:
        int: 退出码，全部成功为 0 / Exit code, 0 when all succeeded.

    Drop the records of photos whose file is gone (after an external browser
    deleted them). Photos still on disk are kept and are not failures; unknown
    names are not failures either, so callers may pass every photo they tried
    to delete, and repeat the call.
    """
    from core.photo_edits import find_photos, forget_missing

    o = _Output(bool(args.jsonl), out)
    names = _photo_names(args, o)
    if names is None:
        return 1
    db = _open_db(args.directory)
    if db is None:
        return o.fatal(t('cli.wb_no_report_db', directory=args.directory))
    try:
        photos, _missing = find_photos(db, args.directory, names)
        o.start(args.directory, len(photos))
        forgotten = kept = failed = 0
        for r in forget_missing(db, photos):
            ok = r.get("error") is None
            forgotten += int(bool(r.get("forgotten")))
            kept += int(ok and not r.get("forgotten"))
            failed += int(not ok)
            o.event({"event": "result", "file": r.get("file"), "ok": ok,
                     "forgotten": bool(r.get("forgotten")), "error": r.get("error")},
                    f"{r.get('file')}: " + ("forgotten" if r.get("forgotten")
                                             else (r.get("error") or "kept")))
        summary = {"total": len(photos), "forgotten": forgotten, "kept": kept,
                   "failed": failed}
        return o.done(failed, summary, t('cli.wb_forget_done', **summary))
    finally:
        db.close()


def cmd_rename_photos(args: argparse.Namespace, *, out: Optional[TextIO] = None) -> int:
    """
    rename-photos：外部浏览器给照片改名之后，让选片结果跟着换到新文件名。

    映射从 JSON 文件读（``[{"from": 旧绝对路径, "to": 新绝对路径}]``），照片多时命令行
    放不下。没有选片记录的文件直接跳过，不算失败。

    参数 / Parameters:
        args (argparse.Namespace): directory / map / jsonl
        out (Optional[TextIO]): 真实 stdout / The real stdout.

    返回 / Returns:
        int: 退出码，全部成功为 0 / Exit code, 0 when all succeeded.

    Move culling results to the new names after an external browser renamed the
    photos. The mapping is read from a JSON file, since many paths would not fit a
    command line. Files without a record are skipped, not failures.
    """
    from core.photo_edits import rename_photos

    o = _Output(bool(args.jsonl), out)
    db = _open_db(args.directory)
    if db is None:
        return o.fatal(t('cli.wb_no_report_db', directory=args.directory))
    try:
        try:
            with open(args.map, 'r', encoding='utf-8') as f:
                pairs = [(str(m["from"]), str(m["to"])) for m in json.load(f)]
        except (OSError, ValueError, KeyError, TypeError) as e:
            return o.fatal(t('cli.wb_bad_map', error=e))
        o.start(args.directory, len(pairs))
        try:
            outcomes = rename_photos(db, args.directory, pairs)
        except Exception as e:
            # 单个事务，出错时记录全部保持原样 / One transaction: nothing changed
            return o.fatal(t('cli.wb_rename_failed', error=e))
        renamed = failed = 0
        for r in outcomes:
            ok = r["error"] is None
            renamed += int(ok)
            failed += int(not ok)
            o.event({"event": "result", "file": r["file"], "ok": ok, "to": r["to"],
                     "error": r["error"]},
                    f"{r['file']} -> {r['to'] if ok else r['error']}")
        summary = {"total": len(outcomes), "renamed": renamed, "failed": failed}
        return o.done(failed, summary, t('cli.wb_rename_done', **summary))
    finally:
        db.close()
