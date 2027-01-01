# -*- coding: utf-8 -*-
"""
回归测试：stdin 取消监听线程不能让引擎启动的子进程卡住（Windows 5.0.0-rc1 现场问题）。

背景：外壳以「stdin 管道一直开着」的方式启动引擎（发 `cancel` 用），引擎在 `--jsonl` 模式下
起一个后台线程阻塞读 stdin。Windows 上同步句柄的 I/O 是串行的：读一直挂着时，任何继承了
这个 stdin 句柄的子进程（exiftool -ver、attrib、RAW 预览提取……）启动时查询该句柄都会被卡住，
表现为「ExifTool不可用 / ExifTool timeout (5s)」，选片直接失败。CI 的检查脚本用 DEVNULL
启动引擎，所以没测出来。

本测试按外壳的方式启动一个子 Python（stdin=PIPE 且不关），子进程里启动真实的监听器，
再起一个孙进程，要求孙进程在超时内跑完；随后确认监听器仍能收到 `cancel` 与管道 EOF。

Regression test: the stdin cancel listener must not make child processes hang (Windows
5.0.0-rc1 field bug). The shell starts the engine with stdin kept open as a pipe; the
listener thread blocks reading it, and on Windows any child that inherits that handle stalls
at startup. This test launches a Python child the way the shell does, starts the real
listener there, spawns a grandchild that must finish in time, and checks that `cancel` and
pipe EOF still reach the listener.
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent

# 子进程脚本：启动监听器后起孙进程，打印结果，再等待取消信号。
# Child script: start the listener, spawn a grandchild, report, then wait for cancel.
CHILD_CODE = r"""
import subprocess, sys, threading, time
sys.path.insert(0, sys.argv[1])
from tools.jsonl_events import start_stdin_cancel_listener

cancelled = threading.Event()
start_stdin_cancel_listener(cancelled.set)
time.sleep(0.5)  # 让监听线程进入阻塞读 / let the reader block on stdin
if sys.platform == "win32":
    # 进程的 STD_INPUT_HANDLE 必须是 NUL（字符设备，FILE_TYPE_CHAR=2），而不是外壳的管道；
    # 打包版不能靠 CRT 的 dup2 顺带更新它（CI 实测 WinError 6）。
    # STD_INPUT_HANDLE must be NUL (a character device), not the shell's pipe.
    import ctypes
    k32 = ctypes.WinDLL("kernel32")
    k32.GetStdHandle.restype = ctypes.c_void_p
    k32.GetFileType.argtypes = (ctypes.c_void_p,)
    print("STDTYPE:" + str(k32.GetFileType(k32.GetStdHandle(ctypes.c_uint32(-10 & 0xFFFFFFFF)))), flush=True)
else:
    print("STDTYPE:2", flush=True)
flags = 0x08000000 if sys.platform == "win32" else 0  # CREATE_NO_WINDOW，与引擎一致
try:
    r = subprocess.run([sys.executable, "-c", "print('grandchild-ok')"],
                       capture_output=True, timeout=8, creationflags=flags)
    print("SPAWN:" + r.stdout.decode().strip(), flush=True)
except subprocess.TimeoutExpired:
    print("SPAWN:timeout", flush=True)
print("CANCEL:" + ("yes" if cancelled.wait(15) else "no"), flush=True)
"""


def _launch_like_shell() -> subprocess.Popen:
    """
    按 Tauri 外壳的方式启动子进程：stdin/stdout/stderr 都是管道，stdin 保持打开。

    返回:
    subprocess.Popen: 子进程

    Launch the child like the Tauri shell does: piped stdio with stdin kept open.
    """
    flags = 0x08000000 if sys.platform == "win32" else 0
    return subprocess.Popen(
        [sys.executable, "-c", CHILD_CODE, str(REPO_ROOT)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        creationflags=flags,
    )


def _read_line(proc: subprocess.Popen) -> str:
    """读子进程一行输出（去掉换行）/ Read one stdout line from the child."""
    return proc.stdout.readline().decode("utf-8", "replace").strip()


def test_grandchild_not_blocked_and_cancel_line_still_works() -> None:
    """
    stdin 开着时孙进程能正常跑完，之后写 `cancel` 仍能触发取消。
    With stdin held open the grandchild finishes, and a `cancel` line still cancels.
    """
    proc = _launch_like_shell()
    try:
        assert _read_line(proc) == "STDTYPE:2"
        assert _read_line(proc) == "SPAWN:grandchild-ok"
        proc.stdin.write(b"cancel\n")
        proc.stdin.flush()
        assert _read_line(proc) == "CANCEL:yes"
    finally:
        proc.kill()
        proc.communicate()


def test_pipe_eof_still_cancels() -> None:
    """
    调用方关闭管道（外壳退出）仍视为取消，与修复前的语义一致。
    Closing the pipe (the shell went away) still cancels, as before the fix.
    """
    proc = _launch_like_shell()
    try:
        assert _read_line(proc) == "STDTYPE:2"
        assert _read_line(proc) == "SPAWN:grandchild-ok"
        proc.stdin.close()
        proc.stdin = None
        assert _read_line(proc) == "CANCEL:yes"
    finally:
        proc.kill()
        proc.communicate()
