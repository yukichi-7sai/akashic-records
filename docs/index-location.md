# 原本と意味索引を別の場所に置く

`--root` は月別JSONLの原本、`--index-root` は作り直せるローカルの意味索引を指します。文字索引は従来どおりメモリ内です。権限は従来どおり、読み取りに `--read`、書き込みに `--write` で書庫を明示します。

```sh
node src/cli.mjs rebuild --root "$record_root" --index-root "$index_root" --read sample --config "$model_config"
node src/cli.mjs search --root "$record_root" --index-root "$index_root" --read sample --config "$model_config" --query '検索する文章'
node src/cli.mjs mcp --root "$record_root" --index-root "$index_root" --read sample --config "$model_config"
```

- `$index_root` は、原本・原本の親または子・別のマーク済み原本や変換入力の内側を避けた、既存の物理ディレクトリの下を指定します。絶対パスを使い、シンボリックリンクによる別名を避けてください。macOSで作業場所の実体を確認するには `pwd -P` が使えます。
- 索引ディレクトリは未作成か、現在のユーザー所有で他ユーザーからアクセスできない空のディレクトリ（POSIXでは0700）を使います。意味索引の初回利用時にアプリがマーカーを作成し、それ以降は専用ディレクトリとして再利用します。既存の無関係なファイル、リンクされたSQLiteとその補助ファイルは受け付けません。異なる検証用データセットには別の索引ディレクトリを使用します。
- SQLite本体とそのWAL・SHMは `--index-root` の中に置きます。`--write` を指定しない読み出しと索引再構築は原本を書き換えないため、原本をファイルシステムでも読み取り専用にできます。SQLiteは同期・配布対象にしません。
- 原本フォルダ名だけを変更する場合はプロセスを止め、起動時の `--root` だけを新しい名前にします。`--index-root` とモデル設定を保ち、原本・スコープが変わっていなければ同じ意味索引が使えます。検索・再構築で原本のバージョンとモデル世代を確認してから索引を使います。
- `--index-root` を省略した既存の開発用設定は、意味索引を `<root>/derived` に置く従来の動作を保ちます。指定しただけでその旧索引を移動・削除することはありません。
