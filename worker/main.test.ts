import { readFileSync } from 'node:fs'
import { mock } from 'node:test'
import { afterEach, assert, beforeEach, hostError, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { MeterState, ServiceId } from '../src/protocol'
import { MINUTE, parseKst } from './cycle'
import * as main from './main'
import { TEXT_LIMIT, TOOLTIP_LIMIT } from './view'

const CLAUDE_KEY = 'sk-ant-admin01-FAKE-FOR-TESTS'
const OPENAI_KEY = 'sk-admin-FAKE-FOR-TESTS-0000'
const NEW_KEY = 'sk-ant-admin01-FAKE-REPLACEMENT'
const NOW = '2030-12-18 12:00'
// 실제 Orca는 매니페스트 기본값을 합쳐 주지만 모의 호스트는 그러지 않는다.
const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'))
const DEFAULTS = Object.fromEntries(
  manifest.contributes.settings.map((setting: { key: string; default: string | number }) => [setting.key, setting.default])
)
// 기본값과 다른 갱신일로 주기 경계를 시험한다.
const SETTINGS = {
  ...DEFAULTS,
  claudeRenewalDay: 5,
  claudeRenewalTime: '14:20',
  claudeFirstGrantStart: '2030-12-18 00:00',
  openaiRenewalDay: 10,
  openaiRenewalTime: '00:00'
}
const kst = (text: string): number => parseKst(text) ?? Number.NaN

type Pending = { service: ServiceId; key: string; signal: AbortSignal; reply: (response: Response) => void }
const realFetch = globalThis.fetch
let answer: (request: Pending) => void
let requests: Pending[]
let worker: TestWorker | undefined

const claudeSpent = (dollars: number, refreshed: string | null = '2030-12-18T02:00:00Z'): Response =>
  Response.json({
    data: refreshed === null ? [] : [{ cost: { amount: (dollars * 100).toFixed(6), currency: 'USD' } }],
    data_refreshed_at: refreshed,
    has_more: false,
    next_page: null
  })
const openaiSpent = (dollars: number): Response =>
  Response.json({
    data: [
      {
        start_time: Date.UTC(2030, 11, 16) / 1000,
        results: [{ amount: { value: dollars, currency: 'usd' } }]
      }
    ],
    has_more: false,
    next_page: null
  })
const spent = (claude: number, openai: number) => (request: Pending) =>
  request.reply(request.service === 'claude' ? claudeSpent(claude) : openaiSpent(openai))

beforeEach(() => {
  mock.timers.enable({ apis: ['Date', 'setInterval'], now: kst(NOW) })
  // 설정 패널을 여는 실제 Orca CLI가 테스트에서 실행되지 않게 한다.
  process.env.PATH = ''
  process.env.ORCA_APP_RESOURCES_PATH = '/nonexistent'
  requests = []
  answer = spent(12.34, 50)
  globalThis.fetch = (input, init) =>
    new Promise((resolve, reject) => {
      const headers = init?.headers as Record<string, string>
      const service = String(input).startsWith('https://api.anthropic.com/') ? 'claude' : 'openai'
      const key = headers['x-api-key'] ?? headers.authorization.replace('Bearer ', '')
      const signal = init?.signal as AbortSignal
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      const request = { service, key, signal, reply: resolve } as const
      requests.push(request)
      answer(request)
    })
})
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
  globalThis.fetch = realFetch
  mock.timers.reset()
})

async function start(options: Parameters<typeof mockHost>[0] = {}): Promise<TestWorker> {
  worker = await mountWorker(main, { host: mockHost({ ...options, settings: { ...SETTINGS, ...options.settings } }) })
  await settle()
  return worker
}
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}
async function pass(ms: number): Promise<void> {
  mock.timers.tick(ms)
  await settle()
}
const both = { secrets: { 'claude-admin-key': CLAUDE_KEY, 'openai-admin-key': OPENAI_KEY } }
const state = (): Promise<MeterState> => worker!.request('meter.state')
type Item = { id: string; text: string; tone: string; tooltip: string }
function bar(id: ServiceId): Item {
  const updates = worker!.host.callsOf('statusBar.update').map((params) => params as Item)
  const last = updates.filter((item) => item.id === id && item.text !== undefined).at(-1)
  assert.ok(last, `${id} 상태바 갱신 없음`)
  return last
}
const asked = (service: ServiceId): number => requests.filter((request) => request.service === service).length
function refreshItem(): Omit<Item, 'text'> {
  const declared = manifest.contributes.statusBarItems.find(({ id }: Item) => id === 'refresh')
  const updates = worker!.host.callsOf('statusBar.update').map((params) => params as Item)
  return Object.assign({ tone: 'neutral' }, declared, ...updates.filter(({ id }) => id === 'refresh'))
}
function assertNoKeyLeak(): void {
  const { host, logs, posts } = worker!
  const outside = host.calls.filter(({ method }) => !method.startsWith('secrets.'))
  const seen = JSON.stringify([outside, logs, posts])
  for (const key of [CLAUDE_KEY, OPENAI_KEY, NEW_KEY]) {
    assert.ok(!seen.includes(key))
  }
}

test('켜지면 두 서비스를 따로 조회해 지출과 추정 잔액을 그린다', async () => {
  await start(both)
  assert.equal(bar('claude').text, 'Claude $12.34 / ≈$87.66')
  assert.equal(bar('openai').text, 'OpenAI $50.00 / ≈$50.00')
  assert.equal(bar('claude').tone, 'neutral')
  const { tooltip } = bar('claude')
  for (const part of [
    '소진 12.3%',
    '예산 $100.00',
    '조회 2030-12-18 00:00~12-18 12:00',
    '다음 갱신 2031-01-05 14:20 KST',
    '마지막 성공 12-18 12:00',
    '집계 기준 12-18 11:00',
    '실제 크레딧과 다를 수'
  ]) {
    assert.ok(tooltip.includes(part), `${part}: ${tooltip}`)
  }
  assert.deepEqual(worker!.refusals, [])
  assertNoKeyLeak()
})

test('키가 없으면 요청하지 않고 0달러 대신 키 설정을 보인다', async () => {
  await start()
  assert.equal(requests.length, 0)
  assert.equal(bar('claude').text, 'Claude 키 설정')
  assert.equal(bar('openai').text, 'OpenAI 키 설정')
  assert.match(String(await worker!.command('press-claude')), /오른쪽 사이드바/)
  assert.equal(requests.length, 0)
})

test('설치 직후 기본 설정에서는 키를 기다릴 뿐 요청도 오류도 없다', async () => {
  await start({ settings: DEFAULTS })
  await pass(30 * MINUTE)
  assert.equal(requests.length, 0)
  const { encryption, services } = await state()
  assert.equal(encryption, true)
  for (const [service, start] of [['claude', '2030-12-01 00:00'], ['openai', '2030-12-01 09:00']] as const) {
    assert.equal(services[service].keyState, 'missing')
    assert.equal(services[service].problem, null)
    assert.ok(services[service].details[0].value.startsWith(start))
  }
  assert.deepEqual(worker!.refusals, [])
})

test('등록된 항목을 누르면 바로 다시 조회한다', async () => {
  await start(both)
  answer = spent(20, 50)
  assert.equal(await worker!.command('press-claude'), 'Claude $20.00 / ≈$80.00')
  assert.equal(requests.filter(({ service }) => service === 'claude').length, 2)
  assert.equal(requests.filter(({ service }) => service === 'openai').length, 1)
})

test('전체 새로고침 아이콘은 톱니바퀴 바로 왼쪽에 있고 명령과 이어진다', async () => {
  const { statusBarItems, commands } = manifest.contributes
  assert.deepEqual(statusBarItems.map(({ id }: Item) => id), ['claude', 'openai', 'refresh', 'settings'])
  assert.deepEqual(statusBarItems[2], {
    id: 'refresh',
    icon: 'refresh',
    tooltip: '전체 새로고침',
    command: 'refresh-all'
  })
  assert.ok(commands.some(({ id }: Item) => id === 'refresh-all'))
  await start(both)
  assert.equal(await worker!.command('refresh-all'), 'Claude $12.34 / ≈$87.66 · OpenAI $50.00 / ≈$50.00')
  assert.deepEqual(worker!.refusals, [])
})

test('전체 새로고침은 기존 금액을 둔 채 두 서비스를 함께 조회하고, 끝나면 표시를 되돌린다', async () => {
  await start(both)
  answer = () => undefined
  const pressed = worker!.command('refresh-all')
  await settle()
  assert.deepEqual([asked('claude'), asked('openai')], [2, 2])
  assert.equal(bar('claude').text, 'Claude $12.34 / ≈$87.66')
  assert.equal(bar('openai').text, 'OpenAI $50.00 / ≈$50.00')
  assert.equal(refreshItem().tone, 'accent')
  assert.match(refreshItem().tooltip, /새로고침하는 중/)
  requests.slice(2).forEach(spent(20, 60))
  assert.equal(await pressed, 'Claude $20.00 / ≈$80.00 · OpenAI $60.00 / ≈$40.00')
  assert.equal(bar('claude').text, 'Claude $20.00 / ≈$80.00')
  assert.equal(bar('openai').text, 'OpenAI $60.00 / ≈$40.00')
  assert.equal(refreshItem().tone, 'neutral')
  assert.equal(refreshItem().tooltip, '전체 새로고침')
  assertNoKeyLeak()
})

test('전체 연타와 개별·패널·자동 갱신이 겹쳐도 서비스마다 한 번만 조회한다', async () => {
  await start(both)
  answer = () => undefined
  await pass(10 * MINUTE)
  assert.deepEqual([asked('claude'), asked('openai')], [2, 2])
  const pressed = ['refresh-all', 'refresh-all', 'press-claude', 'press-openai', 'refresh-all'].map((id) =>
    worker!.command(id)
  )
  const fromPanel = worker!.request('meter.refresh', { service: 'claude' })
  await pass(MINUTE)
  assert.deepEqual([asked('claude'), asked('openai')], [2, 2])

  // Claude만 끝나고 OpenAI를 기다리는 동안 또 눌러도 Claude를 다시 조회하지 않는다.
  requests.filter(({ service }) => service === 'claude').at(-1)?.reply(claudeSpent(20))
  await settle()
  assert.equal(bar('claude').text, 'Claude $20.00 / ≈$80.00')
  pressed.push(worker!.command('refresh-all'))
  await settle()
  assert.deepEqual([asked('claude'), asked('openai')], [2, 2])
  assert.equal(refreshItem().tone, 'accent')

  requests.filter(({ service }) => service === 'openai').at(-1)?.reply(openaiSpent(60))
  await Promise.all([...pressed, fromPanel])
  assert.equal(refreshItem().tone, 'neutral')
  answer = spent(21, 61)
  await worker!.command('refresh-all')
  assert.deepEqual([asked('claude'), asked('openai')], [3, 3])
})

test('전체 새로고침 뒤에도 자동 갱신은 마지막 조회부터 10분 간격이다', async () => {
  await start(both)
  await pass(5 * MINUTE)
  await worker!.command('refresh-all')
  assert.equal(requests.length, 4)
  await pass(9 * MINUTE)
  assert.equal(requests.length, 4)
  await pass(MINUTE)
  assert.equal(requests.length, 6)
})

test('전체 새로고침에서 한쪽이 실패해도 다른 쪽은 갱신하고 실패한 쪽은 이전 금액을 남긴다', async () => {
  for (const failing of ['claude', 'openai'] as const) {
    answer = spent(12.34, 50)
    await start(both)
    answer = (request) =>
      request.service === failing ? request.reply(new Response('', { status: 500 })) : spent(20, 60)(request)
    await worker!.command('refresh-all')
    assert.equal(bar('claude').text, failing === 'claude' ? 'Claude $12.34 / ≈$87.66 · 서버 오류' : 'Claude $20.00 / ≈$80.00')
    assert.equal(bar('openai').text, failing === 'openai' ? 'OpenAI $50.00 / ≈$50.00 · 서버 오류' : 'OpenAI $60.00 / ≈$40.00')
    assert.equal(refreshItem().tone, 'neutral')
    await worker!.deactivate()
  }
})

test('전체 새로고침은 키가 없는 쪽을 건너뛰고 설정 패널을 열지 않는다', async () => {
  await start({ secrets: { 'openai-admin-key': OPENAI_KEY } })
  answer = spent(20, 60)
  assert.equal(await worker!.command('refresh-all'), 'Claude 키 설정 · OpenAI $60.00 / ≈$40.00')
  assert.deepEqual([asked('claude'), asked('openai')], [0, 2])
  await worker!.request('meter.deleteKey', { service: 'openai' })
  await settle()
  assert.equal(await worker!.command('refresh-all'), 'Claude 키 설정 · OpenAI 키 설정')
  assert.equal(requests.length, 2)
  assert.ok(!JSON.stringify(worker!.host.callsOf('statusBar.update')).includes('열지 못했습니다'))
})

test('10분마다 조회하고 그 전에는 하지 않는다', async () => {
  await start(both)
  await pass(9 * MINUTE)
  assert.equal(requests.length, 2)
  await pass(MINUTE)
  assert.equal(requests.length, 4)
})

test('80%는 경고, 95%는 위험, 예산을 넘으면 초과금액을 보인다', async () => {
  answer = spent(79.99, 80)
  await start(both)
  assert.equal(bar('claude').tone, 'neutral')
  assert.ok(bar('claude').tooltip.includes('소진 79.9%'))
  assert.equal(bar('openai').tone, 'warning')
  answer = spent(95, 112.345)
  await worker!.command('press-claude')
  await worker!.command('press-openai')
  assert.equal(bar('claude').tone, 'danger')
  assert.equal(bar('openai').tone, 'danger')
  assert.equal(bar('openai').text, 'OpenAI $112.35 / ≈$0.00 (초과 $12.35)')
})

test('한쪽이 실패해도 다른 쪽은 그대로다', async () => {
  answer = (request) =>
    request.service === 'claude'
      ? request.reply(new Response(`bad ${CLAUDE_KEY}`, { status: 401 }))
      : request.reply(openaiSpent(50))
  await start(both)
  assert.equal(bar('claude').text, 'Claude 키 만료·무효')
  assert.equal(bar('claude').tone, 'warning')
  assert.equal(bar('openai').text, 'OpenAI $50.00 / ≈$50.00')
  assert.match(String((await state()).services.claude.problem), /만료/)
  assertNoKeyLeak()
})

test('갱신에 실패하면 이전 값에 실패를 표시하고 오프라인은 1분 뒤 다시 조회한다', async () => {
  await start(both)
  const online = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new TypeError('fetch failed'))
  await pass(10 * MINUTE)
  assert.equal(bar('claude').text, 'Claude $12.34 / ≈$87.66 · 오프라인')
  assert.ok(bar('claude').tooltip.includes('마지막 성공 12-18 12:00'))
  globalThis.fetch = online
  await pass(MINUTE)
  assert.equal(bar('claude').text, 'Claude $12.34 / ≈$87.66')
})

test('아직 집계되지 않았으면 0달러로 보이지 않는다', async () => {
  answer = (request) =>
    request.reply(
      request.service === 'claude'
        ? claudeSpent(0, null)
        : Response.json({ data: [], has_more: false, next_page: null })
    )
  await start(both)
  assert.equal(bar('claude').text, 'Claude 집계 전')
  assert.equal(bar('openai').text, 'OpenAI 집계 전')
})

test('주기가 바뀌면 이전 주기 금액과 경계에 걸친 늦은 응답을 버린다', async () => {
  await start(both)
  answer = () => undefined
  mock.timers.setTime(kst('2031-01-05 14:19'))
  await pass(MINUTE / 2)
  const late = requests.filter(({ service }) => service === 'claude').at(-1)
  assert.equal(bar('claude').text, 'Claude $12.34 / ≈$87.66')
  await pass(MINUTE / 2)
  assert.equal(bar('claude').text, 'Claude 집계 전')
  assert.equal(late?.signal.aborted, true)
  late?.reply(claudeSpent(90))
  await settle()
  assert.equal(bar('claude').text, 'Claude 집계 전')
  answer = (request) => request.reply(claudeSpent(3, '2031-01-05T05:30:00Z'))
  await pass(10 * MINUTE)
  assert.equal(bar('claude').text, 'Claude $3.00 / ≈$97.00')
  assert.ok(bar('claude').tooltip.includes('조회 2031-01-05 14:20~'))
})

test('키를 바꾸면 이전 키의 늦은 응답을 버린다', async () => {
  answer = () => undefined
  await start(both)
  const old = requests.find(({ service }) => service === 'claude')
  assert.ok(old)
  assert.deepEqual(await worker!.request('meter.saveKey', { service: 'claude', key: ` ${NEW_KEY}\n` }), { ok: true })
  await settle()
  assert.equal(old.signal.aborted, true)
  const next = requests.filter(({ service }) => service === 'claude').at(-1)
  assert.equal(next?.key, NEW_KEY)
  next?.reply(claudeSpent(5))
  old.reply(claudeSpent(99))
  await settle()
  assert.equal(bar('claude').text, 'Claude $5.00 / ≈$95.00')
  assert.equal(worker!.host.data().secrets['claude-admin-key'], NEW_KEY)
  assertNoKeyLeak()
})

test('키를 지우면 저장소와 화면에서 사라지고 다른 서비스 키는 남는다', async () => {
  await start(both)
  assert.deepEqual(await worker!.request('meter.deleteKey', { service: 'claude' }), { ok: true })
  await settle()
  assert.equal(bar('claude').text, 'Claude 키 설정')
  assert.deepEqual(worker!.host.data().secrets, { 'openai-admin-key': OPENAI_KEY })
})

test('암호화할 수 없으면 저장하지 않고 어디에도 남기지 않는다', async () => {
  await start({ results: { 'secrets.protection': { status: 'unavailable' } } })
  const outcome = await worker!.request('meter.saveKey', { service: 'claude', key: CLAUDE_KEY })
  assert.equal(outcome.ok, false)
  assert.equal(worker!.host.callsOf('secrets.set').length, 0)
  assert.deepEqual(worker!.host.data(), { storage: {}, settings: SETTINGS, secrets: {} })
  assert.equal((await state()).encryption, false)
  assertNoKeyLeak()
})

test('다른 제공사 키나 형식이 틀린 키는 저장하지도 보내지도 않는다', async () => {
  await start()
  for (const [service, key] of [
    ['claude', OPENAI_KEY],
    ['openai', CLAUDE_KEY],
    ['claude', 'sk-ant-short'],
    ['openai', `${OPENAI_KEY}\nx-evil: 1`]
  ] as const) {
    const outcome = await worker!.request('meter.saveKey', { service, key })
    assert.ok(!outcome.ok && !outcome.message.includes(key))
  }
  await settle()
  assert.equal(requests.length, 0)
  assert.equal(worker!.host.callsOf('secrets.set').length, 0)
})

test('보안 저장소를 읽지 못하면 키 없음과 구분한다', async () => {
  await start({ results: { 'secrets.get': hostError('action_failed', 'failed to decrypt') } })
  assert.equal(bar('claude').text, 'Claude 키 읽기 실패')
  assert.equal((await state()).services.claude.keyState, 'unreadable')
  assert.equal(requests.length, 0)
})

test('예산만 바꾸면 다시 계산만 하고, 갱신일을 바꾸면 새 주기로 다시 조회한다', async () => {
  await start(both)
  const form = (await state()).services.openai.form
  assert.deepEqual(form, { budget: '100', day: '10', time: '00:00', firstGrantStart: '' })
  await worker!.request('meter.saveSettings', { service: 'openai', form: { ...form, budget: '60' } })
  await settle()
  assert.equal(bar('openai').text, 'OpenAI $50.00 / ≈$10.00')
  assert.equal(bar('openai').tone, 'warning')
  assert.equal(requests.length, 2)
  await worker!.request('meter.saveSettings', { service: 'openai', form: { ...form, day: '15', time: '9:30' } })
  await settle()
  assert.equal(requests.length, 3)
  assert.ok((await state()).services.openai.details[0].value.startsWith('2030-12-15 09:30 ~ 2031-01-15 09:30'))
})

test('잘못된 설정은 저장하지 않고, Orca 설정에서 틀리게 넣은 값은 0이나 기본값으로 넘기지 않는다', async () => {
  await start({ ...both, settings: { claudeRenewalTime: '25:99' } })
  assert.equal(bar('claude').text, 'Claude 설정 확인')
  assert.equal(requests.filter(({ service }) => service === 'claude').length, 0)
  const { form, keyState } = (await state()).services.claude
  assert.equal(keyState, 'registered')
  for (const change of [{ budget: '0' }, { budget: '-5' }, { day: '32' }, { time: '7' }, { firstGrantStart: '2031-02-30 00:00' }]) {
    const outcome = await worker!.request('meter.saveSettings', {
      service: 'claude',
      form: { ...form, time: '14:20', ...change }
    })
    assert.equal(outcome.ok, false, JSON.stringify(change))
  }
  assert.equal(worker!.host.callsOf('settings.set').length, 0)
})

test('첫 지급 시작 전이면 조회하지 않는다', async () => {
  await start({ ...both, settings: { claudeFirstGrantStart: '2030-12-25 00:00' } })
  assert.equal(bar('claude').text, 'Claude 지급 전')
  assert.equal(requests.filter(({ service }) => service === 'claude').length, 0)
})

test('금액이 아주 커도 Orca의 길이 제한 안에 든다', async () => {
  answer = spent(98_765_432.1, 98_765_432.1)
  await start({ ...both, settings: { claudeBudgetUsd: 1_000_000, openaiBudgetUsd: 1_000_000 } })
  globalThis.fetch = () => Promise.reject(new TypeError('fetch failed'))
  await pass(10 * MINUTE)
  for (const service of ['claude', 'openai'] as const) {
    assert.ok(bar(service).text.length <= TEXT_LIMIT)
    assert.ok(bar(service).tooltip.length <= TOOLTIP_LIMIT)
    assert.ok(bar(service).tooltip.endsWith('늦을 수 있음'), bar(service).tooltip)
  }
  assert.deepEqual(worker!.refusals, [])
})
