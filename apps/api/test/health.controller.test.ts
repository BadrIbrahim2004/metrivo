import 'reflect-metadata'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ServiceUnavailableException } from '@nestjs/common'
import { HealthController } from '../src/health.controller'
import { PrismaService } from '../src/prisma.service'

describe('HealthController', () => {
  it('logs database failures without exposing connection credentials', async () => {
    const secret = 'database-password'
    const prisma = Object.create(PrismaService.prototype) as PrismaService
    prisma.checkConnection = async () => {
      throw Object.assign(
        new Error(`Authentication failed for postgresql://metrivo:${secret}@127.0.0.1:56934/db`),
        { code: 'P1000' },
      )
    }
    const controller = new HealthController(prisma)
    const originalConsoleError = console.error
    const messages: string[] = []
    console.error = (message?: unknown) => { messages.push(String(message)) }

    try {
      await assert.rejects(
        controller.getHealth(),
        (error) => error instanceof ServiceUnavailableException,
      )
    } finally {
      console.error = originalConsoleError
    }

    assert.equal(messages.length, 1)
    assert.match(messages[0], /P1000/)
    assert.match(messages[0], /postgresql:\/\/\[redacted\]@127\.0\.0\.1:56934\/db/)
    assert.equal(messages[0].includes(secret), false)
  })

  it('reports the API healthy when the database connection succeeds', async () => {
    const prisma = Object.create(PrismaService.prototype) as PrismaService
    prisma.checkConnection = async () => {}
    const controller = new HealthController(prisma)

    const result = await controller.getHealth()
    assert.equal(result.status, 'ok')
    assert.equal(result.service, 'metrivo-api')
    assert.equal(result.database, 'connected')
    assert.equal(Number.isNaN(Date.parse(result.timestamp)), false)
  })
})
