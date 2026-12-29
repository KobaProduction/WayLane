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
    tzdata \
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

# Verify official release attestations through a digest-pinned GitHub CLI;
# its catalog subprocess has no inherited GH_TOKEN or local GitHub config.
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) sha=f3b08bd6a28420cc2229b0a1a687fa25f2b838d3f04b297414c1041ca68103c7 ;; \
      arm64) sha=83cf7a7962ea9dfcc2c123666695792916a87af32cba5f1f6e585db08fa57547 ;; \
      *) echo "Unsupported GitHub CLI architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    package="gh_2.86.0_linux_${TARGETARCH}"; \
    curl --fail --silent --show-error --location --retry 3 --connect-timeout 15 --max-time 180 \
      "https://github.com/cli/cli/releases/download/v2.86.0/${package}.tar.gz" -o /tmp/gh.tar.gz; \
    echo "$sha  /tmp/gh.tar.gz" | sha256sum --check; \
    tar -xzf /tmp/gh.tar.gz --strip-components=2 -C /usr/local/bin "$package/bin/gh"; \
    rm /tmp/gh.tar.gz; \
    /usr/local/bin/gh attestation verify --help >/dev/null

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
