import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');
const SCRIPTS_DIR = path.join(REPO_ROOT, 'skills', 'undersilicon-game-dev', 'scripts');

const SCAFFOLD_SCRIPT = path.join(SCRIPTS_DIR, 'scaffold_game.mjs');
const LINT_SCRIPT = path.join(SCRIPTS_DIR, 'lint_game.mjs');
const PACKAGE_SCRIPT = path.join(SCRIPTS_DIR, 'package_game.mjs');

function runNode(scriptPath, args = []) {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      code: typeof err.status === 'number' ? err.status : 1,
      stdout: String(err.stdout || ''),
      stderr: String(err.stderr || ''),
    };
  }
}

/**
 * 解析标准 ZIP 文件（Central Directory + Local Header），校验可读并返回条目列表与解压内容。
 */
function parseZip(zipPath) {
  const buf = fs.readFileSync(zipPath);
  // 查找 End of Central Directory (EOCD) 签名 0x06054b50
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.notEqual(eocdOffset, -1, 'ZIP 缺少 EOCD 签名');

  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = [];
  let pos = cdOffset;

  for (let i = 0; i < entryCount; i += 1) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50, `Central Directory 第 ${i} 项签名无效`);
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    assert.equal(buf.readUInt32LE(localHeaderOffset), 0x04034b50, `Local Header 签名无效: ${name}`);
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const payload = buf.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) {
      data = payload;
    } else if (method === 8) {
      data = zlib.inflateRawSync(payload);
    } else {
      assert.fail(`不支持的 ZIP 压缩方式: ${method}`);
    }
    assert.equal(data.length, uncompSize, `ZIP 条目解压长度不匹配: ${name}`);
    entries.push({ name, data });
  }
  return entries;
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function updateManifest(indexHtmlPath, mutator) {
  const html = fs.readFileSync(indexHtmlPath, 'utf8');
  const re = /(<script[^>]*\bid\s*=\s*["']game-manifest["'][^>]*>)([\s\S]*?)(<\/script>)/i;
  const match = html.match(re);
  assert.ok(match, 'index.html 未找到内联 game-manifest');
  const manifest = JSON.parse(match[2]);
  mutator(manifest);
  const nextHtml = html.replace(re, `$1\n${JSON.stringify(manifest, null, 2)}\n$3`);
  fs.writeFileSync(indexHtmlPath, nextHtml, 'utf8');
}

function labSteps(mode) {
  return JSON.parse(fs.readFileSync(path.join(SCRIPTS_DIR, '..', 'assets', 'lab', `${mode}.json`), 'utf8'));
}

async function verifyPageScenario(initial) {
  const root = makeTempDir('us-lab-page-');
  try {
    const game = path.join(root, 'lab-counter');
    const result = runNode(SCAFFOLD_SCRIPT, ['--id', 'lab-counter', '--title', '距离计数', '--mode', 'page', '--out', root]);
    assert.equal(result.code, 0, result.stderr);
    const nodes = { sensorText: {}, countText: {} };
    const logs = [];
    const inputs = {};
    const ctx = vm.createContext({
      document: { getElementById: id => nodes[id] },
      window: { addEventListener() {} },
      setInterval() {},
      DeviceAPI: {
        ready: null, params: {}, log: (_, text) => logs.push(text),
        device: role => ({
          isMapped: () => role === 'sensor',
          readValue: () => [initial],
          onValue: (key, fn) => { inputs[`${role}.${key}`] = fn; },
        }),
      },
    });
    new vm.Script(fs.readFileSync(path.join(game, 'game.js'), 'utf8')).runInContext(ctx);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nodes.sensorText.textContent, initial === null ? '--' : '0 cm');
    const counts = [];
    for (const { event, expect } of labSteps('page')) {
      inputs[`${event.role}.${event.name}`](event.value);
      counts.push(nodes.countText.textContent);
      if (expect) assert.ok(logs.some(line => line.includes(expect)));
    }
    assert.deepEqual(counts, ['0 / 20', '0 / 20', '1 / 20']);
    assert.equal(nodes.sensorText.textContent, '35 cm');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('page 场景：未初始化读数不计数，mm 转 cm，低位回升仅计一次', () => verifyPageScenario(null));
test('page 场景：缓存初值 0 不触发动作，首次计数必须发生在 35 cm', () => verifyPageScenario(0));

test('split 场景：数字开头的 ID 和带引号标题可运行，预警在容忍期内解除', () => {
  const root = makeTempDir('us-lab-split-');
  try {
    const title = `It's "A&B" </script>`;
    const result = runNode(SCAFFOLD_SCRIPT, ['--id', '3d-lab', '--title', title, '--mode', 'split', '--out', root]);
    assert.equal(result.code, 0, result.stderr);
    const dir = path.join(root, '3d-lab');
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    assert.equal(JSON.parse(html.match(/id="game-manifest">([\s\S]*?)<\/script>/)[1]).title, title);
    const ctx = vm.createContext({ module: { exports: {} } });
    new vm.Script(fs.readFileSync(path.join(dir, 'game-core.js'), 'utf8')).runInContext(ctx);
    const core = new ctx.module.exports.Game3dLabCore();
    const logs = core.start(0).logs.map(entry => entry.message);
    const phases = labSteps('split').map(({ event, expect }, index) => {
      const step = core.step({ nowMs: (index + 1) * 400, events: [event] });
      logs.push(...step.logs.map(entry => entry.message));
      assert.ok(logs.some(line => line.includes(expect)));
      assert.equal(step.snapshot.title, title);
      assert.equal(step.snapshot.punishCount, 0);
      return step.snapshot.phase;
    });
    assert.deepEqual(phases, ['ACTIVE', 'WARNING', 'ACTIVE']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ZIP 排除本地私有文件，拒绝覆盖旧包和收录密钥', () => {
  const root = makeTempDir('us-lab-zip-');
  try {
    const dir = path.join(root, 'zip-demo');
    const target = path.join(root, 'demo.zip');
    assert.equal(runNode(SCAFFOLD_SCRIPT, ['--id', 'zip-demo', '--title', '测试', '--mode', 'page', '--out', root]).code, 0);
    fs.writeFileSync(path.join(dir, '.env'), 'EXAMPLE=local');
    assert.equal(runNode(PACKAGE_SCRIPT, [dir, '--out', target]).code, 0);
    assert.ok(!parseZip(target).some(entry => entry.name === '.env'));
    assert.notEqual(runNode(PACKAGE_SCRIPT, [dir, '--out', target]).code, 0);
    fs.writeFileSync(path.join(dir, 'signing.pem'), 'fixture');
    assert.notEqual(runNode(PACKAGE_SCRIPT, [dir, '--out', path.join(root, 'other.zip')]).code, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ZIP 拒绝写入源码和子目录，也不收录历史打包文件', () => {
  const root = makeTempDir('us-lab-out-');
  try {
    const dir = path.join(root, 'zip-demo');
    assert.equal(runNode(SCAFFOLD_SCRIPT, ['--id', 'zip-demo', '--title', '测试', '--mode', 'page', '--out', root]).code, 0);
    for (const name of ['old.zip', 'dist/new.zip']) {
      const target = path.join(dir, name);
      const result = runNode(PACKAGE_SCRIPT, [dir, '--out', target]);
      assert.match(result.stderr, /游戏目录外/);
      assert.equal(fs.existsSync(target), false);
    }
    assert.equal(fs.existsSync(path.join(dir, 'dist')), false);
    fs.writeFileSync(path.join(dir, 'old.ZIP'), 'fixture');
    assert.match(runNode(PACKAGE_SCRIPT, [dir]).stderr, /移出游戏目录中的 ZIP/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('scaffold -> lint --strict -> package_game 完整闭环（split 与 page）', () => {
  const tmpRoot = makeTempDir('us-skill-loop-');
  try {
    const cases = [
      {
        mode: 'split',
        id: 'verify-split-demo',
        title: '分离式验收示例',
        titleEn: 'Verify Split Demo',
        expectedFiles: ['TESTING.md', 'game-core.js', 'game.js', 'i18n.js', 'index.html'],
      },
      {
        mode: 'page',
        id: 'verify-page-demo',
        title: '页面式验收示例',
        titleEn: 'Verify Page Demo',
        expectedFiles: ['TESTING.md', 'game.js', 'i18n.js', 'index.html'],
      },
    ];

    for (const item of cases) {
      const scaffoldRes = runNode(SCAFFOLD_SCRIPT, [
        '--id', item.id,
        '--title', item.title,
        '--title-en', item.titleEn,
        '--mode', item.mode,
        '--out', tmpRoot,
      ]);
      assert.equal(scaffoldRes.code, 0, `scaffold ${item.mode} 失败: ${scaffoldRes.stderr}`);

      const gameDir = path.join(tmpRoot, item.id);
      assert.ok(fs.existsSync(path.join(gameDir, 'index.html')), `${item.mode} 缺少 index.html`);

      const lintRes = runNode(LINT_SCRIPT, [gameDir, '--mode', item.mode, '--strict', '--json']);
      assert.equal(lintRes.code, 0, `lint --strict ${item.mode} 失败: ${lintRes.stdout}\n${lintRes.stderr}`);
      const report = JSON.parse(lintRes.stdout);
      assert.equal(report.ok, true);
      assert.equal(report.mode, item.mode);
      assert.equal(report.errors.length, 0);
      assert.equal(report.warnings.length, 0);

      const zipPath = path.join(tmpRoot, `${item.id}.zip`);
      const pkgRes = runNode(PACKAGE_SCRIPT, [gameDir, '--out', zipPath]);
      assert.equal(pkgRes.code, 0, `package_game ${item.mode} 失败: ${pkgRes.stderr}`);
      assert.ok(fs.existsSync(zipPath), `未生成 ZIP: ${zipPath}`);

      const entries = parseZip(zipPath);
      const names = entries.map((e) => e.name).sort();
      assert.deepEqual(names, [...item.expectedFiles].sort(), `${item.mode} ZIP 文件清单不符`);
      assert.ok(names.includes('index.html'), `${item.mode} ZIP 根目录缺少 index.html`);
      assert.ok(
        names.every((n) => !n.startsWith(`${item.id}/`)),
        `${item.mode} ZIP 不应包含外层嵌套目录 ${item.id}/`,
      );

      const indexEntry = entries.find((e) => e.name === 'index.html');
      assert.ok(indexEntry.data.toString('utf8').includes(`"id": "${item.id}"`), 'ZIP 内 index.html 内容异常');
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('lint_game 拦截 game-core.js 违反确定性红线（Date.now / setTimeout）', () => {
  const tmpRoot = makeTempDir('us-skill-det-');
  try {
    const id = 'bad-determinism-game';
    const res = runNode(SCAFFOLD_SCRIPT, [
      '--id', id,
      '--title', '确定性负例',
      '--mode', 'split',
      '--out', tmpRoot,
    ]);
    assert.equal(res.code, 0, res.stderr);

    const gameDir = path.join(tmpRoot, id);
    const corePath = path.join(gameDir, 'game-core.js');
    const coreSrc = fs.readFileSync(corePath, 'utf8');
    fs.writeFileSync(
      corePath,
      `${coreSrc}\nfunction __badDeterminismCheck() { const t = Date.now(); setTimeout(() => t, 10); }\n`,
      'utf8',
    );

    const lintRes = runNode(LINT_SCRIPT, [gameDir, '--json']);
    assert.equal(lintRes.code, 1, '存在 Date.now/setTimeout 违规时 lint 应返回退出码 1');
    const report = JSON.parse(lintRes.stdout);
    const codes = new Set(report.errors.map((e) => e.code));
    assert.ok(codes.has('CORE_FORBIDDEN_CLOCK'), `应拦截 Date.now，实际错误码: ${[...codes].join(', ')}`);
    assert.ok(codes.has('CORE_FORBIDDEN_TIMER'), `应拦截 setTimeout，实际错误码: ${[...codes].join(', ')}`);

    const pkgRes = runNode(PACKAGE_SCRIPT, [gameDir, '--out', path.join(tmpRoot, 'blocked.zip')]);
    assert.notEqual(pkgRes.code, 0, 'lint 未通过时 package_game 应拒绝打包');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('lint_game 拦截 manifest.params 中的 hidden: true', () => {
  const tmpRoot = makeTempDir('us-skill-hidden-');
  try {
    const id = 'bad-hidden-param';
    assert.equal(
      runNode(SCAFFOLD_SCRIPT, ['--id', id, '--title', '隐藏参数负例', '--mode', 'page', '--out', tmpRoot]).code,
      0,
    );
    const gameDir = path.join(tmpRoot, id);
    updateManifest(path.join(gameDir, 'index.html'), (manifest) => {
      manifest.params = [
        ...(manifest.params || []),
        { key: 'secretMode', type: 'boolean', label: '隐藏参数', default: false, hidden: true },
      ];
    });

    const lintRes = runNode(LINT_SCRIPT, [gameDir, '--json']);
    assert.equal(lintRes.code, 1, '包含 hidden: true 参数时 lint 应失败');
    const report = JSON.parse(lintRes.stdout);
    assert.ok(
      report.errors.some((e) => e.code === 'MANIFEST_PARAM_HIDDEN_FORBIDDEN'),
      `应报告 MANIFEST_PARAM_HIDDEN_FORBIDDEN，实际: ${JSON.stringify(report.errors)}`,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('lint_game 拦截未声明的外部 URL 资源引用', () => {
  const tmpRoot = makeTempDir('us-skill-url-');
  try {
    const id = 'bad-external-url';
    assert.equal(
      runNode(SCAFFOLD_SCRIPT, ['--id', id, '--title', '外链负例', '--mode', 'page', '--out', tmpRoot]).code,
      0,
    );
    const gameDir = path.join(tmpRoot, id);
    const indexPath = path.join(gameDir, 'index.html');
    const html = fs.readFileSync(indexPath, 'utf8');
    fs.writeFileSync(
      indexPath,
      html.replace('</head>', '  <script src="https://cdn.example.com/unlisted.js"></script>\n</head>'),
      'utf8',
    );

    const lintRes = runNode(LINT_SCRIPT, [gameDir, '--json']);
    assert.equal(lintRes.code, 1, '包含未声明外部 URL 时 lint 应失败');
    const report = JSON.parse(lintRes.stdout);
    assert.ok(
      report.errors.some((e) => e.code === 'RESOURCE_REF_FORBIDDEN'),
      `应报告 RESOURCE_REF_FORBIDDEN，实际: ${JSON.stringify(report.errors)}`,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('lint_game 拦截 manifest.id 与目录名不一致', () => {
  const tmpRoot = makeTempDir('us-skill-id-mismatch-');
  try {
    const id = 'expected-dir-id';
    assert.equal(
      runNode(SCAFFOLD_SCRIPT, ['--id', id, '--title', '目录名不一致负例', '--mode', 'page', '--out', tmpRoot]).code,
      0,
    );
    const gameDir = path.join(tmpRoot, id);
    updateManifest(path.join(gameDir, 'index.html'), (manifest) => {
      manifest.id = 'different-manifest-id';
    });

    const lintRes = runNode(LINT_SCRIPT, [gameDir, '--json']);
    assert.equal(lintRes.code, 1, 'manifest.id 与目录名不一致时 lint 应失败');
    const report = JSON.parse(lintRes.stdout);
    assert.ok(
      report.errors.some((e) => e.code === 'MANIFEST_ID_DIR_MISMATCH'),
      `应报告 MANIFEST_ID_DIR_MISMATCH，实际: ${JSON.stringify(report.errors)}`,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
