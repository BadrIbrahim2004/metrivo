'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const repoRoot = path.resolve(__dirname, '..', '..', '..')
const desktopRoot = path.resolve(__dirname, '..')
const activationRoot = path.join(repoRoot, 'apps', 'activation-manager')
const stagingRoot = path.join(desktopRoot, '.activation-manager-build')
const electronBuilderCli = path.join(desktopRoot, 'node_modules', 'electron-builder', 'cli.js')

async function prepareStaging() {
  await fs.rm(stagingRoot, { recursive: true, force: true })
  await fs.mkdir(path.join(stagingRoot, 'src'), { recursive: true })
  await fs.cp(path.join(activationRoot, 'package.json'), path.join(stagingRoot, 'package.json'))
  await fs.cp(path.join(activationRoot, 'src'), path.join(stagingRoot, 'src'), { recursive: true })
  await fs.cp(
    path.join(desktopRoot, 'src', 'device-activation.cjs'),
    path.join(stagingRoot, 'src', 'device-activation.cjs'),
  )
}

async function main() {
  await prepareStaging()
  const result = spawnSync(process.execPath, [
    electronBuilderCli,
    '--projectDir',
    stagingRoot,
    '--win',
    'nsis',
  ], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
    windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('Activation Manager installer build failed.')
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
})
