# 旧版JSONLの検証用変換（変換手順 v2）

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

同じスコープに入れる場合の例です。書庫や経験の閲覧範囲が違う場合は、各引数の左側に別々のスコープ名を指定します。選ぶ会話書庫が複数ある場合は、異なる明示的な引数を繰り返せます。書庫は自動で探しません。

```sh
node src/legacy/cli.mjs dry-run --input-root "$parent/input" --output "$parent/new" --conversation sample=conversations --experience sample=experiences
```

出るのはファイル数・発言行数・経験行数・未解決出典件数とSHA-256だけです。本文やパスは出力しません。dry runは出力先を作らず、不正なUTF-8、行の破損、月の不一致、同じスコープでの重複ID、壊れた訂正参照を検出して中止します。選択できる入力の合計は256 MiBです。

## 3. 新しい場所にだけ出力

確認後に同じ入力で `apply` を使います。

```sh
node src/legacy/cli.mjs apply --input-root "$parent/input" --output "$parent/new" --conversation sample=conversations --experience sample=experiences
```

- 出力先を排他的に作り、月単位でまとめて書き、正しい原本として読み戻して件数・ハッシュを検証します。既存の別データは上書きしません。同じ入力・選択と、出力が前回の照合結果と完全に一致するときの再実行は `unchanged` です。
- 会話は元のソース・会話ID・発言ID・時刻表記・本文と改行を保存します。新しい内部IDは閲覧スコープも入力として使います。
- 経験は元IDを `legacy.id` と `experience_key` に持ち、旧IDと新しい訂正参照の両方を残します。出典文字列は `legacy.unresolved_sources` にそのまま保存し、元発言が特定できたふりをしてリンクに変えません。
- 結果の原本が検証されるまで、通常の開発用ストアとして開く印を公開しません。実行環境が途中で止まり、印がない出力先が残った場合は、そのフォルダを上書きせず、別の新しい出力先で試します。
- 変換先はまだ開発用で、索引は別途再構築します。現在稼働中のサービス切り替えを行うコマンドではありません。
