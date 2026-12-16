#!/usr/bin/env python3
"""
鸟类识别停靠面板。
Bird-identification dock panel.

可停靠在主窗口边缘，负责识鸟入口（拖放/截图）与结果展示。
面板内置数据源（eBird）、国家、区域快速控件；配置通过 advanced_config 统一持久化。
Dockable beside the main window and responsible for BirdID entry (drop/screenshot)
and result display. Built-in data-source (eBird), country, and region quick controls
are provided; settings are persisted via advanced_config.
"""

import os
import sys
from typing import Any, Optional, cast

from PySide6.QtWidgets import (
    QDockWidget, QWidget, QVBoxLayout, QHBoxLayout,
    QLabel, QPushButton, QFrame, QScrollArea, QFileDialog,
    QProgressBar, QSizePolicy, QComboBox, QCheckBox,
    QStackedWidget, QApplication,
    QDialog, QListWidget, QDialogButtonBox, QListWidgetItem, QLineEdit,
)
from PySide6.QtCore import Qt, Signal, QThread, QTimer, QSize
from PySide6.QtGui import QPixmap, QImageReader, QDragEnterEvent, QDropEvent, QKeySequence, QShortcut

from ui.styles import COLORS, FONTS
from ui.combo_popup import style_combo_popup
from ui.icon_utils import stars_pixmap, tinted_png_path, load_tinted_icon, ICON_IDLE
from tools.i18n import get_i18n
from tools.pinyin_names import pinyin_for_ui

ALIGN_CENTER = Qt.AlignmentFlag.AlignCenter
ALIGN_RIGHT_VCENTER = (
    Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter
)
LEFT_BUTTON = Qt.MouseButton.LeftButton
POINTING_HAND_CURSOR = Qt.CursorShape.PointingHandCursor
SIZE_POLICY_EXPANDING = QSizePolicy.Policy.Expanding
SIZE_POLICY_PREFERRED = QSizePolicy.Policy.Preferred
ALLOWED_DOCK_AREAS = (
    Qt.DockWidgetArea.LeftDockWidgetArea | Qt.DockWidgetArea.RightDockWidgetArea
)
USER_ROLE = int(Qt.ItemDataRole.UserRole)
KEEP_ASPECT_RATIO = Qt.AspectRatioMode.KeepAspectRatio
SMOOTH_TRANSFORMATION = Qt.TransformationMode.SmoothTransformation


class IdentifyWorker(QThread):
    """后台识别线程"""
    finished = Signal(dict)
    error = Signal(str)

    def __init__(self, image_path: str, top_k: int = 5,
                 use_gps: bool = True, use_geo_filter: bool = True,
                 country_code: Optional[str] = None, region_code: Optional[str] = None,
                 name_format: Optional[str] = None):
        super().__init__()
        self.image_path = image_path
        self.top_k = top_k
        self.use_gps = use_gps
        self.use_geo_filter = use_geo_filter
        self.country_code = country_code
        self.region_code = region_code
        self.name_format = name_format

    def run(self):
        try:
            from birdid.bird_identifier import identify_bird
            result = identify_bird(
                self.image_path,
                top_k=self.top_k,
                use_gps=self.use_gps,
                use_geo_filter=self.use_geo_filter,
                country_code=self.country_code,
                region_code=self.region_code,
                name_format=self.name_format,
            )
            self.finished.emit(result)
        except Exception as e:
            self.error.emit(str(e))


class DropArea(QFrame):
    """拖放区域 - 深色主题"""
    fileDropped = Signal(str)


    def __init__(self):
        super().__init__()
        self.setObjectName("DropArea")
        self.i18n = get_i18n()
        self.setAcceptDrops(True)
        self.setMinimumSize(250, 160)
        self.setStyleSheet(f"""
            QFrame#DropArea {{
                border: 2px dashed {COLORS['border']};
                border-radius: 10px;
                background-color: {COLORS['bg_elevated']};
            }}
            QFrame#DropArea:hover {{
                border: 2px dashed {COLORS['accent']};
                background-color: {COLORS['bg_card']};
            }}
        """)

        layout = QVBoxLayout(self)
        layout.setAlignment(ALIGN_CENTER)
        layout.setSpacing(8)

        # 图标 - + 号
        icon_label = QLabel("+")
        icon_label.setStyleSheet(f"""
            font-size: 48px;
            font-weight: 300;
            color: {COLORS['text_tertiary']};
            background: transparent;
        """)
        icon_label.setAlignment(ALIGN_CENTER)
        layout.addWidget(icon_label)

        # 提示文字
        paste_key = QKeySequence(QKeySequence.StandardKey.Paste).toString(
            QKeySequence.SequenceFormat.NativeText
        )
        hint_label = QLabel(self.i18n.t("birdid.drag_hint", shortcut=paste_key))
        hint_label.setAlignment(ALIGN_CENTER)
        hint_label.setWordWrap(True)
        hint_label.setStyleSheet(f"""
            color: {COLORS['text_tertiary']};
            font-size: 13px;
            background: transparent;
        """)
        layout.addWidget(hint_label)

    def dragEnterEvent(self, event: QDragEnterEvent):
        if event.mimeData().hasUrls():
            event.acceptProposedAction()

    def dropEvent(self, event: QDropEvent):
        mime = event.mimeData()
        if mime.hasUrls():
            urls = mime.urls()
            if urls:
                file_path = urls[0].toLocalFile()
                self.fileDropped.emit(file_path)


    def mousePressEvent(self, event):
        if event.button() == LEFT_BUTTON:
            self.selectFile()

    def selectFile(self):
        file_path, _ = QFileDialog.getOpenFileName(
            self,
            self.i18n.t("birdid.select_image"),
            "",
            self.i18n.t("birdid.image_filter")
        )
        if file_path:
            self.fileDropped.emit(file_path)


class DropPreviewLabel(QLabel):
    """支持拖放的图片预览标签"""
    fileDropped = Signal(str)

    def __init__(self):
        super().__init__()
        self.setAcceptDrops(True)

    def dragEnterEvent(self, event: QDragEnterEvent):
        if event.mimeData().hasUrls():
            event.acceptProposedAction()

    def dropEvent(self, event: QDropEvent):
        urls = event.mimeData().urls()
        if urls:
            file_path = urls[0].toLocalFile()
            self.fileDropped.emit(file_path)


class ResultCard(QFrame):
    """识别结果卡片 - 深色主题，可点击选中"""

    clicked = Signal(int)  # 发送排名信号

    def __init__(self, rank: int, cn_name: str, en_name: str, confidence: float):
        super().__init__()
        self.setObjectName("ResultCard")
        self.rank = rank
        self.cn_name = cn_name
        self.en_name = en_name
        self.confidence = confidence
        self.i18n = get_i18n()
        self._selected = False

        self.setCursor(POINTING_HAND_CURSOR)
        self._update_style()

        # 外层水平布局：左侧色条 + 内容
        outer_layout = QHBoxLayout(self)
        outer_layout.setContentsMargins(0, 0, 0, 0)
        outer_layout.setSpacing(0)

        # 左侧色条（#1用teal，其余用暗色）
        self.accent_bar = QFrame()
        self.accent_bar.setFixedWidth(3)
        bar_color = COLORS['accent'] if rank == 1 else COLORS['fill']
        self.accent_bar.setStyleSheet(f"""
            QFrame {{
                background-color: {bar_color};
                border-radius: 3px;
            }}
        """)
        outer_layout.addWidget(self.accent_bar)

        # 内容布局
        content_widget = QWidget()
        content_widget.setStyleSheet("background: transparent;")
        layout = QHBoxLayout(content_widget)
        layout.setContentsMargins(10, 8, 10, 8)
        layout.setSpacing(8)

        # 排名
        rank_color = COLORS['accent'] if rank == 1 else COLORS['text_tertiary']
        self.rank_label = QLabel(f"#{rank}")
        self.rank_label.setStyleSheet(f"""
            font-size: 12px;
            font-weight: 600;
            color: {rank_color};
            min-width: 24px;
            background: transparent;
            font-family: {FONTS['mono']};
        """)
        layout.addWidget(self.rank_label)

        # 名称 - 只显示当前语言，单行不换行
        is_en = self.i18n.current_lang.startswith('en')
        # 繁体 TW 界面显示台湾鸟名；self.cn_name 仍是简体，供写库/改鸟种使用
        # zh_TW shows the Taiwan name; self.cn_name stays Simplified for data use.
        from tools.zh_convert import species_cn
        display_name = en_name if is_en else species_cn(cn_name or "")

        self.name_label = QLabel(display_name)
        self.name_label.setToolTip(self.i18n.t("birdid.click_to_copy"))
        self.name_label.setStyleSheet(f"""
            font-size: 13px;
            font-weight: 500;
            color: {COLORS['text_primary']};
            background: transparent;
        """)
        self.name_label.setSizePolicy(SIZE_POLICY_EXPANDING, SIZE_POLICY_PREFERRED)

        layout.addWidget(self.name_label, 1)

        # 中文鸟名的汉语拼音，紧跟鸟名之后（仅简体中文界面）。
        # 独立成一个 label 而不是并进 name_label：后者点击即复制鸟名，
        # 混入拼音会让复制出来的名字带一串尾巴。查不到读音时不建这个控件。
        # A separate label; name_label is click-to-copy so the pinyin stays out
        # of its text. Not created at all on an English UI or a lookup miss.
        self.pinyin_label = None
        pinyin = pinyin_for_ui(cn_name, is_zh=not is_en)
        if pinyin:
            self.pinyin_label = QLabel(pinyin)
            self.pinyin_label.setStyleSheet(f"""
                font-size: 11px;
                color: {COLORS['text_tertiary']};
                background: transparent;
            """)
            layout.addWidget(self.pinyin_label, 0)

        # 置信度
        if confidence >= 70:
            conf_color = COLORS['success']
        elif confidence >= 40:
            conf_color = COLORS['warning']
        else:
            conf_color = COLORS['error']

        self.conf_label = QLabel(f"{confidence:.0f}%")
        self.conf_label.setStyleSheet(f"""
            font-size: 12px;
            font-weight: 600;
            color: {conf_color};
            font-family: {FONTS['mono']};
            background: transparent;
        """)
        self.conf_label.setFixedWidth(40)
        self.conf_label.setAlignment(ALIGN_RIGHT_VCENTER)
        layout.addWidget(self.conf_label)

        outer_layout.addWidget(content_widget, 1)

    def _update_style(self):
        """更新选中/未选中样式"""
        if self._selected:
            self.setStyleSheet(f"""
                QFrame#ResultCard {{
                    background-color: {COLORS['bg_card']};
                    border: 1px solid {COLORS['accent']};
                    border-radius: 8px;
                    border-left: none;
                }}
            """)
        else:
            is_first = self.rank == 1
            border_color = COLORS['accent'] if is_first else COLORS['border_subtle']
            hover_color = COLORS['accent'] if is_first else COLORS['text_muted']
            self.setStyleSheet(f"""
                QFrame#ResultCard {{
                    background-color: {COLORS['bg_card']};
                    border: 1px solid {border_color};
                    border-radius: 8px;
                    border-left: none;
                }}
                QFrame#ResultCard:hover {{
                    border: 1px solid {hover_color};
                    border-left: none;
                }}
            """)

    def set_selected(self, selected: bool):
        """设置选中状态"""
        self._selected = selected
        self._update_style()

    def is_selected(self):
        return self._selected

    def mousePressEvent(self, event):
        """点击事件"""
        self.clicked.emit(self.rank)
        super().mousePressEvent(event)

    def contextMenuEvent(self, event):
        """右键菜单：复制鸟名"""
        from PySide6.QtWidgets import QMenu
        is_en = self.i18n.current_lang.startswith('en')
        from tools.zh_convert import species_cn, zh_text
        name = self.en_name if is_en else species_cn(self.cn_name or "")

        menu = QMenu(self)
        menu.setStyleSheet(f"""
            QMenu {{
                background-color: {COLORS['bg_card']};
                border: 1px solid {COLORS['border']};
                border-radius: 6px;
                padding: 4px;
                color: {COLORS['text_primary']};
                font-size: 13px;
            }}
            QMenu::item {{
                padding: 6px 16px;
                border-radius: 4px;
            }}
            QMenu::item:selected {{
                background-color: {COLORS['accent']};
                color: {COLORS['bg_void']};
            }}
            QMenu::separator {{
                height: 1px;
                background: {COLORS['border_subtle']};
                margin: 4px 8px;
            }}
        """)

        copy_label = f'Copy "{name}"' if is_en else zh_text("复制") + f' "{name}"'
        menu.addAction(copy_label, lambda: QApplication.clipboard().setText(name))

        menu.addSeparator()

        full = f"{species_cn(self.cn_name or '')} / {self.en_name} ({self.confidence:.0f}%)"
        full_label = "Copy full info" if is_en else zh_text("复制完整信息")
        menu.addAction(full_label, lambda: QApplication.clipboard().setText(full))

        menu.exec(event.globalPos())


# ============================================================
#  国家选择器对话框(模块级共享函数)
#  Country picker dialog (module-level shared function)
# ============================================================

def show_country_picker_dialog(
    parent,
    i18n,
    regions_data: dict,
    country_combo,
    country_list: dict,
    exclude_codes: set,
    fallback_code: Optional[str],
    more_item_text: Optional[str] = None,
) -> None:
    """
    弹出「更多国家」对话框：展示完整国家/大洲列表(含搜索框)。
    选中后将该国家插入 country_combo(若尚未在列表中)并设为当前选中项；
    取消、或点 OK 却没有选中项时，把 country_combo 恢复到国家代码为 fallback_code
    的那一项（屏蔽信号，不触发保存）。

    按代码而不是显示名恢复（#122 跟进）：显示名可能是另一种界面语言的
    （配置默认值是写死的中文「自动检测 (GPS)」），英文下拉里找不到时
    setCurrentText 会静默失败，下拉就停在「更多国家」入口项上，随后任一
    字段保存都会把入口项文字当成国家名存下来。

    抽取为模块级函数供 BirdIDDockWidget 与 SettingsCenter 共用，避免识鸟
    设置在两个入口能力不对等（此前设置中心的国家下拉只有 top10，仅识鸟
    面板才有完整列表，非 top10 国家的用户在设置中心里选不到自己的国家）。

    Show the "More countries" dialog with a full, searchable list of
    countries/continents. On confirm, inserts the chosen country into
    country_combo (if missing) and selects it; on cancel, restores
    fallback_display.

    Extracted to a module-level function shared by BirdIDDockWidget and
    SettingsCenter, so both entry points offer the same country coverage
    (Settings Center previously only listed the top10, leaving users
    outside it unable to pick their own country there).

    参数 / Parameters:
        parent: 承载对话框的父窗口 / Parent widget for the dialog.
        i18n: i18n 实例，需提供 .t(key) 与 .current_lang / i18n instance.
        regions_data (dict): load_regions_data() 的返回值 / Regions data dict.
        country_combo (QComboBox): 要更新的国家下拉 / Country combo to update.
        country_list (dict): 显示名→代码 映射，选中新国家时原地追加一项 /
                              display→code map; a new entry is appended in place.
        exclude_codes (set): 已在下拉别处出现、无需在本列表重复的代码集合
                              (通常是 top10 + "GLOBAL") / Codes already shown
                              elsewhere (typically top10 + "GLOBAL"), excluded here.
        fallback_code (str | None): 取消时恢复的国家代码（None = 自动检测 GPS）/
                              Country code to restore on cancel (None = Auto GPS).
        more_item_text (str | None): 下拉中「更多国家」项的显示文本，用于定位
                              插入位置；缺省时新国家追加到下拉末尾 / Display text
                              of the "more countries" combo entry, used to locate
                              the insert position; appended at the end if omitted.

    返回 / Returns: None
    """
    t = i18n.t
    is_english = i18n.current_lang.startswith("en")

    continent_codes = {"AF", "AS", "EU", "NA", "SA", "OC"}

    continent_i18n = {
        "AF": "birdid.continent_af",
        "AS": "birdid.continent_as",
        "EU": "birdid.continent_eu",
        "NA": "birdid.continent_na",
        "SA": "birdid.continent_sa",
        "OC": "birdid.continent_oc",
    }

    other_country_i18n = {
        "AR": "birdid.country_ar", "CA": "birdid.country_ca",
        "CH": "birdid.country_ch", "CL": "birdid.country_cl",
        "CO": "birdid.country_co", "CR": "birdid.country_cr",
        "DE": "birdid.country_de", "EC": "birdid.country_ec",
        "EG": "birdid.country_eg", "ES": "birdid.country_es",
        "FI": "birdid.country_fi", "FR": "birdid.country_fr",
        "GR": "birdid.country_gr", "IN": "birdid.country_in",
        "IT": "birdid.country_it", "KE": "birdid.country_ke",
        "KR": "birdid.country_kr", "LK": "birdid.country_lk",
        "MA": "birdid.country_ma", "MG": "birdid.country_mg",
        "MN": "birdid.country_mn", "MX": "birdid.country_mx",
        "NL": "birdid.country_nl", "NO": "birdid.country_no",
        "NP": "birdid.country_np", "NZ": "birdid.country_nz",
        "PE": "birdid.country_pe", "PH": "birdid.country_ph",
        "PL": "birdid.country_pl", "PT": "birdid.country_pt",
        "RU": "birdid.country_ru", "SE": "birdid.country_se",
        "TH": "birdid.country_th",
        "TZ": "birdid.country_tz", "UA": "birdid.country_ua",
        "VN": "birdid.country_vn", "ZA": "birdid.country_za",
    }

    dialog = QDialog(parent)
    dialog.setWindowTitle(t("birdid.country_dialog_title"))
    dialog.setMinimumSize(320, 450)
    dialog.setStyleSheet(f"""
        QDialog {{
            background-color: {COLORS['bg_primary']};
        }}
        QLineEdit {{
            background-color: {COLORS['bg_input']};
            border: 1px solid {COLORS['border_subtle']};
            border-radius: 6px;
            padding: 8px;
            color: {COLORS['text_primary']};
            font-size: 13px;
        }}
        QLineEdit:focus {{
            border-color: {COLORS['accent']};
        }}
        QListWidget {{
            background-color: {COLORS['bg_elevated']};
            border: 1px solid {COLORS['border_subtle']};
            border-radius: 6px;
            color: {COLORS['text_primary']};
            font-size: 13px;
        }}
        QListWidget::item {{
            padding: 8px;
        }}
        QListWidget::item:selected {{
            background-color: {COLORS['accent']};
            color: {COLORS['bg_void']};
        }}
    """)

    dlg_layout = QVBoxLayout(dialog)
    dlg_layout.setContentsMargins(12, 12, 12, 12)
    dlg_layout.setSpacing(8)

    # 搜索框 / Search input
    search_input = QLineEdit()
    search_input.setPlaceholderText(t("birdid.search_country_placeholder"))
    dlg_layout.addWidget(search_input)

    list_widget = QListWidget()

    # 收集并排序除已排除代码外的国家/大洲
    # Collect and sort countries/continents outside exclude_codes
    other_regions: list = []
    for region in regions_data.get("countries", []):
        code = region.get("code", "")
        if code in exclude_codes:
            continue
        name_en = region.get("name", code)
        name_cn = region.get("name_cn", "")
        if code in continent_codes:
            i18n_key = continent_i18n.get(code)
            if i18n_key:
                base_name = t(i18n_key)
            else:
                base_name = name_cn if not is_english and name_cn else name_en
            display = base_name   # 大洲图标改用 globe.svg(下方 setIcon),不再用 emoji
        else:
            i18n_key = other_country_i18n.get(code)
            if i18n_key:
                display = t(i18n_key)
            else:
                display = name_cn if not is_english and name_cn else name_en
        other_regions.append((name_en.lower(), display, code, name_en, name_cn))

    other_regions.sort(key=lambda x: x[0])

    for _, display, code, name_en, name_cn in other_regions:
        item = QListWidgetItem(display)
        if code in continent_codes:   # 大洲项加 globe.svg 图标(替代旧 🌍 emoji)
            item.setIcon(load_tinted_icon("globe.svg", ICON_IDLE, 16))
        item.setData(USER_ROLE, code)
        # 搜索需覆盖英文名/中文名/国家代码三个维度，避免"英文界面搜中文名"
        # 或"直接搜代码(如 SG)"落空。 Store English name / Chinese name /
        # country code so search matches regardless of current UI language
        # or whether the user typed the ISO code directly.
        item.setData(USER_ROLE + 1, name_en)
        item.setData(USER_ROLE + 2, name_cn)
        item.setData(USER_ROLE + 3, code)
        list_widget.addItem(item)

    dlg_layout.addWidget(list_widget)

    def _filter(text: str) -> None:
        text = text.lower()
        for i in range(list_widget.count()):
            it = list_widget.item(i)
            visible = (
                text in it.text().lower()
                or text in (it.data(USER_ROLE + 1) or "").lower()
                or text in (it.data(USER_ROLE + 2) or "").lower()
                or text in (it.data(USER_ROLE + 3) or "").lower()
            )
            it.setHidden(not visible)

    search_input.textChanged.connect(_filter)

    button_box = QDialogButtonBox(
        QDialogButtonBox.StandardButton.Ok
        | QDialogButtonBox.StandardButton.Cancel
    )
    button_box.accepted.connect(dialog.accept)
    button_box.rejected.connect(dialog.reject)
    dlg_layout.addWidget(button_box)

    def _restore_fallback() -> None:
        """
        把下拉恢复到 fallback_code 对应的项；屏蔽信号，避免触发保存与地区重置。
        找不到（理论上不会：调用方已把已存国家放进下拉）时退回第 0 项。

        Restore the combo to the fallback_code entry with signals blocked; fall
        back to index 0 if it is somehow missing.
        """
        missing = object()
        target = 0
        for i in range(country_combo.count()):
            if country_list.get(country_combo.itemText(i), missing) == fallback_code:
                target = i
                break
        country_combo.blockSignals(True)
        country_combo.setCurrentIndex(target)
        country_combo.blockSignals(False)

    if dialog.exec() == QDialog.DialogCode.Accepted:
        selected = list_widget.currentItem()
        if selected is None:
            # 搜索后直接回车：过滤后只剩一项就用它 / Enter after a search with one match left
            visible = [list_widget.item(i) for i in range(list_widget.count())
                       if not list_widget.item(i).isHidden()]
            if len(visible) == 1:
                selected = visible[0]
        if selected is None:
            _restore_fallback()
            return
        if selected:
            code_data = selected.data(USER_ROLE)
            if not isinstance(code_data, str):
                _restore_fallback()
                return
            display = selected.text()
            existing = [
                country_combo.itemText(i)
                for i in range(country_combo.count())
            ]
            if display not in existing:
                idx = country_combo.findText(more_item_text) if more_item_text else -1
                if idx >= 0:
                    country_combo.insertItem(idx, display)
                else:
                    country_combo.addItem(display)
                country_list[display] = code_data
            country_combo.setCurrentText(display)
    else:
        # 取消 → 恢复上次保存的国家 / Cancel → restore the last saved country
        _restore_fallback()


class BirdIDDockWidget(QDockWidget):
    """
    鸟类识别停靠面板 - 深色主题。
    Bird identification dock panel - dark theme.

    配置（国家/区域/自动识别开关）从 advanced_config 读取，不再内置配置控件。
    通过 open_settings_requested signal 让主窗口打开设置中心的 "common" 页
    （国家/地区与自动识鸟都在常用页；旧键 "birdid" 也会被映射到这里）。
    Configuration (country/region/auto-identify) is read from advanced_config;
    no built-in config widgets remain. Emits open_settings_requested to let the
    main window open the Settings Center on the "common" page (the legacy
    "birdid" key is mapped there too).
    """

    # 请求主窗口打开设置中心指定页 / Request main window to open Settings Center page
    open_settings_requested = Signal(str)

    # Windows 截图等待：每 500ms 查一次剪贴板，最多等 3 分钟（360 次）。
    # 原先只等 60 秒，用户截图前稍一犹豫就会错过。
    # Windows snip wait: poll every 500 ms for up to 3 minutes (360 polls);
    # the old 60 s limit was easy to miss if the user hesitated.
    WIN_SNIP_POLL_MS = 500
    WIN_SNIP_MAX_POLLS = 360

    # 粘贴文件时认的扩展名，与「选择图片」对话框的过滤器一致。
    # Extensions accepted when pasting a copied file; matches the file dialog filter.
    PASTE_FILE_EXTENSIONS = (
        ".jpg", ".jpeg", ".png", ".nef", ".cr2", ".cr3",
        ".arw", ".raf", ".orf", ".rw2", ".dng",
    )

    def __init__(self, parent=None):
        self.i18n = get_i18n()
        super().__init__(self.i18n.t("birdid.title").upper(), parent)
        self.setObjectName("BirdIDDock")
        self.setAllowedAreas(ALLOWED_DOCK_AREAS)
        self.setMinimumWidth(280)

        # 使用自定义标题栏以控制按钮位置
        self._setup_title_bar()

        self.worker = None
        # 用于持住已退休但仍在运行的 worker 引用，防止 GC 析构运行中的 QThread
        # Keeps references to retired but still-running workers to prevent GC from
        # destructing a running QThread (which calls qFatal and aborts).
        self._retired_workers: list = []
        self.current_image_path = None
        self.identify_results = None

        # 加载区域数据（来自 core.region_data，供国家/区域下拉使用）
        # Load region data (from core.region_data) for country/region combos
        from core.region_data import load_regions_data
        self.regions_data: dict = load_regions_data()

        # 构建国家列表（有序字典 display_name→code）
        # Build country list (ordered dict display_name→code)
        self.country_list: dict = self._build_country_list()

        # 从 advanced_config 加载运行时设置（国家/区域/开关）
        # Load runtime settings (country/region/toggles) from advanced_config
        self.settings = self._load_settings()

        # 防止刷新时回写的守卫标志 / Guard flag to prevent writes during refresh
        self._applying_settings: bool = False
        self._updating_regions: bool = False

        self._setup_ui()
        self._apply_settings()

        # Windows 截图等待状态（见 _begin_win_screenshot_wait）
        # Windows snip wait state (see _begin_win_screenshot_wait)
        self._sc_waiting: bool = False
        self._sc_clipboard_connected: bool = False
        self._screenshot_poll_count: int = 0
        self._screenshot_timer: Optional[QTimer] = None
        self._setup_paste_shortcut()

    def _setup_title_bar(self):
        """创建自定义标题栏 - 标题靠左，按钮靠右"""
        title_bar = QWidget()
        title_bar.setObjectName("TitleBar")
        title_bar.setStyleSheet(f"""
            QWidget#TitleBar {{
                background-color: {COLORS['bg_elevated']};
                border-bottom: 1px solid {COLORS['border_subtle']};
            }}
        """)

        layout = QHBoxLayout(title_bar)
        layout.setContentsMargins(12, 6, 8, 6)
        layout.setSpacing(8)

        # 标签切换区域
        tabs_layout = QHBoxLayout()
        tabs_layout.setSpacing(4)

        # 鸟类识别标签
        self.tab_identify = QPushButton(self.i18n.t("birdid.title").upper())
        self.tab_identify.setCheckable(True)
        self.tab_identify.setChecked(True)
        self.tab_identify.setStyleSheet(f"""
            QPushButton {{
                background-color: {COLORS['accent']};
                color: {COLORS['bg_void']};
                border: none;
                border-radius: 4px;
                padding: 4px 12px;
                font-size: 11px;
                font-weight: 500;
                letter-spacing: 1px;
            }}
            QPushButton:hover {{
                background-color: {COLORS['accent_hover']};
            }}
        """)
        self.tab_identify.clicked.connect(lambda: self._switch_tab(0))
        tabs_layout.addWidget(self.tab_identify)

        # 查询鸟名标签（仅在简体中文系统显示）
        self.tab_search = QPushButton(self.i18n.t("birdid.query_birdname_btn"))
        self.tab_search.setCheckable(True)
        self.tab_search.setChecked(False)
        self.tab_search.setStyleSheet(f"""
            QPushButton {{
                background-color: transparent;
                color: {COLORS['text_tertiary']};
                border: none;
                border-radius: 4px;
                padding: 4px 12px;
                font-size: 11px;
                font-weight: 500;
            }}
            QPushButton:hover {{
                background-color: {COLORS['bg_card']};
                color: {COLORS['text_secondary']};
            }}
        """)
        self.tab_search.clicked.connect(lambda: self._switch_tab(1))

        # 检查应用语言，仅在简体中文界面显示查询鸟名标签
        # 使用 i18n 系统而非 locale（macOS 的 locale 可能返回 'C'，不可靠）
        if self.i18n.current_lang.startswith('zh'):
            tabs_layout.addWidget(self.tab_search)
        else:
            self.tab_search.hide()

        layout.addLayout(tabs_layout)

        layout.addStretch()

        # 浮动按钮（靠右）- 用斜箭头表示状态
        self._float_btn = QPushButton()  # 初始停靠状态 → 可弹出(move-up-right)
        self._float_btn.setIcon(load_tinted_icon("move-up-right.svg", ICON_IDLE, 14))
        self._float_btn.setIconSize(QSize(14, 14))
        self._float_btn.setFixedSize(24, 24)
        self._float_btn.setToolTip(self.i18n.t("birdid.float_panel"))
        self._float_btn.setStyleSheet(f"""
            QPushButton {{
                background: transparent;
                border: none;
                color: {COLORS['text_tertiary']};
                font-size: 14px;
                border-radius: 4px;
                padding: 2px;
            }}
            QPushButton:hover {{
                background-color: {COLORS['bg_card']};
                color: {COLORS['text_secondary']};
            }}
        """)
        self._float_btn.clicked.connect(self._toggle_floating)
        layout.addWidget(self._float_btn)

        # 监听浮动状态变化，动态更新图标
        self.topLevelChanged.connect(self._on_float_changed)

        # 关闭按钮（最右）
        close_btn = QPushButton()
        close_btn.setIcon(load_tinted_icon("x.svg", ICON_IDLE, 14))
        close_btn.setIconSize(QSize(14, 14))
        close_btn.setFixedSize(24, 24)
        close_btn.setToolTip(self.i18n.t("birdid.close_panel"))
        close_btn.setStyleSheet(f"""
            QPushButton {{
                background: transparent;
                border: none;
                color: {COLORS['text_tertiary']};
                font-size: 12px;
                border-radius: 4px;
                padding: 2px;
            }}
            QPushButton:hover {{
                background-color: {COLORS['error']};
                color: {COLORS['text_primary']};
            }}
        """)
        close_btn.clicked.connect(self.close)
        layout.addWidget(close_btn)

        self.setTitleBarWidget(title_bar)

    def _toggle_floating(self):
        """切换浮动/停靠状态"""
        self.setFloating(not self.isFloating())

    def _on_float_changed(self, floating: bool):
        """浮动状态变化时更新按钮图标和 tooltip"""
        if hasattr(self, '_float_btn'):
            if floating:
                self._float_btn.setIcon(load_tinted_icon("move-down-left.svg", ICON_IDLE, 14))  # 浮动中 → 可归位
                self._float_btn.setToolTip(self.i18n.t("birdid.dock_panel"))
            else:
                self._float_btn.setIcon(load_tinted_icon("move-up-right.svg", ICON_IDLE, 14))  # 停靠中 → 可弹出
                self._float_btn.setToolTip(self.i18n.t("birdid.float_panel"))

    # ------------------------------------------------------------------
    # 国家/区域数据与下拉填充 / Country & region data + combo population
    # ------------------------------------------------------------------

    def _build_country_list(self) -> dict:
        """
        构建有序国家列表字典 {显示名 → 国家代码}。
        顺序：自动GPS / 全球 / 分隔符 / 常用国家短名单 / 分隔符 / 更多国家。
        Build ordered country list dict {display_name → country_code}.
        Order: Auto-GPS / Global / separator / shortlist / separator / More.

        返回 / Returns:
            OrderedDict: display_name(str) → code(str or None)
        """
        # #143：与设置中心共用同一份常用国家（默认 11 国，用户可调整）
        # #143: same shortlist as the Settings Center (defaults, user adjustable)
        from advanced_config import get_advanced_config
        from core.country_shortlist import build_country_entries, effective_shortlist, system_country_code
        country_list: dict = build_country_entries(
            self.i18n.t, self.i18n.current_lang.startswith('en'), self.regions_data,
            effective_shortlist(get_advanced_config().birdid_country_shortlist, system_country_code()))
        return country_list

    def _populate_country_combo(self) -> None:
        """
        填充国家下拉菜单并禁用分隔符项。
        Populate the country combo box and disable separator entries.
        """
        from PySide6.QtGui import QStandardItem

        self.country_combo.clear()
        for display_name, code in self.country_list.items():
            self.country_combo.addItem(display_name)
            if code in ("SEP1", "SEP2"):
                idx = self.country_combo.count() - 1
                model = cast(Any, self.country_combo.model())
                item = model.item(idx)
                if item:
                    item.setEnabled(False)
                    item.setSelectable(False)

    # ------------------------------------------------------------------
    # 设置加载 / Settings loading
    # ------------------------------------------------------------------

    def _load_settings(self) -> dict:
        """
        从 advanced_config 读取识鸟配置，组装运行时 settings dict。
        Reads bird-ID configuration from advanced_config and assembles
        the runtime settings dict used by the identification pipeline.

        返回 / Returns:
            dict: 含 use_geo_filter / auto_identify / selected_country / country_code /
                  selected_region / region_code 的配置字典 /
                  Config dict with use_geo_filter / auto_identify / selected_country /
                  country_code / selected_region / region_code.
        """
        from advanced_config import get_advanced_config
        cfg = get_advanced_config()
        return {
            "use_geo_filter": cfg.birdid_use_geo_filter,
            "auto_identify": cfg.birdid_auto_identify,
            "selected_country": cfg.birdid_selected_country,
            "country_code": cfg.birdid_country_code,
            "selected_region": cfg.birdid_selected_region,
            "region_code": cfg.birdid_region_code,
        }

    def reload_from_config(self) -> None:
        """
        从 advanced_config 重新加载设置并刷新面板上的国家/区域/数据源控件。
        由主窗口在设置中心关闭后调用，实现双向同步。
        Re-load settings from advanced_config and refresh country/region/datasource
        widgets on the panel. Called by main window after Settings Center closes
        to keep both UIs in sync.
        """
        self.settings = self._load_settings()
        # 用守卫避免刷新控件时触发回写 advanced_config
        # Guard prevents re-saving to advanced_config while refreshing widgets
        self._applying_settings = True
        try:
            # #143：常用国家可能在设置中心改过，先重建下拉（选中项随后由 _apply_settings 恢复）
            # #143: the shortlist may have changed; rebuild the combo first
            if hasattr(self, "country_combo"):
                self.country_list = self._build_country_list()
                self.country_combo.blockSignals(True)
                try:
                    self._populate_country_combo()
                finally:
                    self.country_combo.blockSignals(False)
            # _apply_settings 会刷新 数据源/国家/区域 全部控件 / refreshes all controls
            if hasattr(self, "country_combo") and hasattr(self, "region_combo"):
                self._apply_settings()
                return  # _apply_settings already resets _applying_settings via QTimer
        finally:
            # _apply_settings 通过 QTimer 延迟复位 _applying_settings，
            # 仅在没有调用 _apply_settings 时才在这里复位。
            # _apply_settings resets the flag via QTimer; only reset here if not called.
            if not hasattr(self, "country_combo"):
                self._applying_settings = False

    def _update_location_label(self) -> None:
        """
        （已保留用于向后兼容）用当前 settings 更新面板顶部的摘要标签（如存在）。
        (Kept for backward compatibility) Update the top-of-panel summary label
        with current settings if the label widget exists.
        """
        if not hasattr(self, "_location_label"):
            return
        country = self.settings.get("selected_country", "")
        region = self.settings.get("selected_region", "")
        # 有地区代码才算选了省/州；不比较显示名（存的是保存时的语言文字）
        # Only a region code means a state/province was chosen; never compare the
        # stored display name, which is in the language active when it was saved.
        if country and region and self.settings.get("region_code"):
            text = f"{country} · {region}"
        elif country:
            text = country
        else:
            text = self.i18n.t("birdid.country_auto_gps")
        self._location_label.setText(text)

    def _setup_ui(self):
        """
        构建识别面板 UI（含数据源/国家/区域快速控件、拖放区、预览、结果）。
        Build the identify panel UI (data-source/country/region quick controls,
        drop area, preview, results).
        """
        container = QWidget()
        container.setStyleSheet(f"background-color: {COLORS['bg_void']};")

        layout = QVBoxLayout(container)
        layout.setContentsMargins(12, 12, 12, 12)
        layout.setSpacing(12)

        self.stacked_widget = QStackedWidget()
        self.stacked_widget.setStyleSheet("background: transparent;")

        self.identify_panel = QWidget()
        identify_layout = QVBoxLayout(self.identify_panel)
        identify_layout.setContentsMargins(0, 0, 0, 0)
        identify_layout.setSpacing(12)

        # ── 区域快速控件 filter_frame ────────────────────────────────────────
        # Region quick controls: data source (eBird checkbox) + country + region
        # ─────────────────────────────────────────────────────────────────────
        _combo_style = f"""
            QComboBox {{
                background-color: {COLORS['bg_input']};
                border: 1px solid {COLORS['border_subtle']};
                border-radius: 4px;
                padding: 4px 8px;
                color: {COLORS['text_secondary']};
                font-size: 11px;
            }}
            QComboBox:hover {{ border-color: {COLORS['accent']}; }}
            QComboBox::drop-down {{ border: none; }}
            QComboBox QAbstractItemView {{
                background-color: {COLORS['bg_elevated']};
                border: none;
                border-radius: 8px;
                padding: 4px;
                color: {COLORS['text_primary']};
                selection-background-color: {COLORS['accent_dim']};
                selection-color: {COLORS['accent']};
                outline: none;
            }}
            QComboBox QAbstractItemView::item {{
                padding: 5px 8px;
                min-height: 22px;
            }}
            QComboBox QAbstractItemView::item:disabled {{
                color: {COLORS['border']};
                background: transparent;
            }}
        """

        filter_frame = QFrame()
        filter_frame.setObjectName("birdidFilterFrame")
        filter_frame.setStyleSheet(f"""
            QFrame#birdidFilterFrame {{
                background-color: {COLORS['bg_elevated']};
                border-radius: 8px;
                padding: 8px;
            }}
        """)
        filter_layout = QVBoxLayout(filter_frame)
        filter_layout.setContentsMargins(8, 8, 8, 8)
        filter_layout.setSpacing(6)

        # ── 国家选择行 / Country row ──────────────────────────────────────────
        country_row = QHBoxLayout()
        country_label = QLabel(self.i18n.t("birdid.country"))
        country_label.setStyleSheet(
            f"color: {COLORS['text_tertiary']}; font-size: 11px;"
        )
        country_row.addWidget(country_label)

        self.country_combo = QComboBox()
        self._populate_country_combo()
        self.country_combo.setStyleSheet(_combo_style)
        # 弹出列表容器需逐个接线，祖先样式表够不到顶层 popup（见 ui/combo_popup.py）。
        # Per-instance styling: ancestor sheets cannot reach a top-level popup.
        style_combo_popup(self.country_combo)
        self.country_combo.currentTextChanged.connect(self._on_country_changed)
        country_row.addWidget(self.country_combo, 1)
        filter_layout.addLayout(country_row)

        # ── 区域选择行（州级国家才显示）/ Region row (only for AU/US/CN) ──────
        self._region_row = QWidget()
        # 带选择器，避免裸声明传播到 region_combo 的弹出列表容器（会露白边）。
        # Scoped so it cannot leak into region_combo's popup container.
        self._region_row.setObjectName("birdidRegionRow")
        self._region_row.setStyleSheet(
            "QWidget#birdidRegionRow { background: transparent; }"
        )
        region_row_layout = QHBoxLayout(self._region_row)
        region_row_layout.setContentsMargins(0, 0, 0, 0)
        region_row_layout.setSpacing(6)

        self._region_label = QLabel(self.i18n.t("birdid.region"))
        self._region_label.setStyleSheet(
            f"color: {COLORS['text_tertiary']}; font-size: 11px;"
        )
        region_row_layout.addWidget(self._region_label)

        self.region_combo = QComboBox()
        self.region_combo.addItem(self.i18n.t("birdid.region_entire_country"), None)
        self.region_combo.setStyleSheet(_combo_style)
        style_combo_popup(self.region_combo)
        self.region_combo.currentTextChanged.connect(self._on_region_changed)
        region_row_layout.addWidget(self.region_combo, 1)

        self._region_row.hide()
        filter_layout.addWidget(self._region_row)

        # ── eBird 数据源 checkbox（隐藏，通过 advanced_config 控制）───────────
        # eBird datasource checkbox; hidden by default but kept for settings sync
        self.ebird_checkbox = QCheckBox()
        self.ebird_checkbox.setChecked(True)
        self.ebird_checkbox.hide()
        self.ebird_checkbox.stateChanged.connect(self._on_ebird_changed)

        identify_layout.addWidget(filter_frame)

        # ── 拖放区 / Drop area ────────────────────────────────────────────────
        self.drop_area = DropArea()
        self.drop_area.fileDropped.connect(self.on_file_dropped)
        identify_layout.addWidget(self.drop_area)

        self.preview_label = DropPreviewLabel()
        self.preview_label.setAlignment(ALIGN_CENTER)
        self.preview_label.setMinimumHeight(100)
        self.preview_label.setSizePolicy(SIZE_POLICY_EXPANDING, SIZE_POLICY_PREFERRED)
        self.preview_label.setStyleSheet(f"""
            background-color: {COLORS['bg_elevated']};
            border-radius: 10px;
            padding: 8px;
        """)
        self.preview_label.fileDropped.connect(self.on_file_dropped)
        self.preview_label.hide()
        self._current_pixmap = None
        self._result_crop_pixmap = None
        identify_layout.addWidget(self.preview_label)

        self.filename_label = QLabel()
        self.filename_label.setStyleSheet(f"""
            font-size: 11px;
            color: {COLORS['text_tertiary']};
            font-family: {FONTS['mono']};
        """)
        self.filename_label.setAlignment(ALIGN_CENTER)
        self.filename_label.setWordWrap(True)
        self.filename_label.hide()
        identify_layout.addWidget(self.filename_label)

        self.progress = QProgressBar()
        self.progress.setRange(0, 0)
        self.progress.setMaximumHeight(3)
        self.progress.setStyleSheet(f"""
            QProgressBar {{
                background-color: {COLORS['bg_input']};
                border: none;
                border-radius: 2px;
                min-height: 3px;
                max-height: 3px;
            }}
            QProgressBar::chunk {{
                background: qlineargradient(x1:0, y1:0, x2:1, y2:0,
                    stop:0 {COLORS['accent']}, stop:1 {COLORS['accent_light']});
                border-radius: 2px;
            }}
        """)
        self.progress.hide()
        identify_layout.addWidget(self.progress)
        self.results_frame = QFrame()
        self.results_frame.setStyleSheet(f"""
            QFrame {{
                background-color: transparent;
            }}
        """)
        results_layout = QVBoxLayout(self.results_frame)
        results_layout.setContentsMargins(0, 0, 0, 0)
        results_layout.setSpacing(6)

        self.results_title = QLabel(self.i18n.t("birdid.results"))
        self.results_title.setStyleSheet(f"""
            font-size: 11px;
            font-weight: 500;
            color: {COLORS['text_tertiary']};
            text-transform: uppercase;
            letter-spacing: 1px;
        """)
        results_layout.addWidget(self.results_title)

        self.results_scroll = QScrollArea()
        self.results_scroll.setWidgetResizable(True)
        self.results_scroll.setSizePolicy(SIZE_POLICY_EXPANDING, SIZE_POLICY_EXPANDING)
        self.results_scroll.setStyleSheet(f"""
            QScrollArea {{
                border: none;
                background: transparent;
            }}
        """)

        self.results_widget = QWidget()
        self.results_widget.setStyleSheet("background: transparent;")
        self.results_layout = QVBoxLayout(self.results_widget)
        self.results_layout.setContentsMargins(0, 0, 0, 0)
        self.results_layout.setSpacing(6)
        self.results_scroll.setWidget(self.results_widget)

        results_layout.addWidget(self.results_scroll)
        self.results_frame.hide()

        self.placeholder_frame = QFrame()
        self.placeholder_frame.setStyleSheet(f"""
            QFrame {{
                background-color: {COLORS['bg_elevated']};
                border: 1px solid {COLORS['border_subtle']};
                border-radius: 10px;
            }}
        """)
        ph_layout = QVBoxLayout(self.placeholder_frame)
        ph_layout.setAlignment(ALIGN_CENTER)
        ph_label = QLabel(self.i18n.t("birdid.drag_photo_hint"))
        ph_label.setAlignment(ALIGN_CENTER)
        ph_label.setStyleSheet(f"""
            color: {COLORS['text_muted']};
            font-size: 12px;
            background: transparent;
        """)
        ph_layout.addWidget(ph_label)
        identify_layout.addWidget(self.placeholder_frame, 1)

        identify_layout.addWidget(self.results_frame, 1)

        btn_layout = QHBoxLayout()
        btn_layout.setSpacing(8)

        self.btn_new = QPushButton("  " + self.i18n.t("birdid.btn_select"))
        self.btn_new.setIcon(load_tinted_icon("image-plus.svg", ICON_IDLE, 16))
        self.btn_new.setIconSize(QSize(16, 16))
        self.btn_new.setStyleSheet(f"""
            QPushButton {{
                background-color: {COLORS['bg_card']};
                border: 1px solid {COLORS['border']};
                color: {COLORS['text_secondary']};
                border-radius: 6px;
                padding: 10px 16px;
                font-size: 13px;
            }}
            QPushButton:hover {{
                border-color: {COLORS['text_muted']};
                color: {COLORS['text_primary']};
            }}
        """)
        self.btn_new.clicked.connect(self.drop_area.selectFile)
        btn_layout.addWidget(self.btn_new)

        self.btn_screenshot = QPushButton("  " + self.i18n.t("birdid.btn_screenshot"))
        self.btn_screenshot.setIcon(load_tinted_icon("wallpaper.svg", ICON_IDLE, 16))
        self.btn_screenshot.setIconSize(QSize(16, 16))
        self.btn_screenshot.setStyleSheet(f"""
            QPushButton {{
                background-color: {COLORS['bg_card']};
                border: 1px solid {COLORS['border']};
                color: {COLORS['text_secondary']};
                border-radius: 6px;
                padding: 10px 16px;
                font-size: 13px;
            }}
            QPushButton:hover {{
                border-color: {COLORS['accent']};
                color: {COLORS['accent']};
            }}
        """)
        self.btn_screenshot.clicked.connect(self._take_screenshot)
        btn_layout.addWidget(self.btn_screenshot)

        identify_layout.addLayout(btn_layout)

        self.status_label = QLabel("")
        self.status_label.hide()

        from ui.birdname_search_widget import BirdNameSearchWidget
        self.search_panel = BirdNameSearchWidget()

        self.stacked_widget.addWidget(self.identify_panel)
        self.stacked_widget.addWidget(self.search_panel)

        layout.addWidget(self.stacked_widget)

        self.setWidget(container)

    # ------------------------------------------------------------------
    # 设置应用与保存 / Apply settings & save
    # ------------------------------------------------------------------

    def _apply_settings(self) -> None:
        """
        将 self.settings 中的国家/区域/eBird 值回填到对应控件。
        使用 _applying_settings=True 守卫，防止控件变更触发回写。
        Apply country/region/eBird values from self.settings to the widgets.
        Uses _applying_settings=True guard to prevent widget-change callbacks
        from writing back to advanced_config during the refresh.

        参数 / Parameters: (none)
        返回 / Returns: None
        """
        self._applying_settings = True

        # 填充 eBird checkbox
        # Populate eBird checkbox
        self.ebird_checkbox.setChecked(self.settings.get("use_geo_filter", True))

        country_code = self.settings.get("country_code")
        saved_country = self.settings.get(
            "selected_country", self.i18n.t("birdid.country_auto_gps")
        )

        matched = False
        # 优先按 code 匹配（支持 reload 后 top10 显示名语言切换）
        # Prefer matching by code (handles language-switched display names after reload)
        if country_code:
            for display_name, code in self.country_list.items():
                if code == country_code:
                    idx = self.country_combo.findText(display_name)
                    if idx >= 0:
                        self.country_combo.setCurrentIndex(idx)
                        matched = True
                    break

        if not matched:
            idx = self.country_combo.findText(saved_country)
            if idx >= 0:
                self.country_combo.setCurrentIndex(idx)
            elif country_code and country_code not in (None, "GLOBAL", "MORE"):
                # 非 Top10 国家：动态插入到「更多国家」前
                # Non-Top10 country: insert dynamically before "More countries"
                for country in self.regions_data.get("countries", []):
                    if country.get("code") == country_code:
                        display_name = saved_country or country.get("name_cn") or country.get("name")
                        t = self.i18n.t
                        more_idx = self.country_combo.findText(t("birdid.country_more"))
                        if more_idx >= 0:
                            self.country_combo.insertItem(more_idx, display_name)
                            self.country_list[display_name] = country_code
                            self.country_combo.setCurrentText(display_name)
                        break

        saved_region = self.settings.get(
            "selected_region", self.i18n.t("birdid.region_entire_country")
        )
        saved_region_code = self.settings.get("region_code")
        # 延迟 100 ms 等 _on_country_changed 完成区域填充后再设置区域
        # Delay 100ms so _on_country_changed finishes populating regions first
        QTimer.singleShot(
            100, lambda: self._apply_saved_region(saved_region_code, saved_region)
        )

    def _apply_saved_region(self, region_code: Optional[str], saved_region: str) -> None:
        """
        区域下拉填充完毕后,优先按 region_code(itemData)选中已保存区域;
        未命中再回退按显示名匹配(兼容旧数据)。随后复位 _applying_settings 守卫。

        Select the saved region by region_code (itemData) after the combo is
        populated; fall back to matching by display name (legacy data). Then reset
        the _applying_settings guard.

        参数 / Parameters:
            region_code (Optional[str]): ISO 区域代码,如 "CN-11" / ISO region code.
            saved_region (str): 区域显示名(回退匹配用)/ Region display name (fallback).
        """
        idx = self.region_combo.findData(region_code) if region_code else -1
        if idx < 0:
            idx = self.region_combo.findText(saved_region)
        if idx >= 0:
            self.region_combo.setCurrentIndex(idx)
        self._applying_settings = False

    def _save_to_advanced_config(self) -> None:
        """
        将面板当前国家/区域/eBird 状态写入 advanced_config（单一事实源）。
        Save the panel's current country/region/eBird state to advanced_config
        (single source of truth). Does NOT write any JSON file directly.

        参数 / Parameters: (none)
        返回 / Returns: None
        """
        from advanced_config import get_advanced_config

        use_geo_filter: bool = self.ebird_checkbox.isChecked()

        country_display: str = self.country_combo.currentText()
        country_code = self.country_list.get(country_display)
        # 分隔符/特殊条目不写入
        # Separators/special entries are not persisted
        if country_code in ("SEP1", "SEP2", "MORE"):
            return

        region_display: str = self.region_combo.currentText()
        region_code: Optional[str] = self.region_combo.currentData()

        # 同步更新 self.settings 缓存
        # Update self.settings cache to keep pipeline in sync
        self.settings = {
            "use_geo_filter": use_geo_filter,
            "auto_identify": self.settings.get("auto_identify", False),
            "selected_country": country_display,
            "country_code": country_code,
            "selected_region": region_display,
            "region_code": region_code,
        }

        get_advanced_config().set_birdid_region(
            use_geo_filter,
            country_code,
            country_display,
            region_code,
            region_display,
        )

    # ------------------------------------------------------------------
    # 控件事件处理 / Widget event handlers
    # ------------------------------------------------------------------

    def _on_ebird_changed(self, _state: int) -> None:
        """
        eBird checkbox 状态变化 → 写入 advanced_config。
        eBird checkbox state change → write to advanced_config.

        参数 / Parameters:
            _state (int): Qt checkbox state (unused; read directly from widget).
        返回 / Returns: None
        """
        if getattr(self, "_applying_settings", False):
            return
        self._save_to_advanced_config()

    def _on_country_changed(self, country_display: str) -> None:
        """
        国家下拉变更：若选「更多国家」则弹窗；否则填充区域下拉并决定是否显示区域行。
        Country combo changed: show more-countries dialog if "More" selected;
        otherwise populate region combo and show/hide region row.

        参数 / Parameters:
            country_display (str): 下拉当前选中项文本 / Currently selected combo text.
        返回 / Returns: None
        """
        country_code = self.country_list.get(country_display)

        # 分隔符不处理 / Separators are no-ops
        if country_code in ("SEP1", "SEP2"):
            return

        # 「更多国家」→ 弹出对话框
        # "More countries" → show dialog
        if country_code == "MORE":
            self._show_more_countries_dialog()
            return

        self._updating_regions = True

        self.region_combo.clear()
        self.region_combo.addItem(self.i18n.t("birdid.region_entire_country"), None)

        # 有省州数据的国家才显示省州行；名单由地区库决定，不写死（#178 加拿大）
        # Show the state/province row only for countries the region DB has
        # subnational data for; the DB decides, not a hard-coded list (#178).
        is_english = self.i18n.current_lang.startswith("en")

        show_region = False
        if country_code and country_code not in (None, "GLOBAL"):
            for country in self.regions_data.get("countries", []):
                if country.get("code") == country_code:
                    if country.get("has_regions") and country.get("regions"):
                        for region in country["regions"]:
                            r_code = region.get("code", "")
                            if is_english:
                                r_name = region.get("name", r_code)
                            else:
                                r_name = region.get("name_cn") or region.get("name", r_code)
                            self.region_combo.addItem(r_name, r_code)
                        show_region = self.region_combo.count() > 1
                    break

        if hasattr(self, "_region_row"):
            self._region_row.setVisible(show_region)

        self._updating_regions = False

        if not getattr(self, "_applying_settings", False):
            self._save_to_advanced_config()

    def _on_region_changed(self, _region_display: str) -> None:
        """
        区域下拉变更 → 写入 advanced_config（如不在填充/应用流程中）。
        Region combo changed → write to advanced_config (unless refreshing).

        参数 / Parameters:
            _region_display (str): 新选中区域文本（未使用，读取 widget 值）/
                                   Newly selected text (unused; widget value is read).
        返回 / Returns: None
        """
        if getattr(self, "_updating_regions", False) or getattr(self, "_applying_settings", False):
            return
        self._save_to_advanced_config()

    def _show_more_countries_dialog(self) -> None:
        """
        弹出「更多国家」对话框：展示完整国家列表（含搜索框）。
        选中后将该国家插入下拉菜单（若不在 top10 中）并设为当前选中项。
        实现委托给模块级共享函数 show_country_picker_dialog（与设置中心复用同一份逻辑）。

        Show the "More countries" dialog with a full searchable country list.
        On confirm, inserts the chosen country into the combo (if not already
        in top10) and sets it as the current selection. Delegates to the
        module-level show_country_picker_dialog (shared with Settings Center).

        参数 / Parameters: (none)
        返回 / Returns: None
        """
        t = self.i18n.t
        # 「更多国家」列出全部国家（含常用国家），只排除「全球」——常用国家用户可删，删掉的也得能在这里找回
        # "More countries" lists every country (shortlisted ones too); only Global is excluded
        top10_and_global = {"GLOBAL"}
        show_country_picker_dialog(
            parent=self,
            i18n=self.i18n,
            regions_data=self.regions_data,
            country_combo=self.country_combo,
            country_list=self.country_list,
            exclude_codes=top10_and_global,
            fallback_code=self.settings.get("country_code"),
            more_item_text=t("birdid.country_more"),
        )

    # ------------------------------------------------------------------

    def _show_qimage_preview(self, qimage):
        from PySide6.QtGui import QImage

        pixmap = QPixmap.fromImage(qimage)
        if not pixmap.isNull():
            self._current_pixmap = pixmap
            self.drop_area.hide()
            self.preview_label.show()
            QTimer.singleShot(50, self._scale_preview)

    def on_file_dropped(self, file_path: str, force_identify: bool = False):
        """
        处理拖入/选中的图片。

        已处理过的照片（能在某个 ``.superpicky/report.db`` 里按文件名查到）直接
        回显上次的处理结果，不重跑模型：RAW 解码 + YOLO + 识鸟要好几秒，而结果
        早就落库了。找不到记录时才走实时识别。

        参数 / Parameters:
            file_path (str): 图片路径 / Path to the image.
            force_identify (bool): True 时跳过历史记录直接实时识别，供结果区的
                「重新识别」按钮使用 / Skip the recorded result and run a live
                identification (used by the "re-identify" button).

        返回 / Returns:
            None

        A photo that a previous run already recorded (found by file name in some
        ``.superpicky/report.db``) is replayed from that record instead of being
        re-analysed, since decoding the RAW and re-running the models costs
        seconds for a result that is already stored. Live identification runs
        only when no record exists, or when the caller forces it.
        """
        if not os.path.exists(file_path):
            self.status_label.setText(self.i18n.t("birdid.file_not_found_short"))
            self.status_label.setStyleSheet(f"font-size: 11px; color: {COLORS['error']};")
            return

        self.current_image_path = file_path

        filename = os.path.basename(file_path)
        self.filename_label.setText(filename)
        self.filename_label.show()

        self.clear_results()

        if not force_identify:
            recorded = self._load_recorded_result(file_path)
            if recorded is not None:
                self.progress.hide()
                self._show_recorded_result(recorded, file_path)
                return

        self.status_label.setText(self.i18n.t("birdid.analyzing"))
        self.status_label.setStyleSheet(f"font-size: 11px; color: {COLORS['accent']};")

        self.show_preview(file_path)

        self.progress.show()
        self.results_frame.hide()

        self._start_identify(file_path)

    def _load_recorded_result(self, file_path: str):
        """
        查询该照片上次处理留下的结果。

        查询完全只读（见 core.processed_lookup 的只读约定），任何异常都吞掉并
        回退到实时识别——历史回显是锦上添花，不该让面板的主功能失效。

        参数 / Parameters:
            file_path (str): 图片路径 / Path to the image.

        返回 / Returns:
            Optional[ProcessedPhoto]: 历史记录，没有则 None /
                The recorded result, or None.

        Look up the recorded result; failures fall back to live identification
        because the replay is a convenience, not the panel's core function.
        """
        try:
            from core.processed_lookup import lookup_processed_photo
            return lookup_processed_photo(file_path)
        except Exception as err:                      # noqa: BLE001 - 见 docstring
            print(f"[BirdIDDock] 历史结果查询失败 / recorded lookup failed: {err}")
            return None

    def _show_recorded_result(self, photo, file_path: str) -> None:
        """
        把上次处理留下的结果显示到结果区，并在图片区显示 crop_debug 预览图。

        显示内容按「一眼能回忆起当时判断」组织：来源目录 → 星级 → 鸟种卡片 →
        对焦/锐度/美学等度量 → 当时控制台原文。末尾始终留一个「重新识别」按钮，
        否则已处理过的照片就再也无法在本面板做实时识别了。

        参数 / Parameters:
            photo (ProcessedPhoto): core.processed_lookup 查到的历史记录 /
                The record found by core.processed_lookup.
            file_path (str): 被拖入的原文件路径，供「重新识别」与预览兜底使用 /
                The dropped file, used by the re-identify button and as a
                preview fallback.

        返回 / Returns:
            None

        Render a previously recorded result, with the stored crop_debug image in
        the preview area. A "re-identify" button is always appended so a
        processed photo can still be analysed live from this panel.
        """
        record = photo.record
        t = self.i18n.t

        # ── 图片区：优先 crop_debug 裁切图；缺图或读不出时退回原图 ────────────
        # Preview: the stored crop_debug image, falling back to the original.
        shown = False
        if photo.crop_path:
            pixmap = QPixmap(photo.crop_path)
            if not pixmap.isNull():
                self._current_pixmap = pixmap
                self._result_crop_pixmap = pixmap
                self.drop_area.hide()
                self.preview_label.show()
                QTimer.singleShot(50, self._scale_preview)
                shown = True
        if not shown:
            self._result_crop_pixmap = None
            self.show_preview(file_path)

        self.placeholder_frame.hide()
        self.results_frame.show()
        self.result_cards = []
        self.selected_index = 0
        self.identify_results = []

        # ── 来源与度量 / Source and metrics ──────────────────────────────────
        info_lines = [t("birdid.recorded_source", directory=os.path.basename(photo.root))]

        # 与详情面板、题注同口径（ISO 折算后的头部锐度、原始美学分）
        # Same basis as the detail panel and the caption
        from core.iso_sharpness import display_aesthetic, display_head_sharpness
        sharp, topiq = display_head_sharpness(record), display_aesthetic(record)
        if sharp is not None and topiq is not None:
            info_lines.append(
                t("logs.pending_metrics", sharp=f"{sharp:.0f}", nima=f"{topiq:.1f}")
            )

        focus_status = record.get("focus_status")
        if focus_status in self._FOCUS_STATUS_I18N:
            info_lines.append(
                t(self._FOCUS_STATUS_I18N[focus_status]).lstrip("，, ").strip()
            )
        if record.get("is_flying"):
            info_lines.append(t("birdid.recorded_flight"))
        if record.get("picked"):
            info_lines.append(t("birdid.recorded_picked"))

        info_label = QLabel(" · ".join(info_lines))
        info_label.setWordWrap(True)
        info_label.setStyleSheet(f"""
            color: {COLORS['text_secondary']};
            font-size: 11px;
            padding: 8px 10px;
            background-color: {COLORS['bg_elevated']};
            border-radius: 6px;
            line-height: 1.4;
        """)
        self.results_layout.addWidget(info_label)

        # ── 星级 / Rating ────────────────────────────────────────────────────
        rating = record.get("rating")
        if rating is not None:
            rating_label = QLabel()
            rating_label.setAlignment(ALIGN_CENTER)
            if rating >= 1:
                rating_label.setPixmap(
                    stars_pixmap(int(rating), COLORS.get('star_gold', '#d4a800'), size=20)
                )
            else:
                rating_label.setText(t("browser.focus_no_bird") if rating < 0 else "0★")
                rating_label.setStyleSheet(
                    f"color: {COLORS['text_muted']}; font-size: 15px; "
                    f"font-weight: 600; padding: 6px;"
                )
            self.results_layout.addWidget(rating_label)

        # ── 鸟种卡片 / Species card ──────────────────────────────────────────
        cn_name = (record.get("bird_species_cn") or "").strip()
        en_name = (record.get("bird_species_en") or "").strip()
        confidence = record.get("birdid_confidence")
        unconfirmed = False

        if not (cn_name or en_name):
            # 确认鸟种为空时退回「待确定候选」（V10 起入库；老库没有这几列）
            # Fall back to the unconfirmed candidate (schema V10; absent in old DBs).
            from tools.species_display import UNCONFIRMED_SPECIES_MIN_CONFIDENCE
            alt_conf = record.get("alt_confidence")
            if alt_conf is not None and alt_conf >= UNCONFIRMED_SPECIES_MIN_CONFIDENCE:
                cn_name = (record.get("alt_species_cn") or "").strip()
                en_name = (record.get("alt_species_en") or "").strip()
                confidence = alt_conf
                unconfirmed = True

        if cn_name or en_name:
            conf_value = float(confidence) if confidence is not None else 0.0
            display_cn, display_en = cn_name or en_name, en_name or cn_name
            if unconfirmed:
                display_cn = t("birdid.species_unconfirmed",
                               name=display_cn, confidence=f"{conf_value:.0f}")
                display_en = t("birdid.species_unconfirmed",
                               name=display_en, confidence=f"{conf_value:.0f}")
            card = ResultCard(rank=1, cn_name=display_cn, en_name=display_en,
                              confidence=conf_value)
            card.clicked.connect(self.on_result_card_clicked)
            card.set_selected(True)
            self.result_cards.append(card)
            self.results_layout.addWidget(card)
            self.identify_results = [{
                "cn_name": display_cn,
                "en_name": display_en,
                "confidence": conf_value,
            }]
            self._update_status_label()
        else:
            no_species = QLabel(t("birdid.recorded_no_species"))
            no_species.setAlignment(ALIGN_CENTER)
            no_species.setStyleSheet(
                f"color: {COLORS['text_muted']}; font-size: 12px; padding: 8px;"
            )
            self.results_layout.addWidget(no_species)
            self.status_label.setText(t("birdid.recorded_badge"))
            self.status_label.setStyleSheet(
                f"font-size: 11px; color: {COLORS['text_muted']};"
            )

        # ── 当时的控制台原文 / The console lines logged back then ────────────
        if photo.log_lines:
            log_title = QLabel(t("birdid.recorded_log_title"))
            log_title.setStyleSheet(
                f"color: {COLORS['text_tertiary']}; font-size: 10px; "
                f"letter-spacing: 1px; padding-top: 4px;"
            )
            self.results_layout.addWidget(log_title)

            log_label = QLabel("\n".join(photo.log_lines))
            log_label.setWordWrap(True)
            log_label.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
            log_label.setStyleSheet(f"""
                color: {COLORS['text_tertiary']};
                font-size: 10px;
                font-family: {FONTS['mono']};
                padding: 8px 10px;
                background-color: {COLORS['bg_elevated']};
                border-radius: 6px;
            """)
            self.results_layout.addWidget(log_label)

        # ── 重新识别 / Re-identify ───────────────────────────────────────────
        reidentify_btn = QPushButton(t("birdid.btn_reidentify"))
        reidentify_btn.setCursor(POINTING_HAND_CURSOR)
        reidentify_btn.setStyleSheet(f"""
            QPushButton {{
                background-color: {COLORS['bg_card']};
                border: 1px solid {COLORS['border']};
                color: {COLORS['text_secondary']};
                border-radius: 6px;
                padding: 6px 12px;
                font-size: 12px;
            }}
            QPushButton:hover {{
                border-color: {COLORS['accent']};
                color: {COLORS['accent']};
            }}
        """)
        reidentify_btn.clicked.connect(
            lambda _checked=False, p=file_path: self.on_file_dropped(p, force_identify=True)
        )
        self.results_layout.addWidget(reidentify_btn)

        self.results_layout.addStretch()

    def _start_identify(self, file_path: str):
        if hasattr(self, 'worker') and self.worker is not None:
            try:
                self.worker.finished.disconnect()
                self.worker.error.disconnect()
            except Exception:
                pass
            if self.worker.isRunning():
                # 线程仍在运行：不能直接置 None（GC 析构运行中 QThread 会 qFatal 崩溃）
                # 将其移入退休列表持住引用，等线程自然结束后通过 finished 信号自清理。
                # Thread still running: setting None would let GC destruct a live QThread
                # (which calls qFatal). Move it to _retired_workers to keep a reference
                # alive; the finished signal will remove it once the thread ends.
                old_worker = self.worker
                self._retired_workers.append(old_worker)

                def _retire(w=old_worker):
                    """线程结束后从退休列表移除 / Remove from retired list when done."""
                    try:
                        self._retired_workers.remove(w)
                    except ValueError:
                        pass

                old_worker.finished.connect(_retire)
                old_worker.error.connect(lambda _e, w=old_worker: _retire(w))
            self.worker = None

        # 从 self.settings 读取运行时配置（由 advanced_config 填充）
        # Read runtime config from self.settings (populated from advanced_config)
        use_geo_filter: bool = self.settings.get("use_geo_filter", True)
        use_gps = True
        country_code: Optional[str] = self.settings.get("country_code")
        region_code: Optional[str] = self.settings.get("region_code")

        from advanced_config import get_advanced_config
        advanced_config = get_advanced_config()
        self.worker = IdentifyWorker(
            file_path,
            top_k=5,
            use_gps=use_gps,
            use_geo_filter=use_geo_filter,
            country_code=country_code,
            region_code=region_code,
            name_format=advanced_config.name_format,
        )
        self.worker.finished.connect(self.on_identify_finished)
        self.worker.error.connect(self.on_identify_error)
        self.worker.start()

    def show_preview(self, file_path: str):
        try:
            ext = os.path.splitext(file_path)[1].lower()
            raw_extensions = ['.nef', '.cr2', '.cr3', '.arw', '.raf', '.orf', '.rw2', '.dng']

            if ext in raw_extensions:
                from birdid.bird_identifier import load_image
                pil_image = load_image(file_path)
                import tempfile
                with tempfile.NamedTemporaryFile(suffix='.jpg', delete=False) as tmp:
                    pil_image.save(tmp.name, 'JPEG', quality=85)
                    pixmap = QPixmap(tmp.name)
                    os.unlink(tmp.name)
            else:
                # 必须按 EXIF 方向转正:PySide6 的 QPixmap(path) 不应用 EXIF 方向,
                # 竖拍 JPEG/HEIF 会横躺显示(#164 同类问题)。
                # Rotate upright per EXIF: PySide6's QPixmap(path) ignores the
                # orientation, so portrait JPEGs showed sideways (same as #164).
                reader = QImageReader(file_path)
                reader.setAutoTransform(True)
                pixmap = QPixmap.fromImage(reader.read())

            if not pixmap.isNull():
                self._current_pixmap = pixmap
                self.drop_area.hide()
                self.preview_label.show()
                QTimer.singleShot(50, self._scale_preview)
        except Exception as e:
            print(f"预览加载失败: {e}")

    def _scale_preview(self):
        if self._current_pixmap is None:
            return
        container = self.widget()
        if container:
            available_width = container.width() - 24 - 16
        else:
            available_width = self.width() - 40
        if available_width < 100:
            available_width = 256
        max_height = 280
        scaled = self._current_pixmap.scaled(
            available_width, max_height,
            KEEP_ASPECT_RATIO, SMOOTH_TRANSFORMATION
        )
        self.preview_label.setPixmap(scaled)

    def resizeEvent(self, event):
        """面板大小变化时重新缩放预览图"""
        super().resizeEvent(event)
        if self._current_pixmap is not None and self.preview_label.isVisible():
            self._scale_preview()

    _FOCUS_STATUS_I18N = {
        'BEST':  'rating_engine.focus_best',
        'GOOD':  'rating_engine.focus_good',
        'BAD':   'rating_engine.focus_bad',
        'WORST': 'rating_engine.focus_worst',
    }
    _FOCUS_STATUS_COLOR = {
        'BEST':  COLORS['focus_best'],
        'GOOD':  COLORS['focus_good'],
        'BAD':   COLORS['focus_bad'],
        'WORST': COLORS['focus_worst'],
    }

    def update_crop_preview(self, debug_img, focus_status=None, rating=None):
        try:
            import cv2
            from PySide6.QtGui import QImage

            rgb_img = cv2.cvtColor(debug_img, cv2.COLOR_BGR2RGB)
            h, w, ch = rgb_img.shape
            bytes_per_line = ch * w

            q_img = QImage(
                rgb_img.data,
                w,
                h,
                bytes_per_line,
                QImage.Format.Format_RGB888,
            )
            pixmap = QPixmap.fromImage(q_img)

            self._current_pixmap = pixmap
            self.preview_label.show()
            self._scale_preview()

        except Exception as e:
            print(f"[BirdIDDock] 预览更新失败: {e}")

        self.clear_results()
        self.placeholder_frame.hide()
        self.results_frame.show()

        # 星级(rating)显示在对焦之上：≥1 星用金色星标,0/无鸟用文字
        if rating is not None:
            if rating >= 1:
                rating_label = QLabel()
                rating_label.setAlignment(ALIGN_CENTER)
                rating_label.setPixmap(stars_pixmap(rating, COLORS.get('star_gold', '#d4a800'), size=20))
                self.results_layout.addWidget(rating_label)
            else:
                txt = self.i18n.t("browser.focus_no_bird") if rating < 0 else "0★"
                rating_label = QLabel(txt)
                rating_label.setAlignment(ALIGN_CENTER)
                rating_label.setStyleSheet(
                    f"color: {COLORS['text_muted']}; font-size: 15px; font-weight: 600; padding: 6px;"
                )
                self.results_layout.addWidget(rating_label)

        if focus_status and focus_status in self._FOCUS_STATUS_I18N:
            i18n_key = self._FOCUS_STATUS_I18N[focus_status]
            raw_text = self.i18n.t(i18n_key)
            display_text = raw_text.lstrip("，, ").strip()
            color = self._FOCUS_STATUS_COLOR.get(focus_status, COLORS['text_secondary'])

            focus_label = QLabel(display_text)
            focus_label.setAlignment(ALIGN_CENTER)
            focus_label.setStyleSheet(f"""
                color: {color};
                font-size: 15px;
                font-weight: 600;
                padding: 12px;
                background-color: {COLORS['bg_elevated']};
                border-radius: 8px;
            """)
            self.results_layout.addWidget(focus_label)

        self.results_layout.addStretch()

    def show_completion_message(self, stats: dict):
        self.preview_label.hide()
        self._current_pixmap = None

        self.clear_results()
        self.placeholder_frame.hide()
        self.results_frame.show()

        total      = stats.get('total', 0)
        star_3     = stats.get('star_3', 0)
        star_2     = stats.get('star_2', 0)
        star_1     = stats.get('star_1', 0)
        star_0     = stats.get('star_0', 0)
        no_bird    = stats.get('no_bird', 0)
        total_time = stats.get('total_time', 0)
        flying     = stats.get('flying', 0)
        focus_precise = stats.get('focus_precise', 0)
        bird_species  = stats.get('bird_species', [])

        def pct(n):
            return f"{n/total*100:.1f}%" if total > 0 else "—"

        # 完成信息改 HTML+SVG:星级金星 / 无鸟 circle-off / 飞版蓝 bird / 精焦绿 scan-eye / 鸟种红
        # 飞版与精焦的用色与写入照片的 XMP:Label 一致（4.5.0 起 蓝=飞版、绿=精焦）
        # Flight/focus icons follow the 4.5.0 XMP:Label mapping (blue / green)
        import html as _h
        gold = COLORS.get('star_gold', '#d4a800')
        flight = COLORS.get('flight_blue', '#3b82f6')
        focus = COLORS.get('focus_best', '#00cc44')
        red = '#ff5555'
        muted = COLORS['text_muted']
        sec = COLORS['text_secondary']

        def _ico(svg, color, size=14):
            p = tinted_png_path(svg, color, size)
            return f'<img src="{p}" width="{size}" height="{size}" style="vertical-align:middle"> '

        def _esc(s):
            return _h.escape(str(s))

        rows = [
            f'<div style="color:{sec};font-weight:600">'
            f'{_esc(self.i18n.t("birdid.stats_complete").format(total=total, time_min=total_time/60))}</div>',
            '<div>&nbsp;</div>',
        ]
        if total > 0:
            rows.append(f'<div style="color:{sec}">{_ico("star.svg", gold)*3} {star_3} ({pct(star_3)})</div>')
            rows.append(f'<div style="color:{sec}">{_ico("star.svg", gold)*2} {star_2} ({pct(star_2)})</div>')
            rows.append(f'<div style="color:{sec}">{_ico("star.svg", gold)} {star_1} ({pct(star_1)})</div>')
            rows.append(f'<div style="color:{sec}">{_ico("star.svg", muted)} {star_0} ({pct(star_0)})</div>')
            rows.append(f'<div style="color:{sec}">{_ico("circle-off.svg", muted)} {no_bird} ({pct(no_bird)})</div>')

        if flying > 0 or focus_precise > 0:
            rows.append('<div>&nbsp;</div>')
            if flying > 0:
                rows.append(f'<div style="color:{sec}">{_ico("bird.svg", flight)}'
                            f'{_esc(self.i18n.t("birdid.stats_flying").format(count=flying))}</div>')
            if focus_precise > 0:
                rows.append(f'<div style="color:{sec}">{_ico("scan-eye.svg", focus)}'
                            f'{_esc(self.i18n.t("birdid.stats_focus_precise").format(count=focus_precise))}</div>')

        if bird_species:
            from core.rarity_tier import tier_name_color
            is_chinese = self.i18n.current_lang.startswith('zh')
            from tools.zh_convert import species_cn
            parts = []  # 逐种按罕见度着色:常见默认/能见橙/少见以上红
            for sp in bird_species:
                if isinstance(sp, dict):
                    name = species_cn(sp.get('cn_name', '') or '') if is_chinese else sp.get('en_name', '')
                    if not name:
                        name = sp.get('en_name', '') or sp.get('cn_name', '')
                    tier = sp.get('gbif_tier')
                else:
                    name, tier = str(sp), None
                if name:
                    c = tier_name_color(tier, default=sec)
                    parts.append(f'<span style="color:{c}">{_esc(name)}</span>')
            if parts:
                rows.append('<div>&nbsp;</div>')
                _sentinel = "@@SPLIST@@"
                _line = _esc(self.i18n.t("birdid.stats_species").format(count=len(parts), names=_sentinel))
                rows.append(f'<div style="color:{sec};font-weight:600">{_line.replace(_sentinel, ", ".join(parts))}</div>')

        info_label = QLabel(''.join(rows))
        info_label.setStyleSheet(f"""
            color: {COLORS['text_secondary']};
            font-size: 12px;
            font-family: {FONTS['mono']};
            padding: 16px;
            background-color: {COLORS['bg_elevated']};
            border-radius: 8px;
        """)
        info_label.setWordWrap(True)
        self.results_layout.addWidget(info_label)
        self.results_layout.addStretch()
        # 必须放在最后：上面的 clear_results() 会把标志清掉
        # Must come last: clear_results() above resets the flag.
        self._showing_completion = True

    def is_showing_completion(self) -> bool:
        """
        面板此刻显示的是否为处理完成统计（而不是某张照片的识别结果/提示）。

        主窗口在结果浏览器关闭后据此决定要不要按库的现状重绘完成统计，避免冲掉
        用户正在看的识别结果。

        返回 / Returns:
            bool: 正在显示完成统计时为 True / True while the summary is shown.

        Whether the panel currently shows the completion summary, so the main
        window can refresh it without clobbering an identification result.
        """
        return getattr(self, "_showing_completion", False)

    def clear_results(self):
        # 任何新内容上屏前都会先清空结果区，在这里复位标志即可覆盖全部入口
        # Every content switch clears the results first, so reset the flag here.
        self._showing_completion = False
        while self.results_layout.count():
            item = self.results_layout.takeAt(0)
            widget = item.widget() # pyright: ignore[reportOptionalMemberAccess]
            if widget is not None:
                widget.deleteLater()

    def on_identify_finished(self, result: dict):
        self.progress.hide()
        t = self.i18n.t

        info_lines = []

        # 1. YOLO 检测状态
        yolo_info = result.get('yolo_info')
        if yolo_info is not None:
            if isinstance(yolo_info, dict) and yolo_info.get('bird_count', 1) == 0:
                info_lines.append(t("birdid.info_yolo_fail"))
            else:
                info_lines.append(t("birdid.info_yolo_ok"))

        # 2. 地理过滤状态：直接展示命中的候选层，比旧的布尔标记信息量更大
        # 2. Geo filter status: show which candidate tier was used — richer than
        #    the old country_fallback / gps_fallback booleans it replaces.
        from birdid.geo_filter import describe_tier

        gps_info = result.get('gps_info')
        if gps_info and gps_info.get('latitude'):
            lat = f"{gps_info['latitude']:.2f}"
            lon = f"{gps_info['longitude']:.2f}"
            info_lines.append(t("birdid.info_gps_coords", lat=lat, lon=lon))
        info_lines.append(describe_tier(result.get('geo_info')))

        # === 处理失败/无结果 ===
        if not result.get('success'):
            info_lines.append(t("birdid.info_identify_fail"))
            self._show_info_panel(info_lines)
            return

        results = result.get('results', [])
        if not results:
            # 无鸟或无结果
            if isinstance(yolo_info, dict) and yolo_info.get('bird_count', 1) == 0:
                info_lines.append(t("birdid.info_no_bird_hint"))
            else:
                info_lines.append(t("birdid.info_no_result"))
            self._show_info_panel(info_lines)
            return

        # === 显示信息面板 + 结果卡片 ===
        self.results_frame.show()
        self.placeholder_frame.hide()
        self.result_cards = []
        self.selected_index = 0

        # 信息标签（在结果卡片之前）
        if info_lines:
            info_label = QLabel('\n'.join(info_lines))
            info_label.setWordWrap(True)
            info_label.setStyleSheet(f"""
                color: {COLORS['text_secondary']};
                font-size: 11px;
                padding: 8px 10px;
                background-color: {COLORS['bg_elevated']};
                border-radius: 6px;
                line-height: 1.4;
            """)
            self.results_layout.addWidget(info_label)

        if len(results) >= 2:
            gap = results[0].get('confidence', 0) - results[1].get('confidence', 0)
            show_count = 1 if gap >= 80 else min(3, len(results))
        else:
            show_count = 1

        for i, r in enumerate(results[:show_count], 1):
            card = ResultCard(
                rank=i,
                cn_name=r.get('cn_name', '未知'),
                en_name=r.get('en_name', 'Unknown'),
                confidence=r.get('confidence', 0)
            )
            card.clicked.connect(self.on_result_card_clicked)
            if i == 1:
                card.set_selected(True)
            self.result_cards.append(card)
            self.results_layout.addWidget(card)

        self.results_layout.addStretch()

        cropped_pil = result.get('cropped_image')
        if cropped_pil:
            try:
                from PySide6.QtGui import QImage
                rgb = cropped_pil.convert('RGB')
                data = rgb.tobytes('raw', 'RGB')
                q_img = QImage(
                    data,
                    rgb.width,
                    rgb.height,
                    rgb.width * 3,
                    QImage.Format.Format_RGB888,
                )
                pixmap = QPixmap.fromImage(q_img)
                if not pixmap.isNull():
                    self._current_pixmap = pixmap
                    self._result_crop_pixmap = pixmap
                    self._scale_preview()
            except Exception as _e:
                print(f"[BirdIDDock] 裁剪图预览更新失败: {_e}")

        self.identify_results = results

        self._update_status_label()

    def _show_info_panel(self, info_lines: list):
        self.results_frame.show()
        self.placeholder_frame.hide()
        info_label = QLabel('\n'.join(info_lines))
        info_label.setWordWrap(True)
        info_label.setStyleSheet(f"""
            color: {COLORS['text_secondary']};
            font-size: 11px;
            padding: 10px 12px;
            background-color: {COLORS['bg_elevated']};
            border-radius: 6px;
            line-height: 1.5;
        """)
        self.results_layout.addWidget(info_label)

    def on_identify_error(self, error_msg: str):
        self.progress.hide()
        self.status_label.setText(self.i18n.t("birdid.error_prefix") + error_msg[:30])
        self.status_label.setStyleSheet(f"font-size: 11px; color: {COLORS['error']};")

    def on_result_card_clicked(self, rank: int):
        index = rank - 1
        if index < 0 or index >= len(self.result_cards):
            return

        if hasattr(self, 'result_cards'):
            for card in self.result_cards:
                card.set_selected(False)
        self.result_cards[index].set_selected(True)
        self.selected_index = index

        self._update_status_label()

        if getattr(self, '_result_crop_pixmap', None):
            self._current_pixmap = self._result_crop_pixmap
            self._scale_preview()

        if isinstance(self.identify_results, list) and 0 <= index < len(self.identify_results):
            result = self.identify_results[index]
            is_en = self.i18n.current_lang.startswith('en')
            from tools.zh_convert import species_cn
            bird_name = result.get('en_name', '') if is_en else species_cn(result.get('cn_name', '') or '')
            if not bird_name:
                bird_name = result.get('en_name', '') or result.get('cn_name', '')

            QApplication.clipboard().setText(bird_name)

            card = self.result_cards[index]
            original_style = card.name_label.styleSheet()
            card.name_label.setStyleSheet(f"""
                font-size: 13px;
                font-weight: 500;
                color: {COLORS['accent']};
                background: transparent;
            """)
            QTimer.singleShot(600, lambda: card.name_label.setStyleSheet(original_style))

    def _update_status_label(self):
        if hasattr(self, 'selected_index') and isinstance(self.identify_results, list):
            if 0 <= self.selected_index < len(self.identify_results):
                selected = self.identify_results[self.selected_index]
                # 勾号复用 check.svg(染成功色)富文本内联,替代旧的 ✓ 字符
                import html as _html
                check_img = (
                    f'<img src="{tinted_png_path("check.svg", COLORS["success"], 12)}" '
                    f'width="12" height="12" style="vertical-align:middle;">'
                )
                from tools.zh_convert import species_display
                name = species_display(selected.get('cn_name'), selected.get('en_name'),
                                       self.i18n.current_lang)
                txt = _html.escape(f"{name} ({selected['confidence']:.0f}%)")
                self.status_label.setText(f"{check_img}&nbsp;{txt}")
                self.status_label.setStyleSheet(f"font-size: 11px; color: {COLORS['success']};")

    def cleanup(self):
        """退出时清理所有后台识别线程，防止运行中的 QThread 被 GC 析构崩溃。

        供 main_window._cleanup_on_quit() 在程序退出前调用。
        Called by main_window._cleanup_on_quit() before the app exits.
        """
        # 断开并等待当前活跃 worker
        # Disconnect and wait for the currently active worker.
        if self.worker is not None:
            try:
                self.worker.finished.disconnect()
                self.worker.error.disconnect()
            except Exception:
                pass
            if self.worker.isRunning():
                self.worker.wait(5000)
            self.worker = None

        # 等待所有退休但仍在运行的 worker
        # Wait for all retired workers that may still be running.
        for w in list(self._retired_workers):
            try:
                w.finished.disconnect()
                w.error.disconnect()
            except Exception:
                pass
            if w.isRunning():
                w.wait(3000)
        self._retired_workers.clear()


    def _switch_tab(self, index: int):
        if index == 0:
            self.tab_identify.setChecked(True)
            self.tab_identify.setStyleSheet(f"""
                QPushButton {{
                    background-color: {COLORS['accent']};
                    color: {COLORS['bg_void']};
                    border: none;
                    border-radius: 4px;
                    padding: 4px 12px;
                    font-size: 11px;
                    font-weight: 500;
                    letter-spacing: 1px;
                }}
                QPushButton:hover {{
                    background-color: {COLORS['accent_hover']};
                }}
            """)
            self.tab_search.setChecked(False)
            self.tab_search.setStyleSheet(f"""
                QPushButton {{
                    background-color: transparent;
                    color: {COLORS['text_tertiary']};
                    border: none;
                    border-radius: 4px;
                    padding: 4px 12px;
                    font-size: 11px;
                    font-weight: 500;
                }}
                QPushButton:hover {{
                    background-color: {COLORS['bg_card']};
                    color: {COLORS['text_secondary']};
                }}
            """)
            self.stacked_widget.setCurrentIndex(0)
        else:
            # 切换到查询鸟名
            self.tab_search.setChecked(True)
            self.tab_search.setStyleSheet(f"""
                QPushButton {{
                    background-color: {COLORS['accent']};
                    color: {COLORS['bg_void']};
                    border: none;
                    border-radius: 4px;
                    padding: 4px 12px;
                    font-size: 11px;
                    font-weight: 500;
                }}
                QPushButton:hover {{
                    background-color: {COLORS['accent_hover']};
                }}
            """)
            self.tab_identify.setChecked(False)
            self.tab_identify.setStyleSheet(f"""
                QPushButton {{
                    background-color: transparent;
                    color: {COLORS['text_tertiary']};
                    border: none;
                    border-radius: 4px;
                    padding: 4px 12px;
                    font-size: 11px;
                    font-weight: 500;
                    letter-spacing: 1px;
                }}
                QPushButton:hover {{
                    background-color: {COLORS['bg_card']};
                    color: {COLORS['text_secondary']};
                }}
            """)
            self.stacked_widget.setCurrentIndex(1)

    def _take_screenshot(self):
        if sys.platform == 'darwin':
            self._take_screenshot_mac()
        elif sys.platform == 'win32':
            self._take_screenshot_win()

    def _take_screenshot_mac(self):
        import tempfile

        import subprocess as _sp
        _test_file = os.path.join(tempfile.gettempdir(), 'birdid_sc_test.png')
        try:
            _r = _sp.run(['screencapture', '-x', '-R', '0,0,1,1', _test_file],
                         capture_output=True, timeout=5)
            _test_ok = (_r.returncode == 0 and
                        os.path.exists(_test_file) and
                        os.path.getsize(_test_file) > 0)
            if os.path.exists(_test_file):
                os.remove(_test_file)
        except Exception:
            _test_ok = True  # 测试本身异常时不阻止，让后续截图自行处理

        if not _test_ok:
            print("[Screenshot] ⚠️ 屏幕录制权限未授予，显示提示")
            from PySide6.QtWidgets import QMessageBox

            msg = QMessageBox(self)
            msg.setIcon(QMessageBox.Icon.Warning)
            msg.setWindowTitle(self.i18n.t("birdid.title"))

            # 文案统一走语言包：此前是手写的 is_en 分支，两套文案散在代码里，
            # 改一处容易漏另一处，也无法随语言包一起维护。
            # Copy now comes from the language pack; this used to be a hand-rolled
            # is_en branch holding two copies of the text inline.
            msg.setText(self.i18n.t("birdid.screenshot_permission_title"))
            msg.setInformativeText(self.i18n.t("birdid.screenshot_permission_body"))
            open_btn = msg.addButton(
                self.i18n.t("birdid.screenshot_permission_open"),
                QMessageBox.ButtonRole.AcceptRole,
            )
            msg.addButton(
                self.i18n.t("birdid.screenshot_permission_later"),
                QMessageBox.ButtonRole.RejectRole,
            )

            msg.setStyleSheet(f"""
                QMessageBox {{
                    background-color: {COLORS['bg_elevated']};
                    color: {COLORS['text_primary']};
                }}
                QLabel {{
                    color: {COLORS['text_primary']};
                    font-size: 13px;
                }}
                QPushButton {{
                    background-color: {COLORS['bg_card']};
                    color: {COLORS['text_primary']};
                    border: 1px solid {COLORS['border']};
                    border-radius: 6px;
                    padding: 6px 16px;
                    font-size: 12px;
                    min-width: 80px;
                }}
                QPushButton:hover {{
                    background-color: {COLORS['accent']};
                    color: {COLORS['bg_void']};
                }}
            """)
            msg.exec()

            if msg.clickedButton() == open_btn:
                import subprocess as _open_sp

                _open_sp.Popen([
                    'open', 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
                ])
            return
        print("[Screenshot] ✅ 屏幕录制权限已授予")

        self._sc_tmp_file = os.path.join(tempfile.gettempdir(), 'birdid_screenshot.png')
        if os.path.exists(self._sc_tmp_file):
            try:
                os.remove(self._sc_tmp_file)
            except Exception:
                pass

        self._sc_main_win = self.window()
        if self._sc_main_win:
            self._sc_main_win.hide()

        QTimer.singleShot(300, self._launch_screencapture_mac)

    def _launch_screencapture_mac(self):
        import subprocess

        print(f"[Screenshot] 启动 screencapture, 目标文件: {self._sc_tmp_file}")

        try:
            self._sc_proc = subprocess.Popen(
                ['screencapture', '-i', '-s', self._sc_tmp_file],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            print(f"[Screenshot] screencapture 进程已启动, PID: {self._sc_proc.pid}")
        except FileNotFoundError:
            if getattr(self, '_sc_main_win', None):
                self._sc_main_win.show()
                self._sc_main_win.raise_()
            self._show_screenshot_error(self.i18n.t("birdid.sc_unavailable"))
            return
        if hasattr(self, '_sc_poll_timer') and self._sc_poll_timer is not None:
            self._sc_poll_timer.stop()

        self._sc_poll_count = 0
        self._sc_poll_timer = QTimer(self)
        self._sc_poll_timer.timeout.connect(self._poll_screencapture_done)
        self._sc_poll_timer.start(200)

    def _poll_screencapture_done(self):
        self._sc_poll_count += 1

        if self._sc_poll_count > 600:
            print("[Screenshot] ⚠️ 超时 (120s)，停止轮询")
            self._sc_poll_timer.stop()
            # 结束仍在等用户框选的 screencapture：否则十字选框留在屏幕上，之后截的图
            # 也没人接收。 / End the still-waiting screencapture, or its crosshair
            # stays on screen and any later capture is never picked up.
            proc = getattr(self, '_sc_proc', None)
            if proc is not None and proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=2)
                except Exception as e:
                    print(f"[Screenshot] screencapture 结束失败 / terminate failed: {e}")
                    try:
                        proc.kill()
                    except Exception:
                        pass
            self._sc_proc = None
            if getattr(self, '_sc_main_win', None):
                self._sc_main_win.show()
                self._sc_main_win.raise_()
            return

        if not hasattr(self, '_sc_proc') or self._sc_proc is None:
            self._sc_poll_timer.stop()
            return

        if self._sc_proc.poll() is not None:
            # 进程已退出
            rc = self._sc_proc.returncode
            stdout_data = self._sc_proc.stdout.read().decode('utf-8', errors='replace') if self._sc_proc.stdout else ''
            stderr_data = self._sc_proc.stderr.read().decode('utf-8', errors='replace') if self._sc_proc.stderr else ''
            print(f"[Screenshot] screencapture 退出, returncode={rc}")
            if stdout_data.strip():
                print(f"[Screenshot] stdout: {stdout_data.strip()}")
            if stderr_data.strip():
                print(f"[Screenshot] stderr: {stderr_data.strip()}")

            self._sc_poll_timer.stop()
            self._sc_proc = None

            main_win = getattr(self, '_sc_main_win', None)
            if main_win:
                main_win.show()
                main_win.raise_()
                main_win.activateWindow()

            file_exists = os.path.exists(self._sc_tmp_file)
            if file_exists:
                file_size = os.path.getsize(self._sc_tmp_file)
                print(f"[Screenshot] ✅ 截图文件存在, 大小: {file_size} bytes, 路径: {self._sc_tmp_file}")
                if file_size > 0:
                    QTimer.singleShot(100, lambda: self.on_file_dropped(self._sc_tmp_file))
                else:
                    print("[Screenshot] ⚠️ 截图文件为空 (0 bytes)，可能缺少屏幕录制权限")
                    self._show_screenshot_error(self.i18n.t("birdid.sc_empty_file"))
            else:
                print(f"[Screenshot] ❌ 截图文件不存在 (用户可能取消了截图)")
                import glob
                tmp_dir = os.path.dirname(self._sc_tmp_file)
                related = glob.glob(os.path.join(tmp_dir, 'birdid_*'))
                if related:
                    print(f"[Screenshot] 临时目录中的相关文件: {related}")

    # ── 粘贴识别 / Paste to identify ─────────────────────────────────────────

    def _setup_paste_shortcut(self) -> None:
        """
        注册标准粘贴快捷键（Windows Ctrl+V / macOS ⌘V），把剪贴板里的图片交给识别。

        作用范围是面板所在的整个窗口（停靠时即主窗口）。输入框获得焦点时，
        QLineEdit 会先接管粘贴键，所以在搜索框、路径框里粘贴文字不受影响。

        这是截图识别的手动退路（issue #113）：系统截图工具没把图片交回来时，
        用户截完按一下 Ctrl+V 照样能识别；用其他截图软件截的图也一样。

        Register the platform paste shortcut for the dock's window. Focused line
        edits claim the key first, so pasting text into inputs is unaffected.
        This is the manual fallback for screenshot identification (#113).
        """
        shortcut = QShortcut(QKeySequence(QKeySequence.StandardKey.Paste), self)
        shortcut.setContext(Qt.ShortcutContext.WindowShortcut)
        shortcut.activated.connect(self._paste_from_clipboard)

    def _image_path_from_clipboard(self) -> tuple:
        """
        从剪贴板取出一张可识别的图片，返回其文件路径。

        优先认复制的本地图片文件（资源管理器 / Finder 里复制的文件），直接识别原文件；
        否则认剪贴板里的图像数据，存成临时 PNG。

        返回 / Returns:
        tuple[Optional[str], Optional[str]]: (路径, 失败时的 i18n 键)。
            有图片 → (路径, None)；没有图片 → (None, "birdid.paste_no_image")；
            有图片但存盘失败 → (None, "birdid.sc_save_failed")。

        Return (path, None) for a usable image, or (None, i18n_key) explaining why
        not. A copied local image file wins over raw image data.
        """
        import tempfile

        clipboard = QApplication.clipboard()
        mime = clipboard.mimeData()
        if mime is None:
            return None, "birdid.paste_no_image"

        if mime.hasUrls():
            for url in mime.urls():
                if not url.isLocalFile():
                    continue
                path = url.toLocalFile()
                if (os.path.isfile(path)
                        and os.path.splitext(path)[1].lower() in self.PASTE_FILE_EXTENSIONS):
                    return path, None

        if mime.hasImage():
            image = clipboard.image()
            if image.isNull():
                print(f"[Paste] 剪贴板声称有图片但读出为空 / image is null, "
                      f"formats={list(mime.formats())}")
                return None, "birdid.paste_no_image"
            tmp_file = os.path.join(tempfile.gettempdir(), 'birdid_screenshot.png')
            # 格式必须传 str：PySide6 6.10+ 对 bytes 格式（b'PNG'）直接抛 ValueError，
            # 4.6.3 及以前的 Windows 截图识别正是因此失效（issue #113）。
            # Pass the format as str: PySide6 6.10+ raises ValueError for bytes,
            # which is what broke Windows screenshot identification (#113).
            if image.save(tmp_file, "PNG"):
                return tmp_file, None
            print(f"[Paste] 保存剪贴板图片失败 / failed to save: {tmp_file}")
            return None, "birdid.sc_save_failed"

        return None, "birdid.paste_no_image"

    def _paste_from_clipboard(self) -> bool:
        """
        粘贴剪贴板里的图片并开始识别；身处「查询鸟名」页时先切回识鸟页。

        返回 / Returns:
        bool: 开始识别返回 True；剪贴板里没有可用图片返回 False（状态栏写明原因）。

        Paste the clipboard image and identify it, switching to the identify tab
        first. Returns False, with the reason in the status line, when there is
        no usable image.
        """
        path, error_key = self._image_path_from_clipboard()
        if not path:
            self._show_screenshot_error(self.i18n.t(error_key))
            return False
        if self.stacked_widget.currentIndex() != 0:
            self._switch_tab(0)
        print(f"[Paste] 识别剪贴板图片 / identifying pasted image: {path}")
        self.on_file_dropped(path)
        return True

    def _show_screenshot_error(self, msg: str):
        self.status_label.setText(msg)
        self.status_label.setStyleSheet(f"font-size: 11px; color: {COLORS['error']};")
        self.status_label.show()

    # ── Windows 截图 / Windows snipping ──────────────────────────────────────

    def _take_screenshot_win(self):
        """
        Windows：隐藏主窗口后调起系统截图（Win+Shift+S），等截图出现在剪贴板。

        Hide the main window, invoke the system snip (Win+Shift+S) and wait for
        the capture to land on the clipboard.
        """
        if self._sc_waiting:
            print("[Screenshot] 已在等待上一次截图，忽略重复点击 / already waiting")
            return
        try:
            QApplication.clipboard().clear()
        except Exception:
            pass

        self._sc_main_win = self.window()
        if self._sc_main_win:
            self._sc_main_win.hide()

        QTimer.singleShot(300, self._launch_snip_win)

    def _launch_snip_win(self):
        import ctypes

        KEYEVENTF_KEYUP = 0x0002
        VK_LWIN  = 0x5B
        VK_SHIFT = 0x10
        VK_S     = 0x53

        windll = getattr(ctypes, "windll", None)
        if windll is None:
            self._restore_win_window()
            self.status_label.setText(self.i18n.t("birdid.win_shortcut_unsupported"))
            self.status_label.setStyleSheet(f"font-size: 11px; color: {COLORS['error']};")
            return
        keybd = windll.user32.keybd_event
        try:
            keybd(VK_LWIN,  0, 0, 0)
            keybd(VK_SHIFT, 0, 0, 0)
            keybd(VK_S,     0, 0, 0)
            keybd(VK_S,     0, KEYEVENTF_KEYUP, 0)
            keybd(VK_SHIFT, 0, KEYEVENTF_KEYUP, 0)
            keybd(VK_LWIN,  0, KEYEVENTF_KEYUP, 0)
        except Exception as e:
            print(f"[Screenshot] ❌ 发送 Win+Shift+S 失败 / hotkey failed: {e}")
            self._restore_win_window()
            self.status_label.setText(
                self.i18n.t("birdid.screenshot_hotkey_failed", error=e)
            )
            self.status_label.setStyleSheet(f"font-size: 11px; color: {COLORS['error']};")
            return

        print("[Screenshot] 已发送 Win+Shift+S，等待剪贴板出现截图 / "
              "hotkey sent, waiting for the clipboard")
        self._begin_win_screenshot_wait()

    def _begin_win_screenshot_wait(self) -> None:
        """
        开始等待截图：同时监听剪贴板变化信号并定时轮询。

        信号能在截图落到剪贴板的那一刻立即收尾；轮询是兜底——个别系统上信号
        可能不触发。两条路都走 _try_finish_win_screenshot，由 _sc_waiting 保证
        同一张截图只识别一次。

        Start waiting for the snip: listen to clipboard changes and poll as a
        fallback. Both paths share _try_finish_win_screenshot, and _sc_waiting
        makes completion single-shot.
        """
        self._sc_waiting = True
        self._screenshot_poll_count = 0

        clipboard = QApplication.clipboard()
        if not self._sc_clipboard_connected:
            clipboard.dataChanged.connect(self._on_win_clipboard_changed)
            self._sc_clipboard_connected = True

        if self._screenshot_timer is None:
            self._screenshot_timer = QTimer(self)
            self._screenshot_timer.timeout.connect(self._poll_clipboard_for_screenshot)
        self._screenshot_timer.start(self.WIN_SNIP_POLL_MS)

    def _end_win_screenshot_wait(self) -> None:
        """停止等待：关掉轮询并断开剪贴板信号 / Stop polling and disconnect."""
        self._sc_waiting = False
        if self._screenshot_timer is not None:
            self._screenshot_timer.stop()
        if self._sc_clipboard_connected:
            try:
                QApplication.clipboard().dataChanged.disconnect(self._on_win_clipboard_changed)
            except (RuntimeError, TypeError):
                pass
            self._sc_clipboard_connected = False

    def _on_win_clipboard_changed(self) -> None:
        """剪贴板变化时立即检查截图 / Check for the snip as soon as the clipboard changes."""
        if not self._sc_waiting:
            return
        self._try_finish_win_screenshot("signal")

    def _poll_clipboard_for_screenshot(self):
        """
        轮询兜底；超时后停止等待、恢复窗口，并提示可以手动粘贴。

        Polling fallback; on timeout stop waiting, restore the window and tell the
        user they can paste manually.
        """
        if not self._sc_waiting:
            return

        self._screenshot_poll_count += 1

        if self._screenshot_poll_count > self.WIN_SNIP_MAX_POLLS:
            mime = QApplication.clipboard().mimeData()
            formats = list(mime.formats()) if mime else []
            print(f"[Screenshot] ⚠️ 等待截图超时 / timed out, clipboard formats={formats}")
            self._end_win_screenshot_wait()
            self._restore_win_window()
            self._show_screenshot_error(self.i18n.t("birdid.sc_timeout"))
            return

        if self._screenshot_poll_count % 20 == 0:
            mime = QApplication.clipboard().mimeData()
            formats = list(mime.formats()) if mime else []
            print(f"[Screenshot] 仍在等待截图 / still waiting "
                  f"({self._screenshot_poll_count}), formats={formats}")

        self._try_finish_win_screenshot("poll")

    def _try_finish_win_screenshot(self, source: str) -> None:
        """
        剪贴板里有截图就收尾：停止等待、存临时 PNG、恢复窗口、开始识别。

        参数 / Parameters:
        source (str): 触发来源，"signal" 或 "poll"，仅用于日志 / Log-only trigger source.

        Finish when the clipboard holds an image: stop waiting, save a temp PNG,
        restore the window and identify.
        """
        import tempfile

        clipboard = QApplication.clipboard()
        mime = clipboard.mimeData()
        if not (mime and mime.hasImage()):
            return

        image = clipboard.image()
        if image.isNull():
            # 图片可能还没写完，继续等 / The image may not be ready yet; keep waiting.
            print(f"[Screenshot] 剪贴板有图片格式但读出为空，继续等待 / "
                  f"null image via {source}, formats={list(mime.formats())}")
            return

        self._end_win_screenshot_wait()
        tmp_file = os.path.join(tempfile.gettempdir(), 'birdid_screenshot.png')
        saved = image.save(tmp_file, "PNG")  # 必须是 str，见 _image_path_from_clipboard
        self._restore_win_window()
        if not saved:
            print(f"[Screenshot] ❌ 截图保存失败 / failed to save: {tmp_file}")
            self._show_screenshot_error(self.i18n.t("birdid.sc_save_failed"))
            return

        print(f"[Screenshot] ✅ 收到截图 / got snip via {source}: "
              f"{image.width()}x{image.height()} → {tmp_file}")
        QTimer.singleShot(100, lambda: self.on_file_dropped(tmp_file))

    def _restore_win_window(self):
        main_win = getattr(self, '_sc_main_win', None)
        if main_win:
            main_win.show()
            main_win.raise_()
            main_win.activateWindow()

    def reset_view(self):
        self.drop_area.show()
        self.preview_label.hide()
        self.filename_label.hide()
        self.results_frame.hide()
        self.placeholder_frame.show()
        self._result_crop_pixmap = None

        self.status_label.setText(self.i18n.t("labels.ready"))
        self.status_label.setStyleSheet(f"font-size: 11px; color: {COLORS['text_muted']};")
        self.current_image_path = None
        self.identify_results = None
        self._current_pixmap = None
        self.clear_results()
