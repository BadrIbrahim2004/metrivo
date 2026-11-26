'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const net = require('node:net')
const path = require('node:path')
const { Client } = require('pg')

const POSTGRES_PORT = 54832
const DATABASE_NAME = 'metrivo_local'
const MIGRATION_COMPAT_ROLE = 'metrivo'
const OWNER_ROLE = 'metrivo_local_owner'
const MIGRATOR_ROLE = 'metrivo_local_migrator'
const APP_ROLE = 'metrivo_local_app'

function quoteLiteral(value) {
  return `'${value.replaceAll("'", "''")}'`
}

async function roleExists(client, name) {
  const { rows } = await client.query(
    'SELECT 1 FROM pg_roles WHERE rolname = $1',
    [name],
  )
  return rows.length > 0
}

async function databaseExists(client) {
  const { rows } = await client.query(
    'SELECT 1 FROM pg_database WHERE datname = $1',
    [DATABASE_NAME],
  )
  return rows.length > 0
}

async function connectToDatabase(options) {
  const client = new Client(options)
  await client.connect()
  return client
}

async function findAvailablePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })
  if (!address || typeof address === 'string') {
    throw new Error('Could not select an available local port')
  }
  return address.port
}

async function applySchema(database, config, resourcesPath) {
  const migrationsDir = path.join(resourcesPath, 'api', 'prisma', 'migrations')
  const baselinePath = path.join(resourcesPath, 'api', 'prisma', 'baseline', 'baseline.sql')
  const superuser = database.getPgClient('postgres', '127.0.0.1')
  let migrationClient

  try {
    await superuser.connect()
    if (!(await roleExists(superuser, OWNER_ROLE))) {
      await superuser.query(`CREATE ROLE ${OWNER_ROLE} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`)
    }
    if (!(await roleExists(superuser, MIGRATOR_ROLE))) {
      await superuser.query(
        `CREATE ROLE ${MIGRATOR_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD ${quoteLiteral(config.migratorPassword)}`,
      )
    }
    if (!(await roleExists(superuser, APP_ROLE))) {
      await superuser.query(
        `CREATE ROLE ${APP_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD ${quoteLiteral(config.appPassword)}`,
      )
    }
    // Older migrations grant table privileges to this server-side role.
    if (!(await roleExists(superuser, MIGRATION_COMPAT_ROLE))) {
      await superuser.query(
        `CREATE ROLE ${MIGRATION_COMPAT_ROLE} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`,
      )
    }
    await superuser.query(`GRANT ${OWNER_ROLE} TO ${MIGRATOR_ROLE}`)
    if (!(await databaseExists(superuser))) {
      await superuser.query(`CREATE DATABASE ${DATABASE_NAME} OWNER ${OWNER_ROLE}`)
    }
    await superuser.query(`GRANT CONNECT ON DATABASE ${DATABASE_NAME} TO ${MIGRATOR_ROLE}, ${APP_ROLE}`)
  } finally {
    await superuser.end()
  }

  migrationClient = await connectToDatabase({
    user: MIGRATOR_ROLE,
    password: config.migratorPassword,
    host: '127.0.0.1',
    port: config.postgresPort ?? POSTGRES_PORT,
    database: DATABASE_NAME,
  })

  try {
    await migrationClient.query(`SET ROLE ${OWNER_ROLE}`)
    const { rows: baselineRows } = await migrationClient.query(
      `SELECT to_regclass('public."User"') IS NOT NULL AS applied`,
    )
    if (!baselineRows[0]?.applied) {
      const baseline = await fs.readFile(baselinePath, 'utf8')
      await migrationClient.query(`BEGIN;\n${baseline}\nCOMMIT;`)
    }

    await migrationClient.query(`
      CREATE TABLE IF NOT EXISTS public."_prisma_migrations" (
        id VARCHAR(36) PRIMARY KEY,
        checksum VARCHAR(64) NOT NULL,
        finished_at TIMESTAMPTZ(6),
        migration_name VARCHAR(255) NOT NULL UNIQUE,
        logs TEXT,
        rolled_back_at TIMESTAMPTZ(6),
        started_at TIMESTAMPTZ(6) NOT NULL,
        applied_steps_count INTEGER NOT NULL DEFAULT 0,
        name VARCHAR(255)
      )
    `)

    const migrationNames = (await fs.readdir(migrationsDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()

    for (const migrationName of migrationNames) {
      const migrationPath = path.join(migrationsDir, migrationName, 'migration.sql')
      const sql = await fs.readFile(migrationPath, 'utf8')
      const checksum = crypto.createHash('sha256').update(sql, 'utf8').digest('hex')
      const { rows } = await migrationClient.query(
        'SELECT checksum, finished_at FROM public."_prisma_migrations" WHERE migration_name = $1',
        [migrationName],
      )
      if (rows[0]) {
        if (rows[0].checksum !== checksum || !rows[0].finished_at) {
          throw new Error(`Local database migration state is inconsistent: ${migrationName}`)
        }
        continue
      }

      try {
        await migrationClient.query(sql)
        const id = crypto.randomUUID()
        await migrationClient.query(
          `INSERT INTO public."_prisma_migrations"
            (id, checksum, migration_name, started_at, finished_at, applied_steps_count, name)
           VALUES ($1, $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 1, $3)`,
          [id, checksum, migrationName],
        )
      } catch (error) {
        await migrationClient.query('ROLLBACK').catch(() => {})
        throw new Error(`Could not apply local database migration ${migrationName}`, { cause: error })
      }
    }

    await migrationClient.query(`
      GRANT USAGE ON SCHEMA public TO ${APP_ROLE};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE};
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP_ROLE};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT USAGE, SELECT ON SEQUENCES TO ${APP_ROLE};
    `)
  } finally {
    await migrationClient.end()
  }
}

async function startLocalDatabase({ userDataPath, resourcesPath, config }) {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('وضع لوكال يحتاج Windows 64-bit.')
  }

  const { default: EmbeddedPostgres } = await import('embedded-postgres')
  const databaseDir = path.join(userDataPath, 'database')
  const logPath = path.join(userDataPath, 'logs', 'postgres.log')
  await fs.mkdir(path.dirname(logPath), { recursive: true })
  const log = async (message) => {
    await fs.appendFile(logPath, String(message), 'utf8').catch(() => {})
  }
  const database = new EmbeddedPostgres({
    databaseDir,
    user: 'postgres',
    password: config.databasePassword,
    port: config.postgresPort ?? POSTGRES_PORT,
    persistent: true,
    autoRehydrateSymlinks: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
    onLog: (message) => { void log(message) },
    onError: (message) => { void log(message) },
  })

  const versionFile = path.join(databaseDir, 'PG_VERSION')
  if (!(await fs.access(versionFile).then(() => true, () => false))) {
    await database.initialise()
  }
  await database.start()

  try {
    await applySchema(database, config, resourcesPath)
  } catch (error) {
    await database.stop()
    throw error
  }

  return {
    database,
    appPassword: config.appPassword,
    migratorPassword: config.migratorPassword,
    databaseUrl:
      `postgresql://${APP_ROLE}:${encodeURIComponent(config.appPassword)}` +
      `@127.0.0.1:${config.postgresPort ?? POSTGRES_PORT}/${DATABASE_NAME}?schema=public`,
    migratorDatabaseUrl:
      `postgresql://${MIGRATOR_ROLE}:${encodeURIComponent(config.migratorPassword)}` +
      `@127.0.0.1:${config.postgresPort ?? POSTGRES_PORT}/${DATABASE_NAME}?schema=public`,
  }
}

function createLocalSecrets() {
  return {
    databasePassword: crypto.randomBytes(32).toString('base64url'),
    migratorPassword: crypto.randomBytes(32).toString('base64url'),
    appPassword: crypto.randomBytes(32).toString('base64url'),
    jwtSecret: crypto.randomBytes(48).toString('base64'),
  }
}

module.exports = { createLocalSecrets, findAvailablePort, startLocalDatabase }
