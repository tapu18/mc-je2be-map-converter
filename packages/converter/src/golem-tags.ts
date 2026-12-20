import { type CommandIR, type GolemTags, type RuntimeState } from "@je2be/core";

export interface TaggedEntity { type: string; tags: readonly string[] }

const copperGolem = "minecraft:copper_golem";
const terminalOf = (ir: CommandIR): CommandIR["command"] => ir.command?.run ? terminalOf(ir.command.run) : ir.command;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `:` and `/` are left out of tags here, so that a function path that contains the word is not a mention of it. */
const word = "[\\w.+:/-]";
const summonedTags = (command: CommandIR["command"]): string[] => {
  const [type, ...rest] = command?.nodes ?? [], data = rest.find(({value}) => value?.kind === "nbt")?.value;
  if (command?.name !== "summon" || type?.value?.kind !== "resource" || type.value.id !== copperGolem || data?.kind !== "nbt" || data.value.type !== "compound") return [];
  const tags = data.value.value.get("Tags");
  return tags?.type === "list" ? tags.value.flatMap(tag => tag.type === "string" ? [tag.value] : []) : [];
};

/** The tag a `tag <golem> add` command gives, when its selector names the type. */
function addedTag(command: CommandIR["command"]): string | undefined {
  if (command?.name !== "tag") return;
  const target = command.nodes[0]?.value, tag = command.nodes.at(-1)?.value;
  const golems = target?.kind === "selector" && target.selector.arguments.some(({key, negated, value}) => key === "type" && !negated && value.kind === "resource" && !value.tag && value.id === copperGolem);
  return golems && tag && "value" in tag && typeof tag.value === "string" ? tag.value : undefined;
}

/** The line with `$()` where a macro value goes. A compiled line holds stand-ins there. */
function writtenSource({source, macro}: CommandIR): string {
  let written = "", from = 0;
  for (const {start, end, parts} of [...macro?.arguments ?? []].sort((a, b) => a.start - b.start)) {
    written += source.slice(from, start) + parts.map(part => typeof part === "string" ? part : "$()").join("");
    from = end;
  }
  return written + source.slice(from);
}

/** What a macro line can put into a tag: the written part of each, with `.*` for the values. */
function macroTags(source: string): RegExp[] {
  if (!source.includes("$()")) return [];
  const lists = [...source.matchAll(/\bTags["']?\s*:\s*(?:\[([^\]]*)\]?|(\S*))/g)].flatMap(([, list, other]) => (list ?? other ?? "").split(","));
  const added = [...source.matchAll(/\btag\s.*\sadd\s+(\S+)/g)].map(([, tag]) => tag!);
  return [...lists, ...added].filter(text => text.includes("$()")).map(text =>
    new RegExp(`^${text.trim().replace(/^["']|["']$/g, "").split("$()").map(escaped).join(".*")}$`, "s"));
}

/**
 * The entity tags that only copper golems hold, as far as the data packs, the world's commands and its saved entities
 * say (#1179). A tag that is mentioned in any other way than selecting by it or giving it to a golem is left out, so a
 * line keeps its warning when this cannot tell. Item data in loot tables and containers (spawn eggs) is not read. The
 * result only decides which warnings are shown: the runtime looks at the entity itself.
 */
export function copperGolemTags(state: RuntimeState, commands: readonly CommandIR[], saved: () => Iterable<TaggedEntity>): GolemTags {
  const tags = new Set<string>();
  const collect = (ir: CommandIR) => {
    const command = terminalOf(ir);
    // The values of a macro line are stand-ins.
    if (ir.macro) return;
    for (const tag of [...summonedTags(command), addedTag(command)]) if (tag) tags.add(tag);
  };
  for (const [, line] of state.functions.search(serialized => serialized.includes("copper_golem"))) collect(line);
  commands.forEach(collect);
  if (!tags.size) return tags;

  const mentions = new Map([...tags].map(tag => [tag, {
    encoded: JSON.stringify(tag).slice(1, -1), all: new RegExp(`(?<!${word})${escaped(tag)}(?!${word})`, "g"), selected: new RegExp(`\\btag\\s*=\\s*!?\\s*["']?${escaped(tag)}(?!${word})`, "g"),
  }]));
  const check = (ir: CommandIR) => {
    const source = writtenSource(ir), command = terminalOf(ir);
    const {nodes} = command ?? {nodes: []}, path = nodes[3]?.value;
    // `Tags` copied from elsewhere can hold anything.
    if (command?.name === "data" && nodes[1]?.name === "entity" && path?.kind === "nbtPath" && path.path[0]?.kind === "key" && path.path[0].key === "Tags"
      && nodes.some(({name}) => name === "from" || name === "string")) return tags.clear();
    const patterns = macroTags(source), given = ir.macro ? [] : [...summonedTags(command), addedTag(command)];
    for (const tag of tags) {
      const {all, selected} = mentions.get(tag)!;
      const others = [...source.matchAll(all)].length - [...source.matchAll(selected)].length;
      const removed = command?.name === "tag" && nodes.some(({name}) => name === "remove");
      if (others > (given.includes(tag) || removed ? 1 : 0) || patterns.some(pattern => pattern.test(tag))) tags.delete(tag);
    }
  };
  const relevant = (serialized: string) => serialized.includes("Tags") || serialized.includes('"macro"') || [...mentions.values()].some(({encoded}) => serialized.includes(encoded));
  for (const [, line] of state.functions.search(relevant)) check(line);
  commands.forEach(check);
  if (tags.size) for (const {type, tags: held} of saved()) if (type !== copperGolem) for (const tag of held) tags.delete(tag);
  return tags;
}
