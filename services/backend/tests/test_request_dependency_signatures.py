from inspect import Parameter, signature

from fastapi.params import Header as HeaderParam, Query as QueryParam
from pydantic import BaseModel, Field

from app.routers.dependencies._common import make_header_dependency, make_query_dependency, query_param


class QueryShape(BaseModel):
    limit: int
    offset: int = Field(default_factory=lambda: 7)


class HeaderShape(BaseModel):
    client_id: str = Field(alias="X-Client")
    fallback_value: str = "default"


def test_query_dependency_keeps_required_field_and_bound_default():
    factory = make_query_dependency(QueryShape, {"offset": query_param(int, 8)})
    params = signature(factory).parameters

    assert factory.__name__ == "QueryShape_query_factory"
    assert params["limit"].default is Parameter.empty
    assert isinstance(params["offset"].default, QueryParam)
    assert params["offset"].default.default == 8
    assert factory(limit=2, offset=None).model_dump() == {"limit": 2, "offset": 7}


def test_header_dependency_uses_explicit_alias_and_header_case_defaults():
    factory = make_header_dependency(HeaderShape)
    params = signature(factory).parameters

    assert factory.__name__ == "HeaderShape_header_factory"
    assert isinstance(params["client_id"].default, HeaderParam)
    assert params["client_id"].default.alias == "X-Client"
    assert params["fallback_value"].default.alias == "Fallback-Value"
    assert params["fallback_value"].default.default == "default"
