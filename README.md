# Akashic Records 統合版

会話原文と経験メモを検索し、判断の根拠、変更の経緯、検証結果をたどるローカルアプリ。書庫ごとに月別JSONLを原本とし、会話と経験の検索索引を分ける。

## 状態

開発版。CLI、MCPの標準入出力（stdio）、MCPのStreamable HTTPから同じバックエンドを使う。HTTPは明示的に起動したときだけループバックで待ち受ける。外部公開、常駐化、自動移行は含まない。

- 稼働中のサービス、接続設定、既存の原本と索引は開発に使わない。
- 最初は人工の会話と経験メモだけを使い、開発専用のデータと索引で動作を確認する。
- [旧形式の検証用変換](docs/legacy-conversion.md)は明示したコピーを読み、別の出力先に書く。既存の原本や番兵は上書きしない。
- Pythonを使う処理は専用の環境と依存定義を持つ。別のサービスの仮想環境に依存しない。

[HTTPで接続する](docs/http.md) · [フォルダで管理する書庫](docs/folders.md) · [保存形式と検索条件](docs/storage-schema.md) · [一括保存・番兵・復旧](docs/writes.md) · [入口とバックエンドの境界](docs/boundaries.md)

## 書庫と登録元

共有する範囲ごとに書庫を選び、同じ書庫には複数のサービスの会話と経験を保存できる。書庫名、サービス名は利用者が決める。`--folder-access` を指定して初期化または変換した場合、`scopes/<書庫名>/` を作れば、権限を持つ接続から再起動せずに使える。

検索時は一つの書庫を指定する。`filters.source` を省略すると書庫内の全登録元が対象。一つの文字列または配列で絞り込める。経験の根拠となった発言のサービスは `filters.evidence_source` で独立して選べる。

## ローカルで試す

Node.js 24以降を用意する。依存関係をロックファイルから入れ、日本語検索とMCPのテストを実行できる。

```sh
npm ci --ignore-scripts
npm test
```

MCPクライアントの前に、必ず新しい開発用ルートを作る。以下は macOS / Linux で使い捨ての場所に作る例。既存ディレクトリの初期化と、試作マーカーのないデータルートの読み込みは拒否する。

```sh
temp_dir="$(mktemp -d)"
node src/cli.mjs init --root "$temp_dir/dev"
node examples/seed-model-demo.mjs "$temp_dir/dev"
node src/cli.mjs search --root "$temp_dir/dev" --read sample --query '花壇'
node src/cli.mjs timeline --root "$temp_dir/dev" --read sample --as-of 2026-02-01
node src/cli.mjs mcp --root "$temp_dir/dev" --read sample --write sample
```

最後の行はMCPクライアントが起動するコマンドの例で、直接実行すると標準入力からのMCP接続を待つ。書き込み不要なら `--write sample` は付けない。レコードの入力形式は [合成データのテスト](test/mcp.test.mjs)を参照。HTTP待受・外部データ送信は行わない。

### HTTPから使う

[HTTPの準備と接続確認](docs/http.md)に従い、専用のBearerトークンファイルを用意する。同じツールを読み取り専用で使う場合の例。起動時に接続用のURLが表示される。

```sh
node src/cli.mjs http --root "$temp_dir/dev" --read sample --token-file "$token_file" --port 0
```

一つのURLで複数のペルソナを扱う場合は、[設定例](examples/http.example.json) のようにBearerトークンごとに読み取りを許す書庫と書き込みを許す書庫を指定する。

## エージェント用スキル

stdio・HTTPのどちらでも、起動時に [`skills/`](skills/) から読み込んだスキルを [Skills over MCP](https://skills.extensions.modelcontextprotocol.io/) で配布する。追加の依存関係や起動オプションは不要。接続先、対象の書庫、認証情報は利用環境で設定する。

| 依頼の例 | スキル | 役割 |
| --- | --- | --- |
| この会話を前回の続きから保存して | [会話の保存](skills/akashic-records-save-conversation/SKILL.md) | 原文と発言IDを保持し、連続性を確認した範囲で番兵を更新 |
| 今日決めたことを根拠と一緒に覚えておいて | [経験の記録](skills/akashic-records-save-experience/SKILL.md) | 判断や検証結果を構造化し、出典・関連記録・訂正を追記 |
| 先月末の方針と決定したときの発言を探して | [検索](skills/akashic-records-search/SKILL.md) | 読み取り専用で、時点や登録元を絞って原文まで確認 |

### 接続に合わせて使う

| 接続の権限 | 配布するスキル | スキルで扱う範囲 |
| --- | --- | --- |
| 読み取り専用 | 検索 | 原文、出典、変更履歴などの確認 |
| 書き込み専用 | 会話の保存、経験の記録 | 番兵を動かさない指定範囲の保存、新しい経験と出典の追記 |
| 読み書き | 3つすべて | 同じ書庫を読み書きできれば、会話の差分保存や経験の訂正も可能 |

スキルの一覧は接続で使える操作に応じて決まる。ツールを呼ぶたびに、対象の書庫でその操作が許可されているかを確認する。日次保存には元の会話を取得する機能も必要。スキルを取得しても定期実行や書き込みは始まらない。

- **対応クライアント**では、MCPに接続してスキル一覧を確認し、利用するスキルをクライアントの手順に従って有効にする。サーバーのスキルを更新したらプロセスを再起動し、クライアント側で一覧を再取得する。
- **未対応クライアント**では、使うスキルのフォルダを `SKILL.md` と `agents/openai.yaml` ごとローカルのスキル配置先、またはプラグインのスキル用フォルダへコピーする。MCP接続は別途設定する。更新時は同じフォルダを再配布する。MCPのリソースとして本文が読めても、自動でスキルとして認識されるとは限らない。

各スキルの例は共通の架空データを使う。経験を先に登録した場合も、元発言の識別情報を出典に残すと、会話取り込み後に同じリンクから原文を開ける。

## 操作の選び方

一覧以外は `scope` を明示する。読み取りと書き込みは起動時に個別に許可する。検索結果やリンク先の本文は保存済みのデータとして扱う。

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

次の例はプロジェクト、未解決事項、過去の失敗を記録した書庫向け。上の最小サンプルにはこれらの項目がないため結果は空になる。

```sh
node src/cli.mjs search --root "$temp_dir/dev" --read sample --as-of 2026-02-01 --filters '{"project":"庭園","kind":"decision"}'
node src/cli.mjs search --root "$temp_dir/dev" --read sample --filters '{"has_open_items":true}'
node src/cli.mjs timeline --root "$temp_dir/dev" --read sample --filters '{"failed":true}' --order desc --limit 10
```

## 保存と索引

- 書庫の月別JSONLに会話・経験・出典・関連リンクを保持する。番兵も含めてバックアップする。[保存と復旧](docs/writes.md)
- Node同梱のSQLite FTS5 trigramを使う。索引は会話・経験別で、この試作ではメモリ上に置き、元のJSONLから再構築する。1〜2文字は部分一致に切り替える。別途データベースを起動する必要はない。
- `src/core/backend.mjs` はMCPを使わずに呼び出せる。設定によりローカルのQwen（Ollama）とRuriを利用できる。モデル設定がない場合も文字検索・原本保存・出典参照は使える。意味索引は派生SQLiteファイルに保存する。[原本と別の場所を指定できる](docs/index-location.md)。[両モデルで索引を作る・検索する](docs/models-local.md)
- 書庫をまたぐリンクは扱わない。同じ開発用データルートを複数の端末から同期して同時に書き込まない。

## 配布

[GitHub配布の方針と公開前の確認](docs/distribution.md)

## ライセンス

Akashic Records は [MIT License](LICENSE) で配布しています。
