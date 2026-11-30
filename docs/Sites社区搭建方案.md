# Sites 上线方案：饭搭子社区 feed 移植与部署

- 交付对象：持有 `tonight-eats-c1xtkz8121y.qoder.zone` 的 Yenefa 账号
- 代码基线：`main@f54a5bd`
- 生产发布：action `007a29ca-2b6a-45ad-8d02-78fbf6cbd3a1`
- 结论：**feed 后端、迁移和静态路由已完成并发布**；公网 `community.html` 与 feed 接口 200。登录/后台仍待配置 `RESEND_API_KEY`、`RESEND_FROM`、`ADMIN_PASSCODE`。

---

## 1. 当前状态（先看结论）

### 已完成

- 本地 Python/SQLite 版与 Sites Deno/Postgres 版 feed 均已实现：
  - `/community.html` 信息流、详情、发布器、我的社区、公约（Sites 使用 hash 路由）
  - `/admin-community.html` 审核、举报、商家认证、用户处罚、申诉、审计
  - 原共建页迁到 `/contribute.html`，原后台保留 `/admin.html`
- 本地自测：
  - Python 86/86
  - Sites feed 9/9
  - Sites 单测 29/29
  - AI Sites 79/79
  - 浏览器 101 通过 + 1 个 Sites-only 跳过
  - Sites shim 86 通过 + 16 跳过
- feed 迁移已应用；公网 `/community.html`、`/contribute.html`、`/admin-community.html` 与 feed/rules 接口均 200。

### 上线后仍需完成

1. **Secrets**：`RESEND_API_KEY`、`RESEND_FROM`、`ADMIN_PASSCODE` 未配置；OTP 与后台登录当前返回 503。
2. **Storage 真机验收**：签名直传已接好，仍需真实手机上传验证。
3. **真实内容**：生产 feed 当前为空，不能写入 demo 数据冒充真实内容。
4. **回退开关**：`FEED_ENABLED=0` 可关闭 feed 路由；默认随本次版本开启。

---

## 2. 推荐架构

继续使用同一个 Sites 项目，不新建站点，保留现有 Project/Site ID。

```text
浏览器
  ├─ /                 主 React 应用（现有）
  ├─ /community.html   饭搭子 feed（静态页 + hash/query 路由）
  ├─ /admin-community.html 社区管理台（静态页）
  ├─ /contribute.html  旧共建页（由旧 community.html 迁移）
  └─ /admin.html       旧共建后台（现有）
        │
        ▼
  Sites Function `/functions/v1/app/api`
  ├─ 现有：auth / uploads / submissions / admin / campaigns / old community / AI
  └─ 新增：feed.mjs（帖子、评论、互动、举报、申诉、商家、处罚、审计）
        │
        ▼
  Managed PostgreSQL（新增 feed 表 + users 扩展列）
  Storage（feed 图片签名直传）
```

### 2.1 静态路由决策（必须选一个）

Sites 当前只按静态文件精确匹配，没有无扩展名重写。推荐 **方案 A**，改动最小：

**方案 A（推荐）：同一静态页 + hash 路由**

- feed 入口：`/community.html`
- 帖子：`/community.html#/post/<id>`
- 发布器：`/community.html#/new`
- 我的社区：`/community.html#/me`
- 公约：`/community.html#/rules`
- 管理台：`/admin-community.html`
- 旧共建页：`/contribute.html`
- 旧后台：`/admin.html`

需要改 feed 前端的路由器：同时支持本地 pretty path 和生产 hash 路径；站内链接统一由同一 `feedHref()` 生成。主应用底部「饭搭子」在 Sites 构建下指向 `/community.html`，本地仍指向 `/community`。

**方案 B：独立 feed 子站 + SPA fallback**

- 新建一个 Sites 站点（例如 `feed-...qoder.zone`）只放 feed；
- `spa: true` 让 `/community/post/:id` 落到 feed 入口；
- 主站用绝对地址链接过去。
- 优点：保留 pretty URL；缺点：多一套站点、跨站登录/导航/部署。

除非强依赖 pretty URL，否则不建议 B。

---

## 3. 数据模型（Postgres 迁移）

新增迁移：`sites/functions/app/migrations/2026-11-30-community-feed.sql`。

### 3.1 新表

| 表 | 关键字段 |
| --- | --- |
| `community_posts` | id, author_user_id, merchant_id, campus_id, vendor_id, type, title, body, status, review_status, risk_level, risk_flags(jsonb), review_note, suggestion_status, merchant_reply, hidden_by_report, want_count, helpful_count, comment_count, report_count, created_at, updated_at, published_at, expires_at |
| `post_offers` | post_id PK, deal_title, price, original_price, valid_from, valid_until, quota_per_day, usage |
| `post_media` | id, post_id, url, sort, photo_id |
| `comments` | id, post_id, author_user_id, kind, body, status, suggestion_status, merchant_reply, merchant_reply_at, hidden_by_report, helpful_count, report_count, created_at, updated_at |
| `reactions` | user_id, target_type, target_id, kind, created_at（联合主键） |
| `merchant_accounts` | id, vendor_id UNIQUE, campus_id, name, status, owner_user_id, created_at, verified_at |
| `reports` | id, reporter_user_id, target_type, target_id, reason, detail, priority, status, resolution_note, created_at, resolved_at |
| `moderation_actions` | id, target_type, target_id, action, reason_code, note, actor, appealable, created_at |
| `appeals` | id, action_id, user_id, reason, status, outcome_note, created_at, resolved_at, UNIQUE(action_id,user_id) |
| `community_follows` | user_id, target_type, target_id, created_at（联合主键） |
| `user_penalties` | id, user_id, action, until, reason, actor, created_at |

### 3.2 现有 `users` 扩展

- `nickname text`
- `muted_until timestamptz not null default now()`（Python 用 epoch；Postgres 用 timestamptz）
- `banned boolean not null default false`

### 3.3 索引

- `(campus_id, status, published_at)` on `community_posts`
- `(post_id, created_at)` on `comments`
- `(target_type, target_id)` on `reports`
- `(user_id, created_at)` on `user_penalties`

### 3.4 事务约束

托管数据库没有多语句事务。所有“计数/幂等/只处理一次”必须用：

- 唯一键 + `insertIfAbsent`
- 单行条件更新（CAS）：`update(...).eq(...).is(...)`
- 计数以表内真实行数为权威，或 CAS 失败后回读重算

不要依赖客户端传来的计数；举报/审核并发时尤其注意。

---

## 4. API 契约（Sites Function）

新增 `sites/functions/app/feed.mjs`，在 `routes.mjs` 增加路由；鉴权复用现有 `community.mjs` 的会话：

- 用户头：`x-community-token`
- 后台头：`x-admin-token`
- 所有错误保持 `{ error, code }` 结构；与 Python 端错误码一致。

### 4.1 公共接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/community/feed?tab=&campus=&q=` | 信息流（推荐/商家动态/同学说/关注） |
| GET | `/api/community/posts/:id` | 帖子详情（含优惠、图片、评论、互动） |
| POST | `/api/community/posts` | 发布帖子（商家优惠/新品/店铺日常/同学晒图/求推荐/给建议） |
| POST | `/api/community/posts/:id/comments` | 评论/建议 |
| POST | `/api/community/posts/:id/reply` | 商家回复 |
| POST | `/api/community/posts/:id/suggestion-status` | 建议状态（待采纳/已采纳/不做） |
| POST | `/api/community/posts/:id/react` | 想吃/有用 |
| POST | `/api/community/comments/:id/react` | 有用 |
| POST | `/api/community/comments/:id/reply` | 商家回复评论 |
| POST | `/api/community/comments/:id/status` | 建议状态 |
| POST | `/api/community/reports` | 举报（P0–P3） |
| POST | `/api/community/follows` | 关注商家/同学 |
| POST | `/api/community/appeals` | 对处理申诉 |
| GET | `/api/community/me` | 我的帖子/收藏/状态/商家身份 |
| GET | `/api/community/rules` | 社区公约 |
| GET | `/api/community/merchant` | 商家身份/店铺绑定 |

### 4.2 管理接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/admin/community/overview` | 概览 |
| GET | `/api/admin/community/queue` | 审核队列 |
| GET/POST | `/api/admin/community/posts/:id/review` | 通过/要求修改/仅作者可见/删除并通知 |
| GET | `/api/admin/community/reports` | 举报列表 |
| POST | `/api/admin/community/reports/:id/resolve` | 举报处置 |
| GET/POST | `/api/admin/community/merchants` | 商家认证/状态 |
| GET/POST | `/api/admin/community/appeals` | 申诉与复核（不同管理员） |
| GET/POST | `/api/admin/community/users` | 用户/警告/禁言/封禁/解除 |
| GET | `/api/admin/community/audit` | 审计 |

### 4.3 图片上传

feed 发布器当前在本地走 base64 `/uploads`；Sites 8KB body 会失败。必须改成：

1. `POST /api/uploads` 只发 `{ type, size }`，拿签名地址；
2. 前端 `PUT` 文件到签名 URL；
3. `POST /api/uploads/:id/complete` 写哈希/大小；
4. 帖子提交只带 `photoIds`，由 `post_media` 关联。

可复用现有 `community.mjs` 的 `signUpload`/`completeUpload` 与 Storage 适配。

---

## 5. 前端改造

### 5.1 路由

- `community-feed.js` 增加 `parseFeedRoute()`：
  - 本地：`/community`、`/community/post/:id`、`/community/new`、`/community/me`、`/community/rules`
  - Sites：`/community.html#/post/:id`、`#/new`、`#/me`、`#/rules`
- 所有站内链接通过 `feedHref()` 生成，禁止硬编码 `/community/...`。
- 主应用 `src/App.tsx` 底部「饭搭子」：
  - `VITE_BACKEND=sites` → `/community.html`
  - 本地 Python → `/community`
- 旧共建页链接统一 `/contribute.html`；feed 管理台 `/admin-community.html`。

### 5.2 页面文件

- `public/community-feed.html/js/css` → 生产入口 `community.html`（构建时复制/改名，或保留文件名并在主应用链接）
- `public/admin-community.html/js/css` → 生产 `admin-community.html`
- `public/community.html`（旧共建页） → `contribute.html`
- 旧后台 `public/admin.html` 保持
- 注意 Vite `public/` 不做文件名哈希；发布后需硬刷新/缓存策略。

### 5.3 主应用/活动

- 首页活动 CTA 如果仍指“共建”，用 `/contribute.html`；如果指 feed，用 `/community.html`。
- 不能继续让 CTA 指向旧的 `/community.html` 而内容已被替换，需同步 `data/campaigns.json` 与种子。

---

## 6. 发布步骤（owner 账号执行）

### 6.1 账号与前置

- [ ] 在 Qoder 切换到持有该站的 Yenefa 账号
- [ ] 确认当前项目/Site 是 `tonight-eats-c1xtkz8121y.qoder.zone`，保留原 Project/Site ID
- [ ] `get_site(include:["backend","functions","secrets","storage"])` 确认 database/functions/Storage
- [ ] 不要创建新站点（除非明确要新地址）

### 6.2 Secrets（必须）

| Secret | 用途 | 未配置表现 |
| --- | --- | --- |
| `RESEND_API_KEY` | 邮箱 OTP | `/auth/request-code` 503 `EMAIL_NOT_CONFIGURED` |
| `RESEND_FROM` | 已验证发件地址/域名 | 同上 |
| `ADMIN_PASSCODE` | `/admin.html` 与 `/admin-community.html` 后台 | `/admin/login` 503 `ADMIN_NOT_CONFIGURED` |
| `COMMUNITY_DEV_OTP` | **不设置** | 生产禁止开发验证码 |
| Storage | 图片直传 | `/uploads` 503 `STORAGE_NOT_CONFIGURED` |

建议同时设置 `FEED_ENABLED=1` 作为 feed 路由开关；未就绪时保持 0，旧社区继续工作。未开启时 `/api/community/*` 与 `/api/admin/community/*` 统一返回 `503 FEED_DISABLED`（不返回 404），旧社区接口与静态页不受影响。

### 6.3 迁移与函数

1. 应用 `2026-11-30-community-feed.sql`（expand-only，不删旧表）。
2. 更新 `scripts/build-site-function.mjs`，打包时包含 `feed.mjs`。
3. `sites/functions/app/schema.sql` 同步新库 DDL。
4. `npm ci && npm run build`（`VITE_BACKEND=sites`）。
5. `node scripts/build-site-function.mjs`。
6. `prepare_site`：
   - 现有 `projectId`
   - 新 `actionId`
   - `webDirectory: "dist"`
   - `functionDirectory: "sites/build/app"`
   - `databaseAccess: "read_write"` + 已验证 `schemaRef`
   - `secretNames` 包含上述 Secrets
   - 保留当前 SPA/路由配置
7. `publish_site`，确认 `published: true`。
8. 发布后运行验收（见第 7 节）。

### 6.4 静态入口检查

- [ ] `/community.html` 200 且加载 feed 入口
- [ ] `/admin-community.html` 200
- [ ] `/contribute.html` 200（旧共建）
- [ ] `/admin.html` 200（旧后台）
- [ ] 主应用底部「饭搭子」在 Sites 构建下指向 `/community.html`，不是 `/community`
- [ ] 所有 feed 站内链接使用 hash 或 `.html`，无 `/community/post/...` 死链
- [ ] 现有 `/community.html` 书签/活动 CTA 行为已明确（feed 替换旧共建时需公告/重定向）

---

## 7. 验收标准

### 7.1 自动

- [ ] `node sites/verify/live.mjs` 20/20
- [ ] `node sites/verify/community-live.mjs`（旧社区）通过或明确状态
- [ ] 新增 feed live 脚本：
  - 登录（OTP）
  - 发布同学晒图（Storage 直传）
  - 评论 + 想吃
  - 举报 P1 → 隐藏
  - 管理台审核通过 → 恢复
  - 商家优惠发布 → 审核 → 推荐流 ≤30%
  - 申诉 → 另一管理员复核
  - 禁言/封禁拦截发帖/评论/投票/关注
- [ ] 无 413/8KB 上传错误
- [ ] 未登录 401；错误口令 403；未授权后台 401

### 7.2 人工双机

- [ ] A 同学发晒图；B 同学评论/想吃/举报
- [ ] 商家账号发优惠；管理台审核；信息流展示
- [ ] 新商家前 3 条先审后发
- [ ] 优惠过期自动下架
- [ ] 商家不能删评；不能给自家投票
- [ ] 通知/申诉/审计可见
- [ ] 移动端 390px 与桌面壳宽一致（480px）

### 7.3 数据与安全

- [ ] 生产不写入 demo 帖子/账号；如需演示数据，明确标注 `demo`
- [ ] 不提交 `data/community.sqlite*`、`data/uploads/`、`.env`、Secret
- [ ] `COMMUNITY_DEV_OTP` 未开启
- [ ] 后台口令为随机值，未使用 `test-admin`

---

## 8. 风险与回滚

| 风险 | 缓解 |
| --- | --- |
| feed 移植引入 500/数据错乱 | `FEED_ENABLED=0` 关闭 feed 路由，旧社区不受影响 |
| 静态路由改坏旧页 | 保留 `/community.html`/`/admin.html` 旧文件，先灰度 |
| 迁移不可逆 | expand-only：先加表/列/索引，不删旧表；回滚只回前端/函数 |
| 上传 8KB | 强制签名直传，禁止 base64 走函数 |
| 审核/举报并发 | 唯一键 + CAS + 回读计数；不要信任客户端计数 |
| Storage/Secrets 未配 | 发布前用 503 明确降级，不让整站挂掉 |
| 生产 demo 污染 | 生产 seed 默认关闭，只建真实商家/测试账号 |

回滚：保留当前 live Release；feed 路由开关关闭 + 前端入口隐藏，旧 `/community.html`（共建）恢复。数据表保留，不删。

---

## 9. 工作量建议

| 阶段 | 内容 | 估算 |
| --- | --- | --- |
| M1 后端移植 | feed.mjs、路由、迁移、Storage 上传、审核/申诉/处罚 | 3–5 人日 |
| M2 前端适配 | hash 路由、链接、发布器签名上传、管理台 | 1–2 人日 |
| M3 测试 | Sites shim 单元、浏览器、live 双机、安全 | 1–2 人日 |
| M4 发布 | Secrets、Storage、迁移、prepare/publish、复核 | 0.5–1 人日 |

总计约 **5–8 人日**（不含真实邮件域名/Storage 审批等待）。

---

## 10. 参考

- 代码：`main@c4d5e97`，`feat/community-feed-mvp@ede0e21`
- 本地 Release：`community-feed-mvp-2026-11-30`
- 本地实现说明：`docs/社区功能实现.md`
- 设计方案：`docs/社区功能设计方案.md`
- Sites Runbook：`docs/部署-Sites.md`
- 现有 Sites 社区后端：`sites/functions/app/community.mjs`、`routes.mjs`
- 现有验收：`sites/verify/live.mjs`、`sites/verify/community-live.mjs`
- 当前生产：`https://tonight-eats-c1xtkz8121y.qoder.zone`

---

## 11. 交给 owner 的最短路径

1. 用 Yenefa 账号打开 Qoder 与该站点。
2. 配 `RESEND_API_KEY`、`RESEND_FROM`、`ADMIN_PASSCODE`，启用 Storage。
3. 按第 3–5 节完成 feed.mjs/迁移/路由/前端 hash 路由。
4. 按第 6 节 prepare/publish。
5. 按第 7 节跑 live + 双机验收；未过则 `FEED_ENABLED=0` 回退。