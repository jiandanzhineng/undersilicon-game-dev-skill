# 分离式（HostRuntime）与页面式（DeviceAPI）架构契约

> **权威真源位置**：`control-panel` 仓库内 `docs/architecture/split-game-contract.md` 与 `play-registry/docs/device-api.html`。
> 本文件为自包含参考快照，涵盖架构选型、分离式 `game-core.js` 契约、8 条确定性红线及页面式 `DeviceAPI` 全量语义。

---

## 一、架构选型对比

| 维度 | 分离式（split / `runtime: "host"`） | 页面式（page / 缺省 `runtime`） |
| --- | --- | --- |
| 逻辑运行位置 | 设备所在端的宿主后端（Node / 移动端 HostGamePort） | 浏览器 / WebView 页面内自驱动 |
| 设备触发延迟 | 事件到达即时 `step`，触发→判断→输出同帧同步，不经网络 | 经本地 WebSocket Bridge，受页面后台定时器节流影响 |
| 远程联机同步 | 原生支持（两端订阅同一 `rev` 增量快照/patch 流） | 不支持双端状态权威同步 |
| 锁屏/后台运行 | 支持（宿主托管，不受标签页休眠影响） | 易受浏览器/移动端休眠节流 |
| 确定性单测 | 极佳（纯 JS 注入 `nowMs` 与 `random()`，毫秒级复现） | 需依赖浏览器环境或 mock 定时器 |
| 远程输出护栏 | 宿主自动叠加 `remoteOutputGuard` 限幅与锁存看门狗（电击 10s、电机 60s） | 仅靠页面逻辑 + 断连 180s 后宿主 `close` 兜底 |
| 适用场景 | 电击/锁定类强安全玩法、远控联机、后台监控、复杂状态机 | 轻量纯本地交互、强依赖 DOM/Canvas/语音驱动的小游戏 |

> 第三方代理游戏一律按页面式运行，不允许以分离式运行。

---

## 二、分离式游戏契约（`game-core.js`）

### 1. 包布局与 manifest 声明

```text
<game-id>/
  index.html       必需，内联 <script type="application/json" id="game-manifest">
  game-core.js     必需（可用 manifest.core 改名，必须落在包目录内，禁止路径穿越）
  game.js          必需（优先走 GameRuntimeBridge，可回退 DeviceAPI 复用同一 Core）
  i18n.js          推荐
  TESTING.md       必需
```

`manifest` 关键字段：

- `runtime: "host"`：声明由宿主后端托管运行。
- `core: "game-core.js"`：可选，默认 `game-core.js`。
- `events: "v2"`：推荐！接收通用设备属性、设备原始消息和开局 `seed: true` 基线事件（缺省为 legacy，仅收 `sensor` 气压事件）。
- `devices[]` / `params[]`：与页面式一致，其中 `devices[].id` 对应宿主 `deviceMap` 的角色名（role）；`params[]` 禁止 `hidden: true`。

### 2. 模块导出与生命周期方法

`game-core.js` 可导出构造函数本身、`{ createCore }`、`Core`、`GameCore` 或唯一一个 `*Core` 命名导出（同时在浏览器回退模式下可挂到 `globalThis.<CoreClassName>`）。

宿主通过 `new Ctor({ params, random })` 实例化，实例必须实现：

| 方法 | 说明 |
| --- | --- |
| `start(nowMs)` | 开始一局，返回 `result` |
| `step({ nowMs, events })` | 宿主每 80ms 调一次；设备事件到达时也会即时合并触发一次 `step` |
| `snapshot()` | 返回可 `JSON.stringify` 的纯对象快照（无函数、无循环引用、无 Map/Set） |
| `pause(nowMs)` / `resume(nowMs)` | 暂停（必须停电/停电机）与恢复（顺延倒计时锚点） |
| `stop(nowMs, reason)` | 结束本局并下发复位意图 |
| `setParams(params)` | 运行中改参（须宽容校验，不得抛未捕获异常） |
| `action(name, payload, nowMs)` | 响应画面按钮动作（如 `togglePause`、`skipWarmup`、`unlock` 等） |

标准返回结构 `result`：

```js
{
  ok: true,
  snapshot: this.snapshot(),
  effects: [],          // 本次 step 产生的设备意图数组（唯一输出通道）
  logs: [],             // [{ level, message, atMs }]，宿主截取下发
  nextWakeAtMs: 123456, // 下一次关键时刻（可为 null）
}
```

### 3. HostRuntime 设备意图（`effects`）清单

核心不得直接操作设备，只能通过 `effects` 声明意图：

| `effect.type` | 字段 | 作用 |
| --- | --- | --- |
| `device.set-strength` | `{ role, value }` | 设置强度（`0..255`） |
| `device.stop-strength` | `{ role }` | 停止强度输出 |
| `device.shock` | `{ role, voltage, durationMs? }` | 启动电击（宿主支持按 `durationMs` 定时停电，核心自身也应在 `nowMs` 到期时显式发 `device.shock-stop`） |
| `device.shock-stop` | `{ role }` | 立即停止电击 |
| `device.lock` | `{ role, open }` | `open: false` 加锁、`open: true` 解锁 |
| `device.set-report-delay` | `{ role, ms }` | 调整传感器上报间隔 |
| `device.stop-all` | `{}` | 结束/复位会话内全部已映射设备 |

> **远程会话限幅（`source: 'remote'`）**：每条意图额外经过 `remoteOutputGuard` 按设备类型/能力逐字段钳制（默认电压上限 20、功率 128、强度 50），未知意图或非法字段直接拒绝，停止意图永远放行；锁存输出自动挂看门狗（电击 10s、电机 60s）兜底停机。

### 4. `events: "v2"` 事件形状与 `seed: true` 语义

宿主仅转发 `deviceMap` 中已映射设备的事件，且属性仅在值真实变化时转发（去重周期性重报）：

| 事件类型 | 结构 | 说明 |
| --- | --- | --- |
| 属性变化 | `{ type: 'device-property', role, deviceId, name, value, oldValue }` | 任一属性变化；`name` 为底层属性名（如 `heart_rate`、`pressure`、`button0`），首帧 `oldValue` 为 `null` |
| 开局基线补发 | `{ type: 'device-property', role, deviceId, name, value, oldValue: null, seed: true }` | 开局时按设备当前属性补发一次。**重要**：按钮/开关类「按住即违规」属性遇到 `seed: true` 必须只记录基线，不得立即判违规；压力/心率等连续量按规则处理（心率需结合 `hr_status === 'ok'`） |
| 设备原始消息 | `{ type: 'device-event', role, deviceId, name, payload }` | 设备原始消息，`name` 取 `payload.action` 或 `payload.method` |
| 锁按键别名 | `{ type: 'action', name: 'lock-key', role, deviceId }` | `method === 'action' && action === 'key_clicked'` 的兼容别名 |

> 同一台物理设备映射到多个角色时，事件中的 `role` 只带先声明的那个；核心应优先按属性名 `name` 区分，不要依赖 `role` 区分同一台设备的不同用途。

### 5. 画面同步（SSE / MQTT patch 协议）

- 状态文档按 `rev` 单调递增推送，50ms 窗口合并（上限约 20 条/秒），无变化不发。
- 首帧或断档发 `{ type: 'snapshot', rev, state }`，增量发 `{ type: 'patch', rev, baseRev, ops }`（支持 `set` / `del` / `append` / `prepend`，op 超 500 条整份替换）。
- 页面通过 `<script src="/bridge-api/game-runtime-bridge.js"></script>` 使用 `window.GameRuntimeBridge`（SSE 优先、失败回落轮询）：
  - `hostBridge.onSnapshot((status, snapshot) => { ... })`
  - `hostBridge.sendAction(action, payload)`
  - `hostBridge.start()`

### 6. 确定性 8 条红线（上架审核硬要求）

1. **不碰浏览器全局**：禁止 `window`、`document`、DOM、Canvas、音频 API。
2. **不读系统时间、不起定时器**：禁止 `setTimeout`、`setInterval`、`Date.now()`、`new Date()`、`performance.now()`；**时间只能来自 `nowMs`**。
3. **不做 IO 与进程读写**：禁止 `fs`/`net`/`http`/`https`/`child_process`/`worker_threads`、环境变量、`process`、`global` 读写。
4. **禁止动态代码执行**：禁止 `eval`、`new Function`、`vm`、动态 `require`。
5. **随机只用注入源**：禁止 `Math.random()`，只能调用构造函数注入的 `random()`。
6. **禁止跨局可变全局状态**：同一版本模块会被宿主缓存复用，所有状态必须存放在实例内。
7. **内存必须有界**：采样、历史、日志数组必须设置硬上限（如日志 15 条、历史 120 点；宿主单次 `append` 上限 200 条）。
8. **输出只经 `effects`**：严禁直接 `require` 任何设备服务。

---

## 三、页面式游戏与 `DeviceAPI` 语义

页面式游戏通过 `<script src="/bridge-api/device-api-bridge.js"></script>` 引入 `window.DeviceAPI`（不要镜像复制该脚本，因为其 WebSocket 自动连回脚本加载来源的后端）。

### 1. 全局对象与设备代理方法

```js
await DeviceAPI.ready; // 所有设备交互前必须等待就绪

const dev = DeviceAPI.device('logicalId'); // logicalId 来自 manifest.devices[].id
```

| 方法 / 属性 | 语义 |
| --- | --- |
| `DeviceAPI.ready` | Promise，WebSocket 通道就绪后 resolve |
| `DeviceAPI.params` | 用户启动时配置的参数（未填则回落为 manifest 默认值） |
| `DeviceAPI.deviceMap` / `getDeviceMap()` | `{ logicalId: physicalId[] }`，**值恒为数组**，未映射时为 `[]` |
| `DeviceAPI.log(level, message, meta)` | 回传业务日志到宿主聚合 |
| `DeviceAPI.onSystemLog(cb)` / `offSystemLog(cb)` | 监听系统日志（如设备离线 `warn`） |
| `dev.isMapped()` | 布尔值，判断该逻辑角色是否已映射物理设备（可选设备使用前必检） |
| `dev.invoke(capability, action, params)` | **推荐下行入口**：经能力层校验并广播给该角色下全部物理设备 |
| `dev.readValue(capability)` | 异步读取解析后的能力当前值，**返回数组**（顺序同 `deviceMap`） |
| `dev.onValue(capability, cb)` / `offValue(...)` | 监听能力标量值变化，回调 `(value, oldValue, physicalId)`，值未变不重复触发 |
| `dev.on(capability, event, cb)` / `off(...)` | 监听能力事件，`cb(data)` 含 `data.props`、`data.changed`、`data.msg`、`data.physicalId` |
| `dev.writeProps(props)` / `sendMessage(msg)` | 低层直写属性/发原始消息（跳过能力层，仅调试或能力未覆盖时用） |
| `dev.read(prop)` / `onProperty(prop, cb)` / `onMessage(cb)` | 低层属性/消息接口（连续传感器优先用 `readValue` / `onValue`） |

### 2. 关键行为语义

- **多物理设备**：下行调用广播到该角色映射的全部物理设备；上行事件按 `physicalId` 逐台独立触发，不合并。
- **设备离线**：下行调用不抛异常，由宿主通过 `systemLog` 推送 `warn` 日志。
- **自驱动与安全清理**：宿主不提供 `loop()`，页面自行用 `setInterval` / `requestAnimationFrame` 驱动，并必须在游戏结束、`pagehide`、`beforeunload` 时停止所有定时器与输出设备。
