// 상태를 상태바 문구, 툴팁, 패널 표로 옮긴다. 모르는 값은 0이 아니라 모른다고 쓴다.
import { serviceLabel, type DisplaySettings } from '../src/display'
import { SERVICE_NAMES, type ServiceView, type Tone } from '../src/protocol'
import { formatKst, kstDay } from './cycle'
import type { MeterStatus } from './meter'
import { formatUsd, roundToCent } from './money'
import type { FailureKind } from './providers'

/** Orca가 받는 최대 길이. 넘으면 갱신이 통째로 거절되어 옛 문구가 남는다. */
export const TEXT_LIMIT = 64
const TOOLTIP_LIMIT = 256

const FAILURES: Record<FailureKind, { short: string; detail: string }> = {
  offline: { short: '오프라인', detail: '네트워크에 연결하지 못했습니다. 1분 뒤 다시 시도합니다.' },
  timeout: { short: '응답 지연', detail: '20초 안에 응답이 오지 않았습니다. 1분 뒤 다시 시도합니다.' },
  auth: {
    short: '키 만료·무효',
    detail: '키가 만료되었거나 유효하지 않습니다. 설정 패널에서 새 키로 교체하세요.'
  },
  forbidden: {
    short: '권한 없음',
    detail: '이 키로는 조직 비용을 볼 수 없습니다. Admin API Key인지 확인하세요.'
  },
  'rate-limit': { short: '요청 한도', detail: '제공사의 요청 한도를 넘었습니다. 10분 뒤 다시 시도합니다.' },
  server: { short: '서버 오류', detail: '제공사 서버에서 오류가 났습니다. 10분 뒤 다시 시도합니다.' },
  rejected: { short: '요청 거부', detail: '제공사가 비용 조회 요청을 거부했습니다.' },
  redirect: { short: '응답 오류', detail: '예상하지 않은 리다이렉트라서 따라가지 않았습니다.' },
  format: { short: '응답 오류', detail: '응답 형식이 공식 문서와 달라 합계를 내지 않았습니다.' }
}

type Summary = { text: string; tone: Tone; tooltip: string; amounts?: string; problem?: string }

export function describe(status: MeterStatus, display: DisplaySettings): ServiceView {
  const label = serviceLabel(status.service, display.displayProvider)
  const { text, tone, tooltip, amounts, problem } = summarize(status, display, TEXT_LIMIT - label.length - 1)
  const prefix = display.displayProvider === 'icon' ? `${SERVICE_NAMES[status.service]} · ` : ''
  const fullTooltip = amounts ? `${prefix}${amounts}\n${tooltip}` : prefix + tooltip
  const failure = status.failure && FAILURES[status.failure]
  return {
    keyState: status.keyState,
    text: `${label} ${text}`,
    tone,
    tooltip: fullTooltip.length <= TOOLTIP_LIMIT ? fullTooltip : prefix + tooltip,
    details: details(status),
    problem: problem ?? failure?.detail ?? null,
    form: status.form
  }
}

function summarize(status: MeterStatus, display: DisplaySettings, limit: number): Summary {
  const { keyState, config, cycle, reading, now } = status
  if (keyState === 'missing') {
    return { text: '키 설정', tone: 'accent', tooltip: '키 없음 · 클릭하여 설정 열기' }
  }
  if (keyState === 'unreadable') {
    const problem = '운영체제 보안 저장소에서 키를 읽지 못했습니다. 잠금을 풀고 새로고침하거나 키를 다시 저장하세요.'
    return { text: '키 읽기 실패', tone: 'warning', tooltip: '키를 읽지 못함 · 클릭하여 다시 시도', problem }
  }
  if (!config || !cycle) {
    const problem = '예산이나 갱신일 설정이 올바르지 않아 조회하지 않습니다. 아래에서 고쳐 저장하세요.'
    return { text: '설정 확인', tone: 'warning', tooltip: '예산·갱신일 오류 · 설정 패널에서 수정', problem }
  }
  if (now < cycle.start) {
    return { text: '지급 전', tone: 'neutral', tooltip: `${formatKst(cycle.start)} 지급 시작` }
  }
  const failure = status.failure && FAILURES[status.failure]
  const tooltip = queryTooltip(status)
  if (!reading) {
    return failure
      ? { text: failure.short, tone: 'warning', tooltip }
      : { text: '조회 중…', tone: 'neutral', tooltip }
  }
  const suffix = failure ? ` · ${failure.short}` : ''
  if (!reading.usage.reported) {
    return { text: `집계 전${suffix}`, tone: failure ? 'warning' : 'neutral', tooltip }
  }
  const { spent } = reading.usage
  const used = formatUsd(spent)
  const balance = balanceText(spent, config.budget)
  const daysLeft = kstDay(cycle.end) - kstDay(now)
  const renewal = daysLeft === 0 ? '오늘 갱신' : `${daysLeft}일`
  const extra = roundToCent(spent) > config.budget ? ' · 초과' : ''
  const amount = {
    spent: `${used} 사용${extra}`,
    compact: `${used}${extra}`,
    balance: `잔액 ${balance}`,
    both: `${used} / ${balance}`,
    percent: `${percent(spent, config.budget)} 사용${extra}`
  }[display.displayAmount]
  const days = display.showRenewalDays ? ` · ${renewal}` : ''
  // 상태바 글자 크기는 고정이다. 굵은 숫자는 UTF-16 두 칸이므로 길면 일반 숫자로 돌아간다.
  const emphasized = display.largeNumbers
    ? amount.replace(/\d/g, (digit) => String.fromCodePoint(0x1d7ec + Number(digit)))
    : amount
  const text = [emphasized + days, amount + days, amount, `${used} 사용${extra}`]
    .find((candidate) => candidate.length + suffix.length <= limit)
  const until = daysLeft === 0 ? renewal : `갱신까지 ${renewal}`
  return {
    text: `${text ?? '금액은 설정에서 확인'}${suffix}`,
    tone: toneOf(spent, config.budget, failure !== null),
    amounts: `${used} 사용 · 추정 잔액 ${balance} · ${until}`,
    tooltip
  }
}

/** 상태와 할 일만 쓴다. 주기, 예산, 집계 기준은 설정 패널에 있다. */
function queryTooltip({ now, reading, failure, querying }: MeterStatus): string {
  const last = reading ? ` · 마지막 조회 ${timeOf(reading.fetchedAt, now)}` : ''
  if (querying) {
    return `조회하는 중${last}`
  }
  if (failure) {
    const action =
      failure === 'auth' || failure === 'forbidden' ? '설정 패널에서 키 확인' : '클릭하여 다시 시도'
    return `${reading ? '갱신' : '조회'} 실패 · ${action}${last}`
  }
  return `클릭하여 새로고침${last}`
}

/** 오늘이면 HH:MM, 아니면 날짜를 붙인다. */
function timeOf(at: number, now: number): string {
  return formatKst(at).slice(kstDay(at) === kstDay(now) ? 11 : 5)
}

/** 화면의 지출과 잔액을 더하면 예산이 되도록 센트로 반올림한 지출에서 뺀다. */
function balanceText(spent: bigint, budget: bigint): string {
  const balance = budget - roundToCent(spent)
  return balance < 0n
    ? `≈${formatUsd(0n)} (초과 ${formatUsd(-balance)})`
    : `≈${formatUsd(balance)}`
}

function toneOf(spent: bigint, budget: bigint, failed: boolean): Tone {
  if (spent * 100n >= budget * 95n) {
    return 'danger'
  }
  return failed || spent * 100n >= budget * 80n ? 'warning' : 'neutral'
}

/** 소수 첫째 자리까지 버림. 79.99%가 80.0%로 보이면 경고색과 어긋난다. */
function percent(spent: bigint, budget: bigint): string {
  const tenths = spent > 0n ? (spent * 1000n) / budget : 0n
  return `${tenths / 10n}.${tenths % 10n}%`
}

function details({ service, config, cycle, reading }: MeterStatus): ServiceView['details'] {
  if (!config || !cycle) {
    return []
  }
  const rows = [
    { label: '이번 주기', value: `${formatKst(cycle.start)} ~ ${formatKst(cycle.end)} KST` },
    { label: '월 예산', value: formatUsd(config.budget) }
  ]
  if (!reading) {
    return [...rows, { label: '마지막 성공', value: '없음' }]
  }
  const { usage, fetchedAt } = reading
  if (usage.reported) {
    rows.push(
      { label: '이번 주기 지출', value: formatUsd(usage.spent) },
      { label: '추정 잔액', value: balanceText(usage.spent, config.budget) },
      { label: '소진율', value: percent(usage.spent, config.budget) }
    )
  } else {
    rows.push({ label: '이번 주기 지출', value: '아직 집계된 내역 없음' })
  }
  rows.push(
    { label: '마지막 성공', value: `${formatKst(fetchedAt)} KST` },
    {
      label: '집계 기준',
      value:
        usage.dataAsOf !== null
          ? `${formatKst(usage.dataAsOf)} KST`
          : service === 'openai'
            ? 'OpenAI가 제공하지 않음'
            : '아직 없음'
    }
  )
  if (usage.excluded !== 0n) {
    rows.push({
      label: '경계일 제외',
      value: `${formatUsd(usage.excluded)} (이전 주기와 나눌 수 없는 UTC 하루치)`
    })
  }
  return rows
}
