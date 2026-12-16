from __future__ import annotations

import math
from datetime import timedelta, timezone
from typing import Any

CBA_TZ = timezone(timedelta(hours=-3))


def safe_float(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None
