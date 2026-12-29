# -*- mode: python ; coding: utf-8 -*-
"""
SuperPicky 引擎（无界面 sidecar）的 PyInstaller spec：入口 engine_main.py，
不含 PySide6 / ui/ / Flask 服务 / Lightroom 插件 / 图标资源，只出一个目录
`dist/SuperPickyEngine/`，由 Birdsville 打进自己的 .app。
PyInstaller spec for the headless SuperPicky engine sidecar: entry engine_main.py,
no PySide6 / ui/ / Flask server / Lightroom plugin / icons; produces a single
directory `dist/SuperPickyEngine/` that Birdsville embeds in its own .app.
"""
import os
import site
import sys

from PyInstaller.utils.hooks import collect_data_files, copy_metadata

sys.path.append(os.path.abspath('.'))


def _env_or_none(name):
    value = os.environ.get(name, "").strip()
    return value or None


base_path = os.path.abspath('.')

# 随包模型：只打包下载清单里列出的 .onnx（与 build_release_mac.py 同一份来源）。
# models/ 目录里还有开发用的 torch 权重（.pt/.pth/.safetensors，约 1.4 GB），整目录打包会把它们全带进去。
# Bundled models: only the files listed in the download manifest (same source as build_release_mac.py);
# models/ also holds dev-only torch weights (~1.4 GB) that whole-directory bundling would sweep in.
import ast as _ast


def _manifest_model_files():
    """
    从 scripts/download_models.py 的 MODELS_TO_DOWNLOAD 读出随包模型 (源路径, 包内目录)。
    Read (source path, bundle dir) pairs from MODELS_TO_DOWNLOAD in scripts/download_models.py.

    缺任何一个文件就直接报错，不打出缺模型的包 / Fail the build if any listed model is missing.
    """
    tree = _ast.parse(open(os.path.join(base_path, 'scripts', 'download_models.py'), encoding='utf-8').read())
    for node in tree.body:
        if isinstance(node, _ast.Assign) and getattr(node.targets[0], 'id', '') == 'MODELS_TO_DOWNLOAD':
            items = _ast.literal_eval(node.value)
            break
    else:
        raise SystemExit('download_models.py 中未找到 MODELS_TO_DOWNLOAD / MODELS_TO_DOWNLOAD not found')
    pairs = []
    for item in items:
        src = os.path.join(base_path, item['dest_dir'], item['filename'])
        if not os.path.isfile(src):
            raise SystemExit(f'缺少随包模型 / missing bundled model: {src}')
        pairs.append((src, item.get('packaged_dest_dir', item['dest_dir'])))
    return pairs



imageio_datas = collect_data_files('imageio')
rawpy_datas = collect_data_files('rawpy')
pillow_heif_datas = collect_data_files('pillow_heif')

all_datas = [
    # ExifTool 不在这里：由外壳带一份，两边共用（core/exiftool_locator.py）
    # No ExifTool here: the shell ships the shared copy (core/exiftool_locator.py)
    # 语言包（引擎的 --lang 与 t() 要用）/ language packs for --lang and t()
    (os.path.join(base_path, 'locales'), 'locales'),
    # 鸟种库、地区名录、BirdTrace 类别对照表（只带普通文件；开发目录里的 .cache 等隐藏
    # 残留不打包）/ species DB, region lists, class map (regular files only; hidden dev
    # leftovers such as .cache are not bundled)
    *[(os.path.join(base_path, 'birdid', 'data', name), os.path.join('birdid', 'data'))
      for name in sorted(os.listdir(os.path.join(base_path, 'birdid', 'data')))
      if not name.startswith('.') and os.path.isfile(os.path.join(base_path, 'birdid', 'data', name))],
    # 鸟名数据库 / bird name database
    (os.path.join(base_path, 'ioc'), 'ioc'),
]
# 默认打包随包 ONNX 模型（完整安装包）；设 SUPERPICKY_BUNDLE_MODELS=0 可打出不含模型的轻量更新包引擎。
# Bundle ONNX models by default (Full installer); set SUPERPICKY_BUNDLE_MODELS=0 for a lightweight update build.
_bundle_models = (_env_or_none('SUPERPICKY_BUNDLE_MODELS') or '1').lower() not in ('0', 'false', 'no')
if _bundle_models:
    all_datas.extend(_manifest_model_files())
all_datas.extend(imageio_datas)
all_datas.extend(rawpy_datas)
all_datas.extend(pillow_heif_datas)
all_datas.extend(copy_metadata('imageio'))
all_datas.extend(copy_metadata('rawpy'))
all_datas.extend(copy_metadata('pillow_heif'))
all_datas.extend(copy_metadata('pi_heif'))
# 各 Python 依赖的许可证文件 / licence files of the Python dependencies
sys.path.insert(0, os.path.join(base_path, 'app', 'scripts'))
from engine_licenses import extra_binary_license_datas, license_datas
all_datas.extend(license_datas(os.path.join(base_path, 'requirements_engine_lock.txt')))

# Windows 引擎随包 FFmpeg（仅 ffmpeg.exe + GPLv3 LICENSE，用于 MP4 导出）；Mac 用系统编码器，不带 FFmpeg。
# Windows engine bundles ffmpeg.exe + GPLv3 LICENSE for MP4 export; macOS uses system avc1 (no FFmpeg).
all_binaries = []
if sys.platform == 'win32':
    _ffmpeg_dir = _env_or_none('SUPERPICKY_FFMPEG_DIR')
    if _ffmpeg_dir:
        _ffmpeg_exe = os.path.join(_ffmpeg_dir, 'ffmpeg.exe')
        if not os.path.isfile(_ffmpeg_exe):
            raise SystemExit(f'缺少 Windows FFmpeg / missing ffmpeg.exe: {_ffmpeg_exe}')
        all_binaries.append((_ffmpeg_exe, 'ffmpeg'))
        all_datas.extend(extra_binary_license_datas(_ffmpeg_dir, 'ffmpeg'))

a = Analysis(
    ['engine_main.py'],
    pathex=[base_path],
    binaries=all_binaries,
    datas=all_datas,
    hiddenimports=[
        # 推理后端 / inference backend
        'onnxruntime',
        'core.onnx_runtime',
        'core.gpu_guard',
        'core.yolo_onnx',
        'topiq_paths',
        'PIL', 'cv2', 'numpy', 'imageio', 'rawpy', 'imagehash', 'pywt',
        'pillow_heif',
        'html.parser', '_markupbase', 'logging.config', 'logging.handlers',
        'multiprocessing', 'multiprocessing.spawn',
        # CLI 全部命令（部分在函数内延迟导入，静态分析看不到）
        # All CLI commands (some are imported lazily inside functions)
        'superpicky_cli', 'birdid_cli',
        'tools.cli_processor', 'tools.cli_settings', 'tools.cli_config', 'tools.cli_writeback',
        'tools.cli_exports', 'tools.cli_video', 'tools.jsonl_events', 'tools.pinyin_names',
        'tools.birdname_versions', 'tools.zh_convert',
        'core.exiftool_locator', 'core.engine_server', 'core.birdid_api', 'core.video_batch_engine', 'core.video_analyzer',
        'core.birdid_adapter', 'core.flight_adapter',
        'core.photo_processor', 'core.photo_edits', 'core.process_plan', 'core.doctor',
        'core.keep_awake', 'core.settings_schema', 'core.region_data', 'core.country_shortlist',
        'core.burst_detector', 'core.config_manager', 'core.exposure_detector',
        'core.file_manager', 'core.flight_detector', 'core.focus_point_detector',
        'core.keypoint_detector', 'core.rating_engine', 'core.stats_formatter',
        'core.animation.align', 'core.animation.pipeline',  # 连拍动图 / burst animation
        'core.species_lookup', 'core.china_protection', 'core.rarity_tier', 'core.custom_rarity',
        'birdid', 'birdid.bird_identifier', 'birdid.bird_database_manager',
        'birdid.geo_filter', 'birdid.region_locator',
        'birdid.region_geometry', 'tools.country_names',
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=['pyi_rth_cv2.py'] if os.path.exists('pyi_rth_cv2.py') else [],
    excludes=[
        # 引擎不带任何界面 / the engine has no UI at all
        'PySide6', 'shiboken6', 'PyQt5', 'PyQt6', 'tkinter', 'ui',
        # LR 插件的 5156 端口由外壳监听，引擎只收 recognize 指令，不带 Flask
        # The shell listens on port 5156 for the LR plug-in; the engine needs no Flask
        'flask', 'flask_cors', 'birdid_server', 'server_manager',
        'matplotlib',
        # 无 torch 栈 / no torch stack
        'torch', 'torchvision', 'torchaudio', 'timm', 'ultralytics', 'safetensors',
        'polars', 'numba', 'llvmlite', 'pyarrow', 'facexlib', 'datasets',
        'tools.train',
    ],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='SuperPickyEngine',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=_env_or_none("SUPERPICKY_TARGET_ARCH"),
    codesign_identity=_env_or_none("SUPERPICKY_CODESIGN_IDENTITY"),
    entitlements_file=_env_or_none("SUPERPICKY_ENTITLEMENTS_FILE"),
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name='SuperPickyEngine',
)
