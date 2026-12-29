import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Collapsible,
  Field,
  Grid,
  Heading,
  Input,
  KeyValue,
  Link,
  plugin,
  read,
  Row,
  Select,
  set,
  settings,
  Spinner,
  Stack,
  Switch,
  Text,
  update,
  type PanelContext
} from 'orca'
import { AMOUNT_OPTIONS, PROVIDER_OPTIONS, type DisplaySettings } from './display'
import {
  SERVICE_IDS,
  SERVICE_NAMES,
  type MeterState,
  type Outcome,
  type ServiceId,
  type ServiceView,
  type SettingsForm
} from './protocol'

type Notice = { tone: 'success' | 'danger'; text: string }
type ServiceUi = {
  busy: boolean
  notice: Notice | null
  hasKeyInput: boolean
  /** 바꾸면 비밀번호 입력란이 새로 만들어져 비워진다. */
  keyInputId: number
  confirmingDelete: boolean
  /** 저장하지 않은 수정. null이면 워커가 알려 준 값을 보인다. */
  edited: SettingsForm | null
}

const KEY_PAGES: Record<ServiceId, string> = {
  claude: 'https://platform.claude.com/keys/admin-keys',
  openai: 'https://platform.openai.com/settings/organization/admin-keys'
}
const KEY_STATES: Record<ServiceView['keyState'], { label: string; tone: 'neutral' | 'success' | 'warning' }> = {
  checking: { label: '확인 중', tone: 'neutral' },
  missing: { label: '키 미등록', tone: 'neutral' },
  registered: { label: '키 등록됨', tone: 'success' },
  unreadable: { label: '키 읽기 실패', tone: 'warning' }
}

const initialUi: ServiceUi = {
  busy: false,
  notice: null,
  hasKeyInput: false,
  keyInputId: 0,
  confirmingDelete: false,
  edited: null
}
const meterState = atom<MeterState | null>(null)
const loadFailed = atom(false)
const displayFailed = atom(false)
const ui = { claude: atom(initialUi), openai: atom(initialUi) }

// 입력 중인 키. atom에 두면 렌더 트리와 개발용 상태 보존에 실리므로 일반 변수에만 둔다.
const keyInputs: Record<ServiceId, string> = { claude: '', openai: '' }

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('meter.changed', (next) => set(meterState, next)))
  ctx.subscriptions.push({ dispose: () => SERVICE_IDS.forEach((service) => (keyInputs[service] = '')) })
  void load()
}

async function load(): Promise<void> {
  set(loadFailed, false)
  try {
    set(meterState, await plugin.request('meter.state'))
  } catch {
    set(loadFailed, true)
  }
}

function patch(service: ServiceId, change: Partial<ServiceUi>): void {
  update(ui[service], (previous) => ({ ...previous, ...change }))
}

function clearKeyInput(service: ServiceId): void {
  keyInputs[service] = ''
  update(ui[service], (previous) => ({
    ...previous,
    hasKeyInput: false,
    keyInputId: previous.keyInputId + 1
  }))
}

async function run(
  service: ServiceId,
  done: string | null,
  request: () => Promise<Outcome>
): Promise<boolean> {
  patch(service, { busy: true, notice: null, confirmingDelete: false })
  // 요청 오류의 원문은 보이지 않는다.
  const outcome = await request().catch(
    (): Outcome => ({ ok: false, message: '플러그인이 응답하지 않습니다. 잠시 뒤 다시 시도하세요.' })
  )
  const notice: Notice | null = outcome.ok
    ? done === null
      ? null
      : { tone: 'success', text: done }
    : { tone: 'danger', text: outcome.message }
  patch(service, { busy: false, notice })
  return outcome.ok
}

async function saveKey(service: ServiceId): Promise<void> {
  const key = keyInputs[service]
  clearKeyInput(service)
  if (key.trim() !== '') {
    await run(service, '키를 암호화해 저장했습니다.', () =>
      plugin.request('meter.saveKey', { service, key })
    )
  }
}

async function saveSettings(service: ServiceId, form: SettingsForm): Promise<void> {
  const saved = await run(service, '예산과 갱신일을 저장했습니다.', () =>
    plugin.request('meter.saveSettings', { service, form })
  )
  if (saved) {
    patch(service, { edited: null })
  }
}

export default function Panel() {
  const state = read(meterState)
  if (!state) {
    return read(loadFailed) ? (
      <Callout tone="danger" title="상태를 불러오지 못했습니다">
        <Button size="sm" onPress={load}>
          다시 시도
        </Button>
      </Callout>
    ) : (
      <Spinner label="불러오는 중" />
    )
  }
  return (
    <Stack gap="lg">
      <Heading level={1}>API 크레딧 설정</Heading>
      <DisplayCard state={state} />
      {state.encryption ? null : (
        <Callout tone="danger" title="키를 저장할 수 없습니다">
          <Text size="sm">
            운영체제 암호화를 쓸 수 없습니다. 평문으로는 저장하지 않으므로 키 저장을 막았습니다.
          </Text>
        </Callout>
      )}
      {SERVICE_IDS.map((service) => (
        <ServiceCard
          key={service}
          service={service}
          view={state.services[service]}
          encryption={state.encryption}
        />
      ))}
    </Stack>
  )
}

async function changeDisplay(key: keyof DisplaySettings, value: string | boolean): Promise<void> {
  set(displayFailed, false)
  try {
    // Orca 환경설정과 같은 값을 쓴다. 워커가 두 서비스의 새 표시를 함께 보내 준다.
    await settings.set(key, value)
  } catch {
    set(displayFailed, true)
  }
}

function DisplayCard({ state }: { state: MeterState }) {
  const { display, services } = state
  return (
    <Card title="상태바 표시">
      <Stack gap="md">
        <Row gap="lg" wrap>
          {SERVICE_IDS.map((service) => {
            const { text, tone } = services[service]
            return display.largeNumbers ? (
              <Heading key={service} level={1}>{text.normalize('NFKC')}</Heading>
            ) : (
              <Text key={service} tone={tone} weight="medium">{text}</Text>
            )
          })}
        </Row>
        <Grid minItemWidth="sm" gap="sm">
          <Select
            label="표시 항목"
            value={display.displayAmount}
            options={AMOUNT_OPTIONS}
            onChange={(value) => changeDisplay('displayAmount', value)}
          />
          <Select
            label="서비스 표시"
            value={display.displayProvider}
            options={PROVIDER_OPTIONS}
            onChange={(value) => changeDisplay('displayProvider', value)}
          />
        </Grid>
        <Row gap="lg" wrap>
          <Switch
            label="남은 일수 표시"
            checked={display.showRenewalDays}
            onChange={(checked) => changeDisplay('showRenewalDays', checked)}
          />
          <Switch
            label="숫자 크게 보기"
            checked={display.largeNumbers}
            onChange={(checked) => changeDisplay('largeNumbers', checked)}
          />
        </Row>
        {display.largeNumbers ? (
          <Text size="xs" muted>상태바는 글자 크기가 고정되어 숫자를 굵게 표시합니다.</Text>
        ) : null}
        {read(displayFailed) ? (
          <Callout tone="danger">표시 설정을 저장하지 못했습니다. 다시 시도하세요.</Callout>
        ) : null}
        <Text size="xs" muted>
          ≈는 월 예산에서 사용액을 뺀 추정 잔액입니다. 실제 잔액과 다를 수 있습니다.
        </Text>
      </Stack>
    </Card>
  )
}

type CardProps = { service: ServiceId; view: ServiceView; encryption: boolean }

function ServiceCard({ service, view, encryption }: CardProps) {
  const name = SERVICE_NAMES[service]
  const { busy, notice } = read(ui[service])
  const keyState = KEY_STATES[view.keyState]
  return (
    <Card title={name}>
      <Stack gap="md">
        <Row justify="between" wrap>
          <Text weight="medium" tone={view.tone}>
            {view.text}
          </Text>
          <Badge tone={keyState.tone}>{keyState.label}</Badge>
        </Row>
        {view.problem ? <Callout tone="warning">{view.problem}</Callout> : null}
        {notice ? <Callout tone={notice.tone}>{notice.text}</Callout> : null}
        {view.details.length > 0 ? (
          <KeyValue label={`${name} 조회 정보`} items={view.details} />
        ) : null}
        <KeyForm service={service} view={view} encryption={encryption} />
        {view.keyState === 'missing' ? null : (
          <Button
            size="sm"
            variant="outline"
            icon="refresh"
            disabled={busy}
            onPress={() =>
              run(service, null, () => plugin.request('meter.refresh', { service }))
            }
          >
            지금 새로고침
          </Button>
        )}
        <SettingsFields service={service} view={view} />
      </Stack>
    </Card>
  )
}

function KeyForm({ service, view, encryption }: CardProps) {
  const name = SERVICE_NAMES[service]
  const { busy, hasKeyInput, keyInputId, confirmingDelete } = read(ui[service])
  const stored = view.keyState === 'registered' || view.keyState === 'unreadable'
  return (
    <Stack gap="sm">
      <Input
        key={`${service}-key-${keyInputId}`}
        type="password"
        label={`${name} Admin API Key`}
        placeholder={stored ? '새 키를 넣으면 교체됩니다' : '키를 직접 붙여 넣으세요'}
        disabled={busy || !encryption}
        onChange={(value) => {
          keyInputs[service] = value
          patch(service, { hasKeyInput: value.trim() !== '' })
        }}
        onSubmit={() => saveKey(service)}
      />
      <Row gap="sm" wrap>
        <Button
          size="sm"
          disabled={busy || !encryption || !hasKeyInput}
          onPress={() => saveKey(service)}
        >
          {stored ? '키 교체' : '키 저장'}
        </Button>
        {stored && !confirmingDelete ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onPress={() => patch(service, { confirmingDelete: true })}
          >
            키 삭제
          </Button>
        ) : null}
        {stored && confirmingDelete ? (
          <>
            <Button
              size="sm"
              tone="danger"
              disabled={busy}
              onPress={() =>
                run(service, '키를 삭제했습니다.', () =>
                  plugin.request('meter.deleteKey', { service })
                )
              }
            >
              정말 삭제
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onPress={() => patch(service, { confirmingDelete: false })}
            >
              취소
            </Button>
          </>
        ) : null}
      </Row>
      <Text size="xs" muted>
        저장한 키는 다시 표시되지 않습니다. <Link href={KEY_PAGES[service]}>{`${name} 키 만들기`}</Link>
      </Text>
    </Stack>
  )
}

function SettingsFields({ service, view }: Omit<CardProps, 'encryption'>) {
  const { busy, edited } = read(ui[service])
  const form = edited ?? view.form
  const edit = (change: Partial<SettingsForm>) => patch(service, { edited: { ...form, ...change } })
  return (
    <Collapsible title="예산·갱신일" defaultOpen={false}>
      <Stack gap="sm">
        <Input label="월 예산 (USD)" value={form.budget} onChange={(budget) => edit({ budget })} />
        <Field
          label="매월 갱신일"
          description="29~31일은 그 날짜가 없는 달에 말일로 계산합니다."
        >
          <Input label="매월 갱신일" labelHidden value={form.day} onChange={(day) => edit({ day })} />
        </Field>
        <Field
          label="갱신 시각 (KST)"
          description={
            service === 'openai'
              ? '24시간 HH:MM. OpenAI 비용은 한국 시간 09:00(UTC 자정)을 경계로 하루씩 집계됩니다.'
              : '24시간 HH:MM'
          }
        >
          <Input
            label="갱신 시각 (KST)"
            labelHidden
            value={form.time}
            placeholder="09:00"
            onChange={(time) => edit({ time })}
          />
        </Field>
        {service === 'claude' ? (
          <Field
            label="첫 지급 시작 (KST)"
            description="이 시각이 들어 있는 주기 하나만 여기서 시작합니다. 비우면 쓰지 않습니다."
          >
            <Input
              label="첫 지급 시작 (KST)"
              labelHidden
              value={form.firstGrantStart}
              placeholder="YYYY-MM-DD HH:MM"
              onChange={(firstGrantStart) => edit({ firstGrantStart })}
            />
          </Field>
        ) : null}
        <Button
          size="sm"
          disabled={busy || edited === null}
          onPress={() => saveSettings(service, form)}
        >
          예산·갱신일 저장
        </Button>
      </Stack>
    </Collapsible>
  )
}
