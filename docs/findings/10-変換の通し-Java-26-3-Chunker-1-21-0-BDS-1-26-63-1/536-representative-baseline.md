# 代表マップ区画1〜4の BDS 基準（#536）

対象: Java 26.3、BDS 1.26.66.1、Chunker 1.21.0、Geyser revision `e9271c00413bc75d0df5b3c4f1d9ca9c9764d4c7`。

`ece17b1` の区画定義を `runRepresentativeMap` で単独実行し、初期ワールドを変換して全入力を実行した。区画の比較・入力・正規化は変更していない。観測は区画ごとに生成した `bedrock.json` の `comparison.passed` を用いた。

| 区画 | 全観測点 | 今回の一致 | 基準へ記録した安定した一致 |
| --- | ---: | ---: | ---: |
| blocks | 37 | 6 | 6 |
| progress | 28 | 1 | 1 |
| circuits | 56 | 33 | 31 |
| entities | 41 | 4 | 4 |

ID は `packages/bridge/src/representative-map/bedrock-baseline.json` の `matched` に記録した。blocks は各室の `bridge-retracted`、progress は `entrance`、circuits は入口と6室の initial / signal-wrong / empty / loaded / cleared、entities は入口と1室目の initial / early / reset。

circuits の bay-1-powered と bay-3-powered は今回カウンタ8で一致した。一方、ほかの powered は7または9で、Java の8と異なった。stopped は Java の9に対し16〜26だった。#406 の3回の記録でもこのカウンタが変動しているため、powered / stopped は基準に含めない。既存テストは、両版それぞれで増加・停止を検査する。

blocks の6つの clues は、看板と書見台の文字・本の内容が一致してもブロック状態が比較不能になった。`standing_sign` の `ground_sign_direction=4`、`lectern` の `cardinal_direction=west,powered_bit=false,direction=1` を Geyser の逆引きで一意に Java へ戻せない。受け持ちが明確でない6点は null とし、#536 に一覧を記録した。ほかの不一致には基準ファイルで受け持ち番号を記録した。

再現は `docs/representative-map.md` の「BDS の一致点の基準」の4区画実機テスト。基準からの退行、ID の欠落・重複・未登録は `bedrock-baseline.ts` が失敗にする。新しい一致 ID はログで通知する。
