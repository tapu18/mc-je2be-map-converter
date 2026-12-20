import type { Rewrite, RewriteRuntime } from "silkport";
import { system, type Entity } from "@minecraft/server";

// team の代わりに、区画の中にいる防具立てを直接数える。
const near = (entity: Entity, x: number) => Math.abs(entity.location.x - x) < 8;
let runtime: RewriteRuntime;

export default {
  functions: {
    "t3:inspect"(call) {
      const { x, y, z } = call.location;
      let opened = 0;
      for (const guard of call.dimension.getEntities({ type: "minecraft:armor_stand", tags: ["guard"] })) {
        if (!near(guard, x)) continue;
        call.scores.set(guard, "guards", 5);
        opened++;
      }
      call.scores.set("#opened", "t", opened);
      if (opened) call.runCommand("setblock ~ ~2 ~ gold_block");
      // Java のままの関数を呼ぶ。その中の行は、直前に書いたスコアを読む。
      call.scores.set("#returned", "t", call.runFunction("t3:double") ?? -1);
      // 呼び出しの外からの書き込みも、ランタイムのスコアになる。
      const source = { dimension: call.dimension, location: call.location, rotation: call.rotation };
      system.runTimeout(() => {
        runtime.scores.set("#timer", "t", 3);
        runtime.at(source).runFunction("t3:timer");
      }, 5);
      return opened;
    },
  },
  start(started) { runtime = started; },
} satisfies Rewrite;
