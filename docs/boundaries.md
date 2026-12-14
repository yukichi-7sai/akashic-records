# CLI・MCPとバックエンドの役割

CLI、MCPの標準入出力（stdio）、Streamable HTTPは、同じNode.jsのバックエンドを呼び出す。接続方式によって認証や終了処理は異なるが、書庫の権限検査、保存形式、検索方法は共通。バックエンドはMCPの型やSDKに依存せず、単独でも呼び出せる。

```mermaid
flowchart LR
    H["MCPクライアント"] --> T["標準入出力"]
    H --> P["Streamable HTTP・Bearer認証"]
    T --> M["MCPアダプター"]
    P --> M
    M --> K["権限に応じたスキルの配布"]
    C["CLI"] --> B["バックエンドのセッション"]
    M --> B
    B --> W["記録・復旧"]
    B --> R["検索・参照"]
    W --> J["書庫別・月別JSONL"]
    J --> I["文字索引・意味索引"]
    R --> I
    R --> J
```

## 処理の分担

| 処理 | 担当するモジュール | 主な役割 |
| --- | --- | --- |
| 起動 | [CLI](../src/cli.mjs) | 保存先とモデルを設定し、コマンドに応じてバックエンドやMCPを起動する |
| ツールの公開 | [MCPアダプター](../src/mcp/adapter.mjs) | セッションに応じてツールを登録し、入力と応答をMCPの形式に合わせる |
| 権限の検査 | [バックエンド](../src/core/backend.mjs)・[書庫へのアクセス](../src/core/access.mjs) | 操作ごとに入力を検証し、対象書庫への読み書きを許可するか判定する |
| 記録 | [ストア](../src/core/store.mjs)・[ジャーナル](../src/core/journal.mjs) | 重複と参照先を確認し、書庫ごとに原本と保存位置を追記する |
| 検索と参照 | [索引](../src/core/index.mjs)・[参照](../src/core/references.mjs) | 対象の記録を絞り込み、種類別の検索結果や出典・履歴を返す |

バックエンドが原本への追記を確定した後、条件がそろえば意味索引の更新を予約する。索引を作り直しても保存済みの発言や経験は変わらない。[保存と復旧](writes.md) · [索引の更新](indexing.md)

## 接続ごとの権限とプロセスの管理

起動側は `createBackend` を呼び、接続ごとに許可する書庫を `backend.session({ read, write })` に渡す。リクエストの `scope` は操作対象を指定する。読み取りと書き込みは独立しており、書き込み専用の接続から原本や保存位置は読み出せない。

- [標準入出力](../src/mcp/stdio.mjs)では、起動時の `--read` と `--write` から作ったセッションを使う。
- [HTTPの認証](../src/mcp/http-access.mjs)では、起動時にトークンごとのセッションを用意する。[HTTPサーバー](../src/mcp/http.mjs)はリクエストごとに認証し、対応するセッションでMCPサーバーを作る。クライアントが切断しても共有バックエンドは動作を続ける。HTTPの待受を停止した後、CLIは索引更新の終了を待ってバックエンドを閉じる。
- 別の接続方式を追加するときも、接続元の認証と許可範囲の決定をその接続方式の実装で行い、操作は同じセッションに委ねる。[入力形式](../src/core/contracts.mjs)と[書庫の管理](folders.md)を参照。

## Skills over MCP

両方の入口で `createMcpServer` がセッションの `readable` と `writable` に対応するカタログを選び、[MCP Skills 拡張](https://skills.extensions.modelcontextprotocol.io/)（`io.modelcontextprotocol/skills`）を登録する。ツールを使うクライアントは、拡張に未対応でも従来の手順で接続できる。[権限ごとの一覧とローカル配置](../README.md#接続に合わせて使う)

- `src/mcp/skills.mjs` はMCP起動時にモジュールの場所を基準にファイルを読む。配布対象は指定した3フォルダの `SKILL.md` と `agents/openai.yaml` のみ。追加ファイルや書庫を走査しない。必須ファイルの欠落、リンク、スキル定義の不備などでカタログを作れない場合は起動を中止する。同梱ファイルを復元して再起動する。
- 読み取り、書き込み、両方の3種類を起動時にメモリ上で作り、HTTPリクエスト間でも同じ内容を使う。各カタログには配布するファイルだけを含める。`skills/list`、`skills/get`、通常の `resources/list`、`resources/directory/read`、`resources/read` が同じ範囲を参照する。クライアントが送るURIをファイルパスに変換しない。
- [TypeScript SDKのサーバー拡張](https://ts.sdk.modelcontextprotocol.io/v2/servers/skills) が各ファイルのサイズとSHA-256ダイジェストを含む一覧を作る。クライアントは `skills/list` または `skills/get` の内容と取得したファイルを照合し、利用時の承認を扱う。配布ファイルに実際の書庫名や認証情報を埋め込まない。
