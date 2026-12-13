# フォルダで管理する書庫

書庫は閲覧・書き込みの範囲を表す。同じペルソナで共有する会話と経験は一つの書庫に保存し、使ったサービスは各レコードの `source` で区別する。別のペルソナには別の書庫と接続権限を割り当てる。検索条件を変えても接続権限は増えない。

## 最初の準備

新規作成時は存在しないディレクトリを `record_root` に指定する。以下は一時ディレクトリで試す例。共有ボリュームを使う場合は、利用者が指定した専用の保存先に置く。旧形式の書庫を直接指定しない。

```sh
record_root="$(mktemp -d)/archive"
node src/cli.mjs init --folder-access --root "$record_root"
```

既存のデータを[変換](legacy-conversion.md)するときは変換コマンドで `--folder-access` を指定する。その場合は事前の init は不要。この設定は保存先のマーカーに残り、起動ごとの指定は不要。

## 書庫を増やす

`scopes` 直下に追加するフォルダの名前がそのまま `scope` になる。以下は任意の名前を使った構成例。月別ファイルや番兵を先に作る必要はない。

```text
<record_root>/
  .akashic-records-dev
  scopes/
    Garden/
      read-pin.txt
      write-pin.txt
    Studio/
      write-pin.txt
```

1. 書庫フォルダを作る。名前は1〜64文字の半角英数字、ハイフン、下線。先頭は英数字。大文字・小文字まで一致させ、大小だけが異なる名前やOSの予約名を避ける。
2. 読み取りをPINで制限する場合は、先に `read-pin.txt` を置く。これがない書庫は読み取り権限を持つ接続がPINなしで読める。ファイルを取り除くと、その時点から同じ扱いになる。
3. 最後に必須の `write-pin.txt` を置く。これを外すと書庫は一覧に出ず、読み書きも停止する。管理モードでは入力された書庫名からフォルダやPINを自動生成しない。
4. PINは各ファイルに半角数字6〜12桁を1件だけ書く。呼び出し時も先頭の0を保つため文字列で渡す。互換用の `read_pin.txt` と `write_pin.txt` も認識する。同じ用途のファイルを二重に置かない。

フォルダとPINファイルには実行ユーザー所有の実体を使う。POSIXではフォルダ0700、ファイル0600を推奨。グループや他ユーザーが書き込めるもの、シンボリックリンク、ハードリンクされたPIN、壊れた設定は拒否する。PINは平文なのでファイルへのアクセス自体も制限する。接続元の認証は入口で別途管理する。PINを会話本文、起動引数、Git、ログに残さない。

## 接続範囲

以下は標準入出力の例。[HTTPで接続する場合](http.md)も、トークンごとの `read` と `write` に同じ書庫名を指定する。HTTPからも書庫の追加とPINの変更を次の操作で確認できる。

通常はペルソナごとに接続を分ける。以下の接続は Garden だけを扱う。別の書庫の正しいPINを持っていても使えない。

```sh
node src/cli.mjs mcp --root "$record_root" --read Garden --write Garden
```

新規書庫も扱う管理用接続だけに `'*'` を許可する。フォルダ・PINの変更は次の操作時に反映される。書庫追加のたびのコード変更やプロセス再起動は不要。読み取り専用なら `--write` を省く。

```sh
node src/cli.mjs mcp --root "$record_root" --read '*' --write '*'
```

- バックエンドは `backend.session({ read: ['Garden'], write: ['Garden'] })` のように指定する。動的に追加される書庫への許可は各配列で `'*'` を指定する。ワイルドカードは起動側の権限設定にだけ使える。
- `list_scopes` / `session.listScopes()` は現在読める名前を `scopes` に返す。保護された書庫を含める場合は `read_pins` に書庫名をキーとする読み取りPINの辞書を渡す。指定したPINが不一致なら要求を拒否する。
- 検索、時系列、履歴、出典、原本、関連記録、前後、番兵は毎回一つの `scope` を指定する。保護された書庫では同時に `read_pin` を渡す。書庫間の出典・関連リンクは作成できない。
- `append_record` と `append_messages` は `scope` と `pin`（書き込み用）を指定する。読み取りPINのある書庫で自動索引も使う場合は、同じ接続に読み取り権限を与えて `read_pin` も渡す。書き込みだけでも保存でき、後で読み取り権限のある接続から再索引できる。
- CLIでの確認例を以下に示す。`scopes` は読み取りPINなしで見える範囲を列挙する。`--pin-stdin` は検索・時系列・再索引では読み取りPIN、復旧では書き込みPINを標準入力から一つ受け取る。MCPの標準入力には使用しない。

```sh
node src/cli.mjs scopes --root "$record_root" --read '*'
node src/cli.mjs search --root "$record_root" --read Garden --pin-stdin --filters '{"source":["editor","mobile"]}' < "$record_root/scopes/Garden/read-pin.txt"
node src/cli.mjs timeline --root "$record_root" --read Studio --filters '{"source":"editor","evidence_source":"chat"}'
```

モデルを使うときは [ローカルモデル](models-local.md) と [索引の分離](index-location.md) を参照。共有ボリュームには原本を置き、SQLiteは書き込みホストのローカル領域に `--index-root` で分離する。複数端末から同じデータを同時更新しない。

## 既存の開発モード

従来の `init` は個別に許可した書庫をPINなしで自動作成できる試作用。ワイルドカードではこのモードでも設定済みのフォルダしか扱えない。共有運用には初期化または変換時に `--folder-access` を使い、PINファイルを外しても書き込みが許可されない構成にする。マーカーを手で書き換えない。
