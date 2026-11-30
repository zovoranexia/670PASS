# 670PASS operations runbook

Everything here is run on the server, from the `deploy/` folder, as an administrator (`sudo` where shown).

## 1. The routine

| When          | What                                                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every morning | Dashboard → **Backup Health** shows _OK_ and "last backup < 36 h". Print agents are _Online_.                                                     |
| Weekly        | `./scripts/status.sh` — containers, certificate days left, disk usage, last backup.                                                               |
| Monthly       | The restore drill runs by itself (1st, 04:30 Dili). Check it: `systemctl status 670pass-verify-backup`.                                           |
| Quarterly     | Copy a backup **plus the offline `MASTER_KEY` and passphrase** to the off-site safe. Test a real restore on a spare machine at least once a year. |
| Before expiry | TLS certificate (status.sh warns at 30 days); licence (dashboard shows the expiry).                                                               |

## 2. Status and logs

```bash
./scripts/status.sh                       # one-screen health report (exit code 1 when something needs attention)
docker compose ps                         # container state and health
docker compose logs --tail 100 -f api     # follow one service: api, web, nginx, postgres, redis
docker compose logs --since 1h migrate    # what the last start-up migration did
journalctl -u 670pass-backup -n 50        # last backup run
```

Container logs rotate automatically (5 × 10 MB per container). Access logs record the request path **without** query strings, so signed print links and tokens never reach a log.

## 3. Start, stop, restart

```bash
sudo systemctl stop 670pass         # stop everything (data stays in the Docker volumes)
sudo systemctl start 670pass
docker compose restart api          # restart one service
```

The stack starts by itself at boot (`670pass.service`) and Docker restarts crashed containers.

## 4. Backups

**What a backup contains** (one file, encrypted with AES-256 using the passphrase in `/etc/670pass/backup.passphrase`):

- the PostgreSQL database (all business data and the audit log),
- the object store (the `objects` volume: portraits, signatures, handover proofs — already encrypted by the application),
- `.env` (including `MASTER_KEY`), `config/` and the TLS certificate.

Redis is **not** backed up: it only holds queues and login counters.

**Schedule:** daily 02:00 Dili time (`670pass-backup.timer`), kept 30 days (always at least the newest three). Each run verifies the archive (decrypts it, lists it, runs `pg_restore --list`) and writes `status/status.json`, which the dashboard shows.

```bash
sudo ./scripts/backup.sh                       # run one now
sudo systemctl list-timers '670pass*'          # when the next ones run
ls -lh /var/backups/670pass/
```

**Second copy.** Set `BACKUP_COPY_DIR` (a mounted share or USB disk) and/or `BACKUP_RSYNC_TARGET` (`user@host:/path/`) in `.env`; every backup is copied there too.

**Prove it works (restore drill)** — restores the newest backup into a throw-away database, never touching production:

```bash
sudo ./scripts/verify-backup.sh                          # newest backup
sudo ./scripts/verify-backup.sh /var/backups/670pass/670pass-20261201-020000.tar.gz.gpg
```

## 5. Restoring

> Restoring **replaces** the database and stored files. Take a fresh backup first if the current state matters.

**Same server, bad data or damage:**

```bash
sudo ./scripts/restore.sh /var/backups/670pass/670pass-<timestamp>.tar.gz.gpg
```

You must type `RESTORE` to confirm. The stack is stopped, the database and bucket are restored, the stack restarts. Print agents reconnect on their own.

**A new server after a disaster:**

1. Install the host and copy the release as in the [installation guide](deployment-ubuntu-26.04.md) (steps 1–4). **Do not** run `init-env.sh`.
2. Create `/etc/670pass/backup.passphrase` containing the offline passphrase (mode 600) and copy the backup file to the server.
3. `sudo ./scripts/restore.sh <backup> --use-archived-env --restore-config` — restores `.env` (and with it the original `MASTER_KEY`), config and certificate.
4. Re-point the DNS name at the new server. The **licence is bound to the hardware**: send the vendor the new fingerprint (Settings → Licence) for a replacement `.lic`; until then the system runs in evaluation mode.
5. Sign in, check **Audit → Verify hash chain**, and confirm the print agents show _Online_.

`restore.sh` refuses to continue when the current `MASTER_KEY` differs from the one the backup was made with (the data would be undecryptable) unless you pass `--use-archived-env`.

## 6. Updating

```bash
cd /opt/670pass/deploy
git pull                                   # or unpack the new release bundle over the old folder
sudo ./scripts/update.sh                   # backup → build → restart → wait until healthy
```

Air-gapped: unpack the new bundle, `./scripts/load-images.sh`, then `sudo ./scripts/update.sh --no-build`.

The update takes a verified backup first, keeps the running images as `:previous`, and applies database migrations automatically before the API starts. If the new version does not become healthy:

```bash
sudo ./scripts/rollback.sh               # old images (when the migrations are backward compatible)
sudo ./scripts/rollback.sh --restore     # old images AND the pre-update backup (loses data entered since)
```

Update the **Windows print agents** after the server (they keep working across minor versions; see the [agent guide](windows-print-agent.md)).

## 7. Accounts and access

**An administrator is locked out / lost their authenticator / forgot the password** (and no other administrator can reset it in the UI):

```bash
./scripts/recover-admin.sh admin                 # new random password, shown once
./scripts/recover-admin.sh admin --reset-mfa     # also removes the second factor
```

The account must change the password at next sign-in; the action is recorded in the audit log as `system:recovery`.

**Leaving staff:** deactivate the user (Users); their sessions end at once. Rotate nothing else.

## 8. Secrets and rotation

| Secret              | Rotate when             | How                                                                                                                           |
| ------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `JWT_ACCESS_SECRET` | suspected leak / yearly | Edit `.env`, `docker compose up -d api`. All users must sign in again.                                                        |
| `POSTGRES_PASSWORD` | staff change / yearly   | `docker compose exec postgres psql -U pass670 -c "ALTER USER pass670 PASSWORD '<new>'"`, edit `.env`, `docker compose up -d`. |
| `REDIS_PASSWORD`    | staff change            | Edit `.env`, `docker compose up -d --force-recreate redis api migrate`.                                                       |
| backup passphrase   | staff change            | `init-backup-key.sh --force`. **Keep the old one** to open old backups.                                                       |
| TLS certificate     | before expiry           | Replace `certs/fullchain.pem` + `privkey.pem`, then `docker compose exec nginx nginx -s reload`.                              |
| `MASTER_KEY`        | **never in place**      | Changing it makes existing encrypted data unreadable. Plan a re-encryption project with the vendor.                           |

## 9. Disk space

- `docker system df` shows image/volume usage; `docker image prune -f` removes dangling images.
- Database and object growth: watch `df -h` (status.sh warns at 85 %). Grow the LVM volume before it fills; PostgreSQL stops accepting writes on a full disk.
- Backups: lower `BACKUP_RETENTION_DAYS` or move `BACKUP_DIR` to a bigger disk (`BACKUP_DIR` is read by both the scripts and the dashboard).

## 10. Troubleshooting

| Symptom                                                      | Look at / do                                                                                                                                       |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser shows "502 Bad Gateway"                              | `docker compose ps` — `api` or `web` unhealthy? `docker compose logs --tail 80 api`.                                                               |
| `docker compose up` says "variable is not set"               | `.env` is missing or incomplete: `init-env.sh` (new install) or compare with `.env.example`.                                                       |
| `api` restarts, log says "Invalid environment configuration" | The message names the bad variable (e.g. `MASTER_KEY must be 32 random bytes encoded as base64`). Fix `.env`.                                      |
| `migrate` exited with an error                               | `docker compose logs migrate`. The API will not start until migrations succeed; fix the cause, then `docker compose up -d`.                        |
| Users see a certificate warning                              | The certificate is self-signed or the CA is not trusted on that PC; or it expired (`status.sh`).                                                   |
| Dashboard "Backup Health" = unknown / failed                 | `journalctl -u 670pass-backup -n 80`; run `sudo ./scripts/backup.sh` by hand to see the error.                                                     |
| Print agent _Offline_                                        | On the print PC: tray icon colour, Event Log; from the PC `curl -k https://<server>/api/v1/health`; see the [agent guide](windows-print-agent.md). |
| "Licence: hardware mismatch"                                 | The VM was cloned/moved or `/etc/machine-id` changed. Get a new licence for the new fingerprint.                                                   |
| Clock drift (TOTP codes rejected)                            | `chronyc tracking`; fix NTP.                                                                                                                       |

## 11. Disaster-recovery checklist (print and keep next to the safe)

- [ ] Offline copy of `MASTER_KEY` (and `.env`)
- [ ] Offline copy of the backup passphrase
- [ ] A recent backup file stored off the server (and off the building)
- [ ] The release bundle of the installed version
- [ ] Vendor contact for a replacement licence
- [ ] Last successful restore-drill date: ____________
