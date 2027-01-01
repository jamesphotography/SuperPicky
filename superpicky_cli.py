#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SuperPicky CLI - 命令行入口
完整功能版本 - 支持处理、重置、连拍检测、鸟类识别

Usage:
    python superpicky_cli.py process /path/to/photos [options]
    python superpicky_cli.py reset /path/to/photos
    python superpicky_cli.py info /path/to/photos
    python superpicky_cli.py identify /path/to/bird.jpg [options]

Examples:
    # 基本处理
    python superpicky_cli.py process ~/Photos/Birds

    # 自定义阈值
    python superpicky_cli.py process ~/Photos/Birds --sharpness 600 --nima 5.2

    # 不移动文件，只写EXIF
    python superpicky_cli.py process ~/Photos/Birds --no-organize

    # 重置目录
    python superpicky_cli.py reset ~/Photos/Birds

    # 鸟类识别
    python superpicky_cli.py identify ~/Photos/bird.jpg
    python superpicky_cli.py identify ~/Photos/bird.NEF --top 10
    python superpicky_cli.py identify ~/Photos/bird.jpg --write-exif
"""

import argparse
import json
import sys
import os
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable, Dict, List, Optional, Tuple
from core.recursive_scanner import DEFAULT_SCAN_MAX_DEPTH
from tools.i18n import apply_saved_language, t
from constants import APP_VERSION


# 确保模块路径正确
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def print_banner():
    """打印 CLI 横幅"""
    print("\n" + "━" * 60)
    print(t("cli.banner", version=APP_VERSION))
    print("━" * 60)


def cmd_burst(args):
    """连拍检测与分组"""
    from core.burst_detector import BurstDetector
    from tools.exiftool_manager import ExifToolManager
    
    print_banner()
    print(t("cli.target_dir", directory=args.directory))
    print(t("cli.min_burst", count=args.min_count))
    print(t("cli.time_threshold", ms=args.threshold))
    print(t("cli.phash", status=t("cli.enabled") if args.phash else t("cli.disabled")))
    print(t("cli.execute_mode", mode=t("cli.mode_real") if args.execute else t("cli.mode_preview")))
    print()
    
    # 创建检测器
    detector = BurstDetector(use_phash=args.phash)
    detector.MIN_BURST_COUNT = args.min_count
    detector.TIME_THRESHOLD_MS = args.threshold
    
    # 运行检测
    print(t("cli.detecting_burst"))
    results = detector.run_full_detection(args.directory)
    
    # 显示结果
    print(f"\n{'═' * 50}")
    print(t("cli.burst_result_title"))
    print(f"{'═' * 50}")
    print(t("cli.total_overview"))
    print(t("cli.total_photos", count=results['total_photos']))
    print(t("cli.photos_subsec", count=results['photos_with_subsec']))
    print(t("cli.groups_detected", count=results['groups_detected']))
    
    for dir_name, data in results['groups_by_dir'].items():
        print(f"\n📂 {dir_name}:")
        print(t("cli.burst_photos", photos=data['photos']))
        print(t("cli.burst_groups", groups=data['groups']))
        
        for g in data['group_details']:
            print(t("cli.burst_group_line", id=g['id'], count=g['count'], best=g['best']))
    
    # 执行模式
    if args.execute and results['groups_detected'] > 0:
        print(t("cli.processing_burst"))
        
        exiftool_mgr = ExifToolManager()
        total_stats = {'groups_processed': 0, 'photos_moved': 0, 'best_marked': 0}
        
        # 三种界面语言建的 3★/2★ 目录都要处理 / 3★/2★ folders from all UI languages
        from constants import RATING_FOLDER_NAMES, RATING_FOLDER_NAMES_EN, RATING_FOLDER_NAMES_TW
        rating_dirs = sorted({names[r] for names in (RATING_FOLDER_NAMES, RATING_FOLDER_NAMES_EN,
                                                     RATING_FOLDER_NAMES_TW) for r in (3, 2)})
        for rating_dir in rating_dirs:
            subdir = os.path.join(args.directory, rating_dir)
            if not os.path.exists(subdir):
                continue
            
            # 重新获取该目录的 groups
            from constants import RAW_EXTENSIONS, HEIF_EXTENSIONS
            extensions = set(RAW_EXTENSIONS + HEIF_EXTENSIONS)
            filepaths = []
            for entry in os.scandir(subdir):
                if entry.is_file():
                    ext = os.path.splitext(entry.name)[1].lower()
                    if ext in extensions:
                        filepaths.append(entry.path)
            
            if not filepaths:
                continue
            
            photos = detector.read_timestamps(filepaths)
            photos = detector.enrich_from_db(photos, args.directory)
            groups = detector.detect_groups(photos)
            groups = detector.select_best_in_groups(groups)
            
            # 处理
            stats = detector.process_burst_groups(groups, subdir, exiftool_mgr)
            total_stats['groups_processed'] += stats['groups_processed']
            total_stats['photos_moved'] += stats['photos_moved']
            total_stats['best_marked'] += stats['best_marked']
        
        print(t("cli.processing_complete"))
        print(t("cli.processed_groups", count=total_stats['groups_processed']))
        print(t("cli.moved_photos", count=total_stats['photos_moved']))
        print(t("cli.marked_purple", count=total_stats['best_marked']))
    elif not args.execute:
        print(t("cli.preview_hint"))
    
    print()
    return 0


def cmd_version(args: argparse.Namespace, *, out: Optional[Any] = None) -> int:
    """
    输出版本号与 CLI 协议能力信息。
    Print the SuperPicky version and CLI protocol capabilities.
    """
    from tools.jsonl_events import JSONL_API_VERSION, ensure_cli_stdio

    target = out if out is not None else ensure_cli_stdio()
    if getattr(args, "json", False):
        payload = {
            "version": APP_VERSION,
            "api": JSONL_API_VERSION,
            # 写回命令（Birdsville 据此判断能否把修改写回 SuperPicky）
            # Write-back commands; Birdsville checks these before writing back.
            # lang = 全局 --lang；config = config get/set/restore-defaults；regions = 国家/省州列表
            # lang = global --lang; config = config get/set/restore-defaults; regions = region lists
            "capabilities": ["process", "resume", "reset", "set-rating",
                             "set-species", "merge-species", "reidentify",
                             "forget-missing", "lang", "config", "regions", "plan",
                             "log-events", "doctor", "regions-system-country",
                             "report", "export-ebird", "identify-json",
                             "species-search", "serve", "incremental", "rename-photos", "animate", "animate-mp4", "animate-orient",
                             "recognize", "log", "telemetry", "mark-no-bird",
                             # set-rating 接受 --pick / set-rating takes --pick
                             "set-rating-pick",
                             # 按照片操作的写回命令接受 --files-from
                             # Per-photo write-back commands take --files-from
                             "files-from",
                             # merge-species 接受 --dry-run / merge-species takes --dry-run
                             "merge-species-plan"],
        }
        target.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
        target.flush()
    else:
        target.write(f"SuperPicky {APP_VERSION}\n")
        target.flush()
    return 0


def _build_jsonl_summary(stats: Dict[str, Any]) -> Dict[str, Any]:
    """
    从 PhotoProcessor 统计字典提取 JSONL done.summary 字段。

    原有四项 total / picked / rejected / failed 不变；补上旧完成面板显示的项目：
    stars（3/2/1/0 星各多少）、no_bird、flying、bursts（连拍组数）、elapsed_sec（秒，取整）。

    Build the JSONL done.summary from PhotoProcessor stats: the original four
    fields unchanged, plus the legacy completion panel's breakdown.
    """
    def _n(key: str) -> int:
        try:
            return int(stats.get(key, 0) or 0)
        except (TypeError, ValueError):
            return 0

    star_3 = int(stats.get("star_3", 0) or 0)
    star_2 = int(stats.get("star_2", 0) or 0)
    star_0 = int(stats.get("star_0", 0) or 0)
    no_bird = int(stats.get("no_bird", 0) or 0)
    # 0 就是「没有精选」；只有统计里根本没有这一项时才用 2★+3★ 代替
    # 0 means no picks; the 2★+3★ total only stands in when the count is missing
    picked_raw = stats.get("picked")
    picked = int(picked_raw) if isinstance(picked_raw, int) else (star_3 + star_2)
    try:
        elapsed = int(round(float(stats.get("total_time", 0) or 0)))
    except (TypeError, ValueError):
        elapsed = 0
    return {
        "total": int(stats.get("total", 0) or 0),
        "picked": picked,
        "rejected": star_0 + no_bird,
        "failed": int(stats.get("failed", 0) or 0),
        "stars": {"3": star_3, "2": star_2, "1": _n("star_1"), "0": star_0},
        "no_bird": no_bird,
        "flying": _n("flying"),
        # 检测并写进 report.db 的组数（整不整理都有）；旧统计只数建了目录的组
        # Groups detected and written to report.db (organized or not)
        "bursts": _n("burst_detected") if "burst_detected" in stats else _n("burst_groups"),
        "elapsed_sec": elapsed,
    }


def cmd_process(
    args,
    *,
    jsonl_stdout: Optional[Any] = None,
    external_cancel_hook: Optional[Callable[[Callable[[], None]], None]] = None,
):
    """处理照片目录"""
    from tools.cli_processor import CLIProcessingPaused, CLIProcessor, CLIResumeError
    from tools.cli_settings import resolve_processing_settings, apply_config_overrides
    from tools.jsonl_events import JsonlEmitter, ensure_cli_stdio, start_stdin_cancel_listener
    from advanced_config import get_advanced_config
    from core import gpu_guard

    jsonl_mode = bool(getattr(args, "jsonl", False))
    saved_stdout = sys.stdout
    real_stdout = (jsonl_stdout if jsonl_stdout is not None else ensure_cli_stdio()) if jsonl_mode else None
    emitter = JsonlEmitter(real_stdout) if real_stdout is not None else None
    stdin_stop = None
    keep_awake = None  # core.keep_awake.KeepAwake，finally 里解除 / released in finally
    report_db_path = os.path.join(args.directory, ".superpicky", "report.db")

    if jsonl_mode and sys.stdout is not sys.stderr:
        # 机器可读模式下，所有人类可读输出统一走 stderr，stdout 只留 JSONL 事件。
        # In JSONL mode, redirect all human-readable print output to stderr.
        sys.stdout = sys.stderr

    try:
        print_banner()

        # 解析设置：CLI 显式 > advanced_config(= GUI 同源) > 默认。仅改内存，**不回写**。
        adv_config = get_advanced_config()
        apply_config_overrides(args, adv_config)                  # B 通道（folder_layout/metadata/min_*…）
        # 兼容：--no-cleanup 且未显式指定保留时，等价于保留临时文件
        if getattr(args, 'keep_temp', None) is None and not args.cleanup:
            adv_config.config["keep_temp_files"] = True
        if getattr(args, 'cleanup_days', None) is not None:
            adv_config.config["auto_cleanup_days"] = args.cleanup_days
        settings = resolve_processing_settings(args, adv_config)  # A 通道（ProcessingSettings）

        print(t("cli.target_dir", directory=args.directory))
        print(t("cli.sharpness", value=settings.sharpness_threshold))
        print(t("cli.aesthetics", value=settings.nima_threshold))
        print(t("cli.detect_flight", value=t("cli.enabled") if settings.detect_flight else t("cli.disabled")))
        print(t("cli.detect_exposure", value=t("cli.yes") if settings.detect_exposure else t("cli.no")))
        print(t("cli.detect_burst", value=t("cli.enabled") if settings.detect_burst else t("cli.disabled")))
        print(t("cli.organize_files", value=t("cli.enabled") if args.organize else t("cli.disabled")))
        print(t("cli.arw_write", value=adv_config.config.get('arw_write_mode')))
        print(t("cli.cleanup_temp", value=t("cli.no") if adv_config.keep_temp_files else t("cli.yes")))

        if settings.auto_identify:
            print(t("cli.auto_birdid_on"))
            if settings.birdid_country_code:
                print(t("cli.birdid_country", country=settings.birdid_country_code))
            if settings.birdid_region_code:
                print(t("cli.birdid_region", region=settings.birdid_region_code))
            print(t("cli.birdid_threshold", threshold=settings.birdid_confidence_threshold))
        print()

        processor = CLIProcessor(
            dir_path=args.directory,
            verbose=not args.quiet,
            settings=settings,
            jsonl_emitter=emitter,
        )

        # 上次用显卡时异常退出：打开「只用 CPU」并告诉用户（core/gpu_guard.py）
        # The last GPU run ended abnormally: switch to CPU only and tell the user.
        gpu_guard.begin_job()
        gpu_guard.check_previous_crash()
        if gpu_guard.take_notice():
            msg = t("cli.gpu_crash_cpu_only")
            print(msg, file=sys.stderr)
            if emitter is not None:
                emitter.emit_warning(msg)

        def _request_stop() -> None:
            # 取消后停不下来会被外壳强制结束，不能算显卡崩溃
            # A run that does not stop in time is killed by the shell; not a GPU crash.
            gpu_guard.stand_down()
            processor.request_stop()

        if external_cancel_hook is not None:
            external_cancel_hook(_request_stop)
        elif jsonl_mode:
            stdin_stop = start_stdin_cancel_listener(_request_stop)

        # 处理期间防休眠（core/keep_awake.py）；失败只记一行日志，不影响处理
        # Keep the machine awake while processing; a failure only logs one line.
        from core.keep_awake import KeepAwake
        keep_awake = KeepAwake()
        if keep_awake.start():
            print(t("cli.keep_awake_on"), file=sys.stderr)
        elif keep_awake.error:
            msg = "KeepAwake: " + t("cli.keep_awake_failed", error=keep_awake.error)
            print(msg, file=sys.stderr)
            if emitter is not None:
                emitter.emit_warning(msg)

        # 连拍检测/跨目录合并由 PhotoProcessor 内部处理。
        try:
            stats = processor.process(
                organize_files=args.organize,
                cleanup_temp=not adv_config.keep_temp_files,
                resume=args.resume,
                incremental=bool(getattr(args, "incremental", False)),
            )
        except CLIResumeError as exc:
            msg = t(f'cli.resume_{exc.reason}')
            print(msg, file=sys.stderr)
            if emitter is not None:
                emitter.emit_error(msg, fatal=True)
                emitter.emit_done("failed")
            return 1
        except CLIProcessingPaused as exc:
            key = 'cli.paused_with_checkpoint' if exc.checkpoint_available else 'cli.paused_without_checkpoint'
            print(t(key), file=sys.stderr)
            if emitter is not None:
                emitter.emit_done(
                    "paused",
                    report_db=report_db_path if os.path.exists(report_db_path) else None,
                )
            return 130
        except Exception as exc:
            try:
                import traceback

                traceback.print_exc(file=sys.stderr)
                print(f"Error: {exc}", file=sys.stderr)
            except OSError:
                pass
            if emitter is not None:
                emitter.emit_error(str(exc), fatal=True)
                emitter.emit_done("failed")
            return 1

        if stdin_stop is not None:
            stdin_stop.set()

        print(t("cli.processing_complete"))
        if emitter is not None:
            emitter.emit_done(
                "ok",
                report_db=report_db_path,
                summary=_build_jsonl_summary(stats or {}),
            )
        return 0
    finally:
        gpu_guard.begin_job()  # 任务已停下，恢复保护 / the job has stopped, resume the guard
        if keep_awake is not None:
            keep_awake.stop()
        if stdin_stop is not None:
            stdin_stop.set()
        if emitter is not None and not emitter.done_emitted:
            emitter.emit_done("failed")
        if jsonl_mode:
            sys.stdout = saved_stdout


def cmd_process_plan(args: argparse.Namespace, *, out: Optional[Any] = None) -> int:
    """
    `process DIR --plan`：只读的开始前摘要，不处理任何照片。

    与真正的 process 用同一套参数和设置解析（命令行显式 > 设置 > 默认），所以摘要
    描述的就是去掉 --plan 后会发生的事。--jsonl 时发一条 ``plan`` 事件再发 ``done``
    （危险目录、没有照片也算查询成功：``done`` 为 ok，原因在 ``plan.blocked`` 里）；
    否则打印给人看的摘要。内容见 core/process_plan.build_plan。

    参数:
    args (argparse.Namespace): process 的参数
    out (Optional[Any]): 真实 stdout

    返回:
    int: 退出码，0 成功、1 失败

    `process DIR --plan`: a read-only pre-run summary using the same argument
    and settings resolution as the real run. A blocked folder is still a
    successful query (done=ok, reason in plan.blocked).
    """
    from advanced_config import get_advanced_config
    from core.process_plan import build_plan
    from tools.cli_settings import apply_config_overrides, resolve_processing_settings
    from tools.i18n import get_i18n
    from tools.jsonl_events import JsonlEmitter, ensure_cli_stdio

    emitter = None
    if getattr(args, "jsonl", False):
        emitter = JsonlEmitter(out if out is not None else ensure_cli_stdio())
    try:
        adv_config = get_advanced_config()
        # 只改内存、不保存，与 cmd_process 相同 / in memory only, as cmd_process does
        apply_config_overrides(args, adv_config)
        settings = resolve_processing_settings(args, adv_config)
        plan = build_plan(args.directory, settings, organize=bool(args.organize),
                          cfg=adv_config, i18n=get_i18n())
    except Exception as exc:  # noqa: BLE001
        import traceback

        traceback.print_exc()
        msg = f"CLI: {type(exc).__name__}: {exc}"
        if emitter is not None:
            emitter.emit_error(msg, fatal=True, code="internal")
            emitter.emit_done("failed")
        else:
            print(msg, file=sys.stderr)
        return 1
    if emitter is not None:
        emitter.emit_raw({"event": "plan", **plan})
        emitter.emit_done("ok")
        return 0
    if plan["blocked"]:
        print(plan["blocked"]["message"])
        return 0
    print(t("cli.target_dir", directory=plan["dir"]))
    print(f"{plan['photos']['total']}  " + ", ".join(
        f"{k} {v}" for k, v in plan["photos"]["by_format"].items()))
    for row in plan["folders"]:
        print(f"  {row['label']} -> {row['path']}")
    for note in plan["notes"]:
        print(f"• {note}")
    return 0


def cmd_doctor(args: argparse.Namespace, *, out: Optional[Any] = None) -> int:
    """
    `doctor [--deep]`：引擎体检，只查不修（core/doctor.py）。

    --jsonl 时发一条 ``result`` 事件再发 ``done``；查出问题仍算查询成功（``done`` 为 ok，
    ``result.ok`` 为 false、问题在 ``problems`` 里）。否则打印给人看的清单。

    参数:
    args (argparse.Namespace): doctor 的参数
    out (Optional[Any]): 真实 stdout

    返回:
    int: 0 = 没有 error 级问题；1 = 有问题或体检本身出错

    `doctor [--deep]`: read-only engine health check. With --jsonl a found
    problem is still a successful query (done=ok, result.ok=false).
    """
    from advanced_config import get_advanced_config
    from core.doctor import run_doctor
    from tools.jsonl_events import JSONL_API_VERSION, JsonlEmitter, ensure_cli_stdio

    target = out if out is not None else ensure_cli_stdio()
    emitter = JsonlEmitter(target) if getattr(args, "jsonl", False) else None
    real_stdout = sys.stdout
    try:
        # 模型加载时的 print 改走 stderr，stdout 只留 JSONL / loaders' prints go to stderr
        if emitter is not None:
            sys.stdout = sys.stderr
        report = run_doctor(get_advanced_config(), t, version=APP_VERSION,
                            api=JSONL_API_VERSION, deep=bool(args.deep))
    except Exception as exc:  # noqa: BLE001
        import traceback

        traceback.print_exc()
        msg = f"CLI: {type(exc).__name__}: {exc}"
        if emitter is not None:
            emitter.emit_error(msg, fatal=True, code="internal")
            emitter.emit_done("failed")
        else:
            print(msg, file=sys.stderr)
        return 1
    finally:
        sys.stdout = real_stdout
    if emitter is not None:
        emitter.emit_raw({"event": "result", **report})
        emitter.emit_done("ok")
        return 0 if report["ok"] else 1
    rt = report["runtime"]
    print(f"SuperPicky {report['engine']['version']} ({report['engine']['platform']})")
    print(f"ONNX Runtime {rt['onnxruntime']}: {rt['selected']}")
    for item in report["models"]:
        load = item.get("load") or {}
        mark = "✅" if item["exists"] and load.get("ok", True) else "❌"
        extra = f"  [{load.get('provider')}]" if load.get("provider") else ""
        print(f"{mark} {item['component']}: {item['file']}{extra}")
    ex = report["exiftool"]
    print(f"{'✅' if ex['ok'] else '❌'} ExifTool {ex['version'] or ''}")
    for p in report["problems"]:
        print(f"{'❌' if p['severity'] == 'error' else '⚠️'} {p['message']}")
    if not report["problems"]:
        print(t("cli.doctor_all_ok"))
    return 0 if report["ok"] else 1


def cmd_log(args: argparse.Namespace, *, out: Optional[Any] = None) -> int:
    """
    `log DIR`：读回该目录上次选片的处理日志（只读），供外壳的控制台显示。

    --jsonl 时每行一条 ``log`` 事件（级别 info / success / warning / error，与选片时
    的实时日志同一格式），最后发 ``done``；目录里没有日志时只发 ``done``（ok）。

    参数:
    args (argparse.Namespace): log 的参数
    out (Optional[Any]): 真实 stdout

    返回:
    int: 0 成功；1 日志存在但读不了

    `log DIR`: read back the folder's previous processing log for the shell's console.
    One ``log`` event per line, in the same shape as the live log; a folder without a
    log answers with ``done`` only.
    """
    from core.log_restore import console_replay
    from tools.i18n import get_i18n
    from tools.jsonl_events import JsonlEmitter, ensure_cli_stdio

    target = out if out is not None else ensure_cli_stdio()
    emitter = JsonlEmitter(target) if getattr(args, "jsonl", False) else None
    try:
        lines = console_replay(args.directory, get_i18n().t)
    except OSError as exc:
        msg = t("logs.replay_failed", error=str(exc))
        if emitter is not None:
            emitter.emit_error(msg, fatal=True)
            emitter.emit_done("failed")
        else:
            print(msg, file=sys.stderr)
        return 1
    for level, message in lines:
        if emitter is not None:
            emitter.emit_raw({"event": "log", "level": level, "message": message})
        else:
            print(message)
    if emitter is not None:
        emitter.emit_done("ok")
    return 0


def cmd_telemetry(args: argparse.Namespace, *, out: Optional[Any] = None) -> int:
    """
    `telemetry status|on|off|ping`：匿名使用统计的开关与启动上报。

    外壳每次启动调一次 ``ping``；开关关闭时不发起任何网络请求。上报内容与 4.x 相同，
    见 app_user_stat/README_TELEMETRY.md。上报失败不算命令失败（``sent`` 为 false）。

    参数:
    args (argparse.Namespace): telemetry 的参数
    out (Optional[Any]): 真实 stdout

    返回:
    int: 0

    `telemetry status|on|off|ping`: the anonymous usage statistics switch and the launch
    ping the shell sends once per start. Off means no network request at all; a failed
    delivery is not a failed command (``sent`` is false).
    """
    import advanced_config
    from app_user_stat.telemetry import report_launch
    from tools.jsonl_events import JsonlEmitter, ensure_cli_stdio

    target = out if out is not None else ensure_cli_stdio()
    cfg = advanced_config.get_advanced_config()
    if args.action in ("on", "off"):
        cfg.set_telemetry_enabled(args.action == "on")
        if not cfg.save():
            # 没存下就报成功，用户以为关了、下次启动却仍会上报
            # Reporting success here would keep sending after the user opted out.
            msg = t("logs.config_save_failed", e=cfg.config_file)
            if getattr(args, "jsonl", False):
                emitter = JsonlEmitter(target)
                emitter.emit_error(msg, fatal=True)
                emitter.emit_done("failed")
            else:
                print(msg, file=sys.stderr)
            return 1
    enabled = bool(cfg.telemetry_enabled)
    sent = report_launch() if args.action == "ping" and enabled else False
    if getattr(args, "jsonl", False):
        emitter = JsonlEmitter(target)
        emitter.emit_raw({"event": "result", "enabled": enabled, "sent": sent})
        emitter.emit_done("ok")
    else:
        print(f"enabled={enabled} sent={sent}")
    return 0


def cmd_reset(args):
    """重置目录（与界面共用 core.directory_reset）/ Reset a directory (shared with the GUI)."""
    from tools.i18n import get_i18n
    
    print_banner()
    print(t("cli.reset_dir", directory=args.directory))

    # 误选上级文件夹时，照片会混到一起，很难恢复 / A parent picked by mistake mixes up its photos.
    from core.reset_scope import inspect_reset_scope
    scope = inspect_reset_scope(args.directory)
    if scope["days"]:
        print(t("cli.reset_library_refused", count=len(scope["days"]), names=", ".join(scope["days"][:5])),
              file=sys.stderr)
        return 1
    if scope["deep"] and not getattr(args, "allow_deep", False):
        print(t("cli.reset_deep_refused", depth=scope["depth"], names=", ".join(scope["deepest"])), file=sys.stderr)
        return 1

    if not args.yes:
        confirm = input(t("cli.reset_confirm"))
        if confirm.lower() not in ['y', 'yes']:
            print(t("cli.cancelled"))
            return 1
    
    # 与界面共用同一套安全重置（core.directory_reset）：同名跳过不覆盖、评分目录确实为空才删。
    # 此前命令行自带一份实现，同名先删、移动失败也无条件删除子目录与评分目录，会丢照片。
    # Shared safe reset with the GUI (core.directory_reset): same-name files are
    # skipped, rating folders removed only when empty. The CLI's own copy deleted
    # same-name files and removed folders unconditionally.
    from core.directory_reset import reset_single_directory
    result = reset_single_directory(
        args.directory,
        get_i18n(),
        print,
        clear_species_locks=bool(getattr(args, 'clear_species_locks', False)),
    )
    if result["success"]:
        print(t("cli.reset_done"))
        return 0
    print(t("cli.reset_failed"))
    return 1


def cmd_info(args):
    """显示目录信息"""
    from tools.report_db import ReportDB
    
    print_banner()
    print(t("cli.info_dir", directory=args.directory))
    
    # 检查各种文件
    db_path = os.path.join(args.directory, '.superpicky', 'report.db')
    manifest_path = os.path.join(args.directory, '.superpicky_manifest.json')
    
    print(t("cli.file_status"))
    
    if os.path.exists(db_path):
        print(t("cli.report_db_exists"))
        try:
            db = ReportDB(args.directory)
            stats = db.get_statistics()
            total = stats['total']
            print(t("cli.report_db_records", total=total))
            
            print(t("cli.rating_distribution"))
            for rating, count in sorted(stats['by_rating'].items()):
                stars = "⭐" * max(0, int(rating)) if rating >= 0 else "❌"
                print(t("cli.rating_line", stars=stars, rating=rating, count=count))
            
            if stats['flying'] > 0:
                print(t("cli.flying_count", flying=stats['flying']))
            
            db.close()
        except Exception as e:
            print(t("cli.read_failed", e=e))
    else:
        print(t("cli.report_db_missing"))
    
    if os.path.exists(manifest_path):
        print(t("cli.manifest_exists"))
    else:
        print(t("cli.manifest_missing"))
    
    # 检查分类文件夹
    # 三种界面语言的评分目录（含 4★/5★）/ rating folders of all UI languages (incl. 4★/5★)
    from constants import ALL_RATING_FOLDER_NAMES
    folders = sorted(ALL_RATING_FOLDER_NAMES)
    existing_folders = []
    for folder in folders:
        folder_path = os.path.join(args.directory, folder)
        if os.path.exists(folder_path):
            count = len([f for f in os.listdir(folder_path) 
                        if f.lower().endswith(('.nef', '.cr2', '.arw', '.jpg', '.jpeg'))])
            existing_folders.append((folder, count))
    
    if existing_folders:
        print(t("cli.sorted_folders"))
        for folder, count in existing_folders:
            print(t("cli.folder_count", folder=folder, count=count))
    
    print()
    return 0


def cmd_identify(args, *, out: Optional[Any] = None):
    """识别鸟类。

    委托给 birdid_cli 的共享实现（identify_single / display_result / write_exif），
    与 `birdid_cli identify` 完全同一套逻辑（支持 ebird/country/region），
    不再维护本地的简化版（已合并，消除分叉）。
    --json 时标准输出仅输出一行 JSON，其余日志走 stderr。
    """
    import birdid_cli

    if getattr(args, "json", False):
        from tools.jsonl_events import ensure_cli_stdio

        target = out if out is not None else ensure_cli_stdio()
        saved_stdout = sys.stdout
        if sys.stdout is not sys.stderr:
            sys.stdout = sys.stderr
        try:
            result = birdid_cli.identify_single(args, args.image)
            if not result.get("success"):
                err_msg = result.get("error") or t("cli.identify_fail", error="Unknown")
                print(str(err_msg).splitlines()[-1], file=sys.stderr)
                return 1
            payload = birdid_cli.format_identify_json(args.image, result, top_k=args.top)
        except Exception as exc:  # noqa: BLE001
            print(t("cli.identify_fail", error=str(exc)), file=sys.stderr)
            return 1
        finally:
            sys.stdout = saved_stdout
        target.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
        target.flush()
        return 0

    print_banner()
    print(t("cli.identify_title"))
    print(t("cli.identify_image", image=args.image))
    print(t("cli.identify_model", model="BirdTrace"))
    print(t("cli.identify_options", yolo=t("cli.yes") if args.yolo else t("cli.no"), gps=t("cli.yes") if args.gps else t("cli.no"), ebird=t("cli.yes") if getattr(args, 'ebird', True) else t("cli.no")))
    print(t("cli.identifying"))

    result = birdid_cli.identify_single(args, args.image)
    success = birdid_cli.display_result(result, verbose=True)

    if getattr(args, 'write_exif', False) and success:
        print(t("cli.writing_exif"))
        if birdid_cli.write_exif(args.image, result, args.threshold):
            print(t("cli.written", name=result['results'][0]['cn_name']))
        else:
            print(t("cli.write_failed"))

    print()
    return 0 if success else 1


def cmd_species(args: argparse.Namespace, *, out: Optional[Any] = None) -> int:
    """
    鸟名查询子命令：`species search <query> --json [--limit 30]` 与 `species info <key> --json`。
    --json 时 stdout 仅输出一行 JSON，日志一律走 stderr。

    Species lookup subcommands (`species search` and `species info`).
    With `--json`, stdout carries a single JSON line and logs go to stderr.
    """
    from core.species_lookup import search_species_json, species_info_json
    from tools.jsonl_events import ensure_cli_stdio

    action = getattr(args, "species_action", None)
    use_json = bool(getattr(args, "json", False))
    target = out if out is not None else ensure_cli_stdio()

    if action == "search":
        payload = search_species_json(args.query, limit=getattr(args, "limit", 30))
        if use_json:
            target.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
            target.flush()
            return 0
        for item in payload["results"]:
            name = item["cn_name"] or item["en_name"] or item["scientific_name"] or ""
            print(f"{name}\t{item['en_name'] or ''}\t{item['scientific_name'] or ''}")
        return 0

    if action == "info":
        payload = species_info_json(args.key)
        if payload is None:
            print(f"Species not found: {args.key}", file=sys.stderr)
            return 1
        if use_json:
            target.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
            target.flush()
            return 0
        print(f"{payload['cn_name'] or ''} / {payload['en_name'] or ''} ({payload['scientific_name'] or ''})")
        if payload["intro"]:
            print(payload["intro"])
        return 0

    print("Unknown species action", file=sys.stderr)
    return 1


def cmd_batch(args):
    """递归批量处理子目录"""
    from core.recursive_scanner import is_dangerous_root, is_processed, scan_directories
    from core.batch_processor import BatchProcessor
    from tools.cli_settings import resolve_processing_settings, apply_config_overrides
    from advanced_config import get_advanced_config

    print_banner()
    print(t("cli.batch_dir", directory=args.directory))

    is_dangerous, reason = is_dangerous_root(args.directory)
    if is_dangerous:
        print(f"\n❌ {t('health.dangerous_dir_title')}")
        print(t("health.dangerous_dir_msg", directory=args.directory, reason=reason))
        return 1
    
    # 扫描
    scan_results = scan_directories(args.directory, max_depth=args.max_depth)
    
    if not scan_results:
        print(f"\n❌ {t('health.no_photos_title')}")
        print(t("health.no_photos_msg", directory=args.directory))
        return 1
    
    # 预览
    print(t("cli.batch_found", count=len(scan_results)))
    total_photos = 0
    for i, scanned_dir in enumerate(scan_results, 1):
        rel = os.path.relpath(scanned_dir.path, args.directory)
        n = scanned_dir.photo_count
        processed = is_processed(scanned_dir.path)
        status = t("cli.batch_processed_mark") if processed else ""
        print(t("cli.batch_dir_line", i=i, rel=rel, n=n, status=status))
        total_photos += n
    print(t("cli.batch_total", total_photos=total_photos))
    
    # Dry run
    if args.dry_run:
        print(t("cli.dry_run"))
        return 0
    
    # 确认
    if not args.yes:
        confirm = input(t("cli.batch_confirm", count=len(scan_results)))
        if confirm.lower() not in ['y', 'yes']:
            print(t("cli.cancelled"))
            return 1
    
    # 解析设置：CLI 显式 > advanced_config(= GUI) > 默认。仅改内存，不回写。
    adv_config = get_advanced_config()
    apply_config_overrides(args, adv_config)
    if getattr(args, 'keep_temp', None) is None and not args.cleanup:
        adv_config.config["keep_temp_files"] = True
    settings = resolve_processing_settings(args, adv_config)

    # 执行批量处理
    processor = BatchProcessor(
        root_dir=args.directory,
        settings=settings,
        skip_existing=args.skip_existing,
        max_depth=args.max_depth,
    )
    
    # 批量处理期间同样防休眠 / keep awake during batch runs too
    from core.keep_awake import KeepAwake
    with KeepAwake():
        result = processor.process(
            dirs=scan_results,
            organize_files=args.organize,
            cleanup_temp=not adv_config.keep_temp_files,
        )
    
    print(t("cli.batch_done"))
    return 0 if result.failed_dirs == 0 else 1


def cmd_batch_reset(args):
    """批量重置所有已处理的子目录"""
    from core.recursive_scanner import is_processed
    from tools.merged_report_db import find_processed_subdirs
    import shutil
    
    print_banner()
    print(t("cli.batch_reset_dir", directory=args.directory))
    
    # Find all processed directories (including root)
    processed_dirs = find_processed_subdirs(args.directory)
    
    if not processed_dirs:
        print(t("cli.no_processed_dirs"))
        return 1
    
    print(t("cli.processed_found", count=len(processed_dirs)))
    for i, d in enumerate(processed_dirs, 1):
        rel = os.path.relpath(d, args.directory)
        print(f"  {i:3d}. {rel}/")
    
    if not args.yes:
        confirm = input(t("cli.batch_reset_confirm", count=len(processed_dirs)))
        if confirm.lower() not in ['y', 'yes']:
            print(t("cli.cancelled"))
            return 1
    
    # 逐个重置（复用 cmd_reset 的核心逻辑）
    success_count = 0
    fail_count = 0
    for i, d in enumerate(processed_dirs, 1):
        rel = os.path.relpath(d, args.directory)
        print(f"\n{'━' * 40}")
        print(t("cli.batch_reset_item", i=i, count=len(processed_dirs), rel=rel))
        
        # 创建一个模拟的 args 对象给 cmd_reset
        reset_args = SimpleNamespace(directory=d, yes=True)
        
        try:
            ret = cmd_reset(reset_args)
            if ret == 0:
                success_count += 1
            else:
                fail_count += 1
        except Exception as e:
            print(t("cli.reset_failed_error", e=e))
            fail_count += 1
    
    # 清理批量报告
    batch_report = os.path.join(args.directory, '.superpicky_batch.json')
    if os.path.exists(batch_report):
        os.remove(batch_report)
    
    print(f"\n{'═' * 40}")
    print(t("cli.batch_reset_done", success_count=success_count, fail_count=fail_count))
    return 0 if fail_count == 0 else 1


def _add_processing_args(parser):
    """
    为 process / batch 添加共享的处理参数。

    设计：可覆盖项一律 `default=None`（哨兵）。None = 用户未在命令行指定 →
    由 tools/cli_settings 回落到 advanced_config（与 GUI 同源），使「不带参数」时
    默认值与 GUI 完全一致；显式给出则覆盖。每个设置都有 flag → 完全可控（面向 agent）。
    布尔三态用 argparse.BooleanOptionalAction（--x / --no-x，未给为 None）。
    """
    parser.add_argument('directory', help=t("cli.help_directory"))
    # —— 评分阈值 / Scoring thresholds ——
    parser.add_argument('-s', '--sharpness', type=int, default=None,
                        help=t("cli.help_sharpness"))
    parser.add_argument('-n', '--nima-threshold', type=float, default=None,
                        help=t("cli.help_nima"))
    parser.add_argument('-c', '--confidence', type=int, default=None,
                        help=t("cli.help_confidence"))
    parser.add_argument('--skill-level',
                        choices=['beginner', 'intermediate', 'master', 'custom'],
                        default=None,
                        help=t("cli.help_skill"))
    # —— 检测开关（三态）/ Detection toggles ——
    parser.add_argument('--flight', action=argparse.BooleanOptionalAction, default=None,
                        help=t("cli.help_flight"))
    parser.add_argument('--burst', action=argparse.BooleanOptionalAction, default=None,
                        help=t("cli.help_burst"))
    parser.add_argument('--exposure', action=argparse.BooleanOptionalAction, default=None,
                        help=t("cli.help_exposure"))
    parser.add_argument('--exposure-threshold', type=float, default=None,
                        help=t("cli.help_exposure_threshold"))
    # —— 0 星判定阈值（高级）/ Zero-star thresholds ——
    parser.add_argument('--min-sharpness', type=int, default=None,
                        help=t("cli.help_min_sharpness"))
    parser.add_argument('--min-nima', type=float, default=None,
                        help=t("cli.help_min_nima"))
    parser.add_argument('--picked-top', type=int, default=None,
                        help=t("cli.help_picked_top"))
    # —— 元数据 / 目录布局 / Metadata & layout ——
    parser.add_argument('--xmp', action=argparse.BooleanOptionalAction, default=None,
                        help=t("cli.help_xmp"))
    parser.add_argument('--arw-write-mode',
                        choices=['sidecar', 'embedded', 'inplace', 'auto'], default=None,
                        help=t("cli.help_arw_mode"))
    parser.add_argument('--metadata-mode',
                        choices=['embedded', 'sidecar', 'none'], default=None,
                        help=t("cli.help_metadata_mode"))
    parser.add_argument('--folder-layout',
                        choices=['species-first', 'rating-first'], default=None,
                        help=t("cli.help_folder_layout"))
    parser.add_argument('--name-format',
                        choices=['default', 'avilist', 'clements', 'birdlife', 'scientific'],
                        default=None, help=t("cli.help_name_format"))
    # —— BirdID 自动识鸟 / Auto bird ID ——
    parser.add_argument('--auto-identify', '-i', action='store_true', default=False,
                        help=t("cli.help_auto_identify"))
    parser.add_argument('--ebird', action=argparse.BooleanOptionalAction, default=None,
                        help=t("cli.help_ebird"))
    parser.add_argument('--birdid-country', type=str, default=None,
                        help=t("cli.help_country"))
    parser.add_argument('--birdid-region', type=str, default=None,
                        help=t("cli.help_region"))
    parser.add_argument('--birdid-threshold', type=float, default=None,
                        help=t("cli.help_birdid_threshold"))
    # —— 临时文件 / 裁剪 / Temp & crop ——
    parser.add_argument('--keep-temp-files', action=argparse.BooleanOptionalAction,
                        dest='keep_temp', default=None,
                        help=t("cli.help_keep_temp"))
    parser.add_argument('--save-crop', action='store_true', default=False,
                        help=t("cli.help_save_crop"))


def _add_optional_commands(subparsers: argparse._SubParsersAction) -> None:
    """注册按需工作流，不在解析参数时加载模型 / Register opt-in workflows lazily."""
    report = subparsers.add_parser('report', help=t('cli.cmd_report'))
    checklist = subparsers.add_parser('export-ebird', help=t('cli.cmd_export_ebird'))
    for command in (report, checklist):
        command.add_argument('directory', help=t('cli.help_export_dir'))
        command.add_argument('-o', '--output', required=True, help=t('cli.help_export_output'))
        command.add_argument('--force', action='store_true', help=t('cli.help_export_force'))
    report.add_argument('--title', help=t('cli.help_report_title'))
    report.add_argument('--text-only', action='store_true', help=t('cli.help_report_text_only'))
    checklist.add_argument('--location', required=True, help=t('cli.help_ebird_location'))
    checklist.add_argument('--country', help=t('cli.help_ebird_export_country'))
    # 默认不写坐标（精确点位可能暴露敏感地点）；显式加参数时与 GUI 导出一致，写入中位坐标。
    # Coordinates are omitted by default (exact spots can be sensitive); opting in
    # matches the GUI export, which writes the photos' median coordinates.
    checklist.add_argument('--include-gps', action='store_true',
                           help=t('cli.help_ebird_include_gps'))

    video = subparsers.add_parser('video', help=t('cli.cmd_video'))
    video.add_argument('path', help=t('cli.help_video_path'))
    video.add_argument('--organize', action='store_true', help=t('cli.help_video_organize'))
    video.add_argument('--max-frames', type=int, help=t('cli.help_video_max_frames'))
    video.add_argument('--yolo-threshold', type=float, help=t('cli.help_video_yolo'))
    video.add_argument('--species-mode', choices=('instant', 'fast', 'full'),
                       help=t('cli.help_video_mode'))
    video.add_argument('--species', action=argparse.BooleanOptionalAction, default=None,
                       help=t('cli.help_video_species'))
    video.add_argument('--flight', action=argparse.BooleanOptionalAction, default=None,
                       help=t('cli.help_video_flight'))
    # 机器可读输出：结果 JSON 写到 stdout，诊断信息写到 stderr。
    # Machine-readable output: JSON results on stdout, diagnostics on stderr.
    video.add_argument('--json', action='store_true', help=t('cli.help_video_json'))


# 写回子命令 → tools.cli_writeback 里的处理函数名
# Write-back subcommand -> handler name in tools.cli_writeback
_WRITEBACK_COMMANDS = {
    'set-rating': 'cmd_set_rating',
    'set-species': 'cmd_set_species',
    'merge-species': 'cmd_merge_species',
    'mark-no-bird': 'cmd_mark_no_bird',
    'reidentify': 'cmd_reidentify',
    'forget-missing': 'cmd_forget_missing',
    'rename-photos': 'cmd_rename_photos',
}


def split_global_lang(argv: List[str]) -> Tuple[Optional[str], List[str]]:
    """
    取出放在子命令前面的全局 `--lang`（`--lang xx` 或 `--lang=xx`）。

    只认第一个参数位置：子命令后面的 `--lang` 属于子命令自己，原样保留。

    参数:
    argv (List[str]): `--cli` 之后的参数

    返回:
    Tuple[Optional[str], List[str]]: (语言原文或 None, 去掉 --lang 后的参数)

    Take the global `--lang` placed before the subcommand (`--lang xx` or
    `--lang=xx`); a `--lang` after the subcommand is left alone.
    """
    if argv and argv[0].startswith("--lang="):
        return argv[0].split("=", 1)[1], list(argv[1:])
    if len(argv) >= 2 and argv[0] == "--lang":
        return argv[1], list(argv[2:])
    return None, list(argv)


def _apply_cli_language(lang_raw: Optional[str], argv: List[str],
                        real_stdout: Optional[Any]) -> Optional[int]:
    """
    设定这一次命令输出用的语言。

    给了 `--lang` 就用它（只影响这一次的输出，**不写入设置**）；没给就沿用设置里的语言，
    再没有就按系统语言。注意：语言同样决定新建整理目录的名字（与旧界面换语言一样），
    所以外部界面对同一批照片的所有命令都应传同一个 `--lang`。

    参数:
    lang_raw (Optional[str]): `--lang` 的原文
    argv (List[str]): 其余参数（用来判断是否 --jsonl）
    real_stdout (Optional[Any]): 真实 stdout

    返回:
    Optional[int]: 语言不认识时返回退出码 1，否则 None

    Set the language for this run's output. `--lang` wins and is never saved;
    otherwise the saved language, then the system language. The language also
    names newly organized folders, so a caller should pass the same `--lang`
    to every command on one set of photos.
    """
    from tools.i18n import get_i18n, normalize_lang, set_primary_language

    if lang_raw is None:
        apply_saved_language()
        return None
    lang = normalize_lang(lang_raw)
    if lang is None:
        apply_saved_language()
        message = "CLI: " + t("cli.lang_unknown", lang=lang_raw)
        if "--jsonl" in argv:
            from tools.jsonl_events import JsonlEmitter, ensure_cli_stdio

            emitter = JsonlEmitter(real_stdout if real_stdout is not None else ensure_cli_stdio())
            emitter.emit_error(message, fatal=True, code="bad_lang")
            emitter.emit_done("failed")
        else:
            print(message, file=sys.stderr)
        return 1
    get_i18n(lang)
    set_primary_language(lang)
    return None


def main(argv: Optional[List[str]] = None) -> int:
    """主入口 / Main CLI entrypoint."""
    lang_raw, raw_argv = split_global_lang(list(sys.argv[1:] if argv is None else argv))
    machine_output = (
        "--jsonl" in raw_argv
        or "--json" in raw_argv
        or (len(raw_argv) > 0 and raw_argv[0] == "serve")
    )
    real_stdout = None
    if machine_output:
        from tools.jsonl_events import ensure_cli_stdio

        real_stdout = ensure_cli_stdio()
        # 在加载配置和语言包之前就把 print 重定向到 stderr，防止启动日志污染 JSON/JSONL stdout。
        # Redirect stdout to stderr before loading config/i18n so startup logs never pollute JSON stdout.
        sys.stdout = sys.stderr

    try:
        return _main_inner(raw_argv, real_stdout, lang_raw)
    finally:
        if real_stdout is not None:
            sys.stdout = real_stdout


def build_parser() -> argparse.ArgumentParser:
    """
    构建 SuperPicky 命令行参数解析器（供 CLI 主入口与常驻引擎 `serve` 共用）。

    Build the SuperPicky CLI argument parser (shared by main CLI and resident `serve`).
    """
    parser = argparse.ArgumentParser(
        prog='superpicky_cli',
        description=t("cli.sp_description"),
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=t("cli.examples")
    )
    
    subparsers = parser.add_subparsers(dest='command', help=t("cli.help_commands"))
    
    # ===== version 命令 =====
    p_version = subparsers.add_parser('version', help='Show SuperPicky version and CLI capabilities')
    p_version.add_argument('--json', action='store_true', help='Output machine-readable JSON')

    # ===== serve 常驻引擎命令 =====
    subparsers.add_parser('serve', help='Run persistent JSONL worker for warm model reuse')

    # ===== process 命令 =====
    # 设计：可覆盖项一律 default=None（哨兵）。None = 用户未指定 → 由 tools/cli_settings
    # 回落到 advanced_config（与 GUI 同源，默认值一致）。每项都有 flag → 完全可控（面向 agent）。
    p_process = subparsers.add_parser('process', help=t("cli.cmd_process"))
    _add_processing_args(p_process)
    p_process.add_argument('--no-organize', action='store_false', dest='organize',
                          help=t("cli.help_no_organize"))
    p_process.add_argument('--no-cleanup', action='store_false', dest='cleanup',
                          help=t("cli.help_no_cleanup"))
    p_process.add_argument('-q', '--quiet', action='store_true', help=t("cli.help_quiet"))
    p_process.add_argument('--cleanup-days', type=int, default=30,
                          help=t("cli.help_cleanup_days"))
    p_process.add_argument('--resume', action='store_true', help=t('cli.help_resume'))
    p_process.add_argument('--incremental', action='store_true', help=t('cli.help_incremental'))
    p_process.add_argument('--jsonl', action='store_true',
                          help='Output JSON Lines progress events to stdout (logs go to stderr)')
    p_process.add_argument('--plan', action='store_true', help=t('cli.help_plan'))
    p_process.set_defaults(organize=True, cleanup=True)

    # ===== reset 命令 =====
    p_reset = subparsers.add_parser('reset', help=t("cli.cmd_reset"))
    p_reset.add_argument('directory', help=t("cli.help_directory"))
    p_reset.add_argument('-y', '--yes', action='store_true',
                        help=t("cli.help_yes"))
    p_reset.add_argument('--clear-species-locks', action='store_true',
                        help='Also clear user-confirmed locked bird species')
    p_reset.add_argument('--allow-deep', action='store_true', help=t("cli.help_reset_allow_deep"))
    
    # ===== info 命令 =====
    p_info = subparsers.add_parser('info', help=t("cli.cmd_info"))
    p_info.add_argument('directory', help=t("cli.help_directory"))
    
    # ===== burst 命令 =====
    p_burst = subparsers.add_parser('burst', help=t("cli.cmd_burst"))
    p_burst.add_argument('directory', help=t("cli.help_directory"))
    p_burst.add_argument('-m', '--min-count', type=int, default=4,
                         help=t("cli.help_min_count"))
    p_burst.add_argument('-t', '--threshold', type=int, default=250,
                         help=t("cli.help_threshold_ms"))
    p_burst.add_argument('--no-phash', action='store_false', dest='phash',
                         help=t("cli.help_no_phash"))
    p_burst.add_argument('--execute', action='store_true',
                         help=t("cli.help_execute"))
    p_burst.set_defaults(phash=True)

    # ===== identify 命令 =====
    # 与 birdid_cli 共用同一套参数（ebird/country/region…）与识别逻辑，避免分叉。
    import birdid_cli
    p_identify = subparsers.add_parser('identify', help=t("cli.cmd_identify"))
    birdid_cli.add_identify_arguments(p_identify, multi=False)
    
    # ===== batch 命令 =====
    # 共享处理参数（可覆盖项 default=None，与 process 一致），加 batch 专属选项。
    p_batch = subparsers.add_parser('batch', help=t("cli.help_batch"))
    _add_processing_args(p_batch)
    p_batch.add_argument('--no-organize', action='store_false', dest='organize')
    p_batch.add_argument('--no-cleanup', action='store_false', dest='cleanup')
    p_batch.add_argument('--skip-existing', action='store_true',
                        help=t("cli.help_skip_existing"))
    p_batch.add_argument('--dry-run', action='store_true',
                        help=t("cli.help_dry_run"))
    p_batch.add_argument('--max-depth', type=int, default=DEFAULT_SCAN_MAX_DEPTH,
                        help=t("cli.help_max_depth", depth=DEFAULT_SCAN_MAX_DEPTH))
    p_batch.add_argument('-y', '--yes', action='store_true',
                        help=t("cli.help_yes"))
    p_batch.add_argument('-q', '--quiet', action='store_true')
    p_batch.set_defaults(organize=True, cleanup=True,
                        skip_existing=False, dry_run=False)
    
    # ===== batch-reset 命令 =====
    p_batch_reset = subparsers.add_parser('batch-reset', help=t("cli.help_batch_reset"))
    p_batch_reset.add_argument('directory', help=t("cli.help_root"))
    p_batch_reset.add_argument('-y', '--yes', action='store_true',
                              help=t("cli.help_yes"))

    _add_optional_commands(subparsers)

    # ===== 写回命令 / Write-back commands =====
    # 外部浏览器（Birdsville）把改星级 / 改鸟种写回选片结果，见 tools/cli_writeback.py
    # Used by an external browser (Birdsville) to write edits back; see tools/cli_writeback.py
    from tools.cli_writeback import add_writeback_commands
    add_writeback_commands(subparsers)

    # ===== 设置命令 / Settings commands =====
    # Birdsville 的设置窗口经它读写设置，见 tools/cli_config.py
    # Birdsville's settings window reads and writes settings through it.
    from tools.cli_config import add_config_commands, add_regions_command
    add_config_commands(subparsers)
    add_regions_command(subparsers)

    # ===== 体检 / Health check（core/doctor.py）=====
    p_doctor = subparsers.add_parser('doctor', help=t('cli.cmd_doctor'))
    p_doctor.add_argument('--deep', action='store_true', help=t('cli.help_doctor_deep'))
    p_doctor.add_argument('--jsonl', action='store_true',
                          help='Output JSON Lines events to stdout (logs go to stderr)')

    # ===== 上次处理日志 / Previous processing log（core/log_restore.py）=====
    p_log = subparsers.add_parser('log', help='Print the previous processing log of a folder')
    p_log.add_argument('directory', help='Photo folder')
    p_log.add_argument('--jsonl', action='store_true', help='Output JSON Lines events to stdout')

    # ===== 匿名使用统计 / Anonymous usage statistics（app_user_stat/telemetry.py）=====
    p_tel = subparsers.add_parser('telemetry', help='Anonymous usage statistics: switch and launch ping')
    p_tel.add_argument('action', choices=('status', 'on', 'off', 'ping'))
    p_tel.add_argument('--jsonl', action='store_true', help='Output JSON Lines events to stdout')

    # ===== 鸟名查询 / Species lookup（core/species_lookup.py）=====
    p_species = subparsers.add_parser('species', help='Search bird species names and details')
    sp_sub = p_species.add_subparsers(dest='species_action')
    p_sp_search = sp_sub.add_parser('search', help='Search bird species by name, pinyin or code')
    p_sp_search.add_argument('query', help='Search query')
    p_sp_search.add_argument('--limit', type=int, default=30, help='Maximum number of results')
    p_sp_search.add_argument('--json', action='store_true', help='Output single-line JSON to stdout')
    p_sp_info = sp_sub.add_parser('info', help='Get details for one species by key (scientific name)')
    p_sp_info.add_argument('key', help='Species key (scientific name)')
    p_sp_info.add_argument('--json', action='store_true', help='Output single-line JSON to stdout')

    return parser


def _main_inner(raw_argv: List[str], real_stdout: Optional[Any],
                lang_raw: Optional[str] = None) -> int:
    lang_code = _apply_cli_language(lang_raw, raw_argv, real_stdout)
    if lang_code is not None:
        return lang_code
    parser = build_parser()

    # 解析参数
    args = parser.parse_args(raw_argv)

    if not args.command:
        parser.print_help()
        return 1

    if args.command == 'version':
        return cmd_version(args, out=real_stdout)

    if args.command == 'serve':
        from core.engine_server import EngineServer
        return EngineServer(stdout_stream=real_stdout).serve_forever()

    if args.command == 'config':
        from tools.cli_config import run_config
        return run_config(args, out=real_stdout)

    if args.command == 'regions':
        from tools.cli_config import run_regions
        return run_regions(args, out=real_stdout)

    if args.command == 'doctor':
        return cmd_doctor(args, out=real_stdout)

    if args.command == 'telemetry':
        return cmd_telemetry(args, out=real_stdout)

    if args.command == 'species':
        return cmd_species(args, out=real_stdout)

    # video 可接收文件或目录，由视频命令验证 / Let video validate its file or folder.
    if args.command == 'video':
        from tools.cli_video import analyze_video
        return analyze_video(args)

    # identify 命令验证文件，其他命令验证目录
    if args.command == 'identify':
        if not os.path.isfile(args.image):
            print(t("cli.file_not_found", path=args.image))
            return 1
        args.image = os.path.abspath(args.image)
    else:
        # 验证目录
        if not os.path.isdir(args.directory):
            msg = t("cli.dir_not_found", path=args.directory)
            if (args.command in ('process', 'log') or args.command in _WRITEBACK_COMMANDS) \
                    and getattr(args, 'jsonl', False):
                from tools.jsonl_events import JsonlEmitter, ensure_cli_stdio

                emitter = JsonlEmitter(real_stdout if real_stdout is not None else ensure_cli_stdio())
                emitter.emit_error(msg, fatal=True)
                emitter.emit_done("failed")
            else:
                print(msg)
            return 1
        args.directory = os.path.abspath(args.directory)

    # 执行命令
    if args.command == 'process' and getattr(args, 'plan', False):
        return cmd_process_plan(args, out=real_stdout)
    if args.command == 'process':
        return cmd_process(args, jsonl_stdout=real_stdout)
    elif args.command == 'log':
        return cmd_log(args, out=real_stdout)
    elif args.command == 'reset':
        return cmd_reset(args)
    elif args.command == 'info':
        return cmd_info(args)
    elif args.command == 'burst':
        return cmd_burst(args)
    elif args.command == 'identify':
        return cmd_identify(args, out=real_stdout)
    elif args.command == 'batch':
        return cmd_batch(args)
    elif args.command == 'batch-reset':
        return cmd_batch_reset(args)
    elif args.command == 'report':
        from tools.cli_exports import export_report
        return export_report(args)
    elif args.command == 'export-ebird':
        from tools.cli_exports import export_ebird
        return export_ebird(args)
    elif args.command in _WRITEBACK_COMMANDS:
        import tools.cli_writeback as writeback
        return getattr(writeback, _WRITEBACK_COMMANDS[args.command])(args, out=real_stdout)
    else:
        parser.print_help()
        return 1


if __name__ == '__main__':
    _code = main()
    if "--jsonl" in sys.argv[1:] or "--json" in sys.argv[1:]:
        sys.stdout = sys.stderr
    sys.exit(_code)
