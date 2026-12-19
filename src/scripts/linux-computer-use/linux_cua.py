"""AT-SPI helpers used by the isolated colour and calculator fixtures."""
from typing import Any, Iterable
import re
import time

try:
    import pyatspi
except ImportError:
    pyatspi = None


def child_iter(accessible: Any) -> Iterable[Any]:
    try:
        count = accessible.childCount
    except Exception:
        return
    for index in range(count):
        try:
            yield accessible.getChildAtIndex(index)
        except Exception:
            continue


def require_atspi() -> Any:
    if pyatspi is None:
        raise RuntimeError("pyatspi is not available; install python3-pyatspi or enable the desktop accessibility stack")
    return pyatspi


def text_of(accessible: Any, limit: int = 500) -> str:
    parts: list[str] = []
    try:
        text = accessible.queryText().getText(0, -1)
        if text:
            parts.append(text)
    except Exception:
        pass
    try:
        value = accessible.queryValue().currentValue
        parts.append(str(value))
    except Exception:
        pass
    combined = " ".join(p.strip() for p in parts if p and p.strip())
    combined = re.sub(r"\s+", " ", combined).strip()
    if len(combined) > limit:
        combined = combined[: limit - 1] + "..."
    return combined


def actions_of(accessible: Any) -> list[str]:
    try:
        action = accessible.queryAction()
    except Exception:
        return []
    actions: list[str] = []
    for i in range(getattr(action, "nActions", 0)):
        try:
            name = action.getName(i)
            if name:
                actions.append(str(name))
        except Exception:
            continue
    return actions


def calculator_current_display_equals(text: str, expected: str) -> bool:
    display = re.sub(r"\s+", "", text)
    needle = re.sub(r"\s+", "", expected)
    return bool(needle) and display == needle


class LinuxComputerUse:
    def __init__(self, *, condux_cursor, allow_real_input):
        if condux_cursor or allow_real_input:
            raise ValueError("Only the isolated accessibility fixture is supported")

    def perform_default_action(self, accessible: Any, click_count: int = 1) -> bool:
        try:
            action = accessible.queryAction()
            action_count = getattr(action, "nActions", 0)
            if action_count <= 0:
                return False
            preferred: list[int] = []
            fallback: list[int] = []
            for i in range(action_count):
                try:
                    name = str(action.getName(i)).lower().strip()
                except Exception:
                    name = ""
                if name in {"click", "press", "activate"}:
                    preferred.append(i)
                else:
                    fallback.append(i)
            action_index = (preferred or fallback)[0]
            for _ in range(max(1, click_count)):
                if not action.doAction(action_index):
                    return False
                time.sleep(0.05)
            return True
        except Exception:
            return False
