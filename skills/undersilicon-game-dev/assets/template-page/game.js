// {{GAME_TITLE}} — 页面自驱动模式（纯 DeviceAPI）
(function () {
  'use strict';

  function t(zh, vars) {
    if (typeof GameI18n !== 'undefined' && typeof GameI18n.t === 'function') {
      return GameI18n.t(zh, vars);
    }
    if (!vars || typeof vars !== 'object') return zh;
    return String(zh).replace(/\{(\w+)\}/g, function (_, k) {
      return vars[k] !== undefined ? String(vars[k]) : '{' + k + '}';
    });
  }

  var ROLE_SENSOR = 'sensor';
  var ROLE_MOTOR = 'motor';
  var ROLE_PUNISH = 'punish';
  var ROLE_LOCK = 'lock';

  var cfg = {
    durationSec: 180,
    targetCount: 20,
    triggerThreshold: 20,
    rewardStrength: 120,
    rewardDurationSec: 2,
  };

  var rt = {
    running: false,
    paused: false,
    ended: false,
    remainingSec: 180,
    completedCount: 0,
    currentValue: null,
    armedLow: false,
    motorActive: false,
    tickTimer: null,
    rewardTimer: null,
  };

  function byId(id) { return document.getElementById(id); }
  function setText(id, val) { var el = byId(id); if (el) el.textContent = val == null ? '' : String(val); }
  function formatClock(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }

  function addLog(level, message) {
    var ul = byId('logs');
    if (ul) {
      var li = document.createElement('li');
      li.className = 'log-item log-' + String(level || 'info');
      li.textContent = '[' + new Date().toLocaleTimeString() + '] ' + String(message);
      ul.insertBefore(li, ul.firstChild);
      while (ul.children.length > 15) ul.removeChild(ul.lastChild);
    }
    if (typeof DeviceAPI !== 'undefined' && typeof DeviceAPI.log === 'function') {
      try { DeviceAPI.log(level || 'info', String(message)); } catch (_) {}
    }
  }

  function safeInvoke(role, capability, action, params) {
    if (typeof DeviceAPI === 'undefined') return;
    var dev = DeviceAPI.device(role);
    if (!dev || !dev.isMapped()) return;
    try {
      var p = dev.invoke(capability, action, params || {});
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (_) {}
  }

  function stopAllOutputs(unlock) {
    if (rt.rewardTimer) { clearTimeout(rt.rewardTimer); rt.rewardTimer = null; }
    rt.motorActive = false;
    safeInvoke(ROLE_PUNISH, 'shock', 'stop', {});
    safeInvoke(ROLE_MOTOR, 'strength', 'stop', {});
    if (unlock) safeInvoke(ROLE_LOCK, 'lock', 'setOpen', { open: true });
  }

  function render() {
    var root = byId('appRoot');
    var state = rt.ended ? 'ENDED' : (rt.paused ? 'PAUSED' : (rt.running ? 'RUNNING' : 'INIT'));
    if (root) root.setAttribute('data-state', state);

    var badge = state === 'RUNNING' ? t('运行中') : (state === 'PAUSED' ? t('已暂停') : (state === 'ENDED' ? t('已结束') : t('初始化中')));
    setText('stateBadge', badge);
    setText('countText', rt.completedCount + ' / ' + cfg.targetCount);
    setText('sensorText', rt.currentValue != null ? (rt.currentValue + ' cm') : '--');
    setText('remainingClock', formatClock(rt.remainingSec));
    setText('outputText', rt.motorActive ? t('输出中') : t('待机'));
    setText('pauseBtnLabel', rt.paused ? t('继续') : t('暂停'));

    var pct = Math.max(0, Math.min(100, Math.round((rt.completedCount / Math.max(1, cfg.targetCount)) * 100)));
    var bar = byId('progressBar');
    if (bar) bar.style.width = pct + '%';

    var pauseBtn = byId('pauseBtn');
    var stopBtn = byId('stopBtn');
    if (pauseBtn) pauseBtn.disabled = !rt.running || rt.ended;
    if (stopBtn) stopBtn.disabled = !rt.running || rt.ended;
  }

  function triggerRewardPulse() {
    if (cfg.rewardStrength <= 0) return;
    var motor = typeof DeviceAPI !== 'undefined' ? DeviceAPI.device(ROLE_MOTOR) : null;
    if (!motor || !motor.isMapped()) return;
    if (rt.rewardTimer) clearTimeout(rt.rewardTimer);
    rt.motorActive = true;
    safeInvoke(ROLE_MOTOR, 'strength', 'set', { value: Math.round(cfg.rewardStrength) });
    rt.rewardTimer = setTimeout(function () {
      rt.motorActive = false;
      rt.rewardTimer = null;
      safeInvoke(ROLE_MOTOR, 'strength', 'stop', {});
      render();
    }, Math.max(1, cfg.rewardDurationSec) * 1000);
  }

  function onSensorValue(value, initial) {
    if (value == null || value === '') return;
    var n = Number(value);
    if (!Number.isFinite(n) || n < 0) return;
    // QTZ 和本地开发面板都以 mm 上报，页面及阈值用 cm。
    rt.currentValue = Math.round(n) / 10;
    // 启动时读到的缓存值只用于展示，不能替用户完成低位动作。
    if (initial || !rt.running || rt.paused || rt.ended) { render(); return; }

    if (rt.currentValue <= cfg.triggerThreshold) {
      rt.armedLow = true;
    } else if (rt.armedLow && rt.currentValue > cfg.triggerThreshold + 5) {
      rt.armedLow = false;
      rt.completedCount += 1;
      addLog('info', t('完成第 {n} 次有效动作', { n: rt.completedCount }) + ' · ' + rt.currentValue + ' cm');
      triggerRewardPulse();
      if (rt.completedCount >= cfg.targetCount) {
        finishGame(t('已达成目标次数，游戏完成'));
        return;
      }
    }
    render();
  }

  function togglePause() {
    if (!rt.running || rt.ended) return;
    rt.paused = !rt.paused;
    if (rt.paused) {
      stopAllOutputs(true);
      setText('statusText', t('游戏已暂停，设备已安全停机'));
      addLog('info', t('游戏已暂停'));
    } else {
      safeInvoke(ROLE_LOCK, 'lock', 'setOpen', { open: false });
      setText('statusText', t('游戏继续运行'));
      addLog('info', t('游戏已继续'));
    }
    render();
  }

  function finishGame(reason) {
    if (rt.ended) return;
    rt.running = false;
    rt.paused = false;
    rt.ended = true;
    if (rt.tickTimer) { clearInterval(rt.tickTimer); rt.tickTimer = null; }
    stopAllOutputs(true);
    setText('statusText', reason || t('游戏已结束，所有设备已安全复位'));
    addLog('info', reason || t('游戏已结束'));
    render();
  }

  function mergeParams(raw) {
    if (!raw || typeof raw !== 'object') return;
    ['durationSec', 'targetCount', 'triggerThreshold', 'rewardStrength', 'rewardDurationSec'].forEach(function (k) {
      var v = Number(raw[k]);
      if (Number.isFinite(v)) cfg[k] = v;
    });
  }

  async function boot() {
    if (typeof GameI18n !== 'undefined' && GameI18n.apply) GameI18n.apply();
    var pauseBtn = byId('pauseBtn');
    var unlockBtn = byId('unlockBtn');
    var stopBtn = byId('stopBtn');
    if (pauseBtn) pauseBtn.addEventListener('click', togglePause);
    if (unlockBtn) unlockBtn.addEventListener('click', function () {
      safeInvoke(ROLE_LOCK, 'lock', 'setOpen', { open: true });
      addLog('info', t('已发送手动开锁指令'));
    });
    if (stopBtn) stopBtn.addEventListener('click', function () { finishGame(t('手动结束，设备已安全复位')); });

    window.addEventListener('pagehide', function () { stopAllOutputs(true); });
    window.addEventListener('beforeunload', function () { stopAllOutputs(true); });

    if (typeof DeviceAPI === 'undefined') {
      setText('statusText', t('未检测到 DeviceAPI，请从控制面板启动'));
      return;
    }

    await DeviceAPI.ready;
    mergeParams(DeviceAPI.params);
    rt.remainingSec = Math.max(1, Math.round(cfg.durationSec));
    rt.running = true;
    setText('statusText', t('运行中，等待传感器动作…'));

    if (typeof DeviceAPI.onSystemLog === 'function') {
      DeviceAPI.onSystemLog(function (entry) {
        if (entry && entry.level === 'warn') addLog('warn', entry.message || '');
      });
    }

    safeInvoke(ROLE_LOCK, 'lock', 'setOpen', { open: false });

    var sensor = DeviceAPI.device(ROLE_SENSOR);
    if (sensor && sensor.isMapped()) {
      try {
        var initVals = await sensor.readValue('distance');
        if (Array.isArray(initVals) && initVals.length > 0) onSensorValue(initVals[0], true);
      } catch (_) {}
      sensor.onValue('distance', function (val) { onSensorValue(val); });
    } else {
      addLog('warn', t('未映射主传感器，当前处于演示模式'));
    }

    rt.tickTimer = setInterval(function () {
      if (!rt.running || rt.paused || rt.ended) return;
      rt.remainingSec = Math.max(0, rt.remainingSec - 1);
      if (rt.remainingSec <= 0) {
        finishGame(t('时间到，游戏结束并安全复位'));
        return;
      }
      render();
    }, 1000);

    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
