# 原本と意味索引を別の場所に置く

月別JSONLと保存位置のファイルは `--root` に置きます。意味索引は既定で `<root>/derived/embeddings-v1.sqlite` に保存します。共有ボリュームに原本を置く場合は、`--index-root` で意味索引をローカルディスクに分けてください。文字索引はメモリ上に作ります。

## 保存先を指定する

`record_root` に初期化済みの保存先、`index_root` にローカルの索引ディレクトリ、`model_config` に[モデル設定](models-local.md)のパスを指定します。以下の `sample` は読み取りを許可する書庫名です。作成時と検索時は同じ索引ディレクトリを指定してください。

```sh
node src/cli.mjs rebuild --root "$record_root" --index-root "$index_root" --read sample --config "$model_config"
node src/cli.mjs search --root "$record_root" --index-root "$index_root" --read sample --config "$model_config" --query '検索する文章'
node src/cli.mjs mcp --root "$record_root" --index-root "$index_root" --read sample --config "$model_config"
```

## ディレクトリの条件

- 既存の親ディレクトリの下で、原本とその親・子、ほかの書庫や変換用入力の内部を避けてください。実体の絶対パスを使います。macOSやLinuxでは `pwd -P` で現在のディレクトリの実体を確認できます。
- 新規の索引には、未作成のパスか、実行ユーザーが所有する空のディレクトリを指定します。POSIXでは0700にします。最初の利用時にアプリが識別ファイルを作り、以降は同じ場所を利用できます。無関係なファイルがある場所や、SQLite本体・補助ファイルがリンクになっている場所は使えません。
- 原本ごとに別の索引ディレクトリを使います。SQLite本体と `-wal`・`-shm` は同期や配布の対象から外してください。索引を分けると、読み取りや再構築の際に原本をファイルシステム上でも読み取り専用にできます。

## 保存先を変更するとき

`--index-root` を変更しても既存の索引は移動・削除されません。新しい場所を指定して `rebuild` を実行し、検索結果の `model_status` を確認してください。

原本のフォルダ名だけを変更する場合はプロセスを停止し、変更後に `--root` を更新します。`--index-root` とモデル設定を保ち、書庫名と原本の内容が同じなら、既存の意味索引を再利用できます。
