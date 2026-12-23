// commands.json の節と、版による引数の書き方の違いの吸収（#1007）。
// Java 26.3 までは `parser` と `properties`、26.4 からは `argument: { type, ... }` に型と属性が入る。
// 内部では 26.3 までの形だけを扱う。対応は両版の commands.json の突き合わせで確かめた（docs/findings/09-コマンドの文法-Java-26-3/1007-26-4-commands-json.md）。

/** commands.json の節。`argument` は 26.4 からの書き方で、`normalizeCommandTree` を通した木には残らない */
export interface CommandTreeNode {
  type: "root" | "literal" | "argument";
  children?: Record<string, CommandTreeNode>;
  executable?: boolean;
  redirect?: string[];
  parser?: string;
  properties?: Record<string, unknown>;
  argument?: { type: string; [property: string]: unknown };
}

const PRIMITIVES: Record<string, { parser: string; properties?: Record<string, unknown> }> = {
  "minecraft:bool": { parser: "brigadier:bool" },
  "minecraft:integer": { parser: "brigadier:integer" },
  // 26.4 の commands.json に long の引数はない。ほかの数値と同じ規則と推定した
  "minecraft:long": { parser: "brigadier:long" },
  "minecraft:float": { parser: "brigadier:float" },
  "minecraft:double": { parser: "brigadier:double" },
  "minecraft:word": { parser: "brigadier:string", properties: { type: "word" } },
  "minecraft:quoted_string": { parser: "brigadier:string", properties: { type: "phrase" } },
  "minecraft:greedy_string": { parser: "brigadier:string", properties: { type: "greedy" } },
};

/** 26.4 で `resource` / `resource_or_tag` に統合された、26.3 までの `resource_key` / `resource_or_tag_key` の対象 */
const KEY_REGISTRIES: Record<string, { parser: string; registries: string[] }> = {
  "minecraft:resource": {
    parser: "minecraft:resource_key",
    registries: ["minecraft:advancement", "minecraft:recipe", "minecraft:worldgen/structure", "minecraft:worldgen/template_pool"],
  },
  "minecraft:resource_or_tag": { parser: "minecraft:resource_or_tag_key", registries: ["minecraft:worldgen/structure"] },
};

function normalizeArgument({ type, ...given }: NonNullable<CommandTreeNode["argument"]>): Pick<CommandTreeNode, "parser" | "properties"> {
  let parser = type;
  let properties: Record<string, unknown> = given;
  const primitive = PRIMITIVES[type];
  const key = KEY_REGISTRIES[type];
  if (primitive) {
    parser = primitive.parser;
    properties = { ...primitive.properties, ...given };
  } else if (type === "minecraft:entity") {
    const { single_result, players_only, ...rest } = given;
    properties = { amount: single_result ? "single" : "multiple", type: players_only ? "players" : "entities", ...rest };
  } else if (type === "minecraft:score_holder") {
    const { multiple, ...rest } = given;
    properties = { amount: multiple ? "multiple" : "single", ...rest };
  } else if (key?.registries.includes(given["registry"] as string)) {
    parser = key.parser;
  }
  return { parser, ...(Object.keys(properties).length > 0 && { properties }) };
}

/** 26.4 からの書き方の節を、26.3 までの書き方に直す。直すものがない枝は元のオブジェクトのまま返す */
export function normalizeCommandTree(node: CommandTreeNode): CommandTreeNode {
  let children = node.children;
  for (const [name, child] of Object.entries(node.children ?? {})) {
    const normalized = normalizeCommandTree(child);
    if (normalized === child) continue;
    if (children === node.children) children = { ...node.children };
    children![name] = normalized;
  }
  if (!node.argument) return children === node.children ? node : { ...node, children: children! };
  const { argument, ...rest } = node;
  return { ...rest, ...(children && { children }), ...normalizeArgument(argument) };
}
