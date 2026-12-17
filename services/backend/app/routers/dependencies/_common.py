from collections.abc import Callable
from dataclasses import dataclass
from inspect import Parameter, Signature
from typing import Any, cast

from fastapi import Header, HTTPException, Query, status
from fastapi.params import Header as HeaderParam, Query as QueryParam
from pydantic import BaseModel, ValidationError
from pydantic.fields import FieldInfo
from pydantic_core import PydanticUndefined


def build_query(model_cls: type[BaseModel], **kwargs: Any) -> BaseModel:
    try:
        return model_cls(**kwargs)
    except ValidationError as exc:
        first_error = exc.errors()[0]
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=first_error["msg"]) from exc


@dataclass(frozen=True)
class ParameterOverride:
    annotation: object
    default: object


def query_param(annotation: object, default: object) -> ParameterOverride:
    return ParameterOverride(annotation=annotation, default=default)


def _field_parameter(
    name: str, info: FieldInfo, overrides: dict[str, object],
) -> ParameterOverride:
    if name in overrides:
        override = overrides[name]
        if isinstance(override, ParameterOverride):
            return override
        return ParameterOverride(info.annotation, override)
    if info.default_factory is not None:
        return ParameterOverride(info.annotation, info.get_default(call_default_factory=True))
    default = Parameter.empty if info.default is PydanticUndefined else info.default
    return ParameterOverride(info.annotation, default)


def _query_default(name: str, info: FieldInfo, default: object) -> object:
    # Defaults must be explicit query params for generated clients; required
    # fields stay Parameter.empty to preserve FastAPI's inferred requiredness.
    if isinstance(default, (QueryParam, ParameterOverride)) or default is Parameter.empty:
        return default
    return Query(default)


def _header_default(name: str, info: FieldInfo, default: object) -> object:
    if isinstance(default, (HeaderParam, ParameterOverride)):
        return default
    alias = info.alias or name.replace("_", "-").title()
    return Header(... if default is Parameter.empty else default, alias=alias)


def _dependency_parameters(
    cls: type[BaseModel],
    overrides: dict[str, object],
    bind_default: Callable[[str, FieldInfo, object], object],
) -> list[Parameter]:
    parameters = []
    for name, info in cls.model_fields.items():
        field = _field_parameter(name, info, overrides)
        parameters.append(Parameter(
            name, Parameter.KEYWORD_ONLY,
            default=bind_default(name, info, field.default),
            annotation=field.annotation,
        ))
    return parameters


def _make_dependency(
    cls: type[BaseModel], kind: str, parameters: list[Parameter],
) -> Callable[..., BaseModel]:
    def factory(**kwargs: Any) -> BaseModel:
        return build_query(cls, **{key: value for key, value in kwargs.items() if value is not None})

    factory_func = cast(Any, factory)
    factory_func.__signature__ = Signature(parameters)
    factory_func.__name__ = f"{cls.__name__}_{kind}_factory"
    return cast(Callable[..., BaseModel], factory_func)


def make_query_dependency(
    cls: type[BaseModel], field_overrides: dict[str, object] | None = None,
) -> Callable[..., BaseModel]:
    return _make_dependency(cls, "query", _dependency_parameters(cls, field_overrides or {}, _query_default))


def make_header_dependency(
    cls: type[BaseModel], field_overrides: dict[str, object] | None = None,
) -> Callable[..., BaseModel]:
    return _make_dependency(cls, "header", _dependency_parameters(cls, field_overrides or {}, _header_default))
