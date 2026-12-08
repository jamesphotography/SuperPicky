"""
控制台（日志面板）追加 HTML 的公共入口。

主窗口的控制台是一个 ``QTextEdit``，各处都用 ``insertHtml`` 往文档末尾追加内容。
Qt 的行为是：纯行内片段（``<span>``、``<br>``）会并进文档最后那个段落，并沿用它的
段落格式。完成报告与欢迎语用 ``<div align="center">`` 收尾，于是之后追加的日志
（比如换目录时的「Selected folder」）会整段变成居中——issue #175。

这里统一在追加前检查末尾段落：不是左对齐就先开一个左对齐的新段落（末尾段落为空时
直接改它的格式，不多出空行），再插入内容。居中内容自己用 ``<div align="center">``
声明，不受影响。

Shared entry point for appending HTML to the main window console. Inline
fragments inserted at the end of a QTextEdit merge into the last block and
inherit its format, so anything logged after a centered report separator
became centered (issue #175). Before inserting, a non-left-aligned last block
is closed off with a fresh left-aligned block.
"""

from PySide6.QtCore import Qt
from PySide6.QtGui import QTextBlockFormat, QTextCursor
from PySide6.QtWidgets import QTextEdit


def append_console_html(edit: QTextEdit, html: str) -> None:
    """
    把 HTML 片段追加到控制台末尾，保证它不继承上一段的居中/右对齐格式，并滚动到底部。

    参数:
    edit (QTextEdit): 控制台控件
    html (str): 要追加的 HTML 片段（可直接传给 ``insertHtml``）

    返回:
    None

    Append an HTML fragment at the end of the console without inheriting a
    centered / right-aligned last block, then scroll to the bottom.

    Parameters:
    edit (QTextEdit): The console widget.
    html (str): An ``insertHtml``-ready fragment.
    """
    cursor = edit.textCursor()
    cursor.movePosition(QTextCursor.MoveOperation.End)

    horizontal = cursor.blockFormat().alignment() & Qt.AlignmentFlag.AlignHorizontal_Mask
    if horizontal not in (Qt.AlignmentFlag.AlignLeft, Qt.AlignmentFlag(0)):
        left = QTextBlockFormat(cursor.blockFormat())
        left.setAlignment(Qt.AlignmentFlag.AlignLeft)
        if cursor.block().length() <= 1:
            # 末尾段落为空：直接改格式，避免多出一行空白
            # Empty last block: just retarget its format, no extra blank line.
            cursor.setBlockFormat(left)
        else:
            # 末尾段落有内容（如居中分隔线）：另起一个左对齐段落
            # Last block has content (e.g. a centered separator): start a new left block.
            cursor.insertBlock(left)

    cursor.insertHtml(html)
    edit.setTextCursor(cursor)
    edit.ensureCursorVisible()
