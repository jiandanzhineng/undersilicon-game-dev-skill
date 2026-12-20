#!/usr/bin/env node
// lint_game.mjs — UnderSilicon 游戏静态合约审计工具（纯 Node.js >= 18 ESM，零第三方依赖）
// 参考真源：play-registry/scripts/build-registry.js、docs/architecture/split-game-contract.md、
// backend/game-runtime/gameCoreResolver.js、docs/guides/GAME_TESTING.md。

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isValidCapability } from './capabilities-data.mjs';

export const MANIFEST_RE = /<script[^>]*\bid\s*=\s*["']game-manifest["'][^>]*>([\s\S]*?)<\/script>/i;
export const KEBAB_ID_RE = /^(?=.{2,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const VALID_PARAM_TYPES = new Set(['number', 'string', 'boolean', 'enum']);
const FORBIDDEN_CORE_MODULES = new Set([
  'fs',
  'net',
  'http',
  'https',
  'child_process',
  'worker_threads',
  'vm',
]);
const REQUIRED_CORE_METHODS = ['start', 'step', 'snapshot', 'stop'];
const RECOMMENDED_CORE_METHODS = ['pause', 'resume', 'setParams', 'action'];
const DEFAULT_CORE_FILE = 'game-core.js';

const EXCLUDED_SCAN_NAMES = new Set(['node_modules', '.git', '.DS_Store', 'Thumbs.db']);
const CORE_VM_TIMEOUT_MS = 1500;

function toPosix(value) {
  return String(value == null ? '' : value).replace(/\\/g, '/');
}

function safeLstat(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function hasSymlinkSegment(rootDir, targetPath) {
  const root = path.resolve(rootDir);
  const target = path.resolve(targetPath);
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const parts = rel.split(path.sep).filter(Boolean);
  let cursor = root;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    const st = safeLstat(cursor);
    if (!st) return false;
    if (st.isSymbolicLink()) return true;
  }
  return false;
}

function walkDirChecked(rootDir) {
  const files = [];
  const symlinks = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (EXCLUDED_SCAN_NAMES.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const st = fs.lstatSync(full);
      const rel = toPosix(path.relative(rootDir, full));
      if (ent.isSymbolicLink() || st.isSymbolicLink()) {
        symlinks.push(rel);
        continue;
      }
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) files.push(full);
    }
  };
  walk(rootDir);
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  symlinks.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { files, symlinks };
}

export function extractManifestMatch(html) {
  const m = String(html || '').match(MANIFEST_RE);
  if (!m) return null;
  return { fullTag: m[0], rawJson: m[1] };
}

export function extractManifestFromHtml(html) {
  const m = extractManifestMatch(html);
  if (!m) return null;
  try {
    return JSON.parse(m[1] ?? m.rawJson);
  } catch (_) {
    return null;
  }
}

function isEscapingPath(value) {
  const raw = toPosix(value);
  if (!raw) return false;
  if (raw.includes('\0') || raw.startsWith('//') || /^[a-zA-Z]:/.test(raw)) return true;
  return raw.split('/').includes('..');
}

function resolveCorePath(gameDir, coreFile) {
  const rel = String(coreFile || DEFAULT_CORE_FILE).trim() || DEFAULT_CORE_FILE;
  if (isEscapingPath(rel) || path.isAbsolute(rel)) {
    return { ok: false, rel, reason: `manifest.core 路径越界: ${rel}` };
  }
  const root = path.resolve(gameDir);
  const target = path.resolve(root, rel);
  if (target !== root && !target.startsWith(root + path.sep)) {
    return { ok: false, rel, reason: `manifest.core 越出游戏包目录: ${rel}` };
  }
  if (hasSymlinkSegment(root, target)) {
    return { ok: false, rel, symlink: true, reason: `manifest.core 路径包含禁止的符号链接: ${rel}` };
  }
  let lstat;
  try {
    lstat = safeLstat(target);
  } catch (err) {
    return { ok: false, rel, reason: `无法访问核心逻辑文件 ${rel}: ${err?.message || err}` };
  }
  if (!lstat) {
    return { ok: false, rel, target, missing: true, reason: `缺少核心逻辑文件: ${rel}` };
  }
  if (lstat.isSymbolicLink()) {
    return { ok: false, rel, symlink: true, reason: `manifest.core 禁止使用符号链接: ${rel}` };
  }
  if (!lstat.isFile()) {
    return { ok: false, rel, reason: `manifest.core 不是普通文件: ${rel}` };
  }
  try {
    const realRoot = path.resolve(fs.realpathSync(root));
    const realTarget = path.resolve(fs.realpathSync(target));
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
      return { ok: false, rel, reason: `manifest.core 真实路径越出游戏包目录: ${rel}` };
    }
    return { ok: true, rel, target: realTarget };
  } catch (err) {
    return { ok: false, rel, reason: `无法解析核心文件真实路径 ${rel}: ${err?.message || err}` };
  }
}

// ---- JS 词法分析器：区分代码 / 注释 / 字符串 / 正则，避免把注释和正则误判 ----

const REGEX_PREV_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'new',
  'yield',
  'await',
  'else',
  'do',
]);

function isIdentStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

function canStartRegex(lastTokenType, lastTokenValue) {
  if (!lastTokenType) return true;
  if (lastTokenType === 'ident') return REGEX_PREV_KEYWORDS.has(lastTokenValue);
  if (lastTokenType === 'punct') {
    return ![']', ')', '++', '--'].includes(lastTokenValue);
  }
  return false;
}

/**
 * 扫描 JS 源码：
 * - stripped: 与源码等行数的纯代码视图（注释、字符串内容、正则字面量均被空白替换，保留换行）
 * - strings: 提取到的全部字符串字面量（单引号、双引号与无插值模板片段）及其行号
 */
export function scanJavaScript(source) {
  const text = String(source || '');
  const len = text.length;
  const out = [];
  const strings = [];
  const templateExprDepthStack = [];

  let i = 0;
  let line = 1;
  let lastTokenType = '';
  let lastTokenValue = '';

  const pushBlank = (ch) => {
    out.push(ch === '\n' ? '\n' : ' ');
    if (ch === '\n') line += 1;
  };

  const readTemplateChunk = (startQuoteIdx) => {
    const startLine = line;
    let raw = '';
    let hasExpr = false;
    out.push(' ');
    i += 1;
    while (i < len) {
      const c = text[i];
      if (c === '\\') {
        raw += c;
        pushBlank(c);
        i += 1;
        if (i < len) {
          raw += text[i];
          pushBlank(text[i]);
          i += 1;
        }
        continue;
      }
      if (c === '`') {
        pushBlank(c);
        i += 1;
        if (!hasExpr) {
          strings.push({ value: raw, line: startLine, quote: '`', isTemplate: true });
        }
        lastTokenType = 'literal';
        lastTokenValue = '``';
        return;
      }
      if (c === '$' && text[i + 1] === '{') {
        hasExpr = true;
        out.push(' ', ' ');
        i += 2;
        templateExprDepthStack.push(1);
        lastTokenType = 'punct';
        lastTokenValue = '{';
        return;
      }
      raw += c;
      pushBlank(c);
      i += 1;
    }
    void startQuoteIdx;
  };

  while (i < len) {
    const ch = text[i];
    const next = text[i + 1] || '';

    // 空白
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      out.push(ch);
      if (ch === '\n') line += 1;
      i += 1;
      continue;
    }

    // 行注释
    if (ch === '/' && next === '/') {
      while (i < len && text[i] !== '\n') {
        out.push(' ');
        i += 1;
      }
      continue;
    }

    // 块注释
    if (ch === '/' && next === '*') {
      out.push(' ', ' ');
      i += 2;
      while (i < len) {
        if (text[i] === '*' && text[i + 1] === '/') {
          out.push(' ', ' ');
          i += 2;
          break;
        }
        pushBlank(text[i]);
        i += 1;
      }
      continue;
    }

    // 正则字面量
    if (ch === '/' && canStartRegex(lastTokenType, lastTokenValue)) {
      out.push(' ');
      i += 1;
      let inClass = false;
      while (i < len) {
        const c = text[i];
        if (c === '\\') {
          pushBlank(c);
          i += 1;
          if (i < len) {
            pushBlank(text[i]);
            i += 1;
          }
          continue;
        }
        if (c === '[') {
          inClass = true;
        } else if (c === ']') {
          inClass = false;
        } else if (c === '/' && !inClass) {
          pushBlank(c);
          i += 1;
          while (i < len && /[a-zA-Z]/.test(text[i])) {
            pushBlank(text[i]);
            i += 1;
          }
          break;
        } else if (c === '\n') {
          pushBlank(c);
          i += 1;
          break;
        }
        pushBlank(c);
        i += 1;
      }
      lastTokenType = 'literal';
      lastTokenValue = '//';
      continue;
    }

    // 单引号/双引号字符串
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      let raw = '';
      out.push(' ');
      i += 1;
      while (i < len) {
        const c = text[i];
        if (c === '\\') {
          raw += c;
          pushBlank(c);
          i += 1;
          if (i < len) {
            raw += text[i];
            pushBlank(text[i]);
            i += 1;
          }
          continue;
        }
        if (c === quote) {
          pushBlank(c);
          i += 1;
          break;
        }
        if (c === '\n') {
          pushBlank(c);
          i += 1;
          break;
        }
        raw += c;
        pushBlank(c);
        i += 1;
      }
      strings.push({ value: raw, line: startLine, quote, isTemplate: false });
      lastTokenType = 'literal';
      lastTokenValue = quote;
      continue;
    }

    // 模板字符串
    if (ch === '`') {
      readTemplateChunk(i);
      continue;
    }

    // 模板字符串插值花括号配对
    if (templateExprDepthStack.length > 0) {
      if (ch === '{') {
        templateExprDepthStack[templateExprDepthStack.length - 1] += 1;
        out.push(ch);
        i += 1;
        lastTokenType = 'punct';
        lastTokenValue = '{';
        continue;
      }
      if (ch === '}') {
        templateExprDepthStack[templateExprDepthStack.length - 1] -= 1;
        if (templateExprDepthStack[templateExprDepthStack.length - 1] === 0) {
          templateExprDepthStack.pop();
          readTemplateChunk(i);
          continue;
        }
        out.push(ch);
        i += 1;
        lastTokenType = 'punct';
        lastTokenValue = '}';
        continue;
      }
    }

    // 标识符
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < len && isIdentPart(text[j])) j += 1;
      const ident = text.slice(i, j);
      out.push(ident);
      i = j;
      lastTokenType = 'ident';
      lastTokenValue = ident;
      continue;
    }

    // 数字
    if (ch >= '0' && ch <= '9') {
      let j = i + 1;
      while (j < len && /[0-9a-fA-FxXoObBn._]/.test(text[j])) j += 1;
      const num = text.slice(i, j);
      out.push(num);
      i = j;
      lastTokenType = 'literal';
      lastTokenValue = num;
      continue;
    }

    // ++ / -- 运算符（决定后续 / 是否为除法）
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      out.push(ch, next);
      i += 2;
      lastTokenType = 'punct';
      lastTokenValue = ch + next;
      continue;
    }

    out.push(ch);
    i += 1;
    lastTokenType = 'punct';
    lastTokenValue = ch;
  }

  return { stripped: out.join(''), strings };
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

// ---- 资源引用检查（对齐 build-registry.js）----

function normalizeAllowedOrigins(value, errors) {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    errors.push({ code: 'MANIFEST_ALLOWED_ORIGINS_INVALID', message: 'manifest.allowedOrigins 必须是字符串数组' });
    return [];
  }
  const origins = [];
  for (const item of value) {
    const raw = String(item || '').trim();
    if (!raw) continue;
    let url;
    try {
      url = raw.startsWith('//') ? new URL(`https:${raw}`) : new URL(raw);
    } catch (_) {
      errors.push({ code: 'MANIFEST_ALLOWED_ORIGINS_INVALID', message: `manifest.allowedOrigins 含非法 URL: ${raw}` });
      continue;
    }
    if (!/^https?:$/.test(url.protocol)) {
      errors.push({ code: 'MANIFEST_ALLOWED_ORIGINS_INVALID', message: `manifest.allowedOrigins 只允许 http(s): ${raw}` });
      continue;
    }
    origins.push(url.origin);
  }
  return Array.from(new Set(origins)).sort();
}

function originForAbsoluteRef(ref) {
  try {
    if (/^https?:\/\//i.test(ref)) return new URL(ref).origin;
    if (ref.startsWith('//')) return new URL(`https:${ref}`).origin;
  } catch (_) {
    return null;
  }
  return null;
}

function classifyResourceRef(ref, allowedOrigins) {
  const value = String(ref || '').trim();
  if (!value) return null;
  if (/^(data|blob|mailto|tel|javascript):/i.test(value)) return null;
  if (value.startsWith('#')) return null;
  if (value.startsWith('/bridge-api/')) return null;

  const origin = originForAbsoluteRef(value);
  if (origin) {
    return allowedOrigins.includes(origin)
      ? null
      : `外部资源 ${value} 未在 manifest.allowedOrigins 声明 origin ${origin}`;
  }

  if (value.startsWith('/')) {
    if (value === '/') return null;
    return `不允许非 /bridge-api/ 的根绝对路径: ${value}`;
  }

  return null;
}

function stripHtmlCommentsAndRawTextBodies(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(<script\b[^>]*>)[\s\S]*?(<\/script>)/gi, '$1$2')
    .replace(/(<style\b[^>]*>)[\s\S]*?(<\/style>)/gi, '$1$2');
}

function collectHtmlScriptSrcs(html) {
  const stripped = String(html || '').replace(/<!--[\s\S]*?-->/g, '');
  const srcs = [];
  const tagRe = /<script\b([^>]*)>/gi;
  let m;
  while ((m = tagRe.exec(stripped)) !== null) {
    const attrRe = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'=]+))/i;
    const am = m[1].match(attrRe);
    if (am) srcs.push((am[1] ?? am[2] ?? am[3] ?? '').trim());
  }
  return srcs;
}

function collectHtmlAttributeRefs(html) {
  const cleaned = stripHtmlCommentsAndRawTextBodies(html);
  const refs = [];
  const re = /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'=]+))/gi;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    refs.push({ ref: m[1] ?? m[2] ?? m[3] ?? '', source: 'index.html' });
  }
  return refs;
}

function collectCssUrlRefs(css, source) {
  const cleaned = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const refs = [];
  const re = /\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^'")\s][^)]*?))\s*\)/gi;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    refs.push({ ref: (m[1] ?? m[2] ?? m[3] ?? '').trim(), source });
  }
  return refs;
}

function collectInlineStyleRefs(html) {
  const refs = [];
  const re = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    refs.push(...collectCssUrlRefs(m[1], 'index.html <style>'));
  }
  return refs;
}

function collectInlineJsRefs(html) {
  const refs = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1] || '';
    if (/\btype\s*=\s*["']application\/json["']/i.test(attrs)) continue;
    if (/\bid\s*=\s*["']game-manifest["']/i.test(attrs)) continue;
    if (!m[2] || !m[2].trim()) continue;
    refs.push(...collectJsAbsoluteRefs(m[2], 'index.html <script>'));
  }
  return refs;
}

function collectJsAbsoluteRefs(js, source) {
  const { strings } = scanJavaScript(js);
  const refs = [];
  for (const item of strings) {
    const value = item.value.trim();
    if (!value) continue;
    if (/^https?:\/\//i.test(value) || value.startsWith('//') || value.startsWith('/')) {
      refs.push({ ref: value, source: `${source}:${item.line}` });
    }
  }
  return refs;
}

// ---- split 模式 game-core.js 确定性红线与接口验证 ----

const CORE_FORBIDDEN_RULES = [
  { code: 'CORE_FORBIDDEN_PROCESS', label: 'process.', re: /(?<![.\w$])process\s*(?:\.|\[)/g },
  { code: 'CORE_FORBIDDEN_GLOBAL', label: 'global.', re: /(?<![.\w$])global\s*(?:\.|\[)/g },
  { code: 'CORE_FORBIDDEN_EVAL', label: 'eval(', re: /(?<![.\w$])eval\s*\(/g },
  { code: 'CORE_FORBIDDEN_FUNCTION', label: 'new Function', re: /(?<![.\w$])new\s+Function\b/g },
  { code: 'CORE_FORBIDDEN_TIMER', label: 'setTimeout', re: /(?<![.\w$])setTimeout\b/g },
  { code: 'CORE_FORBIDDEN_TIMER', label: 'setInterval', re: /(?<![.\w$])setInterval\b/g },
  { code: 'CORE_FORBIDDEN_CLOCK', label: 'Date.now', re: /(?<![.\w$])Date\s*\.\s*now\b/g },
  { code: 'CORE_FORBIDDEN_CLOCK', label: 'new Date', re: /(?<![.\w$])new\s+Date\b/g },
  { code: 'CORE_FORBIDDEN_CLOCK', label: 'performance.now', re: /(?<![.\w$])performance\s*\.\s*now\b/g },
  { code: 'CORE_FORBIDDEN_RANDOM', label: 'Math.random', re: /(?<![.\w$])Math\s*\.\s*random\b/g },
  { code: 'CORE_FORBIDDEN_NETWORK', label: 'fetch(', re: /(?<![.\w$])fetch\s*\(/g },
  { code: 'CORE_FORBIDDEN_NETWORK', label: 'XMLHttpRequest', re: /(?<![.\w$])XMLHttpRequest\b/g },
  { code: 'CORE_FORBIDDEN_NETWORK', label: 'WebSocket', re: /(?<![.\w$])WebSocket\b/g },
  { code: 'CORE_FORBIDDEN_DOM', label: 'window.', re: /(?<![.\w$])window\s*(?:\.|\[)/g },
  { code: 'CORE_FORBIDDEN_DOM', label: 'document.', re: /(?<![.\w$])document\s*(?:\.|\[)/g },
];

function scanCoreRequiresAndImports(code, stripped, coreRel, errors) {
  // 检查 require(...)：对照源码位置提取实际参数
  const reqRe = /(?<![.\w$])require\s*\(/g;
  let m;
  while ((m = reqRe.exec(stripped)) !== null) {
    const line = lineNumberAt(stripped, m.index);
    const argStart = m.index + m[0].length;
    const tail = code.slice(argStart, argStart + 200);
    const staticLit = tail.match(/^\s*(['"])([^'"\r\n]+)\1\s*\)/);
    if (staticLit) {
      const modName = staticLit[2].replace(/^node:/, '');
      if (FORBIDDEN_CORE_MODULES.has(modName)) {
        errors.push({
          code: 'CORE_FORBIDDEN_REQUIRE',
          file: coreRel,
          line,
          message: `${coreRel}:${line} 禁止在核心逻辑中 require('${staticLit[2]}')`,
        });
      }
    } else {
      errors.push({
        code: 'CORE_DYNAMIC_REQUIRE',
        file: coreRel,
        line,
        message: `${coreRel}:${line} 禁止在核心逻辑中使用动态 require()`,
      });
    }
  }

  // 检查静态 import ... from 'fs' 等
  const importRe = /(?<![.\w$])import\s+(?:[\s\S]{0,160}?\s+from\s+)?/g;
  while ((m = importRe.exec(stripped)) !== null) {
    const argStart = m.index + m[0].length;
    const tail = code.slice(argStart, argStart + 120);
    const lit = tail.match(/^(['"])([^'"\r\n]+)\1/);
    if (!lit) continue;
    const modName = lit[2].replace(/^node:/, '');
    if (FORBIDDEN_CORE_MODULES.has(modName)) {
      const line = lineNumberAt(stripped, m.index);
      errors.push({
        code: 'CORE_FORBIDDEN_IMPORT',
        file: coreRel,
        line,
        message: `${coreRel}:${line} 禁止在核心逻辑中 import '${lit[2]}'`,
      });
    }
  }
}

function lintCoreDeterminism(code, coreRel, errors) {
  const { stripped } = scanJavaScript(code);
  scanCoreRequiresAndImports(code, stripped, coreRel, errors);

  for (const rule of CORE_FORBIDDEN_RULES) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(stripped)) !== null) {
      const line = lineNumberAt(stripped, m.index);
      errors.push({
        code: rule.code,
        file: coreRel,
        line,
        message: `${coreRel}:${line} 违反确定性红线：禁止使用 ${rule.label}`,
      });
    }
  }
}

function pickCoreCtor(exported) {
  if (typeof exported === 'function') return { fn: exported, kind: 'default' };
  if (!exported || typeof exported !== 'object') return null;
  if (typeof exported.createCore === 'function') return { fn: exported.createCore, kind: 'factory' };
  if (typeof exported.default === 'function') return { fn: exported.default, kind: 'default' };
  if (typeof exported.Core === 'function') return { fn: exported.Core, kind: 'ctor' };
  if (typeof exported.GameCore === 'function') return { fn: exported.GameCore, kind: 'ctor' };
  const named = Object.keys(exported).filter((key) => /Core$/.test(key) && typeof exported[key] === 'function');
  if (named.length === 1) return { fn: exported[named[0]], kind: 'ctor' };
  return null;
}

function buildDefaultParamsFromManifest(manifest) {
  const out = {};
  if (Array.isArray(manifest?.params)) {
    for (const spec of manifest.params) {
      if (spec && typeof spec.key === 'string' && Object.prototype.hasOwnProperty.call(spec, 'default')) {
        out[spec.key] = spec.default;
      }
    }
  }
  return out;
}

function looksLikeEsmCore(stripped) {
  return /(?:^|[;\n])\s*export\s+(?:default|class|function|const|let|var|\{)/m.test(stripped);
}

function validateEsmCoreStatic(stripped, coreRel, errors, warnings) {
  const hasValidExport =
    /(?:^|[;\n])\s*export\s+default\b/m.test(stripped) ||
    /(?:^|[;\n])\s*export\s+(?:class|function|const|let|var)\s+(?:createCore|Core|GameCore|[A-Za-z0-9_$]*Core)\b/m.test(stripped) ||
    (() => {
      const re = /(?:^|[;\n])\s*export\s*\{([^}]*)\}/gm;
      let m;
      while ((m = re.exec(stripped)) !== null) {
        const names = m[1]
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean)
          .map((part) => {
            const asMatch = part.match(/\bas\s+([A-Za-z0-9_$]+)$/);
            return asMatch ? asMatch[1] : part;
          });
        if (names.some((n) => n === 'default' || n === 'createCore' || n === 'Core' || n === 'GameCore' || /Core$/.test(n))) {
          return true;
        }
      }
      return false;
    })();

  if (!hasValidExport) {
    errors.push({
      code: 'CORE_EXPORT_INVALID',
      file: coreRel,
      message: `${coreRel} 未检测到合法 ESM 核心导出（需导出 default / createCore / Core / GameCore / *Core）`,
    });
    return;
  }

  const hasMethodDecl = (name) => {
    const methodRe = new RegExp(`(?<![.\\w$])${name}\\s*(?:\\([^)]*\\)\\s*\\{|:\\s*(?:async\\s+)?(?:function\\b|\\([^)]*\\)\\s*=>))`);
    const protoRe = new RegExp(`\\.prototype\\.${name}\\s*=`);
    return methodRe.test(stripped) || protoRe.test(stripped);
  };

  const missingRequired = REQUIRED_CORE_METHODS.filter((name) => !hasMethodDecl(name));
  if (missingRequired.length > 0) {
    errors.push({
      code: 'CORE_MISSING_METHOD',
      file: coreRel,
      message: `${coreRel} 静态检查未发现必要核心方法声明: ${missingRequired.join(', ')}`,
    });
  }
  const missingRecommended = RECOMMENDED_CORE_METHODS.filter((name) => !hasMethodDecl(name));
  if (missingRecommended.length > 0) {
    warnings.push({
      code: 'CORE_MISSING_LIFECYCLE_METHOD',
      file: coreRel,
      message: `${coreRel} 静态检查未发现推荐生命周期方法声明: ${missingRecommended.join(', ')}`,
    });
  }
}

function runCjsCoreIsolatedSmoke(code, corePath, coreRel, defaultParams, errors, warnings) {
  const context = vm.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
  });

  // 在沙箱 realm 内初始化 module/exports/console/require，避免向第三方代码暴露宿主 realm 对象
  const initScript = new vm.Script(
    `const __lintModule = { exports: {} };
     globalThis.module = __lintModule;
     globalThis.exports = __lintModule.exports;
     globalThis.console = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
     globalThis.require = function require(specifier) {
       throw new Error('隔离校验环境禁止 require(' + JSON.stringify(String(specifier)) + ')');
     };`,
    { filename: 'lint-sandbox-init.js' },
  );
  initScript.runInContext(context, { timeout: CORE_VM_TIMEOUT_MS });

  try {
    const coreScript = new vm.Script(code, { filename: corePath });
    coreScript.runInContext(context, { timeout: CORE_VM_TIMEOUT_MS });
  } catch (err) {
    errors.push({
      code: 'CORE_LOAD_FAILED',
      file: coreRel,
      message: `核心文件 ${coreRel} 在隔离环境中加载失败: ${err?.message || err}`,
    });
    return;
  }

  const paramsJson = JSON.stringify(defaultParams || {});
  const harnessSource = `(() => {
    const REQUIRED = ${JSON.stringify(REQUIRED_CORE_METHODS)};
    const RECOMMENDED = ${JSON.stringify(RECOMMENDED_CORE_METHODS)};
    const params = JSON.parse(${JSON.stringify(paramsJson)});
    const fixedRandom = () => 0.5;

    function resolveExported() {
      const exp = globalThis.module && globalThis.module.exports;
      if (typeof exp === 'function') return exp;
      if (exp && typeof exp === 'object' && Object.keys(exp).length > 0) return exp;
      const globalCores = {};
      for (const key of Object.keys(globalThis)) {
        if (/Core$/.test(key) && typeof globalThis[key] === 'function') {
          globalCores[key] = globalThis[key];
        }
      }
      return Object.keys(globalCores).length > 0 ? globalCores : exp;
    }

    function pickCtor(exported) {
      if (typeof exported === 'function') return { fn: exported, kind: 'default' };
      if (!exported || typeof exported !== 'object') return null;
      if (typeof exported.createCore === 'function') return { fn: exported.createCore, kind: 'factory' };
      if (typeof exported.default === 'function') return { fn: exported.default, kind: 'default' };
      if (typeof exported.Core === 'function') return { fn: exported.Core, kind: 'ctor' };
      if (typeof exported.GameCore === 'function') return { fn: exported.GameCore, kind: 'ctor' };
      const named = Object.keys(exported).filter((key) => /Core$/.test(key) && typeof exported[key] === 'function');
      if (named.length === 1) return { fn: exported[named[0]], kind: 'ctor' };
      return null;
    }

    const picked = pickCtor(resolveExported());
    if (!picked) return JSON.stringify({ stage: 'export_invalid' });

    let instance = null;
    try {
      if (picked.kind === 'factory') {
        instance = picked.fn({ params, random: fixedRandom });
      } else {
        try {
          instance = new picked.fn({ params, random: fixedRandom });
        } catch (ctorErr) {
          if (/is not a constructor/i.test(String(ctorErr && ctorErr.message || ''))) {
            instance = picked.fn({ params, random: fixedRandom });
          } else {
            throw ctorErr;
          }
        }
      }
    } catch (err) {
      return JSON.stringify({ stage: 'instantiate_failed', error: String(err && err.message || err) });
    }

    if (!instance || typeof instance !== 'object') {
      return JSON.stringify({ stage: 'instance_invalid' });
    }

    const missingRequired = REQUIRED.filter((name) => typeof instance[name] !== 'function');
    if (missingRequired.length > 0) {
      return JSON.stringify({ stage: 'missing_method', missingRequired });
    }
    const missingRecommended = RECOMMENDED.filter((name) => typeof instance[name] !== 'function');

    try {
      instance.start(1000);
      instance.step({ nowMs: 1080, events: [] });
      const snap = instance.snapshot();
      if (snap === undefined || snap === null || typeof snap !== 'object') {
        return JSON.stringify({ stage: 'snapshot_invalid', missingRecommended });
      }
      try {
        JSON.stringify(snap);
      } catch (jsonErr) {
        return JSON.stringify({
          stage: 'snapshot_not_serializable',
          missingRecommended,
          error: String(jsonErr && jsonErr.message || jsonErr),
        });
      }
      instance.stop(1160, 'lint-check');
    } catch (err) {
      return JSON.stringify({
        stage: 'smoke_failed',
        missingRecommended,
        error: String(err && err.message || err),
      });
    }

    return JSON.stringify({ stage: 'ok', missingRecommended });
  })()`;

  let rawReport;
  try {
    rawReport = new vm.Script(harnessSource, { filename: 'lint-core-smoke.js' }).runInContext(context, {
      timeout: CORE_VM_TIMEOUT_MS,
    });
  } catch (err) {
    errors.push({
      code: 'CORE_SMOKE_RUN_FAILED',
      file: coreRel,
      message: `${coreRel} 隔离冒烟执行失败或超时（>${CORE_VM_TIMEOUT_MS}ms）: ${err?.message || err}`,
    });
    return;
  }

  const report = JSON.parse(String(rawReport || '{}'));
  if (Array.isArray(report.missingRecommended) && report.missingRecommended.length > 0) {
    warnings.push({
      code: 'CORE_MISSING_LIFECYCLE_METHOD',
      file: coreRel,
      message: `${coreRel} 缺少宿主推荐生命周期方法: ${report.missingRecommended.join(', ')}`,
    });
  }
  switch (report.stage) {
    case 'ok':
      return;
    case 'export_invalid':
      errors.push({
        code: 'CORE_EXPORT_INVALID',
        file: coreRel,
        message: `${coreRel} 未导出合法核心构造函数或工厂（需导出构造函数 / default / { createCore } / Core / GameCore / 唯一 *Core）`,
      });
      return;
    case 'instantiate_failed':
      errors.push({
        code: 'CORE_INSTANTIATE_FAILED',
        file: coreRel,
        message: `${coreRel} 实例化失败: ${report.error}`,
      });
      return;
    case 'instance_invalid':
      errors.push({
        code: 'CORE_INSTANCE_INVALID',
        file: coreRel,
        message: `${coreRel} 构造/工厂未返回有效核心实例对象`,
      });
      return;
    case 'missing_method':
      errors.push({
        code: 'CORE_MISSING_METHOD',
        file: coreRel,
        message: `${coreRel} 缺少必要核心方法: ${(report.missingRequired || []).join(', ')}`,
      });
      return;
    case 'snapshot_invalid':
      errors.push({
        code: 'CORE_SNAPSHOT_INVALID',
        file: coreRel,
        message: `${coreRel} snapshot() 必须返回可序列化对象`,
      });
      return;
    case 'snapshot_not_serializable':
      errors.push({
        code: 'CORE_SNAPSHOT_NOT_SERIALIZABLE',
        file: coreRel,
        message: `${coreRel} snapshot() 无法 JSON.stringify: ${report.error}`,
      });
      return;
    default:
      errors.push({
        code: 'CORE_SMOKE_RUN_FAILED',
        file: coreRel,
        message: `${coreRel} 冒烟调用 start/step/snapshot/stop 抛出异常: ${report.error || 'unknown error'}`,
      });
  }
}

async function validateCoreContract(code, corePath, coreRel, manifest, errors, warnings, options = {}) {
  const { stripped } = scanJavaScript(code);
  const defaultParams = buildDefaultParamsFromManifest(manifest);

  if (!looksLikeEsmCore(stripped)) {
    runCjsCoreIsolatedSmoke(code, corePath, coreRel, defaultParams, errors, warnings);
    return;
  }

  // 默认不在宿主 Node 进程中直接 import() 第三方 ESM 核心，改为纯静态安全校验。
  if (!options.runCore) {
    validateEsmCoreStatic(stripped, coreRel, errors, warnings);
    return;
  }

  let exported;
  try {
    const url = `${pathToFileURL(corePath).href}?lint=${Date.now()}`;
    exported = await import(url);
  } catch (err) {
    errors.push({
      code: 'CORE_LOAD_FAILED',
      file: coreRel,
      message: `核心文件 ${coreRel} 动态导入失败: ${err?.message || err}`,
    });
    return;
  }

  const picked = pickCoreCtor(exported);
  if (!picked) {
    errors.push({
      code: 'CORE_EXPORT_INVALID',
      file: coreRel,
      message: `${coreRel} 未导出合法核心构造函数或工厂（需导出构造函数 / default / { createCore } / Core / GameCore / 唯一 *Core）`,
    });
    return;
  }

  const fixedRandom = () => 0.5;
  let instance = null;
  try {
    if (picked.kind === 'factory') {
      instance = picked.fn({ params: defaultParams, random: fixedRandom });
    } else {
      try {
        instance = new picked.fn({ params: defaultParams, random: fixedRandom });
      } catch (ctorErr) {
        if (/is not a constructor/i.test(String(ctorErr?.message || ''))) {
          instance = picked.fn({ params: defaultParams, random: fixedRandom });
        } else {
          throw ctorErr;
        }
      }
    }
  } catch (err) {
    errors.push({
      code: 'CORE_INSTANTIATE_FAILED',
      file: coreRel,
      message: `${coreRel} 实例化失败: ${err?.message || err}`,
    });
    return;
  }

  if (!instance || typeof instance !== 'object') {
    errors.push({
      code: 'CORE_INSTANCE_INVALID',
      file: coreRel,
      message: `${coreRel} 构造/工厂未返回有效核心实例对象`,
    });
    return;
  }

  const missingRequired = REQUIRED_CORE_METHODS.filter((name) => typeof instance[name] !== 'function');
  if (missingRequired.length > 0) {
    errors.push({
      code: 'CORE_MISSING_METHOD',
      file: coreRel,
      message: `${coreRel} 缺少必要核心方法: ${missingRequired.join(', ')}`,
    });
    return;
  }

  const missingRecommended = RECOMMENDED_CORE_METHODS.filter((name) => typeof instance[name] !== 'function');
  if (missingRecommended.length > 0) {
    warnings.push({
      code: 'CORE_MISSING_LIFECYCLE_METHOD',
      file: coreRel,
      message: `${coreRel} 缺少宿主推荐生命周期方法: ${missingRecommended.join(', ')}`,
    });
  }

  try {
    instance.start(1000);
    instance.step({ nowMs: 1080, events: [] });
    const snap = instance.snapshot();
    if (snap === undefined || snap === null || typeof snap !== 'object') {
      errors.push({
        code: 'CORE_SNAPSHOT_INVALID',
        file: coreRel,
        message: `${coreRel} snapshot() 必须返回可序列化对象`,
      });
    } else {
      try {
        JSON.stringify(snap);
      } catch (jsonErr) {
        errors.push({
          code: 'CORE_SNAPSHOT_NOT_SERIALIZABLE',
          file: coreRel,
          message: `${coreRel} snapshot() 无法 JSON.stringify: ${jsonErr?.message || jsonErr}`,
        });
      }
    }
    instance.stop(1160, 'lint-check');
  } catch (err) {
    errors.push({
      code: 'CORE_SMOKE_RUN_FAILED',
      file: coreRel,
      message: `${coreRel} 冒烟调用 start/step/snapshot/stop 抛出异常: ${err?.message || err}`,
    });
  }
}

// ---- TESTING.md 校验 ----

function parseTestingMdMeta(content) {
  const text = String(content || '');
  const cleanVal = (raw) =>
    String(raw || '')
      .trim()
      .replace(/^[`*]+|[`*]+$/g, '')
      .trim();

  const idMatch =
    text.match(/(?:^|\n)\s*[-*]?\s*(?:\*{0,2})(?:游戏\s*ID|Game\s*ID)(?:\*{0,2})\s*[:：]\s*([^\r\n]+)/i);
  const verMatch =
    text.match(/(?:^|\n)\s*[-*]?\s*(?:\*{0,2})(?:游戏版本|版本|Game\s*Version|Version)(?:\*{0,2})\s*[:：]\s*([^\r\n]+)/i);

  return {
    id: idMatch ? cleanVal(idMatch[1]).split(/\s+/)[0] : null,
    version: verMatch ? cleanVal(verMatch[1]).replace(/^v/i, '').split(/\s+/)[0] : null,
  };
}

function lintTestingMd(gameDir, manifest, warnings, errors, strict) {
  const pushIssue = (issue) => {
    if (strict) errors.push(issue);
    else warnings.push(issue);
  };
  const testingPath = path.join(gameDir, 'TESTING.md');
  const testingStat = safeLstat(testingPath);
  if (!testingStat) {
    pushIssue({
      code: 'TESTING_MD_MISSING',
      file: 'TESTING.md',
      message: '缺少 TESTING.md（建议补充玩法原则与可执行测试场景）',
    });
    return;
  }
  if (testingStat.isSymbolicLink() || !testingStat.isFile()) {
    return;
  }
  const content = fs.readFileSync(testingPath, 'utf8');
  const meta = parseTestingMdMeta(content);
  if (!meta.id) {
    pushIssue({
      code: 'TESTING_MD_ID_MISSING',
      file: 'TESTING.md',
      message: 'TESTING.md 未声明「游戏 ID：...」',
    });
  } else if (manifest?.id && meta.id !== manifest.id) {
    pushIssue({
      code: 'TESTING_MD_ID_MISMATCH',
      file: 'TESTING.md',
      message: `TESTING.md 声明的游戏 ID (${meta.id}) 与 manifest.id (${manifest.id}) 不一致`,
    });
  }
  if (!meta.version) {
    pushIssue({
      code: 'TESTING_MD_VERSION_MISSING',
      file: 'TESTING.md',
      message: 'TESTING.md 未声明「游戏版本：...」',
    });
  } else if (manifest?.version && meta.version !== manifest.version) {
    pushIssue({
      code: 'TESTING_MD_VERSION_MISMATCH',
      file: 'TESTING.md',
      message: `TESTING.md 声明的版本 (${meta.version}) 与 manifest.version (${manifest.version}) 不一致`,
    });
  }
}

// ---- 主审计入口 ----

export async function lintGame(gameDirInput, options = {}) {
  const modeArg = String(options.mode || 'auto').trim().toLowerCase();
  const strict = Boolean(options.strict);
  const runCore = Boolean(options.runCore);
  const errors = [];
  const warnings = [];

  if (!['auto', 'split', 'page'].includes(modeArg)) {
    throw new Error(`--mode 仅支持 auto|split|page，实际收到: ${modeArg}`);
  }

  const gameDir = path.resolve(String(gameDirInput || ''));
  const dirLstat = gameDirInput ? safeLstat(gameDir) : null;
  if (!dirLstat) {
    errors.push({ code: 'GAME_DIR_NOT_FOUND', message: `游戏目录不存在或不是目录: ${gameDir}` });
    return { ok: false, gameDir, mode: modeArg, manifest: null, errors, warnings };
  }
  if (dirLstat.isSymbolicLink()) {
    errors.push({ code: 'SYMLINK_FORBIDDEN', message: `游戏根目录禁止使用符号链接或目录联接: ${gameDir}` });
    return { ok: false, gameDir, mode: modeArg, manifest: null, errors, warnings };
  }
  if (!dirLstat.isDirectory()) {
    errors.push({ code: 'GAME_DIR_NOT_FOUND', message: `游戏目录不存在或不是目录: ${gameDir}` });
    return { ok: false, gameDir, mode: modeArg, manifest: null, errors, warnings };
  }

  const folderName = path.basename(gameDir);
  const indexPath = path.join(gameDir, 'index.html');
  const indexLstat = safeLstat(indexPath);
  if (!indexLstat) {
    errors.push({ code: 'INDEX_HTML_MISSING', file: 'index.html', message: '缺少入口文件 index.html' });
    return { ok: false, gameDir, mode: modeArg, manifest: null, errors, warnings };
  }
  if (indexLstat.isSymbolicLink()) {
    errors.push({ code: 'SYMLINK_FORBIDDEN', file: 'index.html', message: '游戏包内禁止包含符号链接: index.html' });
    return { ok: false, gameDir, mode: modeArg, manifest: null, errors, warnings };
  }
  if (!indexLstat.isFile()) {
    errors.push({ code: 'INDEX_HTML_MISSING', file: 'index.html', message: '缺少入口文件 index.html' });
    return { ok: false, gameDir, mode: modeArg, manifest: null, errors, warnings };
  }

  const html = fs.readFileSync(indexPath, 'utf8');
  const manifestMatch = extractManifestMatch(html);
  if (!manifestMatch) {
    errors.push({
      code: 'MANIFEST_MISSING',
      file: 'index.html',
      message: 'index.html 缺少内联 <script id="game-manifest" type="application/json">',
    });
    return { ok: false, gameDir, mode: modeArg, manifest: null, errors, warnings };
  }

  if (!/\btype\s*=\s*["']application\/json["']/i.test(manifestMatch.fullTag)) {
    warnings.push({
      code: 'MANIFEST_TYPE_ATTR',
      file: 'index.html',
      message: '<script id="game-manifest"> 建议显式声明 type="application/json"',
    });
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestMatch.rawJson);
  } catch (err) {
    errors.push({
      code: 'MANIFEST_JSON_INVALID',
      file: 'index.html',
      message: `内联 game-manifest JSON 解析失败: ${err?.message || err}`,
    });
    return { ok: false, gameDir, mode: modeArg, manifest: null, errors, warnings };
  }

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    errors.push({ code: 'MANIFEST_NOT_OBJECT', file: 'index.html', message: 'game-manifest 必须是 JSON 对象' });
    return { ok: false, gameDir, mode: modeArg, manifest: null, errors, warnings };
  }

  // b) manifest 必填字段校验
  const id = typeof manifest.id === 'string' ? manifest.id.trim() : '';
  if (!id) {
    errors.push({ code: 'MANIFEST_ID_MISSING', file: 'index.html', message: 'manifest 缺少必填字段 id' });
  } else {
    if (!KEBAB_ID_RE.test(id)) {
      errors.push({
        code: 'MANIFEST_ID_INVALID',
        file: 'index.html',
        message: `manifest.id 必须为 2–63 个字符的 kebab-case，实际为: ${id}`,
      });
    }
    if (id !== folderName) {
      errors.push({
        code: 'MANIFEST_ID_DIR_MISMATCH',
        file: 'index.html',
        message: `manifest.id (${id}) 必须与目录名 (${folderName}) 一致`,
      });
    }
  }

  if (typeof manifest.title !== 'string' || !manifest.title.trim()) {
    errors.push({ code: 'MANIFEST_TITLE_MISSING', file: 'index.html', message: 'manifest 缺少必填字段 title' });
  }

  const version = typeof manifest.version === 'string' ? manifest.version.trim() : '';
  if (!version) {
    errors.push({ code: 'MANIFEST_VERSION_MISSING', file: 'index.html', message: 'manifest 缺少必填字段 version' });
  } else if (!SEMVER_RE.test(version)) {
    errors.push({
      code: 'MANIFEST_VERSION_INVALID',
      file: 'index.html',
      message: `manifest.version 非合法 semver: ${version}`,
    });
  }

  // devices
  const declaredDeviceIds = new Set();
  if (!Array.isArray(manifest.devices) || manifest.devices.length === 0) {
    errors.push({
      code: 'MANIFEST_DEVICES_INVALID',
      file: 'index.html',
      message: 'manifest.devices 必须为非空数组',
    });
  } else {
    manifest.devices.forEach((dev, idx) => {
      if (!dev || typeof dev !== 'object' || Array.isArray(dev)) {
        errors.push({ code: 'MANIFEST_DEVICE_ITEM_INVALID', file: 'index.html', message: `manifest.devices[${idx}] 必须是对象` });
        return;
      }
      const devId = typeof dev.id === 'string' ? dev.id.trim() : '';
      if (!devId) {
        errors.push({ code: 'MANIFEST_DEVICE_ID_MISSING', file: 'index.html', message: `manifest.devices[${idx}] 缺少 id` });
      } else if (declaredDeviceIds.has(devId)) {
        errors.push({ code: 'MANIFEST_DEVICE_ID_DUPLICATE', file: 'index.html', message: `manifest.devices 存在重复 id: ${devId}` });
      } else {
        declaredDeviceIds.add(devId);
      }
      if (!Array.isArray(dev.capabilities) || dev.capabilities.length === 0) {
        errors.push({
          code: 'MANIFEST_DEVICE_CAPABILITIES_INVALID',
          file: 'index.html',
          message: `manifest.devices[${idx}] (${devId || '?'}) 的 capabilities 必须为非空数组`,
        });
      } else {
        for (const cap of dev.capabilities) {
          if (!isValidCapability(cap)) {
            errors.push({
              code: 'MANIFEST_CAPABILITY_UNKNOWN',
              file: 'index.html',
              message: `manifest.devices[${idx}] (${devId || '?'}) 引用了未知能力: ${String(cap)}`,
            });
          }
        }
      }
    });
  }

  // params
  const declaredParamKeys = new Set();
  if (manifest.params !== undefined) {
    if (!Array.isArray(manifest.params)) {
      errors.push({ code: 'MANIFEST_PARAMS_INVALID', file: 'index.html', message: 'manifest.params 必须是数组' });
    } else {
      manifest.params.forEach((param, idx) => {
        if (!param || typeof param !== 'object' || Array.isArray(param)) {
          errors.push({ code: 'MANIFEST_PARAM_ITEM_INVALID', file: 'index.html', message: `manifest.params[${idx}] 必须是对象` });
          return;
        }
        const key = typeof param.key === 'string' ? param.key.trim() : '';
        if (!key) {
          errors.push({ code: 'MANIFEST_PARAM_KEY_MISSING', file: 'index.html', message: `manifest.params[${idx}] 缺少 key` });
        } else if (declaredParamKeys.has(key)) {
          errors.push({ code: 'MANIFEST_PARAM_KEY_DUPLICATE', file: 'index.html', message: `manifest.params 存在重复 key: ${key}` });
        } else {
          declaredParamKeys.add(key);
        }
        if (!VALID_PARAM_TYPES.has(param.type)) {
          errors.push({
            code: 'MANIFEST_PARAM_TYPE_INVALID',
            file: 'index.html',
            message: `manifest.params[${idx}] (${key || '?'}) 的 type 非法（仅允许 number/string/boolean/enum）: ${String(param.type)}`,
          });
        } else if (param.type === 'enum' && (!Array.isArray(param.enum) || param.enum.length === 0)) {
          errors.push({
            code: 'MANIFEST_PARAM_ENUM_EMPTY',
            file: 'index.html',
            message: `manifest.params[${idx}] (${key || '?'}) type 为 enum 时必须提供非空 enum 数组`,
          });
        }
        if (param.hidden === true) {
          errors.push({
            code: 'MANIFEST_PARAM_HIDDEN_FORBIDDEN',
            file: 'index.html',
            message: `manifest.params[${idx}] (${key || '?'}) 禁止使用 hidden: true（所有参数须对用户透明可见）`,
          });
        }
        if (param.device && declaredDeviceIds.size > 0 && !declaredDeviceIds.has(param.device)) {
          warnings.push({
            code: 'MANIFEST_PARAM_UNKNOWN_DEVICE',
            file: 'index.html',
            message: `manifest.params[${idx}] (${key || '?'}) 关联的 device (${param.device}) 不在 manifest.devices 中`,
          });
        }
      });
    }
  }

  // c) 识别模式
  const declaredMode = manifest.runtime === 'host' ? 'split' : 'page';
  if (modeArg !== 'auto' && modeArg !== declaredMode) {
    errors.push({
      code: 'MODE_MISMATCH',
      file: 'index.html',
      message: `指定 --mode ${modeArg}，但 manifest.runtime=${JSON.stringify(manifest.runtime)} 对应 ${declaredMode} 模式`,
    });
  }
  const effectiveMode = modeArg === 'auto' ? declaredMode : modeArg;

  // d) 页面脚本引用检查
  const scriptSrcs = collectHtmlScriptSrcs(html);
  const hasDeviceBridge = scriptSrcs.some((src) => src === '/bridge-api/device-api-bridge.js' || src.startsWith('/bridge-api/device-api-bridge.js?'));
  if (!hasDeviceBridge) {
    errors.push({
      code: 'MISSING_DEVICE_BRIDGE',
      file: 'index.html',
      message: 'index.html 缺少必需桥接脚本引用: /bridge-api/device-api-bridge.js',
    });
  }

  let coreInfo = null;
  if (effectiveMode === 'split') {
    const hasRuntimeBridge = scriptSrcs.some(
      (src) => src === '/bridge-api/game-runtime-bridge.js' || src.startsWith('/bridge-api/game-runtime-bridge.js?'),
    );
    if (!hasRuntimeBridge) {
      errors.push({
        code: 'MISSING_RUNTIME_BRIDGE',
        file: 'index.html',
        message: 'split 模式 index.html 缺少必需宿主桥接脚本引用: /bridge-api/game-runtime-bridge.js',
      });
    }
    coreInfo = resolveCorePath(gameDir, manifest.core);
    if (!coreInfo.ok) {
      errors.push({
        code: coreInfo.symlink ? 'SYMLINK_FORBIDDEN' : coreInfo.missing ? 'CORE_FILE_MISSING' : 'CORE_PATH_UNSAFE',
        file: coreInfo.rel,
        message: coreInfo.reason,
      });
    }
  }

  // e) 包内符号链接审计 & 资源引用 lint（对齐 build-registry.js）
  const { files: scannedFiles, symlinks: foundSymlinks } = walkDirChecked(gameDir);
  for (const symRel of foundSymlinks) {
    if (coreInfo?.symlink && symRel === toPosix(coreInfo.rel)) continue;
    errors.push({
      code: 'SYMLINK_FORBIDDEN',
      file: symRel,
      message: `游戏包内禁止包含符号链接: ${symRel}`,
    });
  }

  const allowedOrigins = normalizeAllowedOrigins(manifest.allowedOrigins, errors);
  const resourceRefs = [
    ...collectHtmlAttributeRefs(html),
    ...collectInlineStyleRefs(html),
    ...collectInlineJsRefs(html),
  ];
  for (const filePath of scannedFiles) {
    const rel = toPosix(path.relative(gameDir, filePath));
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.css') {
      resourceRefs.push(...collectCssUrlRefs(fs.readFileSync(filePath, 'utf8'), rel));
    } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
      resourceRefs.push(...collectJsAbsoluteRefs(fs.readFileSync(filePath, 'utf8'), rel));
    }
  }
  for (const item of resourceRefs) {
    const reason = classifyResourceRef(item.ref, allowedOrigins);
    if (reason) {
      errors.push({
        code: 'RESOURCE_REF_FORBIDDEN',
        file: item.source,
        message: `${item.source}: ${reason}`,
      });
    }
  }

  // f) split 模式对 game-core.js 做确定性红线与接口验证
  if (effectiveMode === 'split' && coreInfo?.ok) {
    const coreCode = fs.readFileSync(coreInfo.target, 'utf8');
    const coreRel = toPosix(path.relative(gameDir, coreInfo.target));
    const beforeErrCount = errors.length;
    lintCoreDeterminism(coreCode, coreRel, errors);
    const hasDeterminismErr = errors.length > beforeErrCount;
    if (!hasDeterminismErr) {
      await validateCoreContract(coreCode, coreInfo.target, coreRel, manifest, errors, warnings, { runCore });
    } else {
      // 即使存在红线违规，也尽量不执行危险代码，跳过隔离运行以避免副作用
      warnings.push({
        code: 'CORE_SMOKE_SKIPPED',
        file: coreRel,
        message: `因 ${coreRel} 存在确定性红线错误，已跳过核心实例化冒烟校验`,
      });
    }
  }

  // g) i18n 检查
  const en = manifest.i18n?.en;
  if (!en || typeof en !== 'object') {
    warnings.push({
      code: 'I18N_EN_MISSING',
      file: 'index.html',
      message: 'manifest.i18n.en 缺失（建议补充英文 title / devices / params 翻译）',
    });
  } else {
    const enDevices = en.devices && typeof en.devices === 'object' ? en.devices : {};
    const missingDevices = [...declaredDeviceIds].filter((devId) => !enDevices[devId]);
    if (missingDevices.length > 0) {
      warnings.push({
        code: 'I18N_EN_DEVICES_INCOMPLETE',
        file: 'index.html',
        message: `manifest.i18n.en.devices 缺少翻译键: ${missingDevices.join(', ')}`,
      });
    }
    const enParams = en.params && typeof en.params === 'object' ? en.params : {};
    const missingParams = [...declaredParamKeys].filter((key) => !enParams[key]);
    if (missingParams.length > 0) {
      warnings.push({
        code: 'I18N_EN_PARAMS_INCOMPLETE',
        file: 'index.html',
        message: `manifest.i18n.en.params 缺少翻译键: ${missingParams.join(', ')}`,
      });
    }
  }

  // h) TESTING.md 检查
  lintTestingMd(gameDir, manifest, warnings, errors, strict);

  const ok = errors.length === 0 && (!strict || warnings.length === 0);
  return {
    ok,
    gameDir,
    id: id || folderName,
    version,
    mode: effectiveMode,
    strict,
    manifest,
    errors,
    warnings,
  };
}

function printUsage() {
  console.log([
    '用法:',
    '  node scripts/lint_game.mjs <gameDir> [--mode auto|split|page] [--json] [--strict] [--run-core]',
    '',
    '参数:',
    '  <gameDir>                 游戏目录路径（需包含 index.html）',
    '  --mode auto|split|page    指定审计模式（默认 auto，根据 manifest.runtime 自动判定）',
    '  --json                    以 JSON 格式输出审计报告',
    '  --strict                  严格模式：任意 warning（含 TESTING.md 缺失/版本不符）均导致退出码 1',
    '  --run-core                显式允许动态 import() 执行 ESM 核心冒烟校验（默认仅静态检查 ESM 核心）',
    '  -h, --help                显示此帮助信息',
  ].join('\n'));
}

function parseArgs(argv) {
  const opts = {
    gameDir: '',
    mode: 'auto',
    json: false,
    strict: false,
    runCore: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--strict') {
      opts.strict = true;
    } else if (arg === '--run-core') {
      opts.runCore = true;
    } else if (arg === '--mode') {
      if (i + 1 >= argv.length) throw new Error('--mode 缺少参数值');
      i += 1;
      opts.mode = argv[i];
    } else if (arg.startsWith('--mode=')) {
      opts.mode = arg.slice('--mode='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}`);
    } else if (!opts.gameDir) {
      opts.gameDir = arg;
    } else {
      throw new Error(`多余的位置参数: ${arg}`);
    }
  }
  return opts;
}

function formatHumanReport(result) {
  const status = result.ok ? 'PASS' : 'FAIL';
  const lines = [
    `[lint] ${status} | id=${result.id || '(unknown)'} version=${result.version || '-'} mode=${result.mode} | errors=${result.errors.length} warnings=${result.warnings.length}`,
  ];
  if (result.errors.length > 0) {
    lines.push('Errors:');
    for (const item of result.errors) {
      lines.push(`  - [${item.code}] ${item.message}`);
    }
  }
  if (result.warnings.length > 0) {
    lines.push('Warnings:');
    for (const item of result.warnings) {
      lines.push(`  - [${item.code}] ${item.message}`);
    }
  }
  return lines.join('\n');
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]));
  } catch (_) {
    return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
  }
}

if (isDirectRun()) {
  (async () => {
    try {
      const opts = parseArgs(process.argv.slice(2));
      if (opts.help) {
        printUsage();
        process.exit(0);
      }
      if (!opts.gameDir) {
        printUsage();
        process.exit(1);
      }
      const result = await lintGame(opts.gameDir, { mode: opts.mode, strict: opts.strict, runCore: opts.runCore });
      if (opts.json) {
        const { manifest: _omit, ...serializable } = result;
        void _omit;
        console.log(JSON.stringify(serializable, null, 2));
      } else {
        console.log(formatHumanReport(result));
      }
      process.exit(result.ok ? 0 : 1);
    } catch (err) {
      console.error(`[lint] 失败: ${err?.message || err}`);
      process.exit(1);
    }
  })();
}
