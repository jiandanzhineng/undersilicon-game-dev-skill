# 游戏测试协议与三层调试指南（Testing Protocol）

> **先确认测的是哪一份代码。** 独立目录、未投稿或同版本开发中，先走 [文件夹预览与手机试玩](local-game-lab.md)。`lab:smoke` 读取步骤数组，不读本页的后端对象剧本。后端按 ID / URL 加载已注册游戏，不会扫描你的工作目录。仅在专用、无实物设备且确认目标包一致的测试环境中执行 L2/L3。

> **权威真源位置**：`control-panel` 仓库内 `docs/guides/GAME_TESTING.md` 与 `docs/guides/ELECTRON_DEBUG.md`。
> 本文件为自包含参考快照，规范 `TESTING.md` 写法、自动化场景 JSON 剧本 Schema、`[WARN][gameId][Txx]` 报告格式以及 L1/L2/L3 调试与 Electron CDP `9224` 接入方法。

---

## 一、`TESTING.md` 编写规范

每个可发布游戏必须在游戏根目录提供 `TESTING.md`，且在修改玩法规则、阈值语义、设备输入/输出或版本号时同步更新。

### 必需结构（按顺序）

1. **基本信息**：
   - 游戏 ID（必须与 `index.html` manifest 的 `id` 一致）
   - 游戏版本（必须与 manifest 的 `version` 一致）
   - 所需设备（物理类型或逻辑能力角色）
   - 测试方式（虚拟设备、实机输出观察）
   - 时间允许误差（有定时行为时注明，例如 `正负 300ms`）
2. **整体玩法原则（`P1` ~ `Pn`，5~10 条）**：
   - 描述玩家与测试者可感知的规则（输入 → 状态变化 → 输出），不写内部函数名或变量名。
   - 覆盖开始、正常流程、违规/惩罚、冷却/恢复与结束安全复位。
3. **观察项**：
   - 列出可观察的游戏状态、传感器输入、设备输出（精确到逻辑角色、能力、动作与参数，如 `punish.shock.start({ voltage: 24 })`）及页面反馈。
4. **公共准备**：
   - 统一声明共用参数、设备映射与初始值；每个场景执行前应重置状态并清空设备命令记录，确保独立可复现。
5. **测试场景（`T01`、`T02`…）**：
   - 每个场景只验证一个清晰状态变化或边界，必须包含 6 个字段：
     - **验证原则**：引用的 `P1`、`P2`…
     - **当前状态**：状态名 + 关键输入值 + 计时 + 已有输出
     - **输入变化**：具体数值、持续时间与操作顺序
     - **预期状态**：变化后状态（或明确保持不变）
     - **预期输出**：页面反馈与设备命令动作/参数/次数（无输出也要明写）
     - **违规条件**：应触发 WARN 的偏差（尤其关注错发、漏发、重复输出）

### 统一结果与 `[WARN]` 格式

所有预期满足记为 `PASS`；任一状态或输出不符必须输出标准 `WARN` 后重置并继续后续独立场景：

```text
[WARN][<gameId>][<Txx>]
预期：<预期状态与预期输出>
实际：<实际观察到的状态或命令记录>
证据：<设备命令记录、状态快照路径、日志或截图文件>
```

以下情况同样必须记 `WARN`：
- 缺少 `TESTING.md`，或其中的游戏 ID / 版本与 manifest 不一致；
- 整体玩法原则互相矛盾，或场景缺少必要初始值导致无法稳定复现；
- 出现文档未声明的额外设备输出，或因无法观察状态/输出而不能判定结果。

---

## 二、自动化测试场景 JSON 剧本 Schema

供 `scripts/run_scenario.mjs`（L2）与 `scripts/visual_debug.mjs`（L3）共用的统一剧本格式：

```json
{
  "gameId": "heart-rate-trainer",
  "mode": "host",
  "gamePath": "/games/heart-rate-trainer/index.html",
  "devices": [
    { "role": "hrm", "id": "vdev-hrm-1", "type": "HRM", "properties": { "heart_rate": 95, "hr_status": "ok", "hr_contact": 1, "battery": 90 } },
    { "role": "shock", "id": "vdev-shock-1", "type": "DIANJI", "properties": {} },
    { "role": "motor", "id": "vdev-motor-1", "type": "TD01", "properties": {} },
    { "role": "lock", "id": "vdev-lock-1", "type": "ZIDONGSUO", "properties": { "open": 1 } }
  ],
  "params": {
    "duration": 5,
    "minHeartRate": 120,
    "warmupSeconds": 20
  },
  "scenarios": [
    {
      "id": "T01",
      "name": "热身阶段低心率不电击",
      "principles": ["P1"],
      "resetBetween": true,
      "steps": [
        { "op": "assertState", "path": "snapshot.phase", "equals": "WARMUP", "timeoutMs": 3000 },
        { "op": "wait", "ms": 1000 },
        { "op": "assertCommands", "deviceId": "vdev-shock-1", "match": { "props": { "shock": 1 } }, "maxCount": 0 },
        { "op": "screenshot", "name": "01-warmup.png", "caption": "热身阶段界面" }
      ]
    }
  ]
}
```

### 顶层字段说明

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `gameId` | 是 | 游戏 ID（与 manifest 一致） |
| `mode` | 是 | `'host'`（分离式，通过 `/api/game-runtime/*` 控制）或 `'page'`（页面式，通过 URL query 传 `deviceMap` 与 `params`） |
| `gamePath` | 是 | 游戏页面路径（如 `/games/<id>/index.html`），L3 浏览器访问 `<baseUrl><gamePath>` |
| `devices` | 是 | 虚拟设备列表：`[{ role, id, type, properties }]`，自动映射到对应 `role` |
| `params` | 否 | 启动游戏时传入的参数覆盖对象（可缩短热身/冷却时间便于快速回归） |
| `scenarios` | 是 | 场景数组：`[{ id, name, principles:[], resetBetween:true, steps:[...] }]` |

### `steps` 支持的操作（`op`）

| `op` | 参数 | 说明 |
| --- | --- | --- |
| `wait` | `ms` | 等待指定毫秒数 |
| `setProps` | `deviceId`, `props` | 写入虚拟设备属性（对应 `POST /api/virtual-devices/:id/properties`） |
| `emit` | `deviceId`, `msg` | 发送虚拟设备原始消息（对应 `POST /api/virtual-devices/:id/emit`） |
| `action` | `action`, `payload` | 向 HostRuntime 发送页面按钮动作（对应 `POST /api/game-runtime/action`） |
| `setParams` | `params` | 运行中动态改参（对应 `POST /api/game-runtime/params`） |
| `clearCommands` | `deviceId` | 清空指定虚拟设备的历史下行命令记录（对应 `DELETE /api/virtual-devices/:id/commands`） |
| `assertState` | `path`, `equals` / `gte` / `lte` / `contains` / `truthy`, `timeoutMs` | 轮询 `GET /api/game-runtime/status`，按点路径（如 `snapshot.phase`）断言直到满足或超时 |
| `assertCommands` | `deviceId`, `match`, `minCount`, `maxCount`, `timeoutMs` | 轮询 `GET /api/virtual-devices/:id/commands`，按子集深度匹配统计命中次数 |
| `assertDom` | `selector`, `contains` / `exists`, `timeoutMs` | L3 生效（L2 自动跳过）：检查页面 DOM 元素存在性或文本内容 |
| `screenshot` | `name`, `caption` | L3 生效（L2 自动跳过）：通过 CDP 截取当前画面保存为 PNG 并写入报告 |

---

## 三、三层调试闭环（L1 / L2 / L3）

### L1：静态审计 + 纯逻辑单测（无需启动后端）

```bash
# 1. 静态合约、能力与 8 条确定性红线检查
node scripts/lint_game.mjs <gameDir> --strict

# 2. 分离式 Core 纯逻辑单测（示例）
node --test <your-core.test.mjs>
```

### L2：虚拟设备无头剧本回归（需后端 `http://127.0.0.1:5278`）

```bash
node scripts/run_scenario.mjs <scenario.json> --base-url http://127.0.0.1:5278 --report ./tmp/l2-report.md
```

- 自动创建虚拟设备、按 `resetBetween` 独立跑完所有场景、验证状态机与命令记录，并在 `finally` 块强制停局与删除本次创建的虚拟设备。

### L3：画面自动化调试与分阶段截图验收

**方式 A：默认无头浏览器模式（自动探测本机 Chrome / Edge）**

```bash
node scripts/visual_debug.mjs <scenario.json> \
  --base-url http://127.0.0.1:5278 \
  --out-dir ./tmp/visual-report \
  --report ./tmp/visual-report/report.md
```

**方式 B：附着 Electron CDP 调试端口（`9224`）**

1. 在 `control-panel` 中启动调试模式客户端：
   ```bash
   npm run electron:debug
   ```
   - 渲染进程 CDP 端口默认开启在 `9224`（打包生产版使用 `npm run electron:debug:prod` 对应 `9222`；主进程 Node Inspector 为 `5858`）。
   - 验证端口就绪：访问 `http://127.0.0.1:9224/json` 能返回页面列表 JSON。
2. 附着运行 L3 剧本（退出时不会关闭 Electron）：
   ```bash
   node scripts/visual_debug.mjs <scenario.json> \
     --base-url http://127.0.0.1:5278 \
     --cdp http://127.0.0.1:9224 \
     --out-dir ./tmp/electron-report \
     --report ./tmp/electron-report/report.md
   ```
3. 人工辅助检查：可在 Chrome 打开 `chrome://inspect` → `Configure` 加入 `127.0.0.1:9224` → 对目标页面点 `inspect` 打开完整 DevTools。

> **截图报告检查规范**：报告中的图片必须使用相对路径 Markdown 语法 `![说明](文件名.png)` 内嵌显示（严禁 base64）。测试完成后务必逐张打开 PNG 截图确认无白屏、无排版错位、无控制台报错。

---

## 四、实机输出观察安全守则

- 实机测试必须复用与虚拟设备相同编号的场景（`T01`、`T02`…）。
- **严禁将电击或惩罚设备连接人体进行回归测试**，仅观察指示灯、空载输出或日志确认实际下行动作。
- 若虚拟设备与实机结果存在差异，分别记录两边的实际输入、实际输出与时间点后再定位原因。
