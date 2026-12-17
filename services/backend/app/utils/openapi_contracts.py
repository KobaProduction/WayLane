"""Describe the exact API-key-only Core routes without changing their authentication."""

from fastapi import FastAPI

_SCOPE_KEY = "CoreServiceApiKey"
_SCOPE_AUTHORIZATION = "CoreServiceAuthorization"

_CORE_SERVICE_OPERATIONS = (
    ("/api/subscriptions/{subscription_uuid}/entitlement", "put"),
    ("/api/subscriptions/{subscription_uuid}/policy", "put"),
    ("/api/subscriptions/traffic/reset-all", "post"),
    ("/api/subscriptions/{subscription_uuid}/traffic/reset", "post"),
    ("/api/subscriptions/{subscription_uuid}/traffic/resets/{operation_uuid}", "put"),
)


def _augment_core_service_schema(schema: dict) -> dict:
    paths = schema.get("paths", {})
    operations = [
        operation for path, method in _CORE_SERVICE_OPERATIONS
        if (operation := paths.get(path, {}).get(method)) is not None
    ]
    if operations:
        _set_core_service_schemes(schema)
    for operation in operations:
        # A human OAuth2 session cannot satisfy the existing service-key guard.
        operation["security"] = [{_SCOPE_KEY: []}, {_SCOPE_AUTHORIZATION: []}]
    return schema


def _set_core_service_schemes(schema: dict) -> None:
    schemes = schema.setdefault("components", {}).setdefault("securitySchemes", {})
    schemes[_SCOPE_KEY] = {
        "type": "apiKey",
        "in": "header",
        "name": "X-Api-Key",
        "description": "A non-inheriting Core service API key with the required subscription grants.",
    }
    schemes[_SCOPE_AUTHORIZATION] = {
        "type": "apiKey",
        "in": "header",
        "name": "Authorization",
        "description": "Alternative header: ApiKey followed by the same scoped Core service API key.",
    }


def document_core_service_keys(app: FastAPI) -> None:
    generate_openapi = app.openapi

    def openapi() -> dict:
        return _augment_core_service_schema(generate_openapi())

    app.openapi = openapi
