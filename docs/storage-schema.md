# 保存形式と検索条件

[レコードの入力型](../src/core/schema.mjs)と[検索・参照の引数](../src/core/contracts.mjs)に対応する。書庫（`scope`）ごとに `scopes/<書庫名>/YYYY-MM.jsonl` に追記する。月は発言・作成時刻を日本時間に換算して決める。

## 原本に残す情報

- 会話は1行に1発言を保存する。登録元、会話ID、発言ID、話者、時刻表記、本文と改行を保つ。
- 経験メモには判断や発見と、その根拠や検証結果を記録する。訂正は新しい版として追記し、出典は対象の版ごとに結び付ける。
- 同じ書庫では会話・経験・出典・関連リンクを同じ月別ファイルに保存できる。閲覧範囲が異なる場合は[書庫を分ける](folders.md)。

## レコードの種類

入力にはレコード種別を `record_type` で明示する。書き込み側が `schema_version`、内部ID `id`、書庫 `scope` を付加する。同じ由来キーで本文を変更すると競合になる。経験の分類には `kind` を使う。

- `conversation_message` は同一書庫の `source`、`conversation_id`、`message_id` で識別する。書庫名は内部IDの計算に含まれる。
- `experience` は同一書庫の `source` と `experience_key` の組で識別する。登録元のない既存の経験は従来の内部IDを保つ。訂正は旧版のIDを参照する新しい記録として保持する。
- `source_link` は経験IDと同一書庫の元発言の由来キーを結ぶ。発言が未収録でもリンクは保存できる。
- `record_link` は同じ書庫にある二つの発言・経験の内部IDを結ぶ。リンク同士や自分自身への参照は受け付けない。
- 文字索引、ベクトル、検索順位、索引用ハッシュなどの派生情報は原本に書かない。モデル交換や索引削除でも、原文・出典・訂正履歴は変えない。

## 登録元と出典元

同じ閲覧範囲の会話と経験を一つの書庫にまとめる。サービス名や端末名の固定リストはない。会話の `source` は必須。経験にも登録したサービスを `source` に記録できる。どちらも `device` と `model` は任意。経験の `origin` は本人の発言や推測などの区別に使う。

- `filters.source` はレコード自体の登録元。未指定なら登録元不明も含める。指定時は登録元不明を含めない。
- `filters.evidence_source` はその版の経験に直接付いた `source_link.target.source`。発言の未収録中も検索できる。旧版の出典文字列や別の版のリンクから推測しない。時点指定ではその時点までに付いたリンクを使う。
- 両方とも大文字小文字を区別する文字列か、1〜64件の文字列配列。配列内は OR、異なる条件は AND。文字・意味・条件検索と時系列に共通。検索条件はアクセス制限には使わない。

例えば `{"source":["editor","mobile"],"evidence_source":"chat"}` は、editor または mobile から登録し、chat の会話を出典に持つ経験を探す。

## 検索と旧形式からの移行

[文字検索と意味検索](indexing.md)は、書庫ごとに会話と経験を別々に順位付けする。出典や関連リンクは、記録の参照や絞り込みに使う。

[旧版JSONLの変換](legacy-conversion.md)では、入力のコピーから新しい保存先を作る。旧版の経験IDは `legacy.id` に残る。新しい項目やリンクを含む書庫を旧実装で開かない。

## 経験の判断と結果

`project`、`tags`、`applies_to`（適用対象）を任意で指定する。アクセス権を表す `scope` とは独立している。`rationale` は採用理由、`rejected_alternatives` は `{option, reason}` の配列。決定そのものの `status` と実施・検証を分ける。未記録の実施や検証を推測で補わない。

- `implementation_status` は planned / in_progress / implemented / failed / rolled_back / cancelled。`outcome` に実施結果を記録する。
- `verification_status` は untested / passed / failed / inconclusive。`verification` に試験内容・結果、`verified_at` に最終確認時刻を記録する。
- `search_records` は `scope` と、`query`、`filters`、`as_of` の一つ以上を受け付ける。条件のみなら新しい順で、`limit` は会話と経験それぞれ1〜20件（既定5件）。
- `filters` の各項目は AND 条件。`record_type`、`kind`、`status`、`implementation_status`、`verification_status`、`role`、`source`、`conversation_id` は完全一致。`project`、`tag`（一つ）、`applies_to` はNFKC正規化と小文字化を行って一致を比べる。`from` と `through` は両端を含み、発言・作成時刻で絞る。日付だけなら日本時間の1日、時刻付きならタイムゾーンを指定する。

### 条件を組み合わせる例

次の例では `record_root` に既存の保存先を設定し、`sample` を対象の書庫名に置き換える。該当する項目がない書庫では空の結果になる。

```sh
node src/cli.mjs search --root "$record_root" --read sample --as-of 2026-02-01 --filters '{"project":"庭園","kind":"decision"}'
node src/cli.mjs search --root "$record_root" --read sample --filters '{"has_open_items":true}'
node src/cli.mjs timeline --root "$record_root" --read sample --filters '{"failed":true}' --order desc --limit 10
```

## 会話の前後と訂正

- `read_context({scope, id, before, after})` の `id` は検索結果の内部ID。書庫、ソース、会話IDがすべて同じ発言を月をまたいで読む。前後は各0〜20件、既定3件。全発言に `sequence` があればその順、欠ければ発言時刻順。同時刻は原本順を保つ。`parent_message_id` は元の分岐元IDで、前後の一覧は別の枝も含み得る。`conversation_title`、`device`、`model` も記録できる。
- 訂正時は新しい `experience_key`、直前の内部IDを示す `supersedes`、任意の `revision_reason` を使う。`read_history({scope, id, offset, limit})` はどの版からも初版から順に返す。既定10版、最大50版。`next_offset` が null なら終端。
- `read_sources` と履歴の `sources` は各版に直接付いたものだけ。出典未収録なら `message` は null。古い根拠を新しい結論へ自動では引き継がない。

## 希望・制約と有効期間

- `kind` には decision / finding / experiment / hypothesis / issue に加えて preference（好み・希望）、constraint（制約）、event（出来事）を指定できる。表明された気持ちは出典を添えて記録し、推測の場合は区別する。
- `author` は記録者、`origin` は user_statement / assistant_suggestion / inference / observation / import。記録者と根拠の由来を分ける。旧版からの変換は import。どちらも検索条件に使える。
- `valid_from` は開始を含み、`valid_until` は終了を含まない。タイムゾーン付きの時刻で、片側を省略するとその側の期限はない。開始前の訂正は旧版を無効にしない。訂正後に期限が切れても旧版を自動復活させない。
- 通常検索の経験は有効な版だけ。`filters.validity` で active / upcoming / expired / all を指定できる。指定すると経験に絞る。all でも訂正済みの版は履歴で確認する。`verified_from` と `verified_through` は最終確認時刻の範囲。
- `open_questions` と `next_actions` は文字列配列。`has_open_items: true` は resolved を除き、状態が open またはどちらかに項目がある経験。`failed: true` は実施が failed / rolled_back または検証が failed の経験。いずれも filters に指定する。
- `artifacts` は `{name, location?, version?}` の配列。名前を `filters.artifact` で絞り込める。場所と版も文字・意味検索の対象で、参照先は自動で開かない。

## 時点・経緯・関連記録

`as_of` を指定すると、元発言の `sent_at`、経験と各種リンクの `created_at` がその時点までの記録から、訂正関係と有効期間を計算する。日付だけなら日本時間のその日の末尾を含む。後日取り込んだ原文も発言時刻に従うため、当時の取り込み状況を復元する機能ではない。日付範囲を表す `filters.from` と `through` だけでは過去の版に戻らない。

- `read_history` はその時点の最新記録を `current_id`、有効な版を `effective_id` で示す。有効な版がなければ後者は null。相談や試行の根拠は各版の `revision_reason`、`rationale`、`sources` を確認する。
- `read_related` は `scope` と `id` を受け取り、直接の関連だけを双方向にたどる。`direction` は incoming / outgoing / both（既定）。`relation` で明示リンクの種類や、出典 source、訂正 supersedes、返信 reply_to を選べる。未収録の出典は `read_sources` で確認する。
- `append_record` で明示リンクを保存する場合、`record_type` は record_link。`from_id`、`to_id`、`relation`、`created_at` と任意の `note` を指定する。種類は related / supports / contradicts / implements / verifies / follows / blocks / resolves。例として試験記録から決定へ verifies を張ると、決定側で incoming の verifies を検索できる。
- `read_timeline` は `scope` 内の経験と発言を時系列に並べる。既定では訂正前や期限切れも含み、経験に `superseded` と `validity` を添える。`include_revisions: false` で通常の検索と同様に絞り込む。`order` は asc（既定）か desc。`related_to` は指定の内部IDと直接関連した記録に絞る。任意の `query` は文字一致のみで、`filters` は通常検索と共通。`month_day` は日本時間の月日（例 `02-01`）で年をまたいで振り返る。
- 履歴・関連・時系列は `offset` と `limit` でページを指定する。続きは返された `next_offset` の値を `offset` に渡し、ほかの引数を変えずに取得する。ページ間に原本が変われば順序や件数も変わり得る。
- 過去の版の意味索引がない場合も時点指定の文字検索、条件検索、履歴は利用できる。意味検索は現在の索引と内容が一致する分のみを使い、不足は `partial` として示す。
