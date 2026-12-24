import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import { displayFromSettings } from './display'
import * as panelModule from './panel'
import type { MeterState, ServiceView } from './protocol'

const KEY = 'sk-ant-admin01-FAKE-FOR-TESTS'
let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

const view = (change: Partial<ServiceView> = {}): ServiceView => ({
  keyState: 'missing',
  text: '키 설정',
  tone: 'accent',
  tooltip: '',
  details: [],
  problem: null,
  form: { budget: '100', day: '5', time: '14:20', firstGrantStart: '2030-12-18 00:00' },
  ...change
})
const state = (change: Partial<ServiceView> = {}, encryption = true): MeterState => ({
  encryption,
  display: displayFromSettings({}),
  services: { claude: view(change), openai: view() }
})

async function open(initial: MeterState, saveKey: () => unknown = () => ({ ok: true })) {
  const sent: { name: string; input: unknown }[] = []
  const record = (name: string, reply: () => unknown) => (input: unknown) => {
    sent.push({ name, input })
    return reply()
  }
  const host = mockHost({
    requests: {
      'meter.state': () => initial,
      'meter.saveKey': record('saveKey', saveKey),
      'meter.deleteKey': record('deleteKey', () => ({ ok: true })),
      'meter.saveSettings': record('saveSettings', () => ({ ok: true })),
      'meter.refresh': record('refresh', () => ({ ok: true }))
    } as never
  })
  panel = await mount(panelModule, { host })
  return { panel, sent, host }
}
const claudeKey = { label: 'Claude Admin API Key' }

test('표시 옵션은 한 항목씩 바로 저장하고, 워커에서 받아 온 값과 큰 글씨를 미리 보여 준다', async () => {
  const { panel, host } = await open(state())
  assert.equal(panel.valueOf({ label: '표시 항목' }), 'spent')
  assert.equal(panel.valueOf({ label: '서비스 표시' }), 'name')
  await panel.select({ label: '표시 항목' }, 'balance')
  await panel.select({ label: '서비스 표시' }, 'icon')
  await panel.toggle({ label: '남은 일수 표시' })
  await panel.toggle({ label: '숫자 크게 보기' })
  const display = { displayAmount: 'balance', displayProvider: 'icon', showRenewalDays: true, largeNumbers: true }
  assert.deepEqual(host.data().settings, display)
  await panel.post('meter.changed', {
    ...state({ text: '✳︎ 잔액 ≈$𝟱𝟳.𝟴𝟯 · 12일' }),
    display: displayFromSettings(display)
  })
  assert.equal(panel.valueOf({ label: '표시 항목' }), 'balance')
  assert.ok(panel.find({ type: 'Heading', text: '✳︎ 잔액 ≈$57.83 · 12일' }))
  assert.deepEqual([panel.errors, panel.warnings, panel.refusals], [[], [], []])
})

test('키는 가려진 칸에 입력하고, 저장하면 칸이 비며 화면 어디에도 남지 않는다', async () => {
  const { panel, sent, host } = await open(state())
  assert.equal(panel.findAll({ type: 'Input', label: /Admin API Key/ }).length, 2)
  for (const input of panel.findAll({ type: 'Input', label: /Admin API Key/ })) {
    assert.equal((input.props as { type?: string }).type, 'password')
  }
  await panel.type(claudeKey, KEY)
  assert.ok(!JSON.stringify(panel.tree()).includes(KEY))
  await panel.submit(claudeKey)
  assert.deepEqual(sent, [{ name: 'saveKey', input: { service: 'claude', key: KEY } }])
  assert.equal(panel.valueOf(claudeKey), '')
  assert.ok(panel.find({ text: /암호화해 저장/ }))
  assert.ok(!JSON.stringify([panel.tree(), panel.persisted]).includes(KEY))
  assert.equal(host.calls.filter(({ method }) => method.startsWith('secrets.')).length, 0)
  assert.deepEqual([panel.errors, panel.warnings, panel.refusals], [[], [], []])
})

test('저장에 실패해도 입력한 키를 화면에 남기지 않는다', async () => {
  const { panel } = await open(state(), () => {
    throw new Error(`내부 오류 ${KEY}`)
  })
  await panel.type(claudeKey, KEY, { submit: true })
  assert.equal(panel.valueOf(claudeKey), '')
  assert.ok(panel.find({ text: /응답하지 않습니다/ }))
  assert.ok(!JSON.stringify(panel.tree()).includes(KEY))
})

test('등록된 키는 등록 여부만 보이고, 확인을 거쳐야 삭제한다', async () => {
  const { panel, sent } = await open(state({ keyState: 'registered', text: 'Claude $1.00 / ≈$99.00' }))
  assert.ok(panel.find({ text: '키 등록됨' }))
  assert.equal(panel.valueOf(claudeKey), '')
  assert.ok(panel.find({ text: '키 교체' }))
  await panel.press({ text: '키 삭제' })
  assert.deepEqual(sent, [])
  await panel.press({ text: '정말 삭제' })
  assert.deepEqual(sent, [{ name: 'deleteKey', input: { service: 'claude' } }])
})

test('암호화할 수 없으면 키 입력을 막는다', async () => {
  const { panel } = await open(state({}, false))
  assert.ok(panel.find({ text: /평문으로는 저장하지 않으므로/ }))
  assert.equal((panel.find(claudeKey)?.props as { disabled?: boolean }).disabled, true)
})

test('예산과 갱신일을 고쳐 저장하고, 워커가 알린 새 상태를 바로 그린다', async () => {
  const { panel, sent } = await open(state())
  await panel.toggle(panel.findAll({ type: 'Collapsible' })[0])
  await panel.type(panel.findAll({ label: '월 예산 (USD)' })[0], '300', { replace: true })
  await panel.press(panel.findAll({ text: '예산·갱신일 저장' })[0])
  assert.deepEqual(sent, [
    { name: 'saveSettings', input: { service: 'claude', form: { ...view().form, budget: '300' } } }
  ])
  await panel.post('meter.changed', state({ text: 'Claude $7.00 / ≈$293.00', keyState: 'registered' }))
  assert.ok(panel.find({ text: 'Claude $7.00 / ≈$293.00' }))
})
