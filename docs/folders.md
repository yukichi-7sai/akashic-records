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
    Studio/
```

書庫名は1〜64文字の半角英数字、ハイフン、下線。先頭は英数字。名前は大文字・小文字まで一致させる。フォルダは実行ユーザーが所有する実体を使い、POSIXでは0700を推奨する。管理モードでは書き込みリクエストからフォルダを作成しない。

以前のPINファイルは参照しない。旧版で読み取りPINに頼っていた場合は、更新前に HTTP 設定や起動オプションで、各接続の読み書き権限を対象書庫だけに絞る。書庫とレコードは移行不要。

## 接続範囲

以下は標準入出力の例。[HTTPで接続する場合](http.md)も、トークンごとの `read` と `write` に同じ書庫名を指定する。HTTPからも書庫フォルダの追加・削除を次の操作で確認できる。

通常はペルソナごとに接続を分ける。以下の接続は Garden だけを扱う。別の書庫にはアクセスできない。

```sh
node src/cli.mjs mcp --root "$record_root" --read Garden --write Garden
```

新規書庫も扱う管理用接続だけに `'*'` を許可する。フォルダの変更は次の操作時に反映される。書庫追加のたびのコード変更やプロセス再起動は不要。読み取り専用なら `--write` を省く。

```sh
node src/cli.mjs mcp --root "$record_root" --read '*' --write '*'
```

- バックエンドは `backend.session({ read: ['Garden'], write: ['Garden'] })` のように指定する。動的に追加される書庫への許可は各配列で `'*'` を指定する。ワイルドカードは起動側の権限設定にだけ使える。
- `list_scopes` / `session.listScopes()` は、現在の接続で読める書庫名を `scopes` に返す。
- 検索や番兵の取得は、一つの `scope` を指定する。書庫間の出典・関連リンクは作成できない。
- `append_record` と `append_messages` は `scope` を指定する。自動索引には同じ接続の読み取り権限も必要。書き込み専用の接続から保存し、別の読み取り接続から再索引することもできる。

```sh
node src/cli.mjs scopes --root "$record_root" --read '*'
node src/cli.mjs search --root "$record_root" --read Garden --filters '{"source":["editor","mobile"]}'
node src/cli.mjs timeline --root "$record_root" --read Studio --filters '{"source":"editor","evidence_source":"chat"}'
```

モデルを使うときは [ローカルモデル](models-local.md) と [索引の分離](index-location.md) を参照。共有ボリュームには原本を置き、SQLiteは書き込みホストのローカル領域に `--index-root` で分離する。複数端末から同じデータを同時更新しない。

## 既存の開発モード

従来の `init` は個別に許可した書庫を自動作成できる試作用。ワイルドカードではこのモードでも設定済みのフォルダしか扱えない。共有運用には初期化または変換時に `--folder-access` を使い、未作成の書庫を拒否する構成にする。マーカーを手で書き換えない。
