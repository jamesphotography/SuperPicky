# -*- coding: utf-8 -*-
"""
查找并启动 Birdsville（独立的 RAW 浏览器，SuperPicky 5 用它显示选片结果）。

本模块不依赖 Qt，只做三件事：
1. 找到本机安装的 Birdsville，并判断版本是否支持「启动时打开指定文件夹」；
2. 拼出各平台的启动命令；
3. 以与 SuperPicky 脱钩的方式启动它。

Birdsville 是用户自己的独立程序，SuperPicky 退出时**不**关闭它（这是 CLAUDE.md
「常驻外部进程须确定性清理」的例外：它不是 SuperPicky 的子任务，而是用户要继续
使用的另一个 app）。为此启动时不接管道、不继承句柄；macOS 交给 `open -a`，由系统
负责（Birdsville 已开着时系统把文件夹交给现有窗口）；Windows 以分离进程启动，
Birdsville 自带单实例，已开着时新进程把文件夹交给现有窗口后立即退出。

Locate and launch Birdsville, the standalone RAW browser SuperPicky 5 uses to show
culling results. Qt-free. Birdsville is the user's own app and is deliberately NOT
closed when SuperPicky exits (an exception to the "persistent external process
cleanup" rule): it is launched detached, via `open -a` on macOS and as a detached
process on Windows, where Birdsville's single-instance support hands the folder to
an already open window.
"""

from __future__ import annotations

import os
import platform
import plistlib
import re
import subprocess
from dataclasses import dataclass
from typing import Callable, Dict, List, Mapping, Optional, Sequence, Tuple

# 支持「启动时打开指定文件夹」的最低版本：0.3.1 及以前会忽略文件夹参数，只打开首页。
# Oldest version that opens a folder given at launch; 0.3.1 and older ignore it.
MIN_VERSION: Tuple[int, int, int] = (0, 3, 2)

# 未安装 / 版本太旧时引导用户去的下载页（GitHub 最新正式版）。
# Download page shown when Birdsville is missing or too old.
DOWNLOAD_URL = "https://github.com/jamesphotography/birdsville/releases/latest"

# 开发用：指向某个 Birdsville.app / birdsville.exe，优先于标准安装位置。
# Developer override: path to a Birdsville.app / birdsville.exe, checked first.
ENV_OVERRIDE = "SUPERPICKY_BIRDSVILLE"

STATUS_OK = "ok"
STATUS_MISSING = "missing"
STATUS_TOO_OLD = "too_old"

# Windows 进程创建标志（用数值，非 Windows 平台的 subprocess 没有这两个常量）：
# DETACHED_PROCESS 不分配控制台；CREATE_NEW_PROCESS_GROUP 不随父进程组收到 Ctrl+C。
# Windows creation flags as numbers (subprocess lacks them off Windows).
_DETACHED_PROCESS = 0x00000008
_CREATE_NEW_PROCESS_GROUP = 0x00000200
WINDOWS_DETACHED_FLAGS = _DETACHED_PROCESS | _CREATE_NEW_PROCESS_GROUP

Version = Tuple[int, int, int]
VersionReader = Callable[[str], Optional[Version]]


@dataclass(frozen=True)
class BirdsvilleApp:
    """
    一个找到的 Birdsville 安装。

    属性:
    path (str): macOS 为 .app 目录，Windows 为 birdsville.exe
    version (Optional[Version]): 版本号；读不到时为 None

    One installed Birdsville: the .app folder (macOS) or birdsville.exe (Windows),
    and its version (None when it could not be read).
    """

    path: str
    version: Optional[Version]


@dataclass(frozen=True)
class Lookup:
    """
    查找结果。

    属性:
    status (str): STATUS_OK / STATUS_MISSING / STATUS_TOO_OLD
    app (Optional[BirdsvilleApp]): ok 时为要启动的那份；too_old 时为找到的最新一份；missing 时为 None

    Lookup result: status, plus the copy to launch (ok) or the newest copy found (too_old).
    """

    status: str
    app: Optional[BirdsvilleApp]

    @property
    def available(self) -> bool:
        """能否用 Birdsville 打开 / whether Birdsville can be used."""
        return self.status == STATUS_OK


def parse_version(text: Optional[str]) -> Optional[Version]:
    """
    把 "0.3.2"、"1.0"、"0.4.0-rc1" 这类版本号转成三段整数，缺的段补 0。

    参数:
    text (Optional[str]): 版本文字

    返回:
    Optional[Version]: (主, 次, 修订)；无法解析时为 None

    Parse "0.3.2" / "1.0" / "0.4.0-rc1" into three ints (missing parts are 0);
    None when unparsable.
    """
    if not text:
        return None
    m = re.match(r"\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?", str(text))
    if not m:
        return None
    return tuple(int(g) if g else 0 for g in m.groups())  # type: ignore[return-value]


def _mac_version(app_path: str) -> Optional[Version]:
    """
    读 .app 的 Contents/Info.plist 里的 CFBundleShortVersionString。

    参数:
    app_path (str): .app 目录

    返回:
    Optional[Version]: 版本号；文件缺失或损坏时为 None

    Read CFBundleShortVersionString from the bundle's Info.plist.
    """
    try:
        with open(os.path.join(app_path, "Contents", "Info.plist"), "rb") as f:
            info = plistlib.load(f)
    except (OSError, plistlib.InvalidFileException, ValueError):
        return None
    return parse_version(info.get("CFBundleShortVersionString"))


def _windows_version(exe_path: str) -> Optional[Version]:
    """
    用 Win32 version.dll 读 exe 的文件版本（Tauri 打包时写入的就是 app 版本）。

    参数:
    exe_path (str): birdsville.exe 路径

    返回:
    Optional[Version]: 版本号；非 Windows 或读取失败时为 None

    Read the exe's fixed file version through version.dll (Tauri stamps the app
    version there). None off Windows or on any failure.
    """
    try:
        import ctypes
        from ctypes import wintypes

        ver = ctypes.WinDLL("version")
        ver.GetFileVersionInfoSizeW.argtypes = [wintypes.LPCWSTR, ctypes.POINTER(wintypes.DWORD)]
        ver.GetFileVersionInfoSizeW.restype = wintypes.DWORD
        ver.GetFileVersionInfoW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p]
        ver.GetFileVersionInfoW.restype = wintypes.BOOL
        ver.VerQueryValueW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR,
                                       ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(wintypes.UINT)]
        ver.VerQueryValueW.restype = wintypes.BOOL

        size = ver.GetFileVersionInfoSizeW(exe_path, None)
        if not size:
            return None
        buf = ctypes.create_string_buffer(size)
        if not ver.GetFileVersionInfoW(exe_path, 0, size, buf):
            return None
        ptr = ctypes.c_void_p()
        length = wintypes.UINT()
        if not ver.VerQueryValueW(buf, "\\", ctypes.byref(ptr), ctypes.byref(length)) or not ptr.value:
            return None
        # VS_FIXEDFILEINFO 前四个 DWORD：签名、结构版本、FileVersionMS、FileVersionLS
        # First four DWORDs of VS_FIXEDFILEINFO: signature, struct version, MS, LS
        fixed = ctypes.cast(ptr, ctypes.POINTER(ctypes.c_uint32 * 4)).contents
        if fixed[0] != 0xFEEF04BD:
            return None
        ms, ls = fixed[2], fixed[3]
        return (ms >> 16, ms & 0xFFFF, ls >> 16)
    except Exception:
        return None


def candidate_paths(system: str, env: Mapping[str, str], home: str,
                    mac_app_dirs: Optional[Sequence[str]] = None) -> List[str]:
    """
    按优先级列出可能的安装位置（只列路径，不检查是否存在）。

    参数:
    system (str): platform.system() 的值（"Darwin" / "Windows" / 其他）
    env (Mapping[str, str]): 环境变量
    home (str): 用户主目录
    mac_app_dirs (Optional[Sequence[str]]): macOS 上放 .app 的目录；None 为
        /Applications 与 ~/Applications（测试时注入）

    返回:
    List[str]: 候选路径；开发用环境变量最先

    Candidate install paths in priority order (the developer override first):
    macOS /Applications then ~/Applications; Windows %LOCALAPPDATA%\\Birdsville
    (NSIS per-user default) then %ProgramFiles%\\Birdsville (MSI default).
    """
    paths: List[str] = []
    override = env.get(ENV_OVERRIDE)
    if override:
        paths.append(override)
    if system == "Darwin":
        dirs = list(mac_app_dirs) if mac_app_dirs is not None else ["/Applications"]
        dirs.append(os.path.join(home, "Applications"))
        paths.extend(os.path.join(d, "Birdsville.app") for d in dirs)
    elif system == "Windows":
        for var in ("LOCALAPPDATA", "ProgramFiles"):
            base = env.get(var)
            if base:
                paths.append(os.path.join(base, "Birdsville", "birdsville.exe"))
    # 去重但保持顺序 / dedupe, keep order
    seen = set()
    unique = []
    for p in paths:
        key = os.path.normcase(os.path.normpath(p))
        if key not in seen:
            seen.add(key)
            unique.append(p)
    return unique


def _exists_for(system: str, path: str) -> bool:
    """macOS 要求是 .app 目录，其他平台要求是文件 / .app folder on macOS, a file elsewhere."""
    return os.path.isdir(path) if system == "Darwin" else os.path.isfile(path)


def find_birdsville(system: Optional[str] = None, env: Optional[Mapping[str, str]] = None,
                    home: Optional[str] = None, mac_app_dirs: Optional[Sequence[str]] = None,
                    version_reader: Optional[VersionReader] = None) -> Lookup:
    """
    查找可用的 Birdsville。按候选顺序取第一份版本够新（或读不到版本）的；都太旧时
    报 too_old 并带上最新的一份；一份都没有时报 missing。

    参数:
    system (Optional[str]): 平台名；None 为本机 platform.system()
    env (Optional[Mapping[str, str]]): 环境变量；None 为 os.environ
    home (Optional[str]): 主目录；None 为 ~
    mac_app_dirs (Optional[Sequence[str]]): 见 candidate_paths
    version_reader (Optional[VersionReader]): 读版本号的函数；None 按平台选

    返回:
    Lookup: 查找结果

    Find a usable Birdsville: the first candidate whose version is new enough (or
    unknown); otherwise too_old with the newest copy found, or missing.
    """
    system = system or platform.system()
    env = os.environ if env is None else env
    home = home or os.path.expanduser("~")
    if version_reader is None:
        version_reader = _mac_version if system == "Darwin" else _windows_version
    too_old: List[BirdsvilleApp] = []
    for path in candidate_paths(system, env, home, mac_app_dirs):
        if not _exists_for(system, path):
            continue
        app = BirdsvilleApp(path=path, version=version_reader(path))
        if app.version is None or app.version >= MIN_VERSION:
            return Lookup(STATUS_OK, app)
        too_old.append(app)
    if too_old:
        newest = max(too_old, key=lambda a: a.version or (0, 0, 0))
        return Lookup(STATUS_TOO_OLD, newest)
    return Lookup(STATUS_MISSING, None)


def find_installed() -> Lookup:
    """
    查找本机实际安装的 Birdsville（界面层只调这一个入口）。测试的根 conftest 把它
    替换成「未安装」，免得开发机上装了 Birdsville 时跑测试真的把它启动起来。

    返回:
    Lookup: 本机的查找结果

    Look up the Birdsville installed on this machine; the only entry point the UI
    uses. The root conftest replaces it with "missing" so tests never launch it.
    """
    return find_birdsville()


def launch_command(app: BirdsvilleApp, folder: str, system: Optional[str] = None) -> List[str]:
    """
    拼出用 Birdsville 打开 folder 的命令。

    参数:
    app (BirdsvilleApp): 要启动的 Birdsville
    folder (str): 要打开的目录
    system (Optional[str]): 平台名；None 为本机

    返回:
    List[str]: 命令行参数列表（不经 shell，中文路径原样传递）

    Command that opens folder in Birdsville (no shell; non-ASCII paths pass as is).
    """
    system = system or platform.system()
    if system == "Darwin":
        return ["open", "-a", app.path, folder]
    return [app.path, folder]


def launch(app: BirdsvilleApp, folder: str, system: Optional[str] = None,
           popen: Callable[..., object] = subprocess.Popen) -> None:
    """
    以与 SuperPicky 脱钩的方式用 Birdsville 打开 folder（不等待、不接管道）。

    参数:
    app (BirdsvilleApp): 要启动的 Birdsville
    folder (str): 要打开的目录
    system (Optional[str]): 平台名；None 为本机
    popen (Callable): 进程启动函数（测试时注入）

    异常:
    FileNotFoundError: folder 不存在
    OSError: 启动失败（由调用方记日志并回退到旧方式）

    Open folder in Birdsville, detached from SuperPicky (no wait, no pipes).
    Raises FileNotFoundError if folder is missing, OSError if the launch fails.
    """
    if not os.path.isdir(folder):
        raise FileNotFoundError(folder)
    system = system or platform.system()
    kwargs: Dict[str, object] = {
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "close_fds": True,
    }
    if system == "Windows":
        kwargs["creationflags"] = WINDOWS_DETACHED_FLAGS
    popen(launch_command(app, folder, system), **kwargs)
