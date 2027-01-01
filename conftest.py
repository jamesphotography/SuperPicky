# -*- coding: utf-8 -*-
"""
全局测试隔离夹具：隔离进程级配置、i18n 语言、ONNX 缓存与 exiftool 单例，
杜绝「单跑绿、合跑红」及污染用户真实设置目录。

Global pytest isolation fixtures: temp-dir config, fixed test language,
session-scoped ONNX cache, and clean exiftool singleton.
"""
import pytest

# 测试统一用的界面语言：不随本机系统语言漂移
# Fixed UI language for tests, independent of the machine's locale.
TEST_LANGUAGE = "zh_CN"


def _restore_i18n_instances(saved: dict) -> None:
    """
    把各语言 i18n 实例的当前语言恢复到测试前（构造主窗口等会 switch_language 改共享实例）。

    参数:
    saved (dict): 注册表键 → 测试前的 current_lang

    Restore each shared i18n instance's language to its pre-test value.
    """
    from config import get_lazy_registry

    registry = get_lazy_registry()
    for key, lang in saved.items():
        inst = registry.get(key)
        if inst is not None and getattr(inst, "current_lang", lang) != lang:
            inst.switch_language(lang)


def _drop_instance_method_shadows() -> None:
    """
    清掉测试留在 exiftool 单例**实例**上的方法替身。

    pytest 的 monkeypatch.setattr(实例, "方法", 替身) 在还原时不会删除实例属性，
    而是把原方法作为绑定方法写回实例 __dict__——此后它永久遮住类上的同名方法，
    后续测试在类上打的补丁全部失效（2026-10-05：test_exiftool_write_mode_none
    合跑必挂的根因）。这里在每个测试后把这类遮挡删掉，让单例回到干净状态。

    Remove method shadows left on the exiftool singleton instance: monkeypatch's
    undo writes the original bound method back into the instance __dict__, which
    then hides later class-level patches.
    """
    import sys

    module = sys.modules.get("tools.exiftool_manager")
    inst = getattr(module, "exiftool_manager", None) if module else None
    if inst is None:
        return
    cls = type(inst)
    for name in list(vars(inst)):
        if callable(getattr(cls, name, None)) and callable(vars(inst)[name]):
            delattr(inst, name)


@pytest.fixture(autouse=True)
def _isolate_onnx_cache(monkeypatch, tmp_path_factory):
    """
    CoreML 编译缓存改写到本轮测试的临时目录，不写进用户真实的程序配置目录。
    Redirect the CoreML compile cache into this session's temp dir instead of the
    user's real app config directory.

    缓存每个模型要占几百 MB（BirdTrace 约 450 MB），测试里建 ONNX 会话就会生成。
    同一轮测试共用一个目录，后面的用例能命中缓存，省掉每次约 3 秒的编译。
    Each model's cache takes hundreds of MB; one directory per session lets later
    tests reuse it.
    """
    try:
        import core.onnx_runtime as onnx_runtime
    except Exception:          # 精简环境（纯逻辑测试）直接跳过 / minimal envs
        return
    cache_dir = tmp_path_factory.getbasetemp() / "onnx_cache"
    monkeypatch.setattr(onnx_runtime, "coreml_cache_root", lambda: cache_dir)


@pytest.fixture(autouse=True)
def _no_installed_birdsville(monkeypatch):
    """
    测试里一律当作没装 Birdsville：开发机上装了够新的 Birdsville 时，处理完成 /
    点「查看结果」的测试会真的把它启动起来。要测 Birdsville 分支的用例自己再替换
    find_installed。
    Treat Birdsville as not installed in every test, so a dev machine with it
    installed never launches it; tests of that branch patch find_installed again.
    """
    try:
        import core.birdsville_launcher as bl
    except Exception:          # 精简环境直接跳过 / minimal envs
        return
    monkeypatch.setattr(bl, "find_installed", lambda: bl.Lookup(bl.STATUS_MISSING, None))


@pytest.fixture(autouse=True)
def _isolate_global_state(tmp_path_factory):
    """
    每个用例自动隔离进程级共享状态，杜绝「单跑绿、合跑红」与改动用户真实设置：

    1. 配置：注入一份写到临时目录的 AdvancedConfig 单例（界面语言固定为
       TEST_LANGUAGE）。此前测试直接读写用户真实的 advanced_config.json，
       结果随本机设置漂移，还会改掉用户的设置。
    2. 界面语言：固定主语言；用例结束后把各共享 i18n 实例的语言恢复原状。
    3. exiftool 单例：用例结束后清掉留在实例上的方法替身。

    需要自定义配置的用例照常自己注入（在用例体内执行，晚于本 fixture，覆盖得住）。

    Per-test isolation of process-wide state: a temp-file config singleton with a
    fixed language, restored i18n instances, and a clean exiftool singleton.
    """
    try:
        from advanced_config import AdvancedConfig
        from config import get_lazy_registry
        from tools.i18n import get_i18n, set_primary_language
    except Exception:          # 精简环境（纯逻辑测试）直接跳过 / minimal envs
        yield
        return

    registry = get_lazy_registry()
    cfg_dir = tmp_path_factory.mktemp("sp_config")
    cfg = AdvancedConfig(config_file=str(cfg_dir / "advanced_config.json"))
    cfg.set_language(TEST_LANGUAGE)
    registry.set("advanced_config.instance", cfg)

    get_i18n(TEST_LANGUAGE)
    set_primary_language(TEST_LANGUAGE)
    saved_langs = {
        key: registry.get(key).current_lang
        for key in (f"i18n.instance::{lang}" for lang in ("zh_CN", "zh_TW", "en_US", "auto"))
        if registry.get(key) is not None
    }
    try:
        yield
    finally:
        registry.clear("advanced_config.instance")
        _restore_i18n_instances(saved_langs)
        set_primary_language(TEST_LANGUAGE)
        _drop_instance_method_shadows()
