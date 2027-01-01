import os
import sqlite3
import subprocess
import sys
import threading
import rawpy
import imageio
from .utils import log_message
from .exiftool_manager import get_exiftool_manager
import glob
import shutil
from typing import Iterator, List

from .file_utils import ensure_hidden_directory, clear_readonly_attribute


_EXIFTOOL_CLI_INFO = None
_EXIFTOOL_CLI_INFO_LOCK = threading.Lock()


def _get_exiftool_cli_info():
    global _EXIFTOOL_CLI_INFO
    if _EXIFTOOL_CLI_INFO is None:
        with _EXIFTOOL_CLI_INFO_LOCK:
            if _EXIFTOOL_CLI_INFO is None:
                manager = get_exiftool_manager()
                exiftool_path = manager.exiftool_path
                exiftool_cwd = os.path.dirname(os.path.abspath(exiftool_path))
                creationflags = subprocess.CREATE_NO_WINDOW if sys.platform.startswith('win') else 0
                _EXIFTOOL_CLI_INFO = (exiftool_path, exiftool_cwd, creationflags)
    return _EXIFTOOL_CLI_INFO


def _extract_binary_via_exiftool_cli(raw_file_path, tag):
    exiftool_path, exiftool_cwd, creationflags = _get_exiftool_cli_info()
    result = subprocess.run(
        [exiftool_path, '-b', tag, raw_file_path],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=False,
        cwd=exiftool_cwd,
        creationflags=creationflags,
        check=False,
        # 单文件提取内嵌预览；超时由调用方的 per-tag try 接住并换下一个标签
        timeout=30
    )
    if result.returncode != 0:
        stderr_text = result.stderr.decode('utf-8', errors='replace').strip()
        raise RuntimeError(stderr_text or f"ExifTool exited with code {result.returncode}")
    return result.stdout

def raw_to_jpeg(raw_file_path):
    filename = os.path.basename(raw_file_path)
    file_prefix, file_ext = os.path.splitext(filename)
    directory_path = os.path.dirname(raw_file_path)

    # 在初步生成预览图前先移除原文件只读属性，避免后续元数据写入或移动阶段失败
    clear_readonly_attribute(raw_file_path)
    
    # V4.1.0: 使用 .superpicky/cache 目录存储临时 JPEG
    superpicky_dir = os.path.join(directory_path, ".superpicky")
    cache_dir = os.path.join(superpicky_dir, "cache", "temp_preview")
    
    # 确保目录存在并隐藏
    ensure_hidden_directory(superpicky_dir)
    ensure_hidden_directory(cache_dir)
    
    # 文件名不带 tmp_ 前缀，直接使用原名前缀
    jpg_file_path = os.path.join(cache_dir, f"{file_prefix}.jpg")
    
    if os.path.exists(jpg_file_path) and os.path.getsize(jpg_file_path) >= 128 * 1024:
        return jpg_file_path  # 返回完整路径（缓存命中且 ≥128KB，无需重新生成）
        
    if not os.path.exists(raw_file_path):
        log_message(f"ERROR, file [{filename}] cannot be found in RAW form", directory_path)
        return None

    # HEIF/HIF 格式（rawpy 不支持）：用 pillow-heif 解码全分辨率图
    heif_exts = {'.hif', '.heif', '.heic'}
    if file_ext.lower() in heif_exts:
        return _raw_to_jpeg_via_heif(raw_file_path, jpg_file_path, directory_path)

    try:
        with rawpy.imread(raw_file_path) as raw:
            thumbnail = raw.extract_thumb()
            if thumbnail is None:
                log_message(f"DEBUG: rawpy extract_thumb is None for {filename}", directory_path)
                return None
            if thumbnail.format == rawpy.ThumbFormat.JPEG:
                with open(jpg_file_path, 'wb') as f:
                    f.write(thumbnail.data)
            elif thumbnail.format == rawpy.ThumbFormat.BITMAP:
                imageio.imsave(jpg_file_path, thumbnail.data)
                # 成功转换——已由 photo_processor 的批量日志统计，无需逐文件记录
            return jpg_file_path
    except rawpy._rawpy.LibRawFileUnsupportedError:
        # LibRaw 不支持的格式（如 Sony A7M5 的已压缩 ARW）
        log_message(f"DEBUG: rawpy unsupported format for {filename}, falling back to ExifTool", directory_path)
        return _raw_to_jpeg_via_exiftool(raw_file_path, jpg_file_path, directory_path)
    except Exception as e:
        log_message(f"Error occurred while converting the RAW file:{raw_file_path}, Error: {e}", directory_path)
        # 即使是普通异常，也尝试走一次 ExifTool 回退（增加容错）
        return _raw_to_jpeg_via_exiftool(raw_file_path, jpg_file_path, directory_path)


def _raw_to_jpeg_via_heif(raw_file_path, jpg_file_path, directory_path):
    """使用 pillow-heif 解码 HEIF/HIF 文件并保存为 JPEG。"""
    try:
        import pillow_heif
        from PIL import Image as _Image
        heif_file = pillow_heif.read_heif(raw_file_path)
        img = _Image.frombytes(heif_file.mode, heif_file.size, heif_file.data, "raw").convert("RGB")
        img.save(jpg_file_path, "JPEG", quality=92)
        log_message(f"[HEIF] pillow-heif 解码成功: {img.size[0]}x{img.size[1]}", directory_path)
        return jpg_file_path
    except ImportError:
        log_message("pillow-heif 未安装，回退到 ExifTool", directory_path)
        return _raw_to_jpeg_via_exiftool(raw_file_path, jpg_file_path, directory_path)
    except Exception as e:
        log_message(f"HEIF 解码失败 ({os.path.basename(raw_file_path)}): {e}", directory_path)
        return _raw_to_jpeg_via_exiftool(raw_file_path, jpg_file_path, directory_path)


def _raw_to_jpeg_via_exiftool(raw_file_path, jpg_file_path, directory_path):
    """
    使用 ExifTool 从 RAW 提取内嵌 JPEG (V4.2.1: 使用统一的 ExifToolManager)
    用于 LibRaw 不支持的格式（如 Sony A7M5 的已压缩 ARW）。
    """
    # Use standalone CLI calls here because binary extraction through the
    # persistent ExifToolManager path is significantly slower for A7M5 compressed ARWs.
    
    # 按优先级尝试提取不同的内嵌图
    for tag in ["-JpgFromRaw", "-PreviewImage", "-ThumbnailImage"]:
        try:
            # 使用常驻进程提取二进制
            stdout_bytes = _extract_binary_via_exiftool_cli(raw_file_path, tag)
            
            if stdout_bytes and len(stdout_bytes) > 1000:
                with open(jpg_file_path, "wb") as f:
                    f.write(stdout_bytes)
                log_message(f"ExifTool {tag} fallback OK: {os.path.basename(raw_file_path)}", directory_path)
                return jpg_file_path
        except Exception as e:
            log_message(f"ExifTool {tag} fallback failed for {os.path.basename(raw_file_path)}: {e}", directory_path)
            continue

    # 所有方法均失败——记录友好信息（跟随界面语言），不 raise，返回 None 由调用方跳过这张。
    # 典型场景：Topaz 等软件导出的线性 DNG 没有内嵌预览（#125）。
    # All methods failed: log a UI-language message and return None so the
    # caller skips this file. Typical case: linear DNGs from Topaz (#125).
    from .i18n import get_i18n
    log_message(
        get_i18n().t("logs.raw_no_preview_skipped", name=os.path.basename(raw_file_path)),
        directory_path
    )
    return None

def reset(directory, log_callback=None, i18n=None, locked_stems=None):
    """
    重置工作目录：
    1. 清理临时文件和日志
    2. 重置所有照片的EXIF元数据（Rating、Pick、Label）；对 locked_stems 中的照片保留人工确认的鸟种标题/关键词

    Args:
        directory: 工作目录
        log_callback: 日志回调函数（可选，用于UI显示）
        i18n: I18n instance for internationalization (optional)
        locked_stems: 人工确认锁定鸟种的小写 stem 集合（可选）
    """
    from core.species_locks import normalize_stem
    locked_set = {normalize_stem(s) for s in (locked_stems or ())}
    # 没传 i18n 时取当前界面语言（命令行的高级重置就没传）；此前退回写死的中文，
    # 英文环境下也输出中文 / Fall back to the UI language instead of hard-coded Chinese
    if i18n is None:
        from tools.i18n import get_i18n
        i18n = get_i18n()

    def log(msg):
        """统一日志输出"""
        if log_callback:
            log_callback(msg)
        else:
            print(msg)

    if not os.path.exists(directory):
        log(i18n.t("errors.dir_not_exist", directory=directory))
        return False

    log(i18n.t("logs.reset_start"))
    log(i18n.t("logs.reset_dir", directory=directory))

    # 1. 清理临时文件、日志和Crop图片
    log("\n" + i18n.t("logs.clean_tmp"))

    # 1.1 清理 _tmp 目录（包含所有临时文件、日志、crop图片等）
    tmp_dir = os.path.join(directory, ".superpicky")
    if os.path.exists(tmp_dir) and os.path.isdir(tmp_dir):
        try:
            # 先逐文件清空（含 ExFAT 上的 ._* 资源分叉文件），再删目录
            import stat
            for dirpath, dirnames, filenames in os.walk(tmp_dir, topdown=False):
                for fname in filenames:
                    fpath = os.path.join(dirpath, fname)
                    try:
                        os.remove(fpath)
                    except Exception:
                        try:
                            os.chmod(fpath, stat.S_IWRITE | stat.S_IREAD)
                            os.remove(fpath)
                        except Exception:
                            pass
                for dname in dirnames:
                    dpath = os.path.join(dirpath, dname)
                    try:
                        os.rmdir(dpath)
                    except Exception:
                        pass
            shutil.rmtree(tmp_dir, ignore_errors=True)
            log(i18n.t("logs.tmp_deleted"))
        except Exception as e:
            log(i18n.t("logs.tmp_delete_failed", error=str(e)))
            # 尝试使用系统命令强制删除（macOS/Linux）
            try:
                import subprocess
                if os.name == 'nt':
                     subprocess.run(['cmd', '/c', 'rd', '/s', '/q', tmp_dir],
                                    check=True, timeout=120)
                else:
                    subprocess.run(['rm', '-rf', tmp_dir], check=True, timeout=120)
                log(i18n.t("logs.tmp_force_delete"))
            except Exception as e2:
                log(i18n.t("logs.tmp_force_failed", error=str(e2)))

    # 1.2 清理旧版本的日志和CSV文件（如果存在于根目录）
    files_to_clean = [".report.csv", ".report.db", ".process_log.txt", "superpicky.log"]
    for name in files_to_clean:
        path = os.path.join(directory, name)
        if os.path.exists(path) and os.path.isfile(path):
            try:
                os.remove(path)
                log(i18n.t("logs.file_deleted", name=name))
            except Exception as e:
                log(i18n.t("logs.delete_failed", filename=name, error=e))

    # 1.3 清理临时JPEG文件（tmp_*.jpg，如果有遗留在根目录的）
    tmp_jpg_pattern = os.path.join(directory, "tmp_*.jpg")
    tmp_jpg_files = glob.glob(tmp_jpg_pattern)
    tmp_jpg_files = [f for f in tmp_jpg_files if not os.path.basename(f).startswith('.')]
    if tmp_jpg_files:
        log(i18n.t("logs.tmp_jpeg_found", count=len(tmp_jpg_files)))
        deleted_tmp = 0
        for tmp_file in tmp_jpg_files:
            try:
                os.remove(tmp_file)
                deleted_tmp += 1
            except Exception as e:
                log(i18n.t("logs.delete_failed", filename=os.path.basename(tmp_file), error=e))
        if deleted_tmp > 0:
            log(i18n.t("logs.tmp_jpeg_done", count=deleted_tmp))

    # 2. 清理 XMP 边车：只有 SuperPicky 内容的删掉，里面有 Lightroom 修图等内容的保留。
    #    只管这个文件夹，和下面第 3 步一致；用户自己建的子文件夹不动。
    # 2. Sidecars: delete those holding only SuperPicky's fields, keep those with develop
    #    settings and the like. This folder only, as in step 3; the user's subfolders stay.
    log("\n" + i18n.t("logs.delete_xmp"))
    xmp_files = sorted(
        entry.path for entry in os.scandir(directory)
        if entry.name.lower().endswith('.xmp') and not entry.name.startswith('.')
        and entry.is_file(follow_symlinks=False)
    )
    if xmp_files:
        try:
            done = get_exiftool_manager().reset_sidecars(
                xmp_files, locked=[f for f in xmp_files if normalize_stem(f) in locked_set])
        except Exception as e:
            log(i18n.t("logs.exif_reset_failed", error=str(e)))
            return False
        log(i18n.t("logs.xmp_deleted", count=done['deleted']))
        if done['kept']:
            log(i18n.t("logs.xmp_kept", count=done['kept']))
        if done['failed']:
            log(i18n.t("logs.xmp_reset_failed", count=done['failed']))
    else:
        log(i18n.t("logs.xmp_not_found"))

    # 3. 重置所有图片文件的EXIF元数据
    log("\n" + i18n.t("logs.reset_exif"))

    # 支持的图片格式
    image_extensions = ['*.NEF', '*.nef', '*.CR2', '*.cr2', '*.ARW', '*.arw',
                       '*.JPG', '*.jpg', '*.JPEG', '*.jpeg', '*.DNG', '*.dng']

    # 收集所有图片文件（跳过隐藏文件）
    image_files = []
    for ext in image_extensions:
        pattern = os.path.join(directory, ext)
        files = glob.glob(pattern)
        # 过滤掉隐藏文件（以.开头的文件）
        files = [f for f in files if not os.path.basename(f).startswith('.')]
        image_files.extend(files)

    # V3.9.4: 对文件列表执行去重（Windows 下 *.NEF 和 *.nef 匹配结果相同，会导致计数翻倍）
    image_files = sorted(list(set(os.path.abspath(f) for f in image_files)))

    if image_files:
        log(i18n.t("logs.images_found", count=len(image_files)))

        try:
            # 使用批量重置功能（传递log_callback和i18n）；已锁定鸟种的照片保留鸟种 Title/Keywords
            manager = get_exiftool_manager()
            if locked_set:
                normal_files = [f for f in image_files if normalize_stem(f) not in locked_set]
                locked_files = [f for f in image_files if normalize_stem(f) in locked_set]
            else:
                normal_files = image_files
                locked_files = []

            stats = {'success': 0, 'skipped': 0, 'failed': 0}
            if normal_files:
                s1 = manager.batch_reset_metadata(normal_files, log_callback=log_callback, i18n=i18n)
                stats['success'] += s1.get('success', 0)
                stats['skipped'] += s1.get('skipped', 0)
                stats['failed'] += s1.get('failed', 0)
            if locked_files:
                s2 = manager.batch_reset_metadata(
                    locked_files, log_callback=log_callback, i18n=i18n, preserve_species=True
                )
                stats['success'] += s2.get('success', 0)
                stats['skipped'] += s2.get('skipped', 0)
                stats['failed'] += s2.get('failed', 0)
                log(f"🔒 已保留 {len(locked_files)} 张人工确认的鸟种元数据 / Preserved {len(locked_files)} locked species metadata")

            log(i18n.t("logs.batch_complete", success=stats['success'], skipped=stats.get('skipped', 0), failed=stats['failed']))

        except Exception as e:
            log(i18n.t("logs.exif_reset_failed", error=str(e)))
            return False
    else:
        log(i18n.t("logs.no_images"))

    log("\n" + i18n.t("logs.reset_complete"))
    return True


# ============================================================================
# 高级重置 / Advanced reset（无 manifest 时按「SuperPicky 生成目录」识别并摊平）
# Advanced reset: when no manifest exists, recognize SuperPicky-generated folders
# (by name) and recursively flatten their files back to the root, leaving any
# user-created folders untouched so it can never move the wrong thing.
# ============================================================================

# 「其他鸟类」目录名（照片端 logs.folder_other_birds 的三语取值，见 constants）
# "Other Birds" folder labels (logs.folder_other_birds in all languages, see constants).
from constants import OTHER_BIRDS_FOLDER_NAMES as _OTHER_BIRDS_LABELS  # noqa: E402
# 旧版遗留评分目录名 / legacy rating folder names
_LEGACY_RATING_FOLDERS = ("2星_良好_锐度", "2星_良好_美学")

_SUPERPICKY_FOLDER_SET = None  # 缓存：所有「SuperPicky 生成目录名」集合


def _bird_reference_db_path():
    """
    定位鸟种参考库 bird_reference.sqlite（dev + 打包均可）。
    Locate bird_reference.sqlite for both dev and frozen builds.
    """
    try:
        import birdid
        candidate = os.path.join(os.path.dirname(birdid.__file__), "data", "bird_reference.sqlite")
        if os.path.exists(candidate):
            return candidate
    except Exception:
        pass
    # 兜底：相对项目根 / fallback relative to project root
    candidate = os.path.join(os.path.dirname(os.path.dirname(__file__)),
                             "birdid", "data", "bird_reference.sqlite")
    return candidate if os.path.exists(candidate) else None


def _build_superpicky_folder_set():
    """
    构建「SuperPicky 生成目录名」匹配集：
        鸟名(简体 chinese_simplified + 台湾 chinese_traditional + 英文 english_name[空格→下划线])
        ∪ 评分目录名(简体/繁体 TW/英文三套 ALL_RATING_FOLDER_NAMES + legacy)
        ∪ 其他鸟类(三语)
    burst_ 前缀单独判断（不入集合）。结果缓存。

    Build the set of folder names SuperPicky generates, so advanced reset only
    touches those (never user folders).
    """
    global _SUPERPICKY_FOLDER_SET
    if _SUPERPICKY_FOLDER_SET is not None:
        return _SUPERPICKY_FOLDER_SET

    names = set()
    # 评分目录（三语 + legacy）/ rating folders (all languages + legacy)
    try:
        from constants import ALL_RATING_FOLDER_NAMES
        names.update(ALL_RATING_FOLDER_NAMES)
    except Exception:
        pass
    names.update(_LEGACY_RATING_FOLDERS)
    names.update(_OTHER_BIRDS_LABELS)
    # 视频整理的「无鸟」目录（三语）：视频清单丢了也要能摊平复原
    # Video organizer's "no bird" folder (all languages): flatten even without its manifest
    try:
        from constants import NO_BIRD_FOLDER_ALIASES
        names.update(NO_BIRD_FOLDER_ALIASES)
    except Exception:
        pass

    # 鸟名（简体原样 + 台湾鸟名 + 英文空格转下划线，与照片端命名一致）
    # Species names: Simplified, Taiwan (zh_TW UI) and English with underscores.
    db_path = _bird_reference_db_path()
    if db_path:
        try:
            with sqlite3.connect(db_path) as conn:
                cur = conn.cursor()
                cur.execute("SELECT chinese_simplified, chinese_traditional, english_name "
                            "FROM BirdCountInfo")
                for cn, tw, en in cur.fetchall():
                    if cn:
                        names.add(str(cn).strip())
                    if tw:
                        names.add(str(tw).strip())
                    if en:
                        names.add(str(en).strip().replace(" ", "_"))
        except Exception:
            pass

    names.discard("")
    _SUPERPICKY_FOLDER_SET = names
    return names


def _count_subdirs(path: str) -> int:
    """
    数 path 下的子目录总数（递归，含隐藏目录）；path 不存在时为 0。

    参数:
    path (str): 目录路径

    返回:
    int: 子目录数

    Count all subfolders under ``path`` recursively (0 when it is gone).
    """
    if not os.path.isdir(path):
        return 0
    return sum(len(dirs) for _root, dirs, _files in os.walk(path))


def _is_superpicky_folder(name: str) -> bool:
    """目录名是否为 SuperPicky 生成（鸟名/评分/其他鸟类/无鸟/burst_）。"""
    if name.startswith("burst_"):
        return True
    return name in _build_superpicky_folder_set()


def _has_superpicky_children(path: str) -> bool:
    """
    目录的直接子目录里是否有星级目录（三语 + legacy）或 burst_ 目录。

    「先鸟种后星级」布局下 SuperPicky 建的鸟种目录里一定有星级目录，所以按结构就能
    认出它，不依赖鸟名。鸟名会随鸟名库更新改名（如 IOC 15.1 把「澳洲鸨」改成
    「澳洲鹭鸨」），只按当前库的名字认，旧版本建的鸟种目录就被当成用户目录跳过，
    重置时里面的照片不会移回来。

    参数:
    path (str): 顶层目录

    返回:
    bool: 有星级或 burst_ 子目录为 True；读不了时为 False

    Whether the folder's direct sub-folders include a rating folder (any
    language, plus legacy names) or a burst_ folder. A species-first species
    folder always holds rating folders, so it is recognised by structure,
    independent of the name — species names change with name-database
    updates, and an old species folder would otherwise be skipped by reset.
    """
    try:
        from constants import ALL_RATING_FOLDER_NAMES
        rating_names = set(ALL_RATING_FOLDER_NAMES) | set(_LEGACY_RATING_FOLDERS)
    except Exception:
        rating_names = set(_LEGACY_RATING_FOLDERS)
    try:
        with os.scandir(path) as entries:
            for entry in entries:
                if not entry.is_dir(follow_symlinks=False):
                    continue
                if entry.name in rating_names or entry.name.startswith("burst_"):
                    return True
    except OSError:
        return False
    return False


def has_own_cull_record(path: str) -> bool:
    """
    目录自己有没有选片记录（.superpicky/report.db 或归类清单）。

    有记录说明用户单独对它选过片，里面的星级目录属于它自己，重置上级目录时不能当成
    鸟种目录摊平。只有缓存的 .superpicky 不算记录。

    参数:
    path (str): 子目录

    返回:
    bool: 有记录为 True

    Whether the folder carries its own cull record (report.db or manifest): the
    user culled it on its own, so resetting the parent must leave it alone. A
    .superpicky folder holding only cache does not count.
    """
    return (os.path.isfile(os.path.join(path, ".superpicky", "report.db"))
            or os.path.isfile(os.path.join(path, ".superpicky_manifest.json")))


def _is_superpicky_top_folder(path: str, name: str) -> bool:
    """
    顶层目录是否由 SuperPicky 生成：名字认得出（_is_superpicky_folder），或结构认得出
    （_has_superpicky_children，旧鸟名的鸟种目录）。单独选过片的目录
    （has_own_cull_record）不算。

    Whether a top-level folder was made by SuperPicky: a known name, or the
    species-folder structure (rating / burst_ sub-folders) for renamed species.
    A folder culled on its own never counts.
    """
    if has_own_cull_record(path):
        return False
    if _is_superpicky_folder(name):
        return True
    # 名字带数字的是日期之类的文件夹，鸟名里没有数字。它没有选片记录时（例如在 Lightroom 里
    # 移动过）只剩星级子目录，和鸟种目录长得一样；认错了，重置上级就会把整个图库摊平。
    # A name with a digit is a day folder or the like; species names have none. Without a
    # record (e.g. moved in Lightroom) it looks just like a species folder, and resetting
    # the parent would flatten the whole library.
    return not any(c.isdigit() for c in name) and _has_superpicky_children(path)


def unrecorded_cull_dirs(directory: str) -> List[str]:
    """
    没有选片记录时，靠文件夹名认出上次选片整理出的顶层目录。

    比重置本身更谨慎：必须有装着文件的星级目录（顶层，或在鸟种目录里），并且每个会被摊平的目录都叫得
    出名字。只按结构认出的（可能是图库里的一次次拍摄）有一个就整个不算，宁可不提议重置。

    参数:
    directory (str): 用户选中的目录

    返回:
    List[str]: 顶层目录路径；认不准时为空

    Without a cull record, the top-level folders of an earlier cull, told by name. Stricter
    than the reset itself: a rating folder (at the top or inside a species folder)
    must hold files, and every folder that would be flattened needs a known name. One matched by
    structure alone may be a shoot in a library, so then nothing is offered.
    """
    from constants import ALL_RATING_FOLDER_NAMES

    try:
        for entry in os.scandir(directory):
            if (entry.is_dir(follow_symlinks=False) and not entry.name.startswith(".")
                    and not _is_superpicky_folder(entry.name) and _has_superpicky_children(entry.path)):
                return []
    except OSError:
        return []
    dirs = _flatten_top_dirs(directory)
    # 星级目录里要真有文件；空的星级目录说明不了什么 / An empty rating folder proves nothing.
    ratings = set(ALL_RATING_FOLDER_NAMES) | set(_LEGACY_RATING_FOLDERS)
    for top in dirs:
        for src in _iter_flatten_files(top):
            if ratings.intersection(os.path.relpath(os.path.dirname(src), directory).split(os.sep)):
                return dirs
    return []


def is_ignorable_reset_residue(filename: str) -> bool:
    """
    判断 reset 后是否可以忽略/清理的系统元数据文件。

    参数:
    filename (str): 文件名，不需要包含完整路径。

    返回:
    bool: True 表示这是可安全删除的系统元数据残留。

    Determine whether a post-reset file is ignorable OS metadata.

    Parameters:
    filename (str): File name only; a full path is not required.

    Return:
    bool: True when the file is safe-to-remove OS metadata residue.
    """
    lower_name = filename.lower()
    return (
        filename.startswith("._")
        or lower_name in {".ds_store", "thumbs.db", "desktop.ini"}
    )


def cleanup_ignorable_reset_residue(directory: str) -> int:
    """
    递归清理 reset 目录中的系统元数据残留文件。

    参数:
    directory (str): 需要清理的目录路径。

    返回:
    int: 成功删除的残留文件数量。

    Recursively remove ignorable OS metadata residue from a reset directory.

    Parameters:
    directory (str): Directory to clean.

    Return:
    int: Number of residue files successfully removed.
    """
    removed = 0
    if not os.path.isdir(directory):
        return removed

    for root, _dirs, files in os.walk(directory):
        for filename in files:
            if not is_ignorable_reset_residue(filename):
                continue
            path = os.path.join(root, filename)
            try:
                if os.path.islink(path) or os.path.isfile(path):
                    os.remove(path)
                    removed += 1
            except OSError:
                continue
    return removed


def _flatten_top_dirs(directory: str) -> List[str]:
    """
    重置时要摊平的顶层目录（绝对或相对路径随 directory），按名称排序。读不了时为空。

    参数:
    directory (str): 用户选中的根目录

    返回:
    List[str]: SuperPicky 生成的顶层目录

    The top-level SuperPicky folders a reset flattens, sorted by name.
    """
    try:
        entries = sorted(os.listdir(directory))
    except OSError:
        return []
    matched: List[str] = []
    for entry in entries:
        entry_path = os.path.join(directory, entry)
        # 符号链接不跟随：一个名字像评分目录、实际指向外部的链接，会让 os.walk 走进
        # 外部文件夹，把那里的文件搬进照片目录 / never follow a symlinked folder
        if not os.path.isdir(entry_path) or os.path.islink(entry_path):
            continue
        if entry.startswith("."):  # 隐藏 / .superpicky 等内部目录，跳过
            continue
        if _is_superpicky_top_folder(entry_path, entry):
            matched.append(entry_path)
    return matched


def _iter_flatten_files(top_dir: str) -> Iterator[str]:
    """
    top_dir 里重置时要移回根目录的文件（任意深度）：跳过隐藏文件、符号链接和单独选过片的子目录。

    参数:
    top_dir (str): _flatten_top_dirs 返回的目录

    返回:
    Iterator[str]: 文件路径

    The files under top_dir a reset moves back, at any depth; hidden files,
    symlinks and subfolders culled on their own are left out.
    """
    for root, dirs, files in os.walk(top_dir):
        dirs[:] = [d for d in dirs
                   if not os.path.islink(os.path.join(root, d))
                   and not has_own_cull_record(os.path.join(root, d))]
        for fname in files:
            if fname.startswith("."):  # ._* / .DS_Store 等
                continue
            src = os.path.join(root, fname)
            if not os.path.islink(src):  # 只搬真实文件，不搬链接 / real files only
                yield src


def list_flatten_files(directory: str) -> List[str]:
    """
    只读：重置 directory 时会按目录结构移回根目录的全部文件。

    选片前的摘要用它数照片，与 force_flatten_directory 是同一套规则，两边不会不一致。

    参数:
    directory (str): 用户选中的根目录

    返回:
    List[str]: 文件路径

    Read-only: every file a reset of directory would move back by folder
    structure. The pre-run plan counts with it, so both follow one rule.
    """
    return [src for top_dir in _flatten_top_dirs(directory) for src in _iter_flatten_files(top_dir)]


def force_flatten_directory(directory, log_callback=None, i18n=None) -> dict:
    """
    高级重置核心：把「SuperPicky 生成的顶层目录」内的文件递归移回 directory 根。

    仅处理 SuperPicky 生成的顶层目录：名字匹配（鸟名 中+英 / 评分名 中+英 / 其他鸟类 /
    无鸟 / burst_），或结构匹配（直接子目录里有星级或 burst_ 目录——旧版鸟名、已改名的
    鸟种目录靠这条认出），用户自建目录原样不动。单独选过片的子目录（自带 report.db 或
    归类清单）无论在哪一层都不动。同名文件跳过、不覆盖、只移动不删除；移完删除清空的目录。
    隐藏文件 / AppleDouble(._*) / .superpicky 内部目录一律跳过（不污染根目录；
    .superpicky 由随后的 reset() 统一删除）。

    Args:
        directory: 目标目录（用户选中的根目录）
        log_callback: 日志回调
        i18n: I18n 实例

    Returns:
        dict: {'moved': int, 'skipped': int, 'dirs_removed': int, 'folders_matched': int}

    Advanced-reset core: recursively move files out of SuperPicky-generated top-level
    folders back to the root; user folders, and subfolders culled on their own, are
    left untouched. Conflicts are skipped
    (never overwritten); nothing is deleted except now-empty matched folders.
    """
    # 没传 i18n 时取当前界面语言（命令行的高级重置就没传）；此前退回写死的中文，
    # 英文环境下也输出中文 / Fall back to the UI language instead of hard-coded Chinese
    if i18n is None:
        from tools.i18n import get_i18n
        i18n = get_i18n()

    def log(msg):
        if log_callback:
            log_callback(msg)
        else:
            print(msg)

    stats = {"moved": 0, "skipped": 0, "dirs_removed": 0, "folders_matched": 0}
    if not os.path.isdir(directory):
        return stats

    log(i18n.t("logs.adv_flatten_start"))

    matched_dirs = _flatten_top_dirs(directory)
    stats["folders_matched"] = len(matched_dirs)

    for top_dir in matched_dirs:
        # 递归把该匹配目录内的所有文件移回根（任意深度）
        for src in _iter_flatten_files(top_dir):
            fname = os.path.basename(src)
            dst = os.path.join(directory, fname)
            if os.path.exists(dst):
                stats["skipped"] += 1
                log(i18n.t("logs.restore_skipped_exists", filename=fname))
                continue
            try:
                shutil.move(src, dst)
                stats["moved"] += 1
            except Exception as e:
                log(i18n.t("logs.move_failed", filename=fname, error=e))

        # 删除清空的子目录与顶层匹配目录。上面移文件时刻意跳过了 ._* / .DS_Store，
        # 原先「目录里一样东西都没有才删」会被它们挡住——exFAT 盘上每个目录都有
        # ._ 伴生文件，摊平后鸟种目录全都留着。改用 core.folder_cleanup.prune_tree：
        # 只删系统垃圾、孤儿 ._ 与空子目录，任何其它文件都不碰。
        # Prune with core.folder_cleanup: the ._* / .DS_Store files skipped above
        # used to keep every emptied folder alive on exFAT volumes.
        from core.folder_cleanup import prune_tree
        before = _count_subdirs(top_dir)
        try:
            removed_top = prune_tree(top_dir)
        except Exception:
            removed_top = False
        stats["dirs_removed"] += (before + 1) if removed_top else max(before - _count_subdirs(top_dir), 0)

    log(i18n.t("logs.adv_flatten_done",
               moved=stats["moved"], folders=stats["folders_matched"],
               skipped=stats["skipped"]))
    return stats
