# 旧版JSONLからの移行

`src/legacy/cli.mjs` は、旧形式の会話と経験を新しい保存先へ変換するオフラインコマンドです。移行対象の月別JSONLだけを専用の入力先にコピーして使います。稼働中の書庫を直接入力にしないでください。索引、保存位置（番兵）、認証情報、設定は移行しません。

## 1. 変換の入力を用意する

`parent` には、入力のコピーと新しい保存先を安全に保管できる既存ディレクトリの絶対パスを指定します。以下のパスは利用環境に合わせて変更してください。`input` と `new` はどちらも未作成の名前を選びます。

```sh
parent="/path/to/migration"
node src/legacy/cli.mjs prepare --input-root "$parent/input"
mkdir -m 700 "$parent/input/conversations" "$parent/input/experiences"
```

会話のコピーを `conversations`、経験のコピーを `experiences` に置きます。対象は `YYYY-MM.jsonl` 形式の月別ファイルです。シンボリックリンクやハードリンクは使えません。

## 2. 変換結果を事前に確認する

同じ書庫 `Sample` に会話と経験をまとめる例です。閲覧範囲が異なる場合は、各引数の `=` の左側に別々の書庫名を指定してください。`--folder-access` は変換後の書庫を[フォルダで管理](folders.md)する指定です。省略すると、書庫名を指定して書き込みを許可した接続から初回の追記時に書庫を作成できます。

```sh
node src/legacy/cli.mjs dry-run --folder-access --input-root "$parent/input" --output "$parent/new" --conversation Sample=conversations --experience Sample=experiences
```

`dry-run` は出力先を作らず、変換方式（`migration_version`）、件数（`counts`）、入力と出力のハッシュ（`source_sha256`、`output_sha256`）を返します。本文やパスは出力しません。

不正なUTF-8、行の破損、月の不一致、同じ書庫での重複ID、大文字小文字だけが違う書庫名、壊れた訂正参照を検出して中止します。選択できる入力の合計は256 MiBです。

### 複数の登録元を同じ書庫に入れる

会話の入力が `desktop`、`web`、`mobile` に分かれている場合、出力する書庫名をそろえて `--conversation` を繰り返します。会話の `source` は元データをそのまま使います。同じ会話ID・発言IDでも `source` が異なれば別レコードです。登録元も含めて一致する重複は、事前に確認が必要です。

```sh
node src/legacy/cli.mjs dry-run --folder-access --input-root "$parent/input" --output "$parent/new" --conversation Sample=desktop --conversation Sample=web --conversation Sample=mobile --experience Sample=experiences
```

経験の登録元が入力全体で確実に分かる場合だけ、例えば `--experience Sample:editor=experiences` とします。不明・混在なら省略します。元のIDを照合した後に登録元を付け、訂正元と訂正先を新しい内部IDで結び直します。どちらの場合も `origin` は import です。

## 3. 新しい保存先に書き出す

確認したコマンドの `dry-run` だけを `apply` に変えます。以下は会話と経験の入力がそれぞれ一つの場合です。

```sh
node src/legacy/cli.mjs apply --folder-access --input-root "$parent/input" --output "$parent/new" --conversation Sample=conversations --experience Sample=experiences
```

変換処理は出力先を新規に作成し、書き出した原本を読み戻して件数とハッシュを照合します。初回の成功時は `mode: applied`、入力・選択・出力が前回の結果と完全に一致する再実行では `mode: unchanged` を返します。既存の出力に変更があれば処理を中止します。

途中で停止し、初期化が完了していない出力先が残った場合は、マーカーを手動で作成せず、別の新しい出力先を指定して事前確認からやり直してください。

## 4. 切り替え前に照合する

- `apply` の件数とハッシュを `dry-run` の結果と照合します。発言の登録元、会話ID、発言ID、時刻表記、本文と改行を確認します。新しい内部IDの計算には書庫名も使います。
- 変換方式v3では、旧IDを `legacy.id` に保持し、`experience_key` は `legacy:<旧ID>` になります。経験の `project` と `tags` は通常の検索項目にも保存されます。旧形式の出典文字列は `legacy.unresolved_sources` に残ります。元の発言と照合できたものにだけ、別途出典リンクを付けてください。
- 変換先の書庫に接続ごとの権限を設定し、[検索と履歴](storage-schema.md)を確認します。意味検索を使う場合は[索引を再構築](indexing.md)します。
- 日次保存を再開する前に、会話ごとに取り込み済みの最後の発言を確認してください。変換処理は稼働サービスの保存先や定期タスクの設定を変更しません。
