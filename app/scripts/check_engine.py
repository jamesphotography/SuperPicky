#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
检查一个打好的 SuperPicky 引擎能否被外壳使用（跨平台，Windows CI 主要靠它）。
Check that a built SuperPicky engine is usable by the shell (cross-platform; the Windows CI
relies on it).

用法 / Usage:
    python scripts/check_engine.py <SuperPickyEngine 可执行文件> [--photo 照片] [--deep] [--installed]

检查项 / Checks:
    1. `version --json` 的版本、api、能力与 engine.lock.json 一致（同 embed-engine.sh）。
       Version, api and capabilities match engine.lock.json (same as embed-engine.sh).
    2. `doctor --jsonl` 的 result.ok 为真；`--deep` 时逐个加载模型。
       `doctor --jsonl` reports ok; `--deep` loads every model.
       `--installed`：引擎已经在安装好的外壳里，还要确认它用的是外壳那份 ExifTool。
       `--installed`: the engine sits in an installed shell; it must use the shell's ExifTool.
    3. `--lang zh_CN regions --json` 的输出按 UTF-8 解码且含中文：外壳按 UTF-8 读引擎输出，
       Windows 管道默认是本地代码页，编码不对就是乱码。
       `--lang zh_CN regions --json` decodes as UTF-8 and contains Chinese: the shell reads
       engine output as UTF-8, while Windows pipes default to the ANSI code page.
    4. 给了 --photo 时：复制到临时目录，按外壳的方式（stdin 管道一直开着）跑
       `process --jsonl -i`，done 事件 status=ok，报告库里这张照片有评星（>=1），并打印推理后端。
       With --photo: copy it to a temp dir, run `process --jsonl -i` the way the shell does
       (stdin pipe held open), require a done event with status ok and a rating >= 1 in the
       report DB, and print the inference backend.

任何一项失败都以非零退出码结束 / Any failure exits non-zero.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from typing import Dict, List, Optional

APP_ROOT = Path(__file__).resolve().parent.parent
LOCK_FILE = APP_ROOT / "engine.lock.json"


def run_engine(engine: Path, args: List[str], timeout: int) -> subprocess.CompletedProcess:
    """
    运行引擎并以字节形式取回输出（解码由调用方按 UTF-8 严格做）。

    参数:
    engine (Path): 引擎可执行文件
    args (List[str]): 命令行参数
    timeout (int): 超时秒数

    返回:
    subprocess.CompletedProcess: stdout/stderr 为 bytes

    Run the engine and return raw bytes (callers decode strictly as UTF-8).
    """
    print(f"[run] {engine.name} {' '.join(args)}", flush=True)
    return subprocess.run([str(engine), *args], stdin=subprocess.DEVNULL, capture_output=True,
                          timeout=timeout)


def run_engine_like_shell(engine: Path, args: List[str], timeout: int) -> subprocess.CompletedProcess:
    """
    按外壳的方式运行引擎：stdin 是管道且一直开着，直到引擎退出才关闭。

    外壳（app/src-tauri/src/superpicky_run.rs 的 process 启动）留着 stdin 管道发 `cancel`，
    所以 `process --jsonl` 必须在「stdin 开着」时也能跑完。只用 DEVNULL 测会漏掉
    Windows 上 stdin 监听线程卡住子进程的问题（5.0.0-rc1：ExifTool timeout (5s)）。
    不能用 communicate()：它一开始就关 stdin，引擎会把管道 EOF 当成「调用方退出」而取消。

    参数:
    engine (Path): 引擎可执行文件
    args (List[str]): 命令行参数
    timeout (int): 超时秒数，超时则结束引擎并报错退出

    返回:
    subprocess.CompletedProcess: stdout/stderr 为 bytes

    异常:
    SystemExit: 超时

    Run the engine the way the shell does: stdin is a pipe that stays open until the
    engine exits. The shell keeps that pipe for `cancel`, so `process --jsonl` must finish
    with stdin open; a DEVNULL-only check missed the Windows bug where the stdin listener
    stalled child processes (5.0.0-rc1, "ExifTool timeout (5s)"). communicate() is not
    used because it closes stdin at once, which the engine treats as the caller exiting.
    """
    print(f"[run] {engine.name} {' '.join(args)}  (stdin 管道保持打开 / stdin pipe held open)", flush=True)
    flags = 0x08000000 if sys.platform == "win32" else 0  # CREATE_NO_WINDOW，与外壳一致 / as the shell
    proc = subprocess.Popen([str(engine), *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, creationflags=flags)
    chunks: Dict[str, bytes] = {}

    def drain(name: str, pipe) -> None:
        """后台读完一个输出管道，防止缓冲区写满卡住引擎 / Drain one pipe so the engine never blocks."""
        chunks[name] = pipe.read()

    readers = [threading.Thread(target=drain, args=(n, p), daemon=True)
               for n, p in (("stdout", proc.stdout), ("stderr", proc.stderr))]
    for r in readers:
        r.start()
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
        raise SystemExit(f"{args[0]} 超时 / timed out after {timeout}s (stdin 开着 / stdin held open)")
    finally:
        try:
            proc.stdin.close()
        except OSError:
            pass
        for r in readers:
            r.join(timeout=30)
    return subprocess.CompletedProcess(proc.args, proc.returncode,
                                       chunks.get("stdout", b""), chunks.get("stderr", b""))


def json_lines(raw: bytes, what: str) -> List[Dict]:
    """
    把输出按 UTF-8 严格解码并取出所有 JSON 行。

    参数:
    raw (bytes): 引擎 stdout
    what (str): 日志里的命令名

    返回:
    List[Dict]: 每个以 { 开头且能解析的行

    异常:
    SystemExit: 不是合法 UTF-8

    Strictly decode as UTF-8 and return every parseable JSON line.
    """
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise SystemExit(f"{what}: 输出不是 UTF-8 / output is not UTF-8: {exc}")
    out = []
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("{"):
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    return out


def check_version(engine: Path) -> None:
    """版本/api/能力与锁文件一致 / Version, api, capabilities match the lock file."""
    res = run_engine(engine, ["version", "--json"], 120)
    lines = json_lines(res.stdout, "version")
    if res.returncode != 0 or not lines:
        raise SystemExit(f"version 失败 / failed ({res.returncode}): {res.stderr[-2000:]!r}")
    info = lines[-1]
    lock = json.loads(LOCK_FILE.read_text(encoding="utf-8"))
    for key in ("version", "api"):
        if info.get(key) != lock.get(key):
            raise SystemExit(f"{key} 不一致 / mismatch: engine {info.get(key)!r}, lock {lock.get(key)!r}")
    missing = sorted(set(lock.get("required_capabilities") or []) - set(info.get("capabilities") or []))
    if missing:
        raise SystemExit(f"缺少能力 / missing capabilities: {', '.join(missing)}")
    print(f"[ok] version {info['version']} api {info['api']}", flush=True)


def installed_exiftool_problem(engine: Path, reported: str) -> Optional[str]:
    """
    安装后只应有一份 ExifTool（外壳那份），引擎用的必须就是它。

    引擎的查找最后会退回系统 PATH，构建机上装过 ExifTool 时，漏打包也能通过体检，
    所以要核对路径。

    参数:
    engine (Path): 安装目录里的引擎可执行文件
    reported (str): doctor 报告的 ExifTool 路径

    返回:
    Optional[str]: 问题说明；没有问题时为 None

    After installation the shell's ExifTool must be the only copy and the one in use. The
    engine falls back to PATH, so on a build machine with ExifTool installed doctor would
    pass even if ours were missing; hence the path check.
    """
    exe = "exiftool.exe" if sys.platform == "win32" else "exiftool"
    expected = engine.parents[2] / "exiftool" / exe
    if not expected.is_file():
        return f"安装目录里没有 ExifTool / missing from the installation: {expected}"
    # samefile：Windows 临时目录可能是短路径（RUNNER~1）/ temp folders may be 8.3 short paths
    if not os.path.isfile(reported) or not os.path.samefile(reported, expected):
        return f"用的不是安装包里的 ExifTool / not the installed copy: {reported} (expected {expected})"
    for folder in ("exiftools_mac", "exiftools_win"):
        if (engine.parent / "_internal" / folder).exists():
            return f"引擎里还有一份 ExifTool / second copy inside the engine: {folder}"
    return None


def check_doctor(engine: Path, deep: bool, installed: bool = False) -> None:
    """体检通过；installed 时再核对 ExifTool 的位置 / Doctor reports ok; also where ExifTool is."""
    args = ["doctor", "--jsonl"] + (["--deep"] if deep else [])
    res = run_engine(engine, args, 900)
    events = json_lines(res.stdout, "doctor")
    for ev in events:
        if ev.get("event") != "result":
            print(f"  {json.dumps(ev, ensure_ascii=False)[:300]}", flush=True)
    result = next((ev for ev in reversed(events) if ev.get("event") == "result"), None)
    if result is None or result.get("ok") is not True:
        raise SystemExit(f"doctor 未通过 / failed: {result!r}\n{res.stderr.decode('utf-8', 'replace')[-2000:]}")
    if installed:
        path = (result.get("exiftool") or {}).get("path") or ""
        problem = installed_exiftool_problem(engine, path)
        if problem:
            raise SystemExit(problem)
        print(f"[ok] ExifTool {path}", flush=True)
    print("[ok] doctor" + (" --deep" if deep else ""), flush=True)


def check_utf8_regions(engine: Path) -> None:
    """中文地区名按 UTF-8 输出 / Chinese region names come out as UTF-8."""
    res = run_engine(engine, ["--lang", "zh_CN", "regions", "--json"], 120)
    if res.returncode != 0:
        raise SystemExit(f"regions 失败 / failed ({res.returncode}): {res.stderr[-2000:]!r}")
    try:
        text = res.stdout.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise SystemExit(f"regions 输出不是 UTF-8 / not UTF-8: {exc}")
    if not any("\u4e00" <= ch <= "\u9fff" for ch in text):
        raise SystemExit(f"regions 输出里没有中文 / no Chinese in output: {text[:300]!r}")
    print("[ok] regions 中文 UTF-8 / Chinese UTF-8", flush=True)


def check_species(engine: Path) -> None:
    """检查鸟名查询命令 `species search / info --json` / Smoke-check `species search / info --json`."""
    res = run_engine(engine, ["--lang", "zh_CN", "species", "search", "鸡尾", "--json", "--limit", "5"], 120)
    lines = json_lines(res.stdout, "species search")
    if res.returncode != 0 or not lines:
        raise SystemExit(f"species search 失败 / failed ({res.returncode}): {res.stderr[-2000:]!r}")
    payload = lines[-1]
    scis = [r.get("scientific_name") for r in (payload.get("results") or [])]
    if "Nymphicus hollandicus" not in scis:
        raise SystemExit(f"species search 未命中鸡尾鹦鹉 / missing Cockatiel: {scis!r}")

    info_res = run_engine(engine, ["--lang", "zh_CN", "species", "info", "Grus japonensis", "--json"], 120)
    info_lines = json_lines(info_res.stdout, "species info")
    if info_res.returncode != 0 or not info_lines:
        raise SystemExit(f"species info 失败 / failed ({info_res.returncode}): {info_res.stderr[-2000:]!r}")
    info = info_lines[-1]
    if info.get("china_protection") != "国家一级" or not info.get("pinyin"):
        raise SystemExit(f"species info 字段异常 / unexpected info payload: {info!r}")
    print("[ok] species search / info", flush=True)


def check_identify(engine: Path, photo: Path) -> None:
    """检查单张识鸟 `identify --json`（只用临时副本）/ Smoke-check `identify --json` on a temp copy."""
    work = Path(tempfile.mkdtemp(prefix="sp_engine_id_"))
    try:
        copy = work / photo.name
        shutil.copy2(photo, copy)
        res = run_engine(engine, ["--lang", "zh_CN", "identify", str(copy), "--json", "--top", "3"], 300)
        lines = json_lines(res.stdout, "identify")
        if res.returncode != 0 or not lines:
            raise SystemExit(f"identify 失败 / failed ({res.returncode}): {res.stderr[-2000:]!r}")
        payload = lines[-1]
        results = payload.get("results") or []
        if not results or not results[0].get("scientific_name"):
            raise SystemExit(f"identify 未返回候选 / no candidates: {payload!r}")
        bbox = payload.get("bbox")
        size = payload.get("image_size")
        if not (isinstance(bbox, list) and len(bbox) == 4 and isinstance(size, list) and len(size) == 2):
            raise SystemExit(f"identify bbox/image_size 异常 / invalid bbox or image_size: {payload!r}")
        print(f"[ok] identify ({results[0].get('scientific_name')}, bbox={bbox})", flush=True)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def check_rated(work: Path) -> None:
    """确认 report.db 里的照片有评星 / The photo in report.db got a rating."""
    conn = sqlite3.connect(str(work / ".superpicky" / "report.db"))
    try:
        rows = conn.execute("select filename, rating, bird_species_cn from photos").fetchall()
    finally:
        conn.close()
    print(f"  rows: {rows}", flush=True)
    if not rows or any(r[1] is None or r[1] < 1 for r in rows):
        raise SystemExit("照片没有评星 / photo got no rating")


def check_serve(engine: Path, photo: Path) -> None:
    """
    常驻引擎（外壳实际走的路径）选一张鸟照：stdin 管道始终开着，引擎的主循环一直在读它。

    参数:
    engine (Path): 引擎可执行文件
    photo (Path): 测试鸟照

    异常:
    SystemExit: 超时、失败或没有评星

    Cull one photo through the resident engine, the path the shell really uses: the stdin
    pipe stays open and the engine's main loop keeps reading it.
    """
    print(f"[run] {engine.name} serve", flush=True)
    work = Path(tempfile.mkdtemp(prefix="sp_engine_serve_"))
    shutil.copy2(photo, work / photo.name)
    flags = 0x08000000 if sys.platform == "win32" else 0  # CREATE_NO_WINDOW
    with tempfile.TemporaryFile() as err:
        proc = subprocess.Popen([str(engine), "serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=err, creationflags=flags)
        watchdog = threading.Timer(300, proc.kill)  # 卡住时读循环因 EOF 结束 / ends the read loop
        watchdog.start()
        done: Optional[Dict] = None
        code: Optional[int] = None
        try:
            def send(msg: Dict) -> None:
                proc.stdin.write((json.dumps(msg, ensure_ascii=False) + "\n").encode("utf-8"))
                proc.stdin.flush()

            send({"cmd": "process", "req_id": "check", "argv": ["process", str(work), "--jsonl", "-i"]})
            for raw in proc.stdout:
                line = raw.decode("utf-8").strip()
                if not line.startswith("{"):
                    continue
                msg = json.loads(line)
                if msg.get("req_id") != "check":
                    continue
                if msg.get("event") == "done":
                    done = msg
                if msg.get("type") == "process_exit":
                    code = msg.get("exit_code")
                    break
            if code != 0 or done is None or done.get("status") != "ok":
                err.seek(0)
                raise SystemExit(f"serve 选片失败 / cull failed ({code}), done={done!r}\n"
                                 f"{err.read().decode('utf-8', 'replace')[-3000:]}")
            check_rated(work)
            # Lightroom 插件走的识鸟路径 / the bird-ID path used by the Lightroom plug-in
            send({"cmd": "recognize", "req_id": "lr", "lang": "en", "body": {"image_path": str(photo)}})
            reply: Dict = {}
            for raw in proc.stdout:
                line = raw.decode("utf-8").strip()
                if line.startswith("{") and '"recognize_done"' in line:
                    reply = json.loads(line)
                    break
            birds = (reply.get("body") or {}).get("results") or []
            if reply.get("status") != 200 or not birds:
                raise SystemExit(f"serve 识鸟失败 / recognize failed: {reply!r}")
            print(f"[ok] recognize: {birds[0]['display_name']} {birds[0]['confidence']:.0f}%", flush=True)
            # 连拍动图检查（中文目录名）：同一样张复制两份，走 serve 的 animate_render 生成 GIF
            # Burst animation check (Chinese directory): copy the sample twice and export a GIF via serve
            anim_dir = work / "连拍动图测试"
            anim_dir.mkdir(parents=True, exist_ok=True)
            out_dir = anim_dir / "导出结果"
            f1 = anim_dir / f"帧_01{photo.suffix}"
            f2 = anim_dir / f"帧_02{photo.suffix}"
            shutil.copy2(photo, f1)
            shutil.copy2(photo, f2)
            send({
                "cmd": "animate_render",
                "req_id": "anim_gif",
                "paths": [str(f1), str(f2)],
                "edits": {},
                "removed": [],
                "aspect": "1:1",
                "framing": 1.15,
                "long_edge": 360,
                "fps": 8,
                "out_dir": str(out_dir),
            })
            anim_reply: Dict = {}
            for raw in proc.stdout:
                line = raw.decode("utf-8").strip()
                if not line.startswith("{"):
                    continue
                msg = json.loads(line)
                if msg.get("req_id") == "anim_gif" and msg.get("type") == "animate_done":
                    anim_reply = msg
                    break
            gif_path = Path(str(anim_reply.get("path") or ""))
            if anim_reply.get("ok") is not True or not gif_path.is_file():
                raise SystemExit(f"serve 动图 GIF 失败 / animate_render GIF failed: {anim_reply!r}")
            header = gif_path.read_bytes()[:6]
            if header not in (b"GIF87a", b"GIF89a"):
                raise SystemExit(f"动图输出不是有效 GIF / invalid GIF header: {header!r} ({gif_path})")
            print(f"[ok] animate_render GIF: {gif_path.name} ({gif_path.stat().st_size} bytes)", flush=True)
            # MP4 导出检查（中文目录名）/ MP4 export check (Chinese directory)
            send({
                "cmd": "animate_render",
                "req_id": "anim_mp4",
                "paths": [str(f1), str(f2)],
                "edits": {},
                "removed": [],
                "aspect": "1:1",
                "framing": 1.15,
                "long_edge": 360,
                "fps": 8,
                "format": "mp4",
                "out_dir": str(out_dir),
            })
            mp4_reply: Dict = {}
            for raw in proc.stdout:
                line = raw.decode("utf-8").strip()
                if not line.startswith("{"):
                    continue
                msg = json.loads(line)
                if msg.get("req_id") == "anim_mp4" and msg.get("type") == "animate_done":
                    mp4_reply = msg
                    break
            mp4_path = Path(str(mp4_reply.get("path") or ""))
            if mp4_reply.get("ok") is not True or not mp4_path.is_file():
                raise SystemExit(f"serve 动图 MP4 失败 / animate_render MP4 failed: {mp4_reply!r}")
            mp4_head = mp4_path.read_bytes()[:16]
            if b"ftyp" not in mp4_head:
                raise SystemExit(f"动图输出不是有效 MP4 / invalid MP4 header: {mp4_head!r} ({mp4_path})")
            print(f"[ok] animate_render MP4: {mp4_path.name} ({mp4_path.stat().st_size} bytes)", flush=True)
            send({"cmd": "shutdown"})
            proc.wait(timeout=30)
            print("[ok] serve", flush=True)
        finally:
            watchdog.cancel()
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            shutil.rmtree(work, ignore_errors=True)


def check_process(engine: Path, photo: Path) -> None:
    """处理一张鸟照并得到评星 / Cull one bird photo and get a rating."""
    work = Path(tempfile.mkdtemp(prefix="sp_engine_check_"))
    try:
        shutil.copy2(photo, work / photo.name)
        # 与外壳相同的启动方式（stdin 管道开着）/ launched like the shell (stdin pipe open)
        res = run_engine_like_shell(engine, ["process", str(work), "--jsonl", "-i"], 900)
        events = json_lines(res.stdout, "process")
        done: Optional[Dict] = next((ev for ev in reversed(events) if ev.get("event") == "done"), None)
        log = work / "superpicky.log"
        if log.is_file():
            tail = log.read_text(encoding="utf-8", errors="replace").splitlines()[-25:]
            print("\n".join(f"  | {line}" for line in tail), flush=True)
        if res.returncode != 0 or done is None or done.get("status") != "ok":
            raise SystemExit(f"process 失败 / failed ({res.returncode}), done={done!r}\n"
                             f"{res.stderr.decode('utf-8', 'replace')[-3000:]}")
        check_rated(work)
        print("[ok] process", flush=True)
        # 重开文件夹时控制台要能读回这份日志 / the console reads this log back later
        res = run_engine_like_shell(engine, ["log", str(work), "--jsonl"], 120)
        lines = [ev for ev in json_lines(res.stdout, "log") if ev.get("event") == "log"]
        if res.returncode != 0 or not any(photo.stem in str(ev.get("message")) for ev in lines):
            raise SystemExit(f"log 读不回处理日志 / previous log not readable: {lines[:5]!r}")
        print(f"[ok] log ({len(lines)} lines)", flush=True)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def main() -> None:
    """命令行入口 / CLI entry point."""
    parser = argparse.ArgumentParser(description="SuperPicky engine check")
    parser.add_argument("engine", type=Path)
    parser.add_argument("--photo", type=Path)
    parser.add_argument("--deep", action="store_true")
    parser.add_argument("--installed", action="store_true")
    args = parser.parse_args()
    engine = args.engine.resolve()
    if not engine.is_file():
        raise SystemExit(f"找不到引擎 / engine not found: {engine}")
    check_version(engine)
    check_doctor(engine, args.deep, args.installed)
    check_utf8_regions(engine)
    check_species(engine)
    if args.photo:
        check_identify(engine, args.photo.resolve())
        check_process(engine, args.photo.resolve())
        check_serve(engine, args.photo.resolve())
    print("[done] 引擎检查通过 / engine check passed", flush=True)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    main()
