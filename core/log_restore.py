# -*- coding: utf-8 -*-
"""
处理日志回放 / Processing-log replay.

重新浏览一个已处理过的目录时，把该目录根部的 ``superpicky.log`` 读回控制台，
让用户不重跑也能看到上次的处理过程。

为什么读根目录那一份：主窗口的控制台内容由 ``MainWindow._log`` 渲染，而
``ProcessingWorker.log_callback`` 会把同一条消息同时写进
``<选中目录>/superpicky.log``（见 ui/main_window.py 的 ``log_callback``）。
批量模式下子目录里也有同名日志，但那只是 ``photo_processor`` 直接调
``tools.utils.log_message`` 写的调试细节（补救扫描/YOLO 调试等），从未进过
控制台，所以回放只认根目录那一份。

日志文件只留文本，行级别（info/warning/species…）没有落盘，因此这里按内容
反推标签：能精确还原的（逐张结果行、Bird ID 行）精确还原，其余按惯例归类。
这是刻意的近似，目的是让回放读起来与当时的控制台一致，而不是逐字节复刻。

本模块不依赖 Qt，只负责「读文件 → 结构化行」，着色与插入由
``ui/main_window.py`` 完成，便于单元测试。

Replay of a processed directory's console log.

The main window's console is rendered by ``MainWindow._log``; the same messages
are mirrored to ``<selected dir>/superpicky.log`` by the worker's log callback,
so that file is what we replay. Per-subdirectory logs in batch mode only hold
``photo_processor`` debug details that never reached the console, so they are
ignored here.

Log files keep no level information, so tags are inferred from the text: lines
we can classify exactly (per-photo results, Bird ID lines) are restored exactly
and the rest fall back to conventions. Qt-free on purpose: this module turns a
file into structured lines; ui/main_window.py does the colouring.
"""
from __future__ import annotations

import os
import re
from collections import deque
from typing import Callable, Iterable, Iterator, List, NamedTuple, Optional, Tuple

# 日志文件名（与 tools/utils.log_message 写入的名字一致）
# Log file name (matches what tools/utils.log_message writes).
LOG_FILENAME = "superpicky.log"

# 回放行数上限：头部保留会话头（设置/系统信息），尾部保留最近的处理过程与统计报告。
# 超长日志（十万张照片可达数十万行）全量塞进 QTextEdit 会卡住 UI，故只取两端。
# Replay caps: keep the session header at the head and the most recent
# processing lines plus the final report at the tail. Feeding a multi-hundred-
# thousand-line log into QTextEdit would freeze the UI.
DEFAULT_HEAD_LINES = 80
DEFAULT_TAIL_LINES = 2000

# "[2026-09-19 19:44:50] 消息" —— log_message 写入的行首时间戳
# Line prefix written by tools.utils.log_message.
_TIMESTAMP_RE = re.compile(r"^\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})\]\s?(.*)$")

# "[001/3842] DSC06158.jpg | 3★ (...) | 1.2s" —— 逐张结果行
# Per-photo result line emitted by PhotoProcessor._log_photo_result_simple.
_PHOTO_LINE_RE = re.compile(r"^\[\d+/\d+\]\s")

# 会话头 / 段落标题 / "  Key : Value" 这类只写文件的结构化块
# Session header, section titles and "  Key : Value" rows (file-only blocks).
_SECTION_RE = re.compile(r"^\[[A-Za-z][A-Za-z ]*\]$")
_KEY_VALUE_RE = re.compile(r"^\s{2,}\S.*\s:\s")

# 会话起止标记（由 ui/main_window.py 的会话头/会话结束摘要写入，恒为英文，不随界面语言变）
# Session markers written by ui/main_window.py; always English, never localised.
_SESSION_START_MARK = "[Session Start]"
_SESSION_END_MARK = "[Session End]"

# 调试输出（如 ai_model 的 "DEBUG YOLO no_bird ..."）：经 log_message 写进同一份日志，
# 但从未显示在控制台 / Debug lines share the log file but never reached the console.
_DEBUG_PREFIX = "DEBUG "

# 会话结束摘要各行的取值规则 / Field patterns inside the session-end summary.
_SUMMARY_PATTERNS = {
    "total":          re.compile(r"Total Photos\s*:\s*(\d+)"),
    "picked":         re.compile(r"Picked\s*:\s*(\d+)"),
    "no_bird":        re.compile(r"No Bird\s*:\s*(\d+)"),
    "flying":         re.compile(r"Flying\s*:\s*(\d+)"),
    "focus_precise":  re.compile(r"Precise Focus\s*:\s*(\d+)"),
    "exposure_issue": re.compile(r"Exposure Issue\s*:\s*(\d+)"),
    "burst_groups":   re.compile(r"Burst Groups\s*:\s*(\d+)"),
}
_STAR_RE = re.compile(r"(\d)-Star\s*:\s*(\d+)")
_TOTAL_TIME_RE = re.compile(r"Total Time\s*:\s*([\d.]+)s")
_AVG_TIME_RE = re.compile(r"Avg per Photo\s*:\s*([\d.]+)s")


class LogLine(NamedTuple):
    """
    一条回放日志行 / One replayed log line.

    属性 / Attributes:
        time_text (str): "HH:MM:SS"，没有时间戳前缀时为空串 /
            Clock text, empty when the raw line carried no timestamp.
        message (str): 去掉时间戳前缀后的正文 / Message without the prefix.
        tag (str): 推断出的日志级别标签，取值与 MainWindow._log 的 tag 一致 /
            Inferred level tag, using MainWindow._log's vocabulary.
    """

    time_text: str
    message: str
    tag: str


class LogRestoreResult(NamedTuple):
    """
    一次日志回放的读取结果 / Result of reading a log for replay.

    属性 / Attributes:
        head (List[LogLine]): 文件开头的若干行 / Leading lines.
        tail (List[LogLine]): 文件结尾的若干行 / Trailing lines.
        skipped (int): 头尾之间被省略的行数 / Lines omitted between them.
        total (int): 文件总行数 / Total lines in the file.
    """

    head: List[LogLine]
    tail: List[LogLine]
    skipped: int
    total: int


def find_log_file(directory: str) -> Optional[str]:
    """
    找到目录对应的控制台日志文件。

    参数 / Parameters:
        directory (str): 已处理的照片目录 / A processed photo directory.

    返回 / Returns:
        Optional[str]: 日志文件绝对路径；不存在或不是文件时返回 None /
            Path to the log file, or None when absent.
    """
    if not directory:
        return None
    path = os.path.join(directory, LOG_FILENAME)
    return path if os.path.isfile(path) else None


def infer_tag(message: str) -> str:
    """
    按正文内容推断日志级别标签。

    还原优先级：逐张结果行与 Bird ID 行能精确还原（它们在产品代码里有固定
    格式与固定 level）；其余按符号与结构归类，取不到线索时归为 "info"——
    处理流程里绝大多数 ``_log`` 调用用的就是默认的 info。

    参数 / Parameters:
        message (str): 去掉时间戳前缀的日志正文 / Message without the prefix.

    返回 / Returns:
        str: MainWindow._log 能识别的 tag（species/photo_good/error/warning/
            success/muted/info/default）/ A tag understood by MainWindow._log.

    Infer a level tag from the message text. Per-photo and Bird ID lines have
    fixed formats and fixed levels in the product code, so they are restored
    exactly; everything else falls back to conventions, defaulting to "info"
    because most processing-time ``_log`` calls use the default info level.
    """
    text = message.strip()
    if not text:
        return "default"

    # 1. 识鸟结果行：core/photo_processor.py 用 "species" 级别输出
    #    Bird ID lines are logged with the "species" level.
    if "🐦" in text or "Bird ID [" in text or "Low confidence [" in text:
        return "species"

    # 2. 逐张结果行：3 星走 photo_good（绿），其余走 default
    #    Per-photo lines: 3-star uses photo_good (green), the rest default.
    if _PHOTO_LINE_RE.match(text):
        return "photo_good" if "3★" in text else "default"

    # 3. 符号级别：与 _log 的 error/warning/success 着色对应
    #    Symbol-based levels matching _log's error/warning/success colours.
    if "❌" in text or text.startswith("Error:"):
        return "error"
    if "⚠️" in text or "⚠" in text:
        return "warning"
    if "✅" in text:
        return "success"

    # 4. 会话头/统计块：只写文件、从未进过控制台，用弱化色排版，避免喧宾夺主
    #    Session header / summary blocks were file-only; render them muted.
    if set(text) <= {"=", "_", "━"} or _SECTION_RE.match(text) or _KEY_VALUE_RE.match(message):
        return "muted"

    return "info"


def parse_log_line(raw: str) -> LogLine:
    """
    解析一行原始日志文本。

    多行消息（如会话头）只有第一行带时间戳，后续行原样保留、时间列留空。

    参数 / Parameters:
        raw (str): 日志文件中的一行（不含换行符）/ One raw line, newline stripped.

    返回 / Returns:
        LogLine: 结构化后的行 / The structured line.

    Parse one raw log line. Multi-line messages (e.g. the session header) carry
    a timestamp only on their first line; continuation lines keep an empty
    clock column.
    """
    match = _TIMESTAMP_RE.match(raw)
    if match:
        message = match.group(3)
        return LogLine(time_text=match.group(2), message=message, tag=infer_tag(message))
    return LogLine(time_text="", message=raw, tag=infer_tag(raw))


def _is_separator(message: str) -> bool:
    """整行都是 "=" 的分隔线 / A line made only of "=" characters."""
    text = message.strip()
    return len(text) >= 20 and set(text) == {"="}


def iter_console_lines(raw_lines: Iterable[str]) -> Iterator[str]:
    """
    只保留处理时真正显示在控制台里的行。

    日志文件里有两类内容从未进过控制台，回放时若原样显示，中文界面会冒出一大段英文：
      1. 会话头 ``[Session Start]``（设置、系统信息）与会话结束 ``[Session End]`` 汇总块——
         它们刻意写成固定英文，供排查问题与 parse_session_summary 解析；
      2. ``DEBUG `` 开头的调试输出。
    会话块的识别：一条分隔线后紧跟会话标记行，即进入块。会话块是一条多行消息，只有
    第一行带时间戳，块内其余行都不带；而控制台日志每行都带时间戳——所以进入块后跳过
    所有不带时间戳的行，遇到下一条带时间戳的行即结束（不依赖块里有几条分隔线）。

    参数 / Parameters:
        raw_lines (Iterable[str]): 日志文件的原始行（不含换行符）/ Raw lines.

    返回 / Returns:
        Iterator[str]: 应回放的原始行 / Raw lines to replay.

    Keep only the lines that were shown in the console during processing: the
    English session header/summary blocks and DEBUG lines are file-only.
    """
    held: Optional[str] = None      # 待定的分隔线：看下一行才知道是否属于会话块
    in_block = False                # 正在跳过会话块
    for raw in raw_lines:
        message = parse_log_line(raw).message
        if in_block:
            if not _TIMESTAMP_RE.match(raw):
                continue
            in_block = False
        if held is not None:
            if _SESSION_START_MARK in message or _SESSION_END_MARK in message:
                held = None
                in_block = True
                continue
            yield held
            held = None
        if _is_separator(message):
            held = raw
            continue
        if message.lstrip().startswith(_DEBUG_PREFIX):
            continue
        yield raw
    if held is not None:
        yield held


def read_log_lines(
    path: str,
    head_limit: int = DEFAULT_HEAD_LINES,
    tail_limit: int = DEFAULT_TAIL_LINES,
) -> LogRestoreResult:
    """
    单遍读取日志文件，返回头部与尾部若干行。只统计、只返回处理时显示在控制台里的行
    （会话头/会话结束块与调试输出被过滤，见 iter_console_lines）。

    只保留两端且内存有界（尾部用定长 deque），因此对几十万行的日志同样安全。

    参数 / Parameters:
        path (str): 日志文件路径 / Path to the log file.
        head_limit (int): 保留的开头行数 / Number of leading lines to keep.
        tail_limit (int): 保留的结尾行数 / Number of trailing lines to keep.

    返回 / Returns:
        LogRestoreResult: 头部行、尾部行、省略行数与总行数 /
            Head lines, tail lines, omitted count and total count.

    异常 / Raises:
        OSError: 文件无法读取时由调用方处理 / Propagated to the caller.

    Read the log in a single pass with bounded memory (the tail uses a fixed
    deque), so multi-hundred-thousand-line logs stay safe.
    """
    head: List[str] = []
    tail: deque = deque(maxlen=max(0, tail_limit))
    total = 0

    with open(path, "r", encoding="utf-8", errors="replace") as handle:
        raw_lines = (raw.rstrip("\n").rstrip("\r") for raw in handle)
        for line in iter_console_lines(raw_lines):
            total += 1
            if len(head) < head_limit:
                head.append(line)
            else:
                tail.append(line)

    skipped = max(0, total - len(head) - len(tail))
    return LogRestoreResult(
        head=[parse_log_line(x) for x in head],
        tail=[parse_log_line(x) for x in tail],
        skipped=skipped,
        total=total,
    )


def _parse_species_line(text: str) -> List[dict]:
    """
    解析 ``[BirdID Identified]`` 下面那行 "中文名/English, 中文名/English, …"。

    参数 / Parameters:
        text (str): 鸟种行正文 / The species line.

    返回 / Returns:
        List[dict]: ``{"cn_name": ..., "en_name": ...}`` 列表；"None" 或空行返回
            空列表 / Species dicts; empty for "None" or a blank line.

    Parse the species line written under ``[BirdID Identified]``.
    """
    text = text.strip()
    if not text or text == "None":
        return []

    species = []
    for chunk in text.split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        cn_name, _, en_name = chunk.partition("/")
        species.append({"cn_name": cn_name.strip(), "en_name": en_name.strip()})
    return species


def parse_session_summary(path: str) -> Optional[dict]:
    """
    取出日志里最后一次**已完成**处理的结束摘要，还原成 stats 字典。

    数据取自 ui/main_window.py 在会话结束时写进日志的 ``[Session End]`` 块
    （星级分布、精选、飞版、精焦、连拍、鸟种名录、总耗时）。用日志而不是重新
    统计 report.db，有两个理由：一是这些数字就是用户当时看到的那一份，逐字一致；
    二是总耗时根本没进库，只有日志里有。摘要块的标签恒为英文，不随界面语言变。

    只认最后一个 ``[Session End]``，且要求它出现在最后一个 ``[Session Start]``
    之后。否则说明最近一次处理没跑完（中途退出/崩溃），把上一轮的完成统计端出来
    会谎报当前目录的状态，宁可不显示。

    参数 / Parameters:
        path (str): 日志文件路径 / Path to the log file.

    返回 / Returns:
        Optional[dict]: 可直接喂给 ``BirdIDDockWidget.show_completion_message``
            的 stats；没有已完成的会话时返回 None /
            A stats dict ready for the dock's completion panel, or None.

    Recover the last *completed* run's summary from the ``[Session End]`` block.
    The log is used rather than a fresh report.db tally because these are the
    exact numbers the user saw, and because total time is never stored in the
    database. A ``[Session Start]`` after the last ``[Session End]`` means the
    most recent run never finished, and a stale summary would misreport the
    directory's state — so nothing is returned in that case.
    """
    last_start = -1
    last_end = -1
    block: List[str] = []

    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            for index, raw in enumerate(handle):
                message = parse_log_line(raw.rstrip("\n").rstrip("\r")).message
                if _SESSION_START_MARK in message:
                    last_start = index
                if _SESSION_END_MARK in message:
                    last_end = index
                    block = []                 # 新的结束块，丢掉上一轮 / restart
                elif last_end >= 0:
                    block.append(message)
    except OSError:
        return None

    if last_end < 0 or last_start > last_end:
        return None

    stats: dict = {}
    species: List[dict] = []
    in_species = False

    for line in block:
        stripped = line.strip()
        if stripped.startswith("[BirdID Identified]"):
            in_species = True
            continue
        if in_species:
            # 鸟种名录紧跟标题的一行；遇到下一个段落标题即结束
            # The species list is the single line after the title.
            if stripped and not stripped.startswith("["):
                species = _parse_species_line(stripped)
            in_species = False
            continue

        for key, pattern in _SUMMARY_PATTERNS.items():
            if key not in stats:
                match = pattern.search(line)
                if match:
                    stats[key] = int(match.group(1))

        star_match = _STAR_RE.search(line)
        if star_match:
            stats[f"star_{star_match.group(1)}"] = int(star_match.group(2))

        time_match = _TOTAL_TIME_RE.search(line)
        if time_match:
            stats["total_time"] = float(time_match.group(1))
        avg_match = _AVG_TIME_RE.search(line)
        if avg_match:
            stats["avg_time"] = float(avg_match.group(1))

    if "total" not in stats:
        # 摘要块残缺（写到一半被打断）→ 当作没有摘要 / Truncated block, ignore.
        return None

    stats["bird_species"] = species
    return stats


# 回放标签 → 引擎日志事件的级别；其余一律 info，与选片时实时日志的着色一致
# Replay tag -> log event level; anything else is info, matching the live log.
_EVENT_LEVELS = {"success": "success", "warning": "warning", "error": "error"}


def console_replay(directory: str, translate: Callable[..., str]) -> List[Tuple[str, str]]:
    """
    组装控制台要显示的历史日志：来源说明 + 首尾日志行（中间省略多少行会写明）+ 结束说明。

    参数 / Parameters:
        directory (str): 选过片的目录 / A culled folder.
        translate (Callable[..., str]): 按界面语言取文案 / Localized text lookup.

    返回 / Returns:
        List[Tuple[str, str]]: ``(级别, 文字)``；没有日志或日志为空时为空列表 /
            ``(level, text)`` pairs; empty when there is no log.

    异常 / Raises:
        OSError: 日志存在但读不了 / The log exists but cannot be read.

    Build the previous log as console lines: source header, first and last lines (saying
    how many were left out), the last completed run's summary when there is one, footer.
    """
    path = find_log_file(directory)
    if not path:
        return []
    result = read_log_lines(path)
    if result.total == 0:
        return []

    def row(line: LogLine) -> Tuple[str, str]:
        text = f"{line.time_text} {line.message}" if line.time_text else line.message
        return _EVENT_LEVELS.get(line.tag, "info"), text

    rows = [("info", translate("logs.replay_header", file=path))]
    rows.extend(row(line) for line in result.head)
    if result.skipped:
        rows.append(("info", translate("logs.replay_omitted", count=result.skipped, file=path)))
    rows.extend(row(line) for line in result.tail)
    # 4.x 写在日志里的英文汇总块不原样显示，换成一行当前语言的摘要；5.0 的日志没有这一块
    # 4.x logs end in an English summary block; show one localized line instead.
    stats = parse_session_summary(path)
    if stats:
        rows.append(("success", translate(
            "logs.replay_summary",
            total=stats.get("total", 0),
            s3=stats.get("star_3", 0),
            picked=stats.get("picked", 0),
            s2=stats.get("star_2", 0),
            s1=stats.get("star_1", 0),
            s0=stats.get("star_0", 0),
            no_bird=stats.get("no_bird", 0),
            minutes=f"{stats.get('total_time', 0.0) / 60:.1f}",
        )))
    rows.append(("info", translate("logs.replay_footer", total=result.total)))
    return rows
