import { SERVICE_NAMES, type ServiceId } from './protocol'

const ICONS: Record<ServiceId, string> = { claude: '✳︎', openai: '❁' }

export const AMOUNT_OPTIONS = [
  { value: 'spent', label: '사용액' },
  { value: 'compact', label: '금액만 간결하게' },
  { value: 'balance', label: '추정 잔액' },
  { value: 'both', label: '사용액 + 잔액' },
  { value: 'percent', label: '예산 소진율' }
] as const

export const PROVIDER_OPTIONS = [
  { value: 'name', label: '이름' },
  { value: 'icon', label: `아이콘 (${ICONS.claude} ${ICONS.openai})` },
  { value: 'both', label: '아이콘 + 이름' }
] as const

/** 이전 설치본이나 설정이 비어 있는 테스트 호스트에서도 같은 기본값을 쓴다. */
export function displayFromSettings(settings: Record<string, unknown>) {
  return {
    displayAmount: AMOUNT_OPTIONS.find(({ value }) => value === settings.displayAmount)?.value ?? 'spent',
    displayProvider: PROVIDER_OPTIONS.find(({ value }) => value === settings.displayProvider)?.value ?? 'name',
    showRenewalDays: settings.showRenewalDays === true,
    largeNumbers: settings.largeNumbers === true
  }
}

export type DisplaySettings = ReturnType<typeof displayFromSettings>

export function serviceLabel(service: ServiceId, mode: DisplaySettings['displayProvider']): string {
  if (mode === 'name') return SERVICE_NAMES[service]
  if (mode === 'icon') return ICONS[service]
  return `${ICONS[service]} ${SERVICE_NAMES[service]}`
}
