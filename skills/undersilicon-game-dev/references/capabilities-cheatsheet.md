# 设备能力与类型速查表（Capabilities Cheatsheet）

> **权威真源位置**：`control-panel` 仓库内 `backend/devices/capabilities.js` 与 `backend/devices/registry.js`。
> 本文件为面向外部社区的自包含参考快照；开发玩法时 `manifest.devices[].capabilities` 必须从下表 16 项标准能力中选取。

---

## 一、全部 16 项标准能力总览

按用途分为三类：**输出控制（8 项）**、**传感与输入（7 项）**、**上报控制（1 项）**。

### 1. 输出控制类（8 项）

| 能力键（key） | 中文名 | 动作（actions）与参数（actionParams） | 底层写入/消息语义 | 安全停机动作 |
| --- | --- | --- | --- | --- |
| `shock` | 电击控制 | `start({ voltage?: 0..100, default 24 })`<br>`stop({})` | 默认写 `{ voltage, shock: 1 }` / `{ shock: 0 }`；DGLAB、YCY_EMS、SOSEXY 由设备类型覆盖为品牌指令 | `shock.stop({})`（归零并停电） |
| `strength` | 强度控制 | `set({ value: 0..255, default 0 })`<br>`stop({})` | 默认写 `{ power: clamp(0..255) }` / `{ power: 0 }`；品牌玩具由设备类型映射到电机通道 | `strength.stop({})` 或 `set({ value: 0 })` |
| `vibration` | 震动控制 | `set({ value: 0..100, default 0 })`<br>`stop({})` | 默认写 `{ vibration: clamp(0..100) }` / `{ vibration: 0 }`；品牌设备可附带 `mode` | `vibration.stop({})` |
| `suction` | 吸吮控制 | `set({ value: 0..100, default 0 })`<br>`stop({})` | 默认写 `{ suction: clamp(0..100) }` / `{ suction: 0 }`；品牌设备可附带 `mode` | `suction.stop({})` |
| `lock` | 锁控制 | `setOpen({ open: boolean, default false })` | 写 `{ open: open ? 1 : 0 }`（`true` 解锁、`false` 加锁） | `lock.setOpen({ open: true })`（安全解锁） |
| `motors` | 多路电机 | `set({ channels: Record<string, number|{value,direction}> })`<br>`stop({})` | 发消息 `{ method: 'motors', channels }` / `{ method: 'motorsStop' }`（YCY_TOY / YCY_CUP 支持多路通道如 `a`、`stroke`、`vibe`） | `motors.stop({})` |
| `estim` | 多路电击 | `set({ channel: 'A'|'B'|'AB'|'a'|'b'|'ab', intensity: 0..255, wave?: string })`<br>`stop({})` | 发消息 `{ method: 'estim', ...params }` / `{ method: 'estimStop' }`（DGLAB / YCY_EMS 覆盖为分通道波形） | `estim.stop({})` |
| `pump` | 泵控制 | `start({ protocol?: 'v1', scene?: 'guan', rate?: 0..255, ss?: 0..255 default 60 })`<br>`stop({})` | 发消息 `{ method: 'pump', ...params }` / `{ method: 'pumpStop' }`（YCY_ENEMA 停止发 `scene: 'stop'`） | `pump.stop({})` |

### 2. 传感与输入类（7 项）

| 能力键（key） | 中文名 | 标量值来源（`readValue` / `onValue`） | 能力事件（`on(cap, event, cb)`） | 附加动作 |
| --- | --- | --- | --- | --- |
| `sphincterPressure` | 括约压力 | 属性 `pressure` | `pressureChange`（监听属性 `pressure`） | 无 |
| `tiptoePressure` | 踮脚压力 | 默认属性 `pressure1`（`QTZ` 覆盖：`button0` 或 `button1` 任一等于 `1` 时返回 `200`，否则 `0`） | `pressureChange`（监听 `pressure1`） | 无 |
| `distance` | 距离检测 | 属性 `distance` | `enterLow`（消息 `method:'low'`）<br>`enterHigh`（消息 `method:'high'`） | `configure({ lowBand?: 0..999999, highBand?: 0..999999, reportDelayMs?: 0..99999 })` |
| `buttonInput` | 按钮输入 | 无标量值 | `pressed`（`method:'action', action:'key_clicked'`）<br>`pushDown`（`method:'low'`）<br>`pushUp`（`method:'high'`） | 无 |
| `weight` | 重量检测 | 属性 `weight` | `weightChange`（监听属性 `weight`） | 无 |
| `heartRate` | 心率 | 属性 `heart_rate` | `heartRateChange`（监听 `heart_rate`）<br>`statusChange`（监听 `hr_status`） | 无（纯上行传感器，不归零只标 `stale`） |
| `attitude` | 姿态感知 | 属性 `quat` | `attitudeChange`（监听属性 `quat`） | `startMagCalibration({})`<br>`endMagCalibration({})` |

### 3. 辅助控制类（1 项）

| 能力键（key） | 中文名 | 动作与参数 | 底层语义 | 安全复位 |
| --- | --- | --- | --- | --- |
| `reporting` | 上报频率控制 | `setReportDelay({ ms: 0..99999 })` | 写 `{ report_delay_ms: clamp(0..99999) }` | 结束时恢复低频（如 `5000ms` / `200ms` / `10000ms`，视设备类型） |

---

## 二、全部注册设备类型与能力映射

共 20 种注册设备类型（来源：`registry.js`）：

| 设备类型（type） | 中文名称 | 具备的能力（capabilities） | 宿主安全复位 `close(ctx)` |
| --- | --- | --- | --- |
| `PJ01` | 往复电机控制器 | `strength` | `writeProps({ power: 0 })` |
| `TD01` | 偏轴电机控制器 | `strength` | `writeProps({ power: 0 })` |
| `OSR6` | OSR6控制器 | `strength` | `writeProps({ power: 0 })` |
| `QIYA` | 气压传感器 | `sphincterPressure`, `reporting` | `writeProps({ report_delay_ms: 5000 })` |
| `DIANJI` | 电脉冲设备 | `shock` | `writeProps({ shock: 0, voltage: 0 })` |
| `ZIDONGSUO` | 自动锁 | `lock`, `buttonInput` | `writeProps({ open: 1 })` |
| `QTZ` | 测距及脚踏传感器 | `distance`, `buttonInput`, `reporting`, `tiptoePressure` | `writeProps({ report_delay_ms: 10000 })` |
| `DZC01` | 电子秤 | `weight`, `reporting` | `writeProps({ report_delay_ms: 5000 })` |
| `CUNZHI01` | 寸止玩法设备 | `sphincterPressure`, `tiptoePressure`, `strength`, `shock`, `reporting` | `writeProps({ shock: 0, voltage: 0, power: 0 })` |
| `DAN01` | 十轴姿态传感器 | `attitude`, `reporting`, `buttonInput` | `writeProps({ report_delay_ms: 200 })` |
| `RT01` | 负压气动控制器 | `sphincterPressure`, `buttonInput` | `writeProps({ motor: 0, target_pressure: 0, deflate: 0 })` |
| `HX01` | 呼吸监测传感器 | `reporting`, `buttonInput` | `writeProps({ report_delay_ms: 200 })` |
| `HRM` | 心率带 | `heartRate` | 无 `close`（纯上行传感器，心率不归零，仅标记 `stale`） |
| `DGLAB` | 蓝牙体感设备 | `shock`, `estim` | `sendMessage({ brand: 'dglab', cmd: 'stopPattern' })` |
| `YCY_EMS` | 电击型设备 | `shock`, `estim` | `sendMessage({ brand: 'ycy', cmd: 'stopAll' })` |
| `YCY_TOY` | 电机型设备 | `strength`, `motors` | `sendMessage({ brand: 'ycy', cmd: 'stopToy' })` |
| `YCY_CUP` | 杯型设备 | `strength`, `motors` | `sendMessage({ brand: 'ycy', cmd: 'stopFjb' })` |
| `YCY_ENEMA` | 灌肠型设备 | `pump` | `sendMessage({ brand: 'ycy', cmd: 'pump', protocol: 'v1', scene: 'stop' })` |
| `SOSEXY_PID0004` | 啵啵贝 | `strength`, `vibration`, `suction`, `shock` | `sendMessage({ brand: 'sosexy', cmd: 'stopAll' })` |
| `GXP_XA9935` | gxp艾萝机娘二代 | `strength` | `sendMessage({ brand: 'gxp', cmd: 'stopAll' })` |

---

## 三、能力选型与安全复位实践要点

1. **面向能力而非型号编程**：在 `manifest.devices` 中声明 `capabilities: ["strength"]` 而非硬编码 `TD01`，这样 `PJ01`、`TD01`、`OSR6`、`YCY_TOY`、`SOSEXY_PID0004` 等均可无缝映射。
2. **单通道与多通道选择**：
   - 只需要单一电击强度时优先声明 `shock`（兼容 `DIANJI` / `CUNZHI01` / `DGLAB` / `YCY_EMS` / `SOSEXY_PID0004`）。
   - 需要分通道（A/B）和波形预设时才声明 `estim`。
   - 灌肠设备 `YCY_ENEMA` 仅挂 `pump`，不要用 `strength` 冒充。
3. **HostRuntime 安全复位顺序**：
   - 分离式游戏结束时下发 `{ type: 'device.stop-all' }`，宿主按 `['shock', 'strength', 'motors', 'estim', 'pump', 'lock', 'reporting']` 依次复位会话内所有已映射设备（`lock` 置 `open: true`，`reporting` 恢复 `5000ms`，其余调用 `stop`；同时避免对 `DGLAB`/`YCY_EMS` 重复停 `estim`、对 `YCY_TOY`/`YCY_CUP` 重复停 `motors`）。
4. **页面式游戏双重兜底**：
   - 宿主会在会话主动结束、断连超过 180 秒或下一个玩法启动时强制调用每台设备的 `close`。
   - 但游戏页面自身仍必须在结束、`pagehide`、`beforeunload` 时主动调用 `stop` / 解锁，绝不把安全停机完全寄托于超时兜底。
5. **心率传感器状态语义（`HRM`）**：
   - 除 `heart_rate` 外，还会上报 `hr_status`（`waiting` / `ok` / `no_contact` / `stale` / `disconnected`）、`hr_contact`（`0` / `1`）与 `battery`（`0..100`）。
   - 遇到 `no_contact` / `stale` / `disconnected` / `hr_contact === 0` 时，玩法必须立即停止电击和惩罚输出。
