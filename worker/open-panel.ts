// 자기 패널을 여는 호스트 메서드가 없어 Orca가 함께 설치하는 CLI로 연다. 넘기는 값은 고정이고 키는 없다.
import { execFile } from 'node:child_process'
import { basename, dirname, posix } from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_ID = 'api-credit-meter'

export function openSettingsPanel(): Promise<boolean> {
  const root = dirname(dirname(fileURLToPath(import.meta.url)))
  return new Promise((resolve) => {
    execFile(
      cliPath(process.platform, process.execPath, process.env.ORCA_APP_RESOURCES_PATH),
      ['plugin', 'open', pluginKey(root), '--panel', 'settings', '--json'],
      { timeout: 15_000, windowsHide: true },
      (error) => resolve(error === null)
    )
  })
}

/** 설치본은 `<게시자>.<id>/<해시>/`에 있다. 개발용으로 불러온 폴더는 게시자가 local이다. */
export function pluginKey(root: string): string {
  const parent = basename(dirname(root))
  return parent.endsWith(`.${PLUGIN_ID}`) ? parent : `local.${PLUGIN_ID}`
}

/** 실행 중인 Orca.app 안의 CLI를 쓰고, 앱 위치를 모르면 PATH에서 찾는다. */
export function cliPath(
  platform: string,
  execPath: string,
  resourcesPath: string | undefined
): string {
  if (platform !== 'darwin') {
    return 'orca'
  }
  const app = /^\/.*?\.app(?=\/)/.exec(execPath)?.[0]
  const resources = resourcesPath ?? (app && `${app}/Contents/Resources`)
  return resources ? posix.join(resources, 'bin', 'orca') : 'orca'
}
