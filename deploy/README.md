# deploy/ — running 670PASS in production

Single-host, on-premise deployment with Docker Compose, targeting **Ubuntu Server 26.04 LTS**. Step-by-step instructions are in [docs/deployment-ubuntu-26.04.md](../docs/deployment-ubuntu-26.04.md); day-two work is in [docs/operations.md](../docs/operations.md).

```
docker-compose.yml     the stack: postgres, redis, migrate (one-shot), api, web, nginx  (+ optional minio profile)
docker/                api.Dockerfile, web.Dockerfile (multi-stage; build context = repository root)
nginx/                 nginx.conf, templates/default.conf.template (TLS, routing, limits), snippets/
.env.example           every setting, documented; init-env.sh writes the real .env
config/                site files: license-public-keys.json (vendor public keys, mounted read-only)
certs/                 fullchain.pem + privkey.pem (not in git)
host/                  sysctl, Docker daemon, SSH, fail2ban, unattended-upgrades settings
systemd/               stack start at boot, daily backup timer, monthly restore-drill timer
scripts/               operations scripts (below)
```

## Quick start (on the server)

```bash
cd deploy
sudo ./scripts/install-host.sh                 # Docker, time zone, kernel settings, systemd units
sudo ./scripts/init-env.sh --server-name 670pass.example.org
sudo ./scripts/init-backup-key.sh
./scripts/gen-selfsigned.sh                    # or put your certificate in certs/
docker compose up -d --build
sudo ./scripts/harden-host.sh --ssh-from 10.0.0.0/8
```

## Scripts

| Script               | Purpose                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `install-host.sh`    | Prepare Ubuntu 26.04: Docker Engine + Compose, Asia/Dili time + NTP, sysctl, systemd units       |
| `harden-host.sh`     | ufw firewall, key-only SSH, fail2ban, unattended security updates                                |
| `init-env.sh`        | Create `.env` with generated secrets (refuses to overwrite)                                      |
| `init-backup-key.sh` | Create the backup passphrase and directories                                                     |
| `gen-selfsigned.sh`  | Self-signed TLS certificate with SANs (LAN installs)                                             |
| `backup.sh`          | Encrypted, verified backup of database + object storage + configuration; writes dashboard status |
| `verify-backup.sh`   | Restore drill into a scratch database, with content checks                                       |
| `restore.sh`         | Restore a backup into this (or a new) server                                                     |
| `update.sh`          | Backup → build/load → restart → wait healthy; keeps `:previous` images                           |
| `rollback.sh`        | Return to the previous images, optionally with the pre-update backup                             |
| `recover-admin.sh`   | Break-glass: reset an administrator's password / second factor                                   |
| `smoke-test.sh`      | Post-install self-test: HTTPS, API health, redirects, headers, Socket.IO, unpublished databases  |
| `status.sh`          | Health report: containers, endpoint, certificate, disk, backup                                   |
| `build-release.sh`   | Offline release bundle: deploy files + all Docker images in one archive                          |
| `load-images.sh`     | Load the bundle's images on an air-gapped server                                                 |
| `lib.sh`             | Shared helpers (sourced by the others)                                                           |

## Design notes

- **One public door.** Only nginx publishes ports. Data services live on an `internal` network. The API is also on the `app` network because it must reach LDAP, SMTP and webhooks.
- **Object storage** defaults to `STORAGE_DRIVER=fs`: AES-256-GCM encrypted files in the `objects` volume (one service fewer, trivial to back up). MinIO stopped publishing community images, so it is an optional profile that needs an image you supply (`MINIO_IMAGE`); any S3-compatible server works.
- **Secrets** are injected from `.env` (mode 600). The backup always includes `.env`, so backups are encrypted by default and `backup.sh` refuses to run without a passphrase.
- **Migrations** run in a one-shot `migrate` container before the API starts (`prisma migrate deploy`, then the idempotent seed); a failed migration keeps the old API from being replaced.
- **Images** are built from the repository root so the workspace packages (`@670pass/shared`, `@670pass/i18n`) are compiled in; `build-release.sh` exports them for offline sites.
- **Time zone** is Asia/Dili everywhere (host, containers, PostgreSQL log timestamps); instants are stored as UTC.
- **Hardening**: read-only root file systems, all capabilities dropped, `no-new-privileges`, resource-light defaults, log rotation.
