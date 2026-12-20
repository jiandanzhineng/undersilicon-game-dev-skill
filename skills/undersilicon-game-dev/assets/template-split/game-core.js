// {{GAME_TITLE}} — 分离式游戏核心（纯确定性逻辑，零浏览器/系统副作用）
// 契约：仅通过 nowMs 获取时间、通过注入 random() 获取随机数、通过 effects 声明设备意图。
'use strict';

const GAME_ID = '{{GAME_ID}}';
const VERSION = '{{VERSION}}';
const TITLE = '{{GAME_TITLE}}';

const LOG_LIMIT = 15;
const MAX_SAFE_VOLTAGE = 30;

const PARAMS = [
  { key: 'durationSec', type: 'number', default: 300, min: 30, max: 3600 },
  { key: 'targetThreshold', type: 'number', default: 60, min: 10, max: 200 },
  { key: 'graceSec', type: 'number', default: 3, min: 0, max: 30 },
  { key: 'baseStrength', type: 'number', default: 80, min: 0, max: 255 },
  { key: 'shockVoltage', type: 'number', default: 18, min: 1, max: 30 },
  { key: 'shockDurationSec', type: 'number', default: 1.5, min: 0.5, max: 5 },
  { key: 'cooldownSec', type: 'number', default: 8, min: 1, max: 120 },
];

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function toFinite(value) {
  if (typeof value === 'boolean' || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function defaultParams() {
  const out = {};
  for (const spec of PARAMS) out[spec.key] = spec.default;
  return out;
}

function mergeParams(current, input) {
  const next = { ...current };
  if (!isPlainObject(input)) return next;
  for (const spec of PARAMS) {
    if (!Object.prototype.hasOwnProperty.call(input, spec.key)) continue;
    const n = toFinite(input[spec.key]);
    if (n !== null) next[spec.key] = clamp(n, spec.min, spec.max);
  }
  return next;
}

class {{CORE_CLASS_NAME}} {
  constructor({ params, random } = {}) {
    this.random = typeof random === 'function' ? random : () => 0.5;
    this.cfg = mergeParams(defaultParams(), params);
    this._effects = [];
    this._turnLogs = [];
    this._resetRuntime(0);
  }

  start(nowMs) {
    this._beginTurn();
    if (!Number.isFinite(nowMs)) return this._fail('INVALID_TIME', 'nowMs 必须是有限数字');
    if (this.rt.running) return this._fail('ALREADY_RUNNING', '游戏已在运行中');

    this._resetRuntime(nowMs);
    const totalMs = Math.round(this.cfg.durationSec * 1000);
    this.rt.running = true;
    this.rt.startedAtMs = nowMs;
    this.rt.lastUpdateMs = nowMs;
    this.rt.endTimeMs = nowMs + totalMs;
    this.rt.remainingSec = Math.ceil(totalMs / 1000);
    this.rt.phase = 'ACTIVE';

    this._setLock(false, nowMs, false);
    this._setMotor(this.cfg.baseStrength);
    this._log('info', `游戏开始，触发阈值 ${Math.round(this.cfg.targetThreshold)}`, nowMs);
    return this._ok(nowMs);
  }

  pause(nowMs) {
    this._beginTurn();
    if (!Number.isFinite(nowMs)) return this._fail('INVALID_TIME', 'nowMs 必须是有限数字');
    if (!this.rt.running) return this._fail('NOT_RUNNING', '游戏未运行');
    if (this.rt.paused) return this._ok(nowMs);

    this.rt.paused = true;
    this.rt.pausedAtMs = nowMs;
    this.rt.lastUpdateMs = nowMs;
    this.rt.isPunishing = false;
    this.rt.punishUntilMs = 0;
    this.rt.phase = 'PAUSED';

    this._effects.push({ type: 'device.shock-stop', role: 'punish' });
    this._setMotor(0);
    this._setLock(true, nowMs, false);
    this._log('info', '游戏已暂停，设备已停止输出并解锁', nowMs);
    return this._ok(nowMs);
  }

  resume(nowMs) {
    this._beginTurn();
    if (!Number.isFinite(nowMs)) return this._fail('INVALID_TIME', 'nowMs 必须是有限数字');
    if (!this.rt.running) return this._fail('NOT_RUNNING', '游戏未运行');
    if (!this.rt.paused) return this._fail('NOT_PAUSED', '游戏未暂停');

    const pausedDelta = Math.max(0, nowMs - (this.rt.pausedAtMs || nowMs));
    this.rt.totalPausedMs += pausedDelta;
    this.rt.endTimeMs += pausedDelta;
    if (this.rt.cooldownUntilMs > 0) this.rt.cooldownUntilMs += pausedDelta;
    if (this.rt.overSinceMs !== null) this.rt.overSinceMs += pausedDelta;

    this.rt.paused = false;
    this.rt.pausedAtMs = 0;
    this.rt.lastUpdateMs = nowMs;
    this._setLock(false, nowMs, false);
    this._log('info', '游戏已继续', nowMs);
    this._evaluate(nowMs);
    return this._ok(nowMs);
  }

  stop(nowMs, reason = 'stop') {
    this._beginTurn();
    if (!Number.isFinite(nowMs)) return this._fail('INVALID_TIME', 'nowMs 必须是有限数字');
    if (!this.rt.running) return this._ok(nowMs);
    this._finish(nowMs, reason || 'stop');
    return this._ok(nowMs);
  }

  setParams(params) {
    this._beginTurn();
    if (!isPlainObject(params)) return this._fail('INVALID_PARAMS', '参数必须是对象');
    const prevDuration = this.cfg.durationSec;
    this.cfg = mergeParams(this.cfg, params);
    const nowMs = this.rt.lastUpdateMs || 0;

    if (this.rt.running) {
      if (this.cfg.durationSec !== prevDuration) {
        this.rt.endTimeMs = this.rt.startedAtMs + this.rt.totalPausedMs + Math.round(this.cfg.durationSec * 1000);
        const anchor = this.rt.paused ? this.rt.pausedAtMs : nowMs;
        this.rt.remainingSec = Math.max(0, Math.ceil((this.rt.endTimeMs - anchor) / 1000));
      }
      if (!this.rt.paused) {
        if (nowMs >= this.rt.endTimeMs) {
          this._finish(nowMs, 'duration');
          return this._ok(nowMs);
        }
        this._evaluate(nowMs);
      }
      this._log('info', `参数已更新（阈值 ${Math.round(this.cfg.targetThreshold)}）`, nowMs);
    }
    return this._ok(nowMs);
  }

  action(name, payload, nowMs) {
    if (name === 'start') return this.start(nowMs);
    if (name === 'pause') return this.pause(nowMs);
    if (name === 'resume') return this.resume(nowMs);
    if (name === 'stop') return this.stop(nowMs, (payload && payload.reason) || 'action');
    if (name === 'togglePause') return this.rt.paused ? this.resume(nowMs) : this.pause(nowMs);

    this._beginTurn();
    if (!Number.isFinite(nowMs)) return this._fail('INVALID_TIME', 'nowMs 必须是有限数字');
    if (name === 'unlock') {
      this._setLock(true, nowMs, true);
      return this._ok(nowMs);
    }
    if (!this.rt.running) return this._fail('NOT_RUNNING', '游戏未运行');

    const data = isPlainObject(payload) ? payload : {};
    if (name === 'adjustThreshold') {
      const delta = toFinite(data.delta);
      if (delta === null) return this._fail('INVALID_PAYLOAD', '缺少阈值步长 delta');
      this.cfg.targetThreshold = clamp(Math.round(this.cfg.targetThreshold + delta), 10, 200);
      this._log('info', `触发阈值调整为 ${this.cfg.targetThreshold}`, nowMs);
      if (!this.rt.paused) this._evaluate(nowMs);
      return this._ok(nowMs);
    }
    return this._fail('UNKNOWN_ACTION', `未知动作: ${String(name)}`);
  }

  step({ nowMs, events } = {}) {
    this._beginTurn();
    if (!Number.isFinite(nowMs)) return this._fail('INVALID_TIME', 'nowMs 必须是有限数字');
    const rows = Array.isArray(events) ? events : [];
    if (!this.rt.running) return this._ok(nowMs);

    this._applyEvents(rows);
    if (this.rt.paused) return this._ok(nowMs);

    this.rt.lastUpdateMs = nowMs;
    this.rt.remainingSec = Math.max(0, Math.ceil((this.rt.endTimeMs - nowMs) / 1000));
    if (nowMs >= this.rt.endTimeMs) {
      this._finish(nowMs, 'duration');
      return this._ok(nowMs);
    }
    this._evaluate(nowMs);
    return this._ok(nowMs);
  }

  snapshot() {
    const rt = this.rt;
    const now = rt.paused ? (rt.pausedAtMs || rt.lastUpdateMs) : rt.lastUpdateMs;
    const cooldownRemainingSec = rt.running && !rt.isPunishing && now < rt.cooldownUntilMs
      ? Math.max(0, Math.ceil((rt.cooldownUntilMs - now) / 1000))
      : 0;
    let graceRemainingSec = 0;
    if (rt.running && !rt.paused && rt.phase === 'WARNING' && rt.overSinceMs !== null) {
      const deadline = rt.overSinceMs + Math.round(this.cfg.graceSec * 1000);
      graceRemainingSec = Math.max(0, Math.ceil(Math.max(0, deadline - now) / 1000));
    }
    return {
      gameId: GAME_ID,
      version: VERSION,
      title: TITLE,
      running: !!rt.running,
      paused: !!rt.paused,
      ended: !!rt.ended,
      phase: rt.phase,
      endReason: rt.endReason,
      startedAtMs: rt.startedAtMs,
      remainingSec: rt.remainingSec,
      graceRemainingSec,
      cooldownRemainingSec,
      sensorValue: rt.sensorValue,
      targetThreshold: Math.round(this.cfg.targetThreshold),
      motorStrength: rt.motorStrength,
      isPunishing: !!rt.isPunishing,
      punishCount: rt.punishCount,
      isLocked: !!rt.isLocked,
      nextWakeAtMs: this._nextWakeAtMs(now),
      params: { ...this.cfg },
      logs: rt.logs.map((item) => ({ ...item })),
    };
  }

  _resetRuntime(nowMs) {
    this.rt = {
      running: false,
      paused: false,
      ended: false,
      phase: 'IDLE',
      endReason: '',
      startedAtMs: 0,
      endTimeMs: 0,
      pausedAtMs: 0,
      totalPausedMs: 0,
      lastUpdateMs: nowMs,
      remainingSec: Math.round(this.cfg.durationSec),
      sensorValue: null,
      overSinceMs: null,
      isPunishing: false,
      punishUntilMs: 0,
      cooldownUntilMs: 0,
      punishCount: 0,
      motorStrength: 0,
      isLocked: false,
      logs: [],
    };
  }

  _beginTurn() {
    this._effects = [];
    this._turnLogs = [];
  }

  _ok(nowMs) {
    const effects = this._effects.slice();
    const logs = this._turnLogs.slice();
    this._effects = [];
    this._turnLogs = [];
    return {
      ok: true,
      snapshot: this.snapshot(),
      effects,
      logs,
      nextWakeAtMs: this._nextWakeAtMs(nowMs),
    };
  }

  _fail(code, message) {
    return {
      ok: false,
      code,
      message,
      snapshot: this.snapshot(),
      effects: [],
      logs: [],
      nextWakeAtMs: null,
    };
  }

  _log(level, message, atMs) {
    const entry = { level, message: String(message), atMs: Number.isFinite(atMs) ? atMs : (this.rt.lastUpdateMs || 0) };
    this._turnLogs.push(entry);
    this.rt.logs.unshift(entry);
    if (this.rt.logs.length > LOG_LIMIT) this.rt.logs.length = LOG_LIMIT;
  }

  _applyEvents(events) {
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.type === 'device-property') {
        const prop = String(ev.name || '');
        if (prop === 'pressure' || prop === 'sphincterPressure') {
          const val = toFinite(ev.value);
          if (val !== null) this.rt.sensorValue = Math.max(0, Math.round(val));
        }
      } else if (ev.type === 'sensor' && (ev.name === 'sphincterPressure' || ev.name === 'pressure')) {
        const val = toFinite(ev.value);
        if (val !== null) this.rt.sensorValue = Math.max(0, Math.round(val));
      }
    }
  }

  _evaluate(nowMs) {
    const rt = this.rt;
    if (!rt.running || rt.paused) return;

    if (rt.isPunishing && nowMs >= rt.punishUntilMs) {
      rt.isPunishing = false;
      rt.punishUntilMs = 0;
      rt.cooldownUntilMs = nowMs + Math.round(this.cfg.cooldownSec * 1000);
      this._effects.push({ type: 'device.shock-stop', role: 'punish' });
      rt.phase = 'COOLDOWN';
      this._log('info', '惩罚结束，进入冷却恢复期', nowMs);
    }
    if (rt.isPunishing) {
      rt.phase = 'PUNISHING';
      return;
    }
    if (rt.cooldownUntilMs > 0 && nowMs < rt.cooldownUntilMs) {
      rt.overSinceMs = null;
      this._setMotor(0);
      rt.phase = 'COOLDOWN';
      return;
    }
    if (rt.cooldownUntilMs > 0 && nowMs >= rt.cooldownUntilMs) {
      rt.cooldownUntilMs = 0;
    }

    const val = rt.sensorValue;
    if (val !== null && val >= this.cfg.targetThreshold) {
      if (rt.overSinceMs === null) rt.overSinceMs = nowMs;
      const graceMs = Math.round(this.cfg.graceSec * 1000);
      if (nowMs - rt.overSinceMs >= graceMs) {
        const voltage = clamp(Math.round(this.cfg.shockVoltage), 1, MAX_SAFE_VOLTAGE);
        const durationMs = Math.round(this.cfg.shockDurationSec * 1000);
        rt.isPunishing = true;
        rt.punishUntilMs = nowMs + durationMs;
        rt.punishCount += 1;
        rt.overSinceMs = null;
        rt.phase = 'PUNISHING';
        this._setMotor(0);
        this._effects.push({ type: 'device.shock', role: 'punish', voltage, durationMs });
        this._log('warn', `读数超限触发惩罚（${voltage}V × ${this.cfg.shockDurationSec}s）`, nowMs);
        return;
      }
      if (rt.phase !== 'WARNING') this._log('warn', '进入预警', nowMs);
      rt.phase = 'WARNING';
      this._setMotor(Math.min(255, Math.round(this.cfg.baseStrength * 1.4)));
      return;
    }

    if (rt.phase === 'WARNING') this._log('info', '读数恢复，解除预警', nowMs);
    rt.overSinceMs = null;
    rt.phase = 'ACTIVE';
    this._setMotor(this.cfg.baseStrength);
  }

  _setMotor(value) {
    const next = clamp(Math.round(value), 0, 255);
    if (next === this.rt.motorStrength) return;
    this.rt.motorStrength = next;
    if (next <= 0) {
      this._effects.push({ type: 'device.stop-strength', role: 'motor' });
    } else {
      this._effects.push({ type: 'device.set-strength', role: 'motor', value: next });
    }
  }

  _setLock(open, nowMs, logAction) {
    const isOpen = !!open;
    this.rt.isLocked = !isOpen;
    this._effects.push({ type: 'device.lock', role: 'lock', open: isOpen });
    if (logAction) this._log('info', isOpen ? '自动锁已解锁' : '自动锁已加锁', nowMs);
  }

  _finish(nowMs, reason) {
    this.rt.running = false;
    this.rt.paused = false;
    this.rt.ended = true;
    this.rt.endReason = String(reason || 'stop');
    this.rt.remainingSec = reason === 'duration' ? 0 : Math.max(0, Math.ceil((this.rt.endTimeMs - nowMs) / 1000));
    this.rt.isPunishing = false;
    this.rt.punishUntilMs = 0;
    this.rt.cooldownUntilMs = 0;
    this.rt.motorStrength = 0;
    this.rt.isLocked = false;
    this.rt.phase = 'ENDED';
    this.rt.lastUpdateMs = nowMs;
    this._effects.push({ type: 'device.lock', role: 'lock', open: true });
    this._effects.push({ type: 'device.stop-all' });
    this._log('info', `游戏已结束（${this.rt.endReason}），所有设备已安全复位`, nowMs);
  }

  _nextWakeAtMs(nowMs) {
    const rt = this.rt;
    if (!rt.running || rt.paused || !Number.isFinite(nowMs)) return null;
    const list = [rt.endTimeMs, nowMs + 1000];
    if (rt.isPunishing && rt.punishUntilMs > nowMs) list.push(rt.punishUntilMs);
    if (rt.cooldownUntilMs > nowMs) list.push(rt.cooldownUntilMs);
    if (rt.overSinceMs !== null) {
      const at = rt.overSinceMs + Math.round(this.cfg.graceSec * 1000);
      if (at > nowMs) list.push(at);
    }
    return Math.min(...list);
  }
}

if (typeof globalThis !== 'undefined') {
  globalThis.{{CORE_CLASS_NAME}} = {{CORE_CLASS_NAME}};
}
if (typeof module === 'object' && module.exports) {
  module.exports = { {{CORE_CLASS_NAME}}, PARAMS, VERSION };
}
