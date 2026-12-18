# -*- coding: utf-8 -*-
"""
处理期间防止电脑休眠（无 Qt 依赖），供命令行选片用（Birdsville 调用的就是它）。

- macOS：启动 ``caffeinate -i -w <本进程号>``。``-i`` 阻止空闲休眠；``-w`` 让 caffeinate 在本进程
  退出时自己结束，所以即使引擎崩溃或被强杀也不会留下常驻的 caffeinate（CLAUDE.md：外部进程
  必须确定性清理）。正常结束时再主动 terminate。屏幕照常可以关（不加 ``-d``），处理不受影响。
- Windows：``SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)``，这个标记属于调用线程，
  线程 / 进程结束自动失效；正常结束时用 ``ES_CONTINUOUS`` 清掉。必须在同一线程开和关。
- 其他平台：什么也不做。

失败一律不影响处理，只返回原因，由调用方写一行日志（组件名 ``KeepAwake``）。

Keep the computer awake while processing (Qt-free), used by CLI culling,
which Birdsville runs. macOS uses ``caffeinate -i -w <pid>`` so it dies with
the engine even on a crash; Windows sets a thread execution state that
clears itself when the thread / process ends. Failures never stop processing.
"""

from __future__ import annotations

import os
import subprocess
import sys
from types import TracebackType
from typing import Optional, Type

# Windows SetThreadExecutionState 标志 / flags
ES_CONTINUOUS = 0x80000000
ES_SYSTEM_REQUIRED = 0x00000001


class KeepAwake:
    """
    防休眠上下文管理器：``with KeepAwake() as ka: ...``；``ka.active`` 表示是否生效，
    ``ka.error`` 是失败原因（成功或不支持时为 None）。

    A context manager keeping the machine awake; ``active`` tells whether it
    took effect and ``error`` holds the failure reason.
    """

    def __init__(self, platform_name: Optional[str] = None) -> None:
        """
        参数:
        platform_name (Optional[str]): 平台名（测试用），默认 sys.platform

        Parameters:
        platform_name (Optional[str]): platform override for tests; defaults to sys.platform
        """
        self.platform = platform_name or sys.platform
        self.active = False
        self.error: Optional[str] = None
        self._proc: Optional[subprocess.Popen] = None
        self._win_set = False

    def start(self) -> bool:
        """
        开启防休眠。

        返回:
        bool: 是否生效

        Turn keep-awake on; returns whether it took effect.
        """
        try:
            if self.platform == "darwin":
                self._proc = subprocess.Popen(
                    ["caffeinate", "-i", "-w", str(os.getpid())],
                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                self.active = True
            elif self.platform == "win32":
                import ctypes

                prev = ctypes.windll.kernel32.SetThreadExecutionState(
                    ES_CONTINUOUS | ES_SYSTEM_REQUIRED)
                # 返回 0 表示失败 / zero means failure
                if prev == 0:
                    self.error = "SetThreadExecutionState returned 0"
                else:
                    self._win_set = True
                    self.active = True
        except Exception as exc:  # noqa: BLE001  防休眠失败不影响处理 / never fatal
            self.error = f"{type(exc).__name__}: {exc}"
            self.active = False
        return self.active

    def stop(self) -> None:
        """
        解除防休眠；可重复调用。

        Release keep-awake; safe to call more than once.
        """
        proc, self._proc = self._proc, None
        if proc is not None:
            try:
                proc.terminate()
                proc.wait(timeout=2)
            except Exception:  # noqa: BLE001
                try:
                    proc.kill()
                    proc.wait(timeout=2)
                except Exception:  # noqa: BLE001
                    pass
        if self._win_set:
            self._win_set = False
            try:
                import ctypes

                ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS)
            except Exception:  # noqa: BLE001
                pass
        self.active = False

    def __enter__(self) -> "KeepAwake":
        self.start()
        return self

    def __exit__(self, exc_type: Optional[Type[BaseException]], exc: Optional[BaseException],
                 tb: Optional[TracebackType]) -> None:
        self.stop()
