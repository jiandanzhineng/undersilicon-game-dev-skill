# 硅基之下游戏开发 Skill

让 Codex、Claude Code 等助手在独立文件夹里开发 UnderSilicon 互动游戏。支持页面式 `DeviceAPI`、托管式 `HostRuntime`、虚拟设备测试、截图回归和 ZIP 打包。无需修改客户端源码或提前投稿。

**[电脑打开文件夹、安卓扫码试玩：图文教程与电子秤示例](https://docs.undersilicon.cn/docs/developer/local-game-lab/)**

## 安装

推荐用 Node.js 18+ 自带的 `npx`，按提示选择 Codex 或 Claude Code。包内已包含模板、脚本和调试场景，无需 Git，也不会再访问 GitHub 下载文件。

```sh
npx undersilicon-game-dev-skill@latest
```

国内可单次指定镜像，无需修改全局配置。新版本在镜像同步前可能暂时不可用。

```sh
npx --registry=https://registry.npmmirror.com undersilicon-game-dev-skill@latest
```

默认安装到当前用户；支持 `CODEX_HOME`、`CLAUDE_CONFIG_DIR`。加 `--project` 则只安装到当前目录，请先进入自己的项目。非交互安装指定 `--codex` 或 `--claude`。已有版本不会自动覆盖，显式加 `--update` 才会先备份再替换，备份位置见终端。更新后如有自定义改动，请手动合并。

```sh
npx undersilicon-game-dev-skill@latest --codex --project
npx undersilicon-game-dev-skill@latest --claude --update
```

### 手动安装

下载 [Release 中的 Skill ZIP](https://github.com/jiandanzhineng/undersilicon-game-dev-skill/releases/latest/download/undersilicon-game-dev.zip)，将其中的 `undersilicon-game-dev` 文件夹放入对应目录。如果已安装旧版，先对比本地改动，不要套两层同名目录。

| 工具 | 安装位置 |
| --- | --- |
| Codex | 项目的 `.agents/skills/` 或用户的 `~/.codex/skills/` |
| Claude Code | 项目的 `.claude/skills/` 或用户的 `~/.claude/skills/` |
| 其他兼容 Agent Skills 的工具 | 工具支持的技能目录，保留整个文件夹 |

也可以克隆仓库，安装其中的 [skills/undersilicon-game-dev](skills/undersilicon-game-dev)：

```sh
git clone https://github.com/jiandanzhineng/undersilicon-game-dev-skill.git
```

新开会话，试着说：

> 用 $undersilicon-game-dev 在独立目录做一个距离计数游戏，用虚拟设备验证计数，给我截图报告，再告诉我怎么用安卓手机试玩。不要连接真实设备或发布。

## 跑通第一款游戏

从仓库根目录运行。脚手架、审计和打包仅需 Node.js 18+，无第三方依赖。示例输出在仓库旁的 `my-games`，不要把游戏建进 Skill 安装目录。

```sh
node skills/undersilicon-game-dev/scripts/scaffold_game.mjs --id lab-counter --title "距离计数" --mode page --out ../my-games
node skills/undersilicon-game-dev/scripts/lint_game.mjs ../my-games/lab-counter --strict
```

1. Windows 客户端（从 `1.0.45-beta.2` 支持）进入 **游戏库 → 本地开发 → 打开文件夹**，选择 `my-games/lab-counter`，点「运行」。
2. 右侧「虚拟设备」的距离输入框依次提交 `400 → 150 → 350` 毫米。预期显示 **35 cm、1 / 20**。这个模板使用数值，不是高低位事件按钮。
3. 电脑点「手机试玩」，选局域网地址并核对文件。安卓客户端（测试版 `1.0.66+691` 已支持）在同一可信网络内打开游戏库，点扫码图标配对。配对码仅自己使用，15 分钟内有效，结束后停止共享。
4. 保存源码，电脑和手机**分别**点「重载新版」。新增文件需重新配对。本地预览仅用虚拟设备，不能替代真实硬件和正式宿主验收。

有桌面开发环境时，脚手架会打印可直接执行的 `npm run lab:smoke` 命令。进入带该命令且已安装依赖的 `control-panel` 源码根目录运行，查看生成的 `report.md`、PNG 和 `logs.json`。仅有安装版时直接使用上述界面。

| 场景 | 入口 |
| --- | --- |
| 预览独立文件夹、安卓扫码、USB 调试、自动回归 | [本地开发指南](skills/undersilicon-game-dev/references/local-game-lab.md) |
| 两套模板的可运行场景 | [页面计数](skills/undersilicon-game-dev/assets/lab/page.json) · [托管预警与恢复](skills/undersilicon-game-dev/assets/lab/split.json) |
| 编写设备交互与核心 | [架构](skills/undersilicon-game-dev/references/split-vs-page.md) · [设备能力](skills/undersilicon-game-dev/references/capabilities-cheatsheet.md) |
| 已注册游戏的隔离后端 L2/L3 回归 | [测试协议](skills/undersilicon-game-dev/references/testing-protocol.md) · [对象剧本示例](examples/heart-rate-trainer-scenario.json) |
| 社区打包与官方独立源码发行 | [发行指南](skills/undersilicon-game-dev/references/release-and-sync.md) |

## 安全与贡献

只运行可信游戏。审计、打包可能执行核心逻辑；生成模板含模拟输出示例，不要直接用于真实设备。分享前核对资源清单，排除凭据和个人文件。投稿、审核和发布均需另行确认。

仓库根运行 `npm test`。修改 Skill 后用 `quick_validate.py` 检查技能目录，并根据改动复测相应预览场景。欢迎提交 Issue 和 PR。[MIT License](LICENSE)。
