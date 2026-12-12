# Wire contracts

Backend owns its OpenAPI; node agent owns common/service.proto.
Do not duplicate an owner ORM or implementation in a generic shared library.
Only verified protocol DTOs belong here when consumed by multiple services.

Product-level contracts that coordinate more than one WayLane service are owned
under [docs/contracts](../../docs/contracts/subscription-access.md). In
particular, **Subscription Access** defines the required lifecycle of public
subscription requests, browser and VPN-client responses, device admission,
localized refusals and acceptance evidence. The Backend OpenAPI remains the
HTTP schema authority; this document does not duplicate ORM models.

The proposed transport-neutral Node/Agent control protocol is described in
[NODE_CONTROL.md](NODE_CONTROL.md). It is an architecture contract, not a
shipped gRPC/HTTP-stream/WebSocket wire DTO. Implementations must pass their
own transport interoperability and authorization tests before being accepted.

Agent management is binary Protobuf over gRPC bidi-stream or binary WS only.
The authoritative v1 schema is proto/waylane/control/v1/control.proto;
see NODE_CONTROL.md for security, lifecycle and transport settings.
