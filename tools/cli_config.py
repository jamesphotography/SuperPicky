# -*- coding: utf-8 -*-
"""
命令行设置命令：config get / config set / config restore-defaults。

给 Birdsville 的设置窗口用：它按 `config get --jsonl` 的描述画出「选片 / 识鸟 /
输出与元数据 / 实验室」这些分类，用户改了什么再经 `config set` 交回来。字段表、
取值范围和联动规则都在 core.settings_schema，这里只负责命令行参数、读写配置文件
和输出事件。

``--jsonl`` 输出沿用 process 命令的协议（stdout 只有 JSON 行，日志走 stderr）：
  - ``settings_section`` 每个小节一条（get / restore-defaults）
  - ``settings_changed`` 实际改了的字段（set）
  - ``result``          恢复默认的结果与备份路径（restore-defaults）
  - ``error``           带 ``code``：unknown_key / bad_value / save_failed
  - ``done``            每次必发且只发一次

CLI settings commands for Birdsville's settings window. The schema, ranges
and linkage rules live in core.settings_schema; this module handles the CLI
arguments, the config file and the events.
"""

import argparse
from typing import Any, Dict, List, Optional, TextIO, Tuple

from tools.i18n import get_i18n, t


def add_config_commands(subparsers: argparse._SubParsersAction) -> None:
    """
    注册 `config` 命令及其 get / set / restore-defaults 子命令。

    参数:
    subparsers (argparse._SubParsersAction): 主解析器的子命令集合

    Register the `config` command and its get / set / restore-defaults
    subcommands.
    """
    p_config = subparsers.add_parser('config', help=t('cli.cmd_config'))
    actions = p_config.add_subparsers(dest='config_action')

    p_get = actions.add_parser('get', help=t('cli.cmd_config_get'))
    p_get.add_argument('--jsonl', action='store_true', help=t('cli.help_wb_jsonl'))

    p_set = actions.add_parser('set', help=t('cli.cmd_config_set'))
    p_set.add_argument('--jsonl', action='store_true', help=t('cli.help_wb_jsonl'))
    p_set.add_argument('pairs', nargs='+', metavar='key=value',
                       help=t('cli.help_config_pairs'))

    p_restore = actions.add_parser('restore-defaults', help=t('cli.cmd_config_restore'))
    p_restore.add_argument('--jsonl', action='store_true', help=t('cli.help_wb_jsonl'))


class _Output:
    """
    设置命令的输出：``--jsonl`` 时发 JSONL 事件，否则打印给人看的文字。
    Output for the settings commands: JSONL events, or human-readable text.
    """

    def __init__(self, jsonl: bool, stream: Optional[TextIO]) -> None:
        """
        参数:
        jsonl (bool): 是否输出 JSONL
        stream (Optional[TextIO]): 真实 stdout（main 里在重定向前保存的那个）

        Parameters:
        jsonl (bool): whether to emit JSONL
        stream (Optional[TextIO]): the real stdout saved before redirection
        """
        self.jsonl = jsonl
        self.emitter = None
        if jsonl:
            from tools.jsonl_events import JsonlEmitter, ensure_cli_stdio

            self.emitter = JsonlEmitter(stream if stream is not None else ensure_cli_stdio())

    def sections(self, sections: List[Dict[str, Any]]) -> None:
        """发出 / 打印全部小节。/ Emit or print every section."""
        for sec in sections:
            if self.emitter:
                self.emitter.emit_raw({"event": "settings_section", **sec})
            else:
                print(f"[{sec['title']}]")
                for fld in sec["fields"]:
                    print(f"  {fld['key']} = {fld['value']}    # {fld['label']}")

    def event(self, payload: Dict[str, Any], text: str) -> None:
        """发一条事件，或打印对应的文字。/ Emit one event or print its text."""
        if self.emitter:
            self.emitter.emit_raw(payload)
        else:
            print(text)

    def error(self, code: str, message: str) -> int:
        """
        报告致命错误并结束（done failed）。

        参数:
        code (str): 错误标识（unknown_key 等）
        message (str): 已翻译、带模块名的错误文字

        返回:
        int: 退出码 1

        Report a fatal error and finish with done=failed; returns exit code 1.
        """
        if self.emitter:
            self.emitter.emit_error(message, fatal=True, code=code)
            self.emitter.emit_done("failed")
        else:
            print(message)
        return 1

    def done(self, summary: Dict[str, Any]) -> int:
        """正常结束（done ok），返回退出码 0。/ Finish with done=ok; returns 0."""
        if self.emitter:
            self.emitter.emit_done("ok", summary=summary)
        return 0


def _split_pairs(pairs: List[str]) -> Tuple[List[Tuple[str, str]], Optional[str]]:
    """
    把 `key=value` 参数拆开；只在第一个 `=` 处拆，值里可以再有 `=`。

    参数:
    pairs (List[str]): 命令行参数

    返回:
    Tuple[List[Tuple[str, str]], Optional[str]]: (拆好的列表, 第一个不合格的参数或 None)

    Split `key=value` arguments at the first `=`; returns the pairs and the
    first malformed argument (or None).
    """
    out: List[Tuple[str, str]] = []
    for item in pairs:
        key, sep, value = item.partition("=")
        if not sep or not key.strip():
            return out, item
        out.append((key.strip(), value))
    return out, None


def _describe(cfg: Any) -> List[Dict[str, Any]]:
    """按当前界面语言生成全部小节描述。/ Describe every section in the current language."""
    from core.settings_schema import describe

    return describe(cfg, get_i18n().t)


def _summary(sections: List[Dict[str, Any]]) -> Dict[str, int]:
    """done 里的统计：小节数与字段数。/ Section and field counts for done."""
    return {"sections": len(sections), "fields": sum(len(s["fields"]) for s in sections)}


def run_config(args: argparse.Namespace, *, out: Optional[TextIO] = None) -> int:
    """
    执行 config get / set / restore-defaults。

    set 的步骤：先从磁盘重新读一遍配置（别的进程可能刚改过），在内存里全部改完、
    校验通过后才写一次盘（先写临时文件再替换，见 AdvancedConfig.save）；任一项不认识
    或不合法就什么都不写。

    参数:
    args (argparse.Namespace): 解析好的参数（config_action / jsonl / pairs）
    out (Optional[TextIO]): 真实 stdout（JSONL 写这里）

    返回:
    int: 退出码，0 成功、1 失败

    Run config get / set / restore-defaults. `set` re-reads the config from
    disk, applies everything in memory and writes once; any unknown key or
    bad value writes nothing.
    """
    output = _Output(bool(getattr(args, "jsonl", False)), out)
    try:
        return _run(args, output)
    except Exception as exc:  # noqa: BLE001
        # 兜底：任何意外都要发 error + done，调用方才不会一直等
        # Safety net: always finish with error + done so the caller never hangs.
        import traceback

        traceback.print_exc()
        return output.error("internal", f"Config: {type(exc).__name__}: {exc}")


def _run(args: argparse.Namespace, output: "_Output") -> int:
    """
    run_config 的主体（异常由 run_config 兜底）。

    参数:
    args (argparse.Namespace): 解析好的参数
    output (_Output): 输出

    返回:
    int: 退出码

    Body of run_config; run_config catches unexpected exceptions.
    """
    from advanced_config import AdvancedConfig, get_advanced_config
    from core.settings_schema import SettingsError, apply_changes

    action = getattr(args, "config_action", None)
    shared = get_advanced_config()

    if action == "get":
        sections = _describe(shared)
        output.sections(sections)
        return output.done(_summary(sections))

    if action == "set":
        pairs, malformed = _split_pairs(list(args.pairs))
        if malformed is not None:
            return output.error("bad_value", "Config: " + t("cli.config_bad_pair", arg=malformed))
        fresh = AdvancedConfig(config_file=shared.config_file)
        try:
            result = apply_changes(fresh, pairs)
        except SettingsError as exc:
            key = "cli.config_unknown_key" if exc.code == "unknown_key" else "cli.config_bad_value"
            return output.error(exc.code, "Config: " + t(key, name=exc.key, value=exc.raw))
        if result.changed and not fresh.save():
            return output.error("save_failed",
                                "Config: " + t("cli.config_save_failed", path=fresh.config_file))
        # 本进程里的共享实例也换成新值，之后同一进程的代码读到的一致
        # Keep this process's shared instance in step with what was written.
        shared.config = fresh.config
        output.event(
            {"event": "settings_changed", "changed": result.changed,
             "clamped": result.clamped, "linked": result.linked},
            "\n".join(f"{k} = {v}" for k, v in result.changed.items()) or t("cli.config_unchanged"),
        )
        return output.done({"changed": len(result.changed)})

    if action == "restore-defaults":
        try:
            backup = shared.restore_defaults()
        except OSError:
            return output.error("save_failed",
                                "Config: " + t("cli.config_save_failed", path=shared.config_file))
        output.event({"event": "result", "ok": True, "backup": backup},
                     t("cli.config_restored", path=backup or "-"))
        sections = _describe(shared)
        output.sections(sections)
        return output.done(_summary(sections))

    return output.error("bad_value", "Config: " + t("cli.config_no_action"))


def add_regions_command(subparsers: argparse._SubParsersAction) -> None:
    """
    注册 `regions [国家代码]` 命令：给设置里的识鸟国家 / 省州选择框提供列表。

    参数:
    subparsers (argparse._SubParsersAction): 主解析器的子命令集合

    Register `regions [COUNTRY]`, the lists behind the Bird ID country /
    region pickers.
    """
    p_regions = subparsers.add_parser('regions', help=t('cli.cmd_regions'))
    p_regions.add_argument('country', nargs='?', default=None, help=t('cli.help_regions_country'))
    p_regions.add_argument('--jsonl', action='store_true', help=t('cli.help_wb_jsonl'))
    # 本机所在国由外壳（Birdsville）读系统地区后传入；引擎自己不读，免得依赖 Qt。
    # The shell (Birdsville) reads the OS region and passes it in; the engine does not, so it needs no Qt.
    p_regions.add_argument('--system-country', default=None, metavar='XX',
                           help='ISO 3166-1 alpha-2 code of the OS region (optional)')


def run_regions(args: argparse.Namespace, *, out: Optional[TextIO] = None) -> int:
    """
    输出国家列表，或某个国家的省州列表（名字按当前界面语言）。

    不带国家：一条 ``result``，含 ``countries``（code / name / has_regions，约 250 个）、
    ``shortlist``（常用国家代码，与旧界面国家下拉的前几项一致）和 ``auto_label``
    （「自动检测 (GPS)」的文字）。带国家：一条 ``result``，含 ``country`` / ``name`` /
    ``entire_label``（「整个国家/地区」）/ ``regions``（code / name）。国家不认识时
    ``error``（code: unknown_country）。数据来自 core.region_data，与识鸟过滤同一份。

    参数:
    args (argparse.Namespace): 解析好的参数（country / jsonl）
    out (Optional[TextIO]): 真实 stdout

    返回:
    int: 退出码，0 成功、1 失败

    Print the country list, or one country's subregions, named in the current
    UI language; the data is the same eBird region data the filter uses.
    """
    output = _Output(bool(getattr(args, "jsonl", False)), out)
    try:
        return _run_regions(args, output)
    except Exception as exc:  # noqa: BLE001
        import traceback

        traceback.print_exc()
        return output.error("internal", f"BirdID: {type(exc).__name__}: {exc}")


def _home_country(args: argparse.Namespace) -> Optional[str]:
    """
    本机所在国：优先用 --system-country（两位字母才算数），否则退回 system_country_code()
    （有 Qt 才读得到，没有则 None）。

    参数:
    args (argparse.Namespace): regions 的参数

    返回:
    str or None: 大写国家代码，未知为 None

    The OS country: --system-country when it is two letters, else
    system_country_code() (needs Qt; None without it).
    """
    from core.country_shortlist import system_country_code

    given = (getattr(args, "system_country", None) or "").strip().upper()
    if len(given) == 2 and given.isalpha():
        return given
    return system_country_code()


def _run_regions(args: argparse.Namespace, output: "_Output") -> int:
    """
    run_regions 的主体（异常由 run_regions 兜底）。

    参数:
    args (argparse.Namespace): 解析好的参数
    output (_Output): 输出

    返回:
    int: 退出码

    Body of run_regions; run_regions catches unexpected exceptions.
    """
    from advanced_config import get_advanced_config
    from core.country_shortlist import country_display_name, effective_shortlist
    from core.region_data import country_index, load_regions_data, region_display_name

    i18n = get_i18n()
    is_english = i18n.current_lang.startswith("en")
    index = country_index(load_regions_data())
    if not index:
        return output.error("regions_unavailable", "BirdID: " + t("cli.regions_unavailable"))

    code = (getattr(args, "country", None) or "").strip().upper()
    if not code:
        countries = [
            {"code": c, "name": country_display_name(c, i18n.t, is_english, index) or c,
             "has_regions": bool(entry.get("has_regions"))}
            for c, entry in index.items()
        ]
        shortlist = [c for c in effective_shortlist(get_advanced_config().birdid_country_shortlist,
                                                    _home_country(args)) if c in index]
        output.event(
            {"event": "result", "ok": True, "auto_label": i18n.t("birdid.country_auto_gps"),
             "shortlist": shortlist, "countries": countries},
            "\n".join(f"{c['code']}  {c['name']}" for c in countries),
        )
        return output.done({"total": len(countries)})

    entry = index.get(code)
    if entry is None:
        return output.error("unknown_country",
                            "BirdID: " + t("cli.regions_unknown_country", code=code))
    regions = [{"code": r.get("code"), "name": region_display_name(r, is_english)}
               for r in entry.get("regions", [])]
    name = country_display_name(code, i18n.t, is_english, index) or code
    output.event(
        {"event": "result", "ok": True, "country": code, "name": name,
         "entire_label": i18n.t("birdid.region_entire_country"), "regions": regions},
        "\n".join([f"{code}  {name}"] + [f"  {r['code']}  {r['name']}" for r in regions]),
    )
    return output.done({"total": len(regions)})
