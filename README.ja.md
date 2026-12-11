[English](README.md) | [한국어](README.ko.md) | [简体中文](README.zh-CN.md) | 日本語

# Roster（ロスター）

Roster は、ホストの Paseo エージェントプロファイルをプロジェクト単位で上書きしたり、そのプロジェクト専用のプロファイルを追加したりできる Paseo プラグインです。ユーザーが定めた委任ルールをプロジェクトの `WORKFLOW.md` に記録するほか、1 つの依頼を複数のハーネスとモデルへ同時に送り、`compare`（比較）・`harvest`（長所の抽出）・`synthesize`（統合）・`council`（カウンシル）の各モードで処理するアンサンブル機能を備えています。

## 主な機能

- **プロジェクト単位のエージェントプロファイル**: ホストのエージェントプロファイル（`設定 → エージェント`）の一部だけを `.paseo/roster/profiles.toml` で上書きしたり、このプロジェクトだけのプロファイルを追加したりできます。記載しない項目はホストプロファイルに従います。名前で照合するため、ファイルをコミットして複数マシンで共有できます。
- **ワークフロールール**: 今後の委任ルールを `.paseo/roster/WORKFLOW.md` に保存します。このプロジェクトで開かれたエージェントはルールを指示として受け取り、ユーザーが新しいルールを伝えると追記します。
- **アンサンブル**: ハーネス、モデル、権限モード、思考レベル、メンバーごとの視点を組み合わせて、複数の独立したエージェントに同じ依頼を一度に送ります。バックグラウンドで実行され、完了すると実行を始めたエージェントに通知されます。
  - `compare`（比較）: 下書きを統合せず並べて確認します。
  - `harvest`（長所の抽出）: 統合はせず、観点ごとにどの下書きが最も良いかを表にまとめます。
  - `synthesize`（統合、既定）: 各下書きの最も良い部分を出典付きで 1 つの結果に統合します。
  - `council`（カウンシル）: 全メンバーが名前を伏せたまま全下書きを評価・順位付けし、その評価を踏まえて統合します。
- **ロスターパネル**: コマンドセンターの **エージェントロスターを開く** から開きます。**グローバルプロファイル**・**プロジェクトプロファイル**・**ワークフロー**・**アンサンブル** を管理でき、ホストのプロバイダーカタログと照合して検証したり、上書きを元に戻したり、グローバルとプロジェクトの間でプロファイルを移動したりできます。アプリの言語設定に応じて日本語・英語・韓国語・簡体字中国語に対応します。
- **書式を保つ TOML 編集**: `profiles.toml` と `ensembles.toml` の更新時は可能な限り編集対象の行だけを書き換え、コメントやレイアウトを保ちます。

## プロジェクトファイル

ロスターは Paseo デーモン経由でホストプロファイルとプロバイダーカタログを読み込み、書き込みはプロジェクトルートの `.paseo/roster/` 内だけに行います。

- `.paseo/roster/profiles.toml` — ホストプロファイルの上書きとプロジェクトプロファイル（`[[profiles]]`）。対応フィールド: `name`、`provider`、`model`、`modeId`、`thinkingOptionId`、`featureValues`、`options`、`notes`。
- `.paseo/roster/WORKFLOW.md` — このプロジェクトのエージェントが従う委任ルール。
- `.paseo/roster/ensembles.toml` — 保存済みアンサンブル（`[[ensembles]]`）。対応フィールド: `name`、`mode`、`members`（`provider`、`model`、`modeId`、`thinkingOptionId`、`lens`、`label`）、`synthesizer`、`notes`。
- `.paseo/roster/runs/` — アンサンブル実行の出力フォルダ（git 管理外）。`prompt.md`、メンバーごとのフォルダと `result.md`、`review/`（`council` 用）、`synthesis.md`、`run.json` を格納します。

### `profiles.toml` の例

```toml
# 既存のホストプロファイルの項目だけを一部上書きします。他はホストに従います。
[[profiles]]
name = "Architect"
thinkingOptionId = "high"

# このプロジェクトだけに存在するプロジェクトプロファイルを定義します。
[[profiles]]
name = "Unity Builder"
provider = "codex"
model = "gpt-6.2-sol"
modeId = "auto"
notes = "このリポジトリの C# スクリプトのビルドとテスト"
```

### `ensembles.toml` の例

```toml
[[ensembles]]
name = "design"
mode = "harvest"
members = [
  { provider = "claude", model = "claude-opus-5-5" },
  { provider = "codex", model = "gpt-6.2-sol", thinkingOptionId = "high" },
  { provider = "antigravity", model = "gemini-4-neon", thinkingOptionId = "high", lens = "大胆で実験的に" },
]
# synthesizer を省略すると、実行を始めたエージェントが統合を担当します。
synthesizer = { provider = "claude", model = "claude-opus-5-5" }
notes = "UI の下書き"
```

## エージェントツール

バックグラウンドヘルパー以外のすべてのエージェントに次のツールが提供されます。

- `roster_list`: このプロジェクトのマージ済みエージェントプロファイル、ワークフロールール、保存済みアンサンブルを一覧表示します。
- `roster_get`: 1 つのプロファイルの解決済み設定と、`create_agent` にそのまま渡せる `provider` および `settings` 引数を返します。
- `roster_set`: `profiles.toml` のプロジェクト単位のフィールドを設定または解除します（ホストのプロバイダーカタログで検証）。
- `roster_remove`: `profiles.toml` からプロファイル項目を削除し、ホストの上書きを元に戻すかプロジェクトプロファイルを削除します。
- `roster_workflow_add`: `WORKFLOW.md` に今後のワークフロールールを追記します。
- `roster_ensemble_run`: 保存済みアンサンブルまたは一時的なメンバー一覧で、バックグラウンドのアンサンブル実行を開始します。
- `roster_ensemble_status`: 指定した実行の状態や最近の実行一覧を表示し、中断した実行があれば再開します。
- `roster_ensemble_set`: `ensembles.toml` にアンサンブルを作成または更新します（ホストのプロバイダーカタログで検証）。
- `roster_ensemble_remove`: `ensembles.toml` から保存済みアンサンブルを削除します（過去の実行結果は `runs/` に残ります）。

## 要件とインストール

- **Paseo** `>= 0.17.4`。デーモンでプラグインを有効にしておく必要があります。アプリの **設定 → プラグイン → プラグインを有効にする** でオンにするか、デーモンの `config.json` の最上位に `"pluginsEnabled": true` を書いて `paseo reload` を実行します。
- デーモンのコマンドパスに **npm** が必要です。インストール時に Paseo が `paseo-plugin.json` に宣言された `build` ステップ（`npm ci --omit=dev --ignore-scripts`）を実行し、プラグイン唯一のランタイム依存である `smol-toml` をインストールします。

GitHub からインストールします。

```bash
paseo plugin install git:chaaaron000/paseo-roster
```

バージョンを固定するには `--ref <ブランチ、タグまたはコミット>` を付けます。インストール後、`paseo plugin ls` で `paseo-roster` が `running` になっていることを確認してください。

Paseo プラグインはサンドボックスなしの信頼されたコードとしてデーモンのマシン上で動作します。インストール前にソースを確認してください。

## 開発

ローカルにクローンしたフォルダをパス指定でインストールすると、Paseo はそのフォルダからプラグインを実行します。

```bash
git clone https://github.com/chaaaron000/paseo-roster.git
cd paseo-roster
npm install
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-roster
```

すでに GitHub からインストールしている場合は、先にそのインストールを削除します（`paseo plugin remove paseo-roster`）。変更のたびにプラグインを再読み込みします。

```bash
paseo plugin reload paseo-roster
```

## ライセンス

MIT。詳細は [LICENSE](LICENSE) を参照してください。
