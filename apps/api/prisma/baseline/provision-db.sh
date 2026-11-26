#!/bin/sh
# Runs INSIDE the postgres container (has psql).
# Provisions protected roles + baseline schema on a fresh database, mirroring
# apps/api/test/fixtures/postgres-init.sql + postgres-baseline.sql.
# Idempotent: safe to run repeatedly; never drops anything.
set -e

export PGHOST="${PGHOST:-db}"
CONN="-U ${POSTGRES_USER:?POSTGRES_USER required}"
# Provide the superuser password non-interactively
export PGPASSWORD="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD required}"

OWNER_ROLE="metrivo_dev_owner"
MIGRATOR_ROLE="metrivo_dev_migrator"
APP_ROLE="${APP_DB_USER:-metrivo}"
APP_PASSWORD="${APP_PASSWORD:?APP_PASSWORD required}"
MIGRATOR_PASSWORD="${MIGRATOR_PASSWORD:?MIGRATOR_PASSWORD required}"

case "$APP_ROLE" in
  ""|*[!a-zA-Z0-9_]*)
    echo "APP_DB_USER must contain only letters, numbers, and underscores." >&2
    exit 1
    ;;
esac

# Connection as the LOGIN migrator role (used to apply migrations via SET ROLE)
MIGRATOR_CONN="-U ${MIGRATOR_ROLE}"
export MIGRATOR_PASSWORD_ENV="$MIGRATOR_PASSWORD"

if ! psql $CONN -d postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname='${OWNER_ROLE}'" | grep -q 1; then
  psql $CONN -d postgres -c "CREATE ROLE ${OWNER_ROLE} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT"
fi
if ! psql $CONN -d postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname='${MIGRATOR_ROLE}'" | grep -q 1; then
  SAFE_MIG_PW="$(printf '%s' "$MIGRATOR_PASSWORD" | sed "s/'/''/g")"
  psql $CONN -d postgres -c "CREATE ROLE ${MIGRATOR_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${SAFE_MIG_PW}'"
fi
if ! psql $CONN -d postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname='${APP_ROLE}'" | grep -q 1; then
  # Password escaped for a single-quoted SQL literal
  SAFE_PW="$(printf '%s' "$APP_PASSWORD" | sed "s/'/''/g")"
  psql $CONN -d postgres -c "CREATE ROLE ${APP_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${SAFE_PW}'"
fi

psql $CONN -d postgres <<'SQL'
GRANT metrivo_dev_owner TO metrivo_dev_migrator;
SELECT 'CREATE DATABASE metrivo_prod OWNER metrivo_dev_owner'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'metrivo_prod') \gexec
ALTER DATABASE metrivo_prod OWNER TO metrivo_dev_owner;
SQL

psql $CONN -d metrivo_prod <<'SQL'
ALTER SCHEMA public OWNER TO metrivo_dev_owner;
GRANT CONNECT ON DATABASE metrivo_prod TO metrivo_dev_migrator;
GRANT CONNECT ON DATABASE metrivo_prod TO metrivo;
SQL

BASELINE_STATE="$(PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN -d metrivo_prod -qAtc \
  "SET ROLE ${OWNER_ROLE};
   SELECT CASE
     WHEN to_regclass('public.\"User\"') IS NULL
      AND to_regclass('public.\"Tenant\"') IS NULL
      AND to_regclass('public.\"Branch\"') IS NULL
      AND to_regclass('public.\"TenantMembership\"') IS NULL
      AND to_regclass('public.\"Role\"') IS NULL
      AND to_regclass('public.\"TenantPermission\"') IS NULL
      AND to_regclass('public.\"TenantRolePermission\"') IS NULL
      AND to_regclass('public.\"MembershipRole\"') IS NULL
      AND to_regclass('public.\"PlatformRole\"') IS NULL
      AND to_regclass('public.\"PlatformPermission\"') IS NULL
      AND to_regclass('public.\"UserPlatformRole\"') IS NULL
      AND to_regclass('public.\"PlatformRolePermission\"') IS NULL
      AND to_regclass('public.\"SupportAccessAuditLog\"') IS NULL THEN 'empty'
     WHEN to_regclass('public.\"User\"') IS NOT NULL
      AND to_regclass('public.\"Tenant\"') IS NOT NULL
      AND to_regclass('public.\"Branch\"') IS NOT NULL
      AND to_regclass('public.\"TenantMembership\"') IS NOT NULL
      AND to_regclass('public.\"Role\"') IS NOT NULL
      AND to_regclass('public.\"TenantPermission\"') IS NOT NULL
      AND to_regclass('public.\"TenantRolePermission\"') IS NOT NULL
      AND to_regclass('public.\"MembershipRole\"') IS NOT NULL
      AND to_regclass('public.\"PlatformRole\"') IS NOT NULL
      AND to_regclass('public.\"PlatformPermission\"') IS NOT NULL
      AND to_regclass('public.\"UserPlatformRole\"') IS NOT NULL
      AND to_regclass('public.\"PlatformRolePermission\"') IS NOT NULL
      AND to_regclass('public.\"SupportAccessAuditLog\"') IS NOT NULL THEN 'complete'
     ELSE 'partial'
   END")"

case "$BASELINE_STATE" in
  empty)
    PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN -d metrivo_prod -v ON_ERROR_STOP=1 \
      -c "SET ROLE ${OWNER_ROLE}" \
      -f /workspace/prisma/baseline/baseline.sql
    ;;
  complete)
    echo "  skip baseline (already applied)"
    ;;
  *)
    echo "Refusing to apply migrations: baseline schema is partial."
    exit 1
    ;;
esac

# --- Apply every Prisma migration as the protected owner role ---
# Same flow as apps/api/test/run-postgres-integration.cjs.
# Track each in _prisma_migrations so future `prisma migrate deploy` runs
# report up-to-date.
PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN -d metrivo_prod -v ON_ERROR_STOP=1 \
  -c "SET ROLE ${OWNER_ROLE}" -c \
  "CREATE TABLE IF NOT EXISTS \"_prisma_migrations\" (id VARCHAR(36) PRIMARY KEY, checksum VARCHAR(64) NOT NULL, finished_at TIMESTAMPTZ(6), migration_name VARCHAR(255) NOT NULL UNIQUE, logs TEXT, rolled_back_at TIMESTAMPTZ(6), started_at TIMESTAMPTZ(6) NOT NULL, applied_steps_count INTEGER NOT NULL DEFAULT 0, name VARCHAR(255));" >/dev/null

for dir in /workspace/prisma/migrations/*/; do
  name="$(basename "$dir")"
  APPLIED="$(PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN -d metrivo_prod -qAtc \
    "SET ROLE ${OWNER_ROLE}; SELECT 1 FROM \"_prisma_migrations\" WHERE migration_name='${name}' AND finished_at IS NOT NULL")" || APPLIED=""
  if [ "$APPLIED" = "1" ]; then
    echo "  skip ${name} (already applied)"
    continue
  fi
  echo "  applying migration ${name}"
  PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN -d metrivo_prod -v ON_ERROR_STOP=1 \
    -c "SET ROLE ${OWNER_ROLE}" -f "${dir}migration.sql"
  CHECKSUM="$(sha256sum "${dir}migration.sql" | awk '{print $1}')"
  PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN -d metrivo_prod -v ON_ERROR_STOP=1 \
    -c "SET ROLE ${OWNER_ROLE}" \
    -c "INSERT INTO \"_prisma_migrations\" (id, checksum, migration_name, started_at, finished_at, applied_steps_count) VALUES (gen_random_uuid()::text, '${CHECKSUM}', '${name}', now(), now(), 1)" >/dev/null
done

# Grant the app role access after migrations create their tables and sequences.
PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN -d metrivo_prod \
  -v ON_ERROR_STOP=1 \
  -c "SET ROLE metrivo_dev_owner;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE};
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};
      GRANT USAGE ON SCHEMA public TO ${APP_ROLE};"

echo "provision-db.sh: done."
