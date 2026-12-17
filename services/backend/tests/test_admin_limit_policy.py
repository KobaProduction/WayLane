"""Unit coverage of the historical administrator traffic reset semantics."""
from unittest import TestCase

from app.admin_access.domain.account_limits import change_limit, reset_usage


class AdminUsagePolicy(TestCase):
    def test_limit_zero_clears_ceiling_and_rearms_all_thresholds(self):
        for value in (0, -1):
            with self.subTest(value=value):
                changed = change_limit(requested=value, used=80, status="limited")
                self.assertIsNone(changed.data_limit)
                self.assertEqual(changed.status, "active")
                self.assertEqual(changed.used_percent, 0)

    def test_hit_or_exceed_the_ceiling_marks_account_limited(self):
        for used, status, percent in ((39, "active", 97.5), (40, "limited", 100), (50, "limited", 125)):
            with self.subTest(used=used):
                changed = change_limit(requested=40, used=used, status="active")
                self.assertEqual(changed.data_limit, 40)
                self.assertEqual(changed.status, status)
                self.assertEqual(changed.used_percent, percent)

    def test_disabled_account_is_unchanged_but_thresholds_use_the_new_limit(self):
        for used in (10, 100):
            with self.subTest(used=used):
                changed = change_limit(requested=40, used=used, status="disabled")
                self.assertEqual(changed.status, "disabled")
                self.assertEqual(changed.used_percent, used * 100 / 40)

    def test_usage_reset_archives_nonzero_value_and_only_restores_limited_accounts(self):
        for before, after in (("limited", "active"), ("active", "active"), ("disabled", "disabled")):
            with self.subTest(before=before):
                self.assertIsNone(reset_usage(used=0, status=before))
                change = reset_usage(used=132, status=before)
                self.assertEqual(change.archived_bytes, 132)
                self.assertEqual(change.status, after)
