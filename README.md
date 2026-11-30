# 今晚吃什么

一个人不知道吃什么，两个人不知道去哪吃。

面向大学生的轻社交美食决策 Web App：用「食材合成」解决独自做饭的选择困难，用「双人碰饭」解决朋友、情侣、室友之间反复纠结吃什么。奶油白、番茄红与手绘水彩饭搭子插画；两位用户各自滑卡，服务端用真实提交的选择计算交集。

<p>
<img src="docs/screenshots/home.png" width="180" alt="双入口首页" />
<img src="docs/screenshots/ingredients.png" width="180" alt="食材合成结果" />
<img src="docs/screenshots/ingredients-filters.png" width="180" alt="口味与忌口筛选" />
<img src="docs/screenshots/swipe.png" width="180" alt="真实双人滑卡" />
<img src="docs/screenshots/match.png" width="180" alt="匹配结果" />
</p>

## 先体验

工程可以通过 Capacitor 构建安卓 APK；仓库不提交构建产物。**两台手机需要连接同一个选餐服务**，只安装 APK 不会自动获得云端服务。

1. 克隆或解压完整工程。Windows 电脑安装 Python 3.10 或以上版本后，双击 `启动选餐服务.cmd`；macOS / Linux 在工程目录执行 `python3 server/main.py`。
2. 保持服务窗口打开。它会显示 `http://电脑局域网IP:8787`。让两台手机和电脑连接同一个 Wi-Fi；首次访问时，在系统弹出的防火墙设置中允许这项服务通过专用网络。
3. 手机可以直接用浏览器打开服务地址；也可以按「开发」一节的安卓步骤自建 APK。原生壳在首页右上角连接图标里填写**同一个电脑服务地址**，点击「测试并保存连接」。不能在手机里填写 `localhost` 或 `127.0.0.1`，它们表示手机自己。
4. 第一人点「发起饭局」，输入昵称后创建；第二人点「加入饭局」，输入 6 位饭局码。第一人等朋友到齐后点击「人齐了，开始选餐」。
5. 各自左右滑动，或使用「下次吧」「就想吃」按钮。双方选完后自动展示共同结果。只有双方都点击「再选一次」，才会进入下一轮。

也可直接让两台手机用浏览器打开上面的电脑服务地址。邀请二维码与链接会打开这个浏览器版本。APK 与浏览器可以混合参与同一个饭局；它们各自持有独立的设备凭证。

如找不到电脑 IP，可在 Windows 执行 `ipconfig`，查找 Wi-Fi 的 IPv4 地址。若路由器启用了访客隔离、热点隔离，设备之间可能不能通信。也可以直接打开公开地址 **https://tonight-eats-c1xtkz8121y.qoder.zone**（Qoder Sites，public，无需安装、无需同一 Wi-Fi）：两台设备打开同一链接，一人发起、一人用房间码或链接加入即可。

## 已实现的范围

- 首页、推荐图鉴、设备本地收藏、餐饮详情。
- 免登录创建 / 加入双人房间、6 位房间码、二维码、原生分享 / 浏览器分享 / 复制链接。
- 可配置的预算、类型、区域与 6 / 12 / 24 张候选卡；少于上限时使用所有符合条件的餐饮。
- 左右滑卡、旋转、弹性回弹、飞出、按钮替代操作与安卓轻触反馈。
- 服务端权威状态；约 1.3 秒轮询同步；参与者选择隔离；两人都完成后才公开交集。
- 服务端只抽取一次的共同结果；庆祝动画；无交集处理；双方确认重开；主动结束。
- SQLite 持久化、重新打开 / 刷新恢复、断网提示、重复提交幂等、并发入房保护、24 小时有效期。
- 原生安卓壳、打包内置图片与前端资源、安卓返回键处理、外部地图入口。
- **食材合成增强**：14 种手动餐盘食材 + 50 道菜谱、当季灵感、菜谱分享深链、收藏「再做这道」；结果可关联已核实商家（`servesRecipeIds`），没有时降级为高德搜索。
- **AI 自然语言偏好（站长补贴、默认关闭）**：在食材页输入一句话，服务端严格解析为想吃/忌口/主食/口味，先预览、用户确认后才替换餐盘并调用既有本地合成；AI 不生成菜谱、不推荐商家、不写房间或社区。支持 16 个食材 ID（手动网格 14 个 + `rice`/`noodles`），仅需求文本发送给模型供应商，Key 只存在服务端 Secret。详见 [`docs/AI自然语言偏好.md`](docs/AI自然语言偏好.md)。
- **双人饭局主题**：首推菜可设为房间主题，双方在大厅/结果页看到「今晚主题」；主题不改变牌组筛选，也不包含食材或票面。
- **真实数据工作流**：`vendors.csv` + `campus.json` → 导入校验 → 目录同步；支持门店/校门摊位/食堂档口、营业时段、价格区间、坐标来源、照片授权与核实记录。本地后台「数据体检」可按缺口、校区和关键字筛选并导出 UTF-8 CSV；导出只读，不改数据。
- **安全批量补数（仅本地）**：在后台「商家数据」导出当前筛选清单，用 Excel/WPS 补填价格、价格上限或营业时间，再「导入补数 CSV」。服务端先预览逐字段差异，确认后整批走原有 CSV 导入/同步门禁；空白保持原值，商家 ID 不可改，旧清单或非法值会整批拒绝。Sites 线上后台隐藏导入与写入入口。
- **诚实导航**：门店步行导航；摊位只到校门/地标并标注「位置以现场为准」；食堂只显示楼层/窗口；未核实记录不生成导航。
- 分类轨道支持鼠标拖拽、左右箭头、滚轮横移和键盘方向键；动态区域/类型筛选、营业状态、距校区中心距离、核实日期与照片来源展示；`feedbackUrl` 可配置信息纠错入口。
- **多校区切换**：`data/campuses.json` 配置多个学校（各自区域/类型/`catalogIds` 目录切片）；左上角学校选择器可切换，选择记在本地；双人房在创建时冻结所选学校的目录切片，邀请链接允许跨校加入。
- **真实夜市摊位**：小吃街共 32 家进入目录（东侧 17 摊 + 西侧 15 家），含实拍、授权与位置说明；目前均未录入坐标，导航保持关闭。
- **首页活动横幅**：`data/campaigns.json` 配置活动（标题/副标题/图/CTA/内链或外链/学校/时间窗/优先级/开关）；只读接口 `GET /api/campaigns?campus=<id>` 按学校与时间过滤、按优先级取最高一条；横幅可关闭并记忆。改配置即可换活动，无需改代码。
- **饭搭子社区（本地 MVP）**：新增 `/community` 信息流、帖子详情、商家/同学发布器、我的社区、社区公约与 `/admin/community` 管理台。支持商家优惠/新品/店铺日常、同学晒图/求推荐/给建议、评论与商家回复、建议状态、想吃/有用、关注、举报、分级审核、申诉与审计。商家不能删评；推荐流商家内容 ≤30%；优惠必须写清价格、原价、有效期、限量、用法，发布后改价需新建帖子。
- **社区共建（#3–#8、#10、#11）**：邮箱 OTP（本地开发模式显示验证码）、门店/摊位提交、1–3 张照片、+50 贡献积分、同校同名拒绝 / 500 米近似标记、后台口令登录、提交审核/撤销/合并、活动 CRUD、审计日志。本地路由：共建页 `/contribute`、原后台 `/admin`；饭搭子 feed 为 `/community`、管理台 `/admin/community`。Sites 静态页为 `/community.html` 与 `/admin.html`（生产没有无扩展名重写，请使用 `.html`）。
- **社区部署状态**：Python 本地与 Sites 云函数代码均已移植并上线；`/community.html`、`/admin.html` 200，`live.mjs` 20/20。`RESEND_API_KEY`、`RESEND_FROM`、`ADMIN_PASSCODE` 未配置时 OTP/后台返回 503；Sites Storage 签名直传已实现，仍需启用 Storage 与真机验收。配置清单见 `docs/社区生产配置清单.md`。

本版仍没有注册账号、广告、付费、AI 菜谱/商家推荐、众包、排行榜或三人房间；社区评论已支持。食材合成结果始终由本地规则引擎生成：手动合成不联网；只有主动使用「AI 自然语言偏好」并点击「解析需求」时，才把该句需求发送给服务端配置的模型供应商。解析失败或 AI 关闭不影响手动合成，原始输入不写入本机存储、数据库或日志。

## 饭搭子社区（本地）

本地服务启动后：

- `/community`：信息流（推荐 / 商家动态 / 同学说 / 关注）、帖子详情、发布器、我的社区、社区公约。
- `/admin/community`：审核队列、举报、商家认证、用户与处罚、申诉、审计。
- `/contribute`：原来的“一起补全真实店铺”共建页；`/admin` 是原共建后台。
- 设计稿与效果图：`docs/design/community-design.html`、`docs/design/shots/`；方案见 `docs/社区功能设计方案.md`。
- 本地实现截图：`docs/screenshots/community-feed.png`、`community-detail.png`、`community-composer.png`、`community-admin.png`。

演示账号（`DEV_OTP=1` 时用邮箱获取验证码即可登录）：

| 身份 | 邮箱 | 用途 |
| --- | --- | --- |
| 商家 | `demo-offer@demo.local` | 发优惠/新品/店铺日常，首帖进审核队列 |
| 商家 | `demo-new@demo.local` | 新品与待审优惠 |
| 商家 | `demo-canteen@demo.local` | 回复“出半份”建议、更新建议状态 |
| 同学 | `seed-jiao@demo.local` | 已发布的蒸饺晒图 |
| 同学 | `seed-ban@demo.local` | 已发布的半份建议 |

管理台口令由 `ADMIN_PASSCODE` 指定（未设置时启动打印临时口令）。社区数据在 `data/community.sqlite`，照片在 `data/uploads/`；均不入库。

已实现的管理边界：

- 商家认证后才能发优惠/新品；新商家前 3 条内容先审后发。
- 优惠字段不全不能提交；发布后改价需新建帖子；过期自动下架。
- 商家只能回复/举报，不能删除用户评论；不能给自家内容投票。
- 举报分级 P0–P3；P0/P1 先隐藏待审；驳回恢复，删除留申诉入口。
- 作者可对处理提交申诉；管理员用另一条记录复核；全部写审计。
- 管理员可对用户警告、禁言 7 天、封禁或解除限制；禁言/封禁会阻止发帖、评论、回复、投票和关注，封禁同时隐藏其已发布内容，解除后恢复；举报与申诉始终可用。
- 推荐流商家内容 ≤30%；不做付费排名；食品安全走私密举报通道。

本地 MVP 的边界：没有真实邮件/Storage 签名直传；Sites 云函数版社区尚未移植；评论暂不支持图片；优惠核销为“到店出示本帖”，没有一次性口令；未做真机拍照验收。

## 双人滑卡视觉与动效

v0.1.1 保留了按参考图恢复的大照片斜卡、照片叠卡、红灰贴纸、绿心红叉与双向提示，并增强跟手、回弹、飞出、后卡补位和匹配庆祝。效果、测试与真机验证边界见 `docs/滑卡视觉与动效.md`。仓库不提交旧版录屏或构建产物；需要时按本文「开发」「验证」两节自行构建。

## 食材合成（本地规则）

首页「食材合成」进入独立页面：点选或拖入食材、切换主食（随心 / 米饭 / 面条）、按「合成这盘看看」，立刻得到按贴合度排序的菜谱建议。

- **14 种餐盘食材 + 50 道手写菜谱**；核心食材齐了才算匹配，辅料只加分不设门槛，用不上的食材会扣分，所以两样食材也能得到结果，乱选则会掉序。
- 米饭 / 面条只作为「主食」出现在锁定控件里，不再混进餐盘食材，避免「选了面条却锁米饭」这种情况。
- 结果区给出首推大卡 + 两条备选，「换一批」翻看其余匹配；每道菜标出用到的食材、主食与口味标签，可收藏（存在本机 localStorage，页面底部「我收藏的菜」可回看和取消）。
- 结果可解释：主料与辅料用不同样式区分，用不上的食材会写明「没用上：土豆」，排序权重折叠在「排序依据」里。
- 页头「口味与忌口」：口味按菜谱标签筛选（不限 / 下饭 / 清淡 / 快手），忌口可多选全部食材并连带排除用到它的菜；勾选忌口时该食材会从餐盘取下。
- 结果下方「还能怎么调」：去掉没被任何命中菜用到的食材，或加一味并标明能多做几道。
- 没有匹配时不说「没有结果」，而是提示「再加一味」：列出每样食材能解锁几道菜、分别是哪道，点一下就补上并重新合成。
- 「随机来点」重抽 3 样替换餐盘；「试试这样搭」与「当季灵感」给出组合，点一下直接出结果。空盘时「合成这盘看看」与「清空」都是禁用态。
- 收藏可「再做这道」：一键把该菜食材放回餐盘并重新合成；分享按钮优先调用系统分享，否则复制 `?recipe=<id>` 深链，打开即合成同一道菜。
- 结果卡会检查已核实商家的 `servesRecipeIds`：有则显示「附近能吃到」与步行导航；没有则明确降级为「去高德搜索附近这道菜」。
- 首推菜可「用这道菜开双人饭局」：主题随房间同步给双方，牌组仍是符合筛选的商家，不把本地菜谱塞进投票。
- 餐盘、主食、口味与忌口存在本机，返回首页再进来仍在；结果不缓存，需要重新合成。
- 动效沿用滑卡那套手感：食材从按钮飞进餐盘，合成时餐盘先聚拢，结果按首推→备选依次入场，收藏时心形回弹。`prefers-reduced-motion` 下全部取消，功能不变（`docs/食材合成动效.md`）。
- 手动合成全部在浏览器本地完成：不联网、不上传食材、不创建饭局，也不会改动双人牌组。只有明确点击「用这道菜开双人饭局」时才走既有建房接口。规则、数据与排序都在 `src/features/ingredients/`（`docs/食材合成.md`）。

## AI 自然语言偏好（可选）

入口在食材页，默认关闭。用户输入 1–200 字需求后，服务端只把规范化文本和固定字段约束发送给 OpenAI 兼容 Provider；返回内容经严格枚举/Schema 校验后显示预览。用户点击「应用到此餐盘」后，前端替换餐盘并调用一次原有 `composeDishes()`，菜谱仍由本地规则生成。取消、编辑文本或解析失败都不会改动当前餐盘。

- 支持 16 个食材 ID、忌口、`any | rice | noodles` 主食与 `any | filling | light | quick` 口味；预算、烹饪时长和未知食材只显示「暂不支持」，不会扩展筛选条件。
- 隐私：不发送邮箱、GPS、设备凭证、商家目录、房间或社区数据；不保存原始输入、模型原文或 Provider 响应。数据库只存设备/请求哈希、请求 ID、校验后的偏好、安全错误码，以及配额计数、日期和时间戳。
- 费用与开关：站长补贴，用户无需 Key。`AI_ENABLED` 仅当值为 `1` 时开启；异常时设为 `0` 即可停止新请求，无需回滚前端。
- 服务端环境变量：`AI_ENABLED`、`AI_API_KEY`、`AI_BASE_URL`、`AI_MODEL`、`AI_DAILY_LIMIT`、`AI_GLOBAL_DAILY_LIMIT`、`AI_IP_PER_MINUTE`、`AI_TIMEOUT_MS`、`AI_MAX_TOKENS`。默认限额为 10 次/设备/日、1000 次/全站/日、5 次/IP/分钟、8000 ms、300 tokens。
- `AI_API_KEY` 及所有 Secret 值必须由用户在 Sites Settings 中亲自输入；不得写入聊天、README、文档、日志、前端或数据库。非 loopback Base URL 只允许 HTTPS；Sites 和 Python 实现均允许显式 loopback HTTP，生产部署仍应使用 HTTPS。

完整用户流程、接口、错误码、幂等/退款、迁移、清理、live smoke 与故障排查见 [`docs/AI自然语言偏好.md`](docs/AI自然语言偏好.md)。真实 Provider 和生产上线检查尚未执行。

## 关于真实资料与导航

当前目录共 **56 条**：24 条虚构示例（开发/测试用）+ 32 家真实夜市商家（东侧 17 摊、西侧 15 家）。示例记录的名称、价格、楼层与窗口仅用于演示，图片为氛围配图；真实商家有实拍、授权与位置说明，但**均未录入坐标**，导航保持关闭；未公示价格的商家显示「价格待核实」，不编造数字。

示例记录的结果按钮是「查看店铺与位置说明」。只有 `demo: false`、`verification.status: "verified"`、有核实来源与时间，并提供有效地址或 GCJ-02 坐标后，详情与结果页才会出现导航。导航跳转高德步行路线 / 搜索；摊位只到校门或地标，并显示「位置以现场为准」；食堂档口只显示楼层/窗口。WGS-84 坐标不会直接冒充 GCJ-02 坐标。

### 真实数据工作流

人工编辑 `data/vendors.csv`，不要直接改 `data/restaurants.json`：

```bash
npm run data:check     # 校验 CSV、图片、campus 与生成的目录
npm run data:import    # CSV → data/restaurants.json（失败不落盘）
npm run build          # 同步 public/catalog.json、public/campuses.json、public/campaigns.json 与 Sites 模块
```

本地后台还支持安全批量补数：启动本机 Python 服务并打开 `/admin.html`，进入「商家数据 → 数据体检」，先「导出当前清单」，在 Excel/WPS 中只填写价格、价格上限或营业时间，再「导入补数 CSV」。不要修改或删除「商家ID」和「补数基线」列；空白保持原值。导入后先核对服务端预览的逐字段差异，再点「确认应用」。一次最多 500 家，旧清单、重复/未知 ID 或非法值会整批拒绝；该入口只在本地 Python 后台可用。

- `data/campuses.json` 配置多所学校；每校的 `catalogIds` 决定该校区可选的餐饮切片（不写则回退到全部示例数据）。
- `data/campaigns.json` 配置首页活动：`linkType` 为 `internal`（`ingredients`/`create-room`/`join-room`/`catalog`）或 `external`；`campusId` 为空表示全校区可见。
- `data/campus.json` 配置校区名称/城市/中心点/边界/区域/类型/反馈入口；中心与边界为空时距离隐藏、校验只警告。
- 商家类型支持 `shop` 门店、`stall` 校门摊位、`canteen` 食堂档口；摊位必须使用 `gate`/`landmark` 精度与位置说明。
- 营业时间支持午/晚双段与跨午夜；未知就留空，页面显示「待核实」，不编造。
- 真实照片必须有 `photo_credit`、`photo_license`、`photo_taken_at`；禁止用高德 POI 图或图库图冒充实拍。
- 已创建的饭局冻结完整餐饮快照，后台改数据不会悄悄改变用户已看过的卡片。

完整字段、CSV 列、校验规则与导航矩阵见 `docs/数据与接口.md`；现场采集步骤与授权话术见 `docs/真实数据采集.md`；素材许可见 `docs/素材来源.md`。

## 开发

使用 Node.js 22、Python 3.10+。前端为 React 19 + TypeScript + Vite，交互为 Motion，安卓由 Capacitor 7 封装。服务端只使用 Python 标准库与 SQLite，**无需 pip 安装依赖**。

```bash
npm ci
npm run data:check
DEV_OTP=1 python3 server/main.py
```

Windows 可直接双击 `启动选餐服务.cmd`（自动开启本地开发 OTP）；手动运行时用 `DEV_OTP=1 python server/main.py`，否则默认关闭开发验证码。`npm test` 会自动探测 `python` / `py` / `python3`。

另开终端：

```bash
npm run dev
```

开发前端端口 5173 自动代理 `/api` 到 8787。访问构建版本时：

```bash
npm run build
python3 server/main.py --host 0.0.0.0 --port 8787
```

数据库默认在 `data/rooms.sqlite`。请保留它以便恢复饭局；不要将体验者的数据库、浏览器设备凭证或 `node_modules` 提交到版本库。服务重启仍会保留未过期饭局。过期房间在启动时清理。

安卓构建需要 Java 21、Android SDK 35 与 Build Tools，工程已含 Gradle Wrapper：

```bash
npm run android:sync
cd android
./gradlew assembleDebug
```

Windows 最后一行使用 `gradlew.bat assembleDebug`。构建出的是 debug APK，不包含应用商店发布签名；仓库不提交 APK 产物。

## 验证

```bash
npm test               # 86 项 Python 服务端/HTTP/社区/工作台测试（含 AI 39 项、饭搭子社区 10 项），自动选择 Python
npm run test:ai        # 24 项共享 TS 契约测试
npm run test:ai:sites  # 79 项 Sites Provider + service 测试
npm run test:data      # 11 项 CSV/导入/校区校验测试
npm run test:workbench # 6 项工作台补数/整批校验/回滚测试
npm run test:sites     # 29 项 Sites 路由/本地等价性测试（含 AI）
node --test sites/functions/app/feed.test.mjs  # 9 项 Sites feed 后端测试
npm run data:check     # CSV、图片、campus、生成目录
npm run build
```

浏览器测试由 Playwright 自动启动夹具服务（`tests/fixtures/` + 临时 SQLite），不需要手工维持 8787；先构建一次：

```bash
npx playwright install chromium
npm run build
npm run test:e2e          # 102 项（101 通过 + 1 个 Sites-only 跳过；含 AI/社区/饭搭子）
npm run test:ai           # 仅共享契约，不调用真实 Provider
npx playwright test tests/ai-preferences.spec.ts  # AI 页面流程 19 项
npm run test:ingredients  # 食材合成回归 35 项（引擎 + 页面）
```

Sites 云函数后端的本地等价性验证（不需要云端资源）：

```bash
npm run test:sites
npm run build
E2E_BACKEND=sites npx playwright test   # 86 通过 / 16 跳过（社区/饭搭子 6 项 + 后台本地专属 10 项）
```

若要验证生产前缀，先 `VITE_BACKEND=sites npm run build` 再跑同一套测试；公网接口与并发/隐私用 `SITE_URL=... node sites/verify/live.mjs`，社区生产就绪检查用 `SITE_URL=... npm run verify:community`（默认不发信、不写数据）。配置与人工双机闭环见 `docs/社区生产配置清单.md`。

测试使用两个独立浏览器上下文，让两边各自操作真实按钮；没有「模拟对方选择」的产品功能。86 项 Python 测试覆盖并发加入、社区 OTP/审核/积分、饭搭子帖子/评论/建议/举报/申诉/关注、真实交集、无交集、隐私、幂等、过期、重启恢复、历史轮次隔离、房间主题、本地工作台补数与 39 项 AI 契约/服务/HTTP 测试。浏览器回归 102 项：101 通过 + 1 个 Sites-only 用例跳过；覆盖双人闭环、食材引擎与页面流程、营业时间/导航、多校区/活动、社区共建、饭搭子、后台导出/补数、20 项 AI 流程，以及导航/壳宽 2 项一致性。Sites shim 86 通过 / 16 跳过（社区/饭搭子 6 项 + 后台本地专属 10 项）。

完整验证边界与未验收项见 `docs/验收记录.md`。仓库的 Verify 工作流会执行数据校验、服务端测试、数据测试和前端构建；Build Android APK 工作流可以手动触发生成 APK。

## Qoder Sites 云函数后端（比赛部署路径）

比赛要求公开部署优先走 Qoder Sites。Sites 的函数后端是 Deno Edge Function + 托管 PostgreSQL，不能原样运行 Python/SQLite 服务，因此后端在 `sites/functions/app/` 平移实现：路由与错误码与 `server/main.py` 一致，前端仅通过 `VITE_BACKEND=sites` 把 `/api` 前缀改为 `/functions/v1/app/api`。

- 并发不变量用「唯一约束 + 单行条件写（CAS）」复刻：建房预创建双座、加入对空座做 CAS、结果 `WHERE result IS NULL` 只写一次、以 choices 行数为权威计数做顺序锁。
- 不删除 Python 参考后端：本地开发与现有测试继续走 `server/main.py`。
- 人工真源是 `data/vendors.csv` + `data/campus.json` + `data/campuses.json` + `data/campaigns.json`；导入生成 `data/restaurants.json`，构建时同步到 `public/catalog.json`、`public/campus.json`、`public/campuses.json`、`public/campaigns.json` 与 Sites 的 `catalog.mjs` / `campuses.mjs` / `campaigns.mjs`。
- 已有库需要按顺序应用 `sites/functions/app/migrations/2026-11-17-room-theme.sql`、`2026-11-18-community.sql`、`2026-11-28-ai-preferences.sql`、`2026-11-30-community-feed.sql` 与 `2026-11-30-community-feed-indexes.sql`，新库直接使用 `schema.sql`；`catalog.mjs`、AI 或 feed 模块变更后必须重新打包函数。AI 生产迁移、Secrets 与真实 smoke 已完成。
- 部署步骤、AI 开关/消费上限/live smoke、部署后必须执行的并发/隐私验证、已知风险与回退方案见 `docs/部署-Sites.md`；AI 用户与运维契约见 `docs/AI自然语言偏好.md`。
- **已上线（2026-11-17）**：公开地址 https://tonight-eats-c1xtkz8121y.qoder.zone ，访问模式 public。真实站点上用 HTTP 验收通过：创建/加入/发牌、对方票面不可见、第三人满房、乱序拒绝、真实交集与单次抽取、双方同结果、同票幂等与改票拒绝、双方重开、旧轮次拒绝、匿名直连数据库被拒，以及并发抢座与并发最后一票单结果（18 + 6 项，见 `sites/verify/live.mjs`；本轮另加 2 项房间主题检查，部署新版本后一并跑）。
- 网页版隐藏「连接设置 / 选餐服务地址」入口（安卓壳保留）；加入只靠二维码、邀请链接或 6 位房间码，打开邀请链接会自动弹出加入面板并预填房号。
- 边界：Sites 网关对无头浏览器返回 `BOT_DETECTED`，因此公网 UI 由本地浏览器回归（含 AI 19 项）与公网产物前缀核验共同覆盖，未做公网无头浏览器自动化；建议人工在手机浏览器点一遍闭环。
- **2026-11-25 复核**：公网 health 56 条，`/community.html`、`/admin.html` 200，`live.mjs` 20/20；社区 OTP/后台仍待 `RESEND_*` 与 `ADMIN_PASSCODE` Secrets，Storage 与真机拍照待验收（#4/#6/#11）。
- **2026-11-30 最新版**：feed 后端、两批迁移和静态 hash 路由已发布；公网 `/community.html`、`/contribute.html`、`/admin-community.html` 与 feed/rules 接口 200。AI 真实 Provider 并发与同 ID 重试已验证。社区登录/后台仍待上述 Secrets；生产 feed 当前为空，不写入 demo 数据。

## 工程结构

```text
src/                  React 页面、滑卡、状态恢复与样式
  App.tsx             首页 / 等待 / 滑卡 / 结果与弹层
  features/ingredients/  食材合成：compose.ts 本地规则引擎、recipes.ts 14 手动食材/50 菜谱
    ai-contract.ts / AiPreferenceComposer.tsx / ai-client.ts  AI 偏好契约与确认式交互
  features/places/    营业时间、距离、导航诚实矩阵、动态筛选 facets
  features/catalog/   商家类型/营业状态/核实/照片来源徽标
  api.ts              设备凭证、请求与服务地址
  types.ts            餐饮、校区、筛选、房间与主题类型
server/
  core.py             SQLite 事务、房间状态机、独立投票、交集与主题
  ai.py               AI 偏好 Python 等价实现：Provider、额度、幂等、缓存与清理
  main.py             HTTP API、目录/校区内存路由与静态资源
  tests/              服务端、AI 与 HTTP 集成测试
sites/functions/app/  Sites 云函数后端：index.ts、routes.mjs、schema.sql、catalog/campuses/campaigns、本地 shim
  ai-contract.mjs / ai-provider.mjs / ai-service.mjs  AI 契约、Provider、额度/幂等
  migrations/         已有库增量迁移（房间主题、社区、AI 偏好）
data/vendors.csv      人工编辑的商家主数据（真实数据入口）
data/campus.json      默认校区 id/名称/城市/中心/边界/区域/类型/反馈入口
data/campuses.json    多校区列表与各校 catalogIds
data/campaigns.json   首页活动：时间窗/校区/优先级/内链动作
data/restaurants.json 导入校验后生成的目录（不要手改）
data/community.sqlite  本地社区：用户/OTP/提交/照片/积分/活动/审计（不入库）
data/uploads/          本地社区照片（不入库）
public/               本地图片、表情矢量与生成的 catalog/campus/campuses/campaigns 副本
scripts/              CSV 导入、schema 校验、目录同步、测试服务
tests/                浏览器测试、夹具与双客户端场景
android/              可继续在 Android Studio 中开发的安卓工程
docs/                 数据契约、采集 SOP、接口、素材与验证说明
```

`dist/`、`sites/build/`、APK、SQLite 数据库与体验者凭证均不入库；需要时按「开发」「验证」自行生成。

设计始终围绕「两个人用各自的真实选择，找到都愿意吃的一家」；未来功能可以在这个闭环稳定后逐步添加。
