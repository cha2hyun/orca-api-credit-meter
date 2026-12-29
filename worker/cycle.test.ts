import { assert, test } from 'orca/testing'
import { cycleAt, formatKst, kstDay, parseKst, parseTime, type Renewal } from './cycle'

const kst = (text: string): number => {
  const at = parseKst(text)
  assert.ok(at !== null, text)
  return at
}
const show = (now: string, renewal: Renewal): string => {
  const { start, end } = cycleAt(kst(now), renewal)
  return `${formatKst(start)} ~ ${formatKst(end)}`
}
const claude: Renewal = { day: 5, hour: 14, minute: 20, firstGrantStart: kst('2030-12-18 00:00') }
const openai: Renewal = { day: 10, hour: 0, minute: 0, firstGrantStart: null }
const monthEnd: Renewal = { day: 31, hour: 0, minute: 0, firstGrantStart: null }

test('Claude 첫 지급 보정은 그 주기에만 적용된다', () => {
  assert.equal(show('2030-12-18 12:00', claude), '2030-12-18 00:00 ~ 2031-01-05 14:20')
  assert.equal(show('2031-01-05 14:19', claude), '2030-12-18 00:00 ~ 2031-01-05 14:20')
  assert.equal(show('2031-01-05 14:20', claude), '2031-01-05 14:20 ~ 2031-02-05 14:20')
  assert.equal(show('2030-12-04 00:00', claude), '2030-11-05 14:20 ~ 2030-12-05 14:20')
})

test('갱신 시각은 한국 시간으로 계산한다', () => {
  assert.equal(show('2030-12-09 23:59', openai), '2030-11-10 00:00 ~ 2030-12-10 00:00')
  assert.equal(show('2030-12-10 00:00', openai), '2030-12-10 00:00 ~ 2031-01-10 00:00')
  assert.equal(cycleAt(kst('2030-12-18 12:00'), openai).start, Date.UTC(2030, 11, 9, 15))
})

test('없는 날짜는 말일로 보고 다음 달에는 원래 날짜로 돌아온다', () => {
  assert.equal(show('2027-02-10 00:00', monthEnd), '2027-01-31 00:00 ~ 2027-02-28 00:00')
  assert.equal(show('2027-02-28 00:00', monthEnd), '2027-02-28 00:00 ~ 2027-03-31 00:00')
  assert.equal(show('2028-02-29 00:00', monthEnd), '2028-02-29 00:00 ~ 2028-03-31 00:00')
})

test('어느 날짜로 갱신해도 주기는 이어지고 31일을 넘지 않는다', () => {
  for (let day = 1; day <= 31; day += 1) {
    const renewal: Renewal = { day, hour: 23, minute: 59, firstGrantStart: null }
    let now = kst('2027-01-01 00:00')
    while (now < kst('2029-01-01 00:00')) {
      const { start, end } = cycleAt(now, renewal)
      assert.ok(start <= now && now < end)
      assert.ok(end - start <= 31 * 86_400_000 && end - start >= 28 * 86_400_000)
      assert.equal(cycleAt(end, renewal).start, end)
      now = end
    }
  }
})

test('날수는 지난 시간이 아니라 한국 달력 날짜로 센다', () => {
  for (const [from, to, days] of [
    ['2030-12-18 00:00', '2030-12-18 23:59', 0],
    ['2030-12-18 23:59', '2030-12-19 00:00', 1],
    ['2030-12-18 08:59', '2030-12-18 09:00', 0],
    ['2030-12-31 23:59', '2031-01-01 00:00', 1],
    ['2027-02-27 12:00', '2027-03-01 00:00', 2],
    ['2028-02-27 12:00', '2028-03-01 00:00', 3]
  ] as const) {
    assert.equal(kstDay(kst(to)) - kstDay(kst(from)), days, `${from} ~ ${to}`)
  }
})

test('없는 날짜와 시각은 거절한다', () => {
  assert.equal(parseKst('2027-02-29 00:00'), null)
  assert.equal(parseKst('2030-12-18'), null)
  assert.equal(parseTime('24:00'), null)
  assert.deepEqual(parseTime('9:05'), { hour: 9, minute: 5 })
})
