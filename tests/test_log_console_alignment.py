"""
issue #175：选片完成后换目录，控制台新日志变成居中显示。

完成报告末尾是一条居中的分隔线（``<div align="center">``）。之后 ``_log`` 用
``insertHtml`` 往文档末尾追加纯行内片段时，Qt 会把它并进最后那个段落，
于是新目录的日志全部继承了居中格式。``ui.log_console.append_console_html``
负责在追加前把末尾段落恢复成左对齐。

Issue #175: after a cull, switching folders made new console lines centered,
because inline fragments appended at the end merge into the report's final
centered separator block.
"""

from PySide6.QtCore import Qt
from PySide6.QtWidgets import QApplication, QTextEdit

from ui.log_console import append_console_html

_app = QApplication.instance() or QApplication([])

# 与 main_window 完成报告相同的结构：居中标题 + 左对齐正文 + 居中收尾线
# Same shape as the main window's completion report.
_REPORT_HTML = (
    '<div align="center">━━━<br>REPORT<br>━━━</div>'
    '<div>&nbsp;</div>'
    '<div align="left">body</div>'
    '<div align="center">━━━</div><br>'
)


def _alignment_of(edit: QTextEdit, needle: str) -> Qt.AlignmentFlag:
    """
    返回包含 needle 的段落的水平对齐方式。

    参数:
    edit (QTextEdit): 控制台控件
    needle (str): 段落里要找的文字

    返回:
    Qt.AlignmentFlag: 该段落的水平对齐标志

    Return the horizontal alignment of the block containing ``needle``.
    """
    block = edit.document().begin()
    while block.isValid():
        if needle in block.text():
            return block.blockFormat().alignment() & Qt.AlignmentFlag.AlignHorizontal_Mask
        block = block.next()
    raise AssertionError(f"block containing {needle!r} not found")


def _is_left(alignment: Qt.AlignmentFlag) -> bool:
    """左对齐：AlignLeft 或未显式指定（Qt 默认按左对齐渲染）。 / Left or unset."""
    return alignment in (Qt.AlignmentFlag.AlignLeft, Qt.AlignmentFlag(0))


def test_log_after_centered_report_stays_left_aligned():
    edit = QTextEdit()
    append_console_html(edit, '<span>12:00</span> first<br>')
    append_console_html(edit, _REPORT_HTML)
    append_console_html(edit, '<span>13:00</span> Selected folder<br>')
    append_console_html(edit, '<span>13:00</span> next line<br>')

    assert _is_left(_alignment_of(edit, "Selected folder"))
    assert _is_left(_alignment_of(edit, "next line"))
    # 报告自己的居中收尾线不应被改成左对齐 / The report's own separator stays centered
    doc = edit.document()
    last_sep = [doc.findBlockByNumber(i) for i in range(doc.blockCount())
                if "━━━" in doc.findBlockByNumber(i).text()][-1]
    assert "Selected folder" not in last_sep.text()
    assert last_sep.blockFormat().alignment() & Qt.AlignmentFlag.AlignHCenter


def test_plain_log_lines_do_not_gain_extra_blank_blocks():
    """普通左对齐日志之间不应插入多余空段落。 / No extra blank blocks between plain lines."""
    edit = QTextEdit()
    append_console_html(edit, '<span>a</span> one<br>')
    append_console_html(edit, '<span>b</span> two<br>')
    assert edit.document().blockCount() == 1
