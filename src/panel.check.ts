// `orca plugin check`가 그리는 장면. 키 없이 응답을 흉내 내므로 네트워크 요청이 없다.
import { defineCheck } from 'orca/testing'
import { displayFromSettings } from './display'
import type { MeterState, ServiceView } from './protocol'

const base: ServiceView = {
  keyState: 'registered',
  text: 'Claude $42.17 사용',
  tone: 'neutral',
  tooltip: '',
  details: [
    { label: '이번 주기', value: '2030-12-18 00:00 ~ 2031-01-05 14:20 KST' },
    { label: '월 예산', value: '$100.00' },
    { label: '이번 주기 지출', value: '$42.17' },
    { label: '추정 잔액', value: '≈$57.83' },
    { label: '소진율', value: '42.1%' },
    { label: '마지막 성공', value: '2030-12-24 15:02 KST' },
    { label: '집계 기준', value: '2030-12-24 13:00 KST' }
  ],
  problem: null,
  form: { budget: '100', day: '5', time: '14:20', firstGrantStart: '2030-12-18 00:00' }
}
const expired: ServiceView = {
  ...base,
  text: 'OpenAI 키 만료·무효',
  tone: 'warning',
  details: base.details.slice(0, 2),
  problem: '키가 만료되었거나 유효하지 않습니다. 설정 패널에서 새 키로 교체하세요.',
  form: { budget: '100', day: '10', time: '00:00', firstGrantStart: '' }
}
const answer = (state: MeterState) => ({ requests: { 'meter.state': () => state } })

export default defineCheck({
  'no-keys': {},
  'spent-and-expired': answer({
    encryption: true,
    display: displayFromSettings({}),
    services: { claude: base, openai: expired }
  }),
  'large-icons': answer({
    encryption: true,
    display: displayFromSettings({ displayAmount: 'both', displayProvider: 'icon', largeNumbers: true, showRenewalDays: true }),
    services: {
      claude: { ...base, text: '✳︎ $𝟰𝟮.𝟭𝟳 / ≈$𝟱𝟳.𝟴𝟯 · 12일' },
      openai: { ...expired, text: '❁ 키 만료·무효' }
    }
  }),
  'no-encryption': { results: { 'secrets.protection': { status: 'unavailable' } } }
})
