# Installing 670PASS on Ubuntu Server 26.04 LTS

This guide takes a blank server to a running, hardened 670PASS system. Allow about two hours the first time. Everything runs in Docker; the only things installed on the host are Docker, a firewall and the scripts in `deploy/`.

> **Who this is for:** the IT officer who owns the server. No development tools are needed on the server.

## 1. What you need

| Item        | Minimum (≤ 5,000 cards)          | Recommended (≤ 50,000 cards)               |
| ----------- | -------------------------------- | ------------------------------------------ |
| CPU / RAM   | 4 cores / 8 GB                   | 8 cores / 16 GB                            |
| Disk        | 100 GB SSD                       | 500 GB SSD (+ a **separate** backup disk)  |
| OS          | Ubuntu Server 26.04 LTS, 64-bit  | same                                       |
| Network     | 1 fixed IP, a DNS name           | same, plus a UPS for the server and switch |
| Certificate | self-signed (LAN) or your own CA | certificate from your organisation's CA    |

Decide **before installing**:

1. **The DNS name** users, QR scanners and print PCs will use, e.g. `670pass.ministry.local`. It goes into the certificate, into every QR code's verification link and into the print agents. Changing it later means re-issuing the certificate and re-pairing agents.
2. **Disk encryption.** The system stores national IDs and photographs. Choose _LUKS full-disk encryption_ in the Ubuntu installer (guided storage → "Encrypt the LVM group with LUKS"). It cannot be added later without reinstalling.
3. **Where backups go.** A second physical disk, a USB drive or a network share that is _not_ on the same machine. A backup on the same disk as the data is not a backup.

## 2. Install Ubuntu

Install Ubuntu Server 26.04 LTS (minimal, OpenSSH server enabled, no extra snaps). Create an administrator account, then log in over SSH **with a key** (`ssh-copy-id admin@server`) — the hardening step turns password logins off.

## 3. Get the 670PASS release onto the server

**Online server** (has a copy of the repository or a release bundle):

```bash
sudo mkdir -p /opt/670pass && sudo chown "$USER" /opt/670pass
git clone <your-repository-url> /opt/670pass      # or copy the checkout
cd /opt/670pass/deploy
```

**Air-gapped server** (no internet): on a build machine run `./deploy/scripts/build-release.sh 1.0.0`; copy `release/670pass-1.0.0.tar.gz` and its `.sha256` to the server (USB), then

```bash
sha256sum -c 670pass-1.0.0.tar.gz.sha256
sudo mkdir -p /opt/670pass && sudo tar -C /opt/670pass --strip-components=1 -xzf 670pass-1.0.0.tar.gz
cd /opt/670pass                      # in a bundle the deploy files are at the top level
./scripts/load-images.sh             # loads the Docker images that ship inside the bundle
```

(In a repository checkout the same files live in `/opt/670pass/deploy`; every command below is run from that folder.)

## 4. Prepare the host

```bash
sudo ./scripts/install-host.sh              # add --offline on an air-gapped server
```

This installs Docker Engine + Compose, sets the time zone to **Asia/Dili** and NTP (chrony) — an accurate clock matters for sign-in tokens and authenticator codes — applies kernel settings, and installs the systemd units (stack start at boot, daily backup, monthly restore drill).

## 5. Configure

```bash
sudo ./scripts/init-env.sh --server-name 670pass.ministry.local
```

It writes `deploy/.env` (mode 600) with fresh random passwords and keys and **prints the initial administrator password once**. Then:

> ⚠️ **Copy `MASTER_KEY` to a safe place _offline_** (a sealed envelope in the safe, a password manager).
> `grep '^MASTER_KEY=' .env`
> It encrypts national ID numbers, authenticator secrets and QR signing keys. **Without it a backup cannot be used.**

Create the backup passphrase and folders:

```bash
sudo ./scripts/init-backup-key.sh
```

Print the passphrase, store it offline next to the `MASTER_KEY`. Backups are always encrypted with it.

Optionally edit `.env` (e.g. `SMTP_URL` for the 08:00 digest e-mail, `BIND_ADDRESS` to listen on one interface only, `SEED_ORG_NAME`/`SEED_ID_PREFIX` before the _first_ start).

## 6. TLS certificate

Pick one:

- **Self-signed (LAN, quickest):** `./scripts/gen-selfsigned.sh --ip 10.0.0.20`. Browsers will warn until the certificate (`certs/fullchain.pem`) is installed as a trusted root on the PCs (Group Policy → _Trusted Root Certification Authorities_). The script prints the certificate's SHA-256 fingerprint, which print agents can pin instead.
- **Your organisation's CA (recommended):** create a CSR for the DNS name, have it signed, then place the **full chain** (server certificate first) at `deploy/certs/fullchain.pem` and the private key at `deploy/certs/privkey.pem`. The key must be readable by group 101 and nobody else: `sudo chgrp 101 certs/privkey.pem && sudo chmod 640 certs/privkey.pem`.
- **Public CA / Let's Encrypt:** only if the server is reachable from the internet; run your ACME client outside this stack and point `TLS_DIR` at its output.

After renewing a certificate: `docker compose exec nginx nginx -s reload`.

## 7. Start

```bash
docker compose up -d --build        # air-gapped bundle: docker compose up -d --no-build
docker compose ps
```

The first start builds the images (several minutes), runs the database migrations and the seed, and brings the services up in order. When `docker compose ps` shows every service `healthy`:

```bash
./scripts/status.sh          # health report
./scripts/smoke-test.sh      # self-test: HTTPS, API, redirects, security headers, Socket.IO, closed ports
```

Open `https://670pass.ministry.local`, sign in as `admin` with the printed password and choose a new one. Then **remove `SEED_ADMIN_PASSWORD` from `.env`**.

## 8. Harden the host

Make sure your SSH key works, then:

```bash
sudo ./scripts/harden-host.sh --ssh-from 10.0.0.0/8     # your admin network
```

It enables the firewall (SSH from your admin network, 80, 443), key-only SSH without root login, fail2ban, and automatic security updates (reboot only at 03:30 Dili time and only when nobody is logged in). If no SSH key is found it refuses to disable password logins rather than lock you out.

## 9. First configuration in the application

1. **Settings → Organisation:** name, logo, colours. **Verification base URL:** `https://670pass.ministry.local/verify` (needed before QR codes can be generated).
2. **Settings → Licence:** copy the _hardware fingerprint_ shown there to your 670PASS vendor; upload the `.lic` file you receive. Without a licence the system runs in evaluation mode (25 active profiles). The licence is bound to this server's `/etc/machine-id`; do **not** clone the VM.
3. **Departments, users, roles.** Create real administrator accounts, enable two-factor authentication for them, keep the seeded `admin` for emergencies.
4. **Print stations:** follow the [Windows Print Agent guide](windows-print-agent.md).
5. **Take a first backup and prove it works:**
   ```bash
   sudo ./scripts/backup.sh
   sudo ./scripts/verify-backup.sh
   ```

## 10. What listens where

| Port       | Service                        | Reachable from                            |
| ---------- | ------------------------------ | ----------------------------------------- |
| 80 / tcp   | nginx → redirects to HTTPS     | users, print PCs                          |
| 443 / tcp  | nginx → web UI, API, Socket.IO | users, QR scanners, print PCs             |
| 22 / tcp   | SSH                            | admin network only                        |
| 5432, 6379 | PostgreSQL, Redis              | **nobody** — internal Docker network only |

Outbound connections the API may need: your LDAP/AD server, your SMTP relay, HRIS/CRM webhooks (all optional, configured in the application).

## 11. Installed layout

```
/opt/670pass/deploy/            scripts, compose file, .env (secret), certs/ (secret), config/
/etc/670pass/backup.passphrase  backup encryption passphrase (secret, mode 600)
/var/backups/670pass/           encrypted backups + status/status.json (read by the dashboard)
docker volumes                  670pass_pgdata, 670pass_redisdata, 670pass_objects
/etc/systemd/system/670pass*    start at boot, backup timer, restore-drill timer
```

Continue with the [operations runbook](operations.md).
