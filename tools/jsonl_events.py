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

import codecs
import errno
import io
import json
import os
import stat
import sys
import threading
import time
from typing import Any, Callable, Dict, Iterable, Optional, TextIO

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


def _ensure_utf8_stdin() -> None:
    """
    把 stdin 改为按 UTF-8 解码：外壳发给 serve 的请求是 UTF-8，而 Windows 管道默认用系统
    代码页（中文系统为 GBK），含中文的文件夹路径会变成乱码或直接解码失败。
    Decode stdin as UTF-8: the shell writes UTF-8 requests to `serve`, but a Windows pipe
    defaults to the ANSI code page (GBK on Chinese systems), which garbles or rejects
    non-ASCII folder paths.

    已是 UTF-8 时不动：读过数据的流不允许再 reconfigure。
    Left alone when already UTF-8: a stream that has been read cannot be reconfigured.
    """
    encoding = getattr(sys.stdin, "encoding", None)
    if not encoding or codecs.lookup(encoding).name == "utf-8":
        return
    try:
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    except Exception as exc:
        print(f"[CLI] stdin UTF-8 setup failed: {exc}", file=sys.stderr)


def is_broken_pipe_error(exc: BaseException, *, platform_name: Optional[str] = None) -> bool:
    """
    判断异常是否由对端关闭管道引起。

    Windows 的 UCRT 在向已关闭管道写数据时通常不抛 BrokenPipeError (Errno 32)，
    而是映射为 OSError(errno=EINVAL/22) 或 winerror 109/232。

    参数:
    exc (BaseException): 捕获到的异常对象
    platform_name (Optional[str]): 平台名覆盖（供单元测试使用），默认 sys.platform

    返回:
    bool: 是断管错误返回 True，否则返回 False

    Return True when an exception indicates a closed/broken pipe.
    On Windows, writing to a closed pipe via UCRT often raises OSError(errno=EINVAL/22)
    or winerror 109/232 instead of BrokenPipeError (Errno 32).

    Parameters:
    exc (BaseException): Caught exception
    platform_name (Optional[str]): Platform override for tests; defaults to sys.platform

    Return:
    bool: True if the error represents a broken pipe
    """
    if isinstance(exc, BrokenPipeError):
        return True
    if not isinstance(exc, OSError):
        return False
    if exc.errno == errno.EPIPE:
        return True
    plat = sys.platform if platform_name is None else platform_name
    if plat == "win32":
        if exc.errno == errno.EINVAL:
            return True
        if getattr(exc, "winerror", None) in (109, 232):
            return True
    return False


class _SafeDiagnosticStream:
    """
    诊断输出流（sys.stderr）的安全包装器：对端意外关闭管道时不抛出断管异常，
    避免诊断 print() 把主选片任务打崩。

    Resilient wrapper for diagnostic streams (sys.stderr): swallows broken-pipe
    errors (including Windows Errno 22) so diagnostic print() calls never abort
    a culling job.
    """

    def __init__(self, stream: TextIO) -> None:
        self._stream = stream
        self._broken = False

    def write(self, data: str) -> int:
        """
        安全写入文本；管道已断开时静默丢弃并返回写入长度。

        参数:
        data (str): 待写入文本

        返回:
        int: 写入的字符数

        Write text safely; silently drop output once the pipe is broken.
        """
        if self._broken:
            return len(data)
        try:
            return self._stream.write(data)
        except OSError as exc:
            if is_broken_pipe_error(exc):
                self._broken = True
                return len(data)
            raise

    def writelines(self, lines: Iterable[str]) -> None:
        """
        安全写入多行文本；管道已断开时静默丢弃。

        Write multiple lines safely; silently drop once the pipe is broken.
        """
        if self._broken:
            return
        try:
            self._stream.writelines(lines)
        except OSError as exc:
            if is_broken_pipe_error(exc):
                self._broken = True
                return
            raise

    def flush(self) -> None:
        """
        安全刷新缓冲；管道已断开时静默跳过。

        Flush safely; silently skip once the pipe is broken.
        """
        if self._broken:
            return
        try:
            self._stream.flush()
        except OSError as exc:
            if is_broken_pipe_error(exc):
                self._broken = True
                return
            raise

    def __getattr__(self, name: str) -> Any:
        return getattr(self._stream, name)


def wrap_safe_diagnostic_stream(stream: TextIO) -> TextIO:
    """
    幂等地为诊断输出流套上断管保护包装器。

    参数:
    stream (TextIO): 原始文本流

    返回:
    TextIO: 具备断管保护的文本流

    Idempotently wrap a diagnostic text stream with broken-pipe protection.
    """
    if isinstance(stream, _SafeDiagnosticStream):
        return stream
    return _SafeDiagnosticStream(stream)  # type: ignore[return-value]


def ensure_cli_stdio() -> TextIO:
    """
    确保 CLI 模式下 stdin/stdout/stderr 均为 UTF-8，即使在 Windows 窗口模式打包体中通过管道启动。
    Ensure stdin/stdout/stderr are UTF-8 in CLI mode, including Windows windowed builds launched via pipes.

    返回 / Returns:
        TextIO: 规范化后的真实 stdout 文本流 / The normalized real stdout text stream.
    """
    sys.stdout = _normalize_utf8_stream(sys.stdout, 1, "w")
    if isinstance(sys.stderr, _SafeDiagnosticStream):
        if not sys.stderr._broken:
            sys.stderr._stream = _normalize_utf8_stream(sys.stderr._stream, 2, "w")
    else:
        sys.stderr = wrap_safe_diagnostic_stream(_normalize_utf8_stream(sys.stderr, 2, "w"))
    _ensure_utf8_stdin()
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
        self._last_preview_ts: Optional[float] = None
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

    def emit_preview(
        self,
        image: str,
        *,
        focus: Optional[str] = None,
        rating: Optional[int] = None,
        file: Optional[str] = None,
        min_interval: float = 0.25,
    ) -> bool:
        """
        发送实时 YOLO 鸟体裁剪预览事件（默认限流 4 fps，避免影响处理吞吐）。
        Emit a live YOLO bird-crop preview event (throttled to ~4 fps by default).
        """
        now = self._clock()
        with self._lock:
            if (
                self._last_preview_ts is not None
                and (now - self._last_preview_ts) < max(0.0, float(min_interval))
            ):
                return False
            self._last_preview_ts = now
            payload: Dict[str, Any] = {
                "event": "preview",
                "image": image,
            }
            if focus:
                payload["focus"] = str(focus)
            if rating is not None:
                payload["rating"] = int(rating)
            if file:
                payload["file"] = str(file)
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


# 子进程用的 NUL 句柄（进程存活期间一直开着）；None 表示还没做隔离。
# NUL handle given to child processes (kept open for the life of the process); None = not done.
_CHILD_STDIN_NUL_FD: Optional[int] = None


def _isolate_stdin_from_children() -> bool:
    """
    Windows 专用：不让本进程之后启动的子进程继承真实 stdin，改给它们 NUL。

    原因：Windows 上同步打开的管道 / 控制台句柄，其 I/O 在同一文件对象上是串行的。
    取消监听线程阻塞在 stdin.readline() 时，任何继承了这个 stdin 的子进程（exiftool -ver、
    attrib、RAW 预览提取等）启动时查询该句柄都会一直等下去，表现为
    「ExifTool timeout (5s) / ExifTool不可用」（5.0.0-rc1 外壳选片实测）。

    做法（不动 fd 0，监听线程照旧读 sys.stdin）：
    1. fd 0 的系统句柄设为不可继承，子进程不再拿到外壳的管道；
    2. 打开一个 NUL 句柄并一直开着，用 SetStdHandle 设为进程的 STD_INPUT_HANDLE——
       subprocess 给子进程的默认 stdin 取自这里（不是 fd 0）。
    不用 os.dup2：UCRT 的 dup2 只在认定是控制台程序时才顺带 SetStdHandle，PyInstaller
    引导程序不声明，打包版里 STD_INPUT_HANDLE 会留着已关闭的旧句柄，子进程报
    「WinError 6 句柄无效」（CI 实测）。
    任何一步失败都还原并返回 False，调用方照旧工作（stderr 记一行，注明组件 StdinCancel）。
    macOS / Linux 的读不会这样阻塞别的进程，不走这里。

    返回:
    bool: 隔离已生效（含先前已生效）返回 True；没有可用的 stdin 或失败返回 False

    Windows only: stop child processes started from now on from inheriting the real stdin;
    give them NUL instead. While the cancel listener blocks in stdin.readline(), any child
    that inherits that synchronous handle (exiftool -ver, attrib, RAW preview extraction...)
    stalls at startup ("ExifTool timeout (5s)", seen with the 5.0.0-rc1 shell). Steps, with
    fd 0 left alone so the listener still reads sys.stdin: make fd 0's OS handle
    non-inheritable, then open a NUL handle that stays open and make it the process
    STD_INPUT_HANDLE via SetStdHandle, which is where subprocess takes a child's default
    stdin from. os.dup2 is not used: the UCRT only calls SetStdHandle from dup2 for programs
    it knows are console apps, which the PyInstaller bootloader does not declare, so the
    packaged engine kept a stale closed handle ("WinError 6", seen in CI). Any failure is
    rolled back and returns False; the caller carries on as before.

    Returns:
    bool: True when isolation is in effect (now or already), False if there is no usable
        stdin or a step failed.
    """
    global _CHILD_STDIN_NUL_FD
    if _CHILD_STDIN_NUL_FD is not None:
        return True
    try:
        os.fstat(0)
    except OSError:
        return False  # 没有 stdin（如窗口模式）/ no stdin at all (e.g. windowed mode)

    import ctypes
    import msvcrt

    nul_fd: Optional[int] = None
    was_inheritable: Optional[bool] = None
    try:
        was_inheritable = os.get_inheritable(0)
        os.set_inheritable(0, False)
        nul_fd = os.open(os.devnull, os.O_RDONLY)
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.SetStdHandle.argtypes = (ctypes.c_uint32, ctypes.c_void_p)
        kernel32.SetStdHandle.restype = ctypes.c_int
        std_input_handle = ctypes.c_uint32(-10 & 0xFFFFFFFF)  # STD_INPUT_HANDLE
        if not kernel32.SetStdHandle(std_input_handle, ctypes.c_void_p(msvcrt.get_osfhandle(nul_fd))):
            raise ctypes.WinError(ctypes.get_last_error())
        _CHILD_STDIN_NUL_FD = nul_fd
        return True
    except Exception as exc:  # noqa: BLE001 - 任何失败都还原 / roll back on any failure
        if nul_fd is not None:
            try:
                os.close(nul_fd)
            except OSError:
                pass
        if was_inheritable is not None:
            try:
                os.set_inheritable(0, was_inheritable)
            except OSError:
                pass
        print(f"StdinCancel: could not isolate stdin from child processes: {exc}", file=sys.stderr)
        return False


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

    Windows 上不传 stream 时，先让之后启动的子进程拿 NUL 当 stdin、不再继承真实 stdin
    （见 _isolate_stdin_from_children），监听线程照旧读 sys.stdin。
    On Windows without `stream`, child processes started afterwards get NUL as stdin
    instead of inheriting the real one (see _isolate_stdin_from_children); the listener
    still reads sys.stdin.

    参数 / Parameters:
        on_cancel (Callable[[], None]): 取消回调 / Cancellation callback
        stream (Optional[TextIO]): 可选输入流（测试用；默认使用 sys.stdin）

    返回 / Returns:
        threading.Event: 停止标记事件 / Stop-flag event
    """
    stop_event = threading.Event()
    if stream is None and sys.platform == "win32":
        # Windows：子进程改拿 NUL，别被阻塞中的读卡住（见 _isolate_stdin_from_children）。
        # Windows: children get NUL so the blocked read cannot stall them.
        _isolate_stdin_from_children()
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
