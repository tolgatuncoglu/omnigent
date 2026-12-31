"""Bounded, numeric subscription windows shared by the SDK and native adapters."""

type QuotaWindows = list[dict[str, int | float]]


def quota_windows(raw: object) -> QuotaWindows:
    """Keep only usage and reset information, including reset-only warnings."""
    windows: QuotaWindows = []
    if not isinstance(raw, list):
        return windows
    for item in raw[:2]:
        if not isinstance(item, dict):
            continue
        window: dict[str, int | float] = {}
        used = item.get("used_percent")
        if isinstance(used, (int, float)) and not isinstance(used, bool) and 0 <= used <= 100:
            window["used_percent"] = used
        reset = item.get("resets_at")
        if type(reset) is int and 0 < reset < 253_402_300_800:
            window["resets_at"] = reset
        if not window:
            continue
        minutes = item.get("minutes")
        if type(minutes) is int and 0 < minutes <= 525_600:
            window["minutes"] = minutes
        windows.append(window)
    return windows


def claude_quota(limits: object) -> QuotaWindows:
    """Read the plan windows Claude reports in its status line or rate-limit events."""
    if not isinstance(limits, dict):
        return []
    return quota_windows(
        [
            {
                "minutes": minutes,
                "used_percent": window.get("used_percentage"),
                "resets_at": window.get("resets_at"),
            }
            for name, minutes in (("five_hour", 300), ("seven_day", 10_080), ("unspecified", None))
            if isinstance(window := limits.get(name), dict)
        ]
    )


def codex_quota(limits: object) -> QuotaWindows:
    """Project the primary and secondary app-server rate limits."""
    if not isinstance(limits, dict):
        return []
    return quota_windows(
        [
            {
                "minutes": window.get("windowDurationMins"),
                "used_percent": window.get("usedPercent"),
                "resets_at": window.get("resetsAt"),
            }
            for name in ("primary", "secondary")
            if isinstance(window := limits.get(name), dict)
        ]
    )
