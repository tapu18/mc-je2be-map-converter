// Rewrite already instantiated, normalized terminals without shipping Java grammar or mapping tables (#452).
import type { CommandIR, ParsedNode } from "./parser.ts";
import { MappingLookup } from "../mappings/mappings.ts";
import { rewriteIR, type RewriteResult } from "./rewrite-ir.ts";

const independent = new Set([
  "say", "kill", "tag", "tp", "teleport", "summon", "effect", "xp", "experience", "spawnpoint", "setworldspawn",
  "gamemode", "weather", "difficulty", "gamerule", "forceload",
]);
const mapped = new Set(["setblock", "fill", "clone", "give", "clear", "playsound", "particle"]);
const mappings = new MappingLookup({schemaVersion: 1, source: {
  repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {},
}, blocks: [], items: []});

/** Execute/return frames have already been evaluated by the runtime. Never pass them to BE again. */
export function rewriteRuntimeNative(command: NonNullable<CommandIR["command"]>, source: string): RewriteResult {
  const reject = (message: string): RewriteResult => ({status: "unsupported", issues: [{severity: "unsupported", message}]});
  if (mapped.has(command.name)) return reject(`${command.name} の実行時書き換えには対応表が必要 (#240)`);
  if (!independent.has(command.name)) return reject(`${command.name} の実行時書き換えは未対応`);
  // Nodes retain offsets into the full concrete Java line, including its execute/return frames.
  const prefix = source.slice(0, command.nodes[0]?.start ?? source.length).trimEnd();
  const token = /\S+$/.exec(prefix);
  if (!token) return reject("委譲する末尾命令がない");
  const head: ParsedNode = {kind: "literal", name: command.name, start: token.index, end: prefix.length};
  return rewriteIR({source, context: [], command}, head, {
    parser: {options: {textFormat: "snbt"}}, mappings, blockDefaults: () => undefined,
  }, head.start);
}
