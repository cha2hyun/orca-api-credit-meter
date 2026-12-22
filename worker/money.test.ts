import { assert, test } from 'orca/testing'
import { formatUsd, parseAmount } from './money'

const show = (value: unknown, power: 0 | -2 = 0): string => {
  const amount = parseAmount(value, power)
  assert.ok(amount !== null, String(value))
  return formatUsd(amount)
}

test('Claude 센트 문자열은 100으로 나눈다', () => {
  assert.equal(show('41280.000000', -2), '$412.80')
  assert.equal(show('123.456789', -2), '$1.23')
})

test('JSON 숫자와 지수 표기를 읽는다', () => {
  assert.equal(show(0.054), '$0.05')
  assert.equal(show(1e-7), '$0.00')
  assert.equal(show('1.5e3'), '$1,500.00')
  assert.equal(show(-1.005), '-$1.01')
  assert.equal(show(1234567.891), '$1,234,567.89')
})

test('0.1을 천 번 더해도 정확히 100이다', () => {
  let total = 0n
  for (let index = 0; index < 1000; index += 1) {
    total += parseAmount(0.1) ?? 0n
  }
  assert.equal(total, parseAmount(100))
})

test('금액이 아닌 값은 0이 아니라 null이다', () => {
  for (const value of [null, undefined, '', 'abc', '1,000', Number.NaN, Infinity, {}, true]) {
    assert.equal(parseAmount(value), null)
  }
})
