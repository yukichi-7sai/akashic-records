# 旧版JSONLの検証用変換（変換手順 v3）

変換時に `project` と `tags` を経験の通常フィールドにも保存する。旧ID・旧フィールドは `legacy` に残し、未解決の出典文字列も文字検索の対象にする。以前の変換先に上書きせず、再変換には新しい出力先を指定する。変換手順 v1 の出力も読み取り時に旧フィールドを参照できる。

旧版の会話と経験を、新しい開発用レコードに写す**オフラインの試行用コマンド**です。稼働中のデータルートを直接入力にせず、空の場所に選んだ月別JSONLだけをコピーします。索引、番兵、PIN、認証情報、設定は変換しません。

## 1. 変換の入力を用意する

`prepare` には実体の絶対パスを指定します。既存ディレクトリにはマーカーを追加できません。例では、準備後に作った `conversations` と `experiences` に、明示的に許可した月ファイルだけを入れます。

```sh
parent="$(cd "$(mktemp -d)" && pwd -P)"
node src/legacy/cli.mjs prepare --input-root "$parent/input"
mkdir "$parent/input/conversations" "$parent/input/experiences"
```

`YYYY-MM.jsonl` 以外の補助ファイルは取り込みません。シンボリックリンクでディレクトリを指定したり、ハードリンクで月ファイルを代用したりせず、通常のファイルとしてコピーします。

## 2. まずdry run

同じ書庫に入れる場合の例です。書庫や経験の閲覧範囲が違う場合は、各引数の左側に別々の書庫名を指定します。入力ディレクトリは明示します。以下の例は出力を[フォルダで管理する書庫](folders.md)にします。

```sh
node src/legacy/cli.mjs dry-run --folder-access --input-root "$parent/input" --output "$parent/new" --conversation Sample=conversations --experience Sample=experiences
```

本文やパスは出力しません。変換方式、件数とハッシュを確認します。dry runは出力先を作らず、不正なUTF-8、行の破損、月の不一致、同じ書庫での重複ID、大文字小文字だけが違う書庫名、壊れた訂正参照を検出して中止します。選択できる入力の合計は256 MiBです。

### 複数の登録元を同じ書庫に入れる

会話の入力が `desktop`、`web`、`mobile` に分かれている場合、出力する書庫名をそろえて `--conversation` を繰り返します。会話の `source` は元データをそのまま使います。同じ会話ID・発言IDでも `source` が異なれば別レコードです。登録元も含めて一致する重複は、事前に確認が必要です。

```sh
node src/legacy/cli.mjs dry-run --folder-access --input-root "$parent/input" --output "$parent/new" --conversation Sample=desktop --conversation Sample=web --conversation Sample=mobile --experience Sample=experiences
```

経験の登録元が入力全体で確実に分かる場合だけ、例えば `--experience Sample:editor=experiences` とします。不明・混在なら省略します。元のIDを照合した後に登録元を付け、訂正元と訂正先を新しい内部IDで結び直します。どちらの場合も `origin` は import です。

## 3. 新しい場所にだけ出力

確認したコマンドの `dry-run` だけを `apply` に変えます。下記は会話入力が一つの場合です。

```sh
node src/legacy/cli.mjs apply --folder-access --input-root "$parent/input" --output "$parent/new" --conversation Sample=conversations --experience Sample=experiences
```

- 出力先を排他的に作り、月単位でまとめて書き、正しい原本として読み戻して件数・ハッシュを検証します。既存の別データは上書きしません。同じ入力・選択と、出力が前回の照合結果と完全に一致するときの再実行は `unchanged` です。
- 会話は元のソース・会話ID・発言ID・時刻表記・本文と改行を保存します。新しい内部IDは閲覧スコープも入力として使います。
- 経験は元IDを `legacy.id` と `experience_key` に持ち、旧IDと新しい訂正参照の両方を残します。出典文字列は `legacy.unresolved_sources` にそのまま保存し、元発言が特定できたふりをしてリンクに変えません。
- 結果の原本が検証されるまで、通常の開発用ストアとして開く印を公開しません。実行環境が途中で止まり、印がない出力先が残った場合は、そのフォルダを上書きせず、別の新しい出力先で試します。
- `--folder-access` の出力は各書庫の `write-pin.txt` が用意されるまで利用できません。必要な `read-pin.txt` を先に置きます。変換は既存のPINをコピーしません。指定を省略すると従来の開発モードになります。
- 切り替え前に原本・出典・各会話の最後の保存位置を確認して、索引を別途再構築します。旧番兵は自動移行されません。変換だけで稼働サービスや日次タスクは変わりません。
