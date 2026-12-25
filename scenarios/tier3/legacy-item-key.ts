import type { Rewrite } from "silkport";
import { ItemStack, type Entity } from "@minecraft/server";

const stackOf = (entity: Entity): ItemStack | undefined => entity.getComponent("minecraft:item")?.itemStack;

export default {
  functions: {
    // 旧形式のアイテムの tag は BE に残らない。鍵の印は、召喚する関数がエンティティのタグとして付ける。
    "t3:count"(call) {
      const count = (tag: string, matches = (_stack: ItemStack) => true) => call.dimension.getEntities({ type: "minecraft:item", tags: [tag] })
        .filter((entity) => { const stack = stackOf(entity); return stack !== undefined && matches(stack); }).length;
      call.scores.set("#key", "t", count("t3_key", ({ amount }) => amount === 3));
      call.scores.set("#none", "t", count("t3_none"));
    },
  },
} satisfies Rewrite;
