#!/bin/sh
# Runs INSIDE the postgres container (has psql).
# Provisions protected roles + baseline schema on a fresh database, mirroring
# apps/api/test/fixtures/postgres-init.sql + postgres-baseline.sql.
# Idempotent: safe to run repeatedly; never drops anything.
set -eu

export PGHOST="${PGHOST:-db}"
CONN="-U ${POSTGRES_USER:?POSTGRES_USER required}"
# Provide the superuser password non-interactively
export PGPASSWORD="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD required}"

OWNER_ROLE="metrivo_dev_owner"
MIGRATOR_ROLE="metrivo_dev_migrator"
APP_ROLE="${APP_DB_USER:?APP_DB_USER required}"
APP_PASSWORD="${APP_PASSWORD:?APP_PASSWORD required}"
MIGRATOR_PASSWORD="${MIGRATOR_PASSWORD:?MIGRATOR_PASSWORD required}"

case "$POSTGRES_USER" in
  ""|*[!a-zA-Z0-9_]*)
    echo "POSTGRES_USER must contain only letters, numbers, and underscores." >&2
    exit 1
    ;;
esac
case "$POSTGRES_DB" in
  ""|*[!a-zA-Z0-9_]*)
    echo "POSTGRES_DB must contain only letters, numbers, and underscores." >&2
    exit 1
    ;;
esac
case "$APP_ROLE" in
  ""|*[!a-zA-Z0-9_]*)
    echo "APP_DB_USER must contain only letters, numbers, and underscores." >&2
    exit 1
    ;;
esac
if [ "$APP_ROLE" = "$POSTGRES_USER" ] ||
  [ "$APP_ROLE" = "$OWNER_ROLE" ] ||
  [ "$APP_ROLE" = "$MIGRATOR_ROLE" ]; then
  echo "APP_DB_USER must be distinct from administrator and migration roles." >&2
  exit 1
fi
if [ "$APP_PASSWORD" = "$POSTGRES_PASSWORD" ]; then
  echo "APP_PASSWORD must be different from POSTGRES_PASSWORD." >&2
  exit 1
fi
if [ "$MIGRATOR_PASSWORD" = "$POSTGRES_PASSWORD" ] ||
  [ "$MIGRATOR_PASSWORD" = "$APP_PASSWORD" ]; then
  echo "MIGRATOR_PASSWORD must be different from administrator and app passwords." >&2
  exit 1
fi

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

APP_ROLE_FLAGS="$(psql $CONN -d postgres -qAtc \
  "SELECT rolsuper::text || ':' || rolcreatedb::text || ':' ||
          rolcreaterole::text || ':' || rolreplication::text || ':' ||
          rolbypassrls::text || ':' || rolinherit::text || ':' ||
          rolcanlogin::text
   FROM pg_roles WHERE rolname='${APP_ROLE}'")"
if [ "$APP_ROLE_FLAGS" != "false:false:false:false:false:false:true" ]; then
  echo "APP_DB_USER must be LOGIN, NOINHERIT, and have no elevated PostgreSQL attributes." >&2
  exit 1
fi

APP_ROLE_HAS_ELEVATED_MEMBERSHIP="$(psql $CONN -d postgres -qAtc \
  "SELECT EXISTS (
     SELECT 1
     FROM pg_auth_members
     WHERE member = (SELECT oid FROM pg_roles WHERE rolname='${APP_ROLE}')
   )")"
if [ "$APP_ROLE_HAS_ELEVATED_MEMBERSHIP" = "t" ]; then
  echo "APP_DB_USER must not have PostgreSQL role memberships." >&2
  exit 1
fi

psql $CONN -d postgres <<SQL
GRANT metrivo_dev_owner TO metrivo_dev_migrator;
SELECT 'CREATE DATABASE ${POSTGRES_DB} OWNER ${OWNER_ROLE}'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${POSTGRES_DB}') \gexec
ALTER DATABASE ${POSTGRES_DB} OWNER TO ${OWNER_ROLE};
SQL

OWNER_ROLE_FLAGS="$(psql $CONN -d postgres -qAtc \
  "SELECT rolsuper::text || ':' || rolcreatedb::text || ':' ||
          rolcreaterole::text || ':' || rolreplication::text || ':' ||
          rolbypassrls::text || ':' || rolinherit::text || ':' ||
          rolcanlogin::text
   FROM pg_roles WHERE rolname='${OWNER_ROLE}'")"
if [ "$OWNER_ROLE_FLAGS" != "false:false:false:false:false:false:false" ]; then
  echo "Protected database owner role has unsafe PostgreSQL attributes." >&2
  exit 1
fi

OWNER_MEMBERSHIPS="$(psql $CONN -d postgres -qAtc \
  "SELECT count(*)
   FROM pg_auth_members
   WHERE member = (SELECT oid FROM pg_roles WHERE rolname='${OWNER_ROLE}')")"
if [ "$OWNER_MEMBERSHIPS" != "0" ]; then
  echo "Protected database owner role must not be a member of other roles." >&2
  exit 1
fi

MIGRATOR_ROLE_FLAGS="$(psql $CONN -d postgres -qAtc \
  "SELECT rolsuper::text || ':' || rolcreatedb::text || ':' ||
          rolcreaterole::text || ':' || rolreplication::text || ':' ||
          rolbypassrls::text || ':' || rolinherit::text || ':' ||
          rolcanlogin::text
   FROM pg_roles WHERE rolname='${MIGRATOR_ROLE}'")"
if [ "$MIGRATOR_ROLE_FLAGS" != "false:false:false:false:false:false:true" ]; then
  echo "Database migrator role must be LOGIN, NOINHERIT, and have no elevated PostgreSQL attributes." >&2
  exit 1
fi

MIGRATOR_EXTRA_MEMBERSHIPS="$(psql $CONN -d postgres -qAtc \
  "SELECT count(*)
   FROM pg_auth_members
   WHERE member = (SELECT oid FROM pg_roles WHERE rolname='${MIGRATOR_ROLE}')
     AND roleid <> (SELECT oid FROM pg_roles WHERE rolname='${OWNER_ROLE}')")"
if [ "$MIGRATOR_EXTRA_MEMBERSHIPS" != "0" ]; then
  echo "Database migrator role must not have memberships beyond the protected owner role." >&2
  exit 1
fi

psql $CONN -d "$POSTGRES_DB" <<SQL
ALTER SCHEMA public OWNER TO metrivo_dev_owner;
GRANT CONNECT ON DATABASE ${POSTGRES_DB} TO metrivo_dev_migrator;
GRANT CONNECT ON DATABASE ${POSTGRES_DB} TO ${APP_ROLE};
SQL

BASELINE_STATE="$(PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN -d "$POSTGRES_DB" -qAtc \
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
    PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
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
# These exact hashes are the pre-reconciliation variants already applied to
# the development database. Keep their recorded history; never rewrite it.
approved_historical_checksum() {
  case "$1:$2" in
    "20261113020000_usernames:c312487e133994b5609151e6ad07a342e488b22943f40e39b791eaedae1b962e" | \
    "20261113020000_usernames:1c69887d23fc4021a9871a79b444edc1d39599dcf4089df3697fea679c2359ca" | \
    "20261113020000_usernames:279f2431a158de2e680f3eb131c179b3f443ca659c1a13ed16cb9fc4d75bc2df" | \
    "20261113020000_usernames:53c6250421a532d29533341be40ba2ed669b03dadb0b27d78067504255da6703" | \
    "20261113190000_platform_packages_modules:e89bf72a39a2a1c20e59ceb1017c08e08af78b8ddf16cb49eb8c6e1ac8146271" | \
    "20261113190000_platform_packages_modules:b59987c714d1967c6e2247f66e816e97b761db2de6a471589b9c07e520c69a2c" | \
    "20261113190000_platform_packages_modules:9c5505b9cb69815687ccbb099a8f01c36fe5603128f42faf9543477429ab6ea7" | \
    "20261113190000_platform_packages_modules:e28f2723534e3d34b8b8a410c06a74334af030babfb10f626639ed1a5ee3d7f1")
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
  -c "SET ROLE ${OWNER_ROLE}" -c \
  "CREATE TABLE IF NOT EXISTS \"_prisma_migrations\" (id VARCHAR(36) PRIMARY KEY, checksum VARCHAR(64) NOT NULL, finished_at TIMESTAMPTZ(6), migration_name VARCHAR(255) NOT NULL UNIQUE, logs TEXT, rolled_back_at TIMESTAMPTZ(6), started_at TIMESTAMPTZ(6) NOT NULL, applied_steps_count INTEGER NOT NULL DEFAULT 0, name VARCHAR(255));" >/dev/null

for dir in /workspace/prisma/migrations/*/; do
  name="$(basename "$dir")"
  case "$name" in
    ""|*[!a-zA-Z0-9_]*)
      echo "Invalid migration directory name: ${name}" >&2
      exit 1
      ;;
  esac

  CHECKSUM="$(sha256sum "${dir}migration.sql" | awk '{print $1}')"
  MIGRATION_STATE="$(PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN \
    -d "$POSTGRES_DB" -qAtc \
    "SET ROLE ${OWNER_ROLE};
     SELECT checksum || '|' || (finished_at IS NOT NULL)::text || '|' ||
            (rolled_back_at IS NOT NULL)::text
     FROM \"_prisma_migrations\"
     WHERE migration_name='${name}'")"
  if [ -n "$MIGRATION_STATE" ]; then
    STORED_CHECKSUM="${MIGRATION_STATE%%|*}"
    MIGRATION_FLAGS="${MIGRATION_STATE#*|}"
    FINISHED="${MIGRATION_FLAGS%%|*}"
    ROLLED_BACK="${MIGRATION_FLAGS#*|}"
    if [ "$FINISHED" != "true" ] || [ "$ROLLED_BACK" != "false" ]; then
      echo "Refusing to continue: migration ${name} has incomplete or rolled-back history." >&2
      exit 1
    fi
    if [ "$STORED_CHECKSUM" != "$CHECKSUM" ]; then
      if approved_historical_checksum "$name" "$STORED_CHECKSUM"; then
        echo "  skip ${name} (recognized pre-reconciliation checksum)"
        continue
      fi
      echo "Refusing to continue: migration checksum mismatch for ${name}." >&2
      exit 1
    fi
    echo "  skip ${name} (applied checksum verified)"
    continue
  fi

  echo "  applying migration ${name}"
  PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
    -c "SET ROLE ${OWNER_ROLE}" -f "${dir}migration.sql"
  PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
    -c "SET ROLE ${OWNER_ROLE}" \
    -c "INSERT INTO \"_prisma_migrations\" (id, checksum, migration_name, started_at, finished_at, applied_steps_count) VALUES (gen_random_uuid()::text, '${CHECKSUM}', '${name}', now(), now(), 1)" >/dev/null
done

# Grant the app role access after migrations create their tables and sequences.
PGPASSWORD="$MIGRATOR_PASSWORD" psql $MIGRATOR_CONN -d "$POSTGRES_DB" \
  -v ON_ERROR_STOP=1 \
  -c "SET ROLE metrivo_dev_owner;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE};
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};
      GRANT USAGE ON SCHEMA public TO ${APP_ROLE};"

echo "provision-db.sh: done."
