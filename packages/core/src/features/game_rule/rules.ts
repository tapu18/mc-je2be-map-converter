// Java 1.21.10 / 26.3 commands.json と BDS 1.26.66.1 の gamerule 実測（#318）。
type JavaType = "bool" | "integer";

type BedrockRule =
  | { name: string; type: "bool" }
  | { name: string; type: "integer"; min: number; max: number }
  | { name: string; type: "waypoints" };

interface GameRule {
  legacy: string;
  javaType: JavaType;
  bedrock?: BedrockRule;
  javaDefault?: boolean | number;
  legacyDefault?: boolean | number;
  difference?: string;
}

function bool(legacy: string, name = legacy): GameRule {
  return { legacy, javaType: "bool", bedrock: { name, type: "bool" } };
}

function integer(legacy: string, min: number, max: number): GameRule {
  return { legacy, javaType: "integer", bedrock: { name: legacy, type: "integer", min, max } };
}

// 新規ワールドの保存値を実機で確認（#638）。未対応ルールの既定値は変換レポートを抑制する。
function unsupported(legacy: string, javaType: JavaType, javaDefault: boolean | number, difference?: string, legacyDefault = javaDefault): GameRule {
  return { legacy, javaType, javaDefault, legacyDefault, ...(difference ? { difference } : {}) };
}

export const gameRules: ReadonlyMap<string, GameRule> = new Map([
  ["advance_time", bool("doDaylightCycle")],
  ["advance_weather", bool("doWeatherCycle")],
  ["allow_entering_nether_using_portals", unsupported("allowEnteringNetherUsingPortals", "bool", true)],
  ["block_drops", bool("doTileDrops")],
  ["block_explosion_drop_decay", unsupported("blockExplosionDropDecay", "bool", true)],
  ["command_block_output", bool("commandBlockOutput")],
  ["command_blocks_work", bool("commandBlocksEnabled")],
  ["drowning_damage", bool("drowningDamage")],
  ["elytra_movement_check", unsupported("disableElytraMovementCheck", "bool", true, undefined, false)],
  ["ender_pearls_vanish_on_death", unsupported("enderPearlsVanishOnDeath", "bool", true)],
  ["entity_drops", bool("doEntityDrops")],
  ["fall_damage", bool("fallDamage")],
  ["fire_damage", bool("fireDamage")],
  ["fire_spread_radius_around_player", unsupported("allowFireTicksAwayFromPlayer", "integer", 128,
    "Java の火の延焼距離に対応する設定が BE にない（BE が設定できるのは延焼のオン・オフ）")],
  ["forgive_dead_players", unsupported("forgiveDeadPlayers", "bool", true)],
  ["freeze_damage", bool("freezeDamage")],
  ["global_sound_events", unsupported("globalSoundEvents", "bool", true)],
  ["immediate_respawn", bool("doImmediateRespawn")],
  ["keep_inventory", bool("keepInventory")],
  ["lava_source_conversion", unsupported("lavaSourceConversion", "bool", false)],
  ["limited_crafting", bool("doLimitedCrafting")],
  ["locator_bar", { legacy: "locatorBar", javaType: "bool", bedrock: { name: "playerWaypoints", type: "waypoints" } }],
  ["log_admin_commands", unsupported("logAdminCommands", "bool", true)],
  ["max_block_modifications", unsupported("commandModificationBlockLimit", "integer", 32768)],
  ["max_command_forks", unsupported("maxCommandForkCount", "integer", 65536)],
  ["max_command_sequence_length", unsupported("maxCommandChainLength", "integer", 65536,
    "Java はコマンド実行系列ごとの処理数を制限するが、BE の maxCommandChainLength は tick ごとの連鎖コマンド数を制限する")],
  ["max_entity_cramming", unsupported("maxEntityCramming", "integer", 24)],
  ["max_minecart_speed", unsupported("minecartMaxSpeed", "integer", 8)],
  ["max_snow_accumulation_height", unsupported("snowAccumulationHeight", "integer", 1)],
  ["mob_drops", bool("doMobLoot")],
  ["mob_explosion_drop_decay", unsupported("mobExplosionDropDecay", "bool", true)],
  ["mob_griefing", bool("mobGriefing")],
  ["natural_health_regeneration", bool("naturalRegeneration")],
  ["player_movement_check", unsupported("disablePlayerMovementCheck", "bool", true, undefined, false)],
  ["players_nether_portal_creative_delay", unsupported("playersNetherPortalCreativeDelay", "integer", 0)],
  ["players_nether_portal_default_delay", unsupported("playersNetherPortalDefaultDelay", "integer", 80)],
  ["players_sleeping_percentage", integer("playersSleepingPercentage", -2147483648, 2147483647)],
  ["projectiles_can_break_blocks", bool("projectilesCanBreakBlocks")],
  ["pvp", bool("pvp")],
  ["raids", unsupported("disableRaids", "bool", true, undefined, false)],
  ["random_tick_speed", integer("randomTickSpeed", 0, 4096)],
  ["reduced_debug_info", unsupported("reducedDebugInfo", "bool", false)],
  ["respawn_radius", integer("spawnRadius", 0, 128)],
  ["send_command_feedback", bool("sendCommandFeedback")],
  ["show_advancement_messages", unsupported("announceAdvancements", "bool", true,
    "Java の進捗通知に対応する設定が BE にない（BE のレシピ通知は別機能）")],
  ["show_death_messages", bool("showDeathMessages")],
  ["spawn_mobs", bool("doMobSpawning")],
  ["spawn_monsters", unsupported("spawnMonsters", "bool", true,
    "BE の設定はモブ全体に作用する。敵対モブだけに絞るルールが BE にない")],
  ["spawn_patrols", unsupported("doPatrolSpawning", "bool", true)],
  ["spawn_phantoms", bool("doInsomnia")],
  ["spawn_wandering_traders", unsupported("doTraderSpawning", "bool", true)],
  ["spawn_wardens", unsupported("doWardenSpawning", "bool", true)],
  ["spawner_blocks_work", unsupported("spawnerBlocksEnabled", "bool", true)],
  ["spectators_generate_chunks", unsupported("spectatorsGenerateChunks", "bool", true)],
  ["spread_vines", unsupported("doVinesSpread", "bool", true)],
  ["tnt_explodes", bool("tntExplodes")],
  ["tnt_explosion_drop_decay", bool("tntExplosionDropDecay")],
  ["universal_anger", unsupported("universalAnger", "bool", false)],
  ["water_source_conversion", unsupported("waterSourceConversion", "bool", true)],
]);

// 1.21.11 で 2 つの旧ルールが延焼距離に置き換わった。旧版のオン・オフは個別に変換する。
const legacyRules = new Map(Array.from(gameRules, ([id, rule]) => [rule.legacy, { id, rule }]));
legacyRules.set("allowFireTicksAwayFromPlayer", {
  id: "fire_spread_radius_around_player",
  rule: unsupported("allowFireTicksAwayFromPlayer", "bool", false,
    "BE にプレイヤーから離れた場所の延焼だけを切り替える設定がない"),
});
legacyRules.set("doFireTick", { id: "fire_spread_radius_around_player", rule: bool("doFireTick") });

export function gameRuleByJavaName(name: string): { id: string; rule: GameRule } | undefined {
  const id = name.startsWith("minecraft:") ? name.slice("minecraft:".length) : name;
  const rule = gameRules.get(id);
  return rule ? { id, rule } : legacyRules.get(name);
}
