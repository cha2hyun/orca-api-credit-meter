// 금액은 10^-10 USD 단위 정수로 더한다. 소수점 오차가 80%·95% 판정이나 센트 반올림에 끼지 않는다.
const SCALE = 10
const CENT = 10n ** BigInt(SCALE - 2)
const DECIMAL = /^(-?)(\d{1,20})(?:\.(\d{1,40}))?(?:[eE]([+-]?\d{1,2}))?$/

/** 십진수 문자열이나 JSON 숫자를 읽는다. `power`는 단위로, 센트면 -2다. 금액이 아니면 null. */
export function parseAmount(value: unknown, power: 0 | -2 = 0): bigint | null {
  const match = DECIMAL.exec(typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '')
  if (!match) {
    return null
  }
  const fraction = match[3] ?? ''
  const digits = BigInt(match[2] + fraction)
  const shift = SCALE + power + Number(match[4] ?? 0) - fraction.length
  const amount = shift >= 0 ? digits * 10n ** BigInt(shift) : divideRounded(digits, 10n ** BigInt(-shift))
  return match[1] ? -amount : amount
}

function divideRounded(value: bigint, by: bigint): bigint {
  return (value + by / 2n) / by
}

export function roundToCent(amount: bigint): bigint {
  const rounded = divideRounded(amount < 0n ? -amount : amount, CENT) * CENT
  return amount < 0n ? -rounded : rounded
}

export function formatUsd(amount: bigint): string {
  const cents = roundToCent(amount) / CENT
  const text = (cents < 0n ? -cents : cents).toString().padStart(3, '0')
  const dollars = text.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ',')
  return `${cents < 0n ? '-' : ''}$${dollars}.${text.slice(-2)}`
}
