# QwenとRuriで索引を作る・検索する

MCPアダプターは検索・読取・追記の入口で、埋め込み・索引の管理はバックエンドにあります。以下は合成データだけで、外部公開せずに両方のモデルを試す手順です。

## モデルの準備

- **Qwen:** 同じ端末で動くOllamaに `qwen3-embedding:0.6b` を用意します。URLはHTTPのループバック、またはOSがその端末自身に割り当てているIPv4リテラルに限ります。DNS名、リダイレクト、外部APIは使いません。モデルの実体はOllamaの `/api/tags` のダイジェストで確認し、`/api/embed` の切り詰めを無効にします。
- **Ruri:** 検索専用のPython仮想環境にPyTorch、Transformers（4.48以上）、SentencePiece、protobufを用意します。独立したローカルのRuri v3 310Mスナップショット（safetensors、トークナイザ、`1_Pooling/config.json` のmean pooling設定）を指定します。CPUで実行し、ネットからの自動取得、リモートコード、他サービスの仮想環境を使いません。文書・検索文で接頭辞を分け、マスク付き平均プーリングとL2正規化を行います。[モデル作者の説明](https://huggingface.co/cl-nagoya/ruri-v3-310m)
- [設定例](../examples/models.example.json)から、実際の接続値とモデルの固定リビジョンを記入したローカル設定ファイルを作ってください。アプリはモデルを自動で入れません。

## RuriをOllamaでも比較する

Ollama側で動作を検証したRuri v3のモデルを用意できる場合は、Python用の設定を残し、Ollama用の項目を別の `name` で追加できます。指定したモデルタグは実行前に同じ端末のOllamaへ登録してください。

```json
{
  "provider": "ollama",
  "name": "ruri-ollama",
  "model": "replace-with-local-ruri-tag",
  "url": "http://127.0.0.1:11434",
  "profile": "ruri-v3",
  "dimensions": 768
}
```

`profile: "ruri-v3"` は検索文に `検索クエリ: `、索引に入れる文書に `検索文書: ` を付けます。省略時はこれまでどおりQwenの前処理です。同じモデルタグでもプロファイルを変えれば別世代となり、Ollama版とPython版のベクトルは再利用・混在しません。既存モデルを切り替える前に、両者の検索結果を分けて比較してください。既定の設定例はQwen＋Python版Ruriのままです。

## 合成データで実行

macOS / Linuxの例です。`model_config` には上で用意した設定ファイルを指定します。

```sh
npm ci --ignore-scripts
temp_dir="$(mktemp -d)"
model_config="/path/to/your/models.json"
node src/cli.mjs init --root "$temp_dir/dev"
node examples/seed-model-demo.mjs "$temp_dir/dev"
node src/cli.mjs rebuild --root "$temp_dir/dev" --read sample --config "$model_config"
node src/cli.mjs search --root "$temp_dir/dev" --read sample --config "$model_config" --query '暗くなってから開花する植物'
```

両モデルが動作している場合、再構築の `models` と検索の `model_status` に両方が `ready` と出ます。MCPのstdioまたは[HTTP](http.md)起動時に同じ `--config "$model_config"` と索引の保存先を指定すれば、保存済み索引を使います。モデル設定を渡さなければ文字検索だけです。

## 保存と失敗時の動作

[フォルダ管理の書庫](folders.md)では、読み取りPINがある場合は検索・再索引に `--pin-stdin` を指定して読み取りPINを標準入力から渡してください。MCPでの追記後に自動更新を希望する場合は書き込み用の `pin` に加えて `read_pin` を渡します。

- 原本は引き続き閲覧範囲・月別のJSONLです。検索に使うSQLiteのうち、文字索引はメモリ上、意味索引だけがSQLiteに再作成可能な形式で保存されます。既定は原本ルートの `derived/embeddings-v1.sqlite` で、`--index-root` により原本とは別のローカル専用ディレクトリへ置けます。[原本と意味索引の分離](index-location.md)別のデータベースサービスは不要です。SQLiteや続きの `-wal` や `-shm` を複数端末で同期する前提ではありません。
- ベクトルは閲覧範囲・会話／経験・モデル世代で分けます。モデルの実体・次元・前処理・分割方式が変わった場合は別世代となり、同じ世代なら変わらないチャンクを再利用します。新モデルを追加しても他のモデルを再計算しません。
- レコードの保存は埋め込みを待ちません。MCPは同じ書庫の読み書きを許可した場合だけ、モデルが設定されていれば追記後に差分更新を予約します。書き込み専用の接続、終了前に処理しきれなかった分や失敗した分は、読み取り権限を持つプロセスで `rebuild` を実行してください。直接呼ぶ場合は `createBackend({ dataRoot, models, autoIndex: true })` で有効になり、`await backend.idle()` でキューの完了を待てます。
- 未作成は `not_built`、一部未反映は `partial`、全件反映は `ready`、モデル障害は `unavailable` です。`indexed` と `pending` は対象のチャンク数です。更新中も現在の原本とID・位置・内容が一致するチャンクだけを使います。文字検索と別モデルは独立して利用できます。検索は会話と経験を別々に順位付けし、異なるモデルの生の類似度は直接比較しません。
- モデル設定とHTTPクライアントの権限設定は別ファイルです。索引世代の保管期限は自動管理しません。
