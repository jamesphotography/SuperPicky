# -*- coding: utf-8 -*-
"""
随包只读数据库的统一打开方式 / One way to open the bundled read-only databases.

`bird_reference.sqlite`、`ebird_regions.db` 这类随安装包发布的数据库，引擎只读不写。
`sqlite3.connect(path)` 默认以读写方式（O_RDWR）打开文件；5.0 起引擎装在
`SuperPicky.app/Contents/Resources/engine/` 里，macOS 的「App 管理」保护会拦下
以读写方式打开已签名 app 包内文件的操作——由 app 启动的引擎进程会卡在 open()
系统调用上一直不返回（2026-12-18 实测：设置页「国家/地区」永远在转圈，app 退出后
留下孤儿进程；同一个引擎从终端启动则 0.2 s 正常）。只读打开（O_RDONLY）不受影响。

做法：用 URI `file:<路径>?mode=ro&immutable=1` 打开。
- mode=ro：只读打开，不会触发上面的拦截，也不会意外改坏随包数据。
- immutable=1：声明文件在连接期间不会变，SQLite 不加文件锁、不找日志文件，
  适合安装包里的静态数据（这些库都是 rollback journal 模式，不会有 -wal/-shm）。
- 路径用 `Path.resolve().as_uri()` 编码，中文、空格、`#`/`?` 与 Windows 盘符都正确。

Bundled databases such as `bird_reference.sqlite` and `ebird_regions.db` are only
read by the engine. `sqlite3.connect(path)` opens read-write (O_RDWR); since 5.0
the engine lives inside `SuperPicky.app/Contents/Resources/engine/`, and macOS
App Management blocks read-write opens of files inside a signed app bundle — an
engine process spawned by the app hangs in open() forever (seen 2026-12-18: the
Settings country picker spun forever and an orphan engine was left after quit;
the same engine started from Terminal finished in 0.2 s). Read-only opens are
not affected, so open through a `mode=ro&immutable=1` URI.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Union


def readonly_uri(db_path: Union[str, Path]) -> str:
    """
    把数据库路径转成只读、不可变的 SQLite URI。

    参数:
    db_path (str | Path): 数据库文件路径（相对路径按当前目录解析）

    返回:
    str: 形如 `file:///.../x.db?mode=ro&immutable=1` 的 URI

    Turn a database path into a read-only, immutable SQLite URI.

    Parameters:
    db_path (str | Path): database file path (relative paths resolve against cwd)

    Return:
    str: a URI like `file:///.../x.db?mode=ro&immutable=1`
    """
    return Path(db_path).resolve().as_uri() + "?mode=ro&immutable=1"


def connect_bundled_readonly(
    db_path: Union[str, Path], check_same_thread: bool = True
) -> sqlite3.Connection:
    """
    以只读方式打开随包数据库。

    参数:
    db_path (str | Path): 数据库文件路径
    check_same_thread (bool): 透传给 sqlite3.connect；多线程共用连接时传 False，
        调用方仍须自己加锁串行访问

    返回:
    sqlite3.Connection: 只读连接；任何写操作都会抛 sqlite3.OperationalError

    异常:
    sqlite3.OperationalError: 文件不存在或无法打开（只读模式不会新建空库）

    Open a bundled database read-only.

    Parameters:
    db_path (str | Path): database file path
    check_same_thread (bool): passed to sqlite3.connect; pass False when the
        connection is shared across threads (callers must still serialize access)

    Return:
    sqlite3.Connection: a read-only connection; any write raises OperationalError

    Raises:
    sqlite3.OperationalError: the file is missing or cannot be opened (read-only
        mode never creates an empty database)
    """
    return sqlite3.connect(
        readonly_uri(db_path), uri=True, check_same_thread=check_same_thread
    )
