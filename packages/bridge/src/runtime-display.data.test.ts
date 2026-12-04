import { expect, it } from "vitest";
import { nbtToPlain, prepareDisplay, nbt, parseSnbt, serializeStorage, deserializeStorage } from "@je2be/core";
import { loadScenarios, readGolden } from "./scenario/load.ts";

it("normalizes all display summon fixtures to the recorded Java fields and preserves NBT types", () => {
  const scenario = loadScenarios().find(s => s.id === "convert/display-summon")!;
  const golden = readGolden(scenario)!.state.storage!["probe:display"] as Record<string, unknown>;
  for (const action of scenario.actions) {
    if (!("run" in action)) continue;
    const match = /run summon (\w+) .* (\{Tags:.*\})$/.exec(action.run);
    if (!match) continue;
    const input = parseSnbt(match[2]!);
    if (input.type !== "compound") throw Error("compound expected");
    const tags = input.value.get("Tags");
    const tag = tags?.type === "list" ? String(tags.value[0]!.value) : "";
    const normalized = prepareDisplay("minecraft:" + match[1], input);
    expect(nbtToPlain(normalized), tag).toEqual(golden[tag]);
    expect(deserializeStorage(serializeStorage(normalized))).toEqual(normalized);
    expect(normalized.value.get("width")?.type).toBe("float");
    expect(normalized.value.get("interpolation_duration")?.type).toBe("int");
    if (match[1] === "text_display") expect(normalized.value.get("text_opacity")?.type).toBe("byte");
    if (match[1] === "item_display" && normalized.value.has("item")) {
      const item = normalized.value.get("item")!;
      expect(item.type === "compound" && item.value.get("count")?.type).toBe("int");
    }
  }
});

it("rejects matrices requiring unimplemented decomposition rather than returning incorrect Java NBT", () => {
  const input = parseSnbt('{transformation:[1f,1f,0f,0f,0f,1f,0f,0f,0f,0f,1f,0f,0f,0f,0f,1f]}');
  if (input.type !== "compound") throw Error("compound expected");
  expect(() => prepareDisplay("minecraft:text_display", input)).toThrow("matrix decomposition");
  const initial = prepareDisplay("minecraft:block_display", nbt.compound({}));
  expect(initial.value.get("block_state")).toEqual(nbt.string("minecraft:air"));
});
