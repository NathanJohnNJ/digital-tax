#!/bin/sh
set -eu

if [ "${DB_CONNECTION_STRING:-}" = "" ]; then
  echo "Account closure stopped: DB_CONNECTION_STRING is required." >&2
  exit 1
fi

selector=""
value=""
if [ "${1:-}" = "--auth-id" ] && [ -n "${2:-}" ]; then
  selector="auth_id"
  value=$2
  shift 2
elif [ "${1:-}" = "--email" ] && [ -n "${2:-}" ]; then
  selector="email"
  value=$2
  shift 2
else
  echo "Usage: scripts/digital-tax-account-close.sh (--auth-id AUTH0_SUBJECT | --email EMAIL) DELETE" >&2
  exit 1
fi

if [ "${1:-}" != "DELETE" ]; then
  echo "Account closure stopped: pass the literal DELETE confirmation." >&2
  exit 1
fi

if [ "$selector" = "auth_id" ]; then
  matches=$(psql "$DB_CONNECTION_STRING" -X -v ON_ERROR_STOP=1 -v auth_id="$value" -tA -c \
    "SELECT id::text FROM public.users WHERE auth_id = :'auth_id' LIMIT 2")
else
  matches=$(psql "$DB_CONNECTION_STRING" -X -v ON_ERROR_STOP=1 -v email="$value" -tA -c \
    "SELECT id::text FROM public.users WHERE email = :'email' LIMIT 2")
fi

if [ -z "$matches" ]; then
  echo "Account closure stopped: no matching app account found." >&2
  exit 1
fi

case "$matches" in
  *"
"*) echo "Account closure stopped: more than one app account matched." >&2; exit 1 ;;
esac
user_id=$matches

echo "Deleting live application data for app user id $user_id."

psql "$DB_CONNECTION_STRING" -X -v ON_ERROR_STOP=1 -v user_id="$user_id" <<'SQL'
BEGIN;
DELETE FROM public.record_submission_items WHERE user_id = :user_id;
DELETE FROM public.digital_record_history WHERE user_id = :user_id;
DELETE FROM public.record_import_rows WHERE user_id = :user_id;
DELETE FROM public.bsas_adjustment_submissions WHERE user_id = :user_id;
DELETE FROM public.record_accounting_type_submissions WHERE user_id = :user_id;
DELETE FROM public.record_quarterly_type_submissions WHERE user_id = :user_id;
DELETE FROM public.record_annual_submissions WHERE user_id = :user_id;
DELETE FROM public.record_foreign_property_creations WHERE user_id = :user_id;
DELETE FROM public.record_submission_snapshots WHERE user_id = :user_id;
DELETE FROM public.record_import_batches WHERE user_id = :user_id;
DELETE FROM public.digital_records WHERE user_id = :user_id;
DELETE FROM public.record_businesses WHERE user_id = :user_id;
DELETE FROM public.hmrc_user_tokens WHERE user_id = :user_id;
DELETE FROM public.users WHERE id = :user_id;
COMMIT;
SQL

remaining=$(psql "$DB_CONNECTION_STRING" -X -v ON_ERROR_STOP=1 -tA -c \
  "SELECT count(*) FROM public.users WHERE id = $user_id")
if [ "$remaining" != "0" ]; then
  echo "Account closure verification failed: app user row remains." >&2
  exit 1
fi

echo "Live application account data deleted; verify provider/backup exceptions separately."
