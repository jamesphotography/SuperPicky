# -*- coding: utf-8 -*-
"""已处理目录的离线导出入口 / Offline exports from one processed directory."""

from __future__ import annotations

import errno
import os
import sqlite3
import sys
from argparse import Namespace
from collections.abc import Callable
from contextlib import closing
from dataclasses import replace
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import cast

from core.superpicky_dir import SUPERPICKY_DIRNAME
from tools.i18n import t
from tools.report_db import ReportDB


def _load_photos(directory: Path) -> list[dict]:
    """只读载入照片，不初始化或升级数据库 / Read photos without initializing or migrating the DB."""
    db_path = directory / SUPERPICKY_DIRNAME / ReportDB.DB_FILENAME
    if not db_path.is_file():
        raise ValueError(t("cli.export_no_db", path=db_path))

    def _read_rows(uri: str) -> list[dict]:
        with closing(sqlite3.connect(uri, uri=True)) as db:
            db.row_factory = sqlite3.Row
            return [
                dict(row)
                for row in db.execute("SELECT * FROM photos ORDER BY filename")
            ]

    try:
        # 保留 SQLite 的 WAL 读取能力；immutable 会忽略正在使用的日志。
        # Keep WAL reads enabled; immutable mode is not safe for a live database.
        rows = _read_rows(f"{db_path.as_uri()}?mode=ro")
    except sqlite3.OperationalError as exc:
        # 只读卷/无权限创建 -shm 文件时，WAL 数据库以 mode=ro 打开会报错，回退到 immutable=1。
        # On read-only volumes where SQLite cannot create -shm for WAL, fall back to immutable=1.
        msg = str(exc).lower()
        if "readonly" in msg or "unable to open" in msg or "attempt to write" in msg:
            try:
                rows = _read_rows(f"{db_path.as_uri()}?mode=ro&immutable=1")
            except sqlite3.Error as fallback_exc:
                raise ValueError(
                    t("cli.export_db_unreadable", path=db_path, error=fallback_exc)
                ) from fallback_exc
        else:
            raise ValueError(t("cli.export_db_unreadable", path=db_path, error=exc)) from exc
    except sqlite3.Error as exc:
        raise ValueError(t("cli.export_db_unreadable", path=db_path, error=exc)) from exc
    if not rows:
        raise ValueError(t("cli.export_db_empty", path=db_path))
    return rows


def _output_path(output: str | Path, suffixes: tuple[str, ...], force: bool) -> Path:
    """校验输出类型和覆盖选项 / Validate the output type and overwrite option."""
    path = Path(output).expanduser().absolute()
    if path.suffix.lower() not in suffixes:
        raise ValueError(t("cli.export_bad_suffix", suffixes=" / ".join(suffixes), path=path))
    if not path.parent.is_dir():
        raise ValueError(t("cli.export_no_parent", path=path.parent))
    if os.path.lexists(path) and not force:
        raise ValueError(t("cli.export_exists", path=path))
    return path


def _publish(output: Path, force: bool, write: Callable[[str], None]) -> None:
    """先写临时文件，再发布到目标位置 / Stage a complete file before publishing it."""
    with TemporaryDirectory(prefix=".superpicky-export-", dir=output.parent) as staging:
        temporary = Path(staging) / "export"
        write(str(temporary))
        if force:
            os.replace(temporary, output)
            return
        try:
            # Windows 的 rename 不覆盖目标；POSIX 用 link 避免检查和发布之间的竞态。
            # Windows rename is exclusive; on POSIX link closes the check/publish race.
            if os.name == "nt":
                os.rename(temporary, output)
            else:
                os.link(temporary, output)
        except FileExistsError as exc:
            raise ValueError(t("cli.export_exists", path=output)) from exc
        except OSError as exc:
            # ExFAT / FAT32 等文件系统不支持硬链接（ENOTSUP/EPERM/EXDEV/EOPNOTSUPP），
            # 降级为存在检查 + os.replace。
            # Filesystems without hardlink support (ExFAT/FAT32) raise ENOTSUP/EPERM/EXDEV;
            # fall back to existence check + os.replace.
            fallback_errnos = {
                code
                for code in (
                    getattr(errno, "ENOTSUP", None),
                    getattr(errno, "EOPNOTSUPP", None),
                    getattr(errno, "EPERM", None),
                    getattr(errno, "EXDEV", None),
                )
                if code is not None
            }
            if exc.errno in fallback_errnos:
                if os.path.lexists(output):
                    raise ValueError(t("cli.export_exists", path=output)) from exc
                os.replace(temporary, output)
            else:
                raise


def _report_paths(directory: Path, photos: list[dict]) -> None:
    """解析报告生成器使用的路径 / Resolve the paths consumed by the report builder."""
    for row in photos:
        for key in ("current_path", "original_path", "temp_jpeg_path"):
            if row.get(key):
                row[key] = str(directory / row[key])


def export_report(args: Namespace) -> int:
    """把单个目录的照片记录导出为 HTML / Export one folder as HTML (0 success, 1 failure).

    Args: directory, output (.html or .htm), optional force, title and text_only.
    """
    from constants import APP_VERSION
    from core import report_export
    from tools.i18n import get_i18n

    try:
        directory = Path(args.directory).expanduser().absolute()
        force = getattr(args, "force", False)
        output = _output_path(args.output, (".html", ".htm"), force)
        photos = _load_photos(directory)
        _report_paths(directory, photos)
        title = (getattr(args, "title", None) or "").strip() or directory.name
        data = replace(
            report_export.aggregate(photos, include_gps=False), dir_name=title
        )
        encoded: dict[str, str] = {}
        if not getattr(args, "text_only", False):
            for job in report_export.collect_image_jobs(data):
                preview = report_export.encode_preview(
                    job.path, job.max_edge, job.quality
                )
                if preview:
                    encoded[job.job_id] = preview
        html = report_export.build_html(
            data,
            encoded,
            is_zh=get_i18n().current_lang.startswith("zh"),
            app_version=APP_VERSION,
            generated_at=datetime.now().strftime("%Y-%m-%d %H:%M"),
        )
        _publish(
            output,
            force,
            lambda path: report_export.write_report_atomically(path, html),
        )
    except (OSError, ValueError) as exc:
        print(t("cli.report_failed", error=exc), file=sys.stderr)
        return 1
    print(t("cli.report_saved", path=output))
    return 0


def export_ebird(args: Namespace) -> int:
    """生成本地 eBird CSV，不联网 / Write eBird Record Format locally (0 success, 1 failure).

    Args: directory, output (.csv), location, optional country, force and include_gps.
    Coordinates are omitted unless include_gps is True; nothing is uploaded.
    """
    from core import ebird_export
    from tools.country_names import known_country_codes

    try:
        location = getattr(args, "location", None) or ""
        location = location.translate(str.maketrans("", "", '"“”')).strip()
        if not location or len(location.splitlines()) > 1:
            raise ValueError(t("cli.ebird_bad_location"))
        raw_country = getattr(args, "country", None)
        country = "" if raw_country is None else raw_country.strip().upper()
        if raw_country is not None and country not in known_country_codes():
            raise ValueError(t("cli.ebird_bad_country"))
        directory = Path(args.directory).expanduser().absolute()
        force = getattr(args, "force", False)
        output = _output_path(args.output, (".csv",), force)
        photos = _load_photos(directory)
        # 精确点位可能暴露敏感地点；只有调用方明确选择时才写出坐标。
        # Exact coordinates can expose sensitive locations; require explicit opt-in.
        if not getattr(args, "include_gps", False):
            for row in photos:
                row.pop("gps_latitude", None)
                row.pop("gps_longitude", None)
        checklists = ebird_export.build_checklists(photos, location)
        if not checklists:
            raise ValueError(t("cli.ebird_no_records"))
        rows = ebird_export.to_rows(checklists)
        country_column = ebird_export.EBIRD_COLUMNS.index("Country Code")
        for row in rows:
            row[country_column] = country
        _publish(output, force, lambda path: ebird_export.write_csv(path, rows))
    except (OSError, ValueError, TypeError) as exc:
        print(t("cli.ebird_failed", error=exc), file=sys.stderr)
        return 1
    stats = ebird_export.summarize(checklists)
    print(t("cli.ebird_saved", path=output,
            checklists=stats["checklists"], rows=stats["rows"]))
    needs_review = cast(list[str], stats["needs_review"])
    if needs_review:
        print(t("cli.ebird_review"), file=sys.stderr)
        for note in needs_review:
            print(f"  {note}", file=sys.stderr)
    return 0
