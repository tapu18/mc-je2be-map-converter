import { expect, it } from "vitest";
import { parseSnbt } from "../../command/snbt.ts";
import type { NbtCompound } from "../../nbt/nbt.ts";
import { displayWarnings } from "./display.ts";
import { displayPassenger } from "./passenger.ts";

const prepare = (snbt: string) => displayPassenger(parseSnbt(snbt) as NbtCompound);

it("prepares the one mob that rides a display and names what is left out of it", () => {
  const {passenger, warnings} = prepare('{Tags:["d"],Passengers:[{id:"villager",NoAI:1b,Tags:["r"],Rotation:[90f,0f],Silent:1b,VillagerData:{profession:"minecraft:nitwit"}}]}');
  expect(passenger).toEqual({type: "villager", state: {noAi: true}, tags: ["r"], rotation: [90, 0]});
  expect(warnings).toEqual([expect.stringMatching(/^summon NBT 未対応キー: Passengers\[0\]\.Silent /), expect.stringMatching(/^summon NBT 未対応キー: Passengers\[0\]\.VillagerData /)]);
});

it("leaves the other combinations out with a reason", () => {
  for (const [snbt, reason] of [
    ['{Passengers:[{id:"pig"},{id:"pig"}]}', "one passenger"], ['{Passengers:[{id:"pig",Passengers:[{id:"cat"}]}]}', "of a passenger"],
    ['{Passengers:[{id:"item_display"}]}', "cannot seat minecraft:item_display"], ['{Passengers:[{id:"warden"}]}', "cannot seat minecraft:warden"],
    ["{Passengers:[{}]}", "no id"], ["{Passengers:1b}", "a list"],
  ] as const) {
    const {passenger, warnings} = prepare(snbt);
    expect(passenger, snbt).toBeUndefined();
    expect(warnings, snbt).toEqual([expect.stringContaining(reason)]);
    expect(displayWarnings("minecraft:text_display", parseSnbt(snbt) as NbtCompound)).toEqual(expect.arrayContaining(warnings));
  }
  expect(prepare("{Passengers:[]}")).toEqual({warnings: []});
  expect(prepare("{}")).toEqual({warnings: []});
});
