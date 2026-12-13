# 保存スキーマ案

新規の統合版専用。既存サービスの設定・原本は変更しない。表記・ID規則は試作前の提案であり、旧データの変換は別作業とする。

## 引き継ぐもの

- 月別JSONLを原本とする。会話は1行1発言、経験は1行1記録。統合版では閲覧範囲が同じレコードを共通JSONLに混在させられる。閲覧範囲が異なる原本は別の保存領域に分ける。月は従来どおり日本時間で決める。
- 会話：元のソース、会話ID、発言ID、話者、元の時刻表記、本文と改行を保つ。同じ発言IDが別ソースや会話に存在しても区別する。
- 経験：元の記録ID、作成時刻、種類、状態、根拠、試行、出典、訂正履歴を保つ。変換を理由に旧IDを再計算しない。原本の追記と重複判定は検索索引から独立させる。

## 新しく定義するもの

共通にするのは `schema_version`、レコードの種類、統合版内部の安定IDだけ。本文と時刻の意味は種類別に定義する。経験メモ内の「判断・知見・仮説」等と、レコードが会話か経験かを区別するため、共通の型名候補は `record_type` とする。既存の由来キーは内部IDと別に保持する。

- `conversation_message`：書庫の固定IDと元の由来キーを持つ。書庫の表示名やフォルダ名は名称変更できるよう、安定IDとは別に扱う。
- `experience`：構造化されたメモ。内容の訂正は置換先IDを参照する新しい記録として保持する。
- `source_link`：経験IDと参照先の書庫ID・ソース・会話ID・発言IDを結ぶ。参照解決の成否は索引側で再確認できるため、原本リンクと解決状態を分ける。書庫が未取り込みでもメモとリンクは保存する。
- 文字索引、ベクトル、検索順位、索引用ハッシュなどの派生情報は原本に書かない。モデル交換や索引削除でも、原文・出典・訂正履歴は変えない。

## 原本と索引の分離

同じ閲覧範囲の月ファイルには会話・経験・出典リンクを一緒に追記できる。各行の `record_type` に従って、会話用と経験用の文字・意味索引へ振り分け、出典は参照の読取モデルへ反映する。候補を出す前に閲覧可能な領域を限定し、返却時に再確認する。索引の分離だけを原本のアクセス境界にしない。

## 互換性と試作

まず人工データで読み書き・再構築を確認する。将来のインポートは旧原本の読み取り専用コピーを受け取り、別ディレクトリに出力する。本文・時刻・由来キーの一致、件数、近接する同一IDの区別、訂正先の整合、再実行時の重複なしを検証する。既存形式を読めることと、旧サービスが新形式を読めることは別で、後者は当面保証対象にしない。

## 経験の判断と結果

`project`、`tags`、`applies_to`（適用対象）を任意で指定する。アクセス権を表す `scope` とは独立している。`rationale` は採用理由、`rejected_alternatives` は `{option, reason}` の配列。決定そのものの `status` と実施・検証を分ける。未記録の実施や検証を推測で補わない。

- `implementation_status` は planned / in_progress / implemented / failed / rolled_back / cancelled。`outcome` に実施結果を記録する。
- `verification_status` は untested / passed / failed / inconclusive。`verification` に試験内容・結果、`verified_at` に最終確認時刻を記録する。
- `search_records` は `scope` と、`query` または `filters` を受け付ける。併用も可能。条件のみなら新しい順で、`limit` は会話と経験それぞれ1〜20件（既定5件）。
- `filters` は AND 条件。`record_type`、`kind`、`status`、`implementation_status`、`verification_status`、`role`、`source`、`conversation_id` は完全一致。`project`、`tag`（一つ）、`applies_to` はNFKC正規化と小文字化を行って一致を比べる。`from` と `through` は両端を含み、発言・作成時刻で絞る。日付だけなら日本時間の1日、時刻付きならタイムゾーンを指定する。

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
