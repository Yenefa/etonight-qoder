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

交付目录中的 APK 可以直接安装到安卓手机。**两台手机需要连接同一个选餐服务**，只有安装 APK 不会自动获得云端服务。

1. 解压完整工程。Windows 电脑安装 Python 3.10 或以上版本后，双击 `启动选餐服务.cmd`；macOS / Linux 在工程目录执行 `python3 server/main.py`。
2. 保持服务窗口打开。它会显示 `http://电脑局域网IP:8787`。让两台手机和电脑连接同一个 Wi-Fi；首次访问时，在系统弹出的防火墙设置中允许这项服务通过专用网络。
3. 两台安卓手机安装 APK，点首页右上角连接图标，将**同一个电脑服务地址**填进去，点击「测试并保存连接」。不能在手机里填写 `localhost` 或 `127.0.0.1`，它们表示手机自己。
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

本版没有注册账号、广告、付费、AI 推荐、评论、众包、排行榜或三人房间。食材合成是本地规则引擎，不调用 AI、不联网、不写入任何服务端数据。

## 双人滑卡视觉与动效更新

v0.1.1 已按第一版参考图恢复大照片斜卡、真实照片叠卡、红灰贴纸、绿心红叉与双向提示，增强跟手、回弹、飞出、后卡补位和匹配庆祝。效果、测试与真机验证边界见 `docs/滑卡视觉与动效.md`；[下载新版与实际录屏](https://github.com/Yenefa/tonight-eats-campus/releases/tag/v0.1.1-demo)。

## 食材合成（本地规则）

首页「食材合成」进入独立页面：点选或拖入食材、切换主食（随心 / 米饭 / 面条）、按「合成这盘看看」，立刻得到按贴合度排序的菜谱建议。

- 6 种餐盘食材 + 22 道手写菜谱规则；核心食材齐了才算匹配，辅料只加分不设门槛，用不上的食材会扣分，所以两样食材也能得到结果，乱选则会掉序。
- 米饭 / 面条只作为「主食」出现在锁定控件里，不再混进餐盘食材，避免「选了面条却锁米饭」这种情况。
- 结果区给出首推大卡 + 两条备选，「换一批」翻看其余匹配；每道菜标出用到的食材、主食与口味标签，可收藏（存在本机 localStorage，页面底部「我收藏的菜」可回看和取消）。
- 结果可解释：主料与辅料用不同样式区分，用不上的食材会写明「没用上：土豆」，排序权重折叠在「排序依据」里。
- 页头「口味与忌口」：口味按菜谱标签筛选（不限 / 下饭 / 清淡 / 快手），忌口可多选 6 种食材并连带排除用到它的菜；勾选忌口时该食材会从餐盘取下。
- 结果下方「还能怎么调」：去掉没被任何命中菜用到的食材，或加一味并标明能多做几道。
- 没有匹配时不说「没有结果」，而是提示「再加一味」：列出每样食材能解锁几道菜、分别是哪道，点一下就补上并重新合成。
- 「随机来点」重抽 3 样替换餐盘；「试试这样搭」三个组合横排，点一下直接出结果。空盘时「合成这盘看看」与「清空」都是禁用态。
- 餐盘、主食、口味与忌口存在本机，返回首页再进来仍在；结果不缓存，需要重新合成。
- 动效沿用滑卡那套手感：食材从按钮飞进餐盘，合成时餐盘先聚拢，结果按首推→备选依次入场，收藏时心形回弹。`prefers-reduced-motion` 下全部取消，功能不变（`docs/食材合成动效.md`）。
- 全部在浏览器本地完成：不联网、不上传食材、不创建饭局，也不会改动双人牌组。规则、数据与排序都在 `src/features/ingredients/`，未来接入服务端推荐时沿用同一份契约（`docs/食材合成.md`）。

## 关于真实资料与导航

当前 `data/restaurants.json` 中 **24 条全部是虚构的示例餐饮**。名称、价格、示例楼层与窗口用于交互演示；菜品图片是氛围配图，不是商家实拍。真实地址、距离、经纬度为 `null`，页面不会生成虚构地图位置。

因此示例记录的结果按钮是「查看店铺与位置说明」。当记录改为 `demo: false`、`verification.status: "verified"`，并提供核实来源和时间，以及有效的地址或 GCJ-02 坐标后，详情与结果页会出现「打开地图导航」。导航跳转高德地图网页 / 客户端。只有地址时使用地图搜索，不会伪造精确路径。WGS-84 坐标不会直接冒充 GCJ-02 坐标。

修改餐饮库的步骤：

1. 修改 `data/restaurants.json`，每条记录使用稳定且唯一的 `id`。照片放到 `public/images/`，填入对应路径。
2. 只改服务端餐饮资料时重启服务。已连接客户端会从 `/api/restaurants` 获取当前资料，新房间使用新资料。
3. 执行 `npm run build` 可以更新浏览器离线初始目录；若要将资料内置到 APK，再执行 `npm run android:sync` 并重新打包。
4. 已经创建的饭局冻结完整餐饮快照，不会因后台修改而悄悄改变用户已看过的卡片。

字段说明见 `docs/数据与接口.md`，资料来源与插画提示词见 `docs/素材来源.md`。

## 开发

使用 Node.js 22、Python 3.10+。前端为 React 19 + TypeScript + Vite，交互为 Motion，安卓由 Capacitor 7 封装。服务端只使用 Python 标准库与 SQLite，**无需 pip 安装依赖**。

```bash
npm ci
python3 server/main.py
```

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

Windows 最后一行使用 `gradlew.bat assembleDebug`。本次交付的是供体验安装的 debug APK，不包含应用商店发布签名。

## 验证

Windows 上没有 `python3` 命令时，把下面的 `python3` 换成 `python`（Python 3.10+）。

```bash
python3 -m unittest discover -s server/tests -v
npm run build
```

完整浏览器交互测试先启动配套服务，再执行：

```bash
npx playwright install chromium
npm run test:e2e          # 全部 34 项
npm run test:ingredients  # 只跑食材合成：17 项引擎规则 + 12 项页面流程
```

Sites 云函数后端的本地等价性验证（不需要云端资源）：

```bash
npm run test:sites        # V1–V12 后端无关验收向量，12/12
VITE_BACKEND=sites npm run build
npm run serve:sites       # 内存库 + Sites 路由，监听 8787
E2E_BACKEND=sites npx playwright test   # 34/34
```

测试使用两个独立浏览器上下文，让两边各自操作真实按钮；没有「模拟对方选择」的产品功能。19 项服务端测试覆盖并发加入、真实交集、无交集、隐私、幂等、过期、重启恢复和历史轮次隔离。34 项浏览器测试包括：5 组双人闭环（刷新恢复、重开确认、手势、第三人拒绝、收藏、离线错误、防连点、减少动态效果、四种宽度），17 项食材合成引擎规则（数据完整性、排序与扣分、主食过滤、口味与忌口过滤、建议、随机、去重），12 项食材合成页面流程（真实出菜、主食切换与重复点击、空盘禁用与空态解锁、口味忌口筛选、餐盘记忆、收藏持久化与回看、拖拽装盘、未用食材说明、入盘飞行、减少动态效果、随机重抽、键盘焦点与无横向溢出）。同一批 34 项浏览器测试对 Python 后端与 Sites 云函数后端（本地内存库 shim）逐项通过。

完整验证边界与未验收项见 `docs/验收记录.md`。仓库的 Verify 工作流会执行服务端测试和前端构建；Build Android APK 工作流可以手动触发生成 APK。

## Qoder Sites 云函数后端（比赛部署路径）

比赛要求公开部署优先走 Qoder Sites。Sites 的函数后端是 Deno Edge Function + 托管 PostgreSQL，不能原样运行 Python/SQLite 服务，因此后端在 `sites/functions/app/` 平移实现：路由与错误码与 `server/main.py` 一致，前端仅通过 `VITE_BACKEND=sites` 把 `/api` 前缀改为 `/functions/v1/app/api`。

- 并发不变量用「唯一约束 + 单行条件写（CAS）」复刻：建房预创建双座、加入对空座做 CAS、结果 `WHERE result IS NULL` 只写一次、以 choices 行数为权威计数做顺序锁。
- 不删除 Python 参考后端：本地开发与现有测试继续走 `server/main.py`。
- 目录唯一真源仍是 `data/restaurants.json`；构建时同步到 `public/catalog.json` 与 `sites/functions/app/catalog.mjs`。
- 部署步骤、部署后必须执行的并发/隐私验证、已知风险与回退方案见 `docs/部署-Sites.md`。
- **已上线（2026-11-17）**：公开地址 https://tonight-eats-c1xtkz8121y.qoder.zone ，访问模式 public。真实站点上用 HTTP 验收通过：创建/加入/发牌、对方票面不可见、第三人满房、乱序拒绝、真实交集与单次抽取、双方同结果、同票幂等与改票拒绝、双方重开、旧轮次拒绝、匿名直连数据库被拒，以及并发抢座与并发最后一票单结果（18 + 6 项，见 `sites/verify/live.mjs`）。
- 网页版隐藏「连接设置 / 选餐服务地址」入口（安卓壳保留）；加入只靠二维码、邀请链接或 6 位房间码，打开邀请链接会自动弹出加入面板并预填房号。
- 边界：Sites 网关对无头浏览器返回 `BOT_DETECTED`，因此公网 UI 由本地 34/34 浏览器测试 + 公网产物前缀核验共同覆盖，未做公网无头浏览器自动化；建议人工在手机浏览器点一遍闭环。

## 工程结构

```text
src/                  React 页面、滑卡、状态恢复与样式
  App.tsx             首页 / 等待 / 滑卡 / 结果与弹层
  features/ingredients/  食材合成：compose.ts 本地规则引擎、recipes.ts 菜谱数据
  api.ts              设备凭证、请求、服务地址与导航校验
  types.ts            餐饮、筛选、房间类型
server/
  core.py             SQLite 事务、房间状态机、独立投票与交集
  main.py             HTTP API 与生产构建静态资源服务
  tests/              服务端及 HTTP 集成测试
sites/functions/app/  Sites 云函数后端：index.ts、routes.mjs、schema.sql、catalog.mjs、本地 shim
data/restaurants.json  唯一可编辑的餐饮源数据
public/               本地图片、图标与字体无关的表情矢量
scripts/              构建时的数据同步校验
tests/                双客户端浏览器测试
android/              可继续在 Android Studio 中开发的安卓工程
dist/                 已构建界面，可直接由 Python 服务提供
docs/                 数据契约、接口、素材与验证说明
```

设计始终围绕「两个人用各自的真实选择，找到都愿意吃的一家」；未来功能可以在这个闭环稳定后逐步添加。
