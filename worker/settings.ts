// 매니페스트에 선언한 설정과 패널 입력란을 잇는다. 둘 다 parseForm 하나로 검사한다.
import type { ServiceId, SettingsForm } from '../src/protocol'
import { parseKst, parseTime, type Renewal } from './cycle'
import { parseAmount, roundToCent } from './money'

export type MeterConfig = { budget: bigint; renewal: Renewal }
type Parsed =
  | { ok: true; config: MeterConfig; values: Record<string, string | number> }
  | { ok: false; message: string }

const MAX_BUDGET = parseAmount(1_000_000) ?? 0n

export function formFromSettings(service: ServiceId, settings: Record<string, unknown>): SettingsForm {
  const text = (name: string): string => String(settings[service + name] ?? '')
  return {
    budget: text('BudgetUsd'),
    day: text('RenewalDay'),
    time: text('RenewalTime'),
    firstGrantStart: service === 'claude' ? text('FirstGrantStart') : ''
  }
}

export function parseForm(service: ServiceId, form: SettingsForm): Parsed {
  const budgetText = form.budget.trim().replaceAll(',', '')
  const budget = roundToCent(parseAmount(budgetText) ?? 0n)
  if (budget <= 0n || budget > MAX_BUDGET) {
    return { ok: false, message: '월 예산은 0.01~1,000,000 사이의 달러 금액으로 입력하세요.' }
  }
  const day = Number(form.day.trim())
  if (!/^\d{1,2}$/.test(form.day.trim()) || day < 1 || day > 31) {
    return { ok: false, message: '갱신일은 1~31 사이의 숫자로 입력하세요.' }
  }
  const time = parseTime(form.time)
  if (!time) {
    return { ok: false, message: '갱신 시각은 09:00처럼 24시간 HH:MM으로 입력하세요.' }
  }
  const firstText = service === 'claude' ? form.firstGrantStart.trim() : ''
  const firstGrantStart = firstText === '' ? null : parseKst(firstText)
  if (firstText !== '' && firstGrantStart === null) {
    return { ok: false, message: '첫 지급 시작은 2030-01-15 09:00처럼 입력하거나 비워 두세요.' }
  }
  return {
    ok: true,
    config: { budget, renewal: { day, ...time, firstGrantStart } },
    values: {
      [`${service}BudgetUsd`]: Number(budgetText),
      [`${service}RenewalDay`]: day,
      [`${service}RenewalTime`]: form.time.trim(),
      ...(service === 'claude' ? { claudeFirstGrantStart: firstText } : {})
    }
  }
}
