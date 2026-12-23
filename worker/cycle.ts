// 결제 주기 계산. 갱신 시각은 모두 한국 시간이며, 한국은 서머타임이 없어 UTC+9로 고정한다.
export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const KST = 9 * HOUR

export type Renewal = {
  day: number
  hour: number
  minute: number
  /** 이 시각이 들어 있는 주기 하나만 여기서 시작한다. */
  firstGrantStart: number | null
}

/** [start, end) */
export type Cycle = { start: number; end: number }

/** 그 달의 갱신 시각. 29~31일이 없는 달은 말일을 쓴다. */
function renewalIn(year: number, month: number, renewal: Renewal): number {
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const day = Math.min(renewal.day, lastDay)
  return Date.UTC(year, month, day, renewal.hour, renewal.minute) - KST
}

export function cycleAt(now: number, renewal: Renewal): Cycle {
  const today = new Date(now + KST)
  const year = today.getUTCFullYear()
  const month = today.getUTCMonth()
  const thisMonth = renewalIn(year, month, renewal)
  const cycle =
    now >= thisMonth
      ? { start: thisMonth, end: renewalIn(year, month + 1, renewal) }
      : { start: renewalIn(year, month - 1, renewal), end: thisMonth }
  const first = renewal.firstGrantStart
  return first !== null && first > cycle.start && first < cycle.end
    ? { start: first, end: cycle.end }
    : cycle
}

/** 한국 날짜의 일련번호. 두 시각의 차이가 달력 날수다. */
export function kstDay(at: number): number {
  return Math.floor((at + KST) / DAY)
}

export function parseTime(text: string): { hour: number; minute: number } | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text.trim())
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null
}

/** `YYYY-MM-DD HH:MM`(KST). 2월 30일처럼 없는 날짜는 거절한다. */
export function parseKst(text: string): number | null {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/.exec(text.trim())
  if (!match) {
    return null
  }
  const at = Date.parse(`${match[1]}T${match[2]}:00+09:00`)
  return !Number.isNaN(at) && formatKst(at) === `${match[1]} ${match[2]}` ? at : null
}

export function formatKst(at: number): string {
  return new Date(at + KST).toISOString().slice(0, 16).replace('T', ' ')
}
