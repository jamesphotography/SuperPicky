import os
import site
from PyInstaller.utils.hooks import collect_data_files, copy_metadata, collect_dynamic_libs
import sys
sys.path.append(os.path.abspath('.'))
from constants import APP_VERSION

# 获取当前工作目录
base_path = os.path.abspath('.')

# 随包模型：只打包下载清单里列出的 .onnx（与 Mac 的 SuperPicky.spec 同一份来源）。
# models/ 目录里还有开发用的 torch 权重，整目录打包会把它们全带进去。
# Bundled models: only the files listed in the download manifest (same source as the Mac spec);
# models/ also holds dev-only torch weights that whole-directory bundling would sweep in.
import ast as _ast
import glob as _glob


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
        raise SystemExit('MODELS_TO_DOWNLOAD not found in scripts/download_models.py')
    pairs = []
    for item in items:
        src = os.path.join(base_path, item['dest_dir'], item['filename'])
        if not os.path.isfile(src):
            raise SystemExit('missing bundled model: %s' % src)
        pairs.append((src, item.get('packaged_dest_dir', item['dest_dir'])))
    return pairs


def _onnxruntime_directml_dlls():
    """
    onnxruntime-directml 轮子里的 DirectML.dll，按原样拷贝（走 datas）。
    DirectML.dll from the onnxruntime-directml wheel, shipped as a plain copy (datas).

    DirectML.dll 依赖 d3d12.dll / dxgi.dll 等显卡相关系统库。PyInstaller 对 binaries 列表做依赖分析时，
    若构建机（GitHub 的 Windows runner 没有显卡）解析不到依赖，可能把整个文件丢掉——torchvision 的
    _C.pyd 曾因 nvcuda.dll 这样被静默丢弃。走 datas 只拷贝、不分析，必定进包；目标目录与轮子内
    相同（onnxruntime/capi），onnxruntime 从自己目录加载它。轮子里没有就直接报错，避免打出没有
    DirectML、只能用 CPU 的包。

    DirectML.dll depends on GPU-related system DLLs. PyInstaller may drop a binary whose dependencies it
    cannot resolve on the GPU-less CI runner (torchvision's _C.pyd was silently dropped this way), so it is
    copied as data into the same onnxruntime/capi folder it is loaded from. A missing DLL fails the build.
    """
    import onnxruntime  # noqa: PLC0415
    capi = os.path.join(os.path.dirname(onnxruntime.__file__), 'capi')
    found = _glob.glob(os.path.join(capi, 'DirectML.dll'))
    if not found:
        raise SystemExit('DirectML.dll not found in %s: install onnxruntime-directml, not onnxruntime' % capi)
    return [(path, os.path.join('onnxruntime', 'capi')) for path in found]


# 动态收集数据文件
imageio_datas = collect_data_files('imageio')
rawpy_datas = collect_data_files('rawpy')
pillow_heif_datas = collect_data_files('pillow_heif')

# 组合所有数据文件
all_datas = [
    # AI 模型文件见下方 _manifest_model_files() / AI models: see _manifest_model_files() below
    # ExifTool 完整打包
    #(os.path.join(base_path, 'exiftools_mac'), 'exiftools_mac'),
    (os.path.join(base_path, 'exiftools_win'), 'exiftools_win'), # Windows ExifTool (Excluded on Mac to speed up signing)
    # 图片资源
    (os.path.join(base_path, 'img'), 'img'),
    # 国际化语言包
    (os.path.join(base_path, 'locales'), 'locales'),
    # macOS 本地化 (应用名称) - 必须放在 Resources 根目录
    (os.path.join(base_path, 'locales', 'en.lproj'), 'en.lproj'),
    (os.path.join(base_path, 'locales', 'zh-Hans.lproj'), 'zh-Hans.lproj'),
    (os.path.join(base_path, 'locales', 'zh-Hant.lproj'), 'zh-Hant.lproj'),
    # 鸟类识别模块数据（鸟种库、地区名录、BirdTrace 类别对照表）；模型权重在 models/ 下
    # Bird-ID data (species DB, region lists, BirdTrace class map); weights live in models/
    (os.path.join(base_path, 'birdid/data'), 'birdid/data'),
    (os.path.join(base_path, 'ioc'), 'ioc'),
    # V4.0.0: Lightroom 插件
    (os.path.join(base_path, 'SuperBirdIDPlugin.lrplugin'), 'SuperBirdIDPlugin.lrplugin'),
]

# 添加动态收集的数据
all_datas.extend(_manifest_model_files())
all_datas.extend(_onnxruntime_directml_dlls())
all_datas.extend(imageio_datas)
all_datas.extend(rawpy_datas)
all_datas.extend(pillow_heif_datas)
# 添加包元数据
all_datas.extend(copy_metadata('imageio'))
all_datas.extend(copy_metadata('rawpy'))
all_datas.extend(copy_metadata('pillow_heif'))
all_datas.extend(copy_metadata('pi_heif'))

# onnxruntime 的其余动态库（onnxruntime_providers_shared.dll 等）正常走 binaries；
# DirectML.dll 已在上面按原样拷贝，这里剔除避免重复。
# The remaining onnxruntime DLLs go through binaries as usual; DirectML.dll is copied above.
onnxruntime_binaries = [
    entry for entry in collect_dynamic_libs('onnxruntime')
    if os.path.basename(entry[0]).lower() != 'directml.dll'
]

a = Analysis(
    ['main.py'],
    pathex=[base_path],
    binaries=onnxruntime_binaries,
    datas=all_datas,
    hiddenimports=[
        # 推理后端 / inference backend
        'onnxruntime',
        'core.onnx_runtime',
        'core.yolo_onnx',
        'topiq_paths',
        # 运行环境自检（initialization_manager._verify_packaged_runtime_stdlib_imports）要求的标准库；
        # 原先随 torch 间接打入，去掉 torch 后须显式列出，否则「导入=False」。
        # Stdlib modules the runtime self-check requires; torch used to pull them in indirectly.
        'html.parser',
        '_markupbase',
        'logging.config',
        'logging.handlers',
        'PIL',
        'cv2',
        'numpy',
        'yaml',
        'matplotlib',
        'matplotlib.pyplot',
        'matplotlib.backends.backend_agg',
        'PySide6',
        'PySide6.QtCore',
        'PySide6.QtGui',
        'PySide6.QtWidgets',
        'imageio',
        'rawpy',
        'imagehash',
        'pywt',
        'pillow_heif',   # HEIF/HIF 支持
        'pi_heif',     # CUDA 版本可能需要这个 HEIF/HIF 支持
        'core',
        'core.burst_detector',
        'core.config_manager',
        'core.exposure_detector',
        'core.file_manager',
        'core.flight_detector',
        'core.focus_point_detector',
        'core.keypoint_detector',
        'core.photo_processor',
        'core.rating_engine',
        'core.stats_formatter',
        'multiprocessing',
        'multiprocessing.spawn',
        # V3.9.5: 更新检测模块
        'tools.update_checker',
        'packaging',
        'packaging.version',
        # V4.0.0: 鸟类识别模块
        'birdid',
        'birdid.bird_identifier',
        'birdid.geo_filter',       # 地理过滤：bird_identifier 顶层导入，其余调用点为函数内延迟导入
        'birdid.region_locator',   # GPS 区域定位：bird_identifier 函数内延迟导入，PyInstaller 静态分析看不到
        'birdid.region_geometry',  # 区域定位的几何工具，由 region_locator 导入
        'tools.country_names',     # 国家显示名：仅被 region_data / birdid_server 函数内导入
        'birdid_server',
        'server_manager',  # V4.0.0: 服务器管理模块
        'flask',
        'flask.json',
        'cryptography',
        'cryptography.fernet',
        'app_user_stat',
        'app_user_stat.telemetry',
        # CLI 入口（供外部调用 `SuperPicky --cli`）/ CLI entrypoint for external callers
        'superpicky_cli',
        'tools.cli_processor',
        'tools.cli_settings',
        'tools.jsonl_events',
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=['pyi_rth_cv2.py'] if os.path.exists('pyi_rth_cv2.py') else [],
    excludes=[
        'PyQt5', 'PyQt6', 'tkinter',
        # SuperPicky 5 起 Windows 也不带 torch 栈（推理走 onnxruntime-directml）：代码里残留的
        # 旧路径都是守卫过的懒导入，构建机上即使装着也不能打进包。
        # No torch stack on Windows since SuperPicky 5 (inference runs on onnxruntime-directml);
        # leftover legacy paths are guarded lazy imports and must not be bundled.
        'torch', 'torchvision', 'torchaudio', 'timm', 'ultralytics', 'safetensors',
        # 一键训练工具（内部）绝不进用户版 / Internal training tool never ships.
        'tools.train',
    ],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

# Windows 使用高精度 icon.ico（由 img/icon.png 生成），macOS 使用 .icns
_icon_ico = os.path.join(base_path, 'img', 'icon.ico')
_icon_icns = os.path.join(base_path, 'img', 'SuperPicky-V0.02.icns')
_exe_icon = _icon_ico if (sys.platform == 'win32' and os.path.exists(_icon_ico)) else (_icon_icns if os.path.exists(_icon_icns) else None)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='SuperPicky',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    # UPX 保持关闭：GPU 相关二进制（DirectML / onnxruntime）被压缩后可能加载失败。
    # Keep UPX off: GPU-related binaries (DirectML / onnxruntime) may fail to load when compressed.
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=_exe_icon,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name='SuperPicky',
)

# macOS .app bundle
app = BUNDLE(
    coll,
    name='SuperPicky.app',
    icon=_icon_icns if os.path.exists(_icon_icns) else None,
    bundle_identifier='com.jamesphotography.superpicky',
    info_plist={
        'CFBundleName': 'SuperPicky',
        'CFBundleDisplayName': 'SuperPicky',
        'CFBundleVersion': APP_VERSION,
        'CFBundleShortVersionString': APP_VERSION,
        'NSHighResolutionCapable': True,
        'NSAppleEventsUsageDescription': '慧眼选鸟需要发送 AppleEvents 与其他应用通信。',
        'NSAppleScriptEnabled': False,
    },
)
