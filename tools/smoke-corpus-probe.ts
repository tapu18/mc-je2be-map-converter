import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { child, readNbtSequence } from "@je2be/core";
import type { PlayerAction, ProfileMode } from "../packages/bridge/src/probe-contract.ts";
import { addLineHooks } from "../packages/bridge/src/line-hooks.ts";
import { installPackProbe } from "../packages/bridge/src/pack-probe.ts";
import { savedWorldWrites } from "../packages/bridge/src/saved-structure.ts";

export const phases = ["startup", "load", "tick"] as const;
export type Phase = typeof phases[number];
export type Counts = Record<string, number>;

export const failureCodes = ["UNSUPPORTED", "NO_BE_COMMAND", "NATIVE_SYNTAX", "NATIVE_FAILED", "UNKNOWN_FUNCTION", "FUNCTION_PREPARATION", "BUDGET_EXCEEDED", "COMMAND_FAILED", "BEDROCK_FAILED"] as const;

/** Observe the runtime only in the temporary smoke world (packages/runtime-host/src/probe/smoke-corpus.ts). */
export function installProbe(world: string, ticks: number, player?: {name: string; clicks: number; actions?: PlayerAction[]}, profile?: ProfileMode): string {
  const marker = `JE2BE_SMOKE_${randomUUID()} `, pack = join(world, "behavior_packs", "je2be_init");
  if (profile === "unchanged") {
    const runtime = join(pack, "scripts", "main.js");
    writeFileSync(runtime, addLineHooks(readFileSync(runtime, "utf8")));
  }
  installPackProbe(pack, "smoke-corpus", {marker, ticks, ...(player && {player: player.name, clicks: player.clicks, ...(player.actions && {actions: player.actions})}), ...(profile && {profile})});
  return marker;
}

/** Active WAL evidence of a BE repeating command block that ran. Old or compacted records may be absent. */
export function repeatEvidence(db: string, end: number): boolean {
  const latest = new Map<string, { value: Buffer | undefined; seq: bigint }>();
  for (const { key, value, seq } of savedWorldWrites(db, key => (key.length === 9 || key.length === 13) && key.at(-1) === 0x31)) {
    const chunk = key.toString("hex");
    if (seq > (latest.get(chunk)?.seq ?? -1n)) latest.set(chunk, {value, seq});
  }
  for (const { value } of latest.values()) {
    if (!value) continue;
    for (const { tag } of readNbtSequence(value, "bedrock")) {
      if (tag.type !== "compound" || child(tag, "id")?.value !== "CommandBlock" || child(tag, "LPCommandMode")?.value !== 1) continue;
      const tick = child(tag, "LastExecution");
      if (tick?.type === "long" && tick.value > 0n && tick.value <= BigInt(end)) return true;
    }
  }
  return false;
}
