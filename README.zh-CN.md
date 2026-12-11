[English](README.md) | [한국어](README.ko.md) | 简体中文 | [日本語](README.ja.md)

# Roster（名册）

Roster 是一个 Paseo 插件，用于在项目范围内覆盖主机的智能体配置，或添加仅用于当前项目的配置，而不影响全局设置。它还会维护项目级 `WORKFLOW.md` 来记录你设定的长期委派规则，并支持合奏功能——将同一请求同时发送给多个执行框架与模型，按 `compare`（对比）、`harvest`（提取长处）、`synthesize`（综合）或 `council`（评审会）模式处理结果。

## 主要功能

- **项目级智能体配置**：在 `.paseo/roster/profiles.toml` 中覆盖主机智能体配置（`设置 → 智能体`）的部分字段，或定义仅存在于本项目的配置。未列出的字段继续跟随主机配置。配置按名称匹配，因此可以将文件提交到仓库并在多台设备间共享。
- **工作流规则**：将长期适用的委派规则保存在 `.paseo/roster/WORKFLOW.md`。在本项目中打开的智能体会把这些规则作为指令接收；当你提出新规则时，智能体也会自动追加。
- **合奏**：将同一请求同时发送给多个独立代理，自由组合执行框架、模型、权限模式、思考级别以及单个成员的视角。合奏在后台运行，完成后通知发起运行的代理：
  - `compare`（对比）：将各成员的草稿并排放置，不做合并。
  - `harvest`（提取长处）：按方面列出哪份草稿做得最好，不做合并。
  - `synthesize`（综合，默认）：把各草稿最好的部分合成一个结果，并注明出处。
  - `council`（评审会）：所有成员在隐去名字的情况下评审并排序全部草稿，再结合这些评审进行综合。
- **名册面板**：通过命令中心的**打开智能体名册**打开。管理**全局配置**、**项目配置**、**工作流**与**合奏**，根据主机的提供方目录校验设置，支持还原为跟随主机或在全局与项目之间移动配置。界面跟随 Paseo 语言设置，支持简体中文、英语、韩语和日语。
- **保留格式的 TOML 编辑**：修改 `profiles.toml` 和 `ensembles.toml` 时，尽可能只改动目标条目的行，保留原有注释与排版。

## 项目文件

名册通过 Paseo 守护进程读取主机配置和提供方目录，仅在项目根目录的 `.paseo/roster/` 下写入文件：

- `.paseo/roster/profiles.toml` — 主机配置的项目覆盖项及项目配置（`[[profiles]]`）。支持字段：`name`、`provider`、`model`、`modeId`、`thinkingOptionId`、`featureValues`、`options`、`notes`。
- `.paseo/roster/WORKFLOW.md` — 本项目中智能体遵循的委派规则。
- `.paseo/roster/ensembles.toml` — 已保存的合奏（`[[ensembles]]`）。支持字段：`name`、`mode`、`members`（`provider`、`model`、`modeId`、`thinkingOptionId`、`lens`、`label`）、`synthesizer`、`notes`。
- `.paseo/roster/runs/` — 合奏运行输出目录（不纳入 git），包含 `prompt.md`、各成员目录及其 `result.md`、`review/`（用于 `council` 模式）、`synthesis.md` 和 `run.json`。

### `profiles.toml` 示例

```toml
# 仅覆盖已有主机配置的一个字段；其余字段继续跟随主机。
[[profiles]]
name = "Architect"
thinkingOptionId = "high"

# 定义仅在本项目中使用的项目配置。
[[profiles]]
name = "Unity Builder"
provider = "codex"
model = "gpt-6.2-sol"
modeId = "auto"
notes = "构建并测试本仓库中的 C# 脚本"
```

### `ensembles.toml` 示例

```toml
[[ensembles]]
name = "design"
mode = "harvest"
members = [
  { provider = "claude", model = "claude-opus-5-5" },
  { provider = "codex", model = "gpt-6.2-sol", thinkingOptionId = "high" },
  { provider = "antigravity", model = "gemini-4-neon", thinkingOptionId = "high", lens = "大胆且实验性" },
]
# 省略 synthesizer 时，由发起运行的代理负责综合。
synthesizer = { provider = "claude", model = "claude-opus-5-5" }
notes = "UI 草稿"
```

## 智能体工具

名册会为所有非后台辅助智能体挂载以下工具：

- `roster_list`：列出本项目合并后的智能体配置、工作流规则和已保存的合奏。
- `roster_get`：返回单个解析后的配置，以及可直接传给 `create_agent` 的 `provider` 和 `settings` 参数。
- `roster_set`：在 `profiles.toml` 中设置或清除项目级配置字段（按主机的提供方目录校验）。
- `roster_remove`：从 `profiles.toml` 移除配置条目，还原主机覆盖项或删除项目配置。
- `roster_workflow_add`：向 `WORKFLOW.md` 追加一条长期委派规则。
- `roster_ensemble_run`：使用已保存的合奏或临时成员列表启动后台合奏运行。
- `roster_ensemble_status`：查看单次合奏运行的状态或最近运行列表，并恢复因中断而暂停的运行。
- `roster_ensemble_set`：在 `ensembles.toml` 中创建或更新已保存的合奏（按主机的提供方目录校验）。
- `roster_ensemble_remove`：从 `ensembles.toml` 删除已保存的合奏（过去的运行结果仍保留在 `runs/` 中）。

## 环境要求与安装

- **Paseo** `>= 0.17.4`，并在守护进程上启用插件：在应用的 **设置 → 插件 → 启用插件** 中打开，或在守护进程 `config.json` 的顶层设置 `"pluginsEnabled": true`，然后运行 `paseo reload`。
- 守护进程的命令路径中需要有 **npm**。安装时，Paseo 会运行 `paseo-plugin.json` 中声明的 `build` 步骤（`npm ci --omit=dev --ignore-scripts`），安装插件唯一的运行时依赖 `smol-toml`。

从 GitHub 安装：

```bash
paseo plugin install git:chaaaron000/paseo-roster
```

如需固定版本，可加上 `--ref <分支、标签或提交>`。安装后用 `paseo plugin ls` 确认 `paseo-roster` 处于 `running` 状态。

Paseo 插件以受信任、无沙箱的代码在守护进程所在的机器上运行。安装前请先阅读源码。

## 开发

在本地克隆的目录中开发，并按路径安装，Paseo 会直接从该目录运行插件：

```bash
git clone https://github.com/chaaaron000/paseo-roster.git
cd paseo-roster
npm install
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-roster
```

如果已经从 GitHub 安装过 Roster，请先移除该安装（`paseo plugin remove paseo-roster`）。每次修改后重新加载插件：

```bash
paseo plugin reload paseo-roster
```

## 许可证

MIT。详见 [LICENSE](LICENSE)。
