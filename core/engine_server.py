#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SuperPicky 常驻引擎服务（`engine serve`）：
通过 stdin/stdout 单行 JSONL 协议常驻运行，支持：
1. 后台按需懒加载与预热选鸟/识鸟 ONNX 模型单例（`warmup`）；
2. 零冷启动复用已热好的模型执行一键识鸟（`identify`）；
3. 零冷启动复用已热好的模型流式执行目录选片（`process`）与优雅取消（`cancel`）；
4. 确定性优雅退出与资源回收（`shutdown` / stdin EOF）。

SuperPicky resident engine server (`engine serve`):
Long-lived stdin/stdout JSONL worker that lazily warms ONNX model singletons
(`warmup`), runs near-instant single-photo BirdID (`identify`), streams
zero-cold-start folder culling (`process`) with live `cancel`, and exits
deterministically on `shutdown` or stdin EOF.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import sys
import threading
import time
import traceback
from typing import Any, Callable, Dict, List, Optional, Set

from tools.jsonl_events import is_broken_pipe_error


class _ReqTaggedStream:
    """
    轻量级 JSONL 流适配器：将 `cmd_process` 输出的每行 JSON 事件附加上 `req_id`
    后通过服务端写锁发送到真实 stdout。

    Lightweight JSONL stream adapter that injects `req_id` into each JSON line
    emitted by `cmd_process` and forwards it through the server's locked writer.
    """

    def __init__(self, req_id: str, emit_fn: Callable[[Dict[str, Any]], None]) -> None:
        self._req_id = req_id
        self._emit = emit_fn
        self._buf = ""

    def write(self, data: str) -> int:
        if not data:
            return 0
        self._buf += data
        while "\n" in self._buf:
            line, self._buf = self._buf.split("\n", 1)
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                if isinstance(obj, dict):
                    obj["req_id"] = self._req_id
                    self._emit(obj)
            except json.JSONDecodeError:
                # 非 JSON 行转到 stderr，避免破坏协议帧 / Forward non-JSON lines to stderr.
                print(line, file=sys.stderr)
        return len(data)

    def flush(self) -> None:
        if self._buf.strip():
            self.write("\n")


class EngineServer:
    """
    常驻引擎核心控制器（无全局变量，全部状态封装在实例内）。

    Resident engine server controller encapsulating all worker state without
    module-level mutable globals.
    """

    def __init__(
        self,
        stdin_stream: Optional[io.TextIOBase] = None,
        stdout_stream: Optional[io.TextIOBase] = None,
        *,
        warmup_loaders: Optional[Dict[str, Callable[[Callable[[str], None]], None]]] = None,
    ) -> None:
        self._stdin = stdin_stream if stdin_stream is not None else sys.stdin
        self._stdout = stdout_stream if stdout_stream is not None else sys.stdout
        self._write_lock = threading.Lock()
        self._warmed: Set[str] = set()
        self._warm_lock = threading.Lock()
        self._active_lock = threading.Lock()
        self._active_req_id: Optional[str] = None
        self._active_cancel: Optional[Callable[[], None]] = None
        # 任务已开始、取消回调还没登记时收到的取消；登记时补发。
        # A cancel received before the job registered its callback; fired on registration.
        self._cancel_pending: bool = False
        # 动图分析的缓存，首次用到才建 / animation cache, built on first use
        self._animator: Optional[Any] = None
        self._active_thread: Optional[threading.Thread] = None
        self._warmup_loaders = warmup_loaders if warmup_loaders is not None else {
            "cull": self._load_cull_models,
            "birdid": self._load_birdid_models,
        }

    def _emit(self, payload: Dict[str, Any]) -> None:
        """
        线程安全地向协议 stdout 写入一行紧凑 UTF-8 JSON。

        Thread-safely write one compact UTF-8 JSON line to the protocol stdout.
        """
        line = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
        with self._write_lock:
            try:
                self._stdout.write(line)
                self._stdout.flush()
            except OSError as exc:
                if not is_broken_pipe_error(exc):
                    raise

    @staticmethod
    def _load_cull_models(on_step: Callable[[str], None]) -> None:
        """
        预热选鸟主流程所需的全部 ONNX 单例（YOLO + Keypoint + TOPIQ + Flight）。

        Warm up all ONNX model singletons required by the culling pipeline
        (YOLO, Keypoint, TOPIQ, and Flight detectors).
        """
        on_step("yolo")
        import ai_model
        ai_model.load_yolo_model()

        on_step("keypoint")
        from core.keypoint_detector import get_keypoint_detector
        kp = get_keypoint_detector()
        kp.load_model()

        on_step("iqa")
        ai_model._get_iqa_scorer()

        on_step("flight")
        from core.flight_detector import get_flight_detector
        fd = get_flight_detector()
        fd.load_model()

    @staticmethod
    def _load_birdid_models(on_step: Callable[[str], None]) -> None:
        """
        预热一键识鸟所需的 BirdTrace 分类模型与本地鸟类名录数据库单例。

        Warm up the BirdTrace classifier and local bird database singletons.
        """
        on_step("birdid_db")
        from birdid.bird_identifier import get_classifier, get_database_manager
        get_database_manager()

        on_step("birdid_classifier")
        get_classifier()

    def _handle_warmup(self, req_id: str, targets: List[str]) -> None:
        """
        按需预热指定模型组，已预热的目标直接跳过；过程通过 warmup_progress 上报。

        Warm requested target groups idempotently, streaming warmup_progress events.
        """
        t0 = time.monotonic()
        clean_targets = [t for t in targets if t in self._warmup_loaders]
        if not clean_targets:
            clean_targets = ["cull"]

        errors: List[str] = []
        with self._warm_lock:
            for idx, target in enumerate(clean_targets, start=1):
                if target in self._warmed:
                    self._emit({
                        "req_id": req_id,
                        "type": "warmup_progress",
                        "target": target,
                        "step": "cached",
                        "done": idx,
                        "total": len(clean_targets),
                    })
                    continue

                def _report(step: str, _target: str = target, _idx: int = idx) -> None:
                    self._emit({
                        "req_id": req_id,
                        "type": "warmup_progress",
                        "target": _target,
                        "step": step,
                        "done": _idx - 1,
                        "total": len(clean_targets),
                    })

                try:
                    self._warmup_loaders[target](_report)
                    self._warmed.add(target)
                    self._emit({
                        "req_id": req_id,
                        "type": "warmup_progress",
                        "target": target,
                        "step": "ready",
                        "done": idx,
                        "total": len(clean_targets),
                    })
                except Exception as exc:  # noqa: BLE001
                    errors.append(f"{target}: {exc}")

        elapsed_ms = int(round((time.monotonic() - t0) * 1000))
        self._emit({
            "req_id": req_id,
            "type": "warmup_done",
            "ok": len(errors) == 0,
            "warmed": sorted(self._warmed),
            "elapsed_ms": elapsed_ms,
            **({"error": "; ".join(errors)} if errors else {}),
        })

    @staticmethod
    def _refresh_settings() -> None:
        """
        任务开始前重读磁盘上的设置（设置窗口由另一个进程写盘），并清掉上次任务的临时覆盖。

        Re-read the saved settings before a job: the settings window writes them from
        another process. Also drops the previous job's in-memory overrides.
        """
        from advanced_config import get_advanced_config
        get_advanced_config().reload()

    @staticmethod
    def _apply_language(lang: Any) -> None:
        """
        把界面语言切到外壳传来的语言；写法与命令行 --lang 一样先归一（zh-CN → zh_CN）。
        为空或不认识时保持当前语言。

        参数:
        lang (Any): 外壳传来的语言代码

        Switch to the language sent by the shell, normalized like --lang
        (zh-CN -> zh_CN); empty or unknown values keep the current language.

        Parameters:
        lang (Any): Language tag from the shell
        """
        from tools.i18n import get_i18n, normalize_lang, set_primary_language
        code = normalize_lang(lang) if isinstance(lang, str) else None
        if code is None:
            return
        get_i18n(code)
        set_primary_language(code)

    def _handle_identify(self, req_id: str, msg: Dict[str, Any]) -> None:
        """
        在常驻进程内执行单张识鸟，直接复用已热好的 BirdTrace / YOLO 单例。

        Execute single-photo bird identification in-process reusing warmed singletons.
        """
        image = str(msg.get("image") or "").strip()
        if not image:
            self._emit({
                "req_id": req_id,
                "type": "identify_done",
                "ok": False,
                "error": "missing image path",
            })
            return

        opts = msg.get("options") if isinstance(msg.get("options"), dict) else {}
        top = int(opts.get("top") or 5)
        ns = argparse.Namespace(
            image=image,
            top=top,
            yolo=bool(opts.get("use_yolo", True)),
            gps=bool(opts.get("use_gps", True)),
            ebird=bool(opts.get("use_ebird", True)),
            country=opts.get("country") or None,
            region=opts.get("region") or None,
            json=True,
            write_exif=False,
            threshold=70.0,
        )

        try:
            import birdid_cli

            # 选片进行中不重读：会改掉正在跑的那一批的设置
            # Not while culling: it would change the settings of the running batch
            with self._active_lock:
                culling = self._active_req_id is not None
            if not culling:
                self._refresh_settings()

            result = birdid_cli.identify_single(ns, image)
            if not result.get("success"):
                err = str(result.get("error") or "Identification failed")
                self._emit({
                    "req_id": req_id,
                    "type": "identify_done",
                    "ok": False,
                    "error": err,
                })
                return

            payload = birdid_cli.format_identify_json(image, result, top_k=top)
            with self._warm_lock:
                self._warmed.add("birdid")
            self._emit({
                "req_id": req_id,
                "type": "identify_done",
                "ok": True,
                "result": payload,
            })
        except Exception as exc:  # noqa: BLE001
            self._emit({
                "req_id": req_id,
                "type": "identify_done",
                "ok": False,
                "error": str(exc),
            })

    def _handle_recognize(self, req_id: str, msg: Dict[str, Any]) -> None:
        """
        处理外壳转来的 Lightroom 插件识鸟请求，回复内容与 4.x 的 /recognize 相同。

        参数:
        req_id (str): 请求编号
        msg (Dict[str, Any]): 含 body（插件的请求体）与 lang（界面语言）

        Answer a Lightroom plug-in request forwarded by the shell; the reply equals
        4.x's /recognize.

        Parameters:
        req_id (str): Request id
        msg (Dict[str, Any]): Carries body (the plug-in's request) and lang (UI language)
        """
        try:
            from core import birdid_api
            from tools.i18n import normalize_lang

            raw_lang = msg.get("lang")
            lang = normalize_lang(raw_lang) if isinstance(raw_lang, str) else None
            body = msg.get("body")
            # 选片进行中不重读也不改设置：会影响正在跑的那一批
            # Leave the settings alone while culling: they belong to the running batch
            with self._active_lock:
                culling = self._active_req_id is not None
            if not culling:
                self._refresh_settings()
                self._apply_language(lang)
            reply, status = birdid_api.recognize(
                body if isinstance(body, dict) else None, lang=lang, sync_region=not culling,
            )
            self._emit({"req_id": req_id, "type": "recognize_done", "ok": True,
                        "status": status, "body": reply})
        except Exception as exc:  # noqa: BLE001
            self._emit({"req_id": req_id, "type": "recognize_done", "ok": False,
                        "error": f"BirdID: {exc}"})

    def _handle_process(self, req_id: str, msg: Dict[str, Any]) -> None:
        """
        在后台工作线程内运行 `cmd_process`，使 stdin 监听循环可随时响应 `cancel`。

        Run `cmd_process` on a worker thread so the stdin loop stays responsive
        to `cancel` requests.
        """
        raw_argv = msg.get("argv")
        if not isinstance(raw_argv, list) or not raw_argv:
            self._emit({
                "req_id": req_id,
                "type": "process_exit",
                "exit_code": 1,
                "error": "missing process argv",
            })
            return

        argv = [str(a) for a in raw_argv]
        lang = msg.get("lang")

        with self._active_lock:
            # 以 req_id 判断占用：上一个任务发出 process_exit 后线程可能还没完全退出，
            # 按线程存活判断会误拒紧接着的下一个目录。
            # Busy is decided by req_id: the previous thread may still be winding down
            # right after its process_exit, and must not reject the next folder.
            if self._active_req_id is not None:
                self._emit({
                    "req_id": req_id,
                    "type": "process_exit",
                    "exit_code": 1,
                    "error": "engine worker busy",
                })
                return
            self._active_req_id = req_id
            self._active_cancel = None
            self._cancel_pending = False

        def _register_cancel(fn: Callable[[], None]) -> None:
            fire = False
            with self._active_lock:
                if self._active_req_id == req_id:
                    self._active_cancel = fn
                    fire = self._cancel_pending
                    self._cancel_pending = False
            if fire:
                fn()

        def _worker() -> None:
            exit_code = 1
            try:
                import superpicky_cli

                self._refresh_settings()
                self._apply_language(lang)

                parser = superpicky_cli.build_parser()
                parsed = parser.parse_args(argv)
                stream = _ReqTaggedStream(req_id, self._emit)
                exit_code = int(
                    superpicky_cli.cmd_process(
                        parsed,
                        jsonl_stdout=stream,
                        external_cancel_hook=_register_cancel,
                    )
                    or 0
                )
                with self._warm_lock:
                    self._warmed.add("cull")
            except SystemExit as exc:
                exit_code = int(exc.code) if isinstance(exc.code, int) else 1
            except Exception as exc:  # noqa: BLE001
                try:
                    traceback.print_exc(file=sys.stderr)
                except OSError:
                    pass
                self._emit({
                    "req_id": req_id,
                    "event": "error",
                    "message": str(exc),
                    "fatal": True,
                })
                self._emit({
                    "req_id": req_id,
                    "event": "done",
                    "status": "failed",
                })
                exit_code = 1
            finally:
                with self._active_lock:
                    if self._active_req_id == req_id:
                        self._active_req_id = None
                        self._active_cancel = None
                        self._cancel_pending = False
                self._emit({
                    "req_id": req_id,
                    "type": "process_exit",
                    "exit_code": exit_code,
                })

        th = threading.Thread(target=_worker, name=f"engine-process-{req_id}", daemon=True)
        with self._active_lock:
            self._active_thread = th
        th.start()

    def _handle_animate(self, req_id: str, msg: Dict[str, Any]) -> None:
        """
        动图分析（animate_analyze）或导出（animate_render）。与选片共用“同一时间只做一件事”，
        可用 `cancel` 停止。回复 animate_progress 若干条和一条 animate_done。

        Burst animation analysis or export. Shares the one-job-at-a-time rule with culling and
        honours `cancel`; replies with animate_progress events and one animate_done.
        """
        def _reply(**fields: Any) -> None:
            self._emit({"req_id": req_id, "type": "animate_done", **fields})

        cancel = threading.Event()

        def _cancel_animate() -> None:
            cancel.set()
            if self._animator is not None:
                self._animator.terminate_active_process()

        with self._active_lock:
            busy = self._active_req_id is not None
            if not busy:
                self._active_req_id = req_id
                self._active_cancel = _cancel_animate
                self._cancel_pending = False
        if busy:
            _reply(ok=False, error="busy")
            return

        def _worker() -> None:
            from core.animation.pipeline import FRAMING, AnimationError, Animator, Cancelled

            answer: Dict[str, Any]
            try:
                paths = msg.get("paths")
                edits = msg.get("edits") or {}
                removed = msg.get("removed") or []
                if not (isinstance(paths, list) and isinstance(edits, dict) and isinstance(removed, list)):
                    raise AnimationError("bad_request")
                orientations = msg.get("orientations") or {}
                if not isinstance(orientations, dict):
                    raise AnimationError("bad_request")
                options: Dict[str, Any] = {
                    "orientations": {str(k): tuple(v) if isinstance(v, list) else v
                                     for k, v in orientations.items()},
                    "edits": {str(k): (float(v[0]), float(v[1])) for k, v in edits.items()},
                    "removed": [str(p) for p in removed],
                    "aspect": str(msg.get("aspect") or "1:1"),
                    "framing": float(msg.get("framing") or FRAMING),
                    "on_progress": lambda done, total: self._emit(
                        {"req_id": req_id, "type": "animate_progress", "done": done, "total": total}),
                    "cancelled": cancel.is_set,
                }
                if self._animator is None:
                    self._animator = Animator()
                files = [str(p) for p in paths]
                if msg.get("cmd") == "animate_render":
                    out_dir = str(msg.get("out_dir") or "")
                    if not os.path.isabs(out_dir):
                        raise AnimationError("bad_request")
                    raw_overlays = msg.get("overlays")
                    if raw_overlays is not None and not isinstance(raw_overlays, dict):
                        raise AnimationError("bad_request")
                    overlays = {str(k): str(v) for k, v in raw_overlays.items()} if raw_overlays else None
                    fmt = str(msg.get("format") or "gif").lower()
                    path = self._animator.render(files, out_dir, long_edge=int(msg.get("long_edge") or 1080),
                                                 fps=int(msg.get("fps") or 8), fmt=fmt, overlays=overlays, **options)
                    answer = {"ok": True, "path": path}
                else:
                    answer = {"ok": True, "result": self._animator.analyze(files, **options)}
            except Cancelled:
                answer = {"ok": False, "error": "cancelled"}
            except AnimationError as exc:
                answer = {"ok": False, "error": str(exc)}
            except Exception as exc:  # noqa: BLE001
                answer = {"ok": False, "error": f"Animation: {exc}"}
            with self._active_lock:
                self._active_req_id = None
                self._active_cancel = None
                self._cancel_pending = False
            _reply(**answer)

        th = threading.Thread(target=_worker, name=f"engine-animate-{req_id}", daemon=True)
        with self._active_lock:
            self._active_thread = th
        th.start()

    def _handle_cancel(self, req_id: Optional[str]) -> None:
        """
        触发当前正在运行的 `process` 任务的取消回调；回调尚未登记时先记下，登记时补发。

        Trigger the cancel callback of the currently active `process` job; when the
        callback is not registered yet the request is remembered and fired then.
        """
        cb: Optional[Callable[[], None]] = None
        with self._active_lock:
            if self._active_req_id is not None and (
                not req_id or self._active_req_id == req_id
            ):
                cb = self._active_cancel
                if cb is None:
                    self._cancel_pending = True
        if cb is not None:
            try:
                cb()
            except Exception:
                pass

    def _cleanup(self) -> None:
        """
        退出前的确定性资源回收：取消运行中任务并清理 ExifTool 常驻子进程。

        Deterministic cleanup before exit: cancel active work and shut down
        any resident ExifTool subprocess.
        """
        # 外壳在关软件时可能强制结束没停下来的引擎，不能算显卡崩溃
        # The shell may kill an engine that does not stop in time; not a GPU crash.
        from core import gpu_guard
        gpu_guard.stand_down(final=True)
        self._handle_cancel(None)
        if self._animator is not None:
            self._animator.terminate_active_process()
        th: Optional[threading.Thread] = None
        with self._active_lock:
            th = self._active_thread
        if th is not None and th.is_alive():
            th.join(timeout=2.0)

        try:
            from tools.exiftool_manager import cleanup_exiftool
            cleanup_exiftool()
        except Exception:
            pass

    def serve_forever(self) -> int:
        """
        主事件循环：先输出 `ready` 握手帧，然后逐行消费 stdin JSON 指令直到 `shutdown` 或 EOF。

        Main loop: emits an initial `ready` handshake line, then consumes JSON
        commands line by line until `shutdown` or stdin EOF.
        """
        if sys.platform == "win32" and self._stdin is sys.stdin:
            # 主循环一直阻塞在读 stdin：子进程（ExifTool 等）若继承同一个管道会在启动时卡住，
            # 改给它们 NUL。必须在开始读之前、也在起任何子进程之前。
            # This loop blocks reading stdin; a child inheriting the same pipe (ExifTool...)
            # would stall at startup. Give children NUL before the first read.
            from tools.jsonl_events import _isolate_stdin_from_children
            _isolate_stdin_from_children()

        self._emit({"type": "ready", "pid": os.getpid()})

        for raw_line in self._stdin:
            line = raw_line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError as exc:
                self._emit({"type": "protocol_error", "error": str(exc)})
                continue

            if not isinstance(msg, dict):
                continue

            cmd = str(msg.get("cmd") or "").strip().lower()
            req_id = str(msg.get("req_id") or "")

            if cmd == "ping":
                with self._warm_lock:
                    warmed = sorted(self._warmed)
                self._emit({"req_id": req_id, "type": "pong", "warmed": warmed})
            elif cmd == "warmup":
                targets = msg.get("targets")
                target_list = [str(t) for t in targets] if isinstance(targets, list) else ["cull"]
                # Run warmup on a worker thread so `ping` / `shutdown` remain responsive.
                threading.Thread(
                    target=self._handle_warmup,
                    args=(req_id, target_list),
                    name="engine-warmup",
                    daemon=True,
                ).start()
            elif cmd == "identify":
                threading.Thread(
                    target=self._handle_identify,
                    args=(req_id, msg),
                    name=f"engine-identify-{req_id}",
                    daemon=True,
                ).start()
            elif cmd == "recognize":
                threading.Thread(
                    target=self._handle_recognize,
                    args=(req_id, msg),
                    name=f"engine-recognize-{req_id}",
                    daemon=True,
                ).start()
            elif cmd in ("animate_analyze", "animate_render"):
                self._handle_animate(req_id, {**msg, "cmd": cmd})
            elif cmd == "process":
                self._handle_process(req_id, msg)
            elif cmd == "cancel":
                self._handle_cancel(req_id or None)
            elif cmd == "shutdown":
                break
            else:
                self._emit({
                    "req_id": req_id,
                    "type": "protocol_error",
                    "error": f"unknown command: {cmd}",
                })

        self._cleanup()
        self._emit({"type": "bye"})
        return 0
