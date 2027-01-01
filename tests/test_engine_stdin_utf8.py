"""
常驻引擎 stdin 编码回归测试。

中文 Windows 上管道 stdin 默认是 GBK，而外壳按 UTF-8 发请求：「E:\\测试」被读成
「E:\\娴嬭瘯」（扫描到 0 张）；GBK 解不开的字节变成孤立代理字符，目录建得出来，SQLite
却打不开，报 unable to open database file。这里用 PYTHONIOENCODING=gbk:surrogateescape
（Windows 上 Python 的默认错误处理）在任何系统上模拟这个环境，真实启动 serve。

Regression test for the resident engine's stdin encoding: on Chinese Windows a piped
stdin defaults to GBK while the shell writes UTF-8. Undecodable bytes become lone surrogates:
the folder can be created but SQLite cannot open it. PYTHONIOENCODING=gbk:surrogateescape
(Python's Windows default) simulates this on any OS against a real `serve` process.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_serve_reads_utf8_requests_under_gbk_locale(tmp_path: Path) -> None:
    """serve 原样回显含中文的 req_id / serve echoes a Chinese req_id unchanged."""
    env = dict(os.environ, PYTHONIOENCODING="gbk:surrogateescape", PYTHONUTF8="0",
               HOME=str(tmp_path), LOCALAPPDATA=str(tmp_path), APPDATA=str(tmp_path))
    req_id = "E:\\测试\\照片\\鸟"
    requests = "".join(
        json.dumps(msg, ensure_ascii=False) + "\n"
        for msg in ({"cmd": "ping", "req_id": req_id}, {"cmd": "shutdown"})
    )

    proc = subprocess.run(
        [sys.executable, str(ROOT / "engine_main.py"), "--cli", "serve"],
        input=requests.encode("utf-8"), capture_output=True, env=env, cwd=str(ROOT),
        timeout=120,
    )

    events = [json.loads(line) for line in proc.stdout.decode("utf-8").splitlines() if line.strip()]
    pongs = [e for e in events if e.get("type") == "pong"]
    assert pongs, proc.stderr.decode("utf-8", errors="replace")[-2000:]
    assert pongs[0]["req_id"] == req_id
