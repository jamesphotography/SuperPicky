#!/usr/bin/env python3
"""
SuperPicky BirdID API 服务器
提供 HTTP REST API 供外部程序调用鸟类识别功能
完全兼容 Lightroom 插件 (端口 5156)
"""

__version__ = "1.0.0"

import os
import sys

# 确保模块路径正确
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from tools.i18n import t
from config import config

from flask import Flask, request, jsonify
from flask_cors import CORS

from core.birdid_api import geo_filter_warning, recognize, update_gui_settings_from_gps  # noqa: F401

# 注意：birdid.bird_identifier（torch/YOLO 模型栈）改为懒加载。
# 顶层 import 会让服务器监听被模型栈导入阻塞十几秒以上，导致应用启动后
# Lightroom 插件在这段窗口期内连不上 5156 端口（表现为"没有反应"）。
# 各接口在函数体内按需导入；模型预热由 server_manager 的后台线程完成。
# NOTE: birdid.bird_identifier (the torch/YOLO model stack) is lazily imported.
# A top-level import blocks the server from listening for 10+ seconds, so the
# Lightroom plugin cannot reach port 5156 right after app launch. Each endpoint
# imports on demand; model warm-up happens in server_manager's background thread.

# 创建 Flask 应用
app = Flask(__name__)
CORS(app)  # 允许跨域请求

# 全局配置
DEFAULT_PORT = config.server.PORT
DEFAULT_HOST = config.server.HOST


def ensure_models_loaded():
    """
    确保模型已加载（首次调用会触发重型模型栈导入与权重加载）。

    Ensure models are loaded (first call triggers the heavy model-stack
    import and weight loading).
    """
    from birdid.bird_identifier import (
        get_classifier,
        get_database_manager,
        get_yolo_detector,
        YOLO_AVAILABLE,
    )

    print(t("server.loading_models_cli"))
    get_classifier()
    print(t("server.classifier_loaded"))

    db = get_database_manager()
    if db:
        print(t("server.db_loaded"))

    if YOLO_AVAILABLE:
        detector = get_yolo_detector()
        if detector:
            print(t("server.yolo_loaded_simple"))


@app.route('/health', methods=['GET'])
def health_check():
    """
    健康检查接口。

    不触发重型模型栈导入：服务器一监听就能返回 ok，让 Lightroom 插件
    在模型后台加载期间也能确认服务存在。models_loaded 反映模型栈是否就绪。

    Health check endpoint. It never triggers the heavy model-stack import:
    the server can answer ok as soon as it listens, so the Lightroom plugin
    can confirm the service exists while models are still loading in the
    background. models_loaded reflects whether the model stack is ready.
    """
    bird_identifier = sys.modules.get('birdid.bird_identifier')
    return jsonify({
        'status': 'ok',
        'service': 'SuperPicky BirdID API',
        'version': __version__,
        'models_loaded': bird_identifier is not None,
        'yolo_available': (
            getattr(bird_identifier, 'YOLO_AVAILABLE', None)
            if bird_identifier is not None else None
        ),
    })


@app.route('/recognize', methods=['POST'])
def recognize_bird():
    """
    识别鸟类；请求与返回格式见 core.birdid_api.recognize。

    Identify a bird; see core.birdid_api.recognize for the request and response format.
    """
    # 无 JSON 请求头或内容坏掉时按空请求处理 / A missing or broken JSON body counts as empty
    payload, status = recognize(request.get_json(silent=True))
    return jsonify(payload), status


@app.route('/exif/write-title', methods=['POST'])
def write_exif_title():
    """
    写入鸟种名称到 EXIF Title

    请求体:
    {
        "image_path": "/path/to/image.jpg",
        "bird_name": "白头鹎"
    }
    """
    try:
        data = request.get_json()
        image_path = data.get('image_path')
        bird_name = data.get('bird_name')

        if not image_path or not bird_name:
            return jsonify({'success': False, 'error': t("server.missing_required_params")}), 400

        if not os.path.exists(image_path):
            return jsonify({'success': False, 'error': t("server.file_not_found", path=image_path)}), 404

        from tools.exiftool_manager import get_exiftool_manager
        exiftool_mgr = get_exiftool_manager()
        success = exiftool_mgr.set_metadata(image_path, {'Title': bird_name})

        return jsonify({
            'success': success,
            'message': t("server.write_success", value=bird_name) if success else t("server.write_failed")
        })

    except Exception as e:
        return jsonify({
            'success': False,
            'error': str(e)
        }), 500


@app.route('/exif/write-caption', methods=['POST'])
def write_exif_caption():
    """
    写入鸟种描述到 EXIF Caption

    请求体:
    {
        "image_path": "/path/to/image.jpg",
        "caption": "鸟种描述文本"
    }
    """
    try:
        data = request.get_json()
        image_path = data.get('image_path')
        caption = data.get('caption')

        if not image_path or not caption:
            return jsonify({'success': False, 'error': t("server.missing_required_params")}), 400

        if not os.path.exists(image_path):
            return jsonify({'success': False, 'error': t("server.file_not_found", path=image_path)}), 404

        from tools.exiftool_manager import get_exiftool_manager
        exiftool_mgr = get_exiftool_manager()
        success = exiftool_mgr.set_metadata(image_path, {'Caption-Abstract': caption})

        return jsonify({
            'success': success,
            'message': t("server.write_caption_success") if success else t("server.write_failed")
        })

    except Exception as e:
        return jsonify({
            'success': False,
            'error': str(e)
        }), 500


def main():
    """主入口"""
    import argparse

    parser = argparse.ArgumentParser(description=t("server.server_desc"))
    parser.add_argument('--host', default=DEFAULT_HOST, help=t("server.arg_host", default=DEFAULT_HOST))
    parser.add_argument('--port', type=int, default=DEFAULT_PORT, help=t("server.arg_port", default=DEFAULT_PORT))
    parser.add_argument('--debug', action='store_true', help=t("server.arg_debug"))
    parser.add_argument('--no-preload', action='store_true', help=t("server.arg_no_preload"))

    args = parser.parse_args()

    print("=" * 60)
    print(f"  {t('server.server_desc')} v{__version__}")
    print("=" * 60)
    print(t("server.server_listen", host=args.host, port=args.port))
    print(t("server.server_health", host=args.host, port=args.port))
    print(t("server.server_recognize", host=args.host, port=args.port))
    print("=" * 60)
    print(t("server.server_stop_hint"))
    print("=" * 60)

    # 预加载模型
    if not args.no_preload:
        print(t("server.preload_start"))
        ensure_models_loaded()
        print(t("server.preload_done"))

    # 启动服务器
    app.run(host=args.host, port=args.port, debug=args.debug, threaded=True)


if __name__ == '__main__':
    main()
