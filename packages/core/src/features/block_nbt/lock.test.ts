import { expect, it } from "vitest";
import { parseSnbt } from "../../command/snbt.ts";
import { normalizeLock } from "./lock.ts";

it("holds number lists of custom_data as arrays before Java 1.21.5, but not those written as text", () => {
  // As `data get` showed the lock on Java 1.21.4 (#1619).
  const saved = (lock: string, json: boolean) => normalizeLock(parseSnbt(lock), json);
  expect(saved('{predicates:{custom_data:{l:[1,2]}}}', true)).toEqual(parseSnbt('{predicates:{"minecraft:custom_data":"{l:[I;1,2]}"}}'));
  expect(saved('{components:{custom_data:{l:[1,2]}}}', true)).toEqual(parseSnbt('{components:{"minecraft:custom_data":{l:[I;1,2]}}}'));
  expect(saved('{predicates:{custom_data:"{l:[1,2]}"}}', true)).toEqual(parseSnbt('{predicates:{"minecraft:custom_data":"{l:[1,2]}"}}'));
  expect(saved('{components:{custom_data:{l:[1,2]}}}', false)).toEqual(parseSnbt('{components:{"minecraft:custom_data":{l:[1,2]}}}'));
});
