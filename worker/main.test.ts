import { readFileSync } from 'node:fs'
import { mock } from 'node:test'
import { afterEach, assert, beforeEach, hostError, mockHost, mount, mountWorker, test, type TestWorker } from 'orca/testing'
import { AMOUNT_OPTIONS, PROVIDER_OPTIONS, displayFromSettings } from '../src/display'
import * as panelModule from '../src/panel'
import type { MeterState, ServiceId } from '../src/protocol'
import { MINUTE, parseKst } from './cycle'
import * as main from './main'
import { TEXT_LIMIT } from './view'

const CLAUDE_KEY = 'sk-ant-admin01-FAKE-FOR-TESTS'
const OPENAI_KEY = 'sk-admin-FAKE-FOR-TESTS-0000'
const NEW_KEY = 'sk-ant-admin01-FAKE-REPLACEMENT'
const NOW = '2030-12-18 12:00'
// 실제 Orca는 매니페스트 기본값을 합쳐 주지만 모의 호스트는 그러지 않는다.
const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'))
const DEFAULTS = Object.fromEntries(
  manifest.contributes.settings.map((setting: { key: string; default: string | number | boolean }) => [setting.key, setting.default])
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
const detailed = { ...both, settings: { displayAmount: 'both', showRenewalDays: true } }
const state = (): Promise<MeterState> => worker!.request('meter.state')
type Item = { id: string; text: string; tone: string; tooltip: string }
function bar(id: ServiceId): Item {
  const updates = worker!.host.callsOf('statusBar.update').map((params) => params as Item)
  const last = updates.filter((item) => item.id === id && item.text !== undefined).at(-1)
  assert.ok(last, `${id} 상태바 갱신 없음`)
  return last
}
const asked = (service: ServiceId): number => requests.filter((request) => request.service === service).length
function assertNoKeyLeak(): void {
  const { host, logs, posts } = worker!
  const outside = host.calls.filter(({ method }) => !method.startsWith('secrets.'))
  const seen = JSON.stringify([outside, logs, posts])
  for (const key of [CLAUDE_KEY, OPENAI_KEY, NEW_KEY]) {
    assert.ok(!seen.includes(key))
  }
}

test('기본은 사용액만 짧게 보이고 추정 잔액과 갱신일은 마우스를 올리면 보인다', async () => {
  await start(both)
  assert.equal(bar('claude').text, 'Claude $12.34 사용')
  assert.equal(bar('openai').text, 'OpenAI $50.00 사용')
  assert.equal(bar('claude').tone, 'neutral')
  assert.equal(bar('claude').tooltip, '$12.34 사용 · 추정 잔액 ≈$87.66 · 갱신까지 18일\n클릭하여 새로고침 · 마지막 조회 12:00')
  assert.equal(bar('openai').tooltip, '$50.00 사용 · 추정 잔액 ≈$50.00 · 갱신까지 23일\n클릭하여 새로고침 · 마지막 조회 12:00')
  assert.deepEqual((await state()).services.claude.details, [
    { label: '이번 주기', value: '2030-12-18 00:00 ~ 2031-01-05 14:20 KST' },
    { label: '월 예산', value: '$100.00' },
    { label: '이번 주기 지출', value: '$12.34' },
    { label: '추정 잔액', value: '≈$87.66' },
    { label: '소진율', value: '12.3%' },
    { label: '마지막 성공', value: '2030-12-18 12:00 KST' },
    { label: '집계 기준', value: '2030-12-18 11:00 KST' }
  ])
  assert.deepEqual(worker!.refusals, [])
  assertNoKeyLeak()
})

test('환경설정과 패널은 같은 선택지와 기본값을 쓰고, 모르는 표시 값은 무시한다', () => {
  for (const [key, options] of [['displayAmount', AMOUNT_OPTIONS], ['displayProvider', PROVIDER_OPTIONS]] as const) {
    const setting = manifest.contributes.settings.find((item: { key: string }) => item.key === key)
    assert.deepEqual(setting.enum, options.map(({ value }) => value))
    assert.deepEqual(setting.enumLabels, options.map(({ label }) => label))
  }
  assert.deepEqual(displayFromSettings({}), displayFromSettings(DEFAULTS))
  assert.deepEqual(
    displayFromSettings({ displayAmount: 'unknown', displayProvider: null, showRenewalDays: 'false' }),
    displayFromSettings({})
  )
})

test('표시를 바꾸면 재조회 없이 두 서비스가 바뀌고 저장한 조합은 재시작 후에도 유지된다', async () => {
  let initial: MeterState
  const running = await start({ ...both, requests: { 'meter.state': () => initial } })
  initial = await state()
  const panel = await mount(panelModule, { host: running.host })
  try {
    for (const [value, expected] of [
      ['compact', 'Claude $12.34'],
      ['balance', 'Claude 잔액 ≈$87.66'],
      ['percent', 'Claude 12.3% 사용'],
      ['both', 'Claude $12.34 / ≈$87.66'],
      ['spent', 'Claude $12.34 사용']
    ]) {
      await panel.select({ label: '표시 항목' }, value)
      await settle()
      assert.equal(bar('claude').text, expected)
      await panel.post('meter.changed', await state())
    }
    await panel.select({ label: '서비스 표시' }, 'both')
    await settle()
    assert.equal(bar('claude').text, '✳︎ Claude $12.34 사용')
    await panel.select({ label: '서비스 표시' }, 'icon')
    await panel.toggle({ label: '남은 일수 표시' })
    await panel.toggle({ label: '숫자 크게 보기' })
    await settle()
    assert.equal(bar('claude').text, '✳︎ $𝟭𝟮.𝟯𝟰 사용 · 18일')
    assert.equal(bar('openai').text, '❁ $𝟱𝟬.𝟬𝟬 사용 · 23일')
    assert.match(bar('openai').tooltip, /^OpenAI · \$50.00 사용 · 추정 잔액 ≈\$50.00/)
    assert.equal(requests.length, 2)
    assert.deepEqual(running.refusals, [])
    assertNoKeyLeak()
  } finally {
    await panel.unmount()
  }
  const { settings } = running.host.data()
  await running.deactivate()
  await start({ ...both, settings: displayFromSettings(settings) })
  assert.equal(bar('openai').text, '❁ $𝟱𝟬.𝟬𝟬 사용 · 23일')
})

test('아이콘만 표시할 때에도 조회 실패와 키 등록 안내를 서비스별로 구분한다', async () => {
  answer = (request) => request.reply(new Response('', { status: 403 }))
  await start({ secrets: { 'claude-admin-key': CLAUDE_KEY }, settings: { displayProvider: 'icon' } })
  assert.equal(bar('claude').text, '✳︎ 권한 없음')
  assert.match(bar('claude').tooltip, /^Claude · 조회 실패/)
  assert.equal(bar('openai').text, '❁ 키 설정')
  assert.match(bar('openai').tooltip, /^OpenAI · 키 없음/)
})

test('키가 없으면 요청하지 않고 0달러 대신 키 설정을 보인다', async () => {
  await start()
  assert.equal(requests.length, 0)
  assert.equal(bar('claude').text, 'Claude 키 설정')
  assert.equal(bar('openai').text, 'OpenAI 키 설정')
  assert.equal(bar('claude').tooltip, '키 없음 · 클릭하여 설정 열기')
  assert.match(String(await worker!.command('press-claude')), /오른쪽 사이드바/)
  const fallback = worker!.host.callsOf('statusBar.update').at(-1) as Item
  assert.equal(fallback.id, 'claude')
  assert.match(fallback.tooltip, /오른쪽 사이드바/)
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
  assert.equal(await worker!.command('press-claude'), 'Claude $20.00 사용')
  assert.equal(requests.filter(({ service }) => service === 'claude').length, 2)
  assert.equal(requests.filter(({ service }) => service === 'openai').length, 1)
})

test('설정 열기 명령이 실패하면 상태바를 건드리지 않고 사이드바를 안내한다', async () => {
  const { commands, panels } = manifest.contributes
  assert.equal(commands.find(({ id }: Item) => id === 'open-settings')?.title, 'API 크레딧: 설정 열기')
  assert.ok(panels.some(({ id }: Item) => id === 'settings'))
  const running = await start(both)
  const before = running.host.callsOf('statusBar.update').length
  assert.match(String(await running.command('open-settings')), /오른쪽 사이드바/)
  assert.equal(running.host.callsOf('statusBar.update').length, before)
})

test('상태바에는 서비스별 새로고침을 연결한 두 금액만 있고, 전체 새로고침은 명령으로 실행한다', async () => {
  const { statusBarItems, commands } = manifest.contributes
  assert.deepEqual(statusBarItems.map(({ id }: Item) => id), ['claude', 'openai'])
  for (const item of statusBarItems) {
    assert.equal(item.command, `press-${item.id}`)
    assert.equal(item.icon, undefined)
  }
  assert.ok(commands.some(({ id }: Item) => id === 'refresh-all'))
  await start(both)
  assert.equal(
    await worker!.command('refresh-all'),
    'Claude $12.34 사용 · OpenAI $50.00 사용'
  )
  assert.deepEqual([asked('claude'), asked('openai')], [2, 2])
  // 없어진 항목을 갱신하면 Orca가 거절한다.
  const updated = worker!.host.callsOf('statusBar.update').map((params) => (params as Item).id)
  assert.deepEqual([...new Set(updated)].sort(), ['claude', 'openai'])
  assert.deepEqual(worker!.refusals, [])
  assert.deepEqual(worker!.logs, [])
})

test('전체 새로고침은 기존 금액을 둔 채 두 서비스를 함께 조회하고, 조회하는 동안 툴팁으로 알린다', async () => {
  await start(both)
  answer = () => undefined
  const pressed = worker!.command('refresh-all')
  await settle()
  assert.deepEqual([asked('claude'), asked('openai')], [2, 2])
  assert.equal(bar('claude').text, 'Claude $12.34 사용')
  assert.equal(bar('openai').text, 'OpenAI $50.00 사용')
  assert.equal(bar('claude').tooltip.split('\n').at(-1), '조회하는 중 · 마지막 조회 12:00')
  assert.equal(bar('openai').tooltip.split('\n').at(-1), '조회하는 중 · 마지막 조회 12:00')
  requests.slice(2).forEach(spent(20, 60))
  assert.equal(await pressed, 'Claude $20.00 사용 · OpenAI $60.00 사용')
  assert.equal(bar('claude').text, 'Claude $20.00 사용')
  assert.equal(bar('openai').text, 'OpenAI $60.00 사용')
  assert.equal(bar('claude').tooltip.split('\n').at(-1), '클릭하여 새로고침 · 마지막 조회 12:00')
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
  assert.equal(bar('claude').text, 'Claude $20.00 사용')
  pressed.push(worker!.command('refresh-all'))
  await settle()
  assert.deepEqual([asked('claude'), asked('openai')], [2, 2])
  assert.equal(bar('claude').tooltip.split('\n').at(-1), '클릭하여 새로고침 · 마지막 조회 12:11')
  assert.equal(bar('openai').tooltip.split('\n').at(-1), '조회하는 중 · 마지막 조회 12:00')

  requests.filter(({ service }) => service === 'openai').at(-1)?.reply(openaiSpent(60))
  await Promise.all([...pressed, fromPanel])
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
    assert.equal(bar('claude').text, failing === 'claude' ? 'Claude $12.34 사용 · 서버 오류' : 'Claude $20.00 사용')
    assert.equal(bar('openai').text, failing === 'openai' ? 'OpenAI $50.00 사용 · 서버 오류' : 'OpenAI $60.00 사용')
    assert.equal(bar(failing).tooltip.split('\n').at(-1), '갱신 실패 · 클릭하여 다시 시도 · 마지막 조회 12:00')
    await worker!.deactivate()
  }
})

test('전체 새로고침은 키가 없는 쪽을 건너뛰고 설정 패널을 열지 않는다', async () => {
  await start({ secrets: { 'openai-admin-key': OPENAI_KEY } })
  answer = spent(20, 60)
  assert.equal(await worker!.command('refresh-all'), 'Claude 키 설정 · OpenAI $60.00 사용')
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
  await start(detailed)
  assert.equal(bar('claude').tone, 'neutral')
  assert.ok((await state()).services.claude.details.some(({ value }) => value === '79.9%'))
  assert.equal(bar('openai').tone, 'warning')
  answer = spent(95, 112.345)
  await worker!.command('press-claude')
  await worker!.command('press-openai')
  assert.equal(bar('claude').tone, 'danger')
  assert.equal(bar('openai').tone, 'danger')
  assert.equal(bar('openai').text, 'OpenAI $112.35 / ≈$0.00 (초과 $12.35) · 23일')
})

test('간결하게 표시해도 초과 경고와 실패 사유는 보이고 툴팁에서 초과액을 확인할 수 있다', async () => {
  answer = spent(104.23, 0)
  await start({ ...both, settings: { displayAmount: 'compact', displayProvider: 'icon' } })
  assert.equal(bar('openai').text, '❁ $0.00')
  answer = (request) => request.reply(new Response('', { status: 500 }))
  await worker!.command('press-claude')
  assert.equal(bar('claude').tone, 'danger')
  assert.equal(bar('claude').text, '✳︎ $104.23 · 초과 · 서버 오류')
  assert.ok(bar('claude').tooltip.includes('추정 잔액 ≈$0.00 (초과 $4.23)'))
})

test('한쪽이 실패해도 다른 쪽은 그대로다', async () => {
  answer = (request) =>
    request.service === 'claude'
      ? request.reply(new Response(`bad ${CLAUDE_KEY}`, { status: 401 }))
      : request.reply(openaiSpent(50))
  await start(both)
  assert.equal(bar('claude').text, 'Claude 키 만료·무효')
  assert.equal(bar('claude').tone, 'warning')
  assert.equal(bar('claude').tooltip, '조회 실패 · 설정 패널에서 키 확인')
  assert.equal(bar('openai').text, 'OpenAI $50.00 사용')
  assert.match(String((await state()).services.claude.problem), /만료/)
  assertNoKeyLeak()
})

test('갱신에 실패하면 이전 값에 실패를 표시하고 오프라인은 1분 뒤 다시 조회한다', async () => {
  await start(both)
  const online = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new TypeError('fetch failed'))
  await pass(10 * MINUTE)
  assert.equal(bar('claude').text, 'Claude $12.34 사용 · 오프라인')
  assert.equal(bar('claude').tooltip.split('\n').at(-1), '갱신 실패 · 클릭하여 다시 시도 · 마지막 조회 12:00')
  globalThis.fetch = online
  await pass(MINUTE)
  assert.equal(bar('claude').text, 'Claude $12.34 사용')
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
  assert.equal(bar('claude').tooltip.split('\n').at(-1), '클릭하여 새로고침 · 마지막 조회 12:00')
})

test('주기가 바뀌면 이전 주기 금액과 경계에 걸친 늦은 응답을 버린다', async () => {
  await start(detailed)
  answer = () => undefined
  mock.timers.setTime(kst('2031-01-05 14:19'))
  await pass(MINUTE / 2)
  const late = requests.filter(({ service }) => service === 'claude').at(-1)
  assert.equal(bar('claude').text, 'Claude $12.34 / ≈$87.66 · 오늘 갱신')
  await pass(MINUTE / 2)
  assert.equal(bar('claude').text, 'Claude 집계 전')
  assert.equal(late?.signal.aborted, true)
  late?.reply(claudeSpent(90))
  await settle()
  assert.equal(bar('claude').text, 'Claude 집계 전')
  answer = (request) => request.reply(claudeSpent(3, '2031-01-05T05:30:00Z'))
  await pass(10 * MINUTE)
  assert.equal(bar('claude').text, 'Claude $3.00 / ≈$97.00 · 31일')
  assert.ok((await state()).services.claude.details[0].value.startsWith('2031-01-05 14:20 ~'))
})

test('남은 날수는 서비스마다 다음 갱신일까지 한국 날짜로 세고, 자정에 조회 없이 바뀐다', async () => {
  mock.timers.setTime(kst('2030-12-31 23:55'))
  await start(detailed)
  assert.equal(bar('claude').text, 'Claude $12.34 / ≈$87.66 · 5일')
  assert.equal(bar('openai').text, 'OpenAI $50.00 / ≈$50.00 · 10일')
  await pass(5 * MINUTE - 15_000)
  assert.equal(bar('claude').text, 'Claude $12.34 / ≈$87.66 · 5일')
  const posts = worker!.posts.length
  await pass(15_000)
  assert.equal(bar('claude').text, 'Claude $12.34 / ≈$87.66 · 4일')
  assert.equal(bar('openai').text, 'OpenAI $50.00 / ≈$50.00 · 9일')
  assert.equal(bar('claude').tooltip.split('\n').at(-1), '클릭하여 새로고침 · 마지막 조회 12-31 23:55')
  assert.equal(requests.length, 2)
  assert.equal(worker!.posts.length, posts + 1)
})

test('갱신 당일에는 갱신 시각 전까지 오늘 갱신으로 보인다', async () => {
  mock.timers.setTime(kst('2031-01-04 23:59'))
  await start(detailed)
  assert.equal(bar('claude').text, 'Claude $12.34 / ≈$87.66 · 1일')
  await pass(MINUTE)
  assert.equal(bar('claude').text, 'Claude $12.34 / ≈$87.66 · 오늘 갱신')
  assert.equal(bar('openai').text, 'OpenAI $50.00 / ≈$50.00 · 5일')
})

test('자정에 갱신되는 서비스는 오늘 갱신 없이 바로 새 주기로 센다', async () => {
  mock.timers.setTime(kst('2031-01-09 23:59'))
  await start(detailed)
  assert.equal(bar('openai').text, 'OpenAI $50.00 / ≈$50.00 · 1일')
  const bucket = { start_time: kst('2031-01-10 00:00') / 1000, results: [{ amount: { value: 2, currency: 'usd' } }] }
  answer = (request) =>
    request.reply(
      request.service === 'claude' ? claudeSpent(12.34) : Response.json({ data: [bucket], has_more: false, next_page: null })
    )
  await pass(MINUTE)
  assert.equal(bar('openai').text, 'OpenAI $2.00 / ≈$98.00 · 31일')
})

test('잠자기로 주기를 넘긴 직후에는 이전 금액이나 음수 날수를 내놓지 않는다', async () => {
  await start(both)
  answer = () => undefined
  mock.timers.setTime(kst('2031-01-20 09:00'))
  const { claude, openai } = (await state()).services
  assert.deepEqual([claude.text, openai.text], ['Claude 조회 중…', 'OpenAI 조회 중…'])
  assert.ok(claude.details[0].value.startsWith('2031-01-05 14:20 ~ 2031-02-05 14:20'))
  await pass(15_000)
  assert.deepEqual([asked('claude'), asked('openai')], [2, 2])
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
  assert.equal(bar('claude').text, 'Claude $5.00 사용')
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
  assert.equal(bar('claude').tooltip, '키를 읽지 못함 · 클릭하여 다시 시도')
  assert.equal((await state()).services.claude.keyState, 'unreadable')
  assert.equal(requests.length, 0)
})

test('예산만 바꾸면 다시 계산만 하고, 갱신일을 바꾸면 새 주기로 다시 조회한다', async () => {
  await start(detailed)
  const form = (await state()).services.openai.form
  assert.deepEqual(form, { budget: '100', day: '10', time: '00:00', firstGrantStart: '' })
  await worker!.request('meter.saveSettings', { service: 'openai', form: { ...form, budget: '60' } })
  await settle()
  assert.equal(bar('openai').text, 'OpenAI $50.00 / ≈$10.00 · 23일')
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
  assert.equal(bar('claude').tooltip, '예산·갱신일 오류 · 설정 패널에서 수정')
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
  assert.equal(bar('claude').tooltip, '2030-12-25 00:00 지급 시작')
  assert.equal(requests.filter(({ service }) => service === 'claude').length, 0)
})

test('금액이 아주 크면 남은 날수를 빼서 실패 이유까지 길이 제한 안에 든다', async () => {
  answer = spent(998_765_432.1, 998_765_432.1)
  await start({ ...both, settings: { ...detailed.settings, largeNumbers: true, claudeBudgetUsd: 1_000_000, openaiBudgetUsd: 1_000_000 } })
  globalThis.fetch = () => Promise.reject(new TypeError('fetch failed'))
  await pass(10 * MINUTE)
  for (const service of ['claude', 'openai'] as const) {
    assert.ok(bar(service).text.length <= TEXT_LIMIT)
    assert.ok(bar(service).text.endsWith('$997,765,432.10) · 오프라인'), bar(service).text)
  }
  assert.deepEqual(worker!.refusals, [])
})
