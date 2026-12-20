#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const name = 'undersilicon-game-dev';
const root = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(root, 'skills', name);
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const usage = `硅基之下游戏开发 Skill v${version}
用法：npx ${name}-skill@latest [--codex | --claude] [--project] [--update]
  默认交互选择工具，安装到用户目录；--project 仅安装到当前目录。
  --update 先备份已有 Skill 再替换；--help 查看帮助，--version 查看版本。`;

function stat(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function configPath(agent, project) {
  if (agent === 'claude') {
    return project ? path.resolve('.claude') : path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
  }
  return project ? path.resolve('.agents') : path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'));
}

function ensureDirectory(dir) {
  const entry = stat(dir);
  if (!entry) fs.mkdirSync(dir, { recursive: true });
  else if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error(`拒绝写入链接或非目录：${dir}`);
}

function install(config, update) {
  const skills = path.join(config, 'skills');
  const target = path.join(skills, name);
  ensureDirectory(config);
  ensureDirectory(skills);
  const current = stat(target);
  if (current) {
    const entry = path.join(target, 'SKILL.md');
    if (!current.isDirectory() || current.isSymbolicLink() || !stat(entry)?.isFile() ||
        !/^---\r?\nname: undersilicon-game-dev\r?\n/.test(fs.readFileSync(entry, 'utf8'))) {
      throw new Error(`拒绝替换链接或无法识别的目录：${target}`);
    }
    if (!update) throw new Error(`已安装：${target}\n如需更新，请加 --update，旧目录会自动备份。`);
  }

  // 在技能搜索路径外准备完整副本。旧版保留在同一文件系统，切换失败可原样恢复。
  const staging = fs.mkdtempSync(path.join(config, `.${name}-`));
  const next = path.join(staging, 'new');
  const backup = path.join(staging, 'backup');
  try {
    fs.cpSync(source, next, { recursive: true, force: false, errorOnExist: true });
    fs.copyFileSync(path.join(root, 'LICENSE'), path.join(next, 'LICENSE'));
    if (current) {
      fs.renameSync(target, backup);
      console.log(`旧版备份：${backup}`);
    }
    fs.renameSync(next, target);
  } catch (error) {
    if (stat(backup) && !stat(target)) fs.renameSync(backup, target);
    throw error;
  } finally {
    if (!stat(backup)) fs.rmSync(staging, { recursive: true, force: true });
  }
  console.log(`已安装 v${version}：${target}\n新开会话，输入：用 $${name} 帮我调试游戏文件夹。`);
}

async function main(args) {
  if (args.includes('--help') || args.includes('-h')) return console.log(usage);
  if (args.includes('--version')) return console.log(version);
  if (args.some(arg => !['--codex', '--claude', '--project', '--update'].includes(arg)) ||
      (args.includes('--codex') && args.includes('--claude'))) throw new Error(usage);
  const project = args.includes('--project');
  const update = args.includes('--update');
  let agent = args.includes('--codex') ? 'codex' : args.includes('--claude') ? 'claude' : null;
  if (!agent) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error(`非交互模式请指定 --codex 或 --claude。\n${usage}`);
    console.log(`硅基之下游戏开发 Skill v${version} · ${project ? '当前项目' : '当前用户'}`);
    for (const [key, label, id] of [['1', 'Codex', 'codex'], ['2', 'Claude Code', 'claude']]) {
      const dir = configPath(id, project);
      const detected = stat(configPath(id, false))?.isDirectory() ? '（检测到配置）' : '';
      console.log(`${key}. ${label}${detected}：${path.join(dir, 'skills', name)}`);
    }
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const choice = (await prompt.question(`选择${update ? '备份并更新' : '安装'}目标 [1/2，回车取消]：`)).trim();
      if (!choice) return console.log('已取消。');
      if (choice !== '1' && choice !== '2') throw new Error('请选择 1 或 2。');
      agent = choice === '1' ? 'codex' : 'claude';
    } finally {
      prompt.close();
    }
  }
  install(configPath(agent, project), update);
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
