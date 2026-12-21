import type { Rewrite } from "silkport";

// BE では銅ゴーレムの手持ちの成分を読めず、種類だけを hasitem で判定できる（docs/findings/04-Script-API/1136-copper-golem.md）。
// 元の箱に関数が入れるのは独自データ付きの紙1枚だけなので、紙を持っていれば成立とする。距離と NoAI は Java の行のまま残す。
export default {
  functions: {
    "t3:has_item/note"(call) {
      return call.runCommand("execute if entity @s[hasitem={item=paper,location=slot.weapon.mainhand}]") > 0 ? 1 : 0;
    },
  },
} satisfies Rewrite;
