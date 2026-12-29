import { afterEach, assert, test } from 'orca/testing'
import { parseKst } from './cycle'
import { parseAmount } from './money'
import { claudeRanges, fetchUsage, ProviderError, type Usage } from './providers'

const KEY = 'fake-key-for-tests-only'
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

type Call = { url: URL; init: RequestInit; headers: Record<string, string> }
type Reply = { status?: number; body?: unknown; raw?: string } | Error

function fakeFetch(...replies: Reply[]): Call[] {
  const calls: Call[] = []
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: new URL(String(input)), init, headers: init.headers as Record<string, string> })
    const reply = replies[calls.length - 1]
    if (!reply) {
      throw new Error('예상하지 않은 요청')
    }
    if (reply instanceof Error) {
      throw reply
    }
    return new Response(reply.raw ?? JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 })
  }
  return calls
}

const kst = (text: string): number => parseKst(text) ?? Number.NaN
const usd = (amount: number): bigint => parseAmount(amount) ?? -1n
const OPENAI_CYCLE = { start: kst('2030-12-10 00:00'), end: kst('2031-01-10 00:00') }
const CLAUDE_CYCLE = { start: kst('2031-01-05 14:20'), end: kst('2031-02-05 14:20') }
const FIRST_CYCLE = { start: kst('2030-12-18 00:00'), end: kst('2031-01-05 14:20') }

const openai = (now = kst('2030-12-18 12:00')): Promise<Usage> =>
  fetchUsage('openai', KEY, OPENAI_CYCLE, { now, signal: new AbortController().signal })
const claude = (now: string, cycle = FIRST_CYCLE): Promise<Usage> =>
  fetchUsage('claude', KEY, cycle, { now: kst(now), signal: new AbortController().signal })

const bucket = (startTime: number, ...values: unknown[]) => ({
  start_time: startTime,
  end_time: startTime + 86_400,
  results: values.map((value) => ({ amount: { value, currency: 'usd' } }))
})
const openaiPage = (data: unknown[], next: string | null = null) => ({
  body: { object: 'page', data, has_more: next !== null, next_page: next }
})
const claudePage = (amounts: string[], refreshed: string | null, next: string | null = null) => ({
  body: {
    data: amounts.map((amount) => ({ cost: { amount, currency: 'USD', list_amount: '999999' } })),
    data_refreshed_at: refreshed,
    has_more: next !== null,
    next_page: next
  }
})
const fails = (kind: string) => (error: unknown) => {
  assert.ok(error instanceof ProviderError)
  assert.equal(error.kind, kind)
  assert.ok(!`${error.message}${error.stack}${JSON.stringify(error)}`.includes(KEY))
  return true
}

test('OpenAI: 고정 주소, Bearer 헤더, end_time 없이 주기 시작부터 묻고 페이지를 모두 더한다', async () => {
  const day = OPENAI_CYCLE.start / 1000
  const calls = fakeFetch(
    openaiPage([bucket(day, 1.5, '0.25'), bucket(day + 86_400)], 'cursor-2'),
    openaiPage([bucket(day + 2 * 86_400, 0.054)])
  )
  const usage = await openai()
  assert.equal(usage.spent, usd(1.804))
  assert.equal(usage.reported, true)
  assert.equal(calls.length, 2)
  for (const { url, init, headers } of calls) {
    assert.equal(url.origin + url.pathname, 'https://api.openai.com/v1/organization/costs')
    assert.equal(url.searchParams.get('start_time'), String(day))
    assert.equal(url.searchParams.get('bucket_width'), '1d')
    assert.equal(url.searchParams.get('limit'), '31')
    assert.equal(url.searchParams.has('end_time'), false)
    assert.equal(headers.authorization, `Bearer ${KEY}`)
    assert.equal(init.redirect, 'manual')
    assert.ok(!url.href.includes(KEY))
  }
  assert.equal(calls[0].url.searchParams.has('page'), false)
  assert.equal(calls[1].url.searchParams.get('page'), 'cursor-2')
})

test('OpenAI: 이전 주기와 섞인 UTC 하루 버킷은 합계에서 빼고 따로 알린다', async () => {
  const utcDay = Date.UTC(2030, 11, 9) / 1000
  fakeFetch(openaiPage([bucket(utcDay, 7), bucket(utcDay + 86_400, 2)]))
  const usage = await openai()
  assert.equal(usage.spent, usd(2))
  assert.equal(usage.excluded, usd(7))
})

test('OpenAI: 내역이 비면 0달러가 아니라 미집계다', async () => {
  fakeFetch(openaiPage([bucket(OPENAI_CYCLE.start / 1000)]))
  assert.equal((await openai()).reported, false)
})

test('Claude: 헤더와 날짜를 문서대로 보내고 센트를 달러로 바꾼다', async () => {
  const calls = fakeFetch(
    claudePage(['41280.000000'], '2030-12-18T02:00:00Z', 'cursor-2'),
    claudePage(['120.500000'], '2030-12-18T02:00:00Z')
  )
  const usage = await claude('2030-12-18 12:34')
  assert.equal(usage.spent, usd(414.005))
  assert.equal(usage.dataAsOf, Date.UTC(2030, 11, 18, 2))
  const [{ url, headers }] = calls
  assert.equal(url.origin + url.pathname, 'https://api.anthropic.com/v1/organizations/analytics/cost')
  assert.equal(url.searchParams.get('starting_at'), '2030-12-17T15:00:00Z')
  assert.equal(url.searchParams.get('ending_at'), '2030-12-18T03:00:00Z')
  assert.equal(headers['x-api-key'], KEY)
  assert.equal(headers['anthropic-version'], '2026-10-21')
  assert.equal(headers['anthropic-beta'], 'analytics-usage-cost-2026-08-24')
  assert.equal(calls[1].url.searchParams.get('page'), 'cursor-2')
})

test('Claude: 정시가 아닌 시작은 첫 정시까지 1분 버킷으로 나눠 이전 주기를 섞지 않는다', async () => {
  assert.deepEqual(claudeRanges(CLAUDE_CYCLE.start, kst('2031-01-05 17:30')), [
    {
      starting_at: '2031-01-05T05:20:00Z',
      ending_at: '2031-01-05T06:00:00Z',
      time_bucket_width: '1m',
      limit: '1000'
    },
    { starting_at: '2031-01-05T06:00:00Z', ending_at: '2031-01-05T08:00:00Z', limit: '1000' }
  ])
  assert.deepEqual(claudeRanges(CLAUDE_CYCLE.start, CLAUDE_CYCLE.start + 30_000), [])
  assert.equal(claudeRanges(CLAUDE_CYCLE.start, kst('2031-01-05 14:30'))[0].ending_at, '2031-01-05T05:30:00Z')
  const lastBody = claudeRanges(CLAUDE_CYCLE.start, CLAUDE_CYCLE.end - 1)[1]
  assert.ok(Date.parse(lastBody.ending_at) - Date.parse(lastBody.starting_at) <= 31 * 86_400_000)
  fakeFetch(claudePage(['100'], '2031-01-05T08:00:00Z'), claudePage(['250'], '2031-01-05T08:00:00Z'))
  assert.equal((await claude('2031-01-05 17:30', CLAUDE_CYCLE)).spent, usd(3.5))
})

test('Claude: 집계 기준이 없으면 미집계, 있으면 빈 내역도 실제 0달러다', async () => {
  fakeFetch(claudePage([], null))
  assert.equal((await claude('2030-12-18 12:00')).reported, false)
  fakeFetch(claudePage([], '2030-12-18T02:00:00Z'))
  const usage = await claude('2030-12-18 12:00')
  assert.equal(usage.reported, true)
  assert.equal(usage.spent, 0n)
})

test('Claude: 만료된 커서(410)는 첫 페이지부터 다시 더한다', async () => {
  const calls = fakeFetch(
    claudePage(['100'], '2030-12-18T02:00:00Z', 'old'),
    { status: 410 },
    claudePage(['300'], '2030-12-18T02:00:00Z')
  )
  assert.equal((await claude('2030-12-18 12:00')).spent, usd(3))
  assert.equal(calls[2].url.searchParams.has('page'), false)
})

test('실패는 종류만 남기고 키나 원문을 담지 않는다', async () => {
  const cases: [Reply, string][] = [
    [{ status: 401, body: { error: { message: `bad key ${KEY}` } } }, 'auth'],
    [{ status: 403 }, 'forbidden'],
    [{ status: 429 }, 'rate-limit'],
    [{ status: 500 }, 'server'],
    [{ status: 400 }, 'rejected'],
    [{ status: 302 }, 'redirect'],
    [{ raw: '<html>' }, 'format'],
    [new TypeError(`Headers: "Bearer ${KEY}" is invalid`), 'offline']
  ]
  for (const [reply, kind] of cases) {
    const calls = fakeFetch(reply)
    await assert.rejects(openai(), fails(kind))
    assert.equal(calls.length, 1)
  }
})

test('일부만 더한 합계나 모르는 통화를 내놓지 않는다', async () => {
  const day = OPENAI_CYCLE.start / 1000
  const broken: Reply[] = [
    { body: {} },
    { body: { data: [], has_more: true, next_page: null } },
    { body: { data: [bucket(day, 'abc')], has_more: false } },
    { body: { data: [{ start_time: day, results: [{ amount: { value: 1, currency: 'eur' } }] }], has_more: false } }
  ]
  for (const reply of broken) {
    fakeFetch(reply)
    await assert.rejects(openai(), fails('format'))
  }
  fakeFetch(openaiPage([], 'same'), openaiPage([], 'same'))
  await assert.rejects(openai(), fails('format'))
})

test('제한 시간이 지나면 오프라인이 아니라 응답 지연이다', async () => {
  const controller = new AbortController()
  globalThis.fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })
  const pending = fetchUsage('openai', KEY, OPENAI_CYCLE, { now: 0, signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, fails('timeout'))
})
