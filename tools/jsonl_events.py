#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
JSON Lines 事件输出与 stdin 取消监听模块。
JSON Lines event emitter and stdin cancel listener for machine-readable CLI integration.

供外部调用方（如 Birdsville）通过子进程管道调用 `SuperPicky --cli process --jsonl` 时，
稳定接收 UTF-8 编码的逐行 JSON 事件并通过 stdin 发送取消指令。
Used by external callers (e.g. Birdsville) invoking `SuperPicky --cli process --jsonl`
over subprocess pipes to receive line-delimited UTF-8 JSON events and request
cooperative cancellation via stdin.
"""

from __future__ import annotations

import io
import json
import os
import stat
import sys
import threading
import time
from typing import Any, Callable, Dict, Optional, TextIO

# CLI JSONL 协议版本号 / CLI JSONL protocol API version
JSONL_API_VERSION = 1

# progress 事件节流间隔（秒）：最多每秒 10 条 / Progress throttle interval (max 10/s)
DEFAULT_PROGRESS_INTERVAL_SEC = 0.1


def _reopen_fd_utf8(fd: int, mode: str) -> Optional[TextIO]:
    """
    尝试从底层文件描述符重新打开 UTF-8 文本流（用于 Windows 无控制台打包模式）。
    Try reopening an OS file descriptor as a UTF-8 text stream (for Windows windowed builds).

    参数 / Parameters:
        fd (int): 文件描述符编号（0=stdin, 1=stdout, 2=stderr）
        mode (str): 打开模式（"r" 或 "w"）

    返回 / Returns:
        Optional[TextIO]: 成功返回文本流，失败返回 None
    """
    try:
        os.fstat(fd)
        return os.fdopen(fd, mode, encoding="utf-8", errors="replace", buffering=1, closefd=False)
    except OSError:
        return None


def _normalize_utf8_stream(stream: Optional[TextIO], fd: int, mode: str) -> TextIO:
    """
    将标准流规范化为 UTF-8；若为 None（Windows PyInstaller 窗口模式）则从 fd 恢复。
    Normalize a standard stream to UTF-8; if None (Windows PyInstaller windowed mode),
    reopen it from the underlying OS file descriptor before falling back to devnull.
    """
    if stream is None:
        reopened = _reopen_fd_utf8(fd, mode)
        if reopened is not None:
            return reopened
        return open(os.devnull, mode, encoding="utf-8", errors="replace")

    try:
        stream.reconfigure(encoding="utf-8", errors="replace")
        return stream
    except Exception:
        pass

    buffer = getattr(stream, "buffer", None)
    if buffer is not None:
        try:
            return io.TextIOWrapper(buffer, encoding="utf-8", errors="replace", line_buffering=True)
        except Exception:
            pass

    return stream


def ensure_cli_stdio() -> TextIO:
    """
    确保 CLI 模式下 stdout/stderr 均为 UTF-8，即使在 Windows 窗口模式打包体中通过管道启动。
    Ensure stdout/stderr are UTF-8 in CLI mode, including Windows windowed builds launched via pipes.

    返回 / Returns:
        TextIO: 规范化后的真实 stdout 文本流 / The normalized real stdout text stream.
    """
    sys.stdout = _normalize_utf8_stream(sys.stdout, 1, "w")
    sys.stderr = _normalize_utf8_stream(sys.stderr, 2, "w")
    return sys.stdout


class JsonlEmitter:
    """
    线程安全的 JSON Lines 事件发射器：每行 UTF-8 JSON、立即 flush、节流 progress，并保证 done 幂等。
    Thread-safe JSON Lines event emitter: UTF-8 per line, immediate flush, throttled
    progress, and idempotent done emission.
    """

    def __init__(
        self,
        stream: TextIO,
        *,
        min_progress_interval: float = DEFAULT_PROGRESS_INTERVAL_SEC,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """
        初始化事件发射器 / Initialize the emitter.

        参数 / Parameters:
            stream (TextIO): 真实 stdout 文本流 / Real stdout text stream
            min_progress_interval (float): progress 最小发送间隔（秒）/ Min interval between progress events
            clock (Callable[[], float]): 单调时钟函数（便于测试注入）/ Monotonic clock function
        """
        self._stream = stream
        self._min_progress_interval = max(0.0, float(min_progress_interval))
        self._clock = clock
        self._lock = threading.Lock()
        self._last_progress_ts: Optional[float] = None
        self._last_stage: str = ""
        self._done_emitted = False

    @property
    def done_emitted(self) -> bool:
        """是否已经发送过 done 事件 / Whether a done event has been emitted."""
        with self._lock:
            return self._done_emitted

    def emit_raw(self, payload: Dict[str, Any]) -> None:
        """
        写入一条 JSONL 事件并立即 flush。
        Write one JSONL event and flush immediately.
        """
        line = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
        with self._lock:
            self._stream.write(line)
            self._stream.flush()

    def emit_start(self, version: str, directory: str, total: int) -> None:
        """发送 start 事件 / Emit the start event."""
        self.emit_raw(
            {
                "event": "start",
                "api": JSONL_API_VERSION,
                "version": version,
                "dir": directory,
                "total": max(0, int(total)),
            }
        )

    def emit_progress(
        self,
        done: int,
        total: int,
        current: str = "",
        stage: str = "",
        *,
        force: bool = False,
    ) -> bool:
        """
        发送 progress 事件（受节流控制，最多每秒 10 条）。
        Emit a progress event (throttled to at most 10/sec unless forced or stage changes).

        返回 / Returns:
            bool: 实际发送返回 True，被节流跳过返回 False
        """
        now = self._clock()
        with self._lock:
            stage_changed = bool(stage) and stage != self._last_stage
            is_final = total > 0 and done >= total
            if (
                not force
                and not stage_changed
                and not is_final
                and self._last_progress_ts is not None
                and (now - self._last_progress_ts) < self._min_progress_interval
            ):
                return False
            self._last_progress_ts = now
            if stage:
                self._last_stage = stage
            payload: Dict[str, Any] = {
                "event": "progress",
                "done": max(0, int(done)),
                "total": max(0, int(total)),
                "current": current,
            }
            if stage:
                payload["stage"] = stage
            line = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
            self._stream.write(line)
            self._stream.flush()
            return True

    def emit_warning(self, message: str, file: Optional[str] = None) -> None:
        """发送 warning 事件 / Emit a warning event."""
        payload: Dict[str, Any] = {"event": "warning", "message": str(message)}
        if file:
            payload["file"] = file
        self.emit_raw(payload)

    def emit_error(
        self,
        message: str,
        *,
        fatal: bool = False,
        file: Optional[str] = None,
        code: Optional[str] = None,
    ) -> None:
        """
        发送 error 事件 / Emit an error event.

        参数 / Parameters:
            message (str): 已翻译、写明出错模块的文字 / Translated message naming the component
            fatal (bool): 是否致命 / Whether the error is fatal
            file (Optional[str]): 相关文件 / Related file
            code (Optional[str]): 可选的英文短标识（unknown_key、bad_lang 等），供调用方
                按情况处理 / Optional short English code for the caller to branch on
        """
        payload: Dict[str, Any] = {
            "event": "error",
            "message": str(message),
            "fatal": bool(fatal),
        }
        if file:
            payload["file"] = file
        if code:
            payload["code"] = code
        self.emit_raw(payload)

    def emit_done(
        self,
        status: str,
        *,
        report_db: Optional[str] = None,
        summary: Optional[Dict[str, Any]] = None,
    ) -> bool:
        """
        发送 done 事件（幂等，只发送一次）。
        Emit the terminal done event (idempotent; emitted at most once).

        参数 / Parameters:
            status (str): "ok" | "paused" | "failed"
            report_db (Optional[str]): report.db 绝对路径
            summary (Optional[Dict[str, Any]]): 可选统计摘要

        返回 / Returns:
            bool: 首次发送返回 True，重复调用返回 False
        """
        with self._lock:
            if self._done_emitted:
                return False
            self._done_emitted = True
            payload: Dict[str, Any] = {"event": "done", "status": status}
            if report_db:
                payload["report_db"] = report_db
            if summary is not None:
                payload["summary"] = summary
            line = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
            self._stream.write(line)
            self._stream.flush()
            return True


def _eof_means_caller_gone(stream: TextIO) -> bool:
    """
    判断 stdin 读到 EOF 是否意味着「调用方已退出」。

    只有管道 / 套接字的 EOF 表示另一端（如 Birdsville）关闭或崩溃，应当取消任务；
    stdin 接 /dev/null（定时任务、不接 stdin 的调用方、部分 agent 工具）、普通文件或
    终端时，EOF 是常态，不能据此取消。拿不到文件描述符的内存流（测试用）沿用「EOF 即取消」。

    参数:
    stream (TextIO): stdin 文本流

    返回:
    bool: EOF 应视为取消时返回 True

    Whether EOF on stdin means the caller is gone: only for a pipe or socket.
    /dev/null, regular files and terminals hit EOF normally and must not cancel.
    In-memory streams without a descriptor (tests) keep "EOF cancels".
    """
    try:
        mode = os.fstat(stream.fileno()).st_mode
    except (AttributeError, OSError, ValueError, io.UnsupportedOperation):
        return True
    return stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode)


def start_stdin_cancel_listener(
    on_cancel: Callable[[], None],
    *,
    stream: Optional[TextIO] = None,
) -> threading.Event:
    """
    在后台守护线程监听 stdin：收到 `cancel` 行，或 stdin 是管道且读到 EOF（调用方已退出）
    时触发 `on_cancel`。stdin 接 /dev/null 等非管道时 EOF 只结束监听，不取消。
    Listen to stdin on a daemon thread: invoke `on_cancel` on a `cancel` line,
    or on EOF when stdin is a pipe (the caller exited). EOF on a non-pipe stdin
    such as /dev/null only ends the listener.

    调用方在任务正常结束前应调用返回值的 `.set()`，避免结束时关闭管道误触取消。
    Callers should `.set()` the returned Event before normal exit so closing the pipe
    after completion does not trigger cancellation.

    参数 / Parameters:
        on_cancel (Callable[[], None]): 取消回调 / Cancellation callback
        stream (Optional[TextIO]): 可选输入流（测试用；默认使用 sys.stdin）

    返回 / Returns:
        threading.Event: 停止标记事件 / Stop-flag event
    """
    stop_event = threading.Event()
    target_stream = stream if stream is not None else sys.stdin
    if target_stream is None:
        target_stream = _reopen_fd_utf8(0, "r")

    if target_stream is None:
        return stop_event

    eof_cancels = _eof_means_caller_gone(target_stream)

    def _reader() -> None:
        try:
            while not stop_event.is_set():
                line = target_stream.readline()
                if stop_event.is_set():
                    return
                if line == "":
                    if eof_cancels:
                        on_cancel()
                    return
                if line.strip().lower() == "cancel":
                    on_cancel()
                    return
        except Exception:
            if not stop_event.is_set():
                on_cancel()

    thread = threading.Thread(target=_reader, name="cli-stdin-cancel", daemon=True)
    thread.start()
    return stop_event
