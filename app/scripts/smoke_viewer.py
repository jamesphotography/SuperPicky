#!/usr/bin/env python3
"""
启动检查：像双击照片那样打开摄影版，等到照片真的显示出来。

Start-up check: opens a photo with the viewer the way a double-click does, and waits until
the photo is really on screen.

用法 / Usage: python3 scripts/smoke_viewer.py --program PATH --photo PATH
有问题时退出码为 1 / Exits with 1 when anything is wrong.
"""

import argparse
import os
import queue
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

# 程序在 BV_BENCH=1 时，照片显示后会打印这一行（App.tsx）/ Printed by the app once the photo shows.
SHOWN = "photo shown (opened)"
# SuperPicky 为 Lightroom 插件监听的端口，摄影版不该有 / SuperPicky's Lightroom port; not the viewer's.
LIGHTROOM_PORT = 5156


def listening(port: int) -> bool:
    """本机这个端口有没有程序在监听 / Whether anything on this computer listens on the port."""
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(("127.0.0.1", port)) == 0


def check(program: Path, photo: Path, timeout: float = 90, settle: float = 5, port: int = LIGHTROOM_PORT) -> str | None:
    """
    打开一张照片（复制到带中文和空格的临时文件夹），返回发现的问题。

    参数 / Parameters:
    program (Path): 摄影版程序本体 / The viewer's program file.
    photo (Path): 样片，只读不改 / Sample photo; only read.
    timeout (float): 等照片显示的秒数 / Seconds to wait for the photo.
    settle (float): 显示后再观察多久，确认没有退出 / Seconds to keep watching for a crash afterwards.
    port (int): 不该被监听的端口 / The port that must stay closed.

    返回 / Return:
    str | None: 问题说明；正常时为 None / What is wrong, or None.
    """
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        folder = Path(tmp) / "照片 1"
        folder.mkdir()
        copy = Path(shutil.copy2(photo, folder))
        # 完整版可能本来就开着，那不是摄影版的问题 / The full edition may already be running; not the viewer's doing.
        taken = listening(port)
        proc = subprocess.Popen(
            [str(program), str(copy)],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
            env={**os.environ, "BV_BENCH": "1"}, encoding="utf-8", errors="replace",
        )
        lines: queue.Queue[str] = queue.Queue()

        def read() -> None:
            """把程序的输出逐行转交，并留在 CI 日志里 / Passes the output on and keeps it in the log."""
            for line in proc.stderr or ():
                print(line.rstrip(), flush=True)
                lines.put(line)

        reader = threading.Thread(target=read, daemon=True)
        reader.start()
        try:
            deadline = time.monotonic() + timeout
            while True:
                try:
                    if SHOWN in lines.get(timeout=0.1):
                        break
                except queue.Empty:
                    if proc.poll() is not None:
                        return f"程序自己退出了 / the program quit: exit code {proc.returncode}"
                if time.monotonic() > deadline:
                    return f"{timeout:g} 秒内没有显示照片 / no photo shown within {timeout:g} s"
            time.sleep(settle)
            if proc.poll() is not None:
                return f"显示照片后退出了 / the program quit after the photo: exit code {proc.returncode}"
            if not taken and listening(port):
                return f"端口 {port} 有程序在监听 / something is listening on port {port}"
            return None
        finally:
            proc.kill()
            proc.wait(timeout=30)
            reader.join(timeout=5)


def main() -> int:
    """命令行入口 / Command-line entry."""
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--program", type=Path, required=True)
    ap.add_argument("--photo", type=Path, required=True)
    args = ap.parse_args()
    problem = check(args.program, args.photo)
    print(f"✗ {problem}" if problem else "✓ 照片已显示，程序运行正常 / the photo shows and the program keeps running")
    return 1 if problem else 0


if __name__ == "__main__":
    sys.exit(main())
