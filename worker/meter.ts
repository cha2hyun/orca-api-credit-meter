// 서비스 하나의 조회 상태. 두 서비스는 각자 하나씩 가지며 서로의 실패나 지연에 영향받지 않는다.
import type { DisplaySettings } from '../src/display'
import type { ServiceId, ServiceView, SettingsForm } from '../src/protocol'
import { cycleAt, MINUTE, type Cycle } from './cycle'
import { fetchUsage, ProviderError, type FailureKind, type Usage } from './providers'
import { parseForm, type MeterConfig } from './settings'
import { describe } from './view'

const REFRESH_EVERY = 10 * MINUTE
/** 잠자기에서 깬 직후처럼 잠깐 끊긴 경우 10분을 기다리지 않는다. */
const RETRY_AFTER = MINUTE
const TIMEOUT = 20_000

export type Reading = { usage: Usage; fetchedAt: number }
export type MeterStatus = {
  service: ServiceId
  now: number
  keyState: ServiceView['keyState']
  form: SettingsForm
  config: MeterConfig | null
  cycle: Cycle | null
  /** 지금 키와 지금 주기로 마지막에 성공한 조회. */
  reading: Reading | null
  failure: FailureKind | null
  querying: boolean
}

type Run = { controller: AbortController; done: Promise<void> }

export class Meter {
  private keyState: ServiceView['keyState'] = 'checking'
  private form: SettingsForm = { budget: '', day: '', time: '', firstGrantStart: '' }
  private config: MeterConfig | null = null
  private cycle: Cycle | null = null
  private reading: Reading | null = null
  private failure: FailureKind | null = null
  private run: Run | null = null
  private dueAt = 0

  constructor(
    private readonly service: ServiceId,
    private readonly readKey: () => Promise<string | null>,
    private readonly changed: () => void
  ) {}

  view(display: DisplaySettings): ServiceView {
    // 잠자기에서 깬 직후처럼 tick보다 먼저 불려도 끝난 주기의 금액과 날수를 내놓지 않는다.
    this.followCycle()
    const { service, keyState, form, config, cycle, reading, failure } = this
    const querying = this.run !== null
    return describe({ service, now: Date.now(), keyState, form, config, cycle, reading, failure, querying }, display)
  }

  get hasNoKey(): boolean {
    return this.keyState === 'missing'
  }

  setForm(form: SettingsForm): void {
    const parsed = parseForm(this.service, form)
    this.form = form
    this.config = parsed.ok ? parsed.config : null
    this.tick()
    this.changed()
  }

  /** 키를 저장하거나 지운 뒤 부른다. 이전 키로 받은 값과 진행 중인 조회를 버린다. */
  keyChanged(): Promise<void> {
    this.discard()
    this.keyState = 'checking'
    return this.refresh()
  }

  /** 주기가 바뀌었거나 때가 됐으면 조회한다. */
  tick(): void {
    this.followCycle()
    if (Date.now() >= this.dueAt) {
      void this.refresh()
    }
  }

  /** 지금 조회한다. 이미 조회 중이면 그 조회를 기다린다. */
  refresh(): Promise<void> {
    this.followCycle()
    if (this.run) {
      return this.run.done
    }
    const run: Run = { controller: new AbortController(), done: Promise.resolve() }
    this.run = run
    run.done = this.query(run, this.cycle)
    return run.done
  }

  stop(): void {
    this.run?.controller.abort()
    this.run = null
  }

  private async query(run: Run, cycle: Cycle | null): Promise<void> {
    const now = Date.now()
    this.dueAt = cycle && now < cycle.start ? cycle.start : now + REFRESH_EVERY
    const timer = setTimeout(() => run.controller.abort(), TIMEOUT)
    try {
      const key = await this.readKey().catch(() => undefined)
      if (this.run !== run) {
        return
      }
      this.keyState = key === undefined ? 'unreadable' : key === null ? 'missing' : 'registered'
      if (!key || !cycle || now < cycle.start) {
        return
      }
      this.changed()
      const usage = await fetchUsage(this.service, key, cycle, { now, signal: run.controller.signal })
      // 응답을 기다리는 동안 주기가 끝났으면 여기서 이 조회가 폐기된다.
      this.followCycle()
      if (this.run === run) {
        this.reading = { usage, fetchedAt: Date.now() }
        this.failure = null
      }
    } catch (error) {
      if (this.run === run) {
        this.failure = error instanceof ProviderError ? error.kind : 'format'
        if (this.failure === 'offline' || this.failure === 'timeout') {
          this.dueAt = Date.now() + RETRY_AFTER
        }
      }
    } finally {
      clearTimeout(timer)
      if (this.run === run) {
        this.run = null
        this.changed()
      }
    }
  }

  private followCycle(): void {
    const next = this.config && cycleAt(Date.now(), this.config.renewal)
    if (next?.start !== this.cycle?.start || next?.end !== this.cycle?.end) {
      this.discard()
      this.cycle = next
    }
  }

  private discard(): void {
    this.stop()
    this.reading = null
    this.failure = null
    this.dueAt = 0
  }
}
