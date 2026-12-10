# Caddy with the DuckDNS DNS provider, for certificates via the ACME DNS-01 challenge (no port 80/443 needed:
# on a shared public IP those ports belong to the provider). Otherwise identical to the official image.
FROM caddy:2-builder AS build
RUN xcaddy build --with github.com/caddy-dns/duckdns

FROM caddy:2-alpine
COPY --from=build /usr/bin/caddy /usr/bin/caddy
