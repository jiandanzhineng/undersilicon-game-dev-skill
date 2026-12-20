# {{GAME_TITLE}} 测试规范（TESTING.md）

## 基本信息

- 游戏 ID：{{GAME_ID}}
- 游戏版本：{{VERSION}}
- 架构模式：分离式（`runtime: "host"`，`events: "v2"`）
- 所需设备：`sensor`（`sphincterPressure`，必需）、`motor`（`strength`，必需）、`punish`（`shock`，可选）、`lock`（`lock`，可选）
- 测试方式：纯逻辑单测、虚拟设备无头联调、浏览器/Electron 画面验收
- 时间允许误差：正负 300ms

## 整体玩法原则

- P1：开局后进入运行态，反馈强度按基础强度输出，可选自动锁加锁。
- P2：传感器读数低于触发阈值时保持正常运行，不得触发惩罚电击。
- P3：传感器读数达到或超过触发阈值后先进入预警阶段；在容忍期满前读数回落则取消预警且不触发惩罚。
- P4：传感器读数连续超限达到容忍期后，立即触发一次惩罚输出并停止电机，惩罚时长结束后自动停电并进入冷却恢复期。
- P5：暂停时立即停止惩罚和电机输出并解锁；恢复后继续计时并重新加锁。
- P6：训练时间结束或手动停止后，必须下发 `device.stop-all` 且所有输出归零、自动锁解锁。

## 观察项

- 游戏状态：`IDLE`、`ACTIVE`、`WARNING`、`PUNISHING`、`COOLDOWN`、`PAUSED`、`ENDED`
- 传感器输入：`sensor` 的 `pressure` 属性值
- 设备输出：`motor.strength.set` / `motor.strength.stop`、`punish.shock.start` / `punish.shock.stop`、`lock.lock.setOpen`
- 页面反馈：阶段徽章、当前读数、剩余时间、累计惩罚次数与事件日志

## 公共准备

- 在 PC「游戏库 → 本地开发」打开本目录。使用默认参数，在虚拟设备输入气压 `30`，再输入 `65`，在 3 秒内回到 `30`。应出现预警并回到正常运行。只用虚拟设备。
- 安卓通过「手机试玩」配对，在手机预览下方独立复测。预览不能证明实际后台托管或硬件执行。下列场景另按指定参数重新运行。
- 参数：`durationSec=120`，`targetThreshold=60`，`graceSec=2`，`baseStrength=80`，`shockVoltage=18`，`shockDurationSec=1`，`cooldownSec=4`。
- 映射：虚拟 `QIYA` 为 `sensor`，虚拟 `TD01` 为 `motor`，虚拟 `DIANJI` 为 `punish`，虚拟 `ZIDONGSUO` 为 `lock`。
- 每个场景开始前重新启动游戏并清空虚拟设备命令记录。

## 测试场景

### T01：正常开局与低读数运行

- 验证原则：P1、P2
- 当前状态：游戏刚启动，`phase=ACTIVE`，`pressure=30`。
- 输入变化：保持 `pressure=30` 持续 2 秒。
- 预期状态：保持 `ACTIVE`，`punishCount=0`。
- 预期输出：`motor` 收到 `strength.set({ value: 80 })`；`punish` 收到 0 次 `shock.start`。
- 违规条件：进入预警或惩罚状态，或输出任何电击命令。

### T02：短暂超限未满容忍期即回落

- 验证原则：P3
- 当前状态：`ACTIVE`，`pressure=30`，`graceSec=2`。
- 输入变化：设置 `pressure=75` 持续 0.8 秒后回落至 `pressure=30`。
- 预期状态：先进入 `WARNING`，回落后恢复 `ACTIVE`。
- 预期输出：`punish` 收到 0 次 `shock.start`。
- 违规条件：未满容忍期提前电击，或回落后仍卡在 `WARNING`。

### T03：持续超限触发惩罚与自动冷却

- 验证原则：P4
- 当前状态：`ACTIVE`，`pressure=30`，`graceSec=2`，`shockDurationSec=1`。
- 输入变化：设置 `pressure=80` 并持续 3.5 秒。
- 预期状态：依次经历 `WARNING` → `PUNISHING` → `COOLDOWN`，`punishCount=1`。
- 预期输出：`punish` 恰好收到 1 次 `shock.start({ voltage: 18 })` 与 1 次 `shock.stop`；进入 `PUNISHING` 时 `motor` 停止。
- 违规条件：未触发惩罚、重复触发超过 1 次或惩罚到期未停电。

### T04：暂停/恢复与结束安全复位

- 验证原则：P5、P6
- 当前状态：`ACTIVE`，`motor` 输出中，`lock` 已加锁。
- 输入变化：执行 `pause` 动作等待 0.5 秒，再执行 `resume` 动作等待 0.5 秒，最后执行 `stop`。
- 预期状态：依次进入 `PAUSED` → `ACTIVE` → `ENDED`。
- 预期输出：`pause` 与 `stop` 均触发停机并下发 `lock.setOpen({ open: true })`；结束后无任何持续输出。
- 违规条件：暂停或结束后电机/电击未归零，或锁未打开。
