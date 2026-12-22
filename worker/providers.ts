// 두 공식 비용 API 호출. 인증 헤더는 아래 고정 주소로만 나가고 리다이렉트는 따라가지 않는다.
import type { ServiceId } from '../src/protocol'
import { HOUR, MINUTE, type Cycle } from './cycle'
import { parseAmount } from './money'

const OPENAI_COSTS = 'https://api.openai.com/v1/organization/costs'
const CLAUDE_COST = 'https://api.anthropic.com/v1/organizations/analytics/cost'
const MAX_PAGES = 50

export type FailureKind =
  | 'offline'
  | 'timeout'
  | 'auth'
  | 'forbidden'
  | 'rate-limit'
  | 'server'
  | 'rejected'
  | 'redirect'
  | 'format'

/** 종류만 담는다. fetch가 던진 메시지에는 헤더 값이 들어갈 수 있어 옮기지 않는다. */
export class ProviderError extends Error {
  readonly kind: FailureKind
  readonly status: number | null
  constructor(kind: FailureKind, status: number | null = null) {
    super(kind)
    this.kind = kind
    this.status = status
  }
}

export type Usage = {
  spent: bigint
  /** 이번 주기에 집계된 내역이 있는지. false면 0달러가 아니라 미집계다. */
  reported: boolean
  /** 제공사가 밝힌 집계 기준 시각. OpenAI는 알려 주지 않는다. */
  dataAsOf: number | null
  /** 이전 주기와 한 버킷에 섞여 와서 합계에서 뺀 금액. */
  excluded: bigint
}

type Json = Record<string, unknown>
type CallContext = { now: number; signal: AbortSignal }

export function fetchUsage(
  service: ServiceId,
  key: string,
  cycle: Cycle,
  context: CallContext
): Promise<Usage> {
  return service === 'claude'
    ? fetchClaude(key, cycle, context)
    : fetchOpenAi(key, cycle, context.signal)
}

async function fetchOpenAi(key: string, cycle: Cycle, signal: AbortSignal): Promise<Usage> {
  const usage: Usage = { spent: 0n, reported: false, dataAsOf: null, excluded: 0n }
  // end_time을 보내지 않아야 아직 끝나지 않은 오늘 버킷이 빠지지 않는다.
  const query = {
    start_time: String(Math.floor(cycle.start / 1000)),
    bucket_width: '1d',
    limit: '31'
  }
  const headers = { authorization: `Bearer ${key}` }
  await eachPage(OPENAI_COSTS, query, headers, signal, (body) => {
    for (const bucket of objects(body.data)) {
      if (typeof bucket.start_time !== 'number') {
        throw new ProviderError('format')
      }
      const startsAt = bucket.start_time * 1000
      for (const result of objects(bucket.results)) {
        const amount = usd(result.amount, 'value', 0)
        // 하루 버킷은 UTC 자정에 맞춰 올 수 있다. 주기 시작 전부터 열린 버킷은 나눌 수 없어 뺀다.
        if (startsAt < cycle.start) {
          usage.excluded += amount
        } else {
          usage.spent += amount
          usage.reported = true
        }
      }
    }
  })
  return usage
}

async function fetchClaude(key: string, cycle: Cycle, context: CallContext): Promise<Usage> {
  const headers = {
    'x-api-key': key,
    'anthropic-version': '2026-10-21',
    'anthropic-beta': 'analytics-usage-cost-2026-08-24'
  }
  const usage: Usage = { spent: 0n, reported: false, dataAsOf: null, excluded: 0n }
  for (const query of claudeRanges(cycle.start, context.now)) {
    const part = await fetchClaudeRange(query, headers, context.signal)
    usage.spent += part.spent
    if (part.refreshedAt !== null) {
      usage.dataAsOf = Math.max(usage.dataAsOf ?? 0, part.refreshedAt)
    }
  }
  usage.reported = usage.dataAsOf !== null && usage.dataAsOf > cycle.start
  return usage
}

/**
 * 버킷 없는 조회는 양 끝을 정시로 내린다. 14:20에 시작하는 주기를 그대로 물으면 이전 주기의 20분이
 * 섞이므로, 첫 정시까지는 1분 버킷으로 따로 묻는다.
 */
export function claudeRanges(start: number, now: number): Record<string, string>[] {
  const firstHour = Math.ceil(start / HOUR) * HOUR
  const headEnd = Math.min(firstHour, Math.floor(now / MINUTE) * MINUTE)
  const bodyEnd = Math.floor(now / HOUR) * HOUR
  const ranges: Record<string, string>[] = []
  if (headEnd > start) {
    ranges.push({ ...range(start, headEnd), time_bucket_width: '1m', limit: '1000' })
  }
  if (bodyEnd > firstHour) {
    ranges.push({ ...range(firstHour, bodyEnd), limit: '1000' })
  }
  return ranges
}

function range(from: number, to: number): { starting_at: string; ending_at: string } {
  return { starting_at: rfc3339(from), ending_at: rfc3339(to) }
}

function rfc3339(at: number): string {
  return new Date(at).toISOString().replace('.000Z', 'Z')
}

async function fetchClaudeRange(
  query: Record<string, string>,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<{ spent: bigint; refreshedAt: number | null }> {
  // 조회 중에 집계가 갱신되면 커서가 410으로 만료된다. 문서대로 첫 페이지부터 다시 더한다.
  for (let attempt = 0; ; attempt += 1) {
    const total = { spent: 0n, refreshedAt: null as number | null }
    try {
      await eachPage(CLAUDE_COST, query, headers, signal, (body) => {
        for (const row of objects(body.data)) {
          total.spent += usd(row.cost, 'amount', -2)
        }
        total.refreshedAt = timestamp(body.data_refreshed_at) ?? total.refreshedAt
      })
      return total
    } catch (error) {
      if (!(error instanceof ProviderError && error.status === 410 && attempt < 2)) {
        throw error
      }
    }
  }
}

async function eachPage(
  endpoint: string,
  query: Record<string, string>,
  headers: Record<string, string>,
  signal: AbortSignal,
  read: (body: Json) => void
): Promise<void> {
  const seen = new Set<string>()
  let search = new URLSearchParams(query)
  for (;;) {
    const body = await getJson(`${endpoint}?${search}`, headers, signal)
    read(body)
    const next = nextPage(body)
    if (next === null) {
      return
    }
    if (seen.has(next) || seen.size >= MAX_PAGES) {
      throw new ProviderError('format')
    }
    seen.add(next)
    search = new URLSearchParams({ ...query, page: next })
  }
}

function nextPage(body: Json): string | null {
  if (body.has_more === false) {
    return null
  }
  // 더 있다는데 커서가 없거나 끝났는지 알 수 없으면, 일부만 더한 합계를 내놓지 않는다.
  if (body.has_more !== true || typeof body.next_page !== 'string' || body.next_page === '') {
    throw new ProviderError('format')
  }
  return body.next_page
}

async function getJson(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<Json> {
  let response: Response
  try {
    response = await fetch(url, { headers, signal, redirect: 'manual' })
  } catch {
    throw new ProviderError(signal.aborted ? 'timeout' : 'offline')
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined)
    throw new ProviderError(failureOf(response), response.status)
  }
  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ProviderError('format')
    }
    throw new ProviderError(signal.aborted ? 'timeout' : 'offline')
  }
  if (!isObject(body)) {
    throw new ProviderError('format')
  }
  return body
}

function failureOf({ status, type }: Response): FailureKind {
  if (type === 'opaqueredirect' || (status >= 300 && status < 400)) {
    return 'redirect'
  }
  switch (status) {
    case 401:
      return 'auth'
    case 403:
      return 'forbidden'
    case 429:
      return 'rate-limit'
    default:
      return status >= 500 ? 'server' : 'rejected'
  }
}

function usd(money: unknown, field: 'value' | 'amount', power: 0 | -2): bigint {
  const amount =
    isObject(money) && String(money.currency).toLowerCase() === 'usd'
      ? parseAmount(money[field], power)
      : null
  if (amount === null) {
    throw new ProviderError('format')
  }
  return amount
}

function timestamp(value: unknown): number | null {
  if (value === null) {
    return null
  }
  const at = typeof value === 'string' ? Date.parse(value) : Number.NaN
  if (Number.isNaN(at)) {
    throw new ProviderError('format')
  }
  return at
}

function objects(value: unknown): Json[] {
  if (!Array.isArray(value) || !value.every(isObject)) {
    throw new ProviderError('format')
  }
  return value
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
