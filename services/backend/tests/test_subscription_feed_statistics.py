"""Contract tests for analytics independent of the SQL bucket source."""
from datetime import UTC, datetime, timedelta

from app.subscription.domain.feed_statistics import AgentSegment, FeedCount, summarize_feed


def test_feed_analytics_preserve_case_ties_and_native_periods() -> None:
    first = datetime(2026, 12, 17, tzinfo=UTC)
    second = first + timedelta(hours=1)
    chart = summarize_feed([
        FeedCount("1.2 Happ/1.3", 2, second),
        FeedCount("happ / Windows", 1, first),
        FeedCount("v1.2 (OpenVPN)", 2, first),
        FeedCount(" / ", 1, None),
        FeedCount("OPENVPN 3", 1, second),
    ])
    assert chart.total == 7
    assert chart.segments == (
        AgentSegment("Happ", 3, 42.86), AgentSegment("OpenVPN", 3, 42.86), AgentSegment("Unknown", 1, 14.29),
    )
    assert chart.periods == (
        FeedCount("Happ", 1, first), FeedCount("OpenVPN", 2, first),
        FeedCount("Happ", 2, second), FeedCount("OpenVPN", 1, second),
    )


def test_empty_feed_analytics() -> None:
    chart = summarize_feed([])
    assert (chart.total, chart.segments, chart.periods) == (0, (), ())
