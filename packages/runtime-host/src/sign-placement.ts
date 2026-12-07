import type { ExecutionResult, SignPlacement } from "@je2be/core/host";
import { DyeColor, SignSide, world } from "@minecraft/server";
import { attempt } from "./host-result.ts";
import { bedrockDimension } from "./native.ts";
import { placedSignClicks } from "./sign-clicks.ts";

// 看板の設置（#634 で host.ts から分割）。

export function placeSign(dimension: string, position: [number, number, number], sign: SignPlacement): ExecutionResult {
  const placed = attempt(() => {
    const target = world.getDimension(bedrockDimension(dimension));
    const [x, y, z] = position;
    const at = {x, y, z};
    const block = target.getBlock(at);
    if (!block || (sign.mode === "keep" && !block.isAir)) return false;

    const sides = [[SignSide.Front, sign.front], [SignSide.Back, sign.back]] as const;
    if (sign.mode === "replace" && block.matches(sign.id, sign.states)) {
      // Java reports success for an NBT-only change. Native BE setblock reports zero for this permutation.
      const component = block.getComponent("minecraft:sign");
      if (!component) return false;
      const normalize = (value: string | undefined) => (value ?? "").replace(/\n+$/, "");
      const unchanged = component.isWaxed === sign.waxed && sides.every(([side, text]) => {
        const dye = component.getTextDyeColor(side);
        return !component.getRawText(side) && (dye === undefined || dye === DyeColor.Black)
          && normalize(component.getText(side)) === normalize(text);
      });
      if (unchanged) return false;
    } else {
      const states = Object.entries(sign.states).map(([key, value]) => `${JSON.stringify(key)}=${JSON.stringify(value)}`);
      const permutation = states.length ? ` [${states.join(",")}]` : "";
      if (target.runCommand(`setblock ${x} ${y} ${z} ${sign.id}${permutation} ${sign.mode}`).successCount === 0) return false;
    }

    const component = target.getBlock(at)?.getComponent("minecraft:sign");
    if (!component) throw Error("placed block has no sign component");
    for (const [side, text] of sides) {
      component.setText(text, side);
      if (component.getTextDyeColor(side) !== undefined) component.setTextDyeColor(undefined, side);
    }
    component.setWaxed(sign.waxed);
    placedSignClicks(dimension, position, sign.clicks);
    return true;
  });
  if (!placed.ok) return {success: false, error: placed.error.message};
  return placed.value ? {success: true, result: 1} : {success: false, error: "sign placement failed"};
}
