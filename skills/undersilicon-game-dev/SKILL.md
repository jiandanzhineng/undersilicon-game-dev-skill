---
name: undersilicon-game-dev
description: 开发、测试和打包硅基之下（UnderSilicon）游戏。用于新建 DeviceAPI 页面或 HostRuntime 托管玩法、修改独立游戏仓库、PC 打开游戏文件夹、虚拟设备调试、安卓扫码试玩、重载新版、lab:smoke 截图回归、编写 TESTING.md 和准备投稿 ZIP。
license: MIT
---

# 硅基之下（UnderSilicon）互动硬件游戏开发指南

先确定用户要新建、调试还是发布。**调试现有目录直接读 [本地开发与手机试玩](references/local-game-lab.md)**，不生成脚手架、不改版本、不复制进客户端、不替用户投稿。

- 社区项目放在用户指定的独立目录。平台项目以 `jiandanzhineng/undersilicon-games` 的 `games/<id>/` 为源，别改 PC 或手机的历史内置副本。
- 仅有安装版：PC「游戏库 → 本地开发 → 打开文件夹」，安卓「手机试玩」配对。改文件后两端各点「重载新版」。[带图教程和可下载示例](https://docs.undersilicon.cn/docs/developer/local-game-lab/)。
- 有桌面开发环境：优先 `npm run lab:smoke` 跑当前目录并查看截图。仅有 Node.js 也能用 Skill 自带脚本生成、审计、打包；不能据此声称已跑过客户端。
- 下文 `scripts/`、`assets/` 相对本 Skill 目录，不是游戏目录。输出路径请用外部项目的绝对路径。只运行可信项目；审计和打包可能执行核心代码。默认仅模拟，未经明确许可不连接或驱动真实设备。

---

## 一、架构选型决策树

硅基之下支持两种玩法运行架构，立项第一步先确定模式：

```text
是否满足以下任一条件？
├─ 需要支持远程联机（主控端与被控端同屏同步状态）
├─ 需要后台/锁屏持续监控与安全停机（不受浏览器定时器节流影响）
├─ 需要纯逻辑确定性回归测试（注入 nowMs / random 毫秒级复现）
└─ 涉及电击、自动锁等强安全约束，需由宿主看门狗与限幅层兜底
        │
        ├── 是 ──► 选择【分离式（split / runtime: "host"）】
        │          结构：index.html + game-core.js + game.js + i18n.js + TESTING.md
        │          模板：assets/template-split/
        │
        └── 否 ──► 选择【页面式（page / 纯 DeviceAPI 自驱动）】
                   适用：轻量交互、纯本地趣味小游戏、强依赖浏览器 DOM/Canvas/语音节奏
                   结构：index.html + game.js + i18n.js + TESTING.md
                   模板：assets/template-page/
```

**关键差异速览**：

- **分离式（split）**：`manifest.runtime = "host"`、`manifest.events = "v2"`。状态机写在纯 JS `game-core.js` 中，由宿主后端按 80ms 与即时事件驱动，通过 `effects` 数组声明设备意图，通过 `GameRuntimeBridge` 向画面推送 `snapshot` / `patch`（同时可在无桥接时降级本地复用同一个 Core）。
- **页面式（page）**：缺省 `runtime`。页面引入 `/bridge-api/device-api-bridge.js`，经 `await DeviceAPI.ready` 后由页面自身的 `setInterval` / `rAF` 读写设备，安全停机由页面清理 + 宿主 `close` 兜底。

详细契约、HostRuntime `effects` 清单、确定性 8 条红线与 `DeviceAPI` 全量语义见 `references/split-vs-page.md`。

---

## 二、5 步闭环开发工作流

新建时按以下步骤推进，已有项目只做用户指定的阶段。

### 步骤 1：需求拆解与能力选型

1. 明确玩法闭环：开局准备 → 正常交互 → 达标/违规判定 → 冷却/恢复 → 结束安全复位。
2. 查阅 `references/capabilities-cheatsheet.md`，从平台注册的 **16 项标准能力** 中挑选逻辑设备角色（`devices[]`）：
   - **输出类（8 项）**：`shock`、`strength`、`vibration`、`suction`、`lock`、`motors`、`estim`、`pump`
   - **传感/输入类（7 项）**：`sphincterPressure`、`tiptoePressure`、`distance`、`buttonInput`、`weight`、`heartRate`、`attitude`
   - **辅助控制（1 项）**：`reporting`
3. 规划用户参数（`params[]`）：支持 `number` / `string` / `boolean` / `enum`，**严禁声明 `hidden: true`**；含电击或锁定能力的参数必须提供安全默认值与合理上限。
4. 确定架构模式（`split` 或 `page`）及 kebab-case 的游戏 ID（必须与目录名完全一致）。

### 步骤 2：脚手架生成起步骨架

运行脚手架脚本生成规范目录结构（自动替换模板中的 `{{GAME_ID}}`、`{{GAME_TITLE}}`、`{{GAME_TITLE_EN}}`、`{{CORE_CLASS_NAME}}`、`{{VERSION}}`）：

```bash
node scripts/scaffold_game.mjs --id <kebab-id> --title <名称> [--title-en <English>] --mode <split|page> --out <目标父目录>
```

示例：

```bash
node scripts/scaffold_game.mjs --id lab-counter --title "距离计数" --mode page --out "<外部项目绝对路径>/games"
```

### 步骤 3：实现核心逻辑、页面与 TESTING.md

1. **完善内联 manifest**（写在 `index.html` 的 `<script type="application/json" id="game-manifest">`）：
   - 必填：`id`（等于目录名）、`title`（显示名，不是 `name`）、`version`（合法 semver）、`devices`、`params`。
   - 国际化：在 `manifest.i18n.en` 中补齐 `title`、`description`、`devices`、`params`，并在 `i18n.js` 注册页面运行时文案。
   - 路径约束：静态资源仅使用相对路径或 `/bridge-api/`；确需外部请求必须在 `manifest.allowedOrigins` 显式声明。
2. **实现逻辑层与界面层**：
   - **split 模式**：
     - 在 `game-core.js` 实现构造函数（`new Core({ params, random })`）及 `start(nowMs)`、`step({ nowMs, events })`、`snapshot()`、`pause(nowMs)`、`resume(nowMs)`、`stop(nowMs, reason)`、`setParams(params)`、`action(name, payload, nowMs)`。
     - **严格遵守确定性 8 条红线**：不碰 DOM / `Date.now` / `setTimeout` / `Math.random` / 网络 / 文件 / 全局可变状态，所有数组有上限，输出只经 `effects`。
     - 正确处理 `events: "v2"` 的 `seed: true` 开局基线事件（按钮类只记基线不立即判违规），在 `stop()` 与自然结束时下发 `device.stop-all` 与必要解锁意图。
     - 在 `game.js` 优先通过 `window.GameRuntimeBridge` 订阅快照与派发动作，并保留 `DeviceAPI` 页面自驱动回退。
   - **page 模式**：
     - 必须引入 `<script src="/bridge-api/device-api-bridge.js"></script>`。
     - 所有设备调用前先 `await DeviceAPI.ready`；可选设备必须先检查 `DeviceAPI.device(role).isMapped()`。
     - 优先使用 `readValue` / `onValue` 与 `invoke`，而非依赖裸属性名；监听 `pagehide` / `beforeunload` 主动停机。
3. **同步编写 `TESTING.md`**：
   - 包含基本信息（ID 与版本必须与 manifest 一致）、5~10 条整体玩法原则（`P1`~`Pn`）、观察项、公共准备，以及独立可复现的测试场景（`T01`、`T02`…）。

### 步骤 4：先验证当前文件夹，再按需联调宿主

执行 L1 后，按 [本地开发指南](references/local-game-lab.md) 用当前文件夹验证启动、输入、停止和修改重载。页面模板用 `assets/lab/page.json`；托管模板用 `assets/lab/split.json`。自定义玩法按自己的角色、能力与预期日志改写场景，放在游戏目录之外。

以下 L2/L3 **只适用于自有隔离后端已能加载同一份待测游戏**的情况，详见 [测试协议](references/testing-protocol.md)。先核对来源及版本，不要让同 ID 的已安装旧包替本地改动通过验收。L2/L3 会启停游戏，不能在有真实设备或他人运行中的环境执行。

1. **L1 静态合约审计 + 纯逻辑单测（无需后端）**：
   - 执行 `lint_game.mjs --strict` 消灭所有 error 与 warning。
   - 对 `split` 游戏额外使用 `node --test` 直接驱动 `game-core.js`，验证临界阈值、防抖、冷却、暂停恢复、异常断连与结束复位。
2. **L2 虚拟设备无头回归（需运行控制面板后端 `127.0.0.1:5278`）**：
   - 编写场景 JSON 剧本，使用 `run_scenario.mjs` 自动创建虚拟设备、启动游戏、注入属性/消息/动作，并断言后端状态快照与虚拟设备下行命令的精准次数。
   - 失败时按 `[WARN][gameId][Txx]` 输出预期、实际与证据；全部通过后确认虚拟设备已自动清理。
3. **L3 浏览器 / Electron CDP 画面巡检与截图报告**：
   - 使用 `visual_debug.mjs` 驱动无头 Chrome/Edge 或附着 Electron CDP（默认 `http://127.0.0.1:9224`）执行完整剧本。
   - 自动校验非白屏、无未捕获 JS 异常、无 console error、DOM 关键文本匹配，并生成含相对路径 PNG 截图的 Markdown 验收报告。
   - **人工或 Agent 必须亲自查看每张截图**，确认排版无错位、数值与阶段标签清晰后再进入打包。

### 步骤 5：确定性打包与投稿发布

1. 仅准备发行时升级已发布版本，核对 `manifest.version`、核心版本、`TESTING.md` 和更新说明。调试时不用为每次保存升版。
2. 社区自包含目录用 `package_game.mjs`；独立游戏源码仓按仓库 `README.md` 用 `tools/pack.py` 生成跨端包。检查资源、权限、测试结果和版本。
3. 打包、上传、审核和正式上架是不同动作；逐项取得用户授权，见 [发行指南](references/release-and-sync.md)。

---

## 三、内置脚本 CLI 契约

以下 5 个脚本位于本 Skill 的 `scripts/` 目录，命令示例默认在 Skill 根目录执行（也可替换为脚本绝对路径）：

### 1. 脚手架生成（`scaffold_game.mjs`）

```bash
node scripts/scaffold_game.mjs --id <kebab-id> --title <名称> [--title-en <English>] --mode <split|page> --out <目标父目录>
```

- `--id`：必填，2–63 个字符的 kebab-case，将同时作为目录名与 `manifest.id`。
- `--title` / `--title-en`：中英文显示名。
- `--mode`：`split`（分离式 HostRuntime）或 `page`（页面式 DeviceAPI）。
- `--out`：目标父目录，产物写入 `<目标父目录>/<kebab-id>/`。

### 2. 静态合约与红线审计（`lint_game.mjs`）

```bash
node scripts/lint_game.mjs <gameDir> [--mode auto|split|page] [--json] [--strict]
```

- 自动检查内联 manifest、semver、目录名一致性、16 项能力合法性、禁止 `hidden:true`、`/bridge-api/` 桥接脚本、资源路径与 `allowedOrigins`、分离式 8 条确定性红线、Core 导出与 `snapshot()` 可序列化性、`i18n.en` 与 `TESTING.md` 一致性。
- `--json` 输出机器可读 JSON；`--strict` 将 warning 同样视为非零退出码。

### 3. 确定性离线包打包（`package_game.mjs`）

```bash
node scripts/package_game.mjs <gameDir> [--out <zipPath>]
```

- 默认先执行 `lint_game.mjs`，有 error 拒绝打包。
- 选游戏目录外的新 ZIP 路径，不覆盖旧包。排除点开头的文件和目录、`Thumbs.db`、`node_modules`，遇到疑似凭据文件或残留 ZIP 会拒绝打包。检查包内清单，不要仅依赖文件名过滤。ZIP 根目录直接为 `index.html`，输出文件数与 SHA256。

### 4. L2 虚拟设备无头剧本回归（`run_scenario.mjs`）

```bash
node scripts/run_scenario.mjs <scenario.json> [--base-url http://127.0.0.1:5278] [--report <mdPath>] [--json]
```

- 连接控制面板后端，自动创建虚拟设备、启动/复位游戏、执行 `wait` / `setProps` / `emit` / `action` / `setParams` / `clearCommands` / `assertState` / `assertCommands`，退出前在 `finally` 中强制停局并清理虚拟设备。
- 失败场景统一按 `[WARN][gameId][Txx]` 打印预期、实际与证据；全部通过返回退出码 `0`，有失败返回 `1`。

### 5. L3 画面自动化调试与截图报告（`visual_debug.mjs`）

```bash
node scripts/visual_debug.mjs <scenario.json> [--base-url http://127.0.0.1:5278] [--cdp <url>] [--out-dir <dir>] [--report <mdPath>] [--browser-path <exe>]
```

- 未传 `--cdp` 时自动探测本机 Chrome/Edge 以无头模式启动并清理；传入 `--cdp http://127.0.0.1:9224` 时直接附着 Electron 调试端口（退出时不关闭 Electron）。
- 额外执行 `assertDom` 与 `screenshot`，捕获 console error 与未捕获异常，生成内嵌相对路径 PNG（严禁 base64）的 Markdown 报告。

---

## 四、内联 manifest 关键字段速查

```json
{
  "id": "my-game",
  "title": "玩法名称",
  "version": "1.0.0",
  "description": "一句话说明玩法与安全提示",
  "runtime": "host",
  "core": "game-core.js",
  "events": "v2",
  "devices": [
    { "id": "sensor", "label": "传感器", "capabilities": ["heartRate"], "required": true, "maxDevices": 1 },
    { "id": "punish", "label": "电击设备", "capabilities": ["shock"], "required": false }
  ],
  "params": [
    { "key": "duration", "type": "number", "default": 10, "min": 1, "max": 120, "step": 1, "label": "时长", "unit": "分钟", "group": "core" }
  ],
  "permissions": [],
  "i18n": { "en": { "title": "My Game", "devices": { "sensor": "Sensor", "punish": "Shock" }, "params": { "duration": "Duration" } } }
}
```

- 页面式（page）省略 `runtime`、`core`、`events` 三项即可。
- `params[].required: false` 的参数会自动归入面板「高级配置」折叠区。
- `params[].visibleWhen: { "key": "...", "equals": true }` 可实现联动显示。

---

## 五、安全、质量红线与高频排障

### 必须守住的红线

- **绝对安全停机**：自然结束、手动停止、暂停、传感器断连或页面卸载时，必须立即停止电击、强度、电机、泵等持续输出，并在结束时安全解锁。
- **分离式确定性**：`game-core.js` 严禁读取系统时钟、直接生成随机数、访问网络/文件/DOM 或持有跨局全局状态。
- **禁止隐式参数与外部 CDN**：`params` 禁止 `hidden: true`；第三方前端库必须随包内置并用相对路径引用。
- **验收证据**：画面改动查看实际截图，记录输入、预期、实际、版本/摘要、报告目录及未测项。区分 PC、模拟器、真机、配对码与实扫。模拟 `OUT` 不是硬件回执。报告不含配对凭据。

### 高频排障速查

| 现象 | 常见根因 | 解决方式 |
| --- | --- | --- |
| `DeviceAPI.ready` 一直不 resolve | 复制了本地副本或从非面板后端加载 `device-api-bridge.js` | 必须使用 `/bridge-api/device-api-bridge.js`（外部浏览器调试临时用 `http://127.0.0.1:5278/bridge-api/device-api-bridge.js` 并开启开发者放行） |
| `split` 模式开局立刻误判违规 | 未忽略开局补发的 `seed: true` 按钮基线事件 | 对开关/按键类属性只在 `ev.seed !== true` 且值变化时判违规 |
| `lint_game.mjs` 报外部资源或根路径错误 | HTML/CSS/JS 中出现未声明 `https://` 或非 `/bridge-api/` 根路径 | 改为相对路径或将合法外部源加入 `manifest.allowedOrigins` |
| 打包后平台提示版本未更新 | 代码改动但未递增 `manifest.version` | 按 semver 升级版本号，并同步更新 `TESTING.md` 中的版本声明 |
| L2/L3 运行失败提示连接拒绝 | 控制面板后端未在 `127.0.0.1:5278` 启动 | 启动控制面板客户端（推荐 `npm run electron:debug`）或后端服务后再执行 |

---

## 六、渐进式参考文档导航（`references/`）

按当前阶段按需读取，无需一次全部载入上下文：

| 文档 | 何时读取 | 核心内容 |
| --- | --- | --- |
| `references/capabilities-cheatsheet.md` | 选定玩法设备与编写控制动作时 | 全部 16 项能力、动作参数、事件、支持设备类型映射与安全复位规则 |
| `references/split-vs-page.md` | 设计架构、写 `game-core.js` 或调用 `DeviceAPI` 时 | 选型对比、HostRuntime `effects` / `events: "v2"` / `seed: true`、确定性 8 条红线、`DeviceAPI` 全量语义 |
| `references/local-game-lab.md` | 本地文件夹调试、手机试玩或截图回归 | 预览、配对、重载、场景数组与边界 |
| `references/testing-protocol.md` | 编写 `TESTING.md` 或联调已装包 | 后端对象剧本、L1/L2/L3、Electron CDP |
| `references/release-and-sync.md` | 准备发布 | 社区 ZIP、独立源码仓打包、游戏站审核与双端验收 |
