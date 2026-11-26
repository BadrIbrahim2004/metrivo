const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const apiDir = path.resolve(__dirname, '..')
const envPath = path.join(apiDir, '.env')
const fileValues = fs.existsSync(envPath)
  ? Object.fromEntries(
      fs
        .readFileSync(envPath, 'utf8')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'))
        .map((line) => {
          const separator = line.indexOf('=')
          if (separator < 0) return null
          const key = line.slice(0, separator).trim()
          let value = line.slice(separator + 1).trim()
          if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
          ) {
            value = value.slice(1, -1)
          }
          return [key, value]
        })
        .filter(Boolean),
    )
  : {}

const migrationUrl =
  process.env.MIGRATION_DATABASE_URL || fileValues.MIGRATION_DATABASE_URL
if (!migrationUrl) {
  throw new Error('MIGRATION_DATABASE_URL must be configured in apps/api/.env')
}

const url = new URL(migrationUrl)
if (
  url.hostname !== '127.0.0.1' ||
  url.port !== '54329' ||
  url.pathname !== '/metrivo_dev' ||
  decodeURIComponent(url.username) !== 'metrivo_dev_migrator' ||
  url.searchParams.get('options') !== '-c role=metrivo_dev_owner'
) {
  throw new Error(
    'Refusing migration command: only the local metrivo_dev migrator connection is allowed',
  )
}

const [operation = 'deploy', ...args] = process.argv.slice(2)
if (!['deploy', 'status', 'resolve'].includes(operation)) {
  throw new Error('Supported operations are deploy, status, and resolve')
}

const prismaCli = path.join(apiDir, 'node_modules', 'prisma', 'build', 'index.js')
const result = spawnSync(
  process.execPath,
  [
    prismaCli,
    'migrate',
    operation,
    ...args,
    '--schema',
    path.join(apiDir, 'prisma', 'schema.prisma'),
  ],
  {
    cwd: apiDir,
    env: { ...process.env, DATABASE_URL: migrationUrl },
    stdio: 'inherit',
  },
)

if (result.error) throw result.error
process.exit(result.status ?? 1)
