"""
ATM Flow Simulator v1 - flow.json engine

이 모듈은 flow.json을 실제 화면 이동 엔진으로 사용합니다.

중요:
- screen_id는 문자열 그대로 사용합니다. KR0001 -> 1 같은 정규화는 하지 않습니다.
- 버튼 클릭 return_value로 다음 화면을 찾습니다.
- type=auto 화면은 자동으로 다음 화면으로 이동합니다.
- type=branch 화면은 저장된 action_flag로 분기합니다.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import xml_parser


FLOW_PATH = xml_parser.FLOW_PATH
XML_DIR = xml_parser.XML_DIR


class FlowEngine:
    """flow.json 기반 화면 이동 엔진입니다."""

    def __init__(self, flow_path: Path = FLOW_PATH) -> None:
        self.flow_path = flow_path
        self.flow: dict[str, Any] = {}
        self.screens: dict[str, dict[str, Any]] = {}
        self._flow_mtime: float | None = None
        self.load_flow_json()

    def load_flow_json(self) -> dict[str, Any]:
        """앱 시작 시 flow.json을 로드합니다."""
        if not self.flow_path.exists():
            self.flow = {"screens": []}
            self.screens = {}
            self._flow_mtime = None
            return self.flow

        try:
            self.flow = json.loads(self.flow_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            self.flow = {"screens": []}
            self.screens = {}
            self._flow_mtime = self.flow_path.stat().st_mtime
            return self.flow

        self._flow_mtime = self.flow_path.stat().st_mtime
        self.screens = {
            str(screen.get("screen_id")): screen
            for screen in self.flow.get("screens", [])
            if screen.get("screen_id")
        }
        return self.flow

    def reload_flow_if_changed(self) -> None:
        """flow.json이 수정되었으면 최신 내용으로 다시 로드합니다."""
        if not self.flow_path.exists():
            if self._flow_mtime is not None:
                self.load_flow_json()
            return

        current_mtime = self.flow_path.stat().st_mtime
        if self._flow_mtime != current_mtime:
            self.load_flow_json()

    def find_next_screen(
        self,
        current_screen_id: str,
        return_value: str,
        action_flag: str | None = None,
    ) -> dict[str, Any]:
        """
        현재 화면과 버튼 return_value를 기준으로 다음 화면을 결정합니다.

        ATM 프로젝트 규칙상 ActionFlag는 return_value의 첫 문자입니다.
        예: A[101] -> A, A[205] -> A, B[001] -> B
        """
        current_screen_id = str(current_screen_id)
        normalized_return = self.normalize_return_value(return_value)
        return_action_flag = self.extract_action_flag(return_value)
        screen = self.screens.get(current_screen_id)

        debug = {
            "current_screen": current_screen_id,
            "return_value": return_value,
            "normalized_return": normalized_return,
            "action_flag": return_action_flag or action_flag,
            "next_screen": None,
        }

        if not screen:
            return {
                "ok": False,
                "reason": f"flow.json에서 현재 화면을 찾지 못했습니다: {current_screen_id}",
                "debug": debug,
            }

        for button in screen.get("buttons", []):
            flow_action_flag = str(
                button.get("set_action_flag") or self.extract_action_flag(str(button.get("return_value", "")))
            )
            if flow_action_flag != return_action_flag:
                continue

            next_screen = str(button.get("next_screen", ""))
            next_action_flag = return_action_flag or button.get("set_action_flag") or action_flag
            debug["action_flag"] = next_action_flag
            debug["next_screen"] = next_screen
            return {
                "ok": True,
                "next_screen": next_screen,
                "action_flag": next_action_flag,
                "matched_button": button,
                "debug": debug,
            }

        fallback_screen = self.get_fallback_screen(screen)
        if fallback_screen:
            debug["next_screen"] = fallback_screen
            debug["fallback"] = "default_or_next_layer"
            return {
                "ok": True,
                "next_screen": fallback_screen,
                "action_flag": return_action_flag or action_flag,
                "debug": debug,
            }

        return {
            "ok": False,
            "reason": f"return_value와 일치하는 버튼 정의가 없습니다: {return_value}",
            "debug": debug,
        }

    def navigate_screen(
        self,
        start_screen_id: str,
        return_value: str | None = None,
        action_flag: str | None = None,
        mode: str = "step",
    ) -> dict[str, Any]:
        """
        버튼 클릭 또는 자동/분기 화면을 처리하고 최종 로드할 화면을 반환합니다.

        mode=step:
            한 단계만 진행합니다. 버튼 클릭 시 next_screen에서 멈춥니다.
        mode=auto:
            auto/branch 화면을 가능한 만큼 계속 진행합니다.

        반환값의 final_screen이 실제 로드 대상입니다.
        """
        self.reload_flow_if_changed()
        flow_log: list[str] = [str(start_screen_id)]
        debug_steps: list[dict[str, Any]] = []
        current = str(start_screen_id)
        current_action_flag = action_flag

        if return_value is not None:
            button_result = self.find_next_screen(current, return_value, current_action_flag)
            debug_steps.append(button_result.get("debug", {}))
            if not button_result.get("ok"):
                return {
                    "ok": False,
                    "reason": button_result.get("reason"),
                    "flow_log": flow_log,
                    "debug_steps": debug_steps,
                    "action_flag": current_action_flag,
                }

            flow_log.append(self.extract_action_flag(return_value) or self.normalize_return_value(return_value))
            current = str(button_result["next_screen"])
            current_action_flag = button_result.get("action_flag")
            flow_log.append(current)

            if mode == "step":
                return self.build_navigation_result(
                    current,
                    current_action_flag,
                    flow_log,
                    debug_steps,
                )

        rules = self.flow.get("engine_rules", {})
        max_depth = int(rules.get("max_path_depth", 100))
        visit_count: dict[str, int] = {}

        for _ in range(max_depth):
            visit_count[current] = visit_count.get(current, 0) + 1
            if visit_count[current] > int(rules.get("max_screen_visit", 7)):
                return {
                    "ok": False,
                    "reason": f"화면 반복 한도를 초과했습니다: {current}",
                    "flow_log": flow_log,
                    "debug_steps": debug_steps,
                    "action_flag": current_action_flag,
                }

            screen = self.screens.get(current)
            if not screen:
                return self.build_navigation_result(
                    current,
                    current_action_flag,
                    flow_log,
                    debug_steps,
                    reason=f"flow.json에 정의되지 않은 화면입니다: {current}",
                )

            screen_type = str(screen.get("type", "button"))
            if screen_type == "auto":
                result = self.process_auto_screen(screen, current_action_flag)
            elif screen_type == "branch":
                result = self.process_branch_screen(screen, current_action_flag)
            else:
                fallback_screen = self.get_fallback_screen(screen)
                if not fallback_screen:
                    return self.build_navigation_result(
                        current,
                        current_action_flag,
                        flow_log,
                        debug_steps,
                    )
                result = {
                    "ok": True,
                    "next_screen": fallback_screen,
                    "action_flag": current_action_flag,
                    "debug": {
                        "current_screen": current,
                        "type": screen_type,
                        "fallback": "default_or_next_layer",
                        "action_flag": current_action_flag,
                        "next_screen": fallback_screen,
                    },
                }

            debug_steps.append(result["debug"])
            if not result.get("ok"):
                return {
                    "ok": False,
                    "reason": result.get("reason"),
                    "flow_log": flow_log,
                    "debug_steps": debug_steps,
                    "action_flag": current_action_flag,
                }

            current = str(result["next_screen"])
            flow_log.append(current)

            if mode == "step":
                return self.build_navigation_result(
                    current,
                    current_action_flag,
                    flow_log,
                    debug_steps,
                )

        return {
            "ok": False,
            "reason": "max_path_depth 한도를 초과했습니다.",
            "flow_log": flow_log,
            "debug_steps": debug_steps,
            "action_flag": current_action_flag,
        }

    def process_auto_screen(
        self,
        screen: dict[str, Any],
        action_flag: str | None = None,
    ) -> dict[str, Any]:
        """type=auto 화면을 처리합니다."""
        next_screen = str(screen.get("next_screen", ""))
        debug = {
            "current_screen": screen.get("screen_id"),
            "type": "auto",
            "return_value": None,
            "action_flag": action_flag,
            "next_screen": next_screen,
        }
        if not next_screen:
            return {"ok": False, "reason": "auto 화면에 next_screen이 없습니다.", "debug": debug}
        return {"ok": True, "next_screen": next_screen, "action_flag": action_flag, "debug": debug}

    def process_branch_screen(
        self,
        screen: dict[str, Any],
        action_flag: str | None = None,
    ) -> dict[str, Any]:
        """type=branch 화면을 action_flag 기준으로 처리합니다."""
        branch_by = screen.get("branch_by")
        debug = {
            "current_screen": screen.get("screen_id"),
            "type": "branch",
            "branch_by": branch_by,
            "return_value": None,
            "action_flag": action_flag,
            "next_screen": None,
        }

        if branch_by != "action_flag":
            return {
                "ok": False,
                "reason": f"지원하지 않는 branch_by입니다: {branch_by}",
                "debug": debug,
            }

        for branch in screen.get("branches", []):
            if str(branch.get("value")) == str(action_flag):
                next_screen = str(branch.get("next_screen", ""))
                debug["next_screen"] = next_screen
                return {
                    "ok": True,
                    "next_screen": next_screen,
                    "action_flag": action_flag,
                    "debug": debug,
                }

        fallback_screen = self.get_fallback_screen(screen)
        if fallback_screen:
            debug["next_screen"] = fallback_screen
            debug["fallback"] = "default_or_next_layer"
            return {
                "ok": True,
                "next_screen": fallback_screen,
                "action_flag": action_flag,
                "debug": debug,
            }

        return {
            "ok": False,
            "reason": f"action_flag와 일치하는 branch가 없습니다: {action_flag}",
            "debug": debug,
        }

    def get_fallback_screen(self, screen: dict[str, Any]) -> str | None:
        """비교값이 없을 때 default_next_screen 또는 다음 layer의 첫 화면을 반환합니다."""
        default_next_screen = str(screen.get("default_next_screen", ""))
        if default_next_screen:
            return default_next_screen

        current_layer = screen.get("layer")
        if current_layer is None:
            return None

        try:
            current_layer_number = int(current_layer)
        except (TypeError, ValueError):
            return None

        next_layer_screens = [
            item
            for item in self.flow.get("screens", [])
            if item.get("screen_id") and self.safe_layer(item) > current_layer_number
        ]
        if not next_layer_screens:
            return None

        next_layer_number = min(self.safe_layer(item) for item in next_layer_screens)
        for item in self.flow.get("screens", []):
            if self.safe_layer(item) == next_layer_number and item.get("screen_id"):
                return str(item["screen_id"])
        return None

    @staticmethod
    def safe_layer(screen: dict[str, Any]) -> int:
        """layer가 없거나 숫자가 아니면 매우 큰 값으로 정렬합니다."""
        try:
            return int(screen.get("layer"))
        except (TypeError, ValueError):
            return 10**9

    def build_navigation_result(
        self,
        final_screen: str,
        action_flag: str | None,
        flow_log: list[str],
        debug_steps: list[dict[str, Any]],
        reason: str | None = None,
    ) -> dict[str, Any]:
        """최종 로드 대상 화면과 XML 파일명을 반환합니다."""
        xml_filename = self.screen_id_to_xml_filename(final_screen)
        return {
            "ok": xml_filename is not None,
            "reason": reason if xml_filename is None else None,
            "final_screen": final_screen,
            "xml_filename": xml_filename,
            "xml_exists": xml_filename is not None,
            "flow_log": flow_log,
            "debug_steps": debug_steps,
            "action_flag": action_flag,
        }

    def screen_id_to_xml_filename(self, screen_id: str) -> str | None:
        """screen_id에 해당하는 XML 파일명을 찾습니다."""
        candidates = [
            f"{screen_id}.xml",
            f"{screen_id.upper()}.xml",
            f"{screen_id.lower()}.xml",
            f"KR{screen_id}.xml",
            f"KR{str(screen_id).zfill(4)}.xml",
        ]
        for candidate in candidates:
            if (XML_DIR / candidate).exists():
                return candidate
            if (xml_parser.CACHE_DIR / f"{Path(candidate).stem}.json").exists():
                return candidate
        return None

    @staticmethod
    def normalize_return_value(value: str) -> str:
        """XML의 A[101]과 flow.json의 A101을 비교할 수 있게 정리합니다."""
        return str(value or "").replace("[", "").replace("]", "").strip()

    @staticmethod
    def extract_action_flag(value: str | None) -> str | None:
        """Return Value의 첫 문자를 ActionFlag로 사용합니다."""
        text = str(value or "").strip()
        return text[0] if text else None
