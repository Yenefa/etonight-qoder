# 《今晚吃什么》参赛版改造设计

日期：2026-11-17
仓库：`C:\dev\tonight-eats-campus`（远端 `Yenefa/tonight-eats-campus`，基线 `main` @ `565e904`）
状态：待用户审阅

## 1. 背景与现状

现有实现已完整且与算法规格逐条吻合，**不是空壳**：

- 后端 `server/core.py` + `server/main.py`（Python 标准库 + SQLite）：顺序锁投票、同票幂等/改票拒绝、`2D` 完成判定、`GROUP BY … COUNT(DISTINCT seat)=2` 交集、`secrets.choice` 单次抽取、WAL `BEGIN IMMEDIATE` 串行写、座位唯一+人数检查、建房/入房幂等、版本号单调、凭证只存 SHA-256、24h 过期、目录冻结快照、限流、CSP、隐私日志。
- 食材引擎 `src/features/ingredients/compose.ts`：6 食材 + 22 菜谱、`20×主料+6×辅料+4主食+3整洁−8未用` 打分、FNV-1a（2166136261/16777619）四层破平、解锁建议、无放回随机；纯本地零网络。
- 前端 `src/App.tsx`（2000 行单文件）承载首页/食材/房间四态/详情；滑卡、庆祝、减少动效齐备。

改造前基线（本机实测，`python`=3.11，因 `python3` 为空）：

| 检查 | 结果 |
| --- | --- |
| 服务端测试 `python -m unittest discover -s server/tests` | 19/19 通过 |
| 食材引擎 + 页面 + 双人浏览器测试 `npx playwright test` | 34/34 通过（真实退出码 0） |
| 生产构建 `npm run build` | 通过（JS 465KB / gzip 153KB，CSS 64KB） |

注：首跑 Playwright 17 失败纯属浏览器版本不匹配（需 chromium-1248，本机仅 1234），安装匹配浏览器后全绿，非代码缺陷。

## 2. 目标与硬约束

验收标准：**一个人能真正合成菜谱，两个人能真正匹配想吃的餐饮，陌生用户拿到公开链接也能完成整个操作。**

硬约束：
- 保留全部核心功能与算法规格不变量（双人 V1–V12、合成 S1–S12、交互 C1–C5）。
- 食材合成保持纯本地，业务写请求为 0，不进入双人牌组。
- 数据真实性：24 条示例餐饮不得伪造地址/坐标/距离/统计；导航仅在「非示例+已核实+有来源+有时间+有效地址或 GCJ-02 坐标」时启用。
- 不为静态部署删除真实双人逻辑。
- 中文界面、移动端优先、支持减少动态效果、安全区与横溢处理。

用户已选定两项方向：
1. **部署：移植到 Qoder Sites 云函数**（前端 + 后端都在 Sites，单一公开链接）。
2. **视觉：完整复刻参考图插画风**（小熊+番茄吉祥物、手绘装饰、四页统一）。

## 3. 关键技术发现：Sites 后端能力与并发保真

Qoder Sites 后端 = **Deno Edge Function（`Deno.serve`）+ 托管 PostgreSQL（`app` schema）+ SDK 查询构建器**。

SDK 原子原语（`references/database.md` 确认）：
- `insertIfAbsent(..., {onConflict})`：唯一键幂等插入。
- `.update(payload).eq(...).select()`：**单行条件写（CAS）**，无匹配返回空；需验证 affected-row 语义。
- 唯一/主键约束拒重。
- **不支持**：多语句事务、自定义函数/触发器、CHECK 约束、原子自增、跨行原子 fencing。`.rpc()` 不保证有已安装的应用 RPC。

迁移 DDL 支持：`CREATE TABLE app.x`、`ALTER TABLE ADD COLUMN`、`CREATE INDEX`；类型 `boolean/integer/bigint/text/uuid/timestamptz/jsonb`；约束 `PRIMARY KEY/UNIQUE/NOT NULL/受限 REFERENCES`。

### 3.1 并发不变量的等价复刻（改机制，不删逻辑）

| 不变量 | Python 机制 | Sites 机制 |
| --- | --- | --- |
| 恰好两人、并发抢座只一个成功 | 事务内「人数<2 检查 + 插入」 | 建房预创建 seat0/seat1 两行（occupant 空）；加入 = 对空座行 `UPDATE … WHERE occupant IS NULL` 单行 CAS；无空座 → ROOM_FULL |
| 每人每卡恰好一票、票不可改 | 主键 + 事务 | 唯一 `(room,round,seat,restaurant)` + 先查后插（同票幂等、异票拒绝） |
| 顺序锁（下一张=牌组[已提交数]） | 事务内计数+校验 | 每座进度行 CAS（`submitted_count` 条件自增）+ 牌组顺序校验 |
| 结果只在 2D 时写一次 | 事务内计数触发 | 投票后计数达 2D → 计算交集 → `UPDATE rooms SET result=? WHERE result IS NULL` 单行 CAS，首写者胜 |
| 双方读到同一结果 | 落库只读 | result 一旦写入只读；两端读同一行 |
| 建房/入房幂等 | creation_key 唯一 / 同凭证返回 | `insertIfAbsent` onConflict creation_key / 同 token_hash 返回 |
| 版本号单调 | 事务内 +1 | 每次写用 CAS 递增 revision |
| 旧轮次写拒绝 | check_round | 写谓词带 round 校验 |
| 过期立即不可用 | 读取即判 | 读取即判 expires_at |
| 目录冻结 | 房间存 catalog JSON | 房间存 catalog jsonb |

### 3.2 必须如实标注的风险

- **CAS affected-row 语义**：文档要求验证目标 provider 行为；需在真实部署后跑并发向量（V11 抢座、V6/V7 交集、最后两票）确认。
- **崩溃一致性窗口**： vote 插入与进度 CAS 之间无事务，进程崩溃可能短暂不一致；用「读取时从 choices 对账 submitted_count」+ 幂等重试缓解。
- **隐私隔离**：function_backend 固定私有策略 + Function 强制授权；但「Gateway-only ingress 是否真正阻断 provider 直连」需部署后验证（尝试匿名直连 `/rest/v1` 读他人票应被拒）。未验证前不宣称生产级隔离。
- 若部署后验证发现某不变量无法保真，**停止并上报**，与用户协商（回退独立 Python 后端或接受受限范围），不静默降级。

## 4. 架构设计

### 4.1 双适配器，共享状态机契约

- 保留 Python 后端作为**本地开发/测试参考实现**（不删除），现有 34 项浏览器测试继续对它跑。
- 新增 Sites Function 后端（`sites/functions/app/`，Deno + SDK），实现同一组业务路由与不变量。
- 前端 API 层抽象为适配器：`python`（同源 `/api`）与 `sites`（同源 `/functions/v1/app/api`）。房间快照契约（types.ts）保持不变，UI 不感知后端差异。
- 把规格 V1–V12 做成**后端无关的验收向量**，对 Python 与 Sites 两个实现都跑，确保移植等价。

### 4.2 Sites 数据模型（app schema）

- `app.rooms`：`code text PK`、`phase text`、`round integer`、`revision integer`、`created_at timestamptz`、`expires_at timestamptz`、`filters jsonb`、`deck jsonb`、`result jsonb`（可空）、`catalog jsonb`、`creation_key text UNIQUE`。
- `app.seats`：预创建两行/房，`(room,seat) PK`、`occupant_hash text`（可空）、`name text`、`submitted_count integer`、`replay_ready boolean`、`progress_revision integer`；`UNIQUE(room,occupant_hash)`。Postgres 唯一约束允许多个 NULL，故两个空座（null）可共存，而已占用凭证每房唯一——无需部分索引。
- `app.choices`：`(room,round,seat,restaurant) PK`、`vote boolean`。
- 索引：`choices(room,round)`、`seats(room)`。
- 访问策略：function_backend 固定私有（`accessPolicies: []`），浏览器无直连权限。

### 4.3 前端结构

- 维持 React 19 + Vite + Motion。`App.tsx` 按页面拆分为聚焦组件（home/ingredients/room/swipe/result/detail），降低单文件复杂度，便于视觉重构与测试。
- 设计令牌统一到参考图配色：奶油白 `#FFF9F2`、番茄红 `#F05A4A`、浅橘 `#FFBE8B`、可可棕 `#3A2B29`、鼠尾草绿 `#87A98B`。
- 新增插画素材：小熊+番茄吉祥物、手绘装饰、四页主视觉（ImageGen 生成，落到 `public/images/`，标注为插画而非实拍）。

## 5. 视觉设计

- 四页（首页/食材合成/双人滑卡/匹配结果）统一到参考图：大圆角卡片、柔和阴影、清晰层级、吉祥物与手绘点缀。
- 保留红/绿正反向滑卡提示、堆叠斜卡、跟手/回弹/飞出、匹配庆祝（克制）。
- 加载/空/错误/断线态齐备；`prefers-reduced-motion` 全降级。
- 移动端优先，安全区、横溢、小屏（320/390/480/1280）适配。
- 文案自然中文，示例数据明确标记，无技术 Demo 廉价感。

## 6. 分阶段实施

1. **视觉统一重构**：设计令牌 + 插画素材 + 四页组件化重构；对现有 Python 后端跑通 34 项测试不退化。
2. **Sites 后端移植 + 联调**：schema 迁移 + Function 状态机 + 前端 sites 适配器；本地 fake-dependency 跑 V1–V12；部署后真实双上下文闭环 + 并发/隐私验证。
3. **加固**：错误/断线/空态、移动适配、bundle 拆分与首屏速度。
4. **公开部署**：Sites prepare + publish，验证 `published: true`，产出陌生人可访问链接。
5. **交付证据**：演示流程、项目介绍、真实测试/构建/部署回执；更新 README 与验收记录。

每阶段后汇报实际完成功能、修改文件、真实测试结果、剩余问题；不把计划当已完成。

## 7. 验证策略

- 服务端：Python 19 项 + Sites 后端无关向量 V1–V12（本地 fake + 部署后真实）。
- 引擎：S1–S12（17 项）保持。
- 浏览器：34 项对 Python 保持；对 Sites 部署版跑双人闭环 + 交互 C1–C5 + 四宽度。
- 并发/隐私：部署后 V11 抢座、最后两票单结果、匿名直连读票被拒。
- 构建：`npm run build` 通过；Sites 发布验证。
- 区分「已验证 / 未验证 / 受限」，未验证项如实列入交付。

## 8. 不做（YAGNI）

账号/注册、广告、付费、评论、排行榜、三人房、AI 推荐、服务端合成、真实商家采集（除非用户提供可核验来源）。不引入第二套组件库。不为 Sites 删除 Python 参考实现。