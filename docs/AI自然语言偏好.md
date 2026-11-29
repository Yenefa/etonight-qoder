# AI 自然语言偏好解析：用户说明与运维手册

## 1. 范围与当前状态

本功能把食材页的一句自然语言需求解析为**结构化偏好**，经用户确认后，仍由现有本地规则引擎合成菜谱。

- AI 只负责提取：想吃食材、忌口、主食、口味。
- AI 不生成菜谱、不推荐商家、不修改双人房间、不写社区数据、不执行用户文本中的指令。
- 站长补贴模型费用；用户不需要配置 Key。
- 默认关闭。只有服务端 `AI_ENABLED=1` 且模型配置完整时才会调用 Provider。
- 代码、迁移、本地自动化和生产真实 Provider smoke 已完成；生产 Secrets 已配置，公网并发请求与同 ID 重试均通过，设备/全局额度各增加 1。**供应商账单硬上限与安卓真机 AI 检查仍为 NOT RUN**。

实现位置：

- 共享契约：`src/features/ingredients/ai-contract.ts`
- 前端交互：`src/features/ingredients/AiPreferenceComposer.tsx`
- 本地合成接入：`src/features/ingredients/IngredientPage.tsx`
- Sites：`sites/functions/app/ai-{contract,provider,service}.mjs`
- Python：`server/ai.py`
- 接口：`POST /api/ai/preferences/parse`

## 2. 用户流程

1. 打开「食材合成」，在「用一句话说想吃什么」输入 1–200 个字符（按 Unicode 码点计数），例如「想吃番茄鸡蛋，清淡一点，不要牛肉」。
2. 点击「解析需求」。前端把文本和新建的 `requestId` 发送给后端；加载时禁止重复提交，也可以点击「取消解析」。
3. 后端严格校验 Provider 返回的 JSON，前端再校验完整响应信封，然后显示「先确认这盘」预览。
4. 预览展示：想吃、忌口、主食、口味、暂不支持项、摘要和今日剩余次数。**此时还没有修改餐盘。**
5. 点击「应用到此餐盘」后，前端原子替换当前餐盘、主食、口味和忌口，清空旧结果，并调用一次现有本地合成逻辑。
6. 点击「取消」或修改输入，不会应用预览；修改输入会使旧预览和旧 `requestId` 失效。解析失败也不会清空当前餐盘，用户可继续手动选择。

补充行为：

- 同一文本重试复用同一 `requestId`，用于幂等；文本变化后生成新 ID。
- 「应用」是替换餐盘，不是与手动选择合并。
- 原始输入只存在于组件内存，不写入 localStorage、sessionStorage、数据库或日志；确认后的结构化餐盘仍按原有逻辑保存在本机。
- 关闭或未配置 AI 时，手动食材合成保持完整可用。

## 3. 支持的偏好

### 3.1 食材白名单：实际为 16 个 ID

| ID | 显示名 | ID | 显示名 |
| --- | --- | --- | --- |
| `beef` | 牛肉 | `tomato` | 番茄 |
| `egg` | 鸡蛋 | `noodles` | 面条 |
| `rice` | 米饭 | `chicken` | 鸡肉 |
| `potato` | 土豆 | `pepper` | 青椒 |
| `mushroom` | 香菇 | `greens` | 青菜 |
| `shrimp` | 虾仁 | `onion` | 洋葱 |
| `eggplant` | 茄子 | `corn` | 玉米 |
| `bacon` | 培根 | `fishball` | 鱼丸 |

手动网格仍显示原有 14 种餐盘食材；`rice` 和 `noodles` 也属于 AI 合法食材 ID，同时主食控件继续独立表达米饭/面条选择。早期计划中的“17 个”不是当前代码事实。

### 3.2 主食与口味

- `staple`：`any`（随心）、`rice`（米饭）、`noodles`（面条）。
- `flavor`：`any`（不限）、`filling`（下饭）、`light`（清淡）、`quick`（快手）。
- `ingredientIds` 与 `avoidIngredientIds` 各自最多 16 项，服务端去重，二者不能重叠。

### 3.3 暂不支持项

模型只能返回以下固定分类，预览显示为中文标签：

| Code | 含义 |
| --- | --- |
| `budget` | 预算 |
| `duration` | 烹饪时长 |
| `unknown_ingredient` | 未知食材 |

不支持的请求还包括：具体菜品或菜谱生成、商家/餐厅推荐、卡路里与营养计算、价格、距离、多人房间、社区写入、用户自带 Key、多模型路由、外部检索和工具调用。模型不会把这些内容扩展成新的筛选字段。

## 4. 请求与响应契约

### 4.1 应用接口

`POST /api/ai/preferences/parse`

请求头：

- `Content-Type: application/json`
- Python：`Authorization: Bearer <device-token>`
- Sites：`x-device-token: <device-token>`（现有网关行为；Authorization 不是 AI Key）

请求体最多 4096 字节，且只能包含两个字段：

```json
{
  "requestId": "01JAZ8M6V8Q2W7E9N4R5T6Y8H0",
  "text": "想吃番茄鸡蛋，清淡一点，不要牛肉"
}
```

约束：

- `requestId`：16–128 位 URL-safe 字符串，只允许字母、数字、`_`、`-`。
- `text`：去除首尾空白后 1–200 个 Unicode 码点；服务端按 NFC 规范化后计算幂等哈希。
- 不接受模型名、Provider 地址、AI Key 或其他供应商参数。

成功响应（HTTP 200）只能包含以下字段：

```json
{
  "ok": true,
  "requestId": "01JAZ8M6V8Q2W7E9N4R5T6Y8H0",
  "preferences": {
    "ingredientIds": ["tomato", "egg"],
    "avoidIngredientIds": ["beef"],
    "staple": "any",
    "flavor": "light"
  },
  "unsupported": [],
  "summary": "番茄、鸡蛋；清淡；不吃牛肉",
  "usage": {
    "remaining": 9,
    "dailyLimit": 10
  }
}
```

`summary` 由服务端根据校验后的枚举生成，不采用模型自由文本。没有任何可执行偏好时返回 `422 AI_NO_PREFERENCES`，不会展示空预览。

### 4.2 Provider 输出契约

Provider 端点固定为 `${AI_BASE_URL}/chat/completions`，请求使用 `temperature: 0`、`max_tokens` 和 `response_format: {"type":"json_object"}`。系统提示词固定；用户消息只包含 JSON 编码后的 `text`。当 Base URL 属于 `opencode.ai` 时，Sites 与 Python 适配器还会发送 `x-opencode-session`，值来自已验证的 `requestId`，以满足 OpenCode Go 的稳定会话路由要求；其他 Provider 不发送该头。

`choices[0].message.content` 必须是单个 JSON 对象，且只能包含：

```json
{
  "ingredientIds": ["tomato", "egg"],
  "avoidIngredientIds": ["beef"],
  "staple": "any",
  "flavor": "light",
  "unsupported": []
}
```

不接受 Markdown 代码块、额外文本、额外字段、未知枚举或食材/忌口重叠。服务端不做自动修复或第二次模型重试。

## 5. 全部错误码

统一错误结构：

```json
{
  "error": "今天的 AI 解析次数用完啦，明天再来吧",
  "code": "AI_DAILY_LIMIT",
  "requestId": "01JAZ8M6V8Q2W7E9N4R5T6Y8H0"
}
```

只有在已解析出合法请求体且 `requestId` 合法时，错误响应才带回 `requestId`；鉴权、开关、配置或请求体错误可能没有该字段。

| HTTP | Code | 含义与处理 |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | 请求体、字段、文本长度或 `requestId` 不合法 |
| 401 | `INVALID_TOKEN` | 匿名设备凭证缺失或格式不合法；先于请求体解析 |
| 409 | `AI_REQUEST_CONFLICT` | 同一设备、同一 `requestId` 对应不同文本 |
| 409 | `AI_REQUEST_IN_PROGRESS` | 同一请求仍在处理中；不要立即换 ID 重复调用 |
| 422 | `AI_NO_PREFERENCES` | 模型未给出任何可执行偏好 |
| 429 | `AI_RATE_LIMITED` | 每 IP 每分钟频率超限 |
| 429 | `AI_DAILY_LIMIT` | 设备或全站当日额度耗尽 |
| 502 | `AI_PROVIDER_ERROR` | Provider 网络错误、非 2xx 或服务不可用 |
| 502 | `AI_INVALID_RESPONSE` | Provider 响应或模型 JSON 不符合 Schema |
| 503 | `AI_DISABLED` | `AI_ENABLED` 不是 `1` |
| 503 | `AI_NOT_CONFIGURED` | Key、Base URL、模型名缺失或配置不安全 |
| 504 | `AI_TIMEOUT` | Provider 调用超时 |

`AI_RATE_LIMITED` 与 `AI_DAILY_LIMIT` 附带 `Retry-After` 秒数；每日额度按 Asia/Shanghai 次日零点恢复。Sites 并发投递同一请求时，后到的调用最多等待 12 秒复用首个结果；仍未结束才返回 `AI_REQUEST_IN_PROGRESS`。前端还有本地 `NETWORK` 状态，用于浏览器无法连接服务，不是后端返回的错误码。未预期的后端异常会被平台映射为通用 `SERVER_ERROR`，不会泄漏供应商正文或密钥。

## 6. 额度、退款与幂等

### 6.1 默认限制

| 环境变量 | 默认值 | 作用 |
| --- | ---: | --- |
| `AI_DAILY_LIMIT` | 10 | 每设备每日领取次数 |
| `AI_GLOBAL_DAILY_LIMIT` | 1000 | 全站每日领取次数 |
| `AI_IP_PER_MINUTE` | 5 | 每 IP 每分钟请求数 |
| `AI_TIMEOUT_MS` | 8000 | Provider 超时毫秒数 |
| `AI_MAX_TOKENS` | 300 | Provider 最大输出 token |

以上配置必须是正整数。额度按 Asia/Shanghai 自然日计数。设备额度以设备凭证 SHA-256 标识；清除浏览器凭证会得到新设备身份，因此设备额度不是防刷绝对边界。IP 限流是实例内存中的近似值，全站持久额度用于限制总消耗。

### 6.2 幂等与缓存

- 幂等键：`(subject_hash, request_id)`；内容哈希：`SHA-256(NFC(text))`。
- 新请求先写入 `processing`，租约 2 分钟；过期租约可被条件写接管。
- 成功或失败结果缓存 24 小时。相同 `requestId` + 相同文本：
  - `complete`：返回缓存偏好，不调用模型、不重复扣设备/全站额度；`remaining` 按当前日期重新计算。
  - `failed`：重放已脱敏错误码，不调用模型、不重复扣额度。
- 相同 `requestId` + 不同文本：`409 AI_REQUEST_CONFLICT`。
- 仍在 `processing`：后到的相同请求最多等待 12 秒复用结果；超时仍未结束才返回 `409 AI_REQUEST_IN_PROGRESS`。
- 24 小时后同一 ID 可视为新请求，重新领取额度。
- IP 限流在幂等检查之前执行，因此缓存重试仍消耗一次 IP 频率窗口。

### 6.3 退款规则

| 情况 | 设备/全站额度 |
| --- | --- |
| Provider 网络错误、非 2xx、超时 | 返还已确认领取的两份额度 |
| 模型输出非法 `AI_INVALID_RESPONSE` | 不返还，避免立即重试反复消费 |
| 无可执行偏好 `AI_NO_PREFERENCES` | 不返还 |
| 设备额度耗尽 | 不新增成功领取；写入失败缓存 |
| 设备领取成功但全站额度耗尽 | 补偿返还设备额度 |
| 冲突、处理中、限流、非法请求 | 不新增模型额度 |
| Provider 已成功返回，但缓存写入失败 | 不返还；仍返回成功并记录告警，避免重复调用 |

Sites 使用单行条件更新与补偿退款；Python 使用 SQLite 事务。前端取消不保证取消已经开始的供应商计费；服务端以实际调用结果为准。

## 7. 隐私、持久化与日志

### 7.1 数据边界

发送给 Provider 的只有：

- 固定系统提示词与枚举约束；
- NFC 规范化后的用户 `text`，作为独立 JSON 用户消息。

不发送设备凭证、IP、邮箱、GPS、商家目录、房间数据、社区数据或完整页面上下文。`AI_API_KEY` 只存在于服务端 Secret，不进入前端、Android 包、数据库、日志或错误响应。

### 7.2 数据库

Sites 迁移 `2026-11-28-ai-preferences.sql` 新建：

- `app.ai_usage_daily`：`subject_hash`、上海日期、已领取次数、更新时间；保留值 `__global__` 表示全站额度。
- `app.ai_parse_requests`：设备哈希、`request_id`、规范化文本哈希、状态、脱敏响应、创建/过期时间；主键 `(subject_hash, request_id)`，过期时间索引。

成功响应只持久化校验后的 `preferences` 与 `unsupported`；失败只持久化 `{ "errorCode": "..." }`。不保存原始文本、设备凭证、IP、完整提示词、供应商原始响应、模型自由文本或 Key。

### 7.3 应用日志

Sites 应用日志只包含固定 `scope: "ai"`、事件名和以下安全元数据：

- `ai_cache_write_failed`：`subjectHash`、`requestId`、`status`；
- `ai_quota_refund_failed`：`subjectHash`。

Python `AiService` 默认不写业务日志；异常缓存/退款使用同一安全字段。Python HTTP 层对 4xx/5xx 只记录客户端 IP 与状态码，不记录请求体、凭证或邀请 URL。初始化失败只打印固定提示。

不记录：原始输入、Authorization/设备凭证、AI Key、Base URL 用户信息、Provider 响应正文、模型原始输出、完整提示词、邮箱、GPS、房间/社区内容。Provider token 用量可被解析，但当前实现不持久化也不记录。

## 8. 环境变量与安全配置

| 名称 | 必填 | 默认/说明 |
| --- | --- | --- |
| `AI_ENABLED` | 是 | 仅字符串 `1` 开启；默认关闭 |
| `AI_API_KEY` | 是 | Provider Key；只由用户在 Sites Settings 中输入 |
| `AI_BASE_URL` | 是 | OpenAI 兼容 Base URL，通常包含 `/v1` |
| `AI_MODEL` | 是 | 模型名 |
| `AI_DAILY_LIMIT` | 否 | 默认 `10` |
| `AI_GLOBAL_DAILY_LIMIT` | 否 | 默认 `1000` |
| `AI_IP_PER_MINUTE` | 否 | 默认 `5` |
| `AI_TIMEOUT_MS` | 否 | 默认 `8000` |
| `AI_MAX_TOKENS` | 否 | 默认 `300` |

`AI_BASE_URL` 的非 loopback 地址只允许 HTTPS，且不得包含查询串、片段或用户信息。Sites 与 Python 实现均允许显式 loopback HTTP（`http://localhost`、`http://127.0.0.1` 或 `http://[::1]`），用于本地开发或本机网关；这不代表生产应使用明文 HTTP，生产仍应使用 HTTPS。普通前端请求默认 9 秒中止；AI 请求使用 25 秒上限，覆盖 12 秒并发等待、默认 8 秒 Provider 超时与 5 秒余量。若调大 `AI_TIMEOUT_MS`，应同步评估前端超时预算。

**秘密值只能由用户在 Sites Settings 的 Secrets 中亲自输入。** 不得把 `AI_API_KEY` 或任何 Secret 值发到聊天、写入本文/README/日志/前端/数据库，也不得粘贴到命令行历史。供应商后台必须设置真实消费硬上限与告警；应用额度不能替代账单保护。

## 9. Sites 迁移、打包与开关

1. 保持 `AI_ENABLED=0`。
2. 对已有数据库应用 `sites/functions/app/migrations/2026-11-28-ai-preferences.sql`。生产环境已于 2026-11-29 应用该迁移；新库的 `schema.sql` 已包含同样两张表。平台不支持 `date` 类型，`usage_date` 使用 ISO `YYYY-MM-DD` 文本；迁移为增量建表，不改现有房间、社区或商家数据。
3. 重新打包 Function：

   ```bash
   node scripts/build-site-function.mjs
   ```

   包中必须包含 `ai-contract.mjs`、`ai-provider.mjs`、`ai-service.mjs`，以及入口和既有模块。
4. 按 Sites 发布流程重建/发布 Function 包；前端使用 `VITE_BACKEND=sites npm run build` 生成 `/functions/v1/app/api` 前缀。
5. 用户在 Sites Settings 中配置全部 AI 环境变量。未准备好真实 smoke 前不要开启。
6. 在供应商 Dashboard 设置消费上限和告警，并保存验证截图/记录；本仓库未执行该验证。
7. 真实 smoke 就绪后，由操作者临时设 `AI_ENABLED=1`，执行下一节步骤。

### Kill switch

出现异常时，在 Sites Settings 将 `AI_ENABLED=0`。平台应用配置后，新请求返回 `503 AI_DISABLED`，手动食材合成不受影响，**无需回滚前端**。已开始的 Provider 调用可能继续完成；关闭开关不会删除数据库记录，也不会回滚房间或社区数据。Python 本地需修改环境并重启进程。

## 10. 手动 live smoke（2026-11-29 已执行）

生产真实 smoke 已通过：两个并发相同请求与同 ID 重试均返回 HTTP 200，偏好一致，设备/全局额度各为 1。以下步骤保留为复现流程；它会调用真实 Provider 并产生费用，不要把任何 Secret 值粘贴到聊天或记录中。

### 10.1 生成一次性设备与 requestId

在 Git Bash 中执行。脚本只在内存生成匿名设备凭证，不打印凭证：

```bash
export SITE_URL="https://<你的Sites域名>"
export SMOKE_TOKEN="$(node --input-type=module -e 'import {randomBytes} from "node:crypto"; process.stdout.write(randomBytes(32).toString("hex"))')"
export SMOKE_REQUEST_ID="$(node --input-type=module -e 'import {randomBytes} from "node:crypto"; process.stdout.write(randomBytes(16).toString("hex"))')"
export SMOKE_SUBJECT_HASH="$(node --input-type=module -e 'import {createHash} from "node:crypto"; process.stdout.write(createHash("sha256").update(process.env.SMOKE_TOKEN).digest("hex"))')"
printf 'requestId=%s\nsubjectHash=%s\n' "$SMOKE_REQUEST_ID" "$SMOKE_SUBJECT_HASH"
```

在 Sites 数据库查询窗口记录 smoke 开始前的计数（无行时视为 0）：

```sql
SELECT
  COALESCE((SELECT used FROM app.ai_usage_daily
    WHERE subject_hash = '<SMOKE_SUBJECT_HASH>'
      AND usage_date = to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')), 0) AS device_before,
  COALESCE((SELECT used FROM app.ai_usage_daily
    WHERE subject_hash = '__global__'
      AND usage_date = to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')), 0) AS global_before;
```

### 10.2 发送新请求，再原 ID 重试

确认 `AI_ENABLED=1` 后执行：

```bash
node --input-type=module <<'NODE'
const base = process.env.SITE_URL.replace(/\/$/, "");
const token = process.env.SMOKE_TOKEN;
const requestId = process.env.SMOKE_REQUEST_ID;
const payload = { requestId, text: "想吃番茄鸡蛋，清淡一点，不要牛肉" };
const headers = {
  "content-type": "application/json",
  "x-device-token": token,
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36",
  "origin": base,
  "referer": `${base}/`,
};
const url = `${base}/functions/v1/app/api/ai/preferences/parse`;
const first = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload) });
const firstBody = await first.json();
const second = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload) });
const secondBody = await second.json();
console.log(JSON.stringify({
  first: { status: first.status, body: firstBody },
  retrySameId: { status: second.status, body: secondBody },
}, null, 2));
if (first.status !== 200 || second.status !== 200) process.exitCode = 1;
if (firstBody.requestId !== requestId || secondBody.requestId !== requestId) process.exitCode = 1;
if (JSON.stringify(firstBody.preferences) !== JSON.stringify(secondBody.preferences)) process.exitCode = 1;
NODE
```

预期：两次均为 HTTP 200，`requestId` 相同，偏好相同；第二次来自缓存，`usage.remaining` 不因重试再次下降。若第一次失败，不要盲目重试；先按错误码排查，必要时换新 ID。

### 10.3 验证只增加一次额度

把 `<SMOKE_SUBJECT_HASH>` 替换为上一步输出，并填入刚记录的基线：

```sql
SELECT
  COALESCE((SELECT used FROM app.ai_usage_daily
    WHERE subject_hash = '<SMOKE_SUBJECT_HASH>'
      AND usage_date = to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')), 0) AS device_after,
  COALESCE((SELECT used FROM app.ai_usage_daily
    WHERE subject_hash = '__global__'
      AND usage_date = to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')), 0) AS global_after,
  <device_before> + 1 AS expected_device_after,
  <global_before> + 1 AS expected_global_after;
```

必须满足 `device_after = device_before + 1` 且 `global_after = global_before + 1`。若期间有其他流量，应改用同一时间窗口的增量差分或隔离环境复核，不能把他人用量算作 smoke 结果。完成后：

```bash
unset SMOKE_TOKEN SMOKE_REQUEST_ID SMOKE_SUBJECT_HASH
```

再由操作者决定保持开启或恢复 `AI_ENABLED=0`。当前状态仍为：**公网 live smoke NOT RUN**。

## 11. Python 本地配置

Python 后端只使用标准库和 SQLite，无需 pip 安装。默认关闭；本地可通过环境变量配置：

- `AI_ENABLED=0`：保持关闭；真实 smoke 准备好后才改为 `1`。
- `AI_API_KEY`：由用户在本机安全输入，不写入聊天、脚本、文档或 shell 历史。
- `AI_BASE_URL`：本地 Provider 例如 `http://127.0.0.1:8788/v1`；非 loopback 地址必须 HTTPS。
- `AI_MODEL`：用户所选模型名。
- 可选限额使用第 8 节默认值。

Git Bash 中可用隐藏读取方式输入 Key（值不会回显）：

```bash
read -rsp "AI_API_KEY: " AI_API_KEY; export AI_API_KEY; printf '\n'
export AI_ENABLED=0
export AI_BASE_URL="http://127.0.0.1:8788/v1"
export AI_MODEL="<用户选择的模型名>"
python server/main.py
```

本地接口为 `POST http://127.0.0.1:8787/api/ai/preferences/parse`，使用 `Authorization: Bearer <device-token>`；这里的 Bearer 是匿名设备凭证，不是 `AI_API_KEY`。Python 会在 `--db` 指定的 SQLite 中自动建 AI 表。

## 12. 清理与迁移回退

- 成功/失败请求记录缓存 24 小时；额度行保留 30 天。
- `AiService.cleanup()` / `createAiService().cleanup()` 会删除过期请求和过期额度行。
- **当前启动流程没有自动调用 AI cleanup，Sites 也没有内置定时任务。** 运维需显式调用或另配调度；在此之前过期行只影响存储，不影响新请求正确性。
- AI 迁移只新增两张表，可独立于房间/社区迁移执行。若需回退功能，先设 `AI_ENABLED=0`；无需删除表即可恢复本地体验。
- 不要为清理而删除正在使用的 `rooms`、`community` 或目录数据。需要彻底移除 AI 数据时，由数据库管理员在停用后单独删除 `app.ai_parse_requests` 与 `app.ai_usage_daily`，并先确认保留策略。

## 13. 故障排查

| 现象/错误 | 检查与处理 |
| --- | --- |
| `AI_DISABLED` | 确认 `AI_ENABLED` 精确为字符串 `1`；未准备好 smoke 时保持 `0` |
| `AI_NOT_CONFIGURED` | 检查 Key、Base URL、模型名是否都在服务端 Secret；URL 是否 HTTPS（本地 loopback 除外）、是否含查询串/片段/用户信息；数值配置是否为正整数 |
| `INVALID_TOKEN` | 前端设备凭证应为 40–128 位 URL-safe 字符串；Sites 使用 `x-device-token`，Python 使用 Bearer；不要把 AI Key 当设备凭证 |
| `INVALID_REQUEST` | 请求只能有 `requestId`、`text`；ID 16–128 位，文本 trim 后 1–200 码点，请求体不超过 4096 字节 |
| `AI_REQUEST_CONFLICT` | 同一 ID 被复用于不同文本；新需求必须生成新 ID |
| `AI_REQUEST_IN_PROGRESS` | 同一请求仍在处理；等待后原 ID 重试，不要立刻换 ID |
| `AI_RATE_LIMITED` | 遵守 `Retry-After`，降低频率；检查多实例下 IP 限流仅为近似值 |
| `AI_DAILY_LIMIT` | 检查设备与 `__global__` 当日计数；按 `Retry-After` 等上海零点，或由运维评估调整限额 |
| `AI_PROVIDER_ERROR` | 检查供应商状态、网络、Key 权限、模型名、Base URL 与消费上限；错误响应不应包含供应商正文 |
| `AI_TIMEOUT` | 检查供应商延迟与 `AI_TIMEOUT_MS`；AI 前端请求上限为 25 秒，覆盖默认并发等待与 Provider 超时预算；不要自动立即重试 |
| `AI_INVALID_RESPONSE` | 检查模型是否支持 JSON object 输出、是否遵循固定 Schema；不把原始模型正文写日志，可仅记录安全错误码 |
| `AI_NO_PREFERENCES` | 输入未形成四类可执行偏好；请用户补充食材/忌口/主食/口味，或继续手动选择 |
| 预览不出现/仍为旧结果 | 检查浏览器网络与响应信封；修改文本应清除旧预览；不要绕过前端校验 |
| 疑似额度未退款 | 查询两张表，核对请求状态、错误码和两次计数；仅对已确认领取做补偿，关注 `ai_quota_refund_failed` 安全日志 |
| 缓存写入告警 | 关注 `ai_cache_write_failed`；成功调用不退款，避免重复计费，但后续同 ID 可能无法命中缓存 |

## 14. 验收边界

本地自动化与生产证据见 [`验收记录.md`](验收记录.md)。真实 Provider、并发幂等、同 ID 重试与额度核验已完成；供应商账单硬上限和安卓真机 AI 检查仍为 **NOT RUN**，完成前不能宣称全部生产事项就绪。
