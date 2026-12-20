#!/usr/bin/env node
// package_game.mjs — UnderSilicon 游戏确定性 ZIP 打包工具
// 纯 Node.js >= 18 ESM，零第三方依赖，内建标准 ZIP (STORE/DEFLATE) 写入器，跨平台一致。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { lintGame, extractManifestFromHtml } from './lint_game.mjs';

// 固定时间戳 2000-01-01 00:00:00（保证不同机器/不同时间打包的 ZIP 字节完全一致）
const FIXED_DOS_TIME = 0x0000;
const FIXED_DOS_DATE = ((2000 - 1980) << 9) | (1 << 5) | 1; // 0x2821
const ZIP_UTF8_FLAG = 0x0800;

const EXCLUDED_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'node_modules', '.git']);

// IEEE 802.3 CRC-32 查找表
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toPosix(value) {
  return String(value || '').replace(/\\/g, '/');
}

function sanitizePart(value) {
  return String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'game';
}

function safeLstat(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function assertOutsideGame(gameDir, zipPath) {
  // 即使导出子目录还不存在，也要识别从目录外经联接指回源码的路径。
  let parent = path.dirname(zipPath);
  while (!safeLstat(parent)) {
    const next = path.dirname(parent);
    if (next === parent) throw new Error(`无法定位输出目录: ${parent}`);
    parent = next;
  }
  const relative = path.relative(fs.realpathSync(gameDir), fs.realpathSync(parent));
  if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
    throw new Error('ZIP 必须输出到游戏目录外');
  }
}

function collectPackageFiles(gameDir) {
  const out = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (EXCLUDED_NAMES.has(ent.name) || ent.name.startsWith('.')) continue;
      if (/\.(?:pem|key|p12|pfx|jks|keystore)$/i.test(ent.name) ||
          /(?:^|[._-])(?:credentials?|secrets?|passwords?|tokens?|private)(?:[._-]|$)/i.test(ent.name)) {
        throw new Error(`请将疑似凭据移出游戏目录后再打包: ${ent.name}`);
      }
      const full = path.join(dir, ent.name);
      const st = fs.lstatSync(full);
      const rel = toPosix(path.relative(gameDir, full));
      if (ent.isSymbolicLink() || st.isSymbolicLink()) {
        throw new Error(`游戏包内禁止包含符号链接，拒绝打包: ${rel}`);
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        if (/\.zip$/i.test(ent.name)) throw new Error(`请先移出游戏目录中的 ZIP: ${rel}`);
        out.push({ rel, full });
      } else {
        throw new Error(`游戏包内包含不支持的非常规文件类型: ${rel}`);
      }
    }
  };
  walk(gameDir);
  // 码点序排序，保证跨平台确定性
  out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return out;
}

/**
 * 纯 Node.js 标准 ZIP 生成器（ZIP 2.0，支持 STORE / DEFLATE，UTF-8 标志位，固定时间戳）。
 * @param {Array<{ name: string, data: Buffer }>} entries
 * @returns {Buffer}
 */
export function createDeterministicZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const namePosix = toPosix(entry.name).replace(/^\/+/, '');
    if (!namePosix || namePosix.includes('..')) {
      throw new Error(`非法 ZIP 条目路径: ${entry.name}`);
    }
    const nameBuf = Buffer.from(namePosix, 'utf8');
    const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const crc = crc32(rawData);

    let method = 0; // STORE
    let payload = rawData;
    if (rawData.length > 0) {
      const deflated = zlib.deflateRawSync(rawData, { level: 9 });
      if (deflated.length < rawData.length) {
        method = 8; // DEFLATE
        payload = deflated;
      }
    }

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
    localHeader.writeUInt16LE(ZIP_UTF8_FLAG, 6); // general purpose bit flag
    localHeader.writeUInt16LE(method, 8); // compression method
    localHeader.writeUInt16LE(FIXED_DOS_TIME, 10); // mod time
    localHeader.writeUInt16LE(FIXED_DOS_DATE, 12); // mod date
    localHeader.writeUInt32LE(crc, 14); // crc-32
    localHeader.writeUInt32LE(payload.length, 18); // compressed size
    localHeader.writeUInt32LE(rawData.length, 22); // uncompressed size
    localHeader.writeUInt16LE(nameBuf.length, 26); // file name length
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBuf, payload);

    // Central Directory Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // version made by: UNIX + 2.0
    centralHeader.writeUInt16LE(20, 6); // version needed to extract
    centralHeader.writeUInt16LE(ZIP_UTF8_FLAG, 8); // general purpose bit flag
    centralHeader.writeUInt16LE(method, 10); // compression method
    centralHeader.writeUInt16LE(FIXED_DOS_TIME, 12); // mod time
    centralHeader.writeUInt16LE(FIXED_DOS_DATE, 14); // mod date
    centralHeader.writeUInt32LE(crc, 16); // crc-32
    centralHeader.writeUInt32LE(payload.length, 20); // compressed size
    centralHeader.writeUInt32LE(rawData.length, 24); // uncompressed size
    centralHeader.writeUInt16LE(nameBuf.length, 28); // file name length
    centralHeader.writeUInt16LE(0, 30); // extra field length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attributes
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external file attributes (-rw-r--r--)
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4); // number of this disk
  eocd.writeUInt16LE(0, 6); // disk where central directory starts
  eocd.writeUInt16LE(entries.length, 8); // entries on this disk
  eocd.writeUInt16LE(entries.length, 10); // total entries
  eocd.writeUInt32LE(centralDirBuf.length, 12); // size of central directory
  eocd.writeUInt32LE(offset, 16); // offset of central directory
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

export async function packageGame(gameDirInput, options = {}) {
  const skipLint = Boolean(options.skipLint);
  const gameDir = path.resolve(String(gameDirInput || ''));
  const dirLstat = gameDirInput ? safeLstat(gameDir) : null;
  if (!dirLstat) {
    throw new Error(`游戏目录不存在或不是目录: ${gameDir}`);
  }
  if (dirLstat.isSymbolicLink()) {
    throw new Error(`游戏根目录禁止使用符号链接或目录联接: ${gameDir}`);
  }
  if (!dirLstat.isDirectory()) {
    throw new Error(`游戏目录不存在或不是目录: ${gameDir}`);
  }

  let lintResult = null;
  let manifest = null;

  if (!skipLint) {
    lintResult = await lintGame(gameDir, { mode: 'auto', strict: false });
    if (lintResult.errors.length > 0) {
      const detail = lintResult.errors.map((e) => `  - [${e.code}] ${e.message}`).join('\n');
      const err = new Error(`静态审计未通过，拒绝打包 (${lintResult.errors.length} errors):\n${detail}`);
      err.lintResult = lintResult;
      throw err;
    }
    manifest = lintResult.manifest;
  } else {
    const indexPath = path.join(gameDir, 'index.html');
    const indexLstat = safeLstat(indexPath);
    if (indexLstat && indexLstat.isSymbolicLink()) {
      throw new Error('游戏包内禁止包含符号链接，拒绝打包: index.html');
    }
    if (indexLstat && indexLstat.isFile()) {
      manifest = extractManifestFromHtml(fs.readFileSync(indexPath, 'utf8'));
    }
  }

  const id = sanitizePart(manifest?.id || path.basename(gameDir));
  const version = sanitizePart(manifest?.version || '1.0.0');
  const defaultZipPath = path.resolve(path.dirname(gameDir), `${id}-${version}.zip`);
  const zipPath = options.out ? path.resolve(options.out) : defaultZipPath;
  if (path.extname(zipPath).toLowerCase() !== '.zip') {
    throw new Error('请使用 .zip 输出路径');
  }

  assertOutsideGame(gameDir, zipPath);
  const zipLstat = safeLstat(zipPath);
  if (zipLstat) {
    throw new Error(`输出已存在，请指定新的 ZIP 文件名: ${zipPath}`);
  }

  const files = collectPackageFiles(gameDir);
  if (files.length === 0) {
    throw new Error(`游戏目录中没有可打包的文件: ${gameDir}`);
  }
  if (!files.some((f) => f.rel === 'index.html')) {
    throw new Error(`打包条目缺少根目录入口文件 index.html: ${gameDir}`);
  }
  if (manifest?.runtime === 'host') {
    const coreRel = toPosix(String(manifest.core || 'game-core.js').trim() || 'game-core.js').replace(/^\.\//, '');
    if (!files.some((f) => f.rel === coreRel)) {
      throw new Error(`split 模式打包条目缺少核心逻辑文件 ${coreRel}: ${gameDir}`);
    }
  }

  const entries = files.map((f) => ({
    name: f.rel,
    data: fs.readFileSync(f.full),
  }));
  const zipBuffer = createDeterministicZipBuffer(entries);

  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  fs.writeFileSync(zipPath, zipBuffer, { flag: 'wx' });

  const sha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');
  return {
    zipPath,
    id,
    version,
    fileCount: files.length,
    files: files.map((f) => f.rel),
    size: zipBuffer.length,
    sha256,
    lintWarnings: lintResult ? lintResult.warnings : [],
  };
}

function printUsage() {
  console.log([
    '用法:',
    '  node scripts/package_game.mjs <gameDir> [--out <zipPath>] [--skip-lint]',
    '',
    '参数:',
    '  <gameDir>       游戏目录路径（打包后其内部文件直接位于 ZIP 根目录，不嵌套外层目录）',
    '  --out <zipPath> 游戏目录外的新 ZIP 路径（默认：<gameDir父目录>/<id>-<version>.zip）',
    '  --skip-lint     跳过打包前静态审计（默认会先执行 lint_game.mjs）',
    '  -h, --help      显示此帮助信息',
  ].join('\n'));
}

function parseArgs(argv) {
  const opts = {
    gameDir: '',
    out: '',
    skipLint: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--skip-lint') {
      opts.skipLint = true;
    } else if (arg === '--out') {
      if (i + 1 >= argv.length) throw new Error('--out 缺少参数值');
      i += 1;
      opts.out = argv[i];
    } else if (arg.startsWith('--out=')) {
      opts.out = arg.slice('--out='.length);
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
      const res = await packageGame(opts.gameDir, { out: opts.out, skipLint: opts.skipLint });
      if (res.lintWarnings.length > 0) {
        console.warn(`[package] 注意：静态审计有 ${res.lintWarnings.length} 条 warning（未阻断打包）：`);
        for (const w of res.lintWarnings) {
          console.warn(`  - [${w.code}] ${w.message}`);
        }
      }
      console.log(`[package] 打包完成: ${res.zipPath}`);
      console.log(`[package] 文件数: ${res.fileCount} | 大小: ${res.size} B`);
      console.log(`[package] sha256: ${res.sha256}`);
    } catch (err) {
      console.error(`[package] 失败: ${err?.message || err}`);
      process.exit(1);
    }
  })();
}
