// {{GAME_TITLE}} — 页面渲染器（GameRuntimeBridge 托管优先，无桥接时回退 DeviceAPI 自驱动）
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

  var hostBridge = (typeof window !== 'undefined' && window.GameRuntimeBridge) ? window.GameRuntimeBridge : null;
  var uiState = { running: false, paused: false, ended: false, authorized: true, lastLogKey: '' };
  var localTimer = null;

  function byId(id) { return document.getElementById(id); }
  function setText(id, val) { var el = byId(id); if (el) el.textContent = val == null ? '' : String(val); }
  function formatClock(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }

  function phaseLabel(phase) {
    switch (phase) {
      case 'ACTIVE': return t('运行中');
      case 'WARNING': return t('超限预警');
      case 'PUNISHING': return t('惩罚输出中');
      case 'COOLDOWN': return t('冷却恢复中');
      case 'PAUSED': return t('已暂停');
      case 'ENDED': return t('已结束');
      default: return t('准备就绪');
    }
  }

  function renderSnapshot(snap) {
    var root = byId('appRoot');
    if (!snap) {
      setText('statusText', t('等待连接宿主运行时…'));
      return;
    }
    uiState.running = !!snap.running;
    uiState.paused = !!snap.paused;
    uiState.ended = !!snap.ended;
    if (root) root.setAttribute('data-phase', String(snap.phase || 'IDLE'));

    setText('phaseBadge', phaseLabel(snap.phase));
    setText('statusText', snap.phase === 'WARNING' && snap.graceRemainingSec > 0
      ? t('读数超限，{n} 秒后触发惩罚', { n: snap.graceRemainingSec })
      : (snap.phase === 'COOLDOWN' && snap.cooldownRemainingSec > 0
        ? t('冷却恢复中（剩余 {n} 秒）', { n: snap.cooldownRemainingSec })
        : phaseLabel(snap.phase)));
    setText('sensorValue', snap.sensorValue != null ? String(snap.sensorValue) : '--');
    setText('thresholdValue', String(snap.targetThreshold || 60));
    setText('remainingClock', formatClock(snap.remainingSec));
    setText('punishCount', String(snap.punishCount || 0));
    setText('pauseBtnLabel', uiState.paused ? t('继续') : t('暂停'));

    document.querySelectorAll('[data-action]').forEach(function (btn) {
      var act = btn.getAttribute('data-action');
      btn.disabled = !uiState.authorized || ((!uiState.running || uiState.ended) && act !== 'unlock');
    });

    var ul = byId('logs');
    if (ul && Array.isArray(snap.logs)) {
      var key = snap.logs.length + ':' + (snap.logs[0] ? snap.logs[0].atMs + snap.logs[0].message : '');
      if (key !== uiState.lastLogKey) {
        uiState.lastLogKey = key;
        ul.innerHTML = '';
        snap.logs.slice(0, 15).forEach(function (entry) {
          var li = document.createElement('li');
          li.className = 'log-item log-' + String(entry.level || 'info');
          li.textContent = String(entry.message || '');
          ul.appendChild(li);
        });
      }
    }
  }

  function bindActions(dispatch) {
    document.querySelectorAll('[data-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.getAttribute('data-action');
        var delta = btn.getAttribute('data-delta');
        dispatch(act, delta !== null ? { delta: Number(delta) } : {});
      });
    });
  }

  function bootHosted() {
    if (typeof GameI18n !== 'undefined' && GameI18n.apply) GameI18n.apply();
    bindActions(function (act, payload) {
      if (!uiState.authorized) return;
      var target = act === 'togglePause' ? (uiState.paused ? 'resume' : 'pause') : act;
      hostBridge.sendAction(target, payload).catch(function () {});
    });
    hostBridge.onSnapshot(function (status, snapshot) {
      if (hostBridge.mode === 'remote') uiState.authorized = !status || status.authorized !== false;
      renderSnapshot(snapshot);
    });
    hostBridge.start();
  }

  function safeInvoke(role, cap, action, input) {
    if (typeof DeviceAPI === 'undefined') return;
    var dev = DeviceAPI.device(role);
    if (!dev || !dev.isMapped()) return;
    try { dev.invoke(cap, action, input || {}); } catch (_) {}
  }

  function stopFallbackOutputs() {
    if (localTimer) { clearInterval(localTimer); localTimer = null; }
    safeInvoke('punish', 'shock', 'stop', {});
    safeInvoke('motor', 'strength', 'stop', {});
    safeInvoke('lock', 'lock', 'setOpen', { open: true });
  }

  function applyEffects(effects) {
    if (!Array.isArray(effects)) return;
    effects.forEach(function (eff) {
      if (!eff || !eff.type) return;
      if (eff.type === 'device.set-strength') safeInvoke(eff.role || 'motor', 'strength', 'set', { value: eff.value });
      else if (eff.type === 'device.stop-strength') safeInvoke(eff.role || 'motor', 'strength', 'stop', {});
      else if (eff.type === 'device.shock-stop') safeInvoke(eff.role || 'punish', 'shock', 'stop', {});
      else if (eff.type === 'device.lock') safeInvoke(eff.role || 'lock', 'lock', 'setOpen', { open: !!eff.open });
      else if (eff.type === 'device.stop-all') stopFallbackOutputs();
      else if (eff.type === 'device.shock') {
        if (typeof DeviceAPI !== 'undefined' && DeviceAPI.log) {
          try { DeviceAPI.log('warn', '页面回退模式无宿主独立看门狗，已跳过电击输出'); } catch (_) {}
        }
      }
    });
  }

  async function bootFallback() {
    if (typeof GameI18n !== 'undefined' && GameI18n.apply) GameI18n.apply();
    var CoreCtor = globalThis.{{CORE_CLASS_NAME}};
    if (!CoreCtor) return;
    if (typeof DeviceAPI !== 'undefined' && DeviceAPI.ready) { try { await DeviceAPI.ready; } catch (_) {} }
    var core = new CoreCtor({ params: (typeof DeviceAPI !== 'undefined' && DeviceAPI.params) || {}, random: Math.random });
    function handle(res) { if (!res) return; applyEffects(res.effects); renderSnapshot(res.snapshot); }

    bindActions(function (act, payload) { handle(core.action(act, payload, Date.now())); });
    handle(core.start(Date.now()));

    if (typeof DeviceAPI !== 'undefined') {
      var sensor = DeviceAPI.device('sensor');
      if (sensor && sensor.isMapped()) {
        sensor.onValue('sphincterPressure', function (val) {
          handle(core.step({ nowMs: Date.now(), events: [{ type: 'device-property', role: 'sensor', deviceId: 'sensor', name: 'pressure', value: val }] }));
        });
      }
    }
    window.addEventListener('pagehide', stopFallbackOutputs);
    window.addEventListener('beforeunload', stopFallbackOutputs);
    localTimer = setInterval(function () {
      if (core.snapshot().ended) { stopFallbackOutputs(); return; }
      handle(core.step({ nowMs: Date.now(), events: [] }));
    }, 250);
  }

  function init() { if (hostBridge) bootHosted(); else bootFallback(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
