import type { ExecutionHost } from "./context.ts";

/**
 * What the bundled runtime host (`packages/runtime-host/src/execution-host.ts`) provides, for static judgement of
 * which lines the runtime can run (#624). The converter's diagnostics, the command-block chain planner and the corpus
 * coverage read the same profile, so a new host capability is declared here once. `host.test.ts` in runtime-host
 * checks this list against the members the host actually has (including `showClickText`, which the session adds).
 */
export const bundledHostMembers = [
  "placeSign", "itemCommand", "random", "shuffle", "broadcast", "entityPredicateFlag", "readEntityEffect", "readEntityEquipment", "readEntitySlot", "lookedAtEntity", "readFluid", "matchBlock",
  "summonEntity", "summonDisplay", "summonInteraction", "summonMarker", "killEntity", "worldTime", "gameRule", "keepGameRule",
  "entities", "entityById", "relatedEntities", "entityMotion", "entityUuid",
  "readEntityField", "readDisplayNbt", "readFallingBlock", "writeEntityFields", "writeEntityTransform", "settleTeleport", "spectate", "takeRewards", "readEntityAttributes", "writeEntityAttribute", "damageEntity", "readExperience", "writeExperience", "readEntityItemNbt", "writeEntityItemNbt",
  "readBlockNbt", "editBlockNbt", "placeContainer", "blockNbtStore", "isBlockLoaded", "isLoaded", "readBiome", "worldSpawn",
  "nativeBlockConditions", "hasNativeBlockCondition", "readBlockCandidates", "readBlock", "placeLectern",
  "runNative", "blockWriteRun", "diagnostic", "showClickText", "bedrockFunction",
] as const satisfies readonly (keyof ExecutionHost)[];

export type HostMember = Exclude<keyof ExecutionHost, "nativeBlockConditions">;

/** The members a host provides and whether it delegates block conditions to BE. */
export type HostProfile = {
  readonly name: string;
  readonly members: ReadonlySet<HostMember>;
  /** True while a command-block chain runs: block conditions are delegated to BE as native commands (#400). */
  readonly nativeBlockConditions: boolean;
};

const bundled: ReadonlySet<HostMember> = new Set<HostMember>(bundledHostMembers.filter(member => member !== "nativeBlockConditions"));
/** Data pack function lines run by the bundled host outside a chain. */
export const functionHostProfile: HostProfile = { name: "function", members: bundled, nativeBlockConditions: false };
/** Command-block chain lines (and the functions they call) run by the bundled host. */
export const chainHostProfile: HostProfile = { name: "chain", members: bundled, nativeBlockConditions: true };

const unusable = (): never => { throw new Error("a static host profile cannot run commands"); };

/**
 * A host that only has the profile's members, for compiling execute steps. Compiling inspects presence only;
 * calling any member throws, so static judgement never reads or changes a world.
 */
export function profileHost(profile: HostProfile): ExecutionHost {
  const host: Record<string, unknown> = { nativeBlockConditions: profile.nativeBlockConditions };
  for (const member of profile.members) host[member] = unusable;
  return host as unknown as ExecutionHost;
}
