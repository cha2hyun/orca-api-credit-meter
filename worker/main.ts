import type { OrcaWorkerApi } from 'orca/worker'
import { displayFromSettings } from '../src/display'
import {
  SERVICE_IDS,
  SERVICE_NAMES,
  type MeterState,
  type Outcome,
  type ServiceId,
  type ServiceView
} from '../src/protocol'
import { kstDay } from './cycle'
import { checkKey, SECRET_NAMES } from './keys'
import { Meter } from './meter'
import { openSettingsPanel } from './open-panel'
import { formFromSettings, parseForm } from './settings'

const TICK_EVERY = 15_000
const OPEN_BY_HAND = '설정 패널을 열지 못했습니다. 오른쪽 사이드바에서 "API 크레딧 설정"(게이지 아이콘)을 누르세요.'

const DONE: Outcome = { ok: true }

let stop: (() => void) | undefined

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const drawn = new Map<ServiceId, string>()
  let encryption = await encryptionAvailable()
  let display = displayFromSettings({})
  let saving = 0
  let refreshing: Promise<unknown> | undefined
  let today = kstDay(Date.now())

  const meterFor = (service: ServiceId): Meter =>
    new Meter(service, () => orca.secrets.get(SECRET_NAMES[service]), changed)
  const meters: Record<ServiceId, Meter> = { claude: meterFor('claude'), openai: meterFor('openai') }

  function state(): MeterState {
    return {
      encryption,
      display,
      services: { claude: meters.claude.view(display), openai: meters.openai.view(display) }
    }
  }

  function changed(): void {
    const next = state()
    orca.panels.post('meter.changed', next)
    for (const service of SERVICE_IDS) {
      draw(service, next.services[service])
    }
  }

  function draw(id: ServiceId, { text, tone, tooltip }: ServiceView): void {
    const signature = JSON.stringify([text, tone, tooltip])
    if (drawn.get(id) === signature) {
      return
    }
    drawn.set(id, signature)
    orca.host.call('statusBar.update', { id, text, tone, tooltip }).catch(() => {
      drawn.delete(id)
      orca.log('상태바를 갱신하지 못했습니다.')
    })
  }

  async function encryptionAvailable(): Promise<boolean> {
    try {
      return (await orca.host.call('secrets.protection')).status === 'os-keyring'
    } catch {
      return false
    }
  }

  async function loadSettings(key?: string): Promise<void> {
    const settings = await orca.settings.get()
    display = displayFromSettings(settings)
    // 표시 방식만 바꿀 때는 기존 조회 결과를 그대로 쓴다.
    if (key && Object.hasOwn(display, key)) {
      changed()
      return
    }
    for (const service of SERVICE_IDS) {
      meters[service].setForm(formFromSettings(service, settings))
    }
  }

  async function openSettings(item: ServiceId | 'settings'): Promise<string | undefined> {
    if (await openSettingsPanel()) {
      return undefined
    }
    // 상태바 클릭은 명령이 돌려준 문구를 보여 주지 않으므로, 마우스가 올라가 있는 항목의 툴팁에도 쓴다.
    if (item !== 'settings') {
      drawn.delete(item)
    }
    await orca.host.call('statusBar.update', { id: item, tooltip: OPEN_BY_HAND }).catch(() => undefined)
    return OPEN_BY_HAND
  }

  async function press(service: ServiceId): Promise<string | undefined> {
    const meter = meters[service]
    await meter.refresh()
    return meter.hasNoKey ? openSettings(service) : meter.view(display).text
  }

  /** 한쪽이 늦어 기다리는 동안 또 눌러도, 먼저 끝난 쪽을 다시 조회하지 않고 같은 새로고침을 기다린다. */
  async function refreshAll(): Promise<string> {
    refreshing ??= Promise.all(SERVICE_IDS.map((service) => meters[service].refresh())).finally(() => {
      refreshing = undefined
    })
    await refreshing
    return SERVICE_IDS.map((service) => meters[service].view(display).text).join(' · ')
  }

  orca.commands.register('open-settings', () => openSettings('settings'))
  orca.commands.register('press-claude', () => press('claude'))
  orca.commands.register('press-openai', () => press('openai'))
  orca.commands.register('refresh-all', refreshAll)

  orca.panels.handle('meter.state', async () => {
    encryption = await encryptionAvailable()
    return state()
  })

  orca.panels.handle('meter.refresh', async ({ service }) => {
    await meters[service].refresh()
    return DONE
  })

  orca.panels.handle('meter.saveKey', async ({ service, key }) => {
    const checked = checkKey(service, key)
    if (!checked.ok) {
      return checked
    }
    encryption = await encryptionAvailable()
    if (!encryption) {
      return failed('운영체제 암호화를 쓸 수 없어 저장하지 않았습니다. 평문으로는 저장하지 않습니다.')
    }
    try {
      await orca.secrets.set(SECRET_NAMES[service], checked.key)
    } catch {
      return failed('보안 저장소에 쓰지 못해 키를 저장하지 않았습니다.')
    }
    void meters[service].keyChanged()
    return DONE
  })

  orca.panels.handle('meter.deleteKey', async ({ service }) => {
    // 저장소를 읽지 못하면 Orca의 삭제는 아무 일도 하지 않고 성공으로 끝난다. 다시 읽어 확인한다.
    const gone = await orca.secrets
      .delete(SECRET_NAMES[service])
      .then(() => orca.secrets.get(SECRET_NAMES[service]))
      .then((left) => left === null)
      .catch(() => false)
    void meters[service].keyChanged()
    return gone ? DONE : failed('보안 저장소에서 키가 지워졌는지 확인하지 못했습니다.')
  })

  orca.panels.handle('meter.saveSettings', async ({ service, form }) => {
    const parsed = parseForm(service, form)
    if (!parsed.ok) {
      return failed(parsed.message)
    }
    saving += 1
    try {
      for (const [key, value] of Object.entries(parsed.values)) {
        await orca.settings.set(key, value)
      }
      return DONE
    } catch {
      return failed(`${SERVICE_NAMES[service]} 설정을 저장하지 못했습니다.`)
    } finally {
      saving -= 1
      await loadSettings()
    }
  })

  const settingsChanged = orca.settings.onDidChange(({ key }) => {
    // 여러 값을 차례로 저장하는 동안의 중간 조합으로는 조회하지 않는다.
    if (saving > 0) {
      return
    }
    loadSettings(key).catch(() => orca.log('설정을 읽지 못했습니다.'))
  })
  const timer = setInterval(() => {
    SERVICE_IDS.forEach((service) => meters[service].tick())
    // 남은 날수는 새로 조회하지 않아도 자정에 바뀐다.
    if (today !== kstDay(Date.now())) {
      today = kstDay(Date.now())
      changed()
    }
  }, TICK_EVERY)
  stop = () => {
    clearInterval(timer)
    settingsChanged.dispose()
    SERVICE_IDS.forEach((service) => meters[service].stop())
  }

  await loadSettings()
}

export function deactivate(): void {
  stop?.()
}

function failed(message: string): Outcome {
  return { ok: false, message }
}
