"""ATM Flow Simulator - Flask entrypoint."""

from __future__ import annotations

import os
from pathlib import Path

from flask import Flask, jsonify, render_template, request, send_from_directory

from flow_engine import FlowEngine
import screen_renderer
import xml_parser


APP_DIR = Path(__file__).resolve().parent
ATMFONT_DIR = xml_parser.ATMFONT_DIR
FLOW_PATH = xml_parser.FLOW_PATH

app = Flask(
    __name__,
    template_folder=str(APP_DIR / "templates"),
    static_folder=str(APP_DIR / "static"),
)
flow_engine = FlowEngine()


@app.route("/")
def index():
    """ATM Flow Simulator 메인 화면입니다."""
    initial = request.args.get("file") or screen_renderer.get_initial_filename()
    return render_template(
        "index.html",
        app_title="ATM Flow Simulator",
        initial_file=initial,
    )


@app.route("/api/screens")
def api_screens():
    """좌측 메뉴용 XML 파일 목록 API입니다."""
    files = xml_parser.list_xml_files()
    return jsonify({"files": files, "count": len(files)})


@app.route("/api/screen/<path:filename>")
def api_screen(filename: str):
    """XML 하나를 분석하고 렌더링용 JSON으로 반환합니다."""
    try:
        parsed = xml_parser.parse_xml_file(filename)
        view = screen_renderer.build_screen_view(parsed)
        return jsonify(view)
    except FileNotFoundError as error:
        return jsonify({"error": str(error)}), 404
    except Exception as error:
        return jsonify({"error": f"XML 분석 중 오류가 발생했습니다: {error}"}), 500


@app.route("/api/flow/navigate", methods=["POST"])
def api_flow_navigate():
    """버튼 클릭 기반 flow.json 화면 이동 API입니다."""
    payload = request.get_json(silent=True) or {}
    current_screen_id = str(payload.get("current_screen_id", ""))
    return_value = payload.get("return_value")
    action_flag = payload.get("action_flag")
    mode = str(payload.get("mode", "step"))

    result = flow_engine.navigate_screen(
        start_screen_id=current_screen_id,
        return_value=str(return_value) if return_value is not None else None,
        action_flag=str(action_flag) if action_flag is not None else None,
        mode=mode,
    )
    status = 200 if result.get("ok") else 400
    return jsonify(result), status


@app.route("/atmf/<path:resource_path>")
def atmf_resource(resource_path: str):
    """
    ATMFONT 원본 리소스를 브라우저에 제공합니다.

    CSS 내부의 상대 경로 url(...)도 /atmf/css/file.css 기준으로 동작합니다.
    """
    return send_from_directory(ATMFONT_DIR, resource_path)


@app.route("/health")
def health():
    """간단한 상태 확인용 엔드포인트입니다."""
    return jsonify(
        {
            "ok": True,
            "app_dir": str(APP_DIR),
            "data_dir": str(xml_parser.BASE_DIR),
            "atmf_dir_exists": ATMFONT_DIR.exists(),
            "flow_path_exists": FLOW_PATH.exists(),
            "screen_count": len(xml_parser.list_xml_files()),
            "flow_screen_count": len(flow_engine.screens),
        }
    )


def bootstrap() -> None:
    """앱 실행 전 필요한 폴더를 준비합니다."""
    xml_parser.ensure_cache_dir()
    flow_engine.load_flow_json()


bootstrap()


if __name__ == "__main__":
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "5001"))
    debug = os.environ.get("FLASK_DEBUG", "1") == "1"
    app.run(host=host, port=port, debug=debug)
