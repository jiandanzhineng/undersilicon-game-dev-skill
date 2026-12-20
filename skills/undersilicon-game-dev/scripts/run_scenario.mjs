#!/usr/bin/env node
/**
 * L2 虚拟设备自动调试器（纯 Node.js >= 18 ESM，零第三方依赖）
 *
 * CLI:
 *   node scripts/run_scenario.mjs <scenario.json> [--base-url http://127.0.0.1:5278] [--report <mdPath>] [--json] [--keep-devices]
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const DEFAULT_BASE_URL = 'http://127.0.0.1:5278';

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

export function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 按点路径从对象中读取值（如 "snapshot.phase"、"snapshot.logs.0.message"）
 */
export function getByPath(obj, dotPath) {
  if (!dotPath) return obj;
  const parts = String(dotPath).split('.').filter(Boolean);
  let cur = obj;
  for (const key of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[key];
  }
  return cur;
}

/**
 * 子集深度匹配：expected 中的每个字段都必须在 actual 中存在并匹配
 */
export function matchSubset(actual, expected) {
  if (expected === actual) return true;
  if (expected === null || expected === undefined) return actual === expected;
  if (typeof expected !== 'object') {
    return actual === expected;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length < expected.length) return false;
    return expected.every((item, idx) => matchSubset(actual[idx], item));
  }
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
  for (const [k, v] of Object.entries(expected)) {
    if (!Object.prototype.hasOwnProperty.call(actual, k)) return false;
    if (!matchSubset(actual[k], v)) return false;
  }
  return true;
}

/**
 * 校验 assertState 断言条件
 */
export function checkStateCondition(actual, step) {
  if (Object.prototype.hasOwnProperty.call(step, 'equals')) {
    if (isPlainObject(step.equals) || Array.isArray(step.equals)) {
      if (JSON.stringify(actual) !== JSON.stringify(step.equals)) {
        return { ok: false, reason: `期望等于 ${JSON.stringify(step.equals)}，实际为 ${JSON.stringify(actual)}` };
      }
    } else if (actual !== step.equals) {
      return { ok: false, reason: `期望等于 ${JSON.stringify(step.equals)}，实际为 ${JSON.stringify(actual)}` };
    }
  }
  if (Object.prototype.hasOwnProperty.call(step, 'notEquals')) {
    if (actual === step.notEquals) {
      return { ok: false, reason: `期望不等于 ${JSON.stringify(step.notEquals)}，实际相等` };
    }
  }
  if (Object.prototype.hasOwnProperty.call(step, 'gte')) {
    if (typeof actual !== 'number' || !(actual >= step.gte)) {
      return { ok: false, reason: `期望 >= ${step.gte}，实际为 ${JSON.stringify(actual)}` };
    }
  }
  if (Object.prototype.hasOwnProperty.call(step, 'lte')) {
    if (typeof actual !== 'number' || !(actual <= step.lte)) {
      return { ok: false, reason: `期望 <= ${step.lte}，实际为 ${JSON.stringify(actual)}` };
    }
  }
  if (Object.prototype.hasOwnProperty.call(step, 'gt')) {
    if (typeof actual !== 'number' || !(actual > step.gt)) {
      return { ok: false, reason: `期望 > ${step.gt}，实际为 ${JSON.stringify(actual)}` };
    }
  }
  if (Object.prototype.hasOwnProperty.call(step, 'lt')) {
    if (typeof actual !== 'number' || !(actual < step.lt)) {
      return { ok: false, reason: `期望 < ${step.lt}，实际为 ${JSON.stringify(actual)}` };
    }
  }
  if (Object.prototype.hasOwnProperty.call(step, 'contains')) {
    const ok = typeof actual === 'string'
      ? actual.includes(String(step.contains))
      : Array.isArray(actual)
        ? actual.some((item) => matchSubset(item, step.contains))
        : false;
    if (!ok) {
      return { ok: false, reason: `期望包含 ${JSON.stringify(step.contains)}，实际为 ${JSON.stringify(actual)}` };
    }
  }
  if (step.truthy === true && !actual) {
    return { ok: false, reason: `期望为真值，实际为 ${JSON.stringify(actual)}` };
  }
  if (step.truthy === false && !!actual) {
    return { ok: false, reason: `期望为假值，实际为 ${JSON.stringify(actual)}` };
  }
  if (step.falsy === true && !!actual) {
    return { ok: false, reason: `期望为假值，实际为 ${JSON.stringify(actual)}` };
  }
  return { ok: true };
}

/**
 * 极简后端 REST 客户端（纯 Node fetch）
 */
export class ApiClient {
  constructor(baseUrl = DEFAULT_BASE_URL) {
    this.baseUrl = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  }

  async request(method, pathname, body = undefined) {
    const url = `${this.baseUrl}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
    const opts = {
      method,
      headers: { Accept: 'application/json' },
    };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(url, opts);
    } catch (err) {
      throw new Error(`无法连接后端 ${url}: ${err.message}`);
    }
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (_) {
        data = text;
      }
    }
    if (!res.ok) {
      const msg = (data && typeof data === 'object' && (data.message || data.error))
        ? (data.message || data.error)
        : `HTTP ${res.status}`;
      const err = new Error(`${method} ${pathname} 失败 (${res.status}): ${msg}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // ---- 虚拟设备接口 ----
  listVirtualDevices() {
    return this.request('GET', '/api/virtual-devices');
  }

  createVirtualDevice({ id, type, properties = {} }) {
    return this.request('POST', '/api/virtual-devices', { id, type, properties });
  }

  deleteVirtualDevice(id) {
    return this.request('DELETE', `/api/virtual-devices/${encodeURIComponent(id)}`);
  }

  setDeviceProps(id, props) {
    return this.request('PUT', `/api/virtual-devices/${encodeURIComponent(id)}/properties`, props || {});
  }

  getDeviceProps(id) {
    return this.request('GET', `/api/virtual-devices/${encodeURIComponent(id)}/properties`);
  }

  emitDeviceMessage(id, msg) {
    return this.request('POST', `/api/virtual-devices/${encodeURIComponent(id)}/emit`, msg || {});
  }

  getDeviceCommands(id) {
    return this.request('GET', `/api/virtual-devices/${encodeURIComponent(id)}/commands`);
  }

  clearDeviceCommands(id) {
    return this.request('DELETE', `/api/virtual-devices/${encodeURIComponent(id)}/commands`);
  }

  // ---- HostRuntime 接口 ----
  getRuntimeStatus() {
    return this.request('GET', '/api/game-runtime/status');
  }

  startRuntime({ gameId, deviceMap, params, source = 'local' }) {
    return this.request('POST', '/api/game-runtime/start', { gameId, deviceMap, params, source });
  }

  sendRuntimeAction(action, payload = {}) {
    return this.request('POST', '/api/game-runtime/action', { action, payload });
  }

  setRuntimeParams(params) {
    return this.request('POST', '/api/game-runtime/params', { params });
  }

  stopRuntime(reason = 'scenario-stop') {
    return this.request('POST', '/api/game-runtime/stop', { reason });
  }
}

export function loadScenarioFile(filePath) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`剧本文件不存在: ${abs}`);
  }
  const raw = fs.readFileSync(abs, 'utf-8');
  const doc = JSON.parse(raw);
  if (!doc || typeof doc !== 'object') {
    throw new Error('剧本 JSON 顶层必须是对象');
  }
  if (!doc.gameId) {
    throw new Error('剧本缺少必填字段 gameId');
  }
  if (!Array.isArray(doc.scenarios) || doc.scenarios.length === 0) {
    throw new Error('剧本缺少非空 scenarios 数组');
  }
  return { absPath: abs, doc };
}

export function buildDeviceMap(devices = [], { omitRoles = [], overrideMap = null } = {}) {
  const omitted = new Set(Array.isArray(omitRoles) ? omitRoles : []);
  const map = {};
  for (const dev of devices) {
    if (!dev || !dev.role || !dev.id) continue;
    if (omitted.has(dev.role)) continue;
    if (!map[dev.role]) map[dev.role] = [];
    map[dev.role].push(dev.id);
  }
  if (isPlainObject(overrideMap)) {
    for (const [role, ids] of Object.entries(overrideMap)) {
      if (ids === null) {
        delete map[role];
      } else {
        map[role] = Array.isArray(ids) ? ids.slice() : [ids];
      }
    }
  }
  return map;
}

export async function setupVirtualDevices(api, devices = [], trackedIds = null) {
  const existing = await api.listVirtualDevices();
  const existingIds = new Set(Array.isArray(existing) ? existing.map((d) => d.id) : []);
  const createdIds = Array.isArray(trackedIds) ? trackedIds : [];
  const createdHere = [];

  try {
    for (const dev of devices) {
      if (!dev || !dev.id || !dev.type) {
        throw new Error(`虚拟设备配置缺少 id 或 type: ${JSON.stringify(dev)}`);
      }
      if (existingIds.has(dev.id)) {
        try {
          await api.deleteVirtualDevice(dev.id);
        } catch (err) {
          if (err?.status !== 404) {
            console.warn(`[WARN] 清理同名残留虚拟设备 ${dev.id} 失败: ${err.message}`);
          }
        }
      }
      await api.createVirtualDevice({
        id: dev.id,
        type: dev.type,
        properties: dev.properties || {},
      });
      createdIds.push(dev.id);
      createdHere.push(dev.id);
    }
  } catch (err) {
    if (createdHere.length > 0) {
      const rollbackErrors = await cleanupVirtualDevices(api, createdHere);
      for (const msg of rollbackErrors) {
        console.warn(`[WARN] 虚拟设备部分创建回滚失败: ${msg}`);
      }
      if (Array.isArray(trackedIds)) {
        for (const id of createdHere) {
          const idx = trackedIds.lastIndexOf(id);
          if (idx >= 0) trackedIds.splice(idx, 1);
        }
      }
    }
    throw err;
  }
  return createdIds;
}

export async function cleanupVirtualDevices(api, deviceIds = []) {
  const errors = [];
  for (const id of deviceIds) {
    try {
      await api.deleteVirtualDevice(id);
    } catch (err) {
      if (err.status !== 404) {
        errors.push(`删除虚拟设备 ${id} 失败: ${err.message}`);
      }
    }
  }
  return errors;
}

export async function resetDevicesState(api, devices = []) {
  for (const dev of devices) {
    if (!dev || !dev.id) continue;
    if (isPlainObject(dev.properties) && Object.keys(dev.properties).length > 0) {
      await api.setDeviceProps(dev.id, dev.properties);
    }
    await api.clearDeviceCommands(dev.id);
  }
}

export function formatWarnBlock(gameId, scenarioId, { expected, actual, evidence }) {
  return [
    `[WARN][${gameId}][${scenarioId}]`,
    `预期：${expected}`,
    `实际：${actual}`,
    `证据：${evidence}`,
  ].join('\n');
}

/**
 * 执行单条剧本步骤（L2 与 L3 共享核心步骤逻辑；L3 通过 hooks 注入 screenshot/assertDom/click）
 */
export async function executeStep(ctx, step, stepIndex) {
  const { api, devices, mode, hooks = {} } = ctx;
  const op = step && step.op;
  if (!op) {
    throw new Error(`步骤 #${stepIndex + 1} 缺少 op 字段`);
  }

  switch (op) {
    case 'wait': {
      const ms = Number(step.ms) || 0;
      await sleep(ms);
      return { ok: true, op, detail: `等待 ${ms}ms` };
    }

    case 'setProps': {
      if (!step.deviceId) throw new Error(`setProps 缺少 deviceId`);
      await api.setDeviceProps(step.deviceId, step.props || {});
      return { ok: true, op, detail: `设置 ${step.deviceId} 属性 ${JSON.stringify(step.props || {})}` };
    }

    case 'emit': {
      if (!step.deviceId) throw new Error(`emit 缺少 deviceId`);
      await api.emitDeviceMessage(step.deviceId, step.msg || {});
      return { ok: true, op, detail: `向 ${step.deviceId} 注入消息 ${JSON.stringify(step.msg || {})}` };
    }

    case 'action': {
      if (!step.action) throw new Error(`action 缺少 action 名称`);
      await api.sendRuntimeAction(step.action, step.payload || {});
      return { ok: true, op, detail: `发送动作 ${step.action}(${JSON.stringify(step.payload || {})})` };
    }

    case 'setParams': {
      await api.setRuntimeParams(step.params || {});
      return { ok: true, op, detail: `更新参数 ${JSON.stringify(step.params || {})}` };
    }

    case 'clearCommands': {
      if (step.deviceId === '*' || !step.deviceId) {
        for (const dev of devices) {
          await api.clearDeviceCommands(dev.id);
        }
        return { ok: true, op, detail: '清空全部虚拟设备命令记录' };
      }
      await api.clearDeviceCommands(step.deviceId);
      return { ok: true, op, detail: `清空 ${step.deviceId} 命令记录` };
    }

    case 'stop': {
      if (mode === 'host') {
        await api.stopRuntime(step.reason || 'scenario-stop');
        return { ok: true, op, detail: `停止 HostRuntime (reason=${step.reason || 'scenario-stop'})` };
      }
      return { ok: true, op, detail: 'page 模式跳过 host stop' };
    }

    case 'assertState': {
      const timeoutMs = Number(step.timeoutMs ?? 3000);
      const pollMs = Number(step.pollMs ?? 100);
      const deadline = Date.now() + timeoutMs;
      let lastStatus = null;
      let lastActual = undefined;
      let lastReason = '';

      while (true) {
        lastStatus = await api.getRuntimeStatus();
        lastActual = getByPath(lastStatus, step.path);
        const check = checkStateCondition(lastActual, step);
        if (check.ok) {
          return {
            ok: true,
            op,
            detail: `assertState(${step.path}) 满足，当前值=${JSON.stringify(lastActual)}`,
            actual: lastActual,
          };
        }
        lastReason = check.reason;
        if (Date.now() >= deadline) break;
        await sleep(pollMs);
      }

      const expectedDesc = step.expect || `${step.path} 满足 ${JSON.stringify(
        Object.fromEntries(
          Object.entries(step).filter(([k]) => ['equals', 'notEquals', 'gte', 'lte', 'gt', 'lt', 'contains', 'truthy', 'falsy'].includes(k)),
        ),
      )}`;
      return {
        ok: false,
        op,
        expected: expectedDesc,
        actual: `${step.path}=${JSON.stringify(lastActual)}（${lastReason}）`,
        evidence: `GET /api/game-runtime/status -> phase=${lastStatus?.snapshot?.phase ?? 'null'}, running=${lastStatus?.running}, shockCount=${lastStatus?.snapshot?.shockCount ?? 'n/a'}`,
      };
    }

    case 'assertCommands': {
      if (!step.deviceId) throw new Error('assertCommands 缺少 deviceId');
      const timeoutMs = Number(step.timeoutMs ?? 2500);
      const pollMs = Number(step.pollMs ?? 100);
      const match = step.match || {};
      const hasExact = step.exactCount !== undefined;
      const minCount = hasExact ? Number(step.exactCount) : (step.minCount !== undefined ? Number(step.minCount) : 1);
      const maxCount = hasExact ? Number(step.exactCount) : (step.maxCount !== undefined ? Number(step.maxCount) : Infinity);
      const deadline = Date.now() + timeoutMs;

      let cmds = [];
      let matched = [];

      while (true) {
        cmds = await api.getDeviceCommands(step.deviceId);
        if (!Array.isArray(cmds)) cmds = [];
        matched = cmds.filter((c) => matchSubset(c, match));

        // 已超过 maxCount，立刻判失败
        if (matched.length > maxCount) {
          return {
            ok: false,
            op,
            expected: step.expect || `${step.deviceId} 匹配 ${JSON.stringify(match)} 次数 ∈ [${minCount}, ${maxCount}]`,
            actual: `实际匹配 ${matched.length} 次（超出上限 ${maxCount}）`,
            evidence: `GET /api/virtual-devices/${step.deviceId}/commands 共 ${cmds.length} 条，命中=${JSON.stringify(matched.slice(-5))}`,
          };
        }

        // 若 minCount === 0（断言未触发），需等到超时窗口结束以确认期间一直未出现
        if (minCount > 0 && matched.length >= minCount) {
          if (Number(step.settleMs) > 0) {
            await sleep(Number(step.settleMs));
            cmds = await api.getDeviceCommands(step.deviceId);
            matched = (Array.isArray(cmds) ? cmds : []).filter((c) => matchSubset(c, match));
            if (matched.length > maxCount) {
              return {
                ok: false,
                op,
                expected: step.expect || `${step.deviceId} 匹配 ${JSON.stringify(match)} 次数 ∈ [${minCount}, ${maxCount}]`,
                actual: `静置校验后实际匹配 ${matched.length} 次（超出上限 ${maxCount}）`,
                evidence: `commands=${JSON.stringify(matched.slice(-5))}`,
              };
            }
          }
          return {
            ok: true,
            op,
            detail: `assertCommands(${step.deviceId}) 命中 ${matched.length} 次`,
            count: matched.length,
          };
        }

        if (Date.now() >= deadline) break;
        await sleep(pollMs);
      }

      if (matched.length >= minCount && matched.length <= maxCount) {
        return {
          ok: true,
          op,
          detail: `assertCommands(${step.deviceId}) 命中 ${matched.length} 次（范围 [${minCount}, ${maxCount === Infinity ? '∞' : maxCount}]）`,
          count: matched.length,
        };
      }

      return {
        ok: false,
        op,
        expected: step.expect || `${step.deviceId} 匹配 ${JSON.stringify(match)} 次数 ∈ [${minCount}, ${maxCount === Infinity ? '∞' : maxCount}]`,
        actual: `实际匹配 ${matched.length} 次`,
        evidence: `GET /api/virtual-devices/${step.deviceId}/commands 共 ${cmds.length} 条，最近命令=${JSON.stringify(cmds.slice(-5))}`,
      };
    }

    case 'screenshot': {
      if (typeof hooks.screenshot === 'function') {
        return await hooks.screenshot(step, ctx);
      }
      return { ok: true, op, skipped: true, detail: `L2 模式跳过 screenshot (${step.name || 'unnamed'})` };
    }

    case 'assertDom': {
      if (typeof hooks.assertDom === 'function') {
        return await hooks.assertDom(step, ctx);
      }
      return { ok: true, op, skipped: true, detail: `L2 模式跳过 assertDom (${step.selector || ''})` };
    }

    case 'click': {
      if (typeof hooks.click === 'function') {
        return await hooks.click(step, ctx);
      }
      return { ok: true, op, skipped: true, detail: `L2 模式跳过 click (${step.selector || ''})` };
    }

    default:
      throw new Error(`不支持的步骤操作 op="${op}"`);
  }
}

export async function runScenarioSuite(doc, options = {}) {
  const baseUrl = options.baseUrl || DEFAULT_BASE_URL;
  const keepDevices = !!options.keepDevices;
  const hooks = options.hooks || {};
  const api = new ApiClient(baseUrl);
  const mode = doc.mode || 'host';
  const devices = Array.isArray(doc.devices) ? doc.devices : [];

  const startedAt = new Date();
  const createdIds = [];
  const cleanupWarnings = [];
  const results = [];

  // 1. 连通性检查
  try {
    await api.listVirtualDevices();
  } catch (err) {
    throw new Error(`后端连通性检查失败 (${baseUrl}/api/virtual-devices): ${err.message}`);
  }

  try {
    // 若上一次残留有运行中的 host 会话，先停掉
    if (mode === 'host') {
      const st = await api.getRuntimeStatus().catch(() => null);
      if (st && st.running) {
        await api.stopRuntime('pre-scenario-cleanup').catch((err) => {
          console.warn(`[WARN] 清理前置运行中会话失败: ${err.message}`);
        });
      }
    }

    await setupVirtualDevices(api, devices, createdIds);

    for (let scIdx = 0; scIdx < doc.scenarios.length; scIdx++) {
      const scenario = doc.scenarios[scIdx];
      const nextScenario = doc.scenarios[scIdx + 1];
      const shouldStopAfter = !nextScenario || nextScenario.resetBetween !== false;
      const scId = scenario.id || `T${String(results.length + 1).padStart(2, '0')}`;
      const scName = scenario.name || scId;
      const scStart = Date.now();
      const stepLogs = [];
      let status = 'PASS';
      let warn = null;

      try {
        const resetBetween = scenario.resetBetween !== false;
        const scDeviceMap = buildDeviceMap(devices, {
          omitRoles: scenario.omitRoles,
          overrideMap: scenario.deviceMap,
        });
        const scParams = {
          ...(isPlainObject(doc.params) ? doc.params : {}),
          ...(isPlainObject(scenario.params) ? scenario.params : {}),
        };

        if (resetBetween) {
          if (mode === 'host') {
            const st = await api.getRuntimeStatus().catch(() => null);
            if (st && st.running) {
              await api.stopRuntime('scenario-reset').catch((err) => {
                console.warn(`[WARN] 场景重置前停止会话失败: ${err.message}`);
              });
            }
          }
          await resetDevicesState(api, devices);
          if (mode === 'host') {
            await api.startRuntime({
              gameId: doc.gameId,
              deviceMap: scDeviceMap,
              params: scParams,
            });
          }
        } else if (scIdx === 0 && mode === 'host') {
          await api.startRuntime({
            gameId: doc.gameId,
            deviceMap: scDeviceMap,
            params: scParams,
          });
        }

        if (typeof hooks.beforeScenario === 'function') {
          await hooks.beforeScenario({
            api,
            doc,
            scenario,
            scenarioId: scId,
            mode,
            deviceMap: scDeviceMap,
            params: scParams,
            resetBetween,
          });
        }

        const steps = Array.isArray(scenario.steps) ? scenario.steps : [];
        for (let i = 0; i < steps.length; i++) {
          const step = steps[i];
          const res = await executeStep(
            { api, doc, scenario, scenarioId: scId, devices, mode, deviceMap: scDeviceMap, params: scParams, hooks },
            step,
            i,
          );
          stepLogs.push({ index: i + 1, ...res });
          if (!res.ok) {
            status = 'WARN';
            warn = {
              expected: res.expected || '步骤断言通过',
              actual: res.actual || '断言失败',
              evidence: res.evidence || `step #${i + 1} (${step.op})`,
              formatted: formatWarnBlock(doc.gameId, scId, {
                expected: res.expected || '步骤断言通过',
                actual: res.actual || '断言失败',
                evidence: res.evidence || `step #${i + 1} (${step.op})`,
              }),
            };
            break;
          }
        }
      } catch (err) {
        status = 'WARN';
        warn = {
          expected: '场景步骤正常执行完毕',
          actual: `抛出异常: ${err.message}`,
          evidence: err.stack ? String(err.stack).split('\n').slice(0, 3).join(' | ') : String(err),
          formatted: formatWarnBlock(doc.gameId, scId, {
            expected: '场景步骤正常执行完毕',
            actual: `抛出异常: ${err.message}`,
            evidence: err.stack ? String(err.stack).split('\n').slice(0, 2).join(' | ') : String(err),
          }),
        };
      } finally {
        if (mode === 'host' && shouldStopAfter) {
          const st = await api.getRuntimeStatus().catch(() => null);
          if (st && st.running) {
            await api.stopRuntime('scenario-end').catch((err) => {
              console.warn(`[WARN] 场景 ${scId} 结束停止会话失败: ${err.message}`);
            });
          }
        }
        if (typeof hooks.afterScenario === 'function') {
          await hooks.afterScenario({ api, doc, scenario, scenarioId: scId, status });
        }
      }

      results.push({
        id: scId,
        name: scName,
        principles: Array.isArray(scenario.principles) ? scenario.principles : [],
        status,
        durationMs: Date.now() - scStart,
        steps: stepLogs,
        warn,
      });
    }
  } finally {
    if (mode === 'host') {
      const st = await api.getRuntimeStatus().catch(() => null);
      if (st && st.running) {
        await api.stopRuntime('suite-finally').catch((err) => {
          const msg = `收尾停止 HostRuntime 失败: ${err.message}`;
          cleanupWarnings.push(msg);
          console.warn(`[WARN] ${msg}`);
        });
      }
    }
    if (!keepDevices && createdIds.length > 0) {
      const errs = await cleanupVirtualDevices(api, createdIds);
      for (const msg of errs) {
        cleanupWarnings.push(msg);
        console.warn(`[WARN] ${msg}`);
      }
    }
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const warned = results.filter((r) => r.status !== 'PASS').length;

  return {
    gameId: doc.gameId,
    mode,
    baseUrl,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    total: results.length,
    passed,
    warned,
    ok: warned === 0,
    keepDevices,
    cleanupWarnings,
    results,
  };
}

export function formatMarkdownReport(summary) {
  const lines = [];
  lines.push(`# L2 虚拟设备场景测试报告 — ${summary.gameId}`);
  lines.push('');
  lines.push(`- **游戏 ID**：\`${summary.gameId}\``);
  lines.push(`- **运行模式**：\`${summary.mode}\``);
  lines.push(`- **后端地址**：\`${summary.baseUrl}\``);
  lines.push(`- **执行时间**：${summary.startedAt} ~ ${summary.finishedAt}`);
  lines.push(`- **总体结论**：${summary.ok ? 'PASS' : 'WARN'}（通过 ${summary.passed}/${summary.total}，警告 ${summary.warned}）`);
  lines.push('');
  lines.push('## 场景汇总');
  lines.push('');
  lines.push('| 编号 | 场景名称 | 覆盖原则 | 耗时 | 结论 |');
  lines.push('|------|----------|----------|------|------|');
  for (const r of summary.results) {
    const p = r.principles.length ? r.principles.join(', ') : '-';
    lines.push(`| ${r.id} | ${r.name} | ${p} | ${r.durationMs}ms | **${r.status}** |`);
  }
  lines.push('');
  lines.push('## 逐场景详情');
  lines.push('');
  for (const r of summary.results) {
    lines.push(`### ${r.id}：${r.name}（${r.status}）`);
    lines.push('');
    for (const s of r.steps) {
      const mark = s.ok ? (s.skipped ? 'SKIP' : 'OK') : 'FAIL';
      lines.push(`- [${mark}] Step ${s.index} (\`${s.op}\`): ${s.detail || s.actual || ''}`);
    }
    if (r.warn) {
      lines.push('');
      lines.push('```text');
      lines.push(r.warn.formatted);
      lines.push('```');
    }
    lines.push('');
  }
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const opts = {
    scenarioPath: '',
    baseUrl: DEFAULT_BASE_URL,
    reportPath: '',
    json: false,
    keepDevices: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      opts.help = true;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--keep-devices') {
      opts.keepDevices = true;
    } else if (a === '--base-url' && argv[i + 1]) {
      opts.baseUrl = argv[++i];
    } else if (a.startsWith('--base-url=')) {
      opts.baseUrl = a.slice('--base-url='.length);
    } else if (a === '--report' && argv[i + 1]) {
      opts.reportPath = argv[++i];
    } else if (a.startsWith('--report=')) {
      opts.reportPath = a.slice('--report='.length);
    } else if (!a.startsWith('-') && !opts.scenarioPath) {
      opts.scenarioPath = a;
    } else {
      throw new Error(`未知参数: ${a}`);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`用法:
  node scripts/run_scenario.mjs <scenario.json> [选项]

选项:
  --base-url <url>   后端地址（默认 ${DEFAULT_BASE_URL}）
  --report <mdPath>  输出 Markdown 测试报告路径
  --json             以 JSON 格式输出结果到 stdout
  --keep-devices     测试结束后保留虚拟设备（默认自动清理）
  -h, --help         显示帮助`);
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
    printHelp();
    process.exit(2);
  }
  if (opts.help || !opts.scenarioPath) {
    printHelp();
    process.exit(opts.help ? 0 : 2);
  }

  let loaded;
  try {
    loaded = loadScenarioFile(opts.scenarioPath);
  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
    process.exit(2);
  }

  let summary;
  try {
    summary = await runScenarioSuite(loaded.doc, {
      baseUrl: opts.baseUrl,
      keepDevices: opts.keepDevices,
    });
  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
    process.exit(1);
  }

  if (opts.reportPath) {
    const absReport = path.resolve(opts.reportPath);
    fs.mkdirSync(path.dirname(absReport), { recursive: true });
    fs.writeFileSync(absReport, formatMarkdownReport(summary), 'utf-8');
  }

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`\n=== L2 虚拟设备测试汇总: ${summary.gameId} (${summary.mode}) ===`);
    for (const r of summary.results) {
      console.log(`  [${r.status}] ${r.id} ${r.name} (${r.durationMs}ms)`);
      if (r.warn) {
        console.log(r.warn.formatted);
      }
    }
    console.log(`总计: ${summary.passed}/${summary.total} PASS, ${summary.warned} WARN`);
    if (opts.reportPath) {
      console.log(`Markdown 报告已写入: ${path.resolve(opts.reportPath)}`);
    }
  }

  process.exit(summary.ok ? 0 : 1);
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  main();
}
