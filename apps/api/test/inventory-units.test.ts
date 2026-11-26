import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BadRequestException } from '@nestjs/common'
import {
  convertToBaseMicros,
  formatQuantityMicros,
} from '../src/inventory-units'

describe('inventory unit conversions', () => {
  it('converts compatible metric units to the product base unit', () => {
    assert.equal(
      formatQuantityMicros(convertToBaseMicros('1.25', 'kg', 'g')),
      '1250',
    )
    assert.equal(
      formatQuantityMicros(convertToBaseMicros('1.5', 'l', 'ml')),
      '1500',
    )
  })

  it('uses configured factors for packaging units', () => {
    assert.equal(
      formatQuantityMicros(convertToBaseMicros('2', 'box', 'piece', '12')),
      '24',
    )
  })

  it('rejects incompatible units and unconfigured packaging units', () => {
    assert.throws(
      () => convertToBaseMicros('1', 'kg', 'ml'),
      BadRequestException,
    )
    assert.throws(
      () => convertToBaseMicros('1', 'carton', 'piece'),
      BadRequestException,
    )
  })
})
