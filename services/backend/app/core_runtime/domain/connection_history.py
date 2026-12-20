"""Keep sampled session transitions distinct from observed access events."""

FRESH_SECONDS = 20
HISTORY_SECONDS = 900
MAX_HISTORY = 200


def _index(rows):
    return {(row["subscription"], row.get("ip"), row.get("inbound")): row for row in rows}


def _changes(before, after, now):
    old, new = _index(before), _index(after)
    for key in old.keys() - new.keys():
        yield {**old[key], "event": "offline", "at": now}
    for key, row in new.items():
        if key not in old:
            yield {**row, "event": "online", "at": now}
        elif old[key].get("sessions") != row.get("sessions"):
            yield {**row, "event": "changed", "at": now}


def _recent_online(snapshot, now):
    sampled = snapshot.get("online_at", snapshot.get("at"))
    if sampled is not None and now - sampled <= FRESH_SECONDS:
        return snapshot.get("online"), sampled
    return None, None


def observed(previous, online, access, now):
    cutoff = now - HISTORY_SECONDS
    history = [row for row in previous.get("history", []) if row["at"] >= cutoff]
    seen = {row["time"] for row in history if "time" in row}
    before, sampled = _recent_online(previous, now)
    if online is None:
        online = before
    else:
        sampled = now
        history.extend(_changes(before or [], online, now))
    history.extend(row for row in access if row["time"] not in seen and cutoff <= row["at"] <= now + 30)
    history.sort(key=lambda row: row["at"], reverse=True)
    return {"at": now, "online_at": sampled, "online": online, "history": history[:MAX_HISTORY]}


def visible(snapshot, permitted, now):
    online, _ = _recent_online(snapshot, now)
    return {
        "at": snapshot["at"], "fresh": now - snapshot["at"] <= FRESH_SECONDS,
        "online": None if online is None else [row for row in online if row["subscription"] in permitted],
        "history": [row for row in snapshot["history"]
                    if row["at"] >= now - HISTORY_SECONDS and row["subscription"] in permitted],
    }
