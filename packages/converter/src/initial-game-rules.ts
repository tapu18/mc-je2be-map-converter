import { gameRuleByJavaName, nbt, type NbtTag } from "@je2be/core";
import type { JavaWorld } from "./java-world.ts";

type RuleValue = boolean | number;

interface GameRuleIssue {
  name: string;
  value: string | number | boolean;
  code: "GAME_RULE_UNSUPPORTED" | "GAME_RULE_UNKNOWN" | "GAME_RULE_INVALID_VALUE" | "GAME_RULE_OUT_OF_RANGE";
  reason: string;
}

export interface InitialGameRulesReport {
  source: string;
  applied: number;
  issues: GameRuleIssue[];
}

function readValue(tag: NbtTag, type: "bool" | "integer"): RuleValue | undefined {
  if (type === "bool") {
    if (tag.type === "string") {
      if (tag.value === "true") return true;
      if (tag.value === "false") return false;
    }
    if (tag.type === "byte" && (tag.value === 0 || tag.value === 1)) return tag.value === 1;
    return undefined;
  }
  if (tag.type === "int") return tag.value;
  if (tag.type === "string" && /^-?\d+$/.test(tag.value)) {
    const value = Number(tag.value);
    if (value >= -2147483648 && value <= 2147483647) return value;
  }
  return undefined;
}

export function collectInitialGameRules(world: JavaWorld): {
  settings: Map<string, NbtTag>;
  report?: InitialGameRulesReport;
} {
  const settings = new Map<string, NbtTag>();
  const saved = world.gameRules();
  if (!saved) return { settings };
  const issues: GameRuleIssue[] = [];
  for (const [name, tag] of saved.entries) {
    const rule = gameRuleByJavaName(name)?.rule;
    const raw = tag.type === "string" || tag.type === "byte" || tag.type === "int" ? tag.value : `NBT ${tag.type}`;
    if (!rule) {
      issues.push({ name, value: raw, code: "GAME_RULE_UNKNOWN", reason: "BE での対応と Java の既定値を確認できていない" });
      continue;
    }
    const value = readValue(tag, rule.javaType);
    if (value === undefined) {
      issues.push({ name, value: raw, code: "GAME_RULE_INVALID_VALUE", reason: "保存値をこのゲームルールの値として読み取れない" });
      continue;
    }
    const target = rule.bedrock;
    if (!target) {
      const defaultValue = name === rule.legacy ? rule.legacyDefault : rule.javaDefault;
      if (value !== defaultValue) issues.push({
        name, value, code: "GAME_RULE_UNSUPPORTED", reason: rule.difference ?? "BE に対応するゲームルールがない",
      });
      continue;
    }
    const key = target.name.toLowerCase();
    if (target.type === "integer") {
      if (typeof value !== "number" || value < target.min || value > target.max) {
        issues.push({ name, value, code: "GAME_RULE_OUT_OF_RANGE", reason: `BE で設定できる値は ${target.min}〜${target.max}` });
        continue;
      }
      settings.set(key, nbt.int(value));
    } else if (target.type === "waypoints") {
      // BDS の playerWaypoints は off=0、everyone=1 の int。
      settings.set(key, nbt.int(value ? 1 : 0));
    } else {
      settings.set(key, nbt.byte(value ? 1 : 0));
    }
  }
  return { settings, report: { source: saved.source, applied: settings.size, issues } };
}
