from app.notification_delivery.domain import backlog_limit, has_retry_headroom, queue_accepts_message


def test_capacity_preserves_an_explicit_limit_and_never_shrinks_an_unbounded_backlog():
    assert backlog_limit(100, 1_000, 2_000) == 100
    assert backlog_limit(None, 1_000, 2_000) == 2_000
    assert backlog_limit(-1, 1_000, 50) == 1_000


def test_retry_admission_reserves_half_the_journal_for_transient_copies():
    assert has_retry_headroom(40, 100, pending=9)
    assert not has_retry_headroom(40, 100, pending=10)
    assert not has_retry_headroom(50, 100)


def test_input_admission_accounts_for_active_reservations_in_both_budgets():
    assert queue_accepts_message(4, 5, 50, 100, 50)
    assert not queue_accepts_message(5, 5, 0, 100, 1)
    assert not queue_accepts_message(0, 5, 50, 100, 51)
