import { deserializeCommandIR, deserializeStorage, interactionSizeEvent } from "@je2be/core";

/** Collect literal dimension values from placed NBT and serialized runtime instructions. */
export function interactionDefinition(inputs: unknown[]) {
  const widths = new Set([1]), heights = new Set([1]);
  function add(key: string, value: unknown) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) (key === "width" ? widths : heights).add(Math.fround(value));
  }
  function visit(value: any): void {
    if (typeof value === "string") {
      if (!value.startsWith("{")) return;
      const decoded = deserializeCommandIR(value);
      if (decoded.ok) { visit(decoded.document.ir); return; }
      try { visit(deserializeStorage(value)); return; } catch { /* Not typed storage. */ }
      try { visit(JSON.parse(value)); } catch { /* Ordinary source text. */ }
    } else if (value instanceof Map) {
      for (const [key, tag] of value) { if (key === "width" || key === "height") add(key, tag?.value); visit(tag); }
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      // Literal data modify width/height and execute store cannot enumerate dynamic results.
      if (value.command?.name === "data") {
        const nodes = value.command.nodes;
        const path = nodes.find((n: any) => n.value?.kind === "nbtPath")?.value.path;
        const tag = nodes.find((n: any) => n.value?.kind === "nbt")?.value.value;
        if (path?.length === 1 && ["width", "height"].includes(path[0].key)) add(path[0].key, tag?.value);
      }
      Object.values(value).forEach(visit);
    }
  }
  inputs.forEach(visit);
  const component_groups: Record<string, unknown> = {}, events: Record<string, unknown> = {"je2be:clicked": {}};
  for (const width of widths) for (const height of heights) {
    const event = interactionSizeEvent(width, height), group = event.slice(6);
    component_groups[group] = {"minecraft:collision_box": {width, height}};
    events[event] = {sequence: [{remove: {component_groups: [] as string[]}}, {add: {component_groups: [group]}}]};
  }
  for (const event of Object.values(events) as {sequence?: {remove?: {component_groups: string[]}}[]}[]) {
    if (event.sequence) event.sequence[0]!.remove!.component_groups = Object.keys(component_groups);
  }
  return {format_version: "1.21.0", "minecraft:entity": {
    description: {identifier: "je2be:interaction", is_spawnable: false, is_summonable: true},
    components: {
      "minecraft:collision_box": {width: 1, height: 1},
      "minecraft:physics": {has_gravity: false, has_collision: false},
      "minecraft:persistent": {}, "minecraft:health": {value: 20, max: 20},
      "minecraft:interact": {interactions: [{on_interact: {event: "je2be:clicked"}, swing: false}]},
    }, component_groups, events,
  }};
}
