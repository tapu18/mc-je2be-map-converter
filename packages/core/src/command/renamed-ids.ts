import { isEarlierJavaRelease } from "./java-release.ts";

/**
 * Names that a block and its item both had before the release `to`. Java from that release on does not know `from`
 * (registries.json of each release, #1379, #1401, #1669).
 */
const renames = [
  { to: "1.20.3", from: "minecraft:grass", id: "minecraft:short_grass" },
  { to: "1.21.9", from: "minecraft:chain", id: "minecraft:iron_chain" },
] as const;

/** The ID after the release `to` of a block or item that the release before it names. */
export const renamedAt = (id: string, to: typeof renames[number]["to"]): string => renames.find(one => one.to === to && one.from === id)?.id ?? id;

/** The current ID of a block or item in a file or NBT of `sourceVersion`. A name that release does not know is left as it is. */
export const currentId = (id: string, sourceVersion: string): string =>
  renames.reduce((name, { to }) => isEarlierJavaRelease(sourceVersion, to) ? renamedAt(name, to) : name, id);
