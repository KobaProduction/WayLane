ARG PYTHON_VERSION=3.14

FROM ghcr.io/astral-sh/uv:python$PYTHON_VERSION-bookworm-slim AS builder
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy

RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    python3-dev \
    libc6-dev \
    && rm -rf /var/lib/apt/lists/*

ENV UV_PYTHON_DOWNLOADS=0

WORKDIR /build
RUN --mount=type=cache,target=/root/.cache/uv \
    --mount=type=bind,source=uv.lock,target=uv.lock \
    --mount=type=bind,source=pyproject.toml,target=pyproject.toml \
    uv sync --frozen --no-install-project --no-dev
ADD . /build
# A separate frontend image serves the UI in the new Coolify topology.
# When prebuilt dashboard/build exists, the legacy combined image stays valid.
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev


FROM python:$PYTHON_VERSION-slim-bookworm

COPY --from=builder /build /code
WORKDIR /code

ENV PATH="/code/.venv/bin:$PATH"

# Keep the runtime trust store explicit. Outbound notification clients use it
# without replacing Python's process-wide SSLContext.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    && update-ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# ACME DNS-01 is part of the backend runtime, not a mutable host installation.
# Official immutable v5.9.0 release assets, verified SHA-256 per architecture.
ARG TARGETARCH
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) sha=996d191bd3684e812df703d8dd72cf4f8afe8965f41c5bf49da1f2df9904a793 ;; \
      arm64) sha=3bce4a80ae89416ce3f31dc661e2a6e3c1e98e2c96217091f20bee46a9647dcc ;; \
      *) echo "Unsupported lego architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl --fail --silent --show-error --location --retry 3 --connect-timeout 15 --max-time 180 \
      "https://github.com/go-acme/lego/releases/download/v5.9.0/lego_v5.9.0_linux_${TARGETARCH}.tar.gz" -o /tmp/lego.tar.gz; \
    echo "$sha  /tmp/lego.tar.gz" | sha256sum --check; \
    tar -xzf /tmp/lego.tar.gz -C /usr/local/bin lego; \
    rm /tmp/lego.tar.gz; \
    /usr/local/bin/lego --version

COPY cli_wrapper.sh /usr/bin/waylane-cli
RUN chmod +x /usr/bin/waylane-cli
# Temporary backwards-compatible entry point for existing operators.

COPY tui_wrapper.sh /usr/bin/waylane-tui
RUN chmod +x /usr/bin/waylane-tui

# Copy healthcheck script
COPY healthcheck.sh /code/healthcheck.sh
RUN chmod +x /code/healthcheck.sh

RUN chmod +x /code/start.sh

# Coolify or CI supplies the actual Git commit. End-stage to retain build cache.
ARG SOURCE_COMMIT=
RUN set -eu; \
    if [ -n "$SOURCE_COMMIT" ]; then \
      test "${#SOURCE_COMMIT}" -eq 40; \
      case "$SOURCE_COMMIT" in *[!0123456789abcdef]*) exit 1 ;; esac; \
    fi; \
    printf '%s\n' "$SOURCE_COMMIT" > /code/.waylane-build-revision

ENTRYPOINT ["/code/start.sh"]

EXPOSE 8000
HEALTHCHECK --interval=20s --timeout=5s --start-period=30s --retries=3 CMD /code/healthcheck.sh
