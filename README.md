# API Credit Meter

English · [한국어](README.ko.md) · [Download ZIP](https://github.com/cha2hyun/orca-api-credit-meter/archive/refs/heads/main.zip)

See how much your organization has spent on the Claude and OpenAI APIs this cycle, side by side in the [Orca](https://github.com/stablyai/orca) status bar. **Click either amount to refresh it.** Hover for the last successful check, the estimated budget left and the days until renewal.

<img src="docs/images/cover.png" width="720" alt="Compact status bar example with fictional amounts of $12.34 for Claude and $5.60 for OpenAI.">

The example uses fictional costs. With a `$100` Claude budget and `$12.34` spent, the meter estimates `≈$87.66` left. **It never reads your actual credit balance.** Check the provider’s billing console for available credits and final charges.

## Install

You need **Orca Desktop 1.4.248 or later**. To see costs, you also need internet access, OS-backed secret storage and an [organization admin key](#connect-a-provider) for at least one provider. The plugin is free. Its panel and commands are in Korean. The instructions below include the labels you’ll see.

**Community** · Once listed, search for **API Credit Meter** or **API 크레딧 미터** in Orca’s Community plugins. Check that the publisher is `cha2hyun`, review the [access request](#access-and-privacy) and enable the plugin only if you trust the source. If it isn’t listed yet, use the ZIP.

**ZIP** · No GitHub account, sign-in, Git, terminal, Node.js or build step is needed to install from a folder.

1. [Download the ZIP from GitHub](https://github.com/cha2hyun/orca-api-credit-meter/archive/refs/heads/main.zip) and extract it.
2. Find the folder that directly contains `orca-plugin.json` and `INSTALL.txt`. It’s usually named `orca-api-credit-meter-main`. If two folders have that name, open the inner one.
3. Copy that folder’s path. On macOS, select the folder in Finder and press **Option + Command + C**. On Windows, **Shift + right-click** the folder and select **Copy as path**. Remove any surrounding quotes after pasting.
4. In Orca, open **Settings → Plugins** and turn on plugins if needed. Choose **Add plugin → From folder…**, paste the folder path and select **Install**.
5. Review the source and permissions, then enable the plugin. On a fresh install you’ll see `Claude 키 설정` and `OpenAI 키 설정`. Each provider stays idle until you add its key.

Already using the plugin? Check [installation IDs and updates](#updates-and-removal) before switching methods.

<details>
<summary>Optional terminal and Git installation</summary>

From the directory containing the extracted folder, run

```sh
orca plugin install ./orca-api-credit-meter-main
```

With Git installed, you can also use the public repository directly.

```sh
orca plugin install cha2hyun/orca-api-credit-meter
```

The first attempt can return `approval_required`. Check the requested access and source before running the exact command Orca shows with `--approve`.

</details>

## Connect a provider

Open the command palette and run **`API 크레딧: 설정 열기`** (open settings). You can also click `키 설정` in the status bar or select the gauge icon **API 크레딧 설정** in the right sidebar. The sidebar works even if Orca’s CLI can’t open the panel.

| Provider | What you need |
| --- | --- |
| Claude | A [Console Admin API key](https://platform.claude.com/keys/admin-keys) created by a Claude Console organization admin. Individual Console accounts first need an organization. A claude.ai Team subscription alone doesn’t provide this access. |
| OpenAI | An [API Platform organization Admin key](https://platform.openai.com/settings/organization/admin-keys) created by an organization owner with [Usage API read access](https://help.openai.com/en/articles/10478918-reviewing-api-usage-and-costs). Project keys and ChatGPT workspace Admin keys won’t work. |

A regular inference key or a personal Claude Pro, Max or ChatGPT Plus subscription won’t give you these reports. [Claude Enterprise analytics](https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api) requires a key with `read:analytics`. This configuration hasn’t been tested with the plugin.

1. Use a dedicated key with the minimum available permissions and an expiry if offered. Check the provider before pasting. The plugin checks the key’s format locally, but only the provider can confirm its scope.
2. Paste the key into the matching **Admin API Key** field and click **키 저장** (save). The field clears. **키 등록됨** means the key was stored. Look for spending or **집계 전** after the first query. You can leave the other provider unconfigured.
3. Expand **예산·갱신일** (budget and renewal), set the cycle for that provider and click **예산·갱신일 저장**.

To replace a key, paste the new one and select **키 교체**. To delete it locally, choose **키 삭제 → 정말 삭제**. The worker checks that the local copy is gone. Replacing or deleting it here leaves the provider’s key active. Revoke unused keys in the provider’s console.

<details>
<summary>Where to enter a key</summary>

<img src="docs/images/settings-panel.png" width="360" alt="Earlier panel with empty Claude and OpenAI Admin API Key fields, save buttons and budget sections.">

This example shows an earlier panel with fictional values. In the current version, display options appear above the provider cards.

</details>

## Read the status bar

The default shows spending. Open **상태바 표시** (status bar display) at the top of the panel to preview changes for both providers. You can also use **Settings → Plugins → API Credit Meter**.

<img src="docs/images/status-bar.png" width="680" alt="Fictional examples of the default spending view, compact icons and spending with estimated remaining budget.">

| Display option | Example with a fictional USD 100 budget |
| --- | --- |
| 사용액 · spending (default) | `Claude $12.34 사용` |
| 금액만 간결하게 · compact | `Claude $12.34` |
| 추정 잔액 · budget left | `Claude 잔액 ≈$87.66` |
| 사용액 + 잔액 · both | `Claude $12.34 / ≈$87.66` |
| 예산 소진율 · percentage used | `Claude 12.3% 사용` |

- **서비스 표시** switches between names, icons (`✳︎` Claude, `❁` OpenAI) or both.
- **남은 일수 표시** adds the number of calendar days left in Korea, such as `· 8일`. On renewal day, `오늘 갱신` appears until the renewal time.
- **숫자 크게 보기** enlarges amounts in the panel and uses bold digits in Orca’s fixed-size status bar.
- The meter warns at 80% and shows danger at 95%. Above budget it shows `초과`. The estimate stops at `≈$0.00` and the overage is shown separately. It doesn’t enforce a spending limit.

### Budget and reporting periods

Set each provider’s **monthly budget in USD** and renewal time in **Korea Standard Time (UTC+9)**. The defaults are USD 100 per provider and day 1 at 00:00 for Claude or 09:00 for OpenAI. A day missing from a shorter month falls on its last day. For a first Claude grant received mid-cycle, set **첫 지급 시작** to `YYYY-MM-DD HH:MM`. It affects only that cycle. Otherwise leave it blank.

- Reports cover the organization, including other members. The estimate subtracts reported spending from your budget. It can’t account for every credit grant, top-up, rollover, expiry or billing adjustment.
- [Claude’s cost report](https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api) can change after the fact. Updates typically take up to four hours and sometimes 24 hours. The meter normally counts completed hours. Claude Priority Tier commitment fees are billed separately.
- OpenAI reports daily costs. UTC midnight is 09:00 KST. When a daily bucket starts before your cycle, the meter excludes it and lists any excluded amount under **경계일 제외**. OpenAI doesn’t provide a report refresh time here.

### Refresh and troubleshooting

The worker checks configured providers at startup, after saving a key and every ten minutes while running. Click an amount or **지금 새로고침** to refresh one provider. Run **`API 크레딧: 전체 새로고침`** in the command palette to refresh both independently. A failed refresh can leave the last amount on screen with an error label. Hover to check its age.

| Status | Meaning and next step |
| --- | --- |
| 키 설정 | Click to add a key. |
| 집계 전 | No reportable data yet. This can also happen with no usage. |
| 키 만료·무효 / 권한 없음 | Replace an invalid key or check organization reporting permissions. |
| 키 읽기 실패 | Unlock the OS secret store and refresh, or save the key again. |
| 설정 확인 / 지급 전 | Check the cycle settings or wait for the first grant to start. |
| 오프라인 / 응답 지연 | The connection failed or timed out after 20 seconds. Retries in one minute. |
| 요청 한도 / 서버 오류 / 요청 거부 / 응답 오류 | Rate limit, server error, rejected request or unexpected response. The next regular check is in ten minutes. |

## Access and privacy

**Full access** · The `trusted-worker` runs as your user in a separate Node.js process on the Orca desktop host. It can access files, processes and the network with your permissions. The two Orca capabilities below do not sandbox that process. Review [the worker](worker/main.ts) and [network code](worker/providers.ts) before approving.

- **`secrets:own`** stores keys in Orca’s plugin-specific encrypted file on this machine. Saving requires OS keyring protection. There’s no plaintext fallback. The panel never displays a saved key. Keep keys out of chat, issues, logs and screenshots.
- **`settings:own`** stores display preferences, budgets and renewal settings separately. The worker holds the latest cost results in memory. Amounts and cycle details can be visible on screen, including during screen sharing.
- The worker calls Orca’s CLI to open its own settings panel without passing keys. It doesn’t look for keys in the clipboard, environment, project files or other apps.

| Automatic cost requests | Authentication |
| --- | --- |
| `GET https://api.anthropic.com/v1/organizations/analytics/cost` (beta) | Claude key in `x-api-key` |
| `GET https://api.openai.com/v1/organization/costs` | OpenAI key in the `Authorization` header |

Queries contain time ranges, aggregation and pagination parameters, including cursors from that provider. The plugin adds no keys, account IDs, budget amounts, prompts or source code to those URLs. It refuses redirects. The links for creating keys open the provider’s console only when selected.

The plugin reports error categories and fixed messages. It doesn’t log raw responses, headers, request URLs or provider error text. It sends no usage telemetry to the author.

## Updates and removal

- **Community or Git** uses `cha2hyun.api-credit-meter`. Use Orca’s plugin updates for Community installs. For Git, repeat the same install command.
- **ZIP or folder** uses `local.api-credit-meter`. Extract the new ZIP and install the new folder over the existing copy. A new path can trigger another approval request.
- The two IDs keep **separate keys and settings**. Switching methods does not migrate them. If both appear, check which one has your settings and disable the other while you verify. Before updating, note your budget and renewal settings. Unsaved defaults can change with a new version.
- To remove a copy, go to **Settings → Plugins**. Uninstalling deletes that installation’s saved keys and settings. Revoke any unused keys with the provider as well.

## Development

There’s no build step or runtime npm dependency. Use a separate checkout for development so generated `.orca/` files stay out of the install folder. Tests use fake credentials and simulated responses.

```sh
orca plugin types .
orca plugin validate .
orca plugin inspect .
orca plugin test .
orca plugin check .
```

For an optional type check in that checkout, run

```sh
npm install --no-save typescript @types/node
npx tsc -p . --typeRoots .orca/types,node_modules/@types --types node,orca,orca-host,orca-frame,orca-worker,orca-services,orca-testing
```

[MIT License](LICENSE) · An independent plugin by cha2hyun. Anthropic, OpenAI and Orca do not publish or endorse it. Product names belong to their respective owners.
