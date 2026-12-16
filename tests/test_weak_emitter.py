# -*- coding: utf-8 -*-
"""
后台线程的发信号回调不能延长窗口寿命 / Worker-thread emit callbacks must not keep the window alive.

2026-12-16：改鸟种的后台线程闭包直接引用结果浏览器窗口，线程结束时释放了已关闭窗口的
最后一个引用，窗口在工作线程里析构，shiboken 把删除推迟到主线程后访问已释放内存而段错误
（test_species_filter_fallback + test_species_merge_integration + test_species_reidentify
三个文件连跑稳定复现）。现改用 _weak_emitter 只弱引用窗口。

A species-change worker closure held the results window strongly; its teardown destroyed a
closed window off the main thread and segfaulted. _weak_emitter now holds it weakly.
"""
import gc
import os
import sys

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PySide6.QtCore import QObject, Signal
from PySide6.QtWidgets import QApplication

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

_app = QApplication.instance() or QApplication([])


class _Owner(QObject):
    """带一个信号的最小对象 / Minimal QObject with one signal."""
    ping = Signal(int)


def test_emitter_forwards_args_to_the_signal():
    """窗口还在时照常发信号 / Emits normally while the owner is alive."""
    from ui.results_browser_window import _weak_emitter
    owner = _Owner()
    got = []
    owner.ping.connect(got.append)
    _weak_emitter(owner, "ping")(7)
    assert got == [7]


def test_emitter_does_not_keep_the_owner_alive():
    """回调不持有强引用：丢掉窗口后它真的被回收，回调变成空操作 /
    The callback holds no strong ref: the owner is collected and the call becomes a no-op."""
    import weakref
    from ui.results_browser_window import _weak_emitter
    owner = _Owner()
    probe = weakref.ref(owner)
    emit = _weak_emitter(owner, "ping")
    del owner
    gc.collect()
    assert probe() is None
    emit(1)   # 不抛异常 / must not raise
