# {{GAME_TITLE}} 测试规范（TESTING.md）

## 基本信息

- 游戏 ID：{{GAME_ID}}
- 游戏版本：{{VERSION}}
- 架构模式：页面式（纯 `DeviceAPI` 自驱动）
- 所需设备：`sensor`（`distance`，必需）、`motor`（`strength`，可选）、`punish`（`shock`，可选）、`lock`（`lock`，可选）
- 测试方式：虚拟设备注入、浏览器/Electron 页面实测与输出观察
- 时间允许误差：正负 300ms

## 整体玩法原则

- P1：页面启动后先等待 `DeviceAPI.ready`，随后读取传感器初始值并进入运行态。初值仅供显示，即使为 0 也不算低位动作。
- P2：传感器读数先低于或等于触发阈值，再回到阈值上方（高于阈值 + 5）计 1 次有效动作。
- P3：每次完成有效动作且已映射可选 `motor` 时，输出一次指定强度的脉冲奖励并在设定时长后停止；未映射可选设备时不得报错。
- P4：暂停时立即停止输出并解锁；恢复后重新加锁并继续计时与计数。
- P5：完成目标次数、倒计时归零、手动结束或页面关闭时，所有输出必须归零且锁处于解锁状态。

## 观察项

- 页面状态：`INIT`、`RUNNING`、`PAUSED`、`ENDED`
- 传感器输入：`sensor` 的 `distance` 值
- 设备输出：`motor.strength.set` / `motor.strength.stop`、`punish.shock.stop`、`lock.lock.setOpen`
- 页面反馈：完成进度计数、进度条、当前读数、剩余时间与事件日志

## 公共准备

- 先在 PC「游戏库 → 本地开发」打开本目录。默认参数下在「距离 (mm)」依次输入 `400 → 150 → 350`，每次提交数值，首次高位不计数，最后显示 `35 cm` 和 `1 / 20`。模板监听数值，不监听「低位 / 高位」事件按钮。
- 安卓用「手机试玩」配对，在手机下方的虚拟设备独立复测。仅模拟，勿连接真实硬件。下列场景另按指定参数重新运行。
- 参数：`durationSec=60`，`targetCount=3`，`triggerThreshold=20`，`rewardStrength=120`，`rewardDurationSec=1`。
- 映射：虚拟 `QTZ` 为 `sensor`，虚拟 `TD01` 为 `motor`，虚拟 `ZIDONGSUO` 为 `lock`。
- 每个场景开始前重新加载游戏页面并清空虚拟设备命令记录。

## 测试场景

### T01：单次有效动作计数与脉冲奖励

- 验证原则：P1、P2、P3
- 当前状态：`RUNNING`，`completedCount=0`，`distance=400` mm。
- 输入变化：将 `distance` 降至 `150` mm 保持 0.5 秒，再升至 `350` mm 并等待 1.5 秒。
- 预期状态：`completedCount=1`，保持 `RUNNING`。
- 预期输出：`motor` 收到 1 次 `strength.set({ value: 120 })`，约 1 秒后收到 `strength.stop`。
- 违规条件：未计数、重复计数超过 1 次，或奖励输出到期未停止。

### T02：暂停与手动开锁安全停机

- 验证原则：P4
- 当前状态：`RUNNING`，`lock` 已加锁。
- 输入变化：点击暂停按钮；期间将 `distance` 从 `150` mm 变为 `350` mm。
- 预期状态：进入 `PAUSED`，`completedCount` 不增加。
- 预期输出：`motor` 停止、`punish` 停止、`lock` 收到 `setOpen({ open: true })`。
- 违规条件：暂停期间仍累计计数，或未下发停机与解锁命令。

### T03：达成目标次数自动结束复位

- 验证原则：P5
- 当前状态：`RUNNING`，`targetCount=3`，已完成 2 次。
- 输入变化：再完成 1 次 `150 -> 350` mm 动作。
- 预期状态：进入 `ENDED`，`completedCount=3`。
- 预期输出：所有输出停止且 `lock` 收到 `setOpen({ open: true })`。
- 违规条件：未进入 `ENDED`，或结束后仍有残留输出未停止。
