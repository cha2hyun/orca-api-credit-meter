import type { ServiceId } from '../src/protocol'

export const SECRET_NAMES: Record<ServiceId, string> = {
  claude: 'claude-admin-key',
  openai: 'openai-admin-key'
}

/**
 * 저장 전에 형식만 본다. 다른 제공사 키를 잘못 붙여 넣으면 그 키가 엉뚱한 제공사로 전송되므로 막고,
 * 헤더에 넣을 수 없는 문자도 여기서 거른다. 안내문에는 입력값을 넣지 않는다.
 */
export function checkKey(
  service: ServiceId,
  input: string
): { ok: true; key: string } | { ok: false; message: string } {
  const key = input.trim()
  if (!/^[\x21-\x7e]{20,512}$/.test(key)) {
    return { ok: false, message: '키 형식이 아닙니다. 공백 없이 키 전체를 붙여 넣으세요.' }
  }
  const isClaudeKey = key.startsWith('sk-ant-')
  if (service === 'claude' && !isClaudeKey) {
    return { ok: false, message: 'Claude 키는 sk-ant-로 시작합니다. 다른 서비스의 키인지 확인하세요.' }
  }
  if (service === 'openai' && (isClaudeKey || !key.startsWith('sk-'))) {
    return { ok: false, message: 'OpenAI Admin 키가 아닙니다. 다른 서비스의 키인지 확인하세요.' }
  }
  return { ok: true, key }
}
