import { expect, it } from "vitest";
import { nbtToPlain, prepareDisplay, nbt, parseSnbt, serializeStorage, deserializeStorage, normalizeCommandIR, runtimeFamilies, type CommandIR } from "@je2be/core";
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

// #782: older summon NBT goes through the version boundaries, then prepareDisplay must equal what each Java version stored.
const legacyVersions: Record<string, string[]> = {
  "convert/display-summon-legacy": ["1.20.6", "1.21.4", "1.21.10", "26.2", "26.3"],
  "convert/display-summon-mixed-lists": ["1.21.10", "26.2", "26.3"],
};
/** Java ≤26.2 stores `{Name, Properties}`; the converted runtime keeps the 26.3 serialization. */
const currentBlockState = (stored: unknown) => {
  if (typeof stored === "string") return stored;
  const {Name, Properties} = stored as {Name: string; Properties?: Record<string, string>};
  return Properties && Object.keys(Properties).length ? {id: Name, properties: Properties} : Name;
};
for (const [id, versions] of Object.entries(legacyVersions)) {
  it.each(versions)(`${id}: normalizes Java %s summon NBT to the stored block_state and transformation`, version => {
    const scenario = loadScenarios().find(s => s.id === id)!;
    const golden = readGolden(scenario, undefined, version === "26.3" ? undefined : version)!;
    const stored = golden.state.storage!["probe:display"] as Record<string, {block_state: unknown; transformation: unknown}>;
    const summons = scenario.actions.flatMap(action => "run" in action ? [/run summon (\w+) .* (\{Tags:\["(\w+)"\].*\})$/.exec(action.run)] : []).filter(m => m);
    expect(summons.length).toBe(Object.keys(stored).length);
    for (const [, type, snbt, tag] of summons as RegExpExecArray[]) {
      expect((golden.state.scores!.ok as Record<string, number>)[tag!], tag).toBe(1);
      const ir: CommandIR = {source: "", context: [], command: {name: "summon", nodes: [
        {kind: "argument", name: "entity", parser: "minecraft:resource", start: 0, end: 0, value: {kind: "resource", id: "minecraft:" + type, tag: false}},
        {kind: "argument", name: "nbt", parser: "minecraft:nbt_compound_tag", start: 0, end: 0, value: {kind: "nbt", value: parseSnbt(snbt!)}},
      ]}};
      const normalized = normalizeCommandIR(ir, version);
      if (!normalized.ok) throw Error(normalized.reason);
      const nbtNode = normalized.ir.command!.nodes[1]!.value;
      if (nbtNode?.kind !== "nbt" || nbtNode.value.type !== "compound") throw Error("compound expected");
      const result = nbtToPlain(prepareDisplay("minecraft:" + type, nbtNode.value)) as Record<string, unknown>;
      expect({block_state: result.block_state, transformation: result.transformation}, `${version} ${tag}`)
        .toEqual({block_state: currentBlockState(stored[tag!]!.block_state), transformation: stored[tag!]!.transformation});
      expect(runtimeFamilies.some(family => family.assess({status: "parsed", ir: normalized.ir}).status === "runtime"), tag).toBe(true);
    }
  });
}
