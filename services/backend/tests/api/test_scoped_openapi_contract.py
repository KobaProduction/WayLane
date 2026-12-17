"""Check narrowly documented validation and Core credentials against the local app."""

from types import SimpleNamespace

import pytest

from app.operation import subscription_access as access_implementation
from app.routers import settings
from app.settings_management.domain import WebhookSecretUnavailable
from app.subscription.domain.access import InvalidAccessConfiguration
from tests.api import app, client
from tests.api.helpers import auth_headers

_SETTINGS = "/api/settings"
_ACCESS = "/api/subscription-access"


def test_core_key_security_is_only_declared_for_service_key_operations():
    document = app.openapi()
    schemes = document["components"]["securitySchemes"]
    assert schemes["CoreServiceApiKey"]["name"] == "X-Api-Key"
    assert schemes["CoreServiceAuthorization"]["name"] == "Authorization"
    for name in ("CoreServiceApiKey", "CoreServiceAuthorization"):
        assert schemes[name]["type"] == "apiKey"
        assert schemes[name]["in"] == "header"

    expected = {
        ("/api/subscriptions/{subscription_uuid}/entitlement", "put"),
        ("/api/subscriptions/{subscription_uuid}/policy", "put"),
        ("/api/subscriptions/traffic/reset-all", "post"),
        ("/api/subscriptions/{subscription_uuid}/traffic/reset", "post"),
        ("/api/subscriptions/{subscription_uuid}/traffic/resets/{operation_uuid}", "put"),
    }
    declarations = {
        (path, method)
        for path, methods in document["paths"].items()
        for method, operation in methods.items()
        if isinstance(operation, dict) and any("CoreServiceApiKey" in choice for choice in operation.get("security", []))
    }
    assert declarations == expected
    for path, method in expected:
        assert document["paths"][path][method]["security"] == [
            {"CoreServiceApiKey": []}, {"CoreServiceAuthorization": []},
        ]
    assert document["paths"]["/api/subscriptions"]["get"]["security"] == [{"OAuth2PasswordBearer": []}]


@pytest.mark.parametrize(
    ("path", "invalid"),
    [(_SETTINGS, {"general": {"default_method": []}}), (_ACCESS, {"etag": "not-an-etag", "config": {}})],
)
def test_settings_endpoints_document_and_return_a_field_error_map(access_token, path, invalid):
    document = app.openapi()
    error = document["paths"][path]["put"]["responses"]["422"]["content"]["application/json"]["schema"]
    component = document["components"]["schemas"][error["$ref"].rsplit("/", 1)[-1]]
    variants = component["properties"]["detail"]["anyOf"]
    assert {variant["type"] for variant in variants} == {"object", "string"}
    assert {"type": "object", "additionalProperties": {"type": "string"}} in variants

    response = client.put(path, headers=auth_headers(access_token), json=invalid)
    assert response.status_code == 422
    assert isinstance(response.json()["detail"], dict)
    assert response.json()["detail"]


def test_settings_endpoints_keep_existing_string_validation_messages(access_token, monkeypatch):
    headers = auth_headers(access_token)
    saved_access = client.get(_ACCESS, headers=headers)
    assert saved_access.status_code == 200

    async def invalid_settings(*_):
        raise WebhookSecretUnavailable

    async def invalid_access(*_):
        raise InvalidAccessConfiguration("fixture validation rejection")

    monkeypatch.setattr(settings.settings_operator, "modify_settings", invalid_settings)
    monkeypatch.setattr(access_implementation, "_service", lambda _: SimpleNamespace(save=invalid_access))
    webhook_error = client.put(_SETTINGS, headers=headers, json={})
    access_error = client.put(_ACCESS, headers=headers, json=saved_access.json())
    assert webhook_error.status_code == access_error.status_code == 422
    assert isinstance(webhook_error.json()["detail"], str)
    assert access_error.json() == {"detail": "fixture validation rejection"}
