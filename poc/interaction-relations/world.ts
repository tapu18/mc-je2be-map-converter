// #1064: interaction のクリック記録から execute on target / attacker の実行者を解決する。Java・BDS で同じ手順を流すための共通部分。
import type { BedrockServer } from "../../packages/bridge/src/bedrock.ts";
import { waitBedrockTicks } from "../../packages/bridge/src/poc-kit.ts";
import type { Scenario } from "../../packages/bridge/src/scenario/types.ts";

export const players = ["ClickProbeA", "ClickProbeB"] as const;
export type PlayerName = typeof players[number];
const [A, B] = players;
/** Feet positions. Each player looks at the interaction from its own side. */
export const stands: Record<PlayerName, [number, number, number]> = {[A]: [8.5, -60, 10.5], [B]: [8.5, -60, 14.5]};
export const pad: [number, number, number] = [8.5, -60, 12.5];

const objectives = ["fn_target", "fn_attacker", "fn_nbt", "fn_at", "fn_positioned", "cb_target", "cb_attacker", "cb_tag"];
const add = (objective: string) => `run scoreboard players add @s ${objective} 1`;
const self = "@e[type=interaction,tag=pad]";

export const scenario: Scenario = {
  id: "interaction-relations",
  description: "interaction のクリック関係（#1064）",
  setup: [
    "gamerule spawn_mobs false",
    ...objectives.map(id => `scoreboard objectives add ${id} dummy`),
    `summon interaction ${pad.join(" ")} {Tags:["pad"],width:1f,height:1.5f}`,
    'summon marker 20.5 -60 20.5 {Tags:["far"]}',
  ],
  datapack: {functions: {
    "rel:check": [
      // The type is fixed by the caller of the next function.
      `execute as ${self} run function rel:relate`,
      "execute as @e[tag=pad] if data entity @s interaction run function rel:clicked",
      `execute as ${self} at @s on target if entity @e[type=interaction,tag=pad,distance=..0.1] ${add("fn_at")}`,
      `execute as ${self} positioned 20.5 -60 20.5 on target if entity @e[type=marker,tag=far,distance=..0.1] ${add("fn_positioned")}`,
    ],
    "rel:relate": [`execute on target ${add("fn_target")}`, `execute on attacker ${add("fn_attacker")}`],
    "rel:clicked": [`execute on target ${add("fn_nbt")}`],
    "rel:forget": [`data remove entity ${self.replace("]", ",limit=1]")} interaction`],
  }},
  actions: [{commandBlocks: [
    {pos: [2, -60, 2], kind: "impulse", facing: "south", alwaysActive: false, command: `execute as ${self} on target ${add("cb_target")}`},
    {pos: [2, -60, 3], kind: "chain", facing: "south", command: `execute as ${self} on attacker ${add("cb_attacker")}`},
    // The converter cannot tell the type here, so it reports the block. The runtime still resolves the interaction.
    {pos: [2, -60, 4], kind: "chain", facing: "south", command: `execute as @e[tag=pad] on target ${add("cb_tag")}`},
  ]}],
  observe: {scores: objectives},
} as unknown as Scenario;

export interface Driver {
  click(player: PlayerName, button: "right" | "left"): Promise<void>;
  dimension(player: PlayerName, id: "nether" | "overworld"): Promise<void>;
  leave(player: PlayerName): Promise<void>;
  join?(player: PlayerName): Promise<void>;
  forget(): Promise<void>;
  /** Run `rel:check` once and give the command block one pulse. */
  evaluate(): Promise<void>;
  scores(): Promise<Record<string, Record<string, number>>>;
}
/** Step name → player → objectives that went up, i.e. which relation found that player once. */
export type Observations = Record<string, Record<string, string[]>>;

export async function observe(driver: Driver): Promise<Observations> {
  const result: Observations = {};
  const last: Record<string, number> = {};
  const step = async (name: string) => {
    await driver.evaluate();
    const now = await driver.scores();
    result[name] = {};
    for (const player of players) {
      result[name][player] = objectives.flatMap(objective => {
        const key = `${player} ${objective}`, value = now[objective]?.[player] ?? last[key] ?? 0, gained = value - (last[key] ?? 0);
        last[key] = value;
        return gained ? [gained === 1 ? objective : `${objective} x${gained}`] : [];
      });
    }
  };
  await step("no click");
  await driver.click(A, "right"); await step("A right");
  await driver.click(A, "left"); await step("A left");
  await driver.click(B, "right"); await step("B right");
  await driver.click(B, "left"); await step("B left");
  await driver.forget(); await step("interaction removed");
  await driver.click(B, "right"); await step("B right again");
  await driver.dimension(B, "nether"); await step("B in the nether");
  await driver.dimension(B, "overworld"); await step("B back");
  await driver.leave(B); await step("B left the game");
  if (driver.join) { await driver.join(B); await step("B joined again"); }
  return result;
}

/** The parts of a driver that only use the server console. */
export function bedrockConsole(bds: BedrockServer): Pick<Driver, "forget" | "evaluate" | "scores"> {
  const run = async (command: string) => {
    const response = await bds.exec(command);
    if (!response.ok) throw Error(`${command}: ${JSON.stringify(response)}`);
  };
  const call = (id: string) => run(`je2be:run "${id}" 8 -60 8 8 -60 9 overworld`);
  return {
    forget: async () => { await call("rel:forget"); await waitBedrockTicks(bds, 2); },
    evaluate: async () => {
      await call("rel:check");
      await run("setblock 2 -60 1 redstone_block");
      await waitBedrockTicks(bds, 10);
      await run("setblock 2 -60 1 air");
      await waitBedrockTicks(bds, 10);
    },
    scores: async () => {
      const {result} = await bds.request<{objective: string; scores: {participant: string; score: number}[]}[]>("scores");
      return Object.fromEntries((result ?? []).map(row => [row.objective, Object.fromEntries(row.scores.map(({participant, score}) => [participant, score]))]));
    },
  };
}
