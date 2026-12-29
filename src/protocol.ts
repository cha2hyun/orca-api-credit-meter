// 설정 패널과 워커가 함께 쓰는 계약. 저장된 키 값은 어떤 응답에도 들어가지 않는다.
import type { DisplaySettings } from './display'

export type ServiceId = 'claude' | 'openai'
export const SERVICE_IDS: readonly ServiceId[] = ['claude', 'openai']
export const SERVICE_NAMES: Record<ServiceId, string> = { claude: 'Claude', openai: 'OpenAI' }

export type Tone = 'neutral' | 'accent' | 'warning' | 'danger'

/** 입력란에 보이는 그대로의 문자열. 검사는 워커가 한다. */
export type SettingsForm = {
  budget: string
  day: string
  time: string
  /** Claude에만 있다. */
  firstGrantStart: string
}

export type ServiceView = {
  keyState: 'checking' | 'missing' | 'registered' | 'unreadable'
  text: string
  tone: Tone
  tooltip: string
  details: { label: string; value: string }[]
  problem: string | null
  form: SettingsForm
}

export type MeterState = {
  encryption: boolean
  display: DisplaySettings
  services: Record<ServiceId, ServiceView>
}

export type Outcome = { ok: true } | { ok: false; message: string }

declare module 'orca' {
  interface PluginRequests {
    'meter.state': { input: undefined; output: MeterState }
    'meter.saveKey': { input: { service: ServiceId; key: string }; output: Outcome }
    'meter.deleteKey': { input: { service: ServiceId }; output: Outcome }
    'meter.refresh': { input: { service: ServiceId }; output: Outcome }
    'meter.saveSettings': { input: { service: ServiceId; form: SettingsForm }; output: Outcome }
  }
  interface PluginPanelEvents {
    'meter.changed': MeterState
  }
}
