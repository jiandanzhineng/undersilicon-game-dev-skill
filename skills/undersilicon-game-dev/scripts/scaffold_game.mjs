#!/usr/bin/env node
// scaffold_game.mjs — 根据内置 split / page 模板快速生成 UnderSilicon 游戏目录。
// 零第三方依赖，纯 Node.js >= 18 ESM，跨平台可用。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(SCRIPT_DIR, '..', 'assets');

export const KEBAB_ID_RE = /^(?=.{2,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const DEFAULT_VERSION = '1.0.0';

const TEXT_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.css',
  '.md',
  '.txt',
  '.svg',
  '.xml',
  '.yml',
  '.yaml',
]);

const MANIFEST_SCRIPT_RE = /(<script[^>]*\bid\s*=\s*["']game-manifest["'][^>]*>)([\s\S]*?)(<\/script>)/i;

export function toPascalCase(kebabId) {
  return String(kebabId || '')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

export function toTitleCase(kebabId) {
  return String(kebabId || '')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function jsonInnerEscape(str) {
  return JSON.stringify(String(str)).slice(1, -1).replaceAll('<', '\\u003c');
}

function applyPlaceholders(text, replacements) {
  return text.replace(/\{\{[A-Z_]+\}\}/g, token => replacements[token] ?? token);
}

function renderTemplateText(filePath, rawText, replacements) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.js') {
    const title = jsonInnerEscape(replacements['{{GAME_TITLE}}']).replaceAll("'", "\\'");
    return applyPlaceholders(rawText, { ...replacements, '{{GAME_TITLE}}': title });
  }
  if (ext === '.json') {
    const jsonSafe = Object.fromEntries(
      Object.entries(replacements).map(([k, v]) => [k, jsonInnerEscape(v)]),
    );
    return applyPlaceholders(rawText, jsonSafe);
  }
  if (ext === '.html' || ext === '.htm') {
    const jsonSafe = Object.fromEntries(
      Object.entries(replacements).map(([k, v]) => [k, jsonInnerEscape(v)]),
    );
    const m = rawText.match(MANIFEST_SCRIPT_RE);
    if (m) {
      const htmlSafe = Object.fromEntries(Object.entries(replacements).map(([k, v]) => [
        k, v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'),
      ]));
      const before = applyPlaceholders(rawText.slice(0, m.index), htmlSafe);
      const manifestBlock = m[1] + applyPlaceholders(m[2], jsonSafe) + m[3];
      const after = applyPlaceholders(rawText.slice(m.index + m[0].length), htmlSafe);
      return before + manifestBlock + after;
    }
  }
  return applyPlaceholders(rawText, replacements);
}

function isTextFile(filePath) {
  return TEXT_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function walkFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (ent.isFile()) {
      out.push(full);
    }
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function scaffoldGame(options = {}) {
  const id = String(options.id || '').trim();
  const title = String(options.title || '').trim();
  const mode = String(options.mode || '').trim().toLowerCase();
  const outParent = String(options.out || '').trim();
  const force = Boolean(options.force);
  const withTest = Boolean(options.withTest);
  const version = String(options.version || DEFAULT_VERSION).trim() || DEFAULT_VERSION;

  if (!id) {
    throw new Error('缺少必填参数 --id <kebab-id>');
  }
  if (!KEBAB_ID_RE.test(id)) {
    throw new Error(`--id 必须是 2–63 个字符的 kebab-case，实际收到: ${id}`);
  }
  if (!title) {
    throw new Error('缺少必填参数 --title <中文名>');
  }
  if (mode !== 'split' && mode !== 'page') {
    throw new Error(`--mode 必须为 split 或 page，实际收到: ${mode || '(空)'}`);
  }
  if (!outParent) {
    throw new Error('缺少必填参数 --out <目标父目录>');
  }

  const titleEn = String(options.titleEn || '').trim() || toTitleCase(id);
  const coreClassName = `${/^\d/.test(id) ? 'Game' : ''}${toPascalCase(id)}Core`;
  const templateDir = path.join(ASSETS_DIR, mode === 'split' ? 'template-split' : 'template-page');

  if (!fs.existsSync(templateDir) || !fs.statSync(templateDir).isDirectory()) {
    throw new Error(`未找到模板目录: ${templateDir}`);
  }

  const templateFiles = walkFiles(templateDir);
  if (templateFiles.length === 0) {
    throw new Error(`模板目录为空: ${templateDir}`);
  }

  const safeLstat = (p) => {
    try {
      return fs.lstatSync(p);
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
  };

  const targetDir = path.resolve(outParent, id);
  const targetLstat = safeLstat(targetDir);
  if (targetLstat) {
    if (targetLstat.isSymbolicLink()) {
      throw new Error(`拒绝写入：目标路径是符号链接或目录联接: ${targetDir}`);
    }
    if (!targetLstat.isDirectory()) {
      throw new Error(`目标路径已存在且不是目录: ${targetDir}`);
    }
    const existing = fs.readdirSync(targetDir);
    if (existing.length > 0 && !force) {
      throw new Error(`目标目录非空，已取消写入（可传 --force 覆盖）: ${targetDir}`);
    }
  }

  const replacements = {
    '{{GAME_ID}}': id,
    '{{GAME_TITLE}}': title,
    '{{GAME_TITLE_EN}}': titleEn,
    '{{CORE_CLASS_NAME}}': coreClassName,
    '{{VERSION}}': version,
  };

  fs.mkdirSync(targetDir, { recursive: true });
  const realTargetRoot = path.resolve(fs.realpathSync(targetDir));
  const writtenFiles = [];

  const ensureSafeDirUnderRoot = (dirPath) => {
    const relDir = path.relative(targetDir, dirPath);
    if (relDir.startsWith('..') || path.isAbsolute(relDir)) {
      throw new Error(`拒绝写入越界目录: ${dirPath}`);
    }
    let cursor = targetDir;
    for (const part of relDir.split(path.sep).filter(Boolean)) {
      cursor = path.join(cursor, part);
      const st = safeLstat(cursor);
      if (st) {
        if (st.isSymbolicLink()) {
          throw new Error(`拒绝写入：目标子目录是符号链接或目录联接: ${cursor}`);
        }
        if (!st.isDirectory()) {
          throw new Error(`目标路径冲突（非目录）: ${cursor}`);
        }
      } else {
        fs.mkdirSync(cursor);
      }
    }
    const realDir = path.resolve(fs.realpathSync(dirPath));
    if (realDir !== realTargetRoot && !realDir.startsWith(realTargetRoot + path.sep)) {
      throw new Error(`拒绝写入：目标目录真实路径越界: ${dirPath}`);
    }
  };

  for (const srcPath of templateFiles) {
    const rel = path.relative(templateDir, srcPath);
    const destPath = path.join(targetDir, rel);
    ensureSafeDirUnderRoot(path.dirname(destPath));
    const destLstat = safeLstat(destPath);
    if (destLstat) {
      if (destLstat.isSymbolicLink()) {
        throw new Error(`拒绝覆盖符号链接文件: ${destPath}`);
      }
      if (!destLstat.isFile()) {
        throw new Error(`目标路径已存在且不是普通文件: ${destPath}`);
      }
    }
    if (isTextFile(srcPath)) {
      const raw = fs.readFileSync(srcPath, 'utf8');
      const rendered = renderTemplateText(srcPath, raw, replacements);
      fs.writeFileSync(destPath, rendered, 'utf8');
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
    writtenFiles.push(rel.replace(/\\/g, '/'));
  }

  return {
    id,
    title,
    titleEn,
    mode,
    version,
    coreClassName,
    templateDir,
    targetDir,
    files: writtenFiles,
    showTestHint: withTest || mode === 'split',
  };
}

function printUsage() {
  console.log([
    '用法:',
    '  node scripts/scaffold_game.mjs --id <kebab-id> --title <中文名> [--title-en <英文名>] --mode <split|page> --out <目标父目录> [--force] [--with-test]',
    '',
    '参数:',
    '  --id <kebab-id>      游戏唯一 ID（kebab-case，如 heart-rate-trainer）',
    '  --title <中文名>     游戏中文名称',
    '  --title-en <英文名>  游戏英文名称（可选，默认由 --id 转 Title Case）',
    '  --mode <split|page>  运行架构：split（宿主分离式）或 page（页面自驱动）',
    '  --out <目录>         生成游戏目录的目标父目录（输出到 <out>/<id>/）',
    '  --force              目标目录已存在且非空时强制覆盖',
    '  --with-test          额外显示核心逻辑单元测试提示',
    '  -h, --help           显示此帮助信息',
  ].join('\n'));
}

function parseArgs(argv) {
  const opts = {
    id: '',
    title: '',
    titleEn: '',
    mode: '',
    out: '',
    force: false,
    withTest: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const nextVal = () => {
      if (i + 1 >= argv.length) throw new Error(`参数 ${arg} 缺少取值`);
      i += 1;
      return argv[i];
    };
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--with-test') {
      opts.withTest = true;
    } else if (arg === '--id') {
      opts.id = nextVal();
    } else if (arg.startsWith('--id=')) {
      opts.id = arg.slice('--id='.length);
    } else if (arg === '--title') {
      opts.title = nextVal();
    } else if (arg.startsWith('--title=')) {
      opts.title = arg.slice('--title='.length);
    } else if (arg === '--title-en') {
      opts.titleEn = nextVal();
    } else if (arg.startsWith('--title-en=')) {
      opts.titleEn = arg.slice('--title-en='.length);
    } else if (arg === '--mode') {
      opts.mode = nextVal();
    } else if (arg.startsWith('--mode=')) {
      opts.mode = arg.slice('--mode='.length);
    } else if (arg === '--out') {
      opts.out = nextVal();
    } else if (arg.startsWith('--out=')) {
      opts.out = arg.slice('--out='.length);
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return opts;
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
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      printUsage();
      process.exit(0);
    }
    const result = scaffoldGame(opts);
    console.log(`[scaffold] 已生成 ${result.mode} 模式游戏: ${result.id} (${result.title})`);
    console.log(`[scaffold] 输出目录: ${result.targetDir}`);
    console.log(`[scaffold] 写入文件 (${result.files.length}): ${result.files.join(', ')}`);
    if (result.showTestHint) {
      console.log('');
      console.log('[tip] 逻辑单测提示：可直接使用 `node --test` 或 `jest` 导入 game-core.js，注入固定 `nowMs` 与 `random` 对状态迁移与 effects 进行零硬件单元测试。');
    }
    console.log(`[next] 运行审计: node "${path.join(SCRIPT_DIR, 'lint_game.mjs')}" "${result.targetDir}" --strict`);
    console.log('[next] PC 游戏库 → 本地开发 → 打开上述目录 → 运行。安卓用「手机试玩」配对。只用虚拟设备。');
    console.log(`[lab] 在已安装依赖的 control-panel 源码根目录运行: npm run lab:smoke -- "${result.targetDir}" ${result.id} "${path.join(ASSETS_DIR, 'lab', `${result.mode}.json`)}"`);
  } catch (err) {
    console.error(`[scaffold] 失败: ${err?.message || err}`);
    process.exit(1);
  }
}
