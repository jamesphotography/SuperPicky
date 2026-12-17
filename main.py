#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SuperPicky - PySide6 版本入口点。
SuperPicky - PySide6 application entrypoint.

本模块负责最早期的进程初始化、补丁覆盖层注入、运行时自举分流与 Qt 应用启动。
This module owns early process initialization, patch overlay injection, runtime
bootstrap dispatch, and Qt application startup.
"""

import sys
import os
import multiprocessing

from config import (
    get_runtime_app_root,
    get_runtime_meipass,
    migrate_legacy_ioc_settings,
    migrate_old_data,
    set_runtime_app_root,
)

# macOS 的 PyInstaller GUI 进程必须在其他重量级导入前强制使用 `spawn`。
# macOS PyInstaller GUI processes must force `spawn` before any heavy imports.
if sys.platform == "darwin":
    multiprocessing.set_start_method("spawn", force=True)

# 冻结环境下提前启用 `freeze_support()`，避免子进程重复拉起完整 GUI。
# Enable `freeze_support()` early so frozen subprocesses do not re-launch the GUI.
multiprocessing.freeze_support()

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def _should_enable_patch_overlay() -> bool:
    """
    仅允许打包环境启用在线补丁覆盖层。
    Only allow the online patch overlay in packaged environments.
    """
    return bool(getattr(sys, "frozen", False))


def _inject_patch_path():
    """
    注入在线补丁目录并记录真实应用根目录。
    Inject the online patch directory and record the real application root.

    补丁覆盖层会把用户配置目录下的 `code_updates/` 放到 `sys.path` 最前面，
    同时保存真实应用根目录，供被覆盖模块继续定位模型、图标和 exiftool。
    The patch overlay prepends `code_updates/` to `sys.path` and stores the real
    app root so overridden modules can still resolve models, icons, and exiftool.
    """
    if sys.platform == "darwin":
        _patch_dir = os.path.join(
            os.path.expanduser("~"),
            "Library",
            "Application Support",
            "SuperPicky",
            "code_updates",
        )
    elif sys.platform == "win32":
        _patch_dir = os.path.join(
            os.path.expanduser("~"), "AppData", "Local", "SuperPicky", "code_updates"
        )
    else:
        _patch_dir = os.path.join(
            os.path.expanduser("~"), ".config", "SuperPicky", "code_updates"
        )
    # 4.3.0 起在线补丁系统已暂停：进入注入环节前先查运行时总闸，
    # 若补丁被停用（或状态不可用）则清理历史残留补丁目录，且不再注入覆盖层；
    # 这样跨版本升级后残留的旧补丁不会在本次启动被 import 覆盖新代码（issue #100）。
    # Online patch overlay is suspended since 4.3.0: clear any residual patch
    # directory and skip sys.path injection so stale patches cannot shadow new code.
    if _should_enable_patch_overlay() and os.path.isdir(_patch_dir):
        try:
            from tools.patch_manager import (
                get_patch_runtime_block_reason,
                safe_clear_patch,
            )

            block_reason = get_patch_runtime_block_reason()
        except Exception:
            # 导入失败时保守处理：不注入覆盖层。
            # Be conservative on import failure: do not inject the overlay.
            block_reason = "补丁系统状态不可用，跳过覆盖层注入"

        if block_reason:
            try:
                safe_clear_patch()
            except Exception:
                pass
        elif _patch_dir not in sys.path:
            sys.path.insert(0, _patch_dir)
    if get_runtime_app_root() is None:
        if getattr(sys, "frozen", False) and sys.platform == "win32":
            set_runtime_app_root(os.path.dirname(os.path.abspath(sys.executable)))
        else:
            meipass = get_runtime_meipass()
            if meipass is not None:
                set_runtime_app_root(meipass)
            else:
                set_runtime_app_root(os.path.dirname(os.path.abspath(__file__)))


_inject_patch_path()


def _run_runtime_bootstrap_if_requested():
    """
    在请求时进入运行时自举流程并立即退出当前主入口。
    Enter the runtime bootstrap flow when requested and exit this main entrypoint.
    """
    if "--runtime-bootstrap" not in sys.argv[1:]:
        return
    from core.runtime_bootstrap import run_runtime_bootstrap

    raise SystemExit(run_runtime_bootstrap(sys.argv[1:]))


_run_runtime_bootstrap_if_requested()


def _run_cli_if_requested() -> None:
    """
    当首个参数为 `--cli` 时直接分派到命令行入口，不加载 Qt 图形界面。
    When the first argument is `--cli`, dispatch directly to the CLI without loading Qt.

    必须在 Windows 无控制台流兜底（将 None 指向 devnull）之前执行，
    以便打包体在管道模式下仍能从 fd 1/2 恢复真实 stdout/stderr。
    Must run before the Windows windowed-mode devnull fallback so frozen builds
    launched over pipes can recover stdout/stderr from fd 1/2.
    """
    if len(sys.argv) < 2 or sys.argv[1] != "--cli":
        return
    from tools.jsonl_events import ensure_cli_stdio

    ensure_cli_stdio()
    import superpicky_cli

    code = superpicky_cli.main(sys.argv[2:])
    if "--jsonl" in sys.argv[2:] or ("version" in sys.argv[2:] and "--json" in sys.argv[2:]):
        # 防止 atexit 钩子在进程退出阶段向 JSON/JSONL 的 stdout 写入非 JSON 日志。
        # Keep stdout redirected to stderr during interpreter shutdown so atexit logs cannot pollute JSON stdout.
        sys.stdout = sys.stderr
    raise SystemExit(code)


_run_cli_if_requested()

if sys.platform == "win32":
    import io

    def _ensure_utf8_stream(stream):
        """
        为 Windows 控制台流兜底成 UTF-8 文本输出。
        Ensure a Windows console stream falls back to UTF-8 text output.

        PyInstaller 的无控制台模式可能把 `stdout/stderr` 设为 `None`，
        而普通控制台也可能仍是非 UTF-8 编码，这里统一兜底避免日志写崩。
        PyInstaller windowed mode may set `stdout/stderr` to `None`, and regular
        consoles may still use a non-UTF-8 code page, so normalize both cases here.
        """
        if stream is None:
            return open(os.devnull, "w", encoding="utf-8", errors="replace")

        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
            return stream
        except Exception:
            pass

        buffer = getattr(stream, "buffer", None)
        if buffer is not None:
            try:
                return io.TextIOWrapper(buffer, encoding="utf-8", errors="replace")
            except Exception:
                pass

        return stream

    sys.stdout = _ensure_utf8_stream(sys.stdout)
    sys.stderr = _ensure_utf8_stream(sys.stderr)

from PySide6.QtWidgets import QApplication
from PySide6.QtCore import Qt
from PySide6.QtGui import QIcon

from app_user_stat.telemetry import bootstrap_telemetry
from ui.main_window import SuperPickyMainWindow
from ui.styles import APP_TOOLTIP_STYLE
from tools.system_logger import setup_error_logging

# 尽早接管未处理异常，确保源码和冻结包都能留下可诊断日志。
# Install logging early so both source runs and frozen builds preserve diagnostics.
setup_error_logging()
# 底层崩溃（显卡驱动等）时把各线程调用栈写进配置目录的 crash_trace.log。
# Dump every thread's stack to crash_trace.log in the config dir on a native crash.
from tools.system_logger import enable_crash_trace  # noqa: E402
enable_crash_trace()

# 启动阶段先完成遗留数据迁移，避免后续模块读到旧路径状态。
# Finish legacy data migration before later modules observe stale paths.
migrate_old_data()
migrate_legacy_ioc_settings()
from advanced_config import get_advanced_config as _get_advanced_config
_get_advanced_config().migrate_birdid_dock_settings()

_memory_monitor = None
if os.environ.get("SP_MEMORY_MONITOR") == "1":
    from tools.memory_monitor import MemoryMonitor

    _memory_monitor = MemoryMonitor(interval=30)

_main_window = None
# 单实例保护器，须在应用生命周期内保持引用，否则本地服务器会被回收（#123）
# Single-instance guard; keep a reference for the app's lifetime (#123)
_instance_guard = None


def _activate_main_window() -> None:
    """
    响应第二次启动的请求：把（可能藏在托盘里的）主窗口调到前台（#123）。

    主窗口尚未构造完成时什么也不做——它构造完会自己显示。

    Answer a second launch by bringing the (possibly tray-hidden) main window
    forward (#123). Does nothing before the window exists; it shows itself
    once built.
    """
    if _main_window is not None:
        _main_window._show_main_window()


def _finish_shutdown_and_exit(exit_code: int) -> None:
    """
    事件循环结束后完成收尾，然后用 ``os._exit()`` 结束进程（不返回）。

    为什么不让解释器正常退出：正常退出会经过 Python 的 atexit（PySide 的
    ``moduleShutdown`` → ``destroyQCoreApplication``）和 C ``exit()`` 的静态析构
    （shiboken ``BindingManager::~BindingManager``），两处都会销毁残存的 Qt 包装
    对象；对象发出 ``destroyed`` 信号时 PySide 的信号追踪器已失效，macOS 上
    稳定段错误、弹出「意外退出」报告（4.6.5 RC 的崩溃报告两种栈都出现过）。
    这些析构不承担任何数据落盘，所以收尾做完后直接 ``os._exit()`` 跳过它们。

    ``os._exit()`` 之前保证落盘的内容：
    - ``aboutToQuit`` → ``_cleanup_on_quit``：此时已执行完（停处理线程与
      caffeinate、停识鸟服务、关 ExifTool 等）；
    - 非守护线程：与解释器正常退出一样经 ``threading._shutdown`` 等它们结束
      （项目自建线程均为守护线程，正常退出时本来也不等；线程池工作线程会被通知退出）；
    - ``tools.exit_hooks`` 登记的钩子：替代 atexit，在这里显式执行；
    - 标准输出/错误与 logging 处理器：flush。
    设置（advanced_config）在每次修改时即写盘，report.db 每次写入即提交，
    都不依赖进程析构。

    参数:
    exit_code (int): ``app.exec()`` 的返回值，作为进程退出码

    Finish shutdown after the event loop returns, then end the process with
    ``os._exit()`` (never returns). A normal interpreter exit runs PySide's
    atexit ``moduleShutdown`` and shiboken's static ``BindingManager``
    destructor, both of which destroy surviving Qt wrappers whose
    ``destroyed`` signal reaches PySide's dead signal tracker: a reliable
    SIGSEGV on macOS. Neither step persists data, so we skip them. Before
    ``os._exit()``: ``aboutToQuit`` cleanup has already run; non-daemon threads
    are joined via ``threading._shutdown`` as a normal exit would; exit hooks
    from ``tools.exit_hooks`` (our atexit replacement) run here; stdio and
    logging are flushed. Settings
    and report.db are written as they change and do not depend on teardown.

    Parameters:
    exit_code (int): Return value of ``app.exec()``, used as the exit status.
    """
    import threading
    import logging
    from tools import exit_hooks

    # 与解释器正常退出的顺序一致：先 threading 收尾，再执行退出钩子。
    # threading._shutdown 是解释器退出时调用的同一函数：先执行线程级 atexit
    # （例如 concurrent.futures 通知线程池空闲线程退出——它们是非守护线程，
    # 不通知就会一直阻塞），再等待所有非守护线程结束。私有函数缺失时退化为逐个 join。
    # Same order as a normal interpreter exit: threading first, then exit hooks.
    # threading._shutdown is what the interpreter itself calls: it runs
    # threading-level atexit callbacks (e.g. concurrent.futures waking idle,
    # non-daemon pool workers so they can exit) and then joins all non-daemon
    # threads. Fall back to joining them one by one if it is missing.
    threading_shutdown = getattr(threading, "_shutdown", None)
    if callable(threading_shutdown):
        threading_shutdown()
    else:
        current = threading.current_thread()
        for thread in threading.enumerate():
            if thread is current or thread.daemon or not thread.is_alive():
                continue
            print(f"[Shutdown] waiting for non-daemon thread: {thread.name}")
            thread.join()

    exit_hooks.run_all()

    try:
        logging.shutdown()
    except Exception:
        pass
    for stream in (sys.stdout, sys.stderr):
        try:
            if stream is not None:
                stream.flush()
        except Exception:
            pass

    os._exit(exit_code)


def main():
    """
    启动 Qt 应用并创建主窗口。
    Start the Qt application and create the main window.
    """
    global _main_window, _instance_guard

    # macOS 双击启动 GUI 时 cwd 可能是只读根目录 `/`，需要切回用户目录。
    # macOS GUI launches may start from the read-only `/`, so switch to the home dir.
    if sys.platform == "darwin":
        safe_cwd = os.path.expanduser("~")
        os.chdir(safe_cwd)

    app = QApplication.instance()
    if app is None:
        app = QApplication(sys.argv)
    elif not isinstance(app, QApplication):
        raise RuntimeError("检测到非 QApplication 的 Qt 应用实例，无法继续启动 GUI。")

    from constants import APP_VERSION
    from core.build_info import COMMIT_HASH

    commit_hash = COMMIT_HASH
    if commit_hash == "154984fd":
        try:
            import subprocess

            hash_short = (
                subprocess.check_output(
                    ["git", "rev-parse", "--short", "HEAD"], timeout=5
                )
                .strip()
                .decode("utf-8")
            )
            commit_hash = hash_short
        except:
            pass

    app.setApplicationName("SuperPicky")
    app.setApplicationDisplayName(f"慧眼选鸟v{APP_VERSION} ({commit_hash})")
    app.setOrganizationName("JamesPhotography")
    app.setOrganizationDomain("jamesphotography.com.au")

    # 主窗口会在托盘与子窗口之间显隐切换，不能依赖“最后一个窗口关闭即退出”。
    # The main window may hide while tray or child windows remain active, so do not
    # couple process lifetime to the last visible top-level window.
    app.setQuitOnLastWindowClosed(False)

    # 单实例（#123）：已有实例在运行（可能藏在托盘里）时，让它把窗口调到前台，
    # 本进程直接退出，不再加载第二套模型、留下第二个后台进程。
    # 放在主窗口构造之前，避免白白初始化一遍。
    # Single instance (#123): if one is already running (maybe hidden in the
    # tray), bring it forward and exit before building a second main window.
    from tools.single_instance import SingleInstanceGuard
    if _instance_guard is None and not SingleInstanceGuard.disabled_by_env():
        guard = SingleInstanceGuard()
        if guard.notify_running_instance():
            print("[SingleInstance] SuperPicky is already running; activated it and exiting.")
            sys.exit(0)
        # 立刻开始监听，覆盖主窗口构造期间（数秒）的重复启动；回调在触发时才取
        # 主窗口，构造完成前收到的请求直接忽略（窗口本来就即将显示）。
        # Listen right away so launches during the multi-second window build
        # are caught too; the callback looks the window up when it fires.
        guard.listen(on_activate=_activate_main_window)
        app.aboutToQuit.connect(guard.close)
        _instance_guard = guard

    icon_path = os.path.join(os.path.dirname(__file__), "img", "icon.png")
    if os.path.exists(icon_path):
        app.setWindowIcon(QIcon(icon_path))

    # Windows 非整数 DPI 缩放下使用 PassThrough，避免字体和边框被提前取整。
    # Use PassThrough on fractional Windows DPI scales to avoid premature rounding.
    if sys.platform == "win32":
        from PySide6.QtCore import Qt

        app.setHighDpiScaleFactorRoundingPolicy(
            Qt.HighDpiScaleFactorRoundingPolicy.PassThrough
        )

    # QToolTip 属于顶层窗口，需要在 QApplication 级别统一覆盖样式。
    # QToolTip is a top-level window, so its style must be applied at QApplication level.
    app.setStyleSheet(APP_TOOLTIP_STYLE)

    # 文本框右键菜单由 Qt 临时生成，其平台主题图标是为浅色界面画的深灰描线，
    # 在深色菜单上几乎看不见；样式表管得了菜单文字管不了图标，只能在显示前重染。
    # Qt builds text widgets' context menus on the fly with light-theme icons that
    # vanish on this dark menu; stylesheets cannot recolour action icons.
    from ui.context_menu import install_standard_menu_tinting
    install_standard_menu_tinting(app)

    if _main_window is None:
        _main_window = SuperPickyMainWindow()
        _main_window.show()
        bootstrap_telemetry(_main_window, on_ready=_main_window.run_startup_prompts)
        app.aboutToQuit.connect(_main_window._cleanup_on_quit)
        if _memory_monitor is not None:
            _memory_monitor.start()
            app.aboutToQuit.connect(_memory_monitor.stop)
    else:
        _main_window.raise_()
        _main_window.activateWindow()

    exit_code = app.exec()
    # 跳过会段错误的 PySide/shiboken 析构，收尾见 _finish_shutdown_and_exit
    # Skip the PySide/shiboken teardown that segfaults; see _finish_shutdown_and_exit
    _finish_shutdown_and_exit(exit_code)


if __name__ == "__main__":
    main()
