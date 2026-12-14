# Akashic Records

会話の原文と、そこから得た判断や発見を一緒に残せるローカルの記録・検索アプリです。「どう決めたか」を経験メモから探し、出典を開いて「実際に何を話したか」を前後の発言まで確認できます。

- **会話を保存する**　元の発言ID・話者・時刻・本文を保ち、前回の保存位置から続きを取り込めます。
- **経験と出典を結ぶ**　会話を取り込む前でも、発言の識別情報があれば経験を先に記録できます。原文の取り込み後は同じリンクで発言を読めます。
- **過去の判断をたどる**　訂正前の版や、指定した時点で有効だった判断を確認できます。文字検索と条件検索はモデルなしで使えます。

[使い始める](#使い始める) · [書庫を作る](docs/folders.md) · [MCPで接続する](#mcpで接続する) · [保存と検索の設計](docs/design.md)

## 使い始める

Node.js 24以降とnpmを用意してください。以下はmacOS・Linux向けの例です。リポジトリのルートで実行します。

```sh
npm ci --ignore-scripts
```

### サンプルを検索する

一時ディレクトリに `sample` 書庫を作り、架空の会話と経験メモを1件ずつ保存します。既存の書庫には影響しません。

```sh
demo_root="$(mktemp -d "${TMPDIR:-/tmp}/akashic-records.XXXXXXXX")/records"
node src/cli.mjs init --root "$demo_root" --folder-access
mkdir -m 700 "$demo_root/scopes/sample"
node examples/seed-model-demo.mjs "$demo_root"
node src/cli.mjs search --root "$demo_root" --read sample --query '花壇'
```

検索結果の `conversations` に「日が暮れてから花壇を眺めたら」で始まる発言、`experiences` に「花壇の観察」が返ります。モデルを指定していないので `model_status` は空の配列です。

同じターミナルで、経験の種類を「発見」（`finding`）に絞ったり、会話と経験を時系列で並べたりできます。

```sh
node src/cli.mjs search --root "$demo_root" --read sample --filters '{"kind":"finding"}'
node src/cli.mjs timeline --root "$demo_root" --read sample --as-of 2026-02-01 --order asc
```

### 自分の書庫を使う

継続して使う場合は、[書庫の作成手順](docs/folders.md)に沿ってリポジトリの外に保存先を用意します。初期化は新規作成時の1回だけです。次回からは同じ保存先を `--root` に指定します。

- **書庫（`scope`）** は読み書きを許可する単位です。閲覧できる人や接続が異なる記録は別の書庫に分けます。
- **登録元（`source`）** は記録したサービスを表します。同じペルソナとの会話を複数のサービスから集める場合は、一つの書庫にまとめて登録元で区別できます。

検索対象は1回につき1書庫です。`filters.source` を省くと書庫内の全登録元を対象にし、文字列または配列で絞り込めます。経験の根拠となった発言の登録元は `filters.evidence_source` で指定します。[保存形式と検索条件](docs/storage-schema.md)

## MCPで接続する

### 標準入出力（stdio）

MCPクライアントが次のコマンドでサーバーを起動します。上のサンプルで読み書きする例です。

```sh
node src/cli.mjs mcp --root "$demo_root" --read sample --write sample
```

クライアントの設定では `src/cli.mjs` と `"$demo_root"` をそれぞれ実際の絶対パスに置き換えてください。検索だけに使う接続では `--write sample` を省きます。ターミナルで直接起動すると、標準入力からMCPの要求を待ちます。

### Streamable HTTP

[HTTPの設定と接続確認](docs/http.md)に沿ってBearerトークンを用意し、`http` コマンドを起動します。待受先は `127.0.0.1` の `/mcp` です。一つのURLを共有する場合は、[設定例](examples/http.example.json)のようにトークンごとに読み書きを許す書庫を指定できます。

## エージェント用スキル

stdio・HTTPのどちらでも、サーバーは起動時に [`skills/`](skills/) から読み込んだスキルを [Skills over MCP](https://skills.extensions.modelcontextprotocol.io/) で配布します。追加の依存関係や起動オプションは不要です。

| 依頼の例 | スキル | 役割 |
| --- | --- | --- |
| この会話を前回の続きから保存して | [会話の保存](skills/akashic-records-save-conversation/SKILL.md) | 原文と発言IDを保持し、連続性を確認した範囲で保存位置を更新 |
| 今日決めたことを根拠と一緒に覚えておいて | [経験の記録](skills/akashic-records-save-experience/SKILL.md) | 判断や検証結果を構造化し、出典・関連記録・訂正を追記 |
| 先月末の方針と決定したときの発言を探して | [検索](skills/akashic-records-search/SKILL.md) | 読み取り専用で、時点や登録元を絞って原文まで確認 |

### 接続に合わせて使う

| 接続の権限 | 配布するスキル | スキルで扱う範囲 |
| --- | --- | --- |
| 読み取り専用 | 検索 | 原文、出典、変更履歴などの確認 |
| 書き込み専用 | 会話の保存、経験の記録 | 保存位置を動かさない指定範囲の保存、新しい経験と出典の追記 |
| 読み書き | 3つすべて | 同じ書庫を読み書きできれば、会話の差分保存や経験の訂正も可能 |

スキルの一覧は接続の権限で決まります。ツールを呼ぶたびに、対象書庫でその操作が許可されているかを確認します。日次保存には、元の会話を取得する機能と定期実行の設定が別途必要です。

- **対応クライアント**では、MCPに接続し、一覧から使いたいスキルを有効にします。スキルを更新したらサーバーを再起動し、クライアント側で一覧を再取得してください。
- **未対応クライアント**では、使うスキルのフォルダを `SKILL.md` と `agents/openai.yaml` ごとローカルのスキル配置先、またはプラグインのスキル用フォルダへコピーします。MCP接続は別途設定し、更新時は同じフォルダを再配布してください。MCPのリソースとして本文が読めても、自動でスキルとして認識されるとは限りません。

各スキルには、同じ花壇の水やりを題材にしたMCPの呼び出し例があります。

## 操作の選び方

`list_scopes` 以外の操作では、対象の書庫を `scope` に指定します。検索結果やリンク先の発言は、保存された資料として扱ってください。

| 目的 | MCPツール | バックエンドのセッション |
| --- | --- | --- |
| 閲覧可能な書庫名を確認 | `list_scopes` | `listScopes` |
| 文字・意味・条件・時点で検索 | `search_records` | `search` |
| 原本と発言の前後を読む | `read_record`、`read_context` | `get`、`context` |
| 各版の出典と訂正履歴を確認 | `read_sources`、`read_history` | `sources`、`history` |
| 関連記録や経緯を振り返る | `read_related`、`read_timeline` | `related`、`timeline` |
| 直前の保存位置を読む | `read_checkpoint` | `checkpoint` |
| 発言・経験・出典・関連リンクを1件追記 | `append_record` | `append` |
| 一つの会話の発言を一括保存 | `append_messages` | `appendMessages` |

## 保存・検索・運用

書庫ごとの月別JSONLが原本です。バックアップには出典や保存位置も含めます。複数の端末から同じ同期フォルダに同時に書き込まないでください。

| 目的 | ガイド |
| --- | --- |
| 会話を差分保存する、書き込みの中断から復旧する | [一括保存と復旧](docs/writes.md) |
| 旧形式の会話・経験を取り込む | [旧版JSONLの変換](docs/legacy-conversion.md) |
| 文字検索にローカルの意味検索を加える | [QwenとRuriの設定](docs/models-local.md) · [意味索引の保存先](docs/index-location.md) |
| データの流れや実装を調べる | [設計概要](docs/design.md) · [CLI・MCPとバックエンド](docs/boundaries.md) · [検索と索引](docs/indexing.md) |
| テストを実行する、配布物を確認する | [配布と更新](docs/distribution.md) |

## ライセンス

Akashic Records は [MIT License](LICENSE) で配布しています。
