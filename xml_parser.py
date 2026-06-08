"""
ATM XML Viewer v1 - XML parser

이 모듈은 ATMFONT/xmls/xmls_kr 폴더의 XML을 읽고 화면 렌더링에 필요한
정보를 표준 dict 구조로 변환합니다.

현재 단계는 Viewer 전용입니다.
CPP 분석, 자동 테스트, 영향도 분석은 이 파일에 넣지 않고 나중에 별도 모듈로
추가할 수 있게 XML 분석 책임만 분리합니다.
"""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass
import os
from pathlib import Path
from typing import Any


APP_DIR = Path(__file__).resolve().parent


def resolve_atmfont_dir() -> Path:
    """ATMFONT 리소스 루트를 찾습니다."""
    env_value = os.environ.get("ATMVIEWER_ATMFONT_DIR")
    data_root = os.environ.get("ATMVIEWER_DATA_DIR")
    candidates = [Path(env_value)] if env_value else []
    if data_root:
        candidates.append(Path(data_root) / "ATMFONT")
    candidates.extend([APP_DIR / "ATMFONT", APP_DIR.parent / "ATMFONT"])

    for candidate in candidates:
        atmf_dir = candidate.expanduser().resolve()
        if atmf_dir.exists():
            return atmf_dir

    return APP_DIR / "ATMFONT"


def resolve_flow_path() -> Path:
    """프로젝트 flow.json을 우선 사용하고, 없으면 기존 로컬 배치를 확인합니다."""
    env_value = os.environ.get("ATMVIEWER_FLOW_PATH")
    data_root = os.environ.get("ATMVIEWER_DATA_DIR")
    candidates = [Path(env_value)] if env_value else []
    if data_root:
        candidates.append(Path(data_root) / "flow.json")
    candidates.extend([APP_DIR / "flow.json", APP_DIR.parent / "flow.json"])

    for candidate in candidates:
        flow_path = candidate.expanduser().resolve()
        if flow_path.exists():
            return flow_path

    return APP_DIR / "flow.json"


ATMFONT_DIR = resolve_atmfont_dir()
BASE_DIR = ATMFONT_DIR.parent
XML_DIR = ATMFONT_DIR / "xmls" / "xmls_kr"
CACHE_DIR = APP_DIR / "xml_cache"
FLOW_PATH = resolve_flow_path()

DEFAULT_WIDTH = 1024
DEFAULT_HEIGHT = 768


@dataclass(frozen=True)
class ParsedFile:
    """캐시 파일과 원본 XML 변경 여부를 비교하기 위한 기본 정보입니다."""

    xml_path: Path
    cache_path: Path


def ensure_cache_dir() -> None:
    """xml_cache 폴더를 자동 생성합니다."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)


def list_xml_files() -> list[str]:
    """좌측 메뉴에 표시할 XML 파일 목록을 반환합니다."""
    if not XML_DIR.exists():
        return []
    return sorted(path.name for path in XML_DIR.glob("*.xml"))


def parse_xml_file(filename: str, use_cache: bool = True) -> dict[str, Any]:
    """
    XML 파일 하나를 분석합니다.

    캐시가 있고 원본 XML 수정 시간이 같으면 캐시를 사용합니다.
    캐시 파일 예: viewer/xml_cache/KR0001.json
    """
    ensure_cache_dir()
    try:
        xml_path = safe_xml_path(filename)
    except FileNotFoundError:
        cache_path = CACHE_DIR / f"{Path(filename).stem}.json"
        if cache_path.exists():
            cached = json.loads(cache_path.read_text(encoding="utf-8"))
            return refresh_flow_candidates(cached, Path(filename).stem)
        raise

    cache_path = CACHE_DIR / f"{xml_path.stem}.json"
    parsed_file = ParsedFile(xml_path=xml_path, cache_path=cache_path)

    if use_cache:
        cached = read_cache(parsed_file)
        if cached:
            return refresh_flow_candidates(cached, xml_path.stem)

    parsed = parse_xml(xml_path)
    parsed = refresh_flow_candidates(parsed, xml_path.stem)
    write_cache(parsed_file, parsed)
    return parsed


def refresh_flow_candidates(parsed: dict[str, Any], fallback_screen_id: str) -> dict[str, Any]:
    """캐시 사용 시에도 flow.json 기반 후보는 항상 최신으로 갱신합니다."""
    screen_id = str(parsed.get("screen_id") or fallback_screen_id)
    parsed["flow_candidates"] = load_flow_candidates(screen_id)
    return parsed


def safe_xml_path(filename: str) -> Path:
    """파일명만 허용해서 경로 조작을 막습니다."""
    name = Path(filename).name
    xml_path = XML_DIR / name
    if not xml_path.exists():
        raise FileNotFoundError(f"XML 파일을 찾을 수 없습니다: {name}")
    return xml_path


def read_cache(parsed_file: ParsedFile) -> dict[str, Any] | None:
    """유효한 JSON 캐시가 있으면 읽어 반환합니다."""
    if not parsed_file.cache_path.exists():
        return None

    try:
        cached = json.loads(parsed_file.cache_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return None

    source_mtime = parsed_file.xml_path.stat().st_mtime
    if cached.get("_source_mtime") != source_mtime:
        return None

    return cached


def write_cache(parsed_file: ParsedFile, parsed: dict[str, Any]) -> None:
    """분석 결과를 JSON 캐시로 저장합니다."""
    parsed["_source_mtime"] = parsed_file.xml_path.stat().st_mtime
    parsed_file.cache_path.write_text(
        json.dumps(parsed, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def parse_xml(xml_path: Path) -> dict[str, Any]:
    """ElementTree로 XML을 읽고 Viewer가 사용할 구조로 변환합니다."""
    tree = ET.parse(xml_path)
    root = tree.getroot()

    buttons = parse_buttons(root)
    labels = parse_labels(root)
    images = parse_images(root)
    boxes = parse_boxes(root)
    custom = parse_custom(root)
    screen_id = parse_screen_id(root, xml_path)
    width, height = infer_screen_size(buttons, labels, images, boxes)

    return {
        "screen_id": screen_id,
        "filename": xml_path.name,
        "screen_size": {"width": width, "height": height},
        "buttons": buttons,
        "labels": labels,
        "images": images,
        "boxes": boxes,
        "custom": custom,
        "layers": parse_layers(root),
        "action_flags": parse_action_flags(root),
        "return_values": [button["return_value"] for button in buttons if button["return_value"]],
        "flow_candidates": load_flow_candidates(screen_id),
    }


def parse_screen_id(root: ET.Element, xml_path: Path) -> str:
    """ScreenNumber 태그가 있으면 사용하고, 없으면 파일명 숫자를 사용합니다."""
    screen_node = root.find(".//ScreenNumber")
    if screen_node is not None and screen_node.text:
        return screen_node.text.strip()

    match = re.search(r"(\d+)", xml_path.stem)
    return match.group(1) if match else xml_path.stem


def parse_buttons(root: ET.Element) -> list[dict[str, Any]]:
    """btns 태그와 ScreenName 아래 btn 정보를 버튼 목록으로 추출합니다."""
    buttons: list[dict[str, Any]] = []

    for index, node in enumerate(root.findall(".//btns")):
        text_node = node.find("./textIs")
        button_text = ""
        if text_node is not None:
            button_text = attr(text_node, "btext")

        buttons.append(
            {
                "kind": "button",
                "index": index,
                "class_name": attr(node, "className"),
                "text": clean_text(button_text),
                "raw_text": button_text,
                "return_value": attr(node, "breturn"),
                "image_path": attr(node, "urlpath"),
                "x": num_attr(node, "bx"),
                "y": num_attr(node, "by"),
                "width": num_attr(node, "bw"),
                "height": num_attr(node, "bh"),
                "visible": attr(node, "visibleis", "show"),
                "layer": int_attr(node, "depthG", int_attr(node, "indexG", index)),
                "iname": attr(node, "iname"),
                "text_style": parse_text_style(text_node),
                "attributes": dict(node.attrib),
            }
        )

    # 일부 XML은 ScreenName 안에 메타 버튼만 가지고 있을 수 있으므로 정보창용으로 보강합니다.
    known_returns = {button["return_value"] for button in buttons}
    for node in root.findall(".//ScreenName/*"):
        if not node.tag.lower().startswith("btn"):
            continue
        return_value = attr(node, "breturn")
        if return_value and return_value not in known_returns:
            buttons.append(
                {
                    "kind": "button-meta",
                    "index": len(buttons),
                    "class_name": "",
                    "text": clean_text(attr(node, "btext")),
                    "raw_text": attr(node, "btext"),
                    "return_value": return_value,
                    "image_path": "",
                    "x": 0,
                    "y": 0,
                    "width": 0,
                    "height": 0,
                    "visible": "meta",
                    "layer": int_attr(node, "depth", 0),
                    "iname": "",
                    "text_style": {},
                    "attributes": dict(node.attrib),
                }
            )

    return buttons


def parse_labels(root: ET.Element) -> list[dict[str, Any]]:
    """BlockMsg(bm), InputMsg(im)의 텍스트 라벨을 추출합니다."""
    labels: list[dict[str, Any]] = []

    for node in root.findall(".//bm") + root.findall(".//im"):
        is_input = node.tag == "im"
        labels.append(
            {
                "kind": "input" if is_input else "label",
                "class_name": attr(node, "className"),
                "text": clean_text(attr(node, "bText")),
                "raw_text": attr(node, "bText"),
                "x": num_attr(node, "bmx"),
                "y": num_attr(node, "bmy"),
                "width": num_attr(node, "bwidth", 0 if not is_input else 200),
                "height": num_attr(node, "bheight", 0 if not is_input else 35),
                "font_size": num_attr(node, "tsize", 20),
                "color": color_attr(node, "tcolor"),
                "align": attr(node, "talign", "left").lower(),
                "layer": int_attr(node, "depthG", int_attr(node, "indexG", 0)),
                "iname": attr(node, "iname"),
                "attributes": dict(node.attrib),
            }
        )

    return labels


def parse_images(root: ET.Element) -> list[dict[str, Any]]:
    """msg/msgXX/cm 태그의 이미지 요소를 추출합니다."""
    images: list[dict[str, Any]] = []

    for node in root.findall(".//msg") + root.findall(".//msgXX") + root.findall(".//cm"):
        images.append(
            {
                "kind": "image",
                "tag": node.tag,
                "class_name": attr(node, "className") or attr(node, "class"),
                "image_path": attr(node, "urlpath"),
                "x": num_attr(node, "mbx"),
                "y": num_attr(node, "mby"),
                "width": num_attr(node, "mbw", 1),
                "height": num_attr(node, "mbh", 1),
                "layer": int_attr(node, "depthG", int_attr(node, "indexG", 0)),
                "iname": attr(node, "iname"),
                "param": attr(node, "param"),
                "script": attr(node, "src"),
                "attributes": dict(node.attrib),
            }
        )

    return images


def parse_boxes(root: ET.Element) -> list[dict[str, Any]]:
    """BasicBox의 bgx 요소를 추출합니다."""
    boxes: list[dict[str, Any]] = []

    for node in root.findall(".//bgx"):
        boxes.append(
            {
                "kind": "box",
                "class_name": attr(node, "className"),
                "x": num_attr(node, "xgab"),
                "y": num_attr(node, "ygab"),
                "width": num_attr(node, "wgab", DEFAULT_WIDTH),
                "height": num_attr(node, "hgab", DEFAULT_HEIGHT),
                "background": color_attr(node, "bgco", "#ffffff"),
                "border": color_attr(node, "lco", "#ffffff"),
                "alpha": num_attr(node, "balpha", 1),
                "layer": int_attr(node, "depthG", int_attr(node, "indexG", 0)),
                "attributes": dict(node.attrib),
            }
        )

    return boxes


def parse_custom(root: ET.Element) -> list[dict[str, Any]]:
    """Custom 영역의 원본 함수/스크립트 정보를 추출합니다."""
    custom_items: list[dict[str, Any]] = []
    for node in root.findall(".//Custom/*"):
        custom_items.append(
            {
                "tag": node.tag,
                "script": attr(node, "src"),
                "class_name": attr(node, "class") or attr(node, "className"),
                "param": attr(node, "param"),
                "attributes": dict(node.attrib),
            }
        )
    return custom_items


def parse_layers(root: ET.Element) -> list[dict[str, Any]]:
    """depthG/indexG/depth 속성을 가진 요소들의 Layer 정보를 수집합니다."""
    layers: list[dict[str, Any]] = []
    for node in root.iter():
        layer_value = attr(node, "depthG") or attr(node, "indexG") or attr(node, "depth")
        if layer_value == "":
            continue
        layers.append(
            {
                "tag": node.tag,
                "layer": layer_value,
                "iname": attr(node, "iname"),
                "class_name": attr(node, "className") or attr(node, "class"),
            }
        )
    return layers


def parse_action_flags(root: ET.Element) -> list[dict[str, str]]:
    """ActionFlag 관련 속성이 있으면 추출합니다."""
    flags: list[dict[str, str]] = []
    for node in root.iter():
        for key, value in node.attrib.items():
            lowered = key.lower()
            if "actionflag" in lowered or "action_flag" in lowered:
                flags.append({"tag": node.tag, "name": key, "value": value})
    return flags


def infer_screen_size(
    buttons: list[dict[str, Any]],
    labels: list[dict[str, Any]],
    images: list[dict[str, Any]],
    boxes: list[dict[str, Any]],
) -> tuple[int, int]:
    """요소 좌표의 최대값으로 화면 크기를 추정하되 기본 1024x768을 유지합니다."""
    max_x = DEFAULT_WIDTH
    max_y = DEFAULT_HEIGHT
    for item in buttons + labels + images + boxes:
        max_x = max(max_x, int(float(item.get("x", 0)) + float(item.get("width", 0))))
        max_y = max(max_y, int(float(item.get("y", 0)) + float(item.get("height", 0))))
    return max_x, max_y


def load_flow_candidates(screen_id: str) -> list[dict[str, Any]]:
    """
    flow.json이 있으면 현재 Screen ID 기준 다음 화면 후보를 반환합니다.

    제공된 flow.json이 엄격한 JSON이 아닐 수 있으므로, JSON 파싱 실패 시
    간단한 정규식 기반 fallback으로 next_screen 후보만 표시합니다.
    """
    if not FLOW_PATH.exists():
        return []

    text = FLOW_PATH.read_text(encoding="utf-8")
    flow_screen_id = str(screen_id)

    try:
        flow = json.loads(text)
        screens = flow.get("screens", [])
        return [
            normalize_flow_entry(entry, screens)
            for entry in screens
            if str(entry.get("screen_id")) == flow_screen_id
        ]
    except json.JSONDecodeError:
        return regex_flow_candidates(text, flow_screen_id)


def regex_flow_candidates(text: str, screen_id: str) -> list[dict[str, Any]]:
    """깨진 JSON에서도 최소한의 다음 화면 후보를 찾습니다."""
    candidates: list[dict[str, Any]] = []
    pattern = re.compile(rf'"screen_id"\s*:\s*"?{re.escape(screen_id)}"?(.+?)(?="screen_id"|\Z)', re.S)
    for match in pattern.finditer(text):
        block = match.group(1)
        next_screens = re.findall(r'"next_screen"\s*:\s*"?(\d+)"?', block)
        action_flags = re.findall(r'"set_action_flag"\s*:\s*"([^"]+)"', block)
        captions = re.findall(r'"caption"\s*:\s*"([^"]+)"', block)
        candidates.append(
            {
                "screen_id": screen_id,
                "next_screens": next_screens,
                "action_flags": action_flags,
                "captions": captions,
                "parse_mode": "regex",
            }
        )
    return candidates


def normalize_flow_entry(entry: dict[str, Any], screens: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """flow.json entry를 정보창 표시용으로 정규화합니다."""
    next_screens: list[Any] = []
    if "next_screen" in entry:
        next_screens.append(entry["next_screen"])
    for button in entry.get("buttons", []):
        if "next_screen" in button:
            next_screens.append(button["next_screen"])
    for branch in entry.get("branches", []):
        if "next_screen" in branch:
            next_screens.append(branch["next_screen"])

    default_next_screen = entry.get("default_next_screen") or get_next_layer_first_screen(entry, screens or [])

    return {
        "screen_id": entry.get("screen_id"),
        "layer": entry.get("layer"),
        "type": entry.get("type"),
        "default_next_screen": default_next_screen,
        "next_screens": next_screens,
        "buttons": entry.get("buttons", []),
        "branches": entry.get("branches", []),
        "parse_mode": "json",
    }


def get_next_layer_first_screen(entry: dict[str, Any], screens: list[dict[str, Any]]) -> str | None:
    """현재 layer보다 큰 다음 layer의 첫 screen_id를 반환합니다."""
    try:
        current_layer = int(entry.get("layer"))
    except (TypeError, ValueError):
        return None

    def safe_layer(screen: dict[str, Any]) -> int:
        try:
            return int(screen.get("layer"))
        except (TypeError, ValueError):
            return 10**9

    higher_layers = [safe_layer(screen) for screen in screens if safe_layer(screen) > current_layer]
    if not higher_layers:
        return None

    next_layer = min(higher_layers)
    for screen in screens:
        if safe_layer(screen) == next_layer and screen.get("screen_id"):
            return str(screen["screen_id"])
    return None


def normalize_screen_id(screen_id: str) -> str:
    """KR1002 같은 ID에서 숫자 부분만 추출합니다."""
    match = re.search(r"(\d+)", str(screen_id))
    return str(int(match.group(1))) if match else str(screen_id)


def parse_text_style(text_node: ET.Element | None) -> dict[str, Any]:
    """button 안 textIs 스타일을 추출합니다."""
    if text_node is None:
        return {}
    return {
        "font_size": num_attr(text_node, "tsize", 20),
        "color": color_attr(text_node, "tcolor"),
        "align": attr(text_node, "talign", "center").lower(),
        "top": num_attr(text_node, "tmargin", 0),
        "left": num_attr(text_node, "lmargin", 0),
        "center": attr(text_node, "centeris", "0"),
        "font": attr(text_node, "fontis"),
    }


def attr(node: ET.Element | None, key: str, default: str = "") -> str:
    """속성값을 안전하게 읽습니다."""
    if node is None:
        return default
    return node.attrib.get(key, default)


def num_attr(node: ET.Element, key: str, default: float = 0) -> float:
    """숫자 속성을 float로 변환합니다."""
    value = attr(node, key)
    if value == "":
        return default
    try:
        return float(value)
    except ValueError:
        return default


def int_attr(node: ET.Element, key: str, default: int = 0) -> int:
    """숫자 속성을 int로 변환합니다."""
    return int(num_attr(node, key, default))


def color_attr(node: ET.Element, key: str, default: str = "#000000") -> str:
    """XML 색상값(10진수 또는 0xHEX)을 CSS HEX 색상으로 변환합니다."""
    raw = attr(node, key)
    if raw == "":
        return default

    try:
        if raw.lower().startswith("0x"):
            number = int(raw, 16)
        else:
            number = int(float(raw))
    except ValueError:
        return default

    number = max(0, min(number, 0xFFFFFF))
    return f"#{number:06x}"


def clean_text(value: str) -> str:
    """XML 텍스트 값을 화면 표시용으로 정리합니다."""
    return value.strip().strip("'")
