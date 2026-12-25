## 26.3 の形に直せない行を含む 1.20.4 の関数（#1384）

Java 1.20.4 の実サーバーで自作の関数を動かし、同じワールドを変換して BDS 1.26.71.1 と照合した（`packages/bridge/src/versioned-grammar-unconverted.servers.test.ts`。スコアが全部一致、3 回とも成功）。

- 次の行を含む関数を、Java 1.20.4 は読み込む。対象がなくて行が失敗しても、後ろの行は動く
  - 旧アイテム tag の専用フィールドへの書き込み：`data modify entity … Item.tag.HideFlags set value 1`
  - 旧アイテム tag を条件にした NBT パス：`execute if data entity … {Item:{id:…,tag:{…}}}`
  - 旧形式の `block_state` を、`Name` を書かずに条件にした NBT パス：`execute if data entity … {block_state:{Properties:{…}}}`
- `return run <失敗する上の書き込み>` は、関数をそこで終える。呼び出し元の後ろの行は動く
- 変換後は、これらの行だけが `UNSUPPORTED` としてログに出て失敗し、ほかの行は Java と同じスコアになる。コマンドブロックから呼ぶ関数と `minecraft:tick` の関数の両方で確かめた

確かめたのは、Java でも行が失敗する（対象がない）配置だけ。
