// Java's `NoAI`, which Bedrock reproduces on some mobs by setting `minecraft:movement` to 0 (#1179, #1295).
// docs/findings/04-Script-API/1295-noai-movement.md has the measurements.

/**
 * Java types whose `NoAI` the runtime reproduces. Each stayed within 0.05 blocks for 200 ticks on BDS once its
 * movement was 0, when summoned, when placed from the Java world, and after a restart. Mobs that fly, swim, hop,
 * teleport, or attack from where they stand (hostile mobs, llamas) are left out; their warning stays.
 */
export const noAiTypes: ReadonlySet<string> = new Set(`
  armadillo camel cat chicken copper_golem cow fox horse iron_golem panda pig polar_bear sheep villager wolf
`.trim().split(/\s+/).map(id => `minecraft:${id}`));

export const canStopType = (javaType: string): boolean => noAiTypes.has(javaType);

/** Why the `NoAI` of an entity of a known type is not reproduced. */
export const noAiTypeRejection = (javaType: string): string =>
  `NoAI: Bedrock stops only some walking mobs, by their movement; not ${javaType}`;
