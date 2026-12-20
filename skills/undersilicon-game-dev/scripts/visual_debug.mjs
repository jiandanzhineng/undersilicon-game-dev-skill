#!/usr/bin/env node
/**
 * L3 画面自动调试与分阶段截图验收器（纯 Node.js >= 18 ESM，零第三方依赖）
 *
 * 双模式连接浏览器：
 *   1. 默认无头模式（不传 --cdp）：自动探测本机 Chrome / Edge，临时 profile 启动无头实例，退出自动关闭并清理。
 *   2. Electron / 远端 CDP 模式（传 --cdp http://127.0.0.1:9224）：直接附着目标页面，退出时不杀宿主进程。
 *
 * CLI:
 *   node scripts/visual_debug.mjs <scenario.json> [--base-url http://127.0.0.1:5278] [--cdp <httpUrl>]
 *     [--out-dir <dir>] [--report <mdPath>] [--browser-path <exe>] [--width 1280] [--height 860]
 *     [--keep-devices] [--json]
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import {
  DEFAULT_BASE_URL,
  formatWarnBlock,
  loadScenarioFile,
  runScenarioSuite,
  sleep,
} from './run_scenario.mjs';

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 860;
const BRIDGE_INTERNAL_HEADER = 'x-control-panel-bridge-internal';

/**
 * 严格校验截图单文件名与目录边界，禁止目录穿越（..、/、\、盘符与控制字符）
 */
export function resolveSafeScreenshotPath(outDir, stepName, fallbackScenarioId, index) {
  const resolvedOutDir = path.resolve(outDir);
  let candidate;
  if (stepName !== undefined && stepName !== null && String(stepName).trim() !== '') {
    candidate = String(stepName).trim();
  } else {
    const safeScId = String(fallbackScenarioId || 'shot')
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'shot';
    candidate = `${safeScId}-${index}.png`;
  }

  if (
    candidate.includes('/')
    || candidate.includes('\\')
    || candidate.includes('..')
    || candidate.includes(':')
    || /[\x00-\x1f<>|"?*]/.test(candidate)
    || candidate === '.'
    || path.basename(candidate) !== candidate
  ) {
    throw new Error(`非法截图文件名（禁止路径穿越或目录分隔符）: ${JSON.stringify(candidate)}`);
  }

  const fileName = candidate.toLowerCase().endsWith('.png') ? candidate : `${candidate}.png`;
  const resolvedPath = path.resolve(resolvedOutDir, fileName);
  const rel = path.relative(resolvedOutDir, resolvedPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes('/') || rel.includes('\\')) {
    throw new Error(`截图目标路径越界: ${resolvedPath}`);
  }
  return { fileName, filePath: resolvedPath };
}

function isFaviconNoise(text) {
  const s = String(text || '').toLowerCase();
  return s.includes('favicon.ico') && (s.includes('404') || s.includes('not found') || s.includes('failed to load resource'));
}

/**
 * 探测本机 Chrome / Edge 可执行路径
 */
export function detectBrowserExecutable(explicitPath = '') {
  const candidates = [];
  if (explicitPath) candidates.push(explicitPath);
  if (process.env.BROWSER_PATH) candidates.push(process.env.BROWSER_PATH);
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);

  if (process.platform === 'win32') {
    const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
    const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = process.env.LOCALAPPDATA || '';
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pfx86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      localApp ? path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      path.join(pfx86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      localApp ? path.join(localApp, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '',
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
      '/snap/bin/chromium',
    );
  }

  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

async function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

/**
 * 最小 RFC 6455 WebSocket 客户端（Node 18/20 无全局 WebSocket 时的零依赖回退）
 */
function createFallbackWebSocket(wsUrl) {
  const u = new URL(wsUrl);
  const key = crypto.randomBytes(16).toString('base64');
  const listeners = { open: [], message: [], close: [], error: [] };
  let socket = null;
  let closed = false;
  let recvBuf = Buffer.alloc(0);
  let fragOpcode = 0;
  let fragChunks = [];

  const emit = (type, evt) => {
    for (const fn of listeners[type] || []) {
      try { fn(evt); } catch (_) {}
    }
  };

  const sendFrame = (opcode, payloadBuf) => {
    if (!socket || closed) return;
    const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || '');
    const len = payload.length;
    const mask = crypto.randomBytes(4);
    let header;
    if (len < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
      mask.copy(header, 2);
    } else if (len < 65536) {
      header = Buffer.alloc(8);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
      mask.copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
      mask.copy(header, 10);
    }
    const masked = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3];
    socket.write(Buffer.concat([header, masked]));
  };

  const parseFrames = () => {
    while (recvBuf.length >= 2) {
      const b0 = recvBuf[0];
      const b1 = recvBuf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (recvBuf.length < 4) return;
        len = recvBuf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (recvBuf.length < 10) return;
        len = Number(recvBuf.readBigUInt64BE(2));
        offset = 10;
      }
      if (masked) offset += 4;
      if (recvBuf.length < offset + len) return;
      let payload = recvBuf.subarray(offset, offset + len);
      if (masked) {
        const m = recvBuf.subarray(offset - 4, offset);
        const unmasked = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ m[i & 3];
        payload = unmasked;
      }
      recvBuf = recvBuf.subarray(offset + len);

      if (opcode === 0x8) {
        if (!closed) {
          closed = true;
          try { socket.end(); } catch (_) {}
          emit('close', {});
        }
        return;
      }
      if (opcode === 0x9) {
        sendFrame(0xA, payload);
        continue;
      }
      if (opcode === 0xA) continue;

      if (opcode !== 0) {
        fragOpcode = opcode;
        fragChunks = [payload];
      } else {
        fragChunks.push(payload);
      }
      if (fin) {
        const full = fragChunks.length === 1 ? fragChunks[0] : Buffer.concat(fragChunks);
        fragChunks = [];
        if (fragOpcode === 0x1) {
          emit('message', { data: full.toString('utf8') });
        }
      }
    }
  };

  const req = http.request({
    hostname: u.hostname,
    port: Number(u.port) || 80,
    path: `${u.pathname}${u.search}`,
    method: 'GET',
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': key,
    },
  });

  req.on('upgrade', (_res, sock, head) => {
    socket = sock;
    if (head && head.length) {
      recvBuf = Buffer.concat([recvBuf, head]);
    }
    sock.on('data', (chunk) => {
      recvBuf = Buffer.concat([recvBuf, chunk]);
      parseFrames();
    });
    sock.on('close', () => {
      if (!closed) {
        closed = true;
        emit('close', {});
      }
    });
    sock.on('error', (err) => emit('error', err));
    emit('open', {});
    if (recvBuf.length) parseFrames();
  });
  req.on('error', (err) => emit('error', err));
  req.end();

  return {
    addEventListener(type, fn) {
      if (listeners[type]) listeners[type].push(fn);
    },
    send(text) {
      sendFrame(0x1, Buffer.from(String(text), 'utf8'));
    },
    close() {
      if (closed) return;
      closed = true;
      try { sendFrame(0x8, Buffer.alloc(0)); } catch (_) {}
      try { socket?.end(); } catch (_) {}
    },
  };
}

/**
 * 极简 CDP 客户端（纯原生 WebSocket + JSON-RPC）
 */
export class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();
  }

  async connect(timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`CDP WebSocket 连接超时: ${this.wsUrl}`)), timeoutMs);
      const ws = typeof globalThis.WebSocket === 'function'
        ? new globalThis.WebSocket(this.wsUrl)
        : createFallbackWebSocket(this.wsUrl);
      this.ws = ws;

      let settled = false;
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        settled = true;
        resolve();
      });
      ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(new Error(`CDP WebSocket 连接失败: ${err?.message || 'error'}`));
        }
      });
      ws.addEventListener('close', () => {
        for (const { reject: rej } of this.pending.values()) {
          rej(new Error('CDP 连接已关闭'));
        }
        this.pending.clear();
      });
      ws.addEventListener('message', (evt) => {
        let msg;
        try {
          msg = JSON.parse(typeof evt.data === 'string' ? evt.data : String(evt.data));
        } catch (_) {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method} 失败: ${msg.error.message || JSON.stringify(msg.error)}`));
          } else {
            entry.resolve(msg.result || {});
          }
          return;
        }
        if (msg.method) {
          const handlers = this.eventHandlers.get(msg.method);
          if (handlers) {
            for (const fn of handlers) {
              try { fn(msg.params || {}); } catch (_) {}
            }
          }
        }
      });
    });
  }

  on(method, fn) {
    if (!this.eventHandlers.has(method)) this.eventHandlers.set(method, new Set());
    this.eventHandlers.get(method).add(fn);
    return () => this.eventHandlers.get(method)?.delete(fn);
  }

  send(method, params = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} 超时 (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async evaluate(expression, { awaitPromise = true } = {}) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
    });
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS eval error';
      throw new Error(`页面脚本执行异常: ${desc}`);
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    try { this.ws?.close(); } catch (_) {}
    this.ws = null;
  }
}

async function fetchCdpTargets(cdpHttpBase) {
  const base = String(cdpHttpBase).replace(/\/+$/, '');
  for (const suffix of ['/json/list', '/json']) {
    try {
      const res = await fetch(`${base}${suffix}`);
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list)) return list;
      }
    } catch (_) {}
  }
  return null;
}

async function createNewCdpPage(cdpHttpBase) {
  const base = String(cdpHttpBase).replace(/\/+$/, '');
  for (const method of ['PUT', 'GET']) {
    try {
      const res = await fetch(`${base}/json/new?about:blank`, { method });
      if (res.ok) {
        const target = await res.json();
        if (target && target.webSocketDebuggerUrl) return target;
      }
    } catch (_) {}
  }
  return null;
}

function pickTarget(targets, { gamePath = '', gameId = '' } = {}) {
  const list = Array.isArray(targets) ? targets : [];
  const usable = list.filter((t) =>
    t && t.webSocketDebuggerUrl
    && (t.type === 'page' || t.type === 'webview')
    && !String(t.url || '').startsWith('devtools://')
    && !String(t.url || '').startsWith('chrome-extension://'),
  );
  if (gamePath) {
    const byPath = usable.find((t) => String(t.url || '').includes(gamePath));
    if (byPath) return byPath;
  }
  if (gameId) {
    const byId = usable.find((t) => String(t.url || '').includes(gameId));
    if (byId) return byId;
  }
  return usable[0] || null;
}

async function launchHeadlessBrowser({ browserPath, width, height }) {
  const exe = detectBrowserExecutable(browserPath);
  if (!exe) {
    throw new Error('未自动找到 Chrome 或 Edge，请通过 --browser-path 指定浏览器可执行文件路径，或使用 --cdp 附着已有浏览器');
  }
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'us-visual-debug-'));
  const port = await findFreePort();
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-extensions',
    '--mute-audio',
    `--window-size=${width},${height}`,
    `--user-data-dir=${tmpProfile}`,
    `--remote-debugging-port=${port}`,
    'about:blank',
  ];
  if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
    args.push('--no-sandbox');
  }

  const child = spawn(exe, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  let stderrTail = '';
  child.stderr?.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000);
  });

  const cdpBase = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  let target = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`无头浏览器提前退出 (code=${child.exitCode}): ${stderrTail.trim()}`);
    }
    const targets = await fetchCdpTargets(cdpBase);
    target = pickTarget(targets);
    if (target) break;
    await sleep(150);
  }
  if (!target) {
    target = await createNewCdpPage(cdpBase);
  }
  if (!target) {
    try { child.kill(); } catch (_) {}
    throw new Error(`等待无头浏览器 CDP 就绪超时 (${cdpBase})。stderr: ${stderrTail.trim()}`);
  }

  const cleanup = async () => {
    if (child && child.exitCode === null) {
      try { child.kill('SIGTERM'); } catch (_) {}
      const waitEnd = Date.now() + 3000;
      while (child.exitCode === null && Date.now() < waitEnd) {
        await sleep(100);
      }
      if (child.exitCode === null) {
        try { child.kill('SIGKILL'); } catch (_) {}
        await sleep(200);
      }
    }
    for (let i = 0; i < 6; i++) {
      try {
        fs.rmSync(tmpProfile, { recursive: true, force: true });
        break;
      } catch (_) {
        await sleep(150);
      }
    }
  };

  return { exe, cdpBase, target, child, tmpProfile, cleanup };
}

async function attachRemoteCdp(cdpHttpUrl, { gamePath, gameId }) {
  const targets = await fetchCdpTargets(cdpHttpUrl);
  if (!targets) {
    throw new Error(`无法访问 CDP 接口: ${cdpHttpUrl}/json`);
  }
  let target = pickTarget(targets, { gamePath, gameId });
  if (!target) {
    target = await createNewCdpPage(cdpHttpUrl);
  }
  if (!target || !target.webSocketDebuggerUrl) {
    throw new Error(`CDP (${cdpHttpUrl}) 未找到可调试页面目标`);
  }
  return { cdpBase: cdpHttpUrl, target, cleanup: async () => {} };
}

function buildGameUrl({ baseUrl, gamePath, mode, deviceMap, params }) {
  const cleanBase = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const relPath = gamePath.startsWith('/') ? gamePath : `/${gamePath}`;
  const u = new URL(`${cleanBase}${relPath}`);
  if (mode === 'host') {
    u.searchParams.set('runtime', 'host');
  } else {
    u.searchParams.set('deviceMap', JSON.stringify(deviceMap || {}));
    u.searchParams.set('params', JSON.stringify(params || {}));
  }
  return u.toString();
}

async function navigateAndWait(cdp, url, timeoutMs = 12000) {
  let loaded = false;
  let resolveLoad = null;
  const loadPromise = new Promise((res) => { resolveLoad = res; });
  const off = cdp.on('Page.loadEventFired', () => {
    loaded = true;
    resolveLoad?.();
  });
  try {
    await cdp.send('Page.navigate', { url });
    await Promise.race([loadPromise, sleep(timeoutMs)]);
    if (!loaded) {
      await sleep(300);
    }
    // 等待 SSE 首帧或页面初次渲染稳定
    await sleep(350);
  } finally {
    off();
  }
}

async function inspectPageState(cdp) {
  return cdp.evaluate(`(() => {
    const text = (id) => {
      const el = document.getElementById(id);
      return el ? String(el.textContent || '').trim() : null;
    };
    const root = document.getElementById('appRoot') || document.body;
    const bodyText = String(document.body?.innerText || '').trim();
    const canvases = Array.from(document.querySelectorAll('canvas'));
    const nonZeroCanvases = canvases.filter((c) => {
      const r = c.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).length;
    return {
      title: document.title || '',
      url: location.href,
      readyState: document.readyState,
      dataPhase: root ? root.getAttribute('data-phase') : null,
      phaseBadge: text('phaseBadge'),
      statusText: text('statusText'),
      hrValue: text('hrValue'),
      lockBadge: text('lockBadge'),
      shockCountValue: text('shockCountValue'),
      bodyTextLength: bodyText.length,
      canvasCount: nonZeroCanvases,
      isBlank: bodyText.length === 0 && nonZeroCanvases === 0,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  })()`);
}

function formatVisualReport(summary, reportPath) {
  const reportDir = path.dirname(path.resolve(reportPath));
  const lines = [];
  lines.push(`# L3 画面自动调试与分阶段截图验收报告 — ${summary.gameId}`);
  lines.push('');
  lines.push(`- **游戏 ID**：\`${summary.gameId}\``);
  lines.push(`- **运行模式**：\`${summary.mode}\``);
  lines.push(`- **后端地址**：\`${summary.baseUrl}\``);
  lines.push(`- **浏览器模式**：${summary.browser.mode === 'cdp-attach' ? `CDP 附着 (${summary.browser.cdpUrl})` : `无头浏览器 (${summary.browser.executable})`}`);
  lines.push(`- **视口尺寸**：${summary.viewport.width} × ${summary.viewport.height}`);
  lines.push(`- **执行时间**：${summary.startedAt} ~ ${summary.finishedAt}`);
  lines.push(`- **总体结论**：${summary.ok ? 'PASS' : 'WARN'}（场景通过 ${summary.passed}/${summary.total}，警告 ${summary.warned}，截图 ${summary.screenshots.length} 张，未捕获异常 ${summary.totalExceptions}，控制台错误 ${summary.totalConsoleErrors}）`);
  lines.push('');
  lines.push('## 场景汇总');
  lines.push('');
  lines.push('| 编号 | 场景名称 | 覆盖原则 | 截图 | 异常/报错 | 耗时 | 结论 |');
  lines.push('|------|----------|----------|------|-----------|------|------|');
  for (const r of summary.results) {
    const p = r.principles.length ? r.principles.join(', ') : '-';
    const scShots = summary.screenshots.filter((s) => s.scenarioId === r.id).length;
    const errs = (r.visual?.exceptions?.length || 0) + (r.visual?.consoleErrors?.length || 0);
    lines.push(`| ${r.id} | ${r.name} | ${p} | ${scShots} | ${errs} | ${r.durationMs}ms | **${r.status}** |`);
  }
  lines.push('');
  lines.push('## 分阶段截图与状态对照');
  lines.push('');
  for (const r of summary.results) {
    lines.push(`### ${r.id}：${r.name}（${r.status}）`);
    lines.push('');
    for (const s of r.steps) {
      const mark = s.ok ? (s.skipped ? 'SKIP' : 'OK') : 'FAIL';
      lines.push(`- [${mark}] Step ${s.index} (\`${s.op}\`): ${s.detail || s.actual || ''}`);
    }
    const scShots = summary.screenshots.filter((s) => s.scenarioId === r.id);
    if (scShots.length > 0) {
      lines.push('');
      for (const shot of scShots) {
        const rel = path.relative(reportDir, shot.filePath).replace(/\\/g, '/');
        const caption = shot.caption || shot.fileName;
        lines.push(`#### 截图：${caption}（\`${shot.fileName}\`）`);
        lines.push('');
        lines.push(`![${caption}](${rel})`);
        lines.push('');
        const dom = shot.dom || {};
        const snap = shot.backendSnapshot || {};
        lines.push('| 维度 | 页面 DOM 状态 | 后端 HostRuntime 快照 |');
        lines.push('|------|---------------|----------------------|');
        lines.push(`| Phase / 状态 | ${dom.dataPhase ?? '-'} / ${dom.phaseBadge ?? '-'} (${dom.statusText ?? '-'}) | ${snap.phase ?? '-'} (running=${snap.running ?? '-'}, paused=${snap.paused ?? '-'}, ended=${snap.ended ?? '-'}) |`);
        lines.push(`| 心率 / 电击 / 锁 | HR=${dom.hrValue ?? '-'}, 累计电击=${dom.shockCountValue ?? '-'}, 锁=${dom.lockBadge ?? '-'} | HR=${snap.heartRate ?? '-'}, isShocking=${snap.isShocking ?? '-'}, shockCount=${snap.shockCount ?? '-'}, motor=${snap.motorActive ?? '-'}, isLocked=${snap.isLocked ?? '-'} |`);
        lines.push(`| 页面渲染健康 | 文本长度=${dom.bodyTextLength ?? 0}, Canvas=${dom.canvasCount ?? 0}, 白屏=${dom.isBlank ? '是' : '否'} | - |`);
        lines.push('');
      }
    }
    if (r.visual?.exceptions?.length || r.visual?.consoleErrors?.length) {
      lines.push('**控制台/异常记录**：');
      for (const ex of r.visual.exceptions || []) lines.push(`- [Uncaught Exception] ${ex}`);
      for (const ce of r.visual.consoleErrors || []) lines.push(`- [Console Error] ${ce}`);
      lines.push('');
    }
    if (r.warn) {
      lines.push('```text');
      lines.push(r.warn.formatted);
      lines.push('```');
      lines.push('');
    }
  }
  return lines.join('\n');
}

export async function runVisualDebug(doc, options = {}) {
  const baseUrl = options.baseUrl || DEFAULT_BASE_URL;
  const width = Number(options.width || DEFAULT_WIDTH);
  const height = Number(options.height || DEFAULT_HEIGHT);
  const keepDevices = !!options.keepDevices;
  const gamePath = doc.gamePath || `/games/${doc.gameId}/index.html`;

  const defaultOutDir = options.reportPath
    ? path.dirname(path.resolve(options.reportPath))
    : path.resolve(process.cwd(), 'visual-debug-output', `${doc.gameId}-${Date.now()}`);
  const outDir = path.resolve(options.outDir || defaultOutDir);
  const reportPath = path.resolve(options.reportPath || path.join(outDir, 'report.md'));
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });

  let browserHandle = null;
  let cdp = null;
  const browserMeta = options.cdpUrl
    ? { mode: 'cdp-attach', cdpUrl: options.cdpUrl, executable: null }
    : { mode: 'headless', cdpUrl: null, executable: null };

  const allScreenshots = [];
  const scenarioVisualMap = new Map();
  let activeScenarioBucket = null;

  try {
    if (options.cdpUrl) {
      browserHandle = await attachRemoteCdp(options.cdpUrl, { gamePath, gameId: doc.gameId });
    } else {
      browserHandle = await launchHeadlessBrowser({
        browserPath: options.browserPath || '',
        width,
        height,
      });
      browserMeta.executable = browserHandle.exe;
      browserMeta.cdpUrl = browserHandle.cdpBase;
    }

    cdp = new CdpClient(browserHandle.target.webSocketDebuggerUrl);
    await cdp.connect();

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    // 为本地直连后端注入内部桥接请求头，使 /bridge-api/*.js 与 WS 桥接无需修改后端设置即可加载
    await cdp.send('Network.setExtraHTTPHeaders', {
      headers: { [BRIDGE_INTERNAL_HEADER]: '1' },
    });
    if (!options.cdpUrl) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
    }

    cdp.on('Runtime.exceptionThrown', (params) => {
      const d = params?.exceptionDetails;
      const msg = d?.exception?.description || d?.text || 'Uncaught exception';
      if (activeScenarioBucket) activeScenarioBucket.exceptions.push(String(msg));
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params?.type !== 'error') return;
      const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').trim();
      if (!text || isFaviconNoise(text)) return;
      if (activeScenarioBucket) activeScenarioBucket.consoleErrors.push(text);
    });
    cdp.on('Log.entryAdded', (params) => {
      const entry = params?.entry;
      if (!entry || entry.level !== 'error') return;
      const combined = `${entry.text || ''} ${entry.url || ''}`.trim();
      if (!combined || isFaviconNoise(combined)) return;
      if (activeScenarioBucket) activeScenarioBucket.consoleErrors.push(combined);
    });

    const hooks = {
      async beforeScenario({ scenarioId, mode, deviceMap, params, resetBetween }) {
        activeScenarioBucket = {
          scenarioId,
          exceptions: [],
          consoleErrors: [],
          blankDetected: false,
        };
        scenarioVisualMap.set(scenarioId, activeScenarioBucket);

        const targetUrl = buildGameUrl({ baseUrl, gamePath, mode, deviceMap, params });
        if (resetBetween || !hooks._navigatedOnce) {
          await navigateAndWait(cdp, targetUrl);
          hooks._navigatedOnce = true;
        }
        const dom = await inspectPageState(cdp);
        if (dom?.isBlank) {
          activeScenarioBucket.blankDetected = true;
        }
      },

      async assertDom(step) {
        const selector = step.selector;
        if (!selector) throw new Error('assertDom 缺少 selector');
        const timeoutMs = Number(step.timeoutMs ?? 3000);
        const pollMs = Number(step.pollMs ?? 100);
        const deadline = Date.now() + timeoutMs;
        let lastInfo = null;

        while (true) {
          lastInfo = await cdp.evaluate(`(() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return { exists: false, text: '', attrVal: null, visible: false };
            const st = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            const visible = st.display !== 'none' && st.visibility !== 'hidden' && r.width > 0 && r.height > 0;
            const attrName = ${JSON.stringify(step.attr || null)};
            return {
              exists: true,
              text: String(el.textContent || '').trim(),
              attrVal: attrName ? el.getAttribute(attrName) : null,
              visible,
            };
          })()`);

          let ok = true;
          let reason = '';
          const wantExists = step.exists !== undefined ? !!step.exists : true;
          if (wantExists && !lastInfo?.exists) {
            ok = false;
            reason = `元素 ${selector} 不存在`;
          } else if (!wantExists && lastInfo?.exists) {
            ok = false;
            reason = `期望元素 ${selector} 不存在，但实际存在`;
          }
          if (ok && step.visible === true && !lastInfo.visible) {
            ok = false;
            reason = `元素 ${selector} 不可见`;
          }
          if (ok && step.visible === false && lastInfo.visible) {
            ok = false;
            reason = `期望元素 ${selector} 不可见，但实际可见`;
          }
          if (ok && step.contains !== undefined && !String(lastInfo.text).includes(String(step.contains))) {
            ok = false;
            reason = `文本期望包含 ${JSON.stringify(step.contains)}，实际为 ${JSON.stringify(lastInfo.text)}`;
          }
          if (ok && step.equals !== undefined && String(lastInfo.text) !== String(step.equals).trim()) {
            ok = false;
            reason = `文本期望等于 ${JSON.stringify(step.equals)}，实际为 ${JSON.stringify(lastInfo.text)}`;
          }
          if (ok && step.attr && step.attrEquals !== undefined && String(lastInfo.attrVal) !== String(step.attrEquals)) {
            ok = false;
            reason = `属性 ${step.attr} 期望等于 ${JSON.stringify(step.attrEquals)}，实际为 ${JSON.stringify(lastInfo.attrVal)}`;
          }

          if (ok) {
            const snippet = String(lastInfo?.text ?? '').replace(/\s+/g, ' ').slice(0, 80);
            return {
              ok: true,
              op: 'assertDom',
              detail: step.attr
                ? `assertDom(${selector}[${step.attr}]) 满足，值=${JSON.stringify(lastInfo?.attrVal ?? '')}`
                : `assertDom(${selector}) 满足，text=${JSON.stringify(snippet)}`,
            };
          }
          if (Date.now() >= deadline) {
            return {
              ok: false,
              op: 'assertDom',
              expected: step.expect || `DOM ${selector} 满足断言`,
              actual: reason,
              evidence: `DOM 状态: ${JSON.stringify(lastInfo)}`,
            };
          }
          await sleep(pollMs);
        }
      },

      async click(step) {
        const selector = step.selector;
        if (!selector) throw new Error('click 缺少 selector');
        const clicked = await cdp.evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return false;
          el.scrollIntoView?.({ block: 'center' });
          el.click();
          return true;
        })()`);
        if (!clicked) {
          return {
            ok: false,
            op: 'click',
            expected: `找到并点击 ${selector}`,
            actual: `未找到元素 ${selector}`,
            evidence: `selector=${selector}`,
          };
        }
        return { ok: true, op: 'click', detail: `点击元素 ${selector}` };
      },

      async screenshot(step, ctx) {
        const { fileName, filePath } = resolveSafeScreenshotPath(
          outDir,
          step.name,
          ctx.scenarioId,
          allScreenshots.length + 1,
        );
        const delayMs = step.delayMs !== undefined ? Number(step.delayMs) : 150;
        if (delayMs > 0) await sleep(delayMs);

        const dom = await inspectPageState(cdp);
        if (dom?.isBlank && activeScenarioBucket) {
          activeScenarioBucket.blankDetected = true;
        }
        let backendSnapshot = null;
        if (ctx.mode === 'host') {
          const st = await ctx.api.getRuntimeStatus().catch(() => null);
          backendSnapshot = st?.snapshot || null;
        }

        const shotParams = { format: 'png', fromSurface: true };
        if (step.fullPage) shotParams.captureBeyondViewport = true;
        const { data } = await cdp.send('Page.captureScreenshot', shotParams);
        fs.writeFileSync(filePath, Buffer.from(data, 'base64'));

        const record = {
          scenarioId: ctx.scenarioId,
          fileName,
          filePath,
          caption: step.caption || fileName,
          dom,
          backendSnapshot,
          capturedAt: new Date().toISOString(),
        };
        allScreenshots.push(record);
        return {
          ok: !dom?.isBlank,
          op: 'screenshot',
          detail: `截图已保存 ${fileName} (phase=${dom?.dataPhase || '-'}, badge=${dom?.phaseBadge || '-'}, textLen=${dom?.bodyTextLength || 0})`,
          expected: '页面非白屏且截图成功',
          actual: dom?.isBlank ? '检测到页面白屏（无文本且无有效 Canvas）' : '截图正常',
          evidence: `文件: ${fileName}, DOM: ${JSON.stringify(dom)}`,
        };
      },

      async afterScenario({ scenarioId }) {
        // 短暂收集残余异步错误
        await sleep(50);
        if (activeScenarioBucket && activeScenarioBucket.scenarioId === scenarioId) {
          activeScenarioBucket = null;
        }
      },
    };

    const suiteSummary = await runScenarioSuite(doc, {
      baseUrl,
      keepDevices,
      hooks,
    });

    // 汇总每个场景的视觉/JS 异常检查，有异常或白屏则降级为 WARN
    let totalExceptions = 0;
    let totalConsoleErrors = 0;
    for (const r of suiteSummary.results) {
      const vis = scenarioVisualMap.get(r.id) || { exceptions: [], consoleErrors: [], blankDetected: false };
      r.visual = vis;
      totalExceptions += vis.exceptions.length;
      totalConsoleErrors += vis.consoleErrors.length;

      if (r.status === 'PASS' && (vis.blankDetected || vis.exceptions.length > 0 || vis.consoleErrors.length > 0)) {
        const issues = [];
        if (vis.blankDetected) issues.push('检测到页面白屏');
        if (vis.exceptions.length) issues.push(`未捕获异常 ${vis.exceptions.length} 条: ${vis.exceptions[0]}`);
        if (vis.consoleErrors.length) issues.push(`控制台错误 ${vis.consoleErrors.length} 条: ${vis.consoleErrors[0]}`);
        r.status = 'WARN';
        r.warn = {
          expected: '页面非白屏、无未捕获 JS 异常、无 console.error',
          actual: issues.join('；'),
          evidence: `CDP Page/Runtime/Log 监控记录 (${r.id})`,
          formatted: formatWarnBlock(doc.gameId, r.id, {
            expected: '页面非白屏、无未捕获 JS 异常、无 console.error',
            actual: issues.join('；'),
            evidence: `CDP Page/Runtime/Log 监控记录 (${r.id})`,
          }),
        };
      }
    }

    const passed = suiteSummary.results.filter((r) => r.status === 'PASS').length;
    const warned = suiteSummary.results.filter((r) => r.status !== 'PASS').length;
    const finalSummary = {
      ...suiteSummary,
      passed,
      warned,
      ok: warned === 0,
      viewport: { width, height },
      browser: browserMeta,
      outDir,
      reportPath,
      screenshots: allScreenshots,
      totalExceptions,
      totalConsoleErrors,
    };

    fs.writeFileSync(reportPath, formatVisualReport(finalSummary, reportPath), 'utf-8');
    return finalSummary;
  } finally {
    cdp?.close();
    if (browserHandle?.cleanup) {
      await browserHandle.cleanup();
    }
  }
}

function parseCliArgs(argv) {
  const opts = {
    scenarioPath: '',
    baseUrl: DEFAULT_BASE_URL,
    cdpUrl: '',
    outDir: '',
    reportPath: '',
    browserPath: '',
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    keepDevices: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = (flag) => {
      if (a === flag && argv[i + 1] !== undefined) return argv[++i];
      if (a.startsWith(`${flag}=`)) return a.slice(flag.length + 1);
      return null;
    };
    if (a === '-h' || a === '--help') {
      opts.help = true;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--keep-devices') {
      opts.keepDevices = true;
    } else if (take('--base-url') !== null) {
      opts.baseUrl = a.includes('=') ? a.slice('--base-url='.length) : argv[i];
    } else if (take('--cdp') !== null) {
      opts.cdpUrl = a.includes('=') ? a.slice('--cdp='.length) : argv[i];
    } else if (take('--out-dir') !== null) {
      opts.outDir = a.includes('=') ? a.slice('--out-dir='.length) : argv[i];
    } else if (take('--report') !== null) {
      opts.reportPath = a.includes('=') ? a.slice('--report='.length) : argv[i];
    } else if (take('--browser-path') !== null) {
      opts.browserPath = a.includes('=') ? a.slice('--browser-path='.length) : argv[i];
    } else if (take('--width') !== null) {
      opts.width = Number(a.includes('=') ? a.slice('--width='.length) : argv[i]) || DEFAULT_WIDTH;
    } else if (take('--height') !== null) {
      opts.height = Number(a.includes('=') ? a.slice('--height='.length) : argv[i]) || DEFAULT_HEIGHT;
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
  node scripts/visual_debug.mjs <scenario.json> [选项]

选项:
  --base-url <url>      后端地址（默认 ${DEFAULT_BASE_URL}）
  --cdp <httpUrl>       附着已有浏览器 / Electron CDP 地址（如 http://127.0.0.1:9224）
  --out-dir <dir>       截图输出目录
  --report <mdPath>     Markdown 验收报告输出路径（默认 <out-dir>/report.md）
  --browser-path <exe>  指定本地 Chrome/Edge 可执行文件路径
  --width <px>          视口宽度（默认 ${DEFAULT_WIDTH}）
  --height <px>         视口高度（默认 ${DEFAULT_HEIGHT}）
  --keep-devices        测试结束后保留虚拟设备
  --json                以 JSON 格式输出结果到 stdout
  -h, --help            显示帮助`);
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
    summary = await runVisualDebug(loaded.doc, {
      baseUrl: opts.baseUrl,
      cdpUrl: opts.cdpUrl,
      outDir: opts.outDir,
      reportPath: opts.reportPath,
      browserPath: opts.browserPath,
      width: opts.width,
      height: opts.height,
      keepDevices: opts.keepDevices,
    });
  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
    process.exit(1);
  }

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`\n=== L3 视觉调试与截图验收汇总: ${summary.gameId} (${summary.mode}) ===`);
    for (const r of summary.results) {
      console.log(`  [${r.status}] ${r.id} ${r.name} (${r.durationMs}ms)`);
      if (r.warn) console.log(r.warn.formatted);
    }
    console.log(`总计: ${summary.passed}/${summary.total} PASS, ${summary.warned} WARN | 截图 ${summary.screenshots.length} 张 | 异常 ${summary.totalExceptions} | 控制台报错 ${summary.totalConsoleErrors}`);
    console.log(`截图目录: ${summary.outDir}`);
    console.log(`Markdown 报告: ${summary.reportPath}`);
  }

  process.exit(summary.ok ? 0 : 1);
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  main();
}
