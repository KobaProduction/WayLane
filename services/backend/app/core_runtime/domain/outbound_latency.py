"""Only correlated, bounded measurements may leave the control channel."""

CAPABILITY = "core.latency.v1"


def validated_delays(tags: list[str], values: object) -> list[dict]:
    if not isinstance(values, list) or len(values) != len(tags):
        raise ValueError("Invalid latency result count")
    rows = []
    for tag, delay in zip(tags, values, strict=True):
        if type(delay) not in (int, float) or not 0 <= delay <= 60_000 or int(delay) != delay:
            raise ValueError("Invalid latency measurement")
        rows.append({"tag": tag, "delay_ms": int(delay) or None})
    return rows
