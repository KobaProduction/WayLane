# Independent WayLane web frontend for Coolify Git builds and tagged releases.
FROM oven/bun:1.4.4-alpine AS builder
WORKDIR /app
COPY package.json bun.lock ./
COPY vendor ./vendor
RUN bun install --frozen-lockfile
COPY . .
# Existing public browser API base, configurable at image build time.
ARG VITE_BASE_API=/
ENV VITE_BASE_API=${VITE_BASE_API}
RUN bun run build:vendor-kits
RUN bun run build
RUN test -f build/index.html && test -d build/statics

# Generate after Vite, so revision-only changes do not invalidate its cache.
ARG SOURCE_COMMIT=
RUN set -eu; \
    rev=null; \
    if [ -n "$SOURCE_COMMIT" ]; then \
      test "${#SOURCE_COMMIT}" -eq 40; \
      case "$SOURCE_COMMIT" in *[!0123456789abcdef]*) exit 1 ;; esac; \
      rev="\"$SOURCE_COMMIT\""; \
    fi; \
    printf '{"component":"frontend","revision":%s}\n' "$rev" \
      > build/waylane-build-info.json

FROM nginxinc/nginx-unprivileged:1.28-alpine
ARG NGINX_CONFIG=deploy/nginx.conf
COPY ${NGINX_CONFIG} /etc/nginx/conf.d/default.conf
COPY --from=builder /app/build/ /usr/share/nginx/html/
EXPOSE 8080
HEALTHCHECK --interval=20s --timeout=5s --start-period=10s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:8080/health || exit 1
