"""Compose committed commercial policy with the deployment's explicit DEV setting."""

import os

from app.subscription.domain.entitlement import entitlement_allows_access as domain_allows_access


def dev_unpaid_access_enabled() -> bool:
    """Explicit DEV-only standalone mode; never overrides a production deployment."""
    from config import subscription_env_settings

    return (
        subscription_env_settings.dev_allow_unpaid
        and os.environ.get("DEPLOYMENT_ENVIRONMENT", "").strip().lower() == "development"
    )


def entitlement_allows_access(
    entitlement: str, *, entitlement_revision: int = 0, policy_revision: int = 0,
) -> bool:
    return domain_allows_access(
        entitlement, entitlement_revision=entitlement_revision, policy_revision=policy_revision,
        allow_development_unpaid=dev_unpaid_access_enabled,
    )
