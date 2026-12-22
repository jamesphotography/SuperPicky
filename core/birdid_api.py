# -*- coding: utf-8 -*-
"""
Lightroom 插件识鸟接口（POST /recognize）的公共逻辑，不依赖 Flask。

5.0 由外壳监听 127.0.0.1:5156，经常驻引擎的 `recognize` 指令调用这里；源码运行的
birdid_server.py 也用同一份。请求与返回格式自 4.x 起不变，已装好的插件无需更新。

Shared logic of the Lightroom plug-in's bird-ID endpoint (POST /recognize), free of Flask.
In 5.0 the shell listens on 127.0.0.1:5156 and calls this through the resident engine's
`recognize` command; birdid_server.py (source runs) uses the same code. The format is
unchanged since 4.x, so plug-ins already installed keep working.
"""
import base64
import os
import tempfile
from io import BytesIO
from typing import Any, Dict, Optional, Tuple

from PIL import Image

from tools.i18n import t
from tools.pinyin_names import pinyin_for


def get_gui_settings():
    """
    读取识鸟的地理过滤设置 / Read the bird-ID geo-filter settings.

    直接读 advanced_config（设置中心的单一事实源）。旧实现从已废弃的
    birdid_dock_settings.json 读、且用中文显示名反查国家代码，与设置中心
    形成两套平行状态；migrate_birdid_dock_settings 迁移后那个文件不再被
    任何人读写，服务端拿到的实际是过期数据。

    Reads advanced_config directly (the Settings Center's single source of
    truth). The previous implementation read the deprecated
    birdid_dock_settings.json and reverse-looked-up country codes from Chinese
    display names, forming a parallel state store; after
    migrate_birdid_dock_settings ran, that file was no longer read or written by
    anyone, so the server was acting on stale data.

    返回 / Returns:
        dict: 含 use_geo_filter / country_code / region_code 三键 /
            Dict with use_geo_filter / country_code / region_code.
    """
    try:
        from advanced_config import get_advanced_config

        cfg = get_advanced_config()
        return {
            'use_geo_filter': cfg.birdid_use_geo_filter,
            'country_code': cfg.birdid_country_code,
            'region_code': cfg.birdid_region_code,
        }
    except Exception as e:
        print(t("server.read_gui_settings_failed", error=e))
        return {'use_geo_filter': True, 'country_code': None, 'region_code': None}


def get_gui_language():
    """
    获取 GUI 界面的语言设置
    
    V4.0.5: 修复 - 复用 AdvancedConfig 的平台感知路径
    之前硬编码 ~/Documents/SuperPicky_Data/ 路径不存在，导致永远返回 None
    
    Returns:
        'zh_CN' 或 'en_US' 或 None (默认自动)
    """
    try:
        from advanced_config import get_advanced_config
        config = get_advanced_config()
        return config.language
    except Exception:
        pass
    
    return None


def update_gui_settings_from_gps(country_code: str, subnational_code: Optional[str] = None) -> None:
    """
    把 GPS 定位到的国家/省州同步到设置中心 / Sync the GPS-located region to settings.

    国家与省州由 identify_bird 用 ebird_regions.db 边界离线定位，放在 gps_info 里，
    此处不再重复判定。省州只对中澳美加存在，其他国家传 None。

    The country and subnational unit were located offline by identify_bird from
    the ebird_regions.db boundaries and carried in gps_info; no second lookup.

    参数 / Parameters:
        country_code (str): eBird 国家代码 / eBird country code.
        subnational_code (Optional[str]): eBird 省州代码 / eBird subnational code.

    异常 / Exceptions:
        不抛出异常；失败仅打印日志 / Never raises; failures are logged only.
    """
    if not country_code:
        return
    try:
        from advanced_config import get_advanced_config
        from birdid.geo_filter import get_geo_filter
        from tools.country_names import country_display_names

        cfg = get_advanced_config()
        english = str(cfg.language or "").startswith("en")
        geo = get_geo_filter()
        if geo is not None:
            country_display = geo.display_name(country_code, english)
            region_display = geo.display_name(subnational_code, english) if subnational_code else ""
        else:
            en_name, zh_name = country_display_names(country_code)
            from tools.zh_convert import zh_text
            country_display = en_name if english else zh_text(zh_name)
            region_display = subnational_code or ""
        cfg.set_birdid_region(
            cfg.birdid_use_geo_filter,
            country_code,
            country_display,
            subnational_code,
            region_display,
        )
        print(t("server.sync_gps_success", country=country_display, region=region_display))
    except Exception as e:
        print(t("server.sync_gps_failed", error=e))


def geo_filter_warning(geo_info: Optional[dict]) -> Optional[str]:
    """
    识别结果需要附带的地理过滤告警 / Geo filter warning to attach to a result.

    未过滤一定告警；带省州名录的国家（地区库决定，目前中澳美加）的照片只落到国家级，
    说明省州层没用上（没有可用省州或候选里没有相近种），也告警；其他国家的国家级本就是
    最细层级，不告警。

    Unfiltered always warns; a photo from a country with subnational lists (decided
    by the region DB, currently CN/AU/US/CA) landing on the country tier means the
    subnational tier was not used, so it warns too; for other countries the country
    tier is already the finest level.

    参数 / Parameters:
        geo_info (Optional[dict]): identify_bird 返回的 geo_info / geo_info from identify_bird.

    返回 / Returns:
        Optional[str]: 告警文本或 None / Warning text or None.
    """
    from birdid.geo_filter import TIER_COUNTRY, TIER_NONE, describe_tier, get_geo_filter

    info = geo_info or {}
    tier = info.get("tier", TIER_NONE)
    if tier == TIER_NONE:
        return describe_tier(info)
    if tier == TIER_COUNTRY:
        geo = get_geo_filter()
        if geo is not None and geo.has_subnationals(info.get("region_code")):
            return describe_tier(info)
    return None


def recognize(
    data: Optional[Dict[str, Any]],
    *,
    lang: Optional[str] = None,
    sync_region: bool = True,
) -> Tuple[Dict[str, Any], int]:
    """
    识别一张照片里的鸟 / Identify the bird in one photo.

    参数 / Parameters:
        data (Optional[Dict[str, Any]]): 请求体 / Request body.
        lang (Optional[str]): 鸟名语言；None 用设置里的界面语言 /
            Language of display_name; None uses the saved UI language.
        sync_region (bool): 是否把照片 GPS 定位到的地区存进设置 /
            Whether to save the region located from the photo's GPS.

    返回 / Returns:
        Tuple[Dict[str, Any], int]: 返回内容与 HTTP 状态码 / Response body and HTTP status.

    请求体 (JSON):
    {
        "image_path": "/path/to/image.jpg",  // 图片路径（二选一）
        "image_base64": "base64_encoded_image",  // Base64编码的图片（二选一）
        "use_yolo": true,  // 是否使用YOLO裁剪（可选，默认true）
        "use_gps": true,  // 是否使用GPS过滤（可选，默认true）
        "top_k": 3  // 返回前K个结果（可选，默认3）
    }

    all_results 返回智能筛选前的核心候选，results 保留原有筛选。
    all_results exposes core candidates before smart filtering; results is unchanged.

    返回 (JSON):
    {
        "success": true,
        "results": [
            {
                "rank": 1,
                "cn_name": "白头鹎",
                "pinyin_name": "bái tóu bēi",
                "en_name": "Light-vented Bulbul",
                "scientific_name": "Pycnonotus sinensis",
                "gbif_rarity_100": 12.5,
                "iucn_category": "LC",
                "confidence": 95.5,
                "ebird_match": true
            },
            ...
        ],
        "gps_info": {
            "latitude": 39.123,
            "longitude": 116.456,
            "info": "GPS: 39.123, 116.456"
        }
    }
    """
    temp_file = None
    try:
        if not data:
            print(f"[API] ❌ {t('server.invalid_request')}")
            return {'success': False, 'error': t("server.invalid_request")}, 400

        # 获取图片
        image = None
        image_path = data.get('image_path')
        image_base64 = data.get('image_base64')

        # 常驻 exiftool 按行读参数，路径里的换行会变成额外参数，在用到路径之前就拒绝
        # The resident exiftool reads one argument per line: a line break in the path would
        # become extra arguments, so refuse it before the path is used anywhere.
        if image_path and (not isinstance(image_path, str) or any(c in image_path for c in "\n\r\0")):
            return {'success': False, 'error': t("server.invalid_request")}, 400

        # 日志：显示请求信息
        if image_path:
            print(t("server.log_request_file", file=os.path.basename(image_path)))
        elif image_base64:
            print(t("server.log_request_base64"))

        if image_path:
            # 从文件路径加载
            if not os.path.exists(image_path):
                print(t("server.file_not_found", path=image_path))
                return {'success': False, 'error': t("server.file_not_found", path=image_path)}, 404
        elif image_base64:
            # 从 Base64 解码
            try:
                image_data = base64.b64decode(image_base64)
                image = Image.open(BytesIO(image_data))

                # 创建临时文件用于 EXIF 读取
                temp_file = tempfile.NamedTemporaryFile(delete=False, suffix='.jpg')
                # 先关句柄：Windows 不能删除仍打开的文件，否则临时图每次请求都残留在 Temp 里
                # Close the handle first: Windows cannot delete an open file, so the temp image leaked per request
                temp_file.close()
                image.save(temp_file.name, 'JPEG')
                image_path = temp_file.name
            except Exception as e:
                return {'success': False, 'error': t("server.base64_decode_failed", error=e)}, 400
        else:
            return {'success': False, 'error': t("server.missing_params")}, 400

        # 获取参数
        use_yolo = data.get('use_yolo', True)
        use_gps = data.get('use_gps', True)
        top_k = data.get('top_k', 3)

        # 读取 GUI 设置的国家/地区过滤
        gui_settings = get_gui_settings()
        country_code = data.get('country_code', gui_settings['country_code'])
        region_code = data.get('region_code', gui_settings['region_code'])
        use_geo_filter = data.get('use_geo_filter', gui_settings['use_geo_filter'])

        # 日志：显示识别参数
        print(t("server.log_params"))
        print(t("server.log_yolo", value=t("server.yes") if use_yolo else t("server.no")))
        print(t("server.log_gps", value=t("server.yes") if use_gps else t("server.no")))
        print(t("server.log_ebird", value=t("server.yes") if use_geo_filter else t("server.no")))
        print(t("server.log_location", country=country_code or 'N/A', region=region_code or 'N/A'))

        # 执行识别（懒加载：首次请求会在此处完成模型栈导入）
        # Run recognition (lazy: the first request finishes the model-stack import here)
        from advanced_config import get_advanced_config
        from birdid.bird_identifier import identify_bird
        result = identify_bird(
            image_path,
            use_yolo=use_yolo,
            use_gps=use_gps,
            top_k=top_k,
            country_code=country_code,
            region_code=region_code,
            use_geo_filter=use_geo_filter,
            name_format=get_advanced_config().name_format,
        )

        # 日志：显示识别结果
        if result.get('success'):
            results = result.get('results', [])
            if results:
                top_result = results[0]
                print(t("server.log_success", name=top_result.get('cn_name', '?'), conf=top_result.get('confidence', 0)))
            else:
                print(t("server.log_no_result"))
        else:
            print(t("server.log_fail", error=result.get('error', 'Unknown')))

        if not result['success']:
            return {
                'success': False,
                'error': result.get('error', t("server.identify_failed_default"))
            }, 500

        # 格式化结果（兼容 Lightroom 插件格式）
        formatted_results = []

        # 获取语言设置，决定 display_name 使用中文还是英文
        # 未设置语言时按简体中文；繁体 TW 时 display_name 用台湾鸟名（此前只认 zh_CN，
        # 繁体会被当成英文）。cn_name 字段保持简体原值。
        # Unset → Simplified; zh_TW gets the Taiwan name in display_name
        # (previously only zh_CN counted as Chinese). cn_name stays Simplified.
        from tools.zh_convert import species_display
        gui_language = lang or get_gui_language() or 'zh_CN'

        # 拼音随 API 数据返回，不受界面语言限制；查不到时为空串。
        # Return pinyin regardless of UI language; use an empty string on a miss.
        for i, r in enumerate(result.get('results', []), 1):
            cn_name = r.get('cn_name', '')
            en_name = r.get('en_name', '')
            # 根据语言设置选择 display_name
            display_name = species_display(cn_name, en_name, gui_language)

            formatted_results.append(
                {
                    "rank": i,
                    "cn_name": cn_name,
                    "pinyin_name": pinyin_for(cn_name),
                    "en_name": en_name,
                    "display_name": display_name,  # 根据语言设置自动选择
                    "scientific_name": r.get("scientific_name", ""),
                    # 原样透传，保留 0 分；缺失值由 JSON 序列化为 null。
                    # Pass through unchanged, preserving zero; missing values become null.
                    "gbif_rarity_100": r.get("gbif_rarity_100"),
                    "iucn_category": r.get("iucn_category"),
                    "confidence": float(r.get("confidence", 0)),
                    "ebird_match": r.get("ebird_match", False),
                    "description": r.get("description", ""),
                }
            )

        # 保留核心返回的全部候选；旧 results 继续使用原来的智能筛选。
        # Preserve every core candidate; keep legacy smart filtering for results.
        all_results = list(formatted_results)

        # 智能候选筛选：根据置信度差距决定返回多少个候选
        if len(formatted_results) >= 2:
            top_confidence = formatted_results[0]['confidence']

            # 计算与第一名的相对差距（百分比）
            # 如果第1名 = 50%, 第2名 = 40%, 相对差距 = (50-40)/50 = 20%
            smart_results = [formatted_results[0]]  # 总是包含第1名

            for r in formatted_results[1:]:
                if top_confidence > 0:
                    relative_gap = (top_confidence - r['confidence']) / top_confidence * 100
                    # 如果相对差距 <= 50%，认为是"接近的候选"
                    if relative_gap <= 50:
                        smart_results.append(r)
                    else:
                        break  # 后面的差距只会更大，停止添加

            # 日志：显示筛选结果
            if len(smart_results) == 1:
                print(t("server.log_smart_filter_1", conf=top_confidence))
            else:
                print(t("server.log_smart_filter_n", count=len(smart_results)))

            formatted_results = smart_results

        # 如果没有结果，返回详细的错误信息
        if not formatted_results:
            geo_info = result.get('geo_info')
            if geo_info and geo_info.get('enabled'):
                region = geo_info.get('region_code') or 'Unknown'
                species_count = geo_info.get('species_count') or 0
                error_msg = t("server.ebird_filter_error", region=region, species_count=species_count)
                print(f"[API] ⚠️  {error_msg}")
                return {
                    'success': False,
                    'error': error_msg,
                    'geo_info': geo_info
                }, 200
            else:
                return {
                    'success': False,
                    'error': t("server.identify_no_bird")
                }, 200

        response = {
            'success': True,
            'results': formatted_results,
            'all_results': all_results,
            'yolo_info': result.get('yolo_info'),
            'gps_info': result.get('gps_info'),
            'geo_info': result.get('geo_info')
        }

        # 过滤降级警告：未过滤，或中澳美加照片只用上国家级
        # Degradation warning: unfiltered, or a CN/AU/US/CA photo only reached the country tier
        warning = geo_filter_warning(result.get('geo_info'))
        if warning:
            response['warning'] = warning

        # 同步 GPS 定位到的国家/省州到设置中心（identify_bird 已离线定位，此处不重复判定）
        # Sync the GPS-located country/subnational to settings (already located by identify_bird)
        gps_info = result.get('gps_info')
        if sync_region and gps_info and gps_info.get('country_code'):
            update_gui_settings_from_gps(gps_info['country_code'], gps_info.get('subnational_code'))

        return response, 200

    except Exception as e:
        return {
            'success': False,
            'error': str(e),
        }, 500
    finally:
        # 清理临时文件（识别出错时也清理）/ Remove the temp image, also when identification raised
        if temp_file is not None:
            try:
                os.unlink(temp_file.name)
            except OSError:
                pass
