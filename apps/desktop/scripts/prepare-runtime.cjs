'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const repoRoot = path.resolve(__dirname, '..', '..', '..')
const desktopRoot = path.resolve(__dirname, '..')
const runtimeRoot = path.join(desktopRoot, '.runtime')
const apiSource = path.join(repoRoot, 'apps', 'api')
const apiOutput = path.join(runtimeRoot, 'api')
const webOutput = path.join(runtimeRoot, 'web')
const npmCli = process.env.npm_execpath

if (!npmCli) {
  throw new Error('Run the Windows installer build through npm.')
}

function getActivationApiOrigin() {
  const rawUrl = process.env.METRIVO_ACTIVATION_API_URL?.trim()
  if (!rawUrl) {
    throw new Error('Set METRIVO_ACTIVATION_API_URL to the deployed HTTPS API origin before building.')
  }
  let url
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error('METRIVO_ACTIVATION_API_URL must be a valid HTTPS API origin.')
  }
  if (
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('METRIVO_ACTIVATION_API_URL must be an HTTPS origin without credentials or a path.')
  }
  return url.origin
}

function runNpm(args, cwd, label) {
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd,
    stdio: 'inherit',
    env: process.env,
    windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${label} failed.`)
}

async function prepare() {
  const activationApiUrl = getActivationApiOrigin()
  runNpm(['--prefix', 'apps/api', 'run', 'build'], repoRoot, 'API build')
  runNpm(['run', 'build'], repoRoot, 'Web build')

  await fs.rm(runtimeRoot, { recursive: true, force: true })
  await fs.mkdir(apiOutput, { recursive: true })
  await fs.writeFile(
    path.join(runtimeRoot, 'activation-config.json'),
    JSON.stringify({ apiUrl: activationApiUrl }),
    'utf8',
  )
  await fs.cp(path.join(apiSource, 'package.json'), path.join(apiOutput, 'package.json'))
  await fs.cp(path.join(apiSource, 'package-lock.json'), path.join(apiOutput, 'package-lock.json'))
  await fs.cp(path.join(apiSource, 'dist'), path.join(apiOutput, 'dist'), { recursive: true })
  await fs.cp(path.join(apiSource, 'prisma'), path.join(apiOutput, 'prisma'), { recursive: true })

  runNpm(['ci'], apiOutput, 'Local API dependency install')
  runNpm(['exec', '--', 'prisma', 'generate'], apiOutput, 'Prisma Client generation')
  runNpm(['prune', '--omit=dev'], apiOutput, 'Local API production dependency prune')
  const dependenciesPath = path.join(apiOutput, 'node_modules')
  const bundledDependenciesPath = path.join(apiOutput, 'vendor_modules')
  await fs.rename(dependenciesPath, bundledDependenciesPath)
  const dependencyCheck = spawnSync(process.execPath, [
    '-e',
    "const { PrismaClient } = require('@prisma/client'); if (typeof PrismaClient !== 'function') process.exit(1)",
  ], {
    cwd: apiOutput,
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_PATH: [bundledDependenciesPath, process.env.NODE_PATH].filter(Boolean).join(path.delimiter),
    },
    windowsHide: true,
  })
  if (dependencyCheck.error) throw dependencyCheck.error
  if (dependencyCheck.status !== 0) {
    throw new Error('Packaged Prisma Client validation failed.')
  }
  await fs.cp(path.join(repoRoot, 'dist'), webOutput, { recursive: true })
}

prepare().catch((error) => {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
})
