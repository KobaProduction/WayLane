"""Only a request-local projection may contain a device's VPN material."""

from app.core_wireguard_deployment.adapters.device_keys import device_keys
from app.db import AsyncSession
from app.db.crud.device_tunnels import TunnelRequest
from app.db.models import Subscription
from app.models.proxy import WireGuardSettings
from app.models.settings import ConfigFormat
from app.models.subscription_models import SubscriptionWithInbounds
from app.subscription.adapters.render_config import read_active_balancers, read_confirmed_endpoints
from app.subscription.adapters.renderers.share import tunnel_targets
from app.subscription.domain.render_formats import render_format


async def tunnel_request(
    db: AsyncSession, user: SubscriptionWithInbounds, account: Subscription, target: ConfigFormat,
) -> TunnelRequest | None:
    from app.host_rendering.adapters.runtime import host_manager

    if not user.inbounds or target in (ConfigFormat.outline, ConfigFormat.block):
        return None
    spec = render_format(target)
    if not spec:
        return None
    await host_manager.ensure_catalog(db)
    tags, optional = await tunnel_targets(
        user, spec.driver, host_manager.get_hosts, read_confirmed_endpoints, read_active_balancers,
    )
    return TunnelRequest(tags, account.access_nonce, optional) if tags else None


def select_tunnel(user: SubscriptionWithInbounds, request: TunnelRequest | None) -> None:
    settings = WireGuardSettings()
    if request and request.result:
        omitted = request.tags - request.allowed_tags
        user.inbounds = [tag for tag in user.inbounds or [] if tag not in omitted]
        seed, settings.peer_ips = request.result
        settings.private_key, settings.public_key = device_keys(seed, request.nonce)
    user.proxy_settings.wireguard = settings
