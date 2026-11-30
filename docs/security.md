# 670PASS security model and hardening checklist

This page explains what protects the data and what the administrator must keep protected. Use the checklist in §6 at commissioning and after major changes.

## 1. Where sensitive data lives

| Data                                                                     | Where                  | Protection                                                                                                                                          |
| ------------------------------------------------------------------------ | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| National ID numbers, TOTP secrets, LDAP/webhook secrets, QR signing keys | PostgreSQL             | AES-256-GCM per field, key derived from `MASTER_KEY` (never stored in the database)                                                                 |
| Portraits, signatures, handover proofs, rendered card artwork            | `objects` volume       | AES-256-GCM per object by the API before upload; the volume holds ciphertext only                                                                   |
| Passwords                                                                | PostgreSQL             | Argon2id; account lock-out after repeated failures (Redis)                                                                                          |
| Audit trail                                                              | PostgreSQL             | SHA-256 hash chain written in the same transaction as the change; _Audit → Verify hash chain_ detects any edit or deletion                          |
| Backups                                                                  | `/var/backups/670pass` | AES-256 (gpg symmetric) with the backup passphrase; contain `.env` and therefore `MASTER_KEY`                                                       |
| Print-agent token                                                        | Windows PC             | DPAPI (machine scope) in a folder only SYSTEM/Administrators can read; the server stores only its hash                                              |
| Card artwork in transit to a printer                                     | HTTPS                  | Short-lived (10 min) HMAC-signed links, SHA-256 verified by the agent, wiped from the server when the job ends and from agent memory after printing |

## 2. The secrets you must protect

| Secret            | Impact if **lost**                        | Impact if **leaked**                                |
| ----------------- | ----------------------------------------- | --------------------------------------------------- |
| `MASTER_KEY`      | Encrypted data and all backups unreadable | Anyone with a database copy can read national IDs   |
| Backup passphrase | Backups cannot be opened                  | Anyone with a backup file can read everything in it |
| `.env`            | Rebuild from backup                       | Database/Redis access, token signing                |
| TLS private key   | Re-issue certificate                      | Impersonation of the server on the LAN              |
| `/etc/machine-id` | Licence no longer matches                 | —                                                   |

Keep `MASTER_KEY` and the passphrase **offline and separate from the backup media**. Two people should know where they are.

## 3. Network design

- Only **nginx** is published (80 → redirect, 443). PostgreSQL and Redis sit on an internal Docker network (`internal: true`) with no route out or in.
- TLS 1.2/1.3 with forward-secret AEAD suites; HSTS; the API sets `Secure`, `HttpOnly`, `SameSite=Strict` cookies and trusts exactly one proxy hop for client addresses.
- Requests for any host name other than the configured one are dropped (`444`). Swagger (`/api/docs`) answers only on private address ranges.
- Rate limits at the proxy (login endpoints 30/min per address, API 30/s) in front of the application's own throttling and account lock-out.
- Containers run with all Linux capabilities dropped, `no-new-privileges`, read-only root file systems (API, web, nginx) and non-root users where the image allows.
- Print agents connect **outbound** to 443 only; no inbound firewall rule is needed on the printing PC.

## 4. Roles and accountability

- Maker-checker: the person who prepares a card cannot approve it. Reprints, revocations and licence uploads need their own permissions.
- Every administrative action is in the audit log with user, address and before/after values; break-glass recovery appears as `system:recovery`.
- Give each administrator a personal account with two-factor authentication. Keep the seeded `admin` for emergencies only, with a long password stored in the safe.

## 5. Data-protection notes

- QR codes carry an opaque token or a signed payload — never an employee/member number or ID.
- A failed signature never displays identity data in the offline verifier.
- Retention: set organisational retention rules for people and audit data; the application keeps audit records for the life of the system (they are the evidence).
- Backups and their copies are personal data: store them under the same access rules as the server and destroy retired media.

## 6. Commissioning checklist

**Host**

- [ ] Full-disk encryption (LUKS) enabled at OS install
- [ ] `harden-host.sh` run: ufw active, key-only SSH, fail2ban, unattended upgrades
- [ ] Time zone `Asia/Dili`, `chronyc tracking` shows a synchronised clock
- [ ] Server in a locked room, on a UPS; BIOS/UEFI password; boot only from the system disk

**Secrets**

- [ ] `MASTER_KEY` and the backup passphrase stored offline (two copies, two places)
- [ ] `.env` is mode 600, owned by root; `SEED_ADMIN_PASSWORD` removed after first login
- [ ] TLS private key readable only by root and group 101

**Application**

- [ ] Seeded `admin` password changed; personal admin accounts created with two-factor authentication
- [ ] Verification base URL set; a test QR code verifies on a phone
- [ ] Licence installed (bound to this server)
- [ ] Departments, roles and approvers set up; maker ≠ checker confirmed with a test card

**Backups**

- [ ] First backup completed, `verify-backup.sh` passed, dashboard shows _OK_
- [ ] Second copy configured (`BACKUP_COPY_DIR` / `BACKUP_RSYNC_TARGET`)
- [ ] A real restore tested on a spare machine

**Print agents**

- [ ] Each PC: certificate trusted (or pinned), station _Online_, calibration done, test card printed
- [ ] Agent data folder restricted to SYSTEM/Administrators (done by the installer)

## 7. Reporting a vulnerability

Report suspected vulnerabilities to your 670PASS vendor privately, with the version (`docker compose images`) and steps to reproduce. Do not post details publicly or in tickets that other customers can read.
