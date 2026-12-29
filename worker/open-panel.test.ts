import { assert, test } from 'orca/testing'
import { cliPath, pluginKey } from './open-panel'

test('맥에서는 실행 중인 Orca.app 안의 CLI를 쓴다', () => {
  const helper = '/Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper'
  const bundled = '/Applications/Orca.app/Contents/Resources/bin/orca'
  assert.equal(cliPath('darwin', helper, undefined), bundled)
  assert.equal(cliPath('darwin', '/Users/me/runtime/orca-runtime', '/Applications/Orca.app/Contents/Resources'), bundled)
  assert.equal(cliPath('darwin', '/opt/bin/node', undefined), 'orca')
})

test('플러그인 키는 설치 폴더에서 읽고 개발 폴더는 local이다', () => {
  assert.equal(pluginKey('/data/plugins/acme.api-credit-meter/abc123'), 'acme.api-credit-meter')
  assert.equal(pluginKey('/Users/me/plugins/api-credit-meter'), 'local.api-credit-meter')
})
