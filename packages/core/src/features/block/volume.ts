import type { CommandIR, ParsedNode } from "../../command/parser.ts";

/** Bedrock's `fill` and `clone` change nothing above this many blocks (#898). It is also Java's default limit. */
export const BEDROCK_BLOCK_LIMIT = 32768;

type Command = NonNullable<CommandIR["command"]>;
/** The blocks between the corners of a `fill` or `clone`. `exact` is false for an upper bound. */
export interface BlockVolume { blocks: number; exact: boolean }

/** Read the volume from the written coordinates alone. Undefined when corners have different origins. */
export function writtenVolume({ name, nodes }: Command): BlockVolume | undefined {
  const names = name === "fill" ? ["from", "to"] : name === "clone" ? ["begin", "end"] : undefined;
  const corners = names?.map(corner => nodes.find(node => node.kind === "argument" && node.name === corner)?.value);
  const [from, to] = corners ?? [];
  if (from?.kind !== "coordinates" || to?.kind !== "coordinates") return;
  const deltas = from.coordinates.map((start, axis) => Math.abs(to.coordinates[axis]!.value - start.value));
  if (from.coordinates.some((start, axis) => start.kind !== to.coordinates[axis]!.kind)) return;
  if (from.coordinates[0]?.kind === "local") {
    // A rotated diagonal of length L spans at most L/√3 + 2 blocks per axis in the geometric mean.
    return { blocks: Math.floor((Math.hypot(...deltas) / Math.sqrt(3) + 2) ** 3), exact: false };
  }
  // Both corners are rounded down, so a fractional distance can span one more block.
  return { blocks: deltas.reduce((volume, delta) => volume * (Math.ceil(delta) + 1), 1), exact: deltas.every(Number.isInteger) };
}

/** Whether the runtime can run the command as several boxes. Shells have walls only at the outer box. */
const splits = ({ name, nodes }: Command): boolean => name === "fill"
  && !nodes.some((node: ParsedNode) => node.kind === "literal" && (node.name === "hollow" || node.name === "outline"));

/**
 * What to report about a `fill` or `clone` that exceeds, or may exceed, Bedrock's limit (#1016). `delegated`: the
 * runtime runs the command and splits large fills.
 */
export function volumeIssue(command: Command, delegated: boolean): { severity: "unsupported" | "warning"; message: string } | undefined {
  if (command.name !== "fill" && command.name !== "clone" || delegated && splits(command)) return;
  const volume = writtenVolume(command);
  if (volume && volume.blocks <= BEDROCK_BLOCK_LIMIT) return;
  const shell = command.nodes.find(node => node.kind === "literal" && (node.name === "hollow" || node.name === "outline"));
  const form = command.name === "fill" && shell ? `fill … ${shell.name}` : command.name;
  if (!volume?.exact) return { severity: "warning", message: `範囲の大きさが実行時に決まり、${BEDROCK_BLOCK_LIMIT} ブロックを超えると BE の ${form} は失敗する` };
  return { severity: "unsupported", message: `範囲が ${volume.blocks} ブロックで、BE の ${command.name} の上限 ${BEDROCK_BLOCK_LIMIT} を超える。`
    + (splits(command) ? "ランタイムで分割して実行する" : `${form} は分割に未対応のため実行できない`) };
}
