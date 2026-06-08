"""
ATM XML Viewer v1 - Screen renderer

xml_parser.py가 만든 분석 결과를 Flask 템플릿에서 바로 그릴 수 있는
ViewModel 형태로 정리합니다.

렌더러는 HTML 문자열을 직접 많이 만들지 않고, 요소의 좌표/크기/리소스 URL을
정리합니다. 이렇게 해두면 나중에 React/Vue/Canvas 렌더러로 바꾸더라도
XML 파서 로직을 그대로 재사용할 수 있습니다.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import xml_parser


ATMFONT_DIR = xml_parser.ATMFONT_DIR


def build_screen_view(parsed: dict[str, Any]) -> dict[str, Any]:
    """파싱 결과에 렌더링용 요소와 리소스 목록을 추가합니다."""
    elements: list[dict[str, Any]] = []

    for box in parsed.get("boxes", []):
        elements.append({**box, "render_type": "box"})

    for image in parsed.get("images", []):
        elements.append(
            {
                **image,
                "render_type": "image",
                "resource": resolve_resource(image.get("image_path", "")),
            }
        )

    for button in parsed.get("buttons", []):
        if button.get("visible") == "meta":
            continue
        elements.append(
            {
                **button,
                "render_type": "button",
                "resource": resolve_resource(button.get("image_path", "")),
            }
        )

    for label in parsed.get("labels", []):
        elements.append({**label, "render_type": "label"})

    elements.sort(key=lambda item: (int(item.get("layer", 0)), item.get("render_type", "")))

    return {
        **parsed,
        "elements": elements,
        "css_files": list_css_files(),
        "js_files": list_js_files(),
    }


def resolve_resource(resource_path: str) -> dict[str, Any]:
    """
    XML의 urlpath를 실제 ATMFONT 파일 URL로 변환합니다.

    이미지가 없으면 exists=False로 반환하고, 프론트엔드는 No Image placeholder를 표시합니다.
    """
    if not resource_path:
        return {"exists": False, "url": "", "path": ""}

    normalized = resource_path.replace("\\", "/").lstrip("/")
    candidates = candidate_paths(normalized)

    for candidate in candidates:
        if candidate.exists() and candidate.is_file():
            return {
                "exists": True,
                "url": f"/atmf/{candidate.relative_to(ATMFONT_DIR).as_posix()}",
                "path": candidate.relative_to(ATMFONT_DIR).as_posix(),
            }

    # 마지막 fallback: basename으로 ATMFONT 전체에서 한 번 검색합니다.
    basename = Path(normalized).name.lower()
    for path in ATMFONT_DIR.rglob("*"):
        if path.is_file() and path.name.lower() == basename:
            return {
                "exists": True,
                "url": f"/atmf/{path.relative_to(ATMFONT_DIR).as_posix()}",
                "path": path.relative_to(ATMFONT_DIR).as_posix(),
            }

    return {"exists": False, "url": "", "path": normalized}


def candidate_paths(normalized: str) -> list[Path]:
    """자주 쓰이는 이미지 기준 폴더 후보를 생성합니다."""
    clean = normalized.replace("../", "")
    return [
        ATMFONT_DIR / normalized,
        ATMFONT_DIR / clean,
        ATMFONT_DIR / "images" / normalized,
        ATMFONT_DIR / "images" / clean,
        ATMFONT_DIR / "images" / "img_kr" / Path(normalized).name,
        ATMFONT_DIR / "images" / "img" / Path(normalized).name,
        ATMFONT_DIR / "images" / "btn" / Path(normalized).name,
        ATMFONT_DIR / "images" / "icons" / Path(normalized).name,
        ATMFONT_DIR / "png" / normalized,
        ATMFONT_DIR / "gif" / normalized,
    ]


def list_css_files() -> list[str]:
    """
    ATMFONT/css 또는 ATMFONT/cs의 CSS 파일 URL 목록을 반환합니다.

    요청서에는 cs로 되어 있지만 실제 리소스는 css일 수 있어 둘 다 지원합니다.
    """
    css_dirs = [ATMFONT_DIR / "css", ATMFONT_DIR / "cs"]
    files: list[Path] = []
    for css_dir in css_dirs:
        if css_dir.exists():
            files.extend(sorted(css_dir.rglob("*.css")))

    def sort_key(path: Path) -> tuple[int, str]:
        order = {
            "normalize.css": 0,
            "webFonts.css": 1,
            "bodyStyle.css": 2,
            "atec.css": 3,
        }
        return (order.get(path.name, 99), path.as_posix())

    return [f"/atmf/{path.relative_to(ATMFONT_DIR).as_posix()}" for path in sorted(files, key=sort_key)]


def list_js_files() -> list[str]:
    """ATMFONT/js의 원본 JS 파일 URL 목록을 반환합니다."""
    js_dir = ATMFONT_DIR / "js"
    if not js_dir.exists():
        return []

    files = sorted(js_dir.rglob("*.js"))

    def sort_key(path: Path) -> tuple[int, str]:
        text = path.as_posix().lower()
        if "jquery" in text:
            return (0, text)
        if "/core/" in text:
            return (1, text)
        if "/tools/" in text:
            return (2, text)
        if "/ten/" in text:
            return (3, text)
        if "/custom/" in text:
            return (4, text)
        return (9, text)

    return [f"/atmf/{path.relative_to(ATMFONT_DIR).as_posix()}" for path in sorted(files, key=sort_key)]


def get_initial_filename() -> str | None:
    """첫 화면으로 보여줄 XML 파일명을 선택합니다."""
    files = xml_parser.list_xml_files()
    if not files:
        return None

    preferred = ["KR0001.xml", "1.xml", "KR1002.xml", "1002.xml"]
    for name in preferred:
        if name in files:
            return name
    return files[0]
