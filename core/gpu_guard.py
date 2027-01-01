# -*- coding: utf-8 -*-
"""
显卡异常退出保护（无 Qt 依赖）：上次用显卡时进程被直接带崩，下次自动打开「只用 CPU」。

core.onnx_runtime 已能处理「显卡报错」：当场换 CPU。但显卡驱动崩溃时进程可能直接消失，
Python 来不及处理，重开后又先用显卡、再崩一次（2026-12-28 RX 590 用户反馈）。

做法：显卡（DirectML）干活期间，在配置目录放一个标记文件并一直锁着它；空闲几秒、正常
退出、Python 报错退出、用户取消或关软件时删掉。进程崩溃时来不及删，锁则由系统自动释放。
所以「有内容、又锁得上」的标记 = 上次用显卡时异常退出。

- 用文件锁而不是进程号判断对方是否还活着：进程号会被重复使用。
- 取消 / 关软件后外壳可能强制结束没停下来的引擎，那不是显卡崩溃：收到取消就先撤标记
  （stand_down），并且不再放新的，直到这次任务结束（begin_job）。
- 断电、死机重启、在任务管理器里结束进程也会留下标记，无法与驱动崩溃区分，同样按异常
  退出处理。结果只是打开一个用户看得见、随时能关的设置，并在处理日志里说明。
- 本模块任何一步失败都不影响推理。

Crash guard for GPU inference (Qt-free): when the process died while the GPU was
working, the next run turns the "CPU only" setting on. While DirectML works, a marker
file in the config folder is kept locked; it is removed when the GPU goes idle, on any
regular exit and when the user cancels or quits. A crash leaves it behind and the OS
drops the lock, so a non-empty marker that can be locked means an abnormal exit. Power
loss or ending the process in Task Manager looks the same and is treated the same; the
outcome is a visible setting the user can turn off. Failures here never affect inference.
"""

from __future__ import annotations

import contextlib
import os
import threading
import time
from pathlib import Path
from typing import IO, Iterator, Optional

# 标记文件名 = 前缀 + 进程号 / Marker file name = prefix + pid.
MARKER_PREFIX = "gpu_active_"
# 显卡空闲这么久就撤掉标记：选片中途不反复建删，挂着不用的常驻引擎也不留标记
# （否则关机时被系统结束会误判）。
# Idle time before the marker is removed: no churn while culling, and an idle resident
# engine ended by a system shutdown is not mistaken for a crash.
IDLE_SECONDS = 3.0
# Windows 的文件锁会挡住别人读被锁的字节，所以锁在内容之后的位置
# Windows locks block reads of the locked bytes, so lock past the content.
_LOCK_OFFSET = 1024


def _try_lock(fh: IO[bytes]) -> bool:
    """
    给已打开的文件加独占锁，不等待；被别的进程锁着时返回 False。
    Take an exclusive lock without waiting; False when another process holds it.
    """
    try:
        if os.name == "nt":
            import msvcrt

            fh.seek(_LOCK_OFFSET)
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except OSError:
        return False


def _config_dir() -> Path:
    """标记文件所在目录 = 配置文件所在目录 / Markers live next to the config file."""
    from advanced_config import get_advanced_config

    return Path(get_advanced_config().config_file).resolve().parent


class GpuGuard:
    """
    一个进程的显卡标记与「上次是否异常退出」的检查结果。
    One process's GPU marker plus the result of the previous-crash check.
    """

    def __init__(self, idle_seconds: float = IDLE_SECONDS) -> None:
        """
        参数 / Parameters:
            idle_seconds (float): 空闲多久撤标记 / Idle time before the marker is removed.
        """
        self._idle = idle_seconds
        self._lock = threading.RLock()
        self._check_lock = threading.Lock()
        self._fh: Optional[IO[bytes]] = None
        self._path: Optional[Path] = None
        self._running = 0
        self._last_used = 0.0
        self._suspended = False
        self._final = False
        self._hooked = False
        self._crashed: Optional[bool] = None
        self._notice = False
        # 发现异常退出但设置没存上时，本进程仍只用 CPU / CPU for this process if saving failed.
        self.force_cpu = False

    # ── 标记 / Marker ───────────────────────────────────────────────────

    def _arm(self) -> None:
        """放标记（调用方持锁）/ Create the marker (caller holds the lock)."""
        if self._fh is not None or self._suspended:
            return
        path = _config_dir() / f"{MARKER_PREFIX}{os.getpid()}"
        fh = open(path, "w+b")
        # 先锁再写内容：别的进程看到空文件就知道还没准备好 / Lock first, then write.
        if not _try_lock(fh):
            fh.close()
            return
        fh.seek(0)
        fh.write(b"1")
        fh.flush()
        # 驱动崩溃可能连带整机重启，落盘才留得下 / Survive a driver crash that reboots the PC.
        os.fsync(fh.fileno())
        self._fh, self._path = fh, path
        if not self._hooked:
            from tools.exit_hooks import register

            register(self.stand_down)
            self._hooked = True
        threading.Thread(target=self._watch_idle, args=(fh,), name="gpu-guard-idle",
                         daemon=True).start()

    def _disarm(self) -> None:
        """撤标记（调用方持锁）/ Remove the marker (caller holds the lock)."""
        fh, path = self._fh, self._path
        self._fh = self._path = None
        if fh is None or path is None:
            return
        with contextlib.suppress(OSError):
            # 先清空：万一删不掉，空文件也不会被当成异常退出 / Empty it in case unlink fails.
            fh.truncate(0)
        with contextlib.suppress(OSError):
            fh.close()
        with contextlib.suppress(OSError):
            path.unlink()

    def _watch_idle(self, fh: IO[bytes]) -> None:
        """空闲够久就撤标记，随后线程结束 / Remove the marker once idle, then end."""
        while True:
            time.sleep(self._idle / 2)
            with self._lock:
                if self._fh is not fh:
                    return
                if self._running == 0 and time.monotonic() - self._last_used >= self._idle:
                    self._disarm()
                    return

    @contextlib.contextmanager
    def gpu_work(self) -> Iterator[None]:
        """
        包住一次显卡操作（推理、建会话）。标记出任何问题都不影响里面的操作。
        Wraps one GPU operation; marker problems never affect it.
        """
        with self._lock:
            self._running += 1
            with contextlib.suppress(Exception):
                self._arm()
        try:
            yield
        finally:
            with self._lock:
                self._running -= 1
                self._last_used = time.monotonic()

    def stand_down(self, final: bool = False) -> None:
        """
        用户取消、关软件或进程正常退出：撤标记并暂停放新标记。

        参数:
        final (bool): 进程就要退出，之后 begin_job 也不再恢复

        Cancel, quit or regular exit: remove the marker and stop creating new ones.
        With final=True not even begin_job resumes them.
        """
        with self._lock:
            self._suspended = True
            self._final = self._final or final
            self._disarm()

    def begin_job(self) -> None:
        """恢复放标记（新任务开始，或取消的任务已停下）/ Resume marking."""
        with self._lock:
            if not self._final:
                self._suspended = False

    # ── 上次异常退出 / Previous crash ───────────────────────────────────

    def check_previous_crash(self) -> bool:
        """
        查有没有上次留下的标记；有就打开「只用 CPU」并存盘。每个进程只查一次。

        返回:
        bool: 上次用显卡时异常退出为 True

        Look for a leftover marker once per process; if found, turn "CPU only" on and
        save it. Returns True when the previous GPU run ended abnormally.
        """
        with self._check_lock:
            if self._crashed is None:
                self._crashed = False
                try:
                    self._crashed = self._scan()
                except Exception as exc:  # noqa: BLE001 — 检查失败不影响推理 / never block inference
                    print(f"[GPU] 异常退出检查失败 / crash check failed: {exc}")
            return self._crashed

    def _scan(self) -> bool:
        """查标记并处理，返回是否发现异常退出 / Scan markers and act; True when one is stale."""
        stale = []
        for path in _config_dir().glob(MARKER_PREFIX + "*"):
            if path == self._path:
                continue
            try:
                with open(path, "r+b") as fh:
                    if _try_lock(fh):
                        fh.seek(0)
                        if fh.read(1):
                            stale.append(path)
            except OSError:
                continue
        if not stale:
            return False

        saved = self._turn_cpu_only_on()
        self.force_cpu = not saved
        self._notice = True
        message = ("[GPU] 上次用显卡时程序异常退出，已自动打开「只用 CPU」 / "
                   "the last run ended abnormally while using the GPU; CPU only is now on"
                   + ("" if saved else "（设置没能保存，仅本次有效 / not saved, this run only）"))
        print(message)
        with contextlib.suppress(Exception):
            from tools.system_logger import write_diagnostic

            write_diagnostic(message)
        if saved:
            # 存好了才删，存不上就留着下次再试 / Keep the evidence until the setting is saved.
            for path in stale:
                with contextlib.suppress(OSError):
                    path.unlink()
        return True

    @staticmethod
    def _turn_cpu_only_on() -> bool:
        """
        存盘并更新本进程的设置。用磁盘上的最新内容改，不把命令行的临时覆盖写进文件；
        配置文件读不出时不写，免得用默认值盖掉用户设置。
        Save the setting on top of what is on disk (never this run's temporary overrides);
        an unreadable config file is left alone.
        """
        from advanced_config import AdvancedConfig, get_advanced_config

        shared = get_advanced_config()
        shared.set_cpu_only(True)
        fresh = AdvancedConfig(config_file=shared.config_file)
        if not fresh.reload():
            return False
        fresh.set_cpu_only(True)
        return bool(fresh.save())

    def take_notice(self) -> bool:
        """有没有还没告诉用户的自动切换；取一次就清 / One-time notice for the user."""
        notice, self._notice = self._notice, False
        return notice


_GUARD = GpuGuard()


def gpu_work() -> "contextlib.AbstractContextManager[None]":
    """包住一次显卡操作，见 GpuGuard.gpu_work / Wrap one GPU operation."""
    return _GUARD.gpu_work()


def stand_down(final: bool = False) -> None:
    """撤标记并暂停，见 GpuGuard.stand_down / Remove the marker and pause."""
    _GUARD.stand_down(final)


def begin_job() -> None:
    """恢复放标记，见 GpuGuard.begin_job / Resume marking."""
    _GUARD.begin_job()


def check_previous_crash() -> bool:
    """查上次是否异常退出，见 GpuGuard.check_previous_crash / Check for a previous crash."""
    return _GUARD.check_previous_crash()


def take_notice() -> bool:
    """取一次性提示，见 GpuGuard.take_notice / Take the one-time notice."""
    return _GUARD.take_notice()


def cpu_only() -> bool:
    """
    现在是否只能用 CPU：用户打开了设置，或本进程发现上次异常退出但设置没存上。

    返回:
    bool: 只用 CPU 为 True；设置读不出时为 False

    Whether only the CPU may be used: the setting is on, or a crash was found but the
    setting could not be saved. False when the settings cannot be read.
    """
    if _GUARD.force_cpu:
        return True
    try:
        from advanced_config import get_advanced_config

        return bool(get_advanced_config().cpu_only)
    except Exception:  # noqa: BLE001
        return False
