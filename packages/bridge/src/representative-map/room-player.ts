import { nbtToPlain, parseSnbt } from "@je2be/core";
import { observeJavaPlayers } from "../scenario/players.ts";
import { simulatedInput } from "../simulated-player.ts";
import type { PlayerState, Vec3 } from "../scenario/types.ts";
import type { Checkpoint, Section } from "./run.ts";

const text = (value: unknown): string => typeof value === "string" ? value : (value as {text?: string})?.text ?? "";

export const observePlayerDetails = (name: string): NonNullable<Checkpoint["extra"]> => ({
  java: async java => {
    const state = (await observeJavaPlayers(java, [name]))[name]!;
    const response = await java.exec(`data get entity ${name} Inventory`);
    const items = nbtToPlain(parseSnbt(response.split(" has the following entity data: ")[1]!)) as {
      Slot: number; id: string; count: number; components?: Record<string, unknown>;
    }[];
    const mode = await java.exec(`data get entity ${name} playerGameType`);
    const number = Number(mode.split(" has the following entity data: ")[1]);
    if (!Number.isInteger(number) || number < 0 || number > 3) throw new Error(mode);
    state.gameMode = ["Survival", "Creative", "Adventure", "Spectator"][number]!;
    state.slots = items.map(item => ({slot: item.Slot, id: item.id, count: item.count,
      name: text(item.components?.["minecraft:custom_name"]),
      lore: ((item.components?.["minecraft:lore"] ?? []) as unknown[]).map(text),
    })).sort((a, b) => a.slot - b.slot);
    return {players: {[name]: state}};
  },
  bedrock: async bds => {
    const result = await bds.request<Record<string, PlayerState>>("playerState", {names: [name], details: true});
    if (!result.ok || !result.result) throw new Error(JSON.stringify(result));
    return {players: result.result};
  },
});

/** Section 5 applies its equipment and spawnpoint to every player. Start later test players with the same fixture in both runs. */
export function prepareRoomPlayer(name: string, pos: Vec3): NonNullable<Section["prepare"]> {
  const commands = [`gamemode survival ${name}`, `spawnpoint ${name} ${pos.join(" ")}`, `tp ${name} ${pos.join(" ")}`];
  return {
    java: async java => {
      await java.exec(`clear ${name}`);
      for (const command of commands) await java.exec(command);
      await java.exec(`player ${name} hotbar 1`);
    },
    bedrock: async bds => {
      // The command returns no success when the simulated player's inventory is already empty.
      await bds.exec(`clear ${name}`);
      for (const command of commands) {
        const result = await bds.exec(command);
        if (!result.ok) throw new Error(`${command}: ${JSON.stringify(result)}`);
      }
      await simulatedInput(bds, { op: "select", name, slot: 0 });
    },
  };
}
