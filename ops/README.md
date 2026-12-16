# Digital Tax database backups

The Raspberry Pi workflow streams a PostgreSQL custom-format dump of `public` and `supabase_migrations` into an encrypted restic repository on a dedicated USB drive. It uses a single database snapshot; plaintext dump files are not written to disk. The dump requires permission to read all included tables. Restic cancels the backup if `pg_dump` fails. Failures appear in the systemd journal.

This is not a full Supabase project backup. It does not include other database schemas, global roles and their passwords, Supabase Storage objects, configuration, or application secrets. Review this scope whenever the app starts using other Supabase features. Keep the restic password and the application's `HMRC_TOKEN_ENCRYPTION_KEY` securely backed up separately from the Pi and USB; the database dump alone cannot decrypt HMRC tokens. CSV exports are not backups.

## Pi prerequisites

- Debian 13 packages `restic` and `postgresql-client-17`. The `pg_dump` major version must be at least the database server's major version.
- A persistent ext4 USB mount at `/mnt/digital-tax-backup`, configured with `nofail` so the Pi can boot without it. The script refuses to run unless the filesystem UUID matches `BACKUP_DRIVE_UUID`.
- An initialised restic repository at `/mnt/digital-tax-backup/digital-tax`; its password is in root-only `/etc/digital-tax-backup/restic-password`.
- Root-only `/etc/digital-tax-backup/pg_service.conf`, with the `[digital-tax-backup]` PostgreSQL connection parameters. Use the Supabase session pooler on port 5432 where direct IPv6 is unavailable; use `sslmode=verify-full` and Supabase's CA certificate. Keep credentials out of the repository, shell history and logs.
- Root-only `/etc/digital-tax-backup/config` containing `BACKUP_DRIVE_UUID=<USB filesystem UUID>`. It must be a systemd EnvironmentFile, not a shell script.

For the detailed official connection and recovery limitations, see [Supabase SSL guidance](https://supabase.com/docs/guides/platform/ssl-enforcement), [backup and restore](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore), and [restic backup documentation](https://restic.readthedocs.io/en/v0.18.0/040_backup.html).

## Install and run

After making the tracked files available on the Pi, from the project directory:

```sh
sudo install -m 0755 scripts/digital-tax-backup.sh /usr/local/sbin/digital-tax-backup
sudo install -m 0644 ops/systemd/digital-tax-backup.service /etc/systemd/system/
sudo install -m 0644 ops/systemd/digital-tax-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start digital-tax-backup.service
sudo systemctl status digital-tax-backup.service --no-pager
```

Confirm a new snapshot was created and the service completed successfully before enabling the daily schedule:

```sh
sudo systemctl enable --now digital-tax-backup.timer
systemctl list-timers digital-tax-backup.timer --no-pager
```

The timer runs at approximately 02:00 local time, with up to 15 minutes' random delay; a missed run is started when the Pi is next running. Check the journal and snapshot dates regularly:

```sh
sudo journalctl -u digital-tax-backup.service --since "7 days ago" --no-pager
sudo env RESTIC_REPOSITORY=/mnt/digital-tax-backup/digital-tax \
  RESTIC_PASSWORD_FILE=/etc/digital-tax-backup/restic-password restic snapshots
```

Before any restic command, verify that the expected USB UUID is mounted. A successful scheduled run is not an alert: monitor failures, stale snapshots, and free space. There is no automatic snapshot deletion or pruning; establish and verify a retention policy before the drive fills. Keep an additional protected copy in a separate physical location because the Pi and USB can be lost together.

On 16 November 2026, the operator confirmed a manual service run succeeded, enabled the timer and ran `restic check --read-data` without errors. The first scheduled execution and an isolated restore have not yet been verified.

The backup policy default is rolling retention of 35 daily, 8 weekly and 12 monthly snapshots. The script applies this policy with `restic forget --prune` after a successful database backup. This limits stale recovery copies, but it does not make them user-visible export files and it does not guarantee a backup is deleted at the exact time an account is closed. Account closure therefore requires live-data deletion and reapplication of the closure after any restore, as described in the Privacy Policy. Restic options and restore procedures must be rechecked before changing this default.

## Recovery verification

The documented recovery objectives for the current partial-dump design are:

- **Recovery Point Objective (RPO): 24 hours.** The free Supabase project has no managed backup/PITR service in this setup, and the USB workflow takes approximately daily snapshots. A database change made after the latest successful snapshot may not be recoverable.
- **Recovery Time Objective (RTO): 24 hours.** This is an operational restoration target, not a Supabase or third-party service-level guarantee. It depends on Pi, USB, network, credential and isolated-database availability.
- **Production safeguards:** SSL enforcement is enabled for the Supabase database connection, and the operational PostgreSQL connection should use `sslmode=verify-full`. Supabase remains the primary live database in London; the USB repository is an encrypted, separate recovery copy.

Run `restic check` against the mounted repository and test a restore to an isolated disposable database, never to the shared live database. Compare schema, permissions, row-level security, migration history and representative data, and verify that the application can use the restored data. Restore requires compatible PostgreSQL tools, roles/extensions and dependencies that are not included in this partial dump; follow the current Supabase recovery guidance and verify the actual target before running any restore. Record the result in [the testing plan](../testing.md). Do not mark recovery complete based only on a successful backup or `restic check`.

## Privacy, access, audit and incident procedures

- Treat the account database, decrypted HMRC data, HMRC tokens, NI numbers, tax records, exports and fraud-prevention diagnostics as restricted data. Database and operator access must be limited to the controller and explicitly authorized operators.
- Record only operation, UTC time, safe status and correlation identifiers in application logs. Do not log OAuth tokens, secrets, NI numbers, full payloads, descriptions, record contents or raw fraud-prevention values.
- Protected PM2/operator logs must have a bounded retention period and restricted filesystem access. Before production, define log retention, alerting, and who can approve access.
- For an access/export, correction or deletion request: verify identity, record the request and scope, verify that the requested account and user identifier match, respond within the UK GDPR one-month period (or document the lawful extension/clarification), provide a record export or correction evidence where applicable, and review statutory, legal-dispute and backup exceptions. Restriction means limiting processing to the minimum required while an exception or dispute is investigated.
- For suspected data loss or unauthorized access: preserve minimal safe evidence, contain the affected credentials or sessions, identify whether personal data may be involved, assess the risk, and notify the ICO and affected users when required. The ICO's current guidance gives a 72-hour reporting target for qualifying controller breaches; the operator must not wait for all facts before escalating.
- Restore or backup recovery must not restore closed account data without reapplying its closure. The closure procedure below is the live-database record of a verified closure; the operator must also record the completion and any backup/restoration exception.

## Operator-assisted account closure

Use [`scripts/digital-tax-account-close.sh`](../scripts/digital-tax-account-close.sh) only after identity verification and a decision on whether any statutory, dispute or other legal hold applies. The script deletes only live application data in the configured database. It does not delete the user's HMRC records, Auth0 identity or any provider account, and it cannot delete a snapshot that is already in the encrypted restic repository. Add the command to the closure record, including the verification date and exact app user identifier, but do not add credentials or taxpayer data to the repository.

The script requires `DB_CONNECTION_STRING`, accepts exactly one of `--auth-id` or `--email`, shows whether one account was found, and requires the literal `DELETE` confirmation. It removes submission evidence, import and history rows, records, record businesses, HMRC tokens and the app `users` row in a database transaction.

Run from a trusted operator shell:

```sh
DB_CONNECTION_STRING='<verified operator connection string>' \
  scripts/digital-tax-account-close.sh --auth-id 'Auth0 subject' DELETE
```

Or:

```sh
DB_CONNECTION_STRING='<verified operator connection string>' \
  scripts/digital-tax-account-close.sh --email 'verified@example.com' DELETE
```

After deletion, invalidate or transfer the operator decision through the support record. If a restore later returns the deleted account, re-run the closure procedure and record that this was applied after restoration.

## Application route diagnostics

These are manual diagnostics for the current Pi/PM2 Sandbox deployment, not automated monitoring or production-readiness evidence. Log access must be restricted to trusted operators. Do not paste logs into chat or tickets without reviewing and redacting them: other software, older application versions, proxy access logs, and HMRC fraud-header diagnostics may contain sensitive data. Never share credentials, tokens, NI numbers, record contents, or fraud-header values. HMRC says not to send fraud-prevention API logs to HMRC.

1. Sign in to the Pi as the user that runs PM2. Run `pm2 list` to identify the application name and check whether it is online and restarting. Do not run or share `pm2 env` or other environment dumps.
2. Replace `<app-name>` below with that name and inspect the recent error log locally:

   ```sh
   pm2 logs <app-name> --err --lines 100 --nostream
   ```

3. Look for `Digital record ... failed`, `HMRC ... failed`, `could not be completed`, or `invalid success response`. Record only the operation, time if available, HTTP status, safe HMRC error code and UUID-shaped correlation ID. A record database error is reported to the user as a failure; investigate database availability and permissions without copying queries, row data, or connection strings. An HMRC 401 may require the user to relink; other 4xx responses need the safe error and current HMRC contract checked. Repeated 5xx or network failures warrant checking service availability and the Pi's network.
4. If a submission response is unexpected or the connection fails after sending a request, its outcome is unknown. Retrieve the relevant summary or history and confirm the HMRC state before retrying; do not assume that a 502 means the submission failed.
5. After an application deployment, confirm that PM2 captures error output and that an authorized operator can read it using the command above. Use a disposable Sandbox account and an approved failure scenario for an end-to-end check; do not manufacture failures using customer records or tokens. Record only safe evidence in [the testing plan](../testing.md).

PM2 logs may lack timestamps unless configured, may contain output from other application paths, and can grow without a retention policy. Establish protected log retention, monitoring and alerts, access auditing, incident response, and support procedures before Production. These are still open in the implementation and record-keeping plans. See [PM2 log management](https://pm2.keymetrics.io/docs/usage/log-management/) for its options.
