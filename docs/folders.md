# フォルダで管理する書庫

書庫は読み取り・書き込みを許可する単位です。同じペルソナで共有する会話と経験は一つの書庫に保存し、登録元のサービスを `source` で区別できます。記録を共有しないペルソナには、それぞれ別の書庫と接続権限を割り当てます。

## 保存先を用意する

新規作成時は、リポジトリの外にある既存の親ディレクトリの下に、新しい保存先を指定します。以下はmacOS・Linuxで、ホームディレクトリに `AkashicRecords` を作り、`Garden` と `Studio` の2書庫を用意する例です。保存先は利用環境に合わせて変更してください。

```sh
record_root="$HOME/AkashicRecords"
node src/cli.mjs init --folder-access --root "$record_root"
mkdir -m 700 "$record_root/scopes/Garden" "$record_root/scopes/Studio"
node src/cli.mjs scopes --root "$record_root" --read '*'
```

最後のコマンドで `{"scopes":["Garden","Studio"]}` が返れば、両方の書庫が認識されています。ここでの `'*'` は、この一覧取得だけに指定しています。

- **すでに初期化した保存先**では、`record_root` に既存のパスを設定してそのまま使います。`init` は空のディレクトリを含め、既存のパスを受け付けません。
- **旧形式から移行する場合**は、[変換時](legacy-conversion.md)に `--folder-access` を指定します。変換処理が保存先を作成するため、事前の `init` は不要です。

## 書庫を増やす

`scopes` 直下に作ったフォルダの名前が `scope` になります。月別ファイルや保存位置のファイルはアプリが作成します。

```text
<record_root>/
  .akashic-records-dev
  scopes/
    Garden/
    Studio/
```

`.akashic-records-dev` は保存形式と書庫の作成方法を識別するファイルです。名前や内容を変更せず、バックアップにも含めてください。

書庫名は1〜64文字の半角英数字、ハイフン、下線で、先頭は英数字です。大文字と小文字は区別します。大文字小文字だけが異なる名前を併用しないでください。書庫には実行ユーザーが所有する実体のフォルダを使います。POSIXでの推奨権限は0700です。

## 接続範囲

標準入出力では `--read` と `--write` に、[HTTPの複数接続設定](http.md)ではトークンごとの `read` と `write` に書庫名を指定します。次の接続は `Garden` だけを読み書きできます。読み取り専用にする場合は `--write Garden` を省きます。

```sh
node src/cli.mjs mcp --root "$record_root" --read Garden --write Garden
```

追加した書庫も含めて扱う管理用接続には `'*'` を指定できます。フォルダの追加や削除は次の操作から反映されます。接続に許可する書庫名そのものを変えるときは、起動引数やHTTP設定を更新してサーバーを再起動してください。

```sh
node src/cli.mjs mcp --root "$record_root" --read '*' --write '*'
```

- バックエンドを直接使う場合は `backend.session({ read: ['Garden'], write: ['Garden'] })` のように指定します。
- `list_scopes` は現在の接続で読める書庫名を返します。検索、保存位置の取得、追記では一つの `scope` を指定します。書庫をまたぐ出典・関連リンクは作成できません。
- 書き込み専用の接続からも保存できます。保存後の自動索引更新には同じ書庫への読み取り権限も必要です。[ローカルモデルの設定](models-local.md)と[索引の保存先](index-location.md)を参照してください。

## 初期化方法の違い

| 初期化方法 | 書庫フォルダがないときの動作 |
| --- | --- |
| `init --folder-access` | 管理者がフォルダを作るまで読み書きできません。 |
| `init` | 書庫名を指定して書き込みを許可した接続では、初回の追記時にフォルダを作成します。 |

どちらの方法でも、`'*'` を指定した操作で扱えるのは既存の書庫です。作成方法は初期化時に保存されます。起動のたびに `--folder-access` を指定する必要はありません。
