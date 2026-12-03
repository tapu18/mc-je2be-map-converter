import { expect, it } from "vitest";
import { JavaServer } from "./java.ts";

it("Java rejects multiple-capable score conditions and stores to a removed entity holder", async () => {
  const java = await JavaServer.start();
  try {
    await java.exec("tick freeze");
    await java.exec("scoreboard objectives add v dummy");
    await java.exec('summon armor_stand 9 -60 8 {Tags:["probe"],NoGravity:1b,UUID:[I;286331153,286331153,286331153,286331153]}');
    await java.exec("scoreboard players set @e[tag=probe] v 5");
    for (const polarity of ["if", "unless"]) {
      for (const condition of ["@e[tag=probe] v matches 5", "#fake v = @e[tag=probe] v", "@a v matches 5"]) {
        const response = await java.exec(`execute ${polarity} score ${condition} run say unexpected`);
        expect(response).toMatch(/Only one entity is allowed/);
      }
    }
    await java.exec("execute store result score @e[tag=probe] v run kill @e[tag=probe]");
    expect(await java.exec("scoreboard players get 11111111-1111-1111-1111-111111111111 v")).toContain("has 1");
  } finally { await java.stop(); }
});
