// 変換レポートに出し得る警告コードの一覧。
import { deferredBedrock, deferredMacro, deferredNbt, deferredRepeatOrder, deferredReward, deferredSuccess, deferredTrigger, sharedStatePrefix } from "../command-chains.ts";
import {
  CHAIN_BLOCK_SKIPPED, CMD_DISPLAY_MODEL, CMD_INVALID, CMD_REWRITE_CHANGED, DP_SELECTOR_NAME_RULE, DP_VOLUME_TOUCH_RULE,
  functionDirectoryRule, GAME_RULE_SUMMARIES, GENERATED_STRUCTURE_RULES, HAZARD_RULES, ITEM_CONTAINER_LOCK,
  ITEM_RULES, LOAD_BLOCK_RULES, omittedRule, runtimeRule, SAVED_BLOCK_RULES, SCORE_OBJECTIVE_RULES, SCORE_TEAM_UNSUPPORTED,
  SCORE_TRIGGER_INPUT, SELECTOR_NAME_RULE, FACING_UNTRACKED_RULE, TIER3_BEDROCK, TIER3_REJECTED, VOLUME_TOUCH_RULE, WORLD_BORDER_UNSUPPORTED, WORLD_CUSTOM_DIMENSION,
  WORLD_DIFFICULTY_LOCK_UNSUPPORTED, WORLD_GENERATED_STRUCTURES, WORLD_RESOURCE_PACK, WORLD_RESOURCE_PACK_MODEL, WORLD_RESOURCE_PACK_UNREADABLE,
} from "./fixed-rules.ts";
import { RULES } from "./reason-rules.ts";
import { UNDECIDED } from "./text.ts";
import type { FixedRule, Rule, WarningArea } from "./types.ts";

export interface ReportCode { area: WarningArea; code: string; message: string; remedy: string }
/** 変換レポートに出し得る警告コードの一覧。docs/compatibility/warnings.md の元（#744）。同じコードで文が違えば別の行にする。 */
export function reportCodes(): ReportCode[] {
  const codes: ReportCode[] = [];
  const add = (area: WarningArea, { code, message, remedy = UNDECIDED }: FixedRule) => {
    if (!codes.some(c => c.area === area && c.code === code && c.message === message)) codes.push({ area, code, message, remedy });
  };
  for (const [area, rules] of Object.entries(RULES) as [WarningArea, Rule[]][]) for (const rule of rules) {
    add(area, { code: rule.code, message: "summary" in rule ? rule.summary : rule.message, ...(rule.remedy === undefined ? {} : { remedy: rule.remedy }) });
  }
  for (const rule of [CMD_INVALID, CMD_REWRITE_CHANGED, VOLUME_TOUCH_RULE, SELECTOR_NAME_RULE, FACING_UNTRACKED_RULE, CMD_DISPLAY_MODEL, HAZARD_RULES.command_block_write]) add("command_block", rule);
  for (const reason of [undefined, deferredSuccess, deferredNbt, deferredMacro, deferredBedrock, deferredReward, deferredRepeatOrder, deferredTrigger, sharedStatePrefix, ""]) {
    add("chain", { ...runtimeRule({ ...(reason === undefined ? {} : { deferred: true }), reason: reason ?? "" }), remedy: "不要" });
  }
  for (const [kind, rule] of Object.entries(HAZARD_RULES)) if (kind !== "command_block_write") add("chain", rule);
  add("chain", CHAIN_BLOCK_SKIPPED);
  for (const rule of [functionDirectoryRule("<ディレクトリ>"), omittedRule("<ディレクトリ>"), CMD_DISPLAY_MODEL, DP_VOLUME_TOUCH_RULE, DP_SELECTOR_NAME_RULE]) add("datapack", rule);
  for (const { severity: _severity, ...rule } of Object.values(SCORE_OBJECTIVE_RULES)) add("score", rule);
  for (const rule of [SCORE_TRIGGER_INPUT, SCORE_TEAM_UNSUPPORTED]) add("score", rule);
  for (const [code, message] of Object.entries(GAME_RULE_SUMMARIES)) add("game_rule", { code, message });
  for (const { severity: _severity, ...rule } of Object.values(ITEM_RULES)) add("item", rule);
  add("item", ITEM_CONTAINER_LOCK);
  for (const { severity: _severity, ...rule } of Object.values(SAVED_BLOCK_RULES)) add("item", rule);
  for (const { severity: _severity, ...rule } of Object.values(LOAD_BLOCK_RULES)) add("world_file", rule);
  for (const rule of [WORLD_DIFFICULTY_LOCK_UNSUPPORTED, WORLD_BORDER_UNSUPPORTED]) add("world_setting", rule);
  add("dimension", WORLD_CUSTOM_DIMENSION);
  for (const rule of [WORLD_RESOURCE_PACK, WORLD_RESOURCE_PACK_UNREADABLE, WORLD_RESOURCE_PACK_MODEL, WORLD_GENERATED_STRUCTURES, ...Object.values(GENERATED_STRUCTURE_RULES)]) add("world_file", rule);
  add("rewrite", TIER3_REJECTED);
  add("rewrite", TIER3_BEDROCK);
  return codes;
}
