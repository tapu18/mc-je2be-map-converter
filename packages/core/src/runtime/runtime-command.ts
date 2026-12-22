import type { CommandIR } from "../command/parser.ts";
import type { CapabilityResult } from "../features/capability.ts";
import { advancementRuntime } from "../features/advancement/command.ts";
import { attributeRuntime } from "../features/attribute/command.ts";
import { blockNbtForm } from "../features/block_nbt/capability.ts";
import { blockNbtRuntime } from "../features/block_nbt/registration.ts";
import { bossbarRuntime } from "../features/bossbar/command.ts";
import { displayRuntime } from "../features/entity/display.ts";
import { isDisplayType } from "../features/entity/display-schema.ts";
import { randomRuntime } from "../features/random/command.ts";
import { scheduleRuntime } from "../features/schedule/registration.ts";
import { scoreRuntime } from "../features/score/registration.ts";
import { damageRuntime } from "../features/damage/command.ts";
import { spectateRuntime } from "../features/spectate/command.ts";
import { storageRuntime } from "../features/storage/registration.ts";
import { nbtTextRuntime } from "../features/text/nbt-text.ts";

/**
 * The family that owns a terminal command whose state lives only in the runtime (scores, storage, schedule,
 * advancements, boss bars, display entities, values shown by nbt text components). Delegating such a command to BE would change BE alone and desync the runtime state
 * (#771). `random`, `spectate` and `attribute` have no BE command at all, and `damage` loses fractions and results on BE, so their families name the form they cannot run (#947, #1137, #961, #962). Commands that the runtime delegates on purpose (other `tellraw`, `kill`, `summon` of other types) have no owner.
 */
function owner(ir: CommandIR): {assess: (input: {status: "parsed"; ir: CommandIR}) => CapabilityResult} | undefined {
  const command = ir.command;
  switch (command?.name) {
    case "scoreboard": case "trigger": return scoreRuntime;
    case "schedule": return scheduleRuntime;
    case "advancement": return advancementRuntime;
    case "bossbar": return bossbarRuntime;
    case "random": return randomRuntime;
    case "spectate": return spectateRuntime;
    case "attribute": return attributeRuntime;
    case "damage": return damageRuntime;
    case "data": return blockNbtForm(ir) ? blockNbtRuntime : command.nodes[1]?.name === "storage" ? storageRuntime : undefined;
    case "tellraw": case "title": return nbtTextRuntime.owns(ir) ? nbtTextRuntime : undefined;
    case "summon": {
      const type = command.nodes[0]?.value;
      return type?.kind === "resource" && isDisplayType(type.id) ? displayRuntime : undefined;
    }
  }
}

/**
 * Why the runtime cannot run a terminal command that only it may run, or undefined when the command is supported or
 * may be delegated to BE. The runtime fails such a line instead of running it natively, and the converter reports it.
 */
export function runtimeCommandRejection(ir: CommandIR): string | undefined {
  const family = owner(ir);
  if (!family) return;
  const result = family.assess({status: "parsed", ir});
  // Block NBT reasons already name the construct and reach the converter's report as they are (#889).
  if (result.reason.startsWith("unsupported block NBT")) return result.status === "runtime" ? undefined : result.reason;
  return result.status === "runtime" ? undefined : `unsupported runtime command: ${ir.command!.name}: ${result.reason}`;
}
