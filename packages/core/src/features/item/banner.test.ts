import { expect, it } from "vitest";
import { nbtToPlain } from "../../java/world.ts";
import { parseSnbt } from "../../command/snbt.ts";
import type { NbtCompound } from "../../nbt/nbt.ts";
import { bannerData, bannerOfKey, bannerPatterns, bedrockPatterns, legacyBannerTag, upgradeBannerTooltip } from "./banner.ts";

it("maps banner colors to Bedrock's data values and translation keys (#1468)", () => {
  expect([bannerData("minecraft:white_banner"), bannerData("minecraft:red_banner"), bannerData("minecraft:black_banner"), bannerData("minecraft:stick")]).toEqual([15, 1, 0, undefined]);
  expect([bannerOfKey("item.banner.silver.name"), bannerOfKey("item.banner.lightBlue.name"), bannerOfKey("tile.stone.name")])
    .toEqual(["minecraft:light_gray_banner", "minecraft:light_blue_banner", undefined]);
});

it("reads patterns by ID only and writes Bedrock's codes (#1468)", () => {
  const patterns = bannerPatterns(parseSnbt('[{pattern:"rhombus",color:"lime"},{color:"white",pattern:"minecraft:flow"}]'))!;
  expect(nbtToPlain(patterns)).toEqual([{ color: "lime", pattern: "minecraft:rhombus" }, { color: "white", pattern: "minecraft:flow" }]);
  expect(nbtToPlain(bedrockPatterns(patterns))).toEqual([{ Color: 10, Pattern: "mr" }, { Color: 15, Pattern: "flw" }]);
  for (const value of ['[{color:"lime",pattern:"a:b"}]', '[{color:"teal",pattern:"cross"}]', "[{pattern:{asset_id:'a:b'}}]", "{}"]) expect(bannerPatterns(parseSnbt(value)), value).toBeUndefined();
});

it.each([
  ['{HideFlags:32,BlockEntityTag:{Patterns:[{Color:5,Pattern:"mr"}]}}', { "minecraft:banner_patterns": [{ color: "lime", pattern: "minecraft:rhombus" }], "minecraft:tooltip_display": { hidden_components: ["minecraft:banner_patterns"] } }, []],
  ['{BlockEntityTag:{id:"minecraft:banner",Patterns:[{Color:1,Pattern:"zz"},{Color:99,Pattern:"mr"},{Pattern:"bo"}]},k:1b}', { "minecraft:banner_patterns": [{ color: "white", pattern: "minecraft:rhombus" }, { color: "white", pattern: "minecraft:border" }] }, ["k"]],
  ["{HideFlags:32}", undefined, []], ["{HideFlags:2,BlockEntityTag:{Patterns:[]}}", undefined, []],
])("converts the banner tag %s as Java does (#1468)", (tag, components, rest) => {
  const legacy = legacyBannerTag("white_banner", parseSnbt(tag) as NbtCompound)!;
  expect([...legacy.rest.value.keys()]).toEqual(rest);
  const stack = upgradeBannerTooltip({ type: "compound", value: new Map([["id", parseSnbt('"minecraft:white_banner"')], ["components", { type: "compound", value: new Map(legacy.components) }]]) });
  expect((nbtToPlain(stack) as Record<string, unknown>).components ?? {}).toEqual(components ?? {});
});

it("leaves tags that it cannot convert whole (#1468)", () => {
  for (const tag of ["{HideFlags:1}", "{HideFlags:127}", "{BlockEntityTag:{Patterns:[],x:1}}", "{k:1b}"]) expect(legacyBannerTag("minecraft:red_banner", parseSnbt(tag) as NbtCompound), tag).toBeUndefined();
  expect(legacyBannerTag("minecraft:shield", parseSnbt("{BlockEntityTag:{Patterns:[]}}") as NbtCompound)).toBeUndefined();
});
