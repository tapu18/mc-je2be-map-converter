import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { dumpJavaWorld } from "../java-dump.ts";
import type { Vec3 } from "../scenario/types.ts";
import { runRepresentativeMap, type Checkpoint, type RepresentativeMap } from "./run.ts";

it("matches Java's sign faces, rotation and setblock success after a signal", async () => {
  const destination: Vec3 = [8, -58, 9];
  const occupied: Vec3 = [9, -58, 9];
  const button = { pos: [8, -58, 8] as Vec3, facing: "south" as const, label: "Place signs" };
  const blockText = "minecraft:oak_sign[rotation=12]";
  const facingChange = "minecraft:oak_sign[rotation=4]";
  const front = ["Lower both", "", "Check the back", "Then lift one"];
  const back = ["Lever\norder", "Left", "Right", ""];
  const sign = (first: string[], second: string[] = ["", "", "", ""], waxed = false) =>
    `{front_text:{messages:${JSON.stringify(first)}},back_text:{messages:${JSON.stringify(second)}},is_waxed:${Number(waxed)}b}`;
  const original = sign(["Original", "Keep me", "", "End"], ["Back", "", "", ""], true);
  const scores = ["placed", "kept", "replaced", "unchanged", "rotated"];
  const positions = [destination, occupied];
  type SignView = {type: string; rotation?: number; waterlogged: boolean; text: unknown[] | null};
  const normalize = (type: string, rotation: unknown, waterlogged: boolean) => type === "minecraft:oak_sign"
    ? `minecraft:oak_sign[rotation=${rotation},waterlogged=${waterlogged}]` : type;
  const checkpoint = (id: string): Checkpoint => ({
    id,
    observe: { scores: ["sign_probe"] },
    required: [...scores.map(key => `scores.sign_probe.${key}`), ...positions.flatMap(pos => [
      `blocks.${pos.join(",")}`, `blockText.${pos.join(",")}`,
    ])],
    extra: {
      java: async server => {
        const blocks = dumpJavaWorld(server.worldDirectory, { blocks: { from: destination, to: occupied } }).blocks!;
        return {
          blocks: Object.fromEntries(blocks.map(block => [block.pos.join(","), normalize(block.type, block.states.rotation, block.states.waterlogged === "true")])),
          blockText: Object.fromEntries(blocks.map(block => {
            const data = block.nbt as { front_text?: { messages: string[] }; back_text?: { messages: string[] }; is_waxed?: number } | undefined;
            return [block.pos.join(","), data?.front_text && data.back_text
              ? [data.front_text.messages.join("\n"), data.back_text.messages.join("\n"), data.is_waxed === 1] : null];
          })),
        };
      },
      bedrock: async server => {
        const response = await server.request<Record<string, SignView>>("signText", { positions });
        if (!response.ok || !response.result) throw Error(`BE sign observation: ${response.error}`);
        const readings = Object.entries(response.result);
        return {
          blocks: Object.fromEntries(readings.map(([key, view]) => [key,
            normalize(view.type === "minecraft:standing_sign" ? "minecraft:oak_sign" : view.type, view.rotation, view.waterlogged),
          ])),
          blockText: Object.fromEntries(readings.map(([key, view]) => [key, view.text])),
        };
      },
    },
  });
  const functionId = "representative:signs/place";
  const layout: RepresentativeMap = {
    spawn: [8, -58, 8],
    setup: ["gamerule minecraft:respawn_radius 0", "scoreboard objectives add sign_probe dummy",
      ...scores.map(score => `scoreboard players set ${score} sign_probe -1`),
      "fill 7 -59 6 10 -59 10 stone"],
    sections: [{
      id: "signs",
      bounds: { from: [7, -59, 6], to: [10, -56, 10] },
      setup: [],
      commandBlocks: [{ pos: [8, -58, 7], kind: "impulse", facing: "north", command: `function ${functionId}`, alwaysActive: false }],
      buttons: [button],
      datapack: { functions: { [functionId]: [
        `execute if block ~ ~ ~2 air store result score placed sign_probe run setblock ~ ~ ~2 ${blockText}${sign(front)} keep`,
        `setblock ~1 ~ ~2 ${blockText}${original}`,
        `execute store success score kept sign_probe run setblock ~1 ~ ~2 ${blockText}${sign(front)} keep`,
        `execute store success score replaced sign_probe run setblock ~ ~ ~2 ${blockText}${sign(front, back, true)}`,
        `execute store success score unchanged sign_probe run setblock ~ ~ ~2 ${blockText}${sign(front, back, true)}`,
        `execute store success score rotated sign_probe run setblock ~ ~ ~2 ${facingChange}${sign(front, back, true)}`,
      ] } },
      start: checkpoint("before"),
      steps: [{ button, ticks: 25 }],
      finish: checkpoint("after"),
    }],
  };
  const temporary = mkdtempSync(join(tmpdir(), "je2be-signs-"));
  try {
    const result = await runRepresentativeMap(layout, join(temporary, "signs"));
    const section = result.sections[0]!;
    if (!("checkpoints" in section)) throw Error(JSON.stringify(section));
    const [before, after] = section.checkpoints;
    expect(before?.state.blocks?.[destination.join(",")]).toBe("minecraft:air");
    expect(after?.state.blocks?.[destination.join(",")]).toBe("minecraft:oak_sign[rotation=4,waterlogged=false]");
    expect(after?.state.scores?.sign_probe).toEqual({ placed: 1, kept: 0, replaced: 1, unchanged: 0, rotated: 1 });
    expect(after?.state.blockText?.[destination.join(",")]).toEqual([front.join("\n"), back.join("\n"), true]);
    expect(after?.state.blockText?.[occupied.join(",")]).toEqual(["Original\nKeep me\n\nEnd", "Back\n\n\n", true]);
    for (const {id, comparison} of section.checkpoints) expect(comparison.passed, `${id}: ${JSON.stringify(comparison)}`).toBe(true);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
