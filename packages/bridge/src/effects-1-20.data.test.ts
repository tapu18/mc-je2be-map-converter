import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { matchesNbt, nbtToPlain, parseSnbt, upgrade1_20_2Data, upgrade1_20_2Pattern, type NbtCompound } from "@je2be/core";

// The answers of Java to the cases of effects-1-20/cases.ts (#1668).
type Saved = { ActiveEffects: string | null; active_effects: string | null };
type Answers = { ids: Record<string, string>; written: Record<string, Saved>; compared: Record<string, boolean> };
const recorded = JSON.parse(readFileSync(new URL("./effects-1-20/java.json", import.meta.url), "utf8")) as Record<string, Answers>;
const old = recorded["1.20.1"]!, compound = (text: string) => parseSnbt(text) as NbtCompound;

it("names every number as Java does", () => {
  expect(Object.keys(old.ids)).toHaveLength(33);
  for (const [name, id] of Object.entries(old.ids)) {
    expect(nbtToPlain(upgrade1_20_2Data(compound(`{ActiveEffects:[{Id:${id}}]}`)))).toEqual({ active_effects: [{ id: name }] });
  }
});

it("matches the same conditions as Java 1.20.1", () => {
  // What the pig of the record saves, in the new form.
  const pig = compound('{active_effects:[{ambient:0b,show_icon:1b,show_particles:1b,duration:20000,id:"minecraft:speed",amplifier:1b},{ambient:0b,show_icon:1b,show_particles:1b,duration:20000,id:"minecraft:strength",amplifier:0b}]}');
  expect(Object.fromEntries(Object.keys(old.compared).map(text => [text, matchesNbt(pig, upgrade1_20_2Pattern(compound(text)), true)]))).toEqual(old.compared);
});
