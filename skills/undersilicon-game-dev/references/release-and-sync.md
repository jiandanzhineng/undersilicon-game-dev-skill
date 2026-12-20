# 从本地调试到独立发行

日常开发以独立游戏目录为准，[同版本修改与重载](local-game-lab.md)不要求改版本号。不要把新游戏复制进 PC 或移动客户端，不要把两端旧内置副本作为开发入口。

## 发行前检查

- 更新已发布游戏时保持原 ID，递增 `MAJOR.MINOR.PATCH`，同步核心 `VERSION`、`TESTING.md` 和更新说明。修复递增 PATCH，兼容功能递增 MINOR，不兼容变更递增 MAJOR。检查最低客户端版本和作者归属。
- 检查唯一的内联 `game-manifest`、权限、设备映射与安全默认值。静态资源使用包内相对路径，宿主脚本使用 `/bridge-api/`；不要从 CDN 加载脚本。不要把密钥、日志、配对码、缓存或测试场景混入包内。
- 验证虚拟设备输入、边界、暂停、断连、停止与复位。核对截图和日志，单独记录真实宿主与手机尚未验证的项目。模板用于模拟学习，不是经过硬件验收的成品。

## 社区独立项目

从 Skill 根运行下列命令，仅限可信代码。ZIP 保存到源码目录之外的新路径。

```sh
node scripts/lint_game.mjs "<游戏目录>" --strict
node scripts/package_game.mjs "<游戏目录>" --out "<输出目录>/<id>-<版本>.zip"
```

客户端也可通过「导出 ZIP」分享预览。客户端过滤资源，和脚本打包的文件范围不一定相同。核对最终 ZIP 清单，确保根目录直接有 `index.html`，没有多包一层目录。解压到新的同 ID 文件夹，确认实际产物也能启动。

经用户明确授权后才可前往[投稿工作台](https://game.undersilicon.cn/submit.html)提交，注明玩法、设备、权限和安全限制。不要承诺审核时间。

## 官方游戏源码

以 [undersilicon-games 当前 README](https://github.com/jiandanzhineng/undersilicon-games#readme) 为准。在仓库根使用 Python 3.10+、Node.js 22，指定单款 ID：

```sh
python -B tools/pack.py <id>
```

取 `dist/<id>-<版本>.zip` 与 `.sha256`。托管核心可能依赖独立 manifest 模块，必须使用仓库打包器生成兼容双端的单文件，不要拿通用 ZIP 或客户端导出代替，也不要将构建产物覆盖回源码。GitHub Actions 外层压缩包需要先解开。

上传、审核、正式上架分别授权。按站点归属与权限处理，不能通过改标记冒充官方游戏。推送游戏源码不会自动上架，也不会发布客户端。发布后核对站点正式目录中的版本、兼容性和正式包摘要（可能与源 ZIP 不同），再分别验证 PC 和手机安装、启动、更新和回退。客户端发版时选取兼容快照是另一个流程。
