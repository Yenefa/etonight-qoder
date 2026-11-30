# Qoder Sites 部署与验证 Runbook

## 结论先行

- 状态：**已上线**。站点 https://tonight-eats-c1xtkz8121y.qoder.zone （Qoder Sites，访问模式 public，Deno 云函数 + 托管 PostgreSQL `function_backend`）。
- 发布：`published: true`、`committed: true`。
- 真实站点验收通过：双人闭环、隐私、满房、乱序/改票/旧轮次拒绝、真实交集与单次抽取、双方同结果、重开、匿名直连数据库被拒，以及并发抢座与并发最后一票单结果。
- 复现：`SITE_URL=https://tonight-eats-c1xtkz8121y.qoder.zone node sites/verify/live.mjs`。
- 边界：Sites 网关对无头浏览器返回 `BOT_DETECTED`，公网 UI 未做无头自动化（本地浏览器回归 + 公网产物前缀核验覆盖）。
- 2026-11-30 最新版：feed 后端、两批迁移、`contribute.html` 与 hash 路由已发布（action `007a29ca-2b6a-45ad-8d02-78fbf6cbd3a1`）。公网 `/community.html`、`/contribute.html`、`/admin-community.html`、feed/rules 接口均 200；feed 默认开启，`FEED_ENABLED=0` 可回退。社区登录/后台仍缺 `RESEND_API_KEY`、`RESEND_FROM`、`ADMIN_PASSCODE`。
- 2026-11-29 AI 增量：AI 迁移已应用并刷新 schema（`usage_date` 按平台限制使用 ISO 日期文本）；四个 AI Secrets 已配置且 `synced`。Function action `c641322d-4f06-4aa5-b4e2-81be44aa61c5` 已发布，真实 OpenCode Provider smoke 通过：两个并发相同请求与同 ID 重试均 HTTP 200、偏好一致，设备/全局额度各增加 1。Provider 账单硬上限仍未验证；社区完整闭环仍缺 `RESEND_*` 与 `ADMIN_PASSCODE`。
- 2026-11-17 增量：房间主题 `theme jsonb`、目录导入校验、`/catalog.json` 与 `/campus.json` 同源返回；发布前需要应用 `sites/functions/app/migrations/2026-11-17-room-theme.sql` 并重新打包函数。
- 2026-11-18 增量：社区后端已移植上线（`sites/functions/app/community.mjs`），迁移 `migrations/2026-11-18-community.sql` 已应用。`/community.html`、`/admin.html` 均 200；未配置邮件/口令时返回 503 而非 500。
- 2026-11-25 增量：公网 health 56 条，`live.mjs` 20/20；页面互链改为 `.html`（Sites 没有 `/community`、`/admin` 无扩展名重写）；社区 OTP/后台仍待 Secrets，Storage 与真机待验收。**配置步骤与验收清单见 [`docs/社区生产配置清单.md`](社区生产配置清单.md)。**

- 饭搭子社区 feed（`/community`、`/admin/community`）目前仍是本地 Python/SQLite MVP，不在本 Sites 部署范围；旧共建/Sites 社区后端见上。
## 社区后端（Sites）

| 端点 | 说明 |
| --- | --- |
| `POST /api/auth/request-code` | 邮箱验证码（60s 重发、每日 5 次、5 分钟有效） |
| `POST /api/auth/verify` | 校验并建会话，返回积分 |
| `GET /api/auth/me`、`POST /api/auth/logout` | 会话 |
| `POST /api/uploads` → `PUT 签名地址` → `POST /api/uploads/:id/complete` | Storage 直传（绕开 8KB body 限制） |
| `GET /api/uploads/:id` | 302 到短时签名地址 |
| `POST /api/submissions`、`GET /api/my/submissions` | 新店提交（仅库里没有的店） |
| `POST /api/admin/login`、`GET /api/admin/me`、`POST /api/admin/logout` | 后台会话 |
| `GET /api/admin/submissions`、`POST .../review`、`POST .../merge` | 审核与合并 |
| `GET/POST /api/admin/campaigns`、`POST /api/admin/campaigns/delete`、`GET /api/admin/audit` | 活动 CRUD 与审计 |

凭证头：用户 `x-community-token`，后台 `x-admin-token`（网关会改写 `Authorization`）。社区服务初始化失败只会让社区端点返回 503，不影响主站。

**生产前置条件**：Sites Settings 必须配置 `RESEND_API_KEY`、`RESEND_FROM`、`ADMIN_PASSCODE`；Storage 必须已启用并注入 `_qoder/storage.mjs`；`COMMUNITY_DEV_OTP` 必须为空。未配置时的表现：`/auth/request-code` 返回 503 `EMAIL_NOT_CONFIGURED`，`/admin/login` 返回 503 `ADMIN_NOT_CONFIGURED`，`/uploads` 返回 503 `STORAGE_NOT_CONFIGURED`。完整步骤见 [`社区生产配置清单.md`](社区生产配置清单.md)。

## AI 自然语言偏好（Sites，默认关闭）

AI 只把用户文本解析为食材、忌口、主食和口味；用户预览确认后，仍由前端本地规则引擎合成菜谱。它不推荐商家、不生成菜谱、不写房间/社区。完整契约、16 个食材 ID、错误码、退款和故障排查见 [`AI自然语言偏好.md`](AI自然语言偏好.md)。

### 迁移与 Function 重建

1. 保持 `AI_ENABLED=0`。
2. 已有数据库应用 `sites/functions/app/migrations/2026-11-28-ai-preferences.sql`，新增 `app.ai_usage_daily`、`app.ai_parse_requests` 与过期时间索引；新库 `schema.sql` 已包含相同定义。该迁移不改现有业务数据。
3. 重新打包并发布 Function：

   ```bash
   node scripts/build-site-function.mjs
   ```

   确认 `sites/build/app/` 含 `ai-contract.mjs`、`ai-provider.mjs`、`ai-service.mjs`；仅复制源码而不重建包会导致线上缺模块。
4. 前端执行 `VITE_BACKEND=sites npm run build`，确认请求前缀为 `/functions/v1/app/api`。
5. 按 Sites 正常发布流程发布 Function 包。生产迁移已应用；最新 Function 发布与 AI 启用仍待完成。

### Secrets、限额与消费上限

以下环境变量均由**用户在 Sites Settings 中亲自输入**，不得发到聊天或写入文档、日志、前端、数据库：

| 名称 | 默认/要求 |
| --- | --- |
| `AI_ENABLED` | 仅 `1` 开启；真实 smoke 前保持 `0` |
| `AI_API_KEY` | 必填；只存在服务端 Secret |
| `AI_BASE_URL` | 必填；OpenAI 兼容 Base URL，通常含 `/v1`；非 loopback 只允许 HTTPS |
| `AI_MODEL` | 必填；模型名 |
| `AI_DAILY_LIMIT` | 可选，默认 `10`（每设备/日） |
| `AI_GLOBAL_DAILY_LIMIT` | 可选，默认 `1000`（全站/日） |
| `AI_IP_PER_MINUTE` | 可选，默认 `5` |
| `AI_TIMEOUT_MS` | 可选，默认 `8000` |
| `AI_MAX_TOKENS` | 可选，默认 `300` |

Base URL 不得包含查询串、片段或用户信息。Sites 与 Python 实现均允许显式 loopback HTTP（`localhost`、`127.0.0.1`、`[::1]`）用于本地开发或本机网关；非 loopback 地址必须使用 HTTPS，生产仍应使用 HTTPS。额度按 Asia/Shanghai 自然日；应用额度不能替代供应商账单保护。操作者必须在 Provider Dashboard 设置真实消费硬上限与告警，并记录验证结果；当前**未验证**。

### 手动 live smoke（NOT RUN）

只有迁移、Function 重建、Secrets 和供应商消费上限全部完成后才执行。以下步骤会真实调用 Provider 并产生费用，不是已执行证据。不要输出或保存 `AI_API_KEY`。

先在 Git Bash 生成一次性匿名设备凭证和新 `requestId`（凭证只在内存，不打印）：

```bash
export SITE_URL="https://<你的Sites域名>"
export SMOKE_TOKEN="$(node --input-type=module -e 'import {randomBytes} from "node:crypto"; process.stdout.write(randomBytes(32).toString("hex"))')"
export SMOKE_REQUEST_ID="$(node --input-type=module -e 'import {randomBytes} from "node:crypto"; process.stdout.write(randomBytes(16).toString("hex"))')"
export SMOKE_SUBJECT_HASH="$(node --input-type=module -e 'import {createHash} from "node:crypto"; process.stdout.write(createHash("sha256").update(process.env.SMOKE_TOKEN).digest("hex"))')"
printf 'requestId=%s\nsubjectHash=%s\n' "$SMOKE_REQUEST_ID" "$SMOKE_SUBJECT_HASH"
```

在数据库记录开始前设备与全站计数（无行视为 0）：

```sql
SELECT
  COALESCE((SELECT used FROM app.ai_usage_daily
    WHERE subject_hash = '<SMOKE_SUBJECT_HASH>'
      AND usage_date = to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')), 0) AS device_before,
  COALESCE((SELECT used FROM app.ai_usage_daily
    WHERE subject_hash = '__global__'
      AND usage_date = to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')), 0) AS global_before;
```

由用户临时设 `AI_ENABLED=1`，发送新请求，然后**使用同一 requestId 和同一文本重试**：

```bash
node --input-type=module <<'NODE'
const base = process.env.SITE_URL.replace(/\/$/, "");
const requestId = process.env.SMOKE_REQUEST_ID;
const payload = { requestId, text: "想吃番茄鸡蛋，清淡一点，不要牛肉" };
const headers = {
  "content-type": "application/json",
  "x-device-token": process.env.SMOKE_TOKEN,
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36",
  "origin": base,
  "referer": `${base}/`,
};
const url = `${base}/functions/v1/app/api/ai/preferences/parse`;
const first = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload) });
const firstBody = await first.json();
const second = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload) });
const secondBody = await second.json();
console.log(JSON.stringify({ first: { status: first.status, body: firstBody }, retrySameId: { status: second.status, body: secondBody } }, null, 2));
if (first.status !== 200 || second.status !== 200) process.exitCode = 1;
if (firstBody.requestId !== requestId || secondBody.requestId !== requestId) process.exitCode = 1;
if (JSON.stringify(firstBody.preferences) !== JSON.stringify(secondBody.preferences)) process.exitCode = 1;
NODE
```

预期两次均 HTTP 200，偏好相同，第二次不重复扣额度。再次查询并把 `<device_before>` / `<global_before>` 换成实测基线：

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

必须恰好各增加 1；有其他并发流量时需隔离或做差分复核。完成后清理临时变量：

```bash
unset SMOKE_TOKEN SMOKE_REQUEST_ID SMOKE_SUBJECT_HASH
```

### 回退与数据保留

- 一键熔断：在 Sites Settings 设 `AI_ENABLED=0`，新请求返回 `503 AI_DISABLED`；**无需回滚前端**，手动食材合成继续可用。已开始的 Provider 调用可能完成。
- 请求缓存保留 24 小时，额度行保留 30 天；`cleanup()` 已实现，但当前没有自动调度，需运维显式调用或另设定时任务。
- 停用不需要删表。若彻底移除 AI 数据，由数据库管理员在停用后单独删除 `app.ai_parse_requests` 与 `app.ai_usage_daily`，不要触碰房间、社区或目录表。

## 集成过程中修正的三点（重要）

1. **凭证头**：网关会改写平台 `Authorization`，匿名设备凭证改用 `x-device-token`（仅在 `VITE_BACKEND=sites` 构建发送；Python 后端仍读 `Authorization`，函数两端都接受）。
2. **时间类型**：`timestamptz` 列必须写 ISO 字符串；把 epoch 秒写入会被 PostgreSQL 拒绝（`database_request_failed`）。读取时按 `Date.parse` 比较。
3. **发布顺序**：首次 `prepare_site` 后描述符为 pending，需在就绪后用同一 action 重试 `prepare_site` 写入描述符；站点已有活跃版本时可能出现 runtime 版本冲突，按冲突重试即可。

## 组成

| 部分 | 文件 |
| --- | --- |
| 前端（静态） | `dist/`（`VITE_BACKEND=sites` 构建） |
| Edge Function 入口 | `sites/functions/app/index.ts`（`Deno.serve`） |
| 业务状态机（后端无关） | `sites/functions/app/routes.mjs` |
| AI 偏好模块 | `sites/functions/app/ai-contract.mjs`、`ai-provider.mjs`、`ai-service.mjs` |
| 迁移 DDL | `sites/functions/app/schema.sql`（新库）；已有库增量：`migrations/2026-11-17-room-theme.sql`、`2026-11-18-community.sql`、`2026-11-28-ai-preferences.sql` |
| 构建期数据副本 | `catalog.mjs`、`campuses.mjs`、`campaigns.mjs`（由 `scripts/sync-catalog.mjs` 生成，勿手改） |
| 本地内存库 | `sites/functions/app/fake-db.mjs` |
| 本地 shim | `sites/functions/app/local-server.mjs` |

前端只改一处适配：`src/api.ts` 中 `VITE_BACKEND=sites` 时把 `/api` 前缀改为 `/functions/v1/app/api`；路由与响应契约与 `server/main.py` 完全一致。

## 并发不变量如何复刻（无多语句事务）

| 不变量 | 机制 |
| --- | --- |
| 恰好两人、并发抢座 | 建房预创建 seat0/seat1；加入 = 对空座行 `UPDATE … WHERE occupant_hash IS NULL` 单行 CAS |
| 每卡一票、不可改 | 主键 `(room,round,seat,restaurant)` + `insertIfAbsent` + 先查后插 |
| 顺序锁 | 以 choices 行数为权威计数，校验 `deck[count]` |
| 结果只写一次 | `UPDATE rooms SET result=? WHERE result IS NULL` 单行 CAS |
| 满房/已开始错误顺序 | 先判满房（`ROOM_FULL`）再判阶段（`ALREADY_STARTED`），与参考后端一致 |
| 建房/入房幂等 | `creation_key` 唯一 + 同 `occupant_hash` 直接返回快照 |
| 目录冻结 | 房间存 `catalog` jsonb 快照 |
| revision 可见性 | CAS 6 次失败后做一次无条件递增兜底，避免轮询客户端停在旧 revision |

## 本地 parity 证据（已跑通）

```bash
npm run test:ai        # 23/23 共享 TS 契约
npm run test:ai:sites  # 65/65 Sites Provider + service
npm run test:sites     # 29/29 Sites 路由/本地等价性（含 AI）
npm run data:check
npm run build
E2E_BACKEND=sites npx playwright test               # 社区 2 项 + 后台写入/导出 10 项本地专属跳过
```

- V1–V13 覆盖：筛选发牌、空候选、非法筛选、乱序/未知卡、同票幂等与改票拒绝、真实交集单次抽取、空交集、重开双确认与旧轮次、目录冻结、对方票面不外泄、并发抢座、过期、房间主题校验与共享。
- 浏览器测试包含双人闭环、离线/延迟/防连点、减动效、四种宽度、食材引擎与页面流程、14 种手动食材/50 道菜谱、AI 19 项预览/确认/竞态/错误流程、营业时间/距离/导航诚实矩阵、动态筛选、多校区切换/校区冻结、活动横幅、分类轨道、后台数据体检 CSV 导出与安全批量补数；社区 2 项与后台写入/导出 10 项仅对本地 Python 后端运行。
- `scripts/test-server.mjs` 使用 `tests/fixtures/` 的固定目录；本地 Python 后台写入测试使用 `WORKBENCH_ROOT` 指向临时仓库副本，不修改真实 `data/vendors.csv`。若需要验证真实 `VITE_BACKEND=sites` 前缀，先 `VITE_BACKEND=sites npm run build`，再跑同一套测试。
- 商家 CSV 导入、批量补数和写入工作台仅属于本机 Python 服务；Sites 构建隐藏这些入口，线上不提供批量补数 API。

## 云端步骤（MCP 恢复后执行）

1. `ensure_backend`：`capabilities: ["database","functions"]`，`databaseAccessModel: "function_backend"`，稳定 `requestId`。
2. `get_site(include:["backend"])` 确认访问模型与分配状态；`get_database_schema` 取 `schemaRef`。
3. `create_database_migration`：新库提交 `schema.sql`；已有库按顺序提交 `migrations/2026-11-17-room-theme.sql`、`migrations/2026-11-18-community.sql` 与 `migrations/2026-11-28-ai-preferences.sql`。`accessPolicies: []`（function_backend 固定私有策略），检查规范化 SQL。
4. `apply_database_migration`（`confirm:true`，携带 `planRef`），随后 `get_database_schema` 验证 `theme` 列、社区表/索引，以及 `ai_usage_daily`、`ai_parse_requests` 和过期时间索引。**AI 生产迁移当前 NOT RUN。**
5. 先 `npm run data:import && npm run sync-catalog`，再 `node scripts/build-site-function.mjs` 打包 Function：`index.ts` + `routes.mjs` + `community.mjs` + `ai-contract.mjs` + `ai-provider.mjs` + `ai-service.mjs` + `catalog.mjs` + `campuses.mjs` + `campaigns.mjs`（**不含** `_qoder/`、`schema.sql`、`migrations/`、`local*`、`fake-db.mjs`）。数据或 AI 模块更新后必须重新打包。
6. 前端 `VITE_BACKEND=sites npm run build`，`prepare_site`（`databaseAccess: "read_write"` + 已验证 `schemaRef` 与 projectId），`publish_site`，验证 `published: true`。
7. 配置 Secrets：`RESEND_API_KEY`、`RESEND_FROM`、`ADMIN_PASSCODE`；AI 的 `AI_ENABLED`、`AI_API_KEY`、`AI_BASE_URL`、`AI_MODEL` 与可选 `AI_DAILY_LIMIT`、`AI_GLOBAL_DAILY_LIMIT`、`AI_IP_PER_MINUTE`、`AI_TIMEOUT_MS`、`AI_MAX_TOKENS`。所有值由用户在 Sites Settings 输入；未准备好真实 smoke 前保持 `AI_ENABLED=0`。确认 Storage 已启用并注入 `_qoder/storage.mjs`。**不要**设置 `COMMUNITY_DEV_OTP=1`。
8. 在 Provider Dashboard 设置并验证消费硬上限。发布后跑 `SITE_URL=... node sites/verify/live.mjs` 与 `SITE_URL=... npm run verify:community`；至少人工用两台手机点一遍 OTP → 上传 → 提交 → 审核 → 积分闭环，以及主题创建/加入、门店导航与摊位「位置以现场为准」。AI 按本文「手动 live smoke」另做真实 Provider smoke；当前均 NOT RUN。

## 部署后必须验证（不可跳过）

- **并发抢座 V11**：两个新设备并发加入同一房 → 恰好 2 人，另一请求 `ROOM_FULL`；不得出现第三人。
- **最后两票**：两端几乎同时提交最后一张 → 只产生一份结果，两端读到同一 `result`。
- **CAS 语义**：确认 `.update().eq()/.is()` 在目标 provider 上按 affected rows 返回；若与假设不符立即停止并回退。
- **隐私 ingress**：匿名从浏览器直连 `/rest/v1` 读取 seats/choices 应被拒；Function 外不得可读他人票面。
- **邀请链接**：分享链接为同源 `?room=CODE`，第二人经链接加入后双方完成一轮。

## 已知风险与缓解

- **DDL 子集**：若迁移拒绝表级 `UNIQUE (room, occupant_hash)`，移除该约束即可；应用层「同凭证直接返回快照」已防止重复占座。
- **崩溃一致性**：choice 插入与进度计数之间无事务；计数以 choices 行数为权威，读取自愈，不依赖缓存计数。
- **限流**：无来源地址时跳过（避免 serverless 全局误伤）；有 `x-forwarded-for` 时按 IP 100 次/10 分钟。
- **单实例假设**：限流为实例内存，多实例下为近似值；不承担安全职责。
- **静态路由**：Sites 只提供 `/community.html`、`/admin.html`；没有无扩展名重写，`/community`、`/admin` 会 404。页面互链与活动 CTA 必须使用 `.html`；如需短链，需在网关/反代层配置重写。
- **Secrets 轮换**：修改 `ADMIN_PASSCODE` 不会注销已有的 24 小时后台会话；如需强制失效，应同时清理 `admin_sessions` 或等待过期。

## 回退方案

若部署后任一不变量无法保真：保留已部署前端，将后端切回独立 Python 服务（`server/main.py`，逻辑零改动），并把 `VITE_BACKEND` 恢复为默认（`/api`）重新构建；同时如实记录未达成项。