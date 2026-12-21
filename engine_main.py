#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SuperPicky 引擎（无界面 sidecar）入口：只含命令行，不加载 Qt、不含 ui/。
SuperPicky engine (headless sidecar) entrypoint: CLI only, no Qt, no ui/.

Birdsville 把打包后的本程序当作外部「SuperPicky 程序」调用，参数与
`main.py --cli ...` 完全一致：`engine --cli process <目录> --jsonl`。
为方便直接调用，开头的 `--cli` 可省略。
Birdsville runs the frozen binary as its external "SuperPicky program" with the
same arguments as `main.py --cli ...`; the leading `--cli` is optional.
"""

import multiprocessing
import os
import sys

# macOS 打包体的子进程必须用 spawn；冻结环境下尽早 freeze_support，避免子进程重复拉起入口。
# Frozen macOS builds must use spawn; call freeze_support early so child processes
# do not re-enter this entrypoint.
if sys.platform == "darwin":
    multiprocessing.set_start_method("spawn", force=True)
multiprocessing.freeze_support()

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def _init_runtime_root() -> None:
    """
    记录真实应用根目录，供模型、exiftool、语言包定位（与 main.py 同一套规则）。
    Record the real app root so models, exiftool and locales resolve (same rule as main.py).
    """
    from config import get_runtime_app_root, get_runtime_meipass, set_runtime_app_root

    if get_runtime_app_root() is not None:
        return
    if getattr(sys, "frozen", False) and sys.platform == "win32":
        set_runtime_app_root(os.path.dirname(os.path.abspath(sys.executable)))
        return
    meipass = get_runtime_meipass()
    set_runtime_app_root(meipass if meipass is not None else os.path.dirname(os.path.abspath(__file__)))


def main() -> int:
    """
    分派到 superpicky_cli.main，并保证 JSONL 模式下 atexit 日志不污染 stdout。
    Dispatch to superpicky_cli.main; keep atexit logging out of JSONL stdout.

    返回:
    int: 进程退出码
    """
    from tools.jsonl_events import ensure_cli_stdio

    ensure_cli_stdio()
    _init_runtime_root()
    argv = sys.argv[1:]
    if argv and argv[0] == "--cli":
        argv = argv[1:]
    # 完整安装包首次启动时将随包 ONNX 模型同步到用户数据目录，供后续无模型轻量更新包复用。
    # Sync bundled ONNX models into user data dir on frozen startup (skipped for fast `version` probe).
    if getattr(sys, "frozen", False) and (not argv or argv[0] != "version"):
        try:
            from core.model_paths import sync_bundled_models_to_user_dir
            sync_bundled_models_to_user_dir()
        except Exception:
            pass
    import superpicky_cli

    code = superpicky_cli.main(argv)
    if "--jsonl" in argv or "--json" in argv:
        sys.stdout = sys.stderr
    return int(code or 0)


if __name__ == "__main__":
    raise SystemExit(main())
