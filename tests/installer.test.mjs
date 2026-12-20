import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/install.mjs', import.meta.url));
const name = 'undersilicon-game-dev';

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'us installer '));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const env = {
    ...process.env, HOME: cwd, USERPROFILE: cwd,
    CODEX_HOME: path.join(cwd, 'codex-user'), CLAUDE_CONFIG_DIR: path.join(cwd, 'claude-user'),
  };
  const run = (...args) => spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' });
  const target = config => path.join(cwd, config, 'skills', name);
  return { cwd, run, target };
}

test('安装器：帮助、无终端和冲突参数不写目录', t => {
  const { cwd, run } = fixture(t);
  assert.equal(run('--help').status, 0);
  assert.match(run().stderr, /非交互/);
  assert.notEqual(run('--codex', '--claude').status, 0);
  assert.notEqual(run('--codex', '--unknown').status, 0);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('安装器：用户和项目路径隔离，保留两套模板、场景、脚本与授权', t => {
  const { run, target } = fixture(t);
  for (const [config, ...args] of [
    ['.agents', '--codex', '--project'], ['.claude', '--claude', '--project'],
    ['codex-user', '--codex'], ['claude-user', '--claude'],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    for (const file of ['SKILL.md', 'LICENSE', 'agents/openai.yaml', 'references/local-game-lab.md',
      'scripts/scaffold_game.mjs', 'assets/lab/page.json', 'assets/lab/split.json',
      'assets/template-page/game.js', 'assets/template-split/game-core.js']) {
      assert.ok(fs.statSync(path.join(target(config), file)).isFile(), file);
    }
  }
});

test('安装器：无授权不覆盖，显式更新完整备份旧内容且不影响其他 Skill', t => {
  const { cwd, run, target } = fixture(t);
  assert.equal(run('--codex').status, 0);
  const dir = target('codex-user');
  const extra = path.join(dir, 'custom.txt');
  const sibling = path.join(dir, '..', 'other');
  fs.writeFileSync(extra, 'original');
  fs.mkdirSync(sibling);
  assert.match(run('--codex').stderr, /--update/);
  assert.equal(fs.readFileSync(extra, 'utf8'), 'original');
  const result = run('--codex', '--update');
  assert.equal(result.status, 0, result.stderr);
  const backup = fs.readdirSync(path.join(cwd, 'codex-user')).find(p => p.startsWith(`.${name}-`));
  assert.equal(fs.readFileSync(path.join(cwd, 'codex-user', backup, 'backup', 'custom.txt'), 'utf8'), 'original');
  assert.ok(fs.existsSync(path.join(dir, 'SKILL.md')));
  assert.ok(fs.existsSync(sibling));
  assert.ok(!fs.existsSync(extra));
});

test('安装器：拒绝同名陌生目录、父目录联接与目标联接', t => {
  const { cwd, run, target } = fixture(t);
  const dir = target('.agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), 'unrelated');
  assert.notEqual(run('--codex', '--project', '--update').status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), 'unrelated');
  const link = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(path.dirname(dir), path.join(cwd, '.claude'), link);
  assert.notEqual(run('--claude', '--project').status, 0);
  assert.equal(run('--codex').status, 0);
  fs.mkdirSync(path.dirname(target('claude-user')), { recursive: true });
  fs.symlinkSync(target('codex-user'), target('claude-user'), link);
  assert.notEqual(run('--claude', '--update').status, 0);
  assert.ok(fs.lstatSync(target('claude-user')).isSymbolicLink());
});
