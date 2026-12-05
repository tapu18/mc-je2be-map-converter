import { expect, it } from "vitest";
import { nbt, serializeStorage, interactionSizeEvent } from "@je2be/core";
import { interactionDefinition } from "./interaction-pack.ts";

it("generates both dimensions together and removes old groups when returning to an earlier size", () => {
  const encoded = serializeStorage(nbt.compound({width: nbt.float(2.5), height: nbt.float(1.5)}));
  const definition = interactionDefinition([[encoded]])["minecraft:entity"];
  const groups = definition.component_groups;
  const event = definition.events[interactionSizeEvent(2.5, 1.5)] as {sequence: unknown[]};
  const group = interactionSizeEvent(2.5, 1.5).slice(6);
  expect(groups[group]).toEqual({"minecraft:collision_box": {width: 2.5, height: 1.5}});
  expect(event.sequence).toEqual([{remove: {component_groups: Object.keys(groups)}}, {add: {component_groups: [group]}}]);
  expect(definition.events[interactionSizeEvent(1, 1)]).toBeDefined();
  expect(definition.events[interactionSizeEvent(2.5, 1)]).toBeDefined();
});
