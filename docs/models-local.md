# ローカルモデルで意味検索を使う

`--config` にモデル設定を指定すると、文字検索に加えて、言い回しが異なる会話や経験も検索できます。QwenとRuriは個別にも併用でも設定できます。文字検索と条件検索だけを使う場合は、この設定は不要です。

## モデルの準備

[設定例](../examples/models.example.json)から使うモデルの項目だけを残し、ローカルの設定ファイルに保存します。モデルごとに異なる `name` を指定してください。HTTP接続のトークンや書庫権限は[別の設定ファイル](http.md)で管理します。

- **Qwen（Ollama）**　同じ端末で動くOllamaに `qwen3-embedding:0.6b` を用意します。URLはHTTPのループバック、またはOSがその端末自身に割り当てているIPv4リテラルに限ります。DNS名、リダイレクト、外部APIは使いません。モデルの実体はOllamaの `/api/tags` のダイジェストで確認し、`/api/embed` の切り詰めを無効にします。
- **Ruri（Python）**　検索専用のPython仮想環境にPyTorch、Transformers（4.48以上）、SentencePiece、protobufを用意します。独立したローカルのRuri v3 310Mスナップショット（safetensors、トークナイザ、`1_Pooling/config.json` のmean pooling設定）を指定します。CPUで実行し、ネットからの自動取得、リモートコード、他サービスの仮想環境を使いません。文書・検索文で接頭辞を分け、マスク付き平均プーリングとL2正規化を行います。[モデル作者の説明](https://huggingface.co/cl-nagoya/ruri-v3-310m)

アプリはモデルを自動取得しません。Ruriの `python` と `checkpoint` には実体の絶対パス、`revision` には使用するリビジョンを指定します。

## サンプルで動作を確認する

macOS・Linuxでリポジトリのルートから実行します。`model_config` を用意した設定ファイルのパスに置き換えてください。

```sh
npm ci --ignore-scripts
demo_root="$(mktemp -d "${TMPDIR:-/tmp}/akashic-records.XXXXXXXX")/records"
model_config="/path/to/your/models.json"
node src/cli.mjs init --root "$demo_root" --folder-access
mkdir -m 700 "$demo_root/scopes/sample"
node examples/seed-model-demo.mjs "$demo_root"
node src/cli.mjs rebuild --root "$demo_root" --read sample --config "$model_config"
node src/cli.mjs search --root "$demo_root" --read sample --config "$model_config" --query '暗くなってから開花する植物'
```

設定した各モデルについて、再構築結果の `models` と検索結果の `model_status` で `status` が `ready` になっているか確認します。[状態の見方と再構築](indexing.md)

## 自分の書庫で使う

1. 上の `rebuild` と `search` で `"$demo_root"` を書庫の保存先、`sample` を対象書庫名に置き換えます。実行には読み取り権限が必要です。
2. [意味索引の保存先](index-location.md)を分ける場合は、両方のコマンドに `--index-root "$index_root"` を追加します。SQLite本体とその補助ファイルは複数端末で同期しないでください。
3. MCPのstdioまたは[HTTP](http.md)の起動コマンドにも、同じ `--config` と索引の保存先を指定します。

MCPからの追記後に索引を自動更新するには、対象書庫の読み書き権限が同じ接続に必要です。書き込み専用の接続で保存した場合や、更新が完了する前に停止した場合は `rebuild` を実行してください。

バックエンドを直接呼び出す場合は、`createBackend({ dataRoot, models, autoIndex: true })` で自動更新を有効にし、`await backend.idle()` でキューの完了を待てます。

## OllamaでRuriを使う場合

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

`profile: "ruri-v3"` は検索文に `検索クエリ: `、索引に入れる文書に `検索文書: ` を付けます。省略時はQwenの前処理を使います。同じモデルタグでもプロファイルを変えれば別世代となり、Ollama版とPython版のベクトルは再利用・混在しません。既存モデルを切り替える前に、両者の検索結果を分けて比較してください。
