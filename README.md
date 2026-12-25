# Arbitrator

Real-time arbitrage and transfer routing dashboard for crypto exchanges.

## Preview

### Signals

![Signal board](docs/screenshots/signals.png)

### Coins

![Coins page](docs/screenshots/coins.png)

### Coin assignments

![Coin assignment page](docs/screenshots/assignment.png)

## Requirements

- Linux (recommended)
- Docker Engine + Docker Compose
- Git
- `mkcert` for local TLS, or a real domain + `certbot` for Let's Encrypt
- Free host ports `80` and `443`

## Deploy

```bash
git clone <repo> arbitrator
cd arbitrator

# Optional: set LOCAL_DOMAIN, DATABASE_PASSWORD, RABBITMQ_PASSWORD
cp .env.example .env

# Local TLS cert (mkcert), OR a real domain cert:
./scripts/local-certs.sh
# ./scripts/letsencrypt-cert.sh <domain> <email>

docker compose -f deploy.compose.yaml up -d --build
```

Open `https://<LOCAL_DOMAIN>/`. RabbitMQ management is at `https://<LOCAL_DOMAIN>/rabbitmq/`.

Useful commands:

```bash
docker compose -f deploy.compose.yaml ps
docker compose -f deploy.compose.yaml logs -f
docker compose -f deploy.compose.yaml down
```

## Platform note

Run this on Linux natively. Docker Desktop on Windows/macOS runs containers inside a VM, which adds CPU, network, and disk I/O overhead.

If you must use Windows or macOS, use native PostgreSQL, RabbitMQ, and Redis installs for your OS (official installers or Homebrew) and run the Bun apps directly for better performance.

## Stack

Bun, Elysia, HTMX, Drizzle, PostgreSQL, RabbitMQ, Redis.
