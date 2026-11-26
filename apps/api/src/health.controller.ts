import {
  Controller,
  Get,
  ServiceUnavailableException,
} from '@nestjs/common'
import { Public } from './authz.decorator'
import { PrismaService } from './prisma.service'

function getSafeErrorDetails(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unknown database connection error'
  const code = error && typeof error === 'object' && 'code' in error &&
    typeof error.code === 'string'
    ? ` (${error.code})`
    : ''
  return `${message.replace(/(postgres(?:ql)?:\/\/)[^\s@]+@/gi, '$1[redacted]@')}${code}`
}

@Controller()
@Public()
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('health')
  async getHealth() {
    try {
      await this.prisma.checkConnection()
    } catch (error) {
      console.error(`Health check database connection failed: ${getSafeErrorDetails(error)}`)
      throw new ServiceUnavailableException({
        status: 'error',
        service: 'metrivo-api',
        database: 'disconnected',
        timestamp: new Date().toISOString(),
      })
    }

    return {
      status: 'ok',
      service: 'metrivo-api',
      database: 'connected',
      timestamp: new Date().toISOString(),
    }
  }
}
