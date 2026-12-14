# MCPをHTTPで使う

`http` コマンドで起動したプロセスだけが `127.0.0.1` で待ち受ける。[Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) のエンドポイントは `/mcp`。同じMCPツールを標準入出力で使う場合は `mcp` コマンドを使う。どちらもバックエンドが書庫ごとに読み取りと書き込みの権限を確認する。

## 読み取り専用の接続を確認する

Node.js 24以降を用意し、リポジトリのルートから実行する。以下はmacOS・Linuxで一時ディレクトリにサンプル書庫と専用トークンを作る例。`--port 0` で空きポートを自動選択する。出力されたURLはプロセスを停止するまで有効。

```sh
npm ci --ignore-scripts
demo_dir="$(mktemp -d "${TMPDIR:-/tmp}/akashic-records.XXXXXXXX")"
node src/cli.mjs init --root "$demo_dir/records" --folder-access
mkdir -m 700 "$demo_dir/records/scopes/sample"
node examples/seed-model-demo.mjs "$demo_dir/records"
node -e 'require("node:fs").writeFileSync(process.argv[1], require("node:crypto").randomBytes(32).toString("base64url"), {mode:0o600,flag:"wx"})' "$demo_dir/reader.token"
node src/cli.mjs http --root "$demo_dir/records" --read sample --token-file "$demo_dir/reader.token" --port 0
```

MCPクライアントの接続方式に Streamable HTTP を選び、起動時に標準出力へ1行だけ出るJSONの `url` を設定する。Bearerトークンの欄に `reader.token` の内容を設定する。HTTPヘッダーを直接設定するクライアントでは `Authorization` に `Bearer` と空白を付けたトークンを渡す。クライアントの秘密情報管理機能を使い、URL、コマンド引数、会話本文、リポジトリに値を書かない。

`tools/list` で読み取り用の9ツールを確認する。`search_records` を `{"scope":"sample","query":"花壇"}` で呼ぶと会話と経験が各1件返る。接続確認にはMCPクライアントを使う。ブラウザーからのGETや専用のヘルスチェック用URLは提供していない。

[Skills over MCP](../README.md#接続に合わせて使う) 対応クライアントでは、同じURLとBearerトークンで `skills/list` に検索用の1件だけが出る。`skills/get` で `skill://akashic-records-search/SKILL.md` の情報を取得し、`resources/read` で同じURIの本文を取得できる。記録用のスキルはURIを直接指定しても取得できない。

確認が済んだら Ctrl+C で停止し、サンプル用のトークンも含めて一時ディレクトリを片付ける。

## 自分の書庫での起動と権限

`--root` には初期化済みの保存先を指定する。HTTP接続には専用のトークンを作成し、サンプル用とは別に保管する。

- ポートを固定するなら `--port` に1〜65535を指定する。省略または0ならOSが決める。使用中の番号では起動に失敗し、別のサービスを停止しない。
- 一つのトークンなら `--token-file` と、許可する書庫ごとの `--read` または `--write` を使う。両方を与えると全11ツールを使える。書き込み専用接続には追記用の2ツールだけを出す。
- 複数のペルソナや権限を同じURLで扱う場合は [HTTP設定の例](../examples/http.example.json) を保護されたローカル領域にコピーして使う。各 `tokenFile` は絶対パスまたは設定ファイルからの相対パス。例では同じフォルダに異なる3個のトークンファイルを用意する。異なる権限に同じトークンは使えない。
- `--http-config` と `--token-file`、`--read`、`--write` の併用はできない。1〜64件の `clients` を指定し、それぞれに少なくとも一つの読み取りまたは書き込み先が必要。トークンと権限の変更はHTTPプロセスの再起動で反映する。
- [書庫をフォルダで管理](folders.md)する場合、書庫フォルダの追加や削除は次の操作から反映する。自動検出用の `"*"` は新規書庫の権限も与えるため、通常のペルソナ用接続には対象の書庫名を指定する。各ツールの操作は Bearer トークンに紐づく書庫別の権限に従う。
- [ローカルモデル](models-local.md)を使うときは `--config` でモデル設定を指定する。意味索引を別の場所に置く場合は [索引の分離](index-location.md) に従い `--index-root` を指定する。

複数クライアントでモデルと分離した索引も使う場合の起動例。環境変数には各ファイルやディレクトリのパスを設定する。

```sh
node src/cli.mjs http --root "$record_root" --http-config "$http_config" --config "$model_config" --index-root "$index_root" --port "$port"
```

## 接続の保護と停止

トークンはクライアントごとに独立した乱数から作成する。例では32バイトをbase64urlで表現する。サーバーは英数字と `-._~+/` からなる32〜512文字と末尾の任意のパディングを受け付ける。実際の設定とトークンはソースツリー、原本、共有・同期領域の外に置く。POSIXでは実行ユーザー所有で、トークンは0600、設定は0600または0644を使用する。シンボリックリンクや複数のハードリンクがあるファイルは拒否する。

接続ごとに同じURLへ認証付きPOSTを送る。HTTPリクエスト間でMCPセッションIDを保持しない。[従来の初期化手順](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)にもSDKのステートレスモードで対応する。クライアントが切断しても共有バックエンドは動作を続ける。SIGINT または SIGTERM で新規接続を止め、最大5秒でHTTP接続を閉じた後、実行中の索引処理を待ってバックエンドを閉じる。

既定のHostは待受ポートの `127.0.0.1` と `localhost`。Originがある場合はHostと対応する完全なオリジンを照合する。別途用意したHTTPSリバースプロキシが外部のHostを保持する場合のみ、`allowedOrigins` に `https://gateway.example.invalid` のような正確なHTTPSオリジンを登録する。パスや末尾のスラッシュは付けない。転送ヘッダーから権限を決定しない。この設定で待受アドレスは変わらず、TLS終端、トンネル、OAuth、常駐登録は行わない。

| 応答 | 確認箇所 |
| --- | --- |
| 401 | Bearerトークンの有無と接続先の設定 |
| 403 | Host、ポート、Originの組み合わせ |
| 404 / 405 | パス `/mcp`、POSTメソッド、MCPメソッド名 |
| 400 / 415 | UTF-8、JSON形式と `application/json`。圧縮されたリクエストは受け付けない |
| 413 | HTTP本文全体の上限は8 MiB。MCPの付加情報も含め、発言を小さな単位に分割する |
| ツールの `isError` | 接続の読み書き権限、書庫名、入力や原本の状態 |

保存結果の到達前に通信が切れた場合は、[番兵と再試行の手順](writes.md)に従って確認する。
