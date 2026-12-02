import type { ParsedNode } from "../../command/parser.ts";
import type { MappingLookup } from "../../mappings/mappings.ts";

interface Editor {
  source: string;
  replace(start: number, end: number, text: string): void;
  unsupported(message: string): void;
  warn(message: string): void;
}

export function rewriteClear(nodes: ParsedNode[], _head: ParsedNode, mappings: MappingLookup, ed: Editor): void {
  const item = nodes.find(n => n.name === "item");
  if (item?.value?.kind !== "itemPredicate") return;
  const predicate = item.value;
  if (predicate.tag || predicate.id === "*" || predicate.alternatives.length || predicate.legacyTag) {
    return ed.unsupported("clear のアイテムタグ・ワイルドカード・コンポーネント/NBT 条件は BE の clear に書けない（#180）");
  }
  const mapped = mappings.item(predicate.id);
  if (mapped.status !== "mapped") return ed.unsupported(`BE に対応のないアイテム ${predicate.id}`);
  const max = nodes.find(n => n.name === "maxCount");
  ed.replace(item.start, item.end, `${mapped.target.bedrockId} ${mapped.target.data ?? -1}`);
  // BE の maxCount=0 も所持数の照会。省略時は全個数。
  if (!max) ed.replace(item.end, item.end, " -1");
}

export function rewriteExperience(nodes: ParsedNode[], head: ParsedNode, ed: Editor): void {
  const [action, target, amount, unit] = nodes;
  if (action?.name !== "add") return ed.unsupported(`experience ${action?.name} は BE の xp 1命令で再現できない`);
  if (!target || amount?.value?.kind !== "number") return ed.unsupported("experience の対象と数量が必要");
  if (amount.value.value < 0 && unit?.name !== "levels") return ed.unsupported("BE の xp は負の points を除去できない");
  ed.replace(head.start, action.end, `xp ${amount.value.value}${unit?.name === "levels" ? "L" : ""}`);
  ed.replace(target.end, nodes.at(-1)!.end, "");
}

export function rewriteSpawn(nodes: ParsedNode[], head: ParsedNode, ed: Editor): void {
  if (head.name === "spawnpoint" && !nodes.some(n => n.name === "pos")) {
    const last = nodes.at(-1) ?? head;
    ed.replace(last.end, last.end, `${nodes.length ? "" : " @s"} ~ ~ ~`);
  }
  const rotation = nodes.find(n => n.name === "rotation" || n.name === "angle");
  if (rotation) {
    ed.replace(nodes[nodes.indexOf(rotation) - 1]!.end, rotation.end, "");
    ed.warn("BE の spawnpoint/setworldspawn はリスポーン時の向きを指定できないため、Java の向きを落とした");
  }
}
