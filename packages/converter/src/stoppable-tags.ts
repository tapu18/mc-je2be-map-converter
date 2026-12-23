import { kindOfType, noAiTypes, executorKinds, type CommandIR, type ExecutorKinds, type RuntimeState, type StoppableTags } from "@je2be/core";

export interface TaggedEntity { type: string; tags: readonly string[] }

/** The kind of an entity type whose `NoAI` Bedrock reproduces, or 0. */
const stopKind = (id: string): ExecutorKinds => kindOfType(id) & (executorKinds.copperGolem | executorKinds.stoppable);
/** Lines that may name one of the types. */
const typeWords = new RegExp(`(?:${[...noAiTypes].map(id => id.slice("minecraft:".length)).join("|")})`);
const terminalOf = (ir: CommandIR): CommandIR["command"] => ir.command?.run ? terminalOf(ir.command.run) : ir.command;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `:` and `/` are left out of tags here, so that a function path that contains the word is not a mention of it. */
const word = "[\\w.+:/-]";
type Given = {tag: string; kind: ExecutorKinds};
const summonedTags = (command: CommandIR["command"]): Given[] => {
  const [type, ...rest] = command?.nodes ?? [], data = rest.find(({value}) => value?.kind === "nbt")?.value;
  const kind = command?.name === "summon" && type?.value?.kind === "resource" ? stopKind(type.value.id) : 0;
  if (!kind || data?.kind !== "nbt" || data.value.type !== "compound") return [];
  const tags = data.value.value.get("Tags");
  return tags?.type === "list" ? tags.value.flatMap(tag => tag.type === "string" ? [{tag: tag.value, kind}] : []) : [];
};

/** The tag a `tag <mob> add` command gives, when its selector names a type that Bedrock can stop. */
function addedTag(command: CommandIR["command"]): Given | undefined {
  if (command?.name !== "tag") return;
  const target = command.nodes[0]?.value, tag = command.nodes.at(-1)?.value;
  const type = target?.kind === "selector" ? target.selector.arguments.find(({key, negated, value}) => key === "type" && !negated && value.kind === "resource" && !value.tag) : undefined;
  const kind = type?.value.kind === "resource" ? stopKind(type.value.id) : 0;
  return kind && tag && "value" in tag && typeof tag.value === "string" ? {tag: tag.value, kind} : undefined;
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
 * The entity tags that only mobs whose `NoAI` Bedrock reproduces hold, with their kinds, as far as the data packs, the
 * world's commands and its saved entities say (#1179, #1295). A tag that is mentioned in any other way than selecting
 * by it or giving it to such a mob is left out, so a line keeps its warning when this cannot tell. Item data in loot
 * tables and containers (spawn eggs) is not read. The result only decides which warnings are shown: the runtime looks
 * at the entity itself.
 */
export function stoppableTags(state: RuntimeState, commands: readonly CommandIR[], saved: () => Iterable<TaggedEntity>): StoppableTags {
  const tags = new Map<string, ExecutorKinds>();
  const collect = (ir: CommandIR) => {
    const command = terminalOf(ir);
    // The values of a macro line are stand-ins.
    if (ir.macro) return;
    for (const given of [...summonedTags(command), addedTag(command)]) if (given) tags.set(given.tag, (tags.get(given.tag) ?? 0) | given.kind);
  };
  for (const [, line] of state.functions.search(serialized => typeWords.test(serialized))) collect(line);
  commands.forEach(collect);
  if (!tags.size) return tags;

  const mentions = new Map([...tags.keys()].map(tag => [tag, {
    encoded: JSON.stringify(tag).slice(1, -1), all: new RegExp(`(?<!${word})${escaped(tag)}(?!${word})`, "g"), selected: new RegExp(`\\btag\\s*=\\s*!?\\s*["']?${escaped(tag)}(?!${word})`, "g"),
  }]));
  const check = (ir: CommandIR) => {
    const source = writtenSource(ir), command = terminalOf(ir);
    const {nodes} = command ?? {nodes: []}, path = nodes[3]?.value;
    // `Tags` copied from elsewhere can hold anything.
    if (command?.name === "data" && nodes[1]?.name === "entity" && path?.kind === "nbtPath" && path.path[0]?.kind === "key" && path.path[0].key === "Tags"
      && nodes.some(({name}) => name === "from" || name === "string")) return tags.clear();
    const patterns = macroTags(source), given = ir.macro ? [] : [...summonedTags(command), addedTag(command)].flatMap(found => found ? [found.tag] : []);
    for (const tag of tags.keys()) {
      const {all, selected} = mentions.get(tag)!;
      const others = [...source.matchAll(all)].length - [...source.matchAll(selected)].length;
      const removed = command?.name === "tag" && nodes.some(({name}) => name === "remove");
      if (others > (given.includes(tag) || removed ? 1 : 0) || patterns.some(pattern => pattern.test(tag))) tags.delete(tag);
    }
  };
  const relevant = (serialized: string) => serialized.includes("Tags") || serialized.includes('"macro"') || [...mentions.values()].some(({encoded}) => serialized.includes(encoded));
  for (const [, line] of state.functions.search(relevant)) check(line);
  commands.forEach(check);
  if (tags.size) for (const {type, tags: held} of saved()) {
    const kind = stopKind(type);
    for (const tag of held) if (!kind) tags.delete(tag);
    else if (tags.has(tag)) tags.set(tag, tags.get(tag)! | kind);
  }
  return tags;
}
