'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { Client } = require('pg')
const { after, describe, it } = require('node:test')
const {
  createLocalSecrets,
  findAvailablePort,
  startLocalDatabase,
} = require('../src/local-database.cjs')

describe('single-computer local runtime', () => {
  let userDataPath
  let runtime

  after(async () => {
    if (runtime?.database) await runtime.database.stop()
    if (userDataPath) await fs.rm(userDataPath, { recursive: true, force: true })
  })

  it('initializes a loopback-only UTF-8 database and applies every migration', {
    skip: process.platform !== 'win32' || process.arch !== 'x64',
  }, async () => {
    userDataPath = await fs.mkdtemp(path.join(os.tmpdir(), 'metrivo-desktop-local-'))
    const config = {
      ...createLocalSecrets(),
      postgresPort: await findAvailablePort(),
    }
    const resourcesPath = path.resolve(__dirname, '..', '..', '..', 'apps')
    const migrationsPath = path.join(resourcesPath, 'api', 'prisma', 'migrations')
    const expectedMigrationCount = (await fs.readdir(migrationsPath, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory()).length
    runtime = await startLocalDatabase({
      userDataPath,
      resourcesPath,
      config,
    })

    const client = new Client({ connectionString: runtime.databaseUrl })
    try {
      await client.connect()
      const { rows } = await client.query(`
        SELECT
          current_database() AS database,
          (SELECT count(*) FROM public."_prisma_migrations") AS migration_count,
          inet_server_addr()::text AS server_address
      `)
      assert.equal(rows[0].database, 'metrivo_local')
      assert.equal(Number(rows[0].migration_count), expectedMigrationCount)
      assert.equal(rows[0].server_address, '127.0.0.1/32')
      const { rows: compatibilityRoleRows } = await client.query(`
        SELECT rolcanlogin, rolsuper FROM pg_catalog.pg_roles
        WHERE rolname = 'metrivo'
      `)
      assert.deepEqual(compatibilityRoleRows, [{ rolcanlogin: false, rolsuper: false }])
      await assert.rejects(
        client.query('UPDATE public."PlatformOwnershipState" SET initialized = FALSE'),
        (error) => error.code === 'P0001',
      )

      const apiRoot = path.join(resourcesPath, 'api')
      const bootstrap = spawn(
        process.execPath,
        [path.join(apiRoot, 'dist', 'scripts', 'bootstrap-local-admin.js')],
        {
          cwd: apiRoot,
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: '1',
            NODE_ENV: 'production',
            DATABASE_URL: runtime.migratorDatabaseUrl,
            BOOTSTRAP_OWNER_ROLE: 'metrivo_local_owner',
            BOOTSTRAP_ADMIN_EMAIL: 'owner@local.test',
            BOOTSTRAP_ADMIN_USERNAME: 'local.owner',
            BOOTSTRAP_ADMIN_PASSWORD: 'local6',
            BOOTSTRAP_ADMIN_NAME: 'Local Owner',
            BOOTSTRAP_TENANT_NAME: 'Local Shop',
            BOOTSTRAP_BRANCH_NAME: 'Main Branch',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      )
      let bootstrapOutput = ''
      bootstrap.stdout.on('data', (chunk) => { bootstrapOutput += chunk.toString() })
      bootstrap.stderr.on('data', (chunk) => { bootstrapOutput += chunk.toString() })
      const bootstrapExitCode = await new Promise((resolve, reject) => {
        bootstrap.once('error', reject)
        bootstrap.once('exit', resolve)
      })
      assert.equal(bootstrapExitCode, 0, bootstrapOutput)

      const { rows: shopRows } = await client.query(`
        SELECT t.name AS tenant_name, b.name AS branch_name, r.name AS role_name,
               count(trp."permissionId") AS permission_count,
               (SELECT count(*) FROM "TenantSubscription" ts
                WHERE ts."tenantId" = t.id) AS subscription_count,
               (SELECT count(*) FROM "PlatformOwnerRegistry" por
                WHERE por."ownerUserId" = u.id) AS platform_owner_count
        FROM "User" u
        JOIN "TenantMembership" tm ON tm."userId" = u.id AND tm.status = 'ACTIVE'
        JOIN "Tenant" t ON t.id = tm."tenantId"
        JOIN "BranchMembership" bm ON bm."membershipId" = tm.id
        JOIN "Branch" b ON b.id = bm."branchId"
        JOIN "MembershipRole" mr ON mr."membershipId" = tm.id
        JOIN "Role" r ON r.id = mr."roleId"
        LEFT JOIN "TenantRolePermission" trp ON trp."roleId" = r.id
        WHERE u."emailNormalized" = 'owner@local.test'
        GROUP BY t.id, t.name, b.name, r.name, u.id
      `)
      assert.equal(shopRows.length, 1)
      assert.equal(shopRows[0].tenant_name, 'Local Shop')
      assert.equal(shopRows[0].branch_name, 'Main Branch')
      assert.equal(shopRows[0].role_name, 'Owner')
      assert.ok(Number(shopRows[0].permission_count) > 0)
      assert.equal(Number(shopRows[0].subscription_count), 0)
      assert.equal(Number(shopRows[0].platform_owner_count), 0)
      const { rows: userRows } = await client.query(
        'SELECT username FROM "User" WHERE "emailNormalized" = $1',
        ['owner@local.test'],
      )
      assert.equal(userRows[0].username, 'local.owner')
    } finally {
      await client.end()
    }

    await runtime.database.stop()
    runtime = await startLocalDatabase({ userDataPath, resourcesPath, config })
    const restartedClient = new Client({ connectionString: runtime.databaseUrl })
    try {
      await restartedClient.connect()
      const { rows } = await restartedClient.query(
        'SELECT count(*) FROM public."_prisma_migrations"',
      )
      assert.equal(Number(rows[0].count), expectedMigrationCount)
    } finally {
      await restartedClient.end()
    }
  })
})
