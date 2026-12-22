// Java 1.21.10 / 26.3 commands.json と BDS 1.26.66.1 の gamerule 実測（#318）。
type JavaType = "bool" | "integer";

type BedrockRule =
  | { name: string; type: "bool" }
  | { name: string; type: "integer"; min: number; max: number }
  | { name: string; type: "waypoints" };

export interface GameRule {
  legacy: string;
  javaType: JavaType;
  bedrock?: BedrockRule;
  /** 一部の値だけを BE の真偽値のルールで表せる（#865）。ほかの値と照会には対応がない。 */
  partial?: { name: string; values: ReadonlyMap<number, boolean> };
  javaDefault?: boolean | number;
  legacyDefault?: boolean | number;
  /** 保存値だけに使う、版によって違う既定値。1.21.11 以降へ更新したワールドには旧版の既定値が新名で残る。 */
  otherDefault?: boolean | number;
  difference?: string;
  /** 対応するルールがないときの、進行への影響（#898）。 */
  impact?: GameRuleImpact;
  /** BE に設定がなくても、BE が常にこの値と同じ動作をする。 */
  fixed?: boolean | number;
  /** BE に設定がないが、ランタイムが値を保持して使う（#1016）。 */
  kept?: boolean;
}

/** action：進行や仕掛けが変わり得る。caution：見た目・記録・まれな場面だけの違い。 */
export type GameRuleImpact = "action" | "caution";

function bool(legacy: string, name = legacy): GameRule {
  return { legacy, javaType: "bool", bedrock: { name, type: "bool" } };
}

function integer(legacy: string, min: number, max: number): GameRule {
  return { legacy, javaType: "integer", bedrock: { name: legacy, type: "integer", min, max } };
}

/** `fill`・`clone` が一度に変えられるブロック数。ランタイムが値を保持する。 */
export const BLOCK_LIMIT_RULE = "max_block_modifications";

// 新規ワールドの保存値を実機で確認（#638、#898）。未対応ルールの既定値は変換レポートを抑制する。
function unsupported(legacy: string, javaType: JavaType, javaDefault: boolean | number, impact: GameRuleImpact, difference: string,
  extra: Pick<GameRule, "legacyDefault" | "otherDefault" | "fixed" | "partial" | "kept"> = {}): GameRule {
  return { legacy, javaType, javaDefault, legacyDefault: javaDefault, impact, difference, ...extra };
}

export const gameRules: ReadonlyMap<string, GameRule> = new Map([
  ["advance_time", bool("doDaylightCycle")],
  ["advance_weather", bool("doWeatherCycle")],
  ["allow_entering_nether_using_portals", unsupported("allowEnteringNetherUsingPortals", "bool", true, "action",
    "BE にポータルでのネザーへの移動だけを止める設定がなく、ネザーポータルに入ると移動する")],
  ["block_drops", bool("doTileDrops")],
  ["block_explosion_drop_decay", unsupported("blockExplosionDropDecay", "bool", true, "caution",
    "BE で爆発のドロップの減り方を変えられるのは TNT だけで、ベッドなどブロックの爆発の設定がない")],
  ["command_block_output", bool("commandBlockOutput")],
  ["command_blocks_work", bool("commandBlocksEnabled")],
  ["drowning_damage", bool("drowningDamage")],
  ["elytra_movement_check", unsupported("disableElytraMovementCheck", "bool", true, "caution",
    "エリトラの移動速度の検査（不正対策）に対応する設定が BE にない", { legacyDefault: false })],
  ["ender_pearls_vanish_on_death", unsupported("enderPearlsVanishOnDeath", "bool", true, "caution",
    "投げた人が死んだときにエンダーパールを残すかの設定が BE にない")],
  ["entity_drops", bool("doEntityDrops")],
  ["fall_damage", bool("fallDamage")],
  ["fire_damage", bool("fireDamage")],
  ["fire_spread_radius_around_player", unsupported("allowFireTicksAwayFromPlayer", "integer", 128, "action",
    "Java の火の延焼距離に対応する設定が BE にない（BE が設定できるのは延焼のオン・オフで、0 をオフ、既定値の 128 をオンとして扱う）",
    // Java 1.21.11 は旧 doFireTick = false を 0 に、true を既定の 128 に置き換える。
    { partial: { name: "doFireTick", values: new Map([[0, false], [128, true]]) } })],
  ["forgive_dead_players", unsupported("forgiveDeadPlayers", "bool", true, "caution",
    "怒った中立モブが、倒したプレイヤーへの怒りを解くかの設定が BE にない")],
  ["freeze_damage", bool("freezeDamage")],
  ["global_sound_events", unsupported("globalSoundEvents", "bool", true, "caution",
    "ボスの出現音などを全員に聞かせるかの設定が BE にない")],
  ["immediate_respawn", bool("doImmediateRespawn")],
  ["keep_inventory", bool("keepInventory")],
  ["lava_source_conversion", unsupported("lavaSourceConversion", "bool", false, "caution",
    "流れる溶岩を溶岩源にする設定が BE にない")],
  ["limited_crafting", bool("doLimitedCrafting")],
  ["locator_bar", { legacy: "locatorBar", javaType: "bool", bedrock: { name: "playerWaypoints", type: "waypoints" } }],
  ["log_admin_commands", unsupported("logAdminCommands", "bool", true, "caution",
    "管理者のコマンドを Java サーバーのログに書くかの設定で、BE に対応する設定がない。遊びには影響しない")],
  [BLOCK_LIMIT_RULE, unsupported("commandModificationBlockLimit", "integer", 32768, "caution",
    "BE の上限は 32768 ブロックで変えられない。ランタイムはこの値を保持し、それ以下の fill を分割して実行する。32768 を超える clone と、fill の hollow・outline は実行できない。32768 より小さい値は、BE のコマンドブロックに残る fill・clone に効かない",
    { kept: true })],
  ["max_command_forks", unsupported("maxCommandForkCount", "integer", 65536, "caution",
    "execute の分岐数の上限に対応する設定が BE にない。ランタイムは別に 1 回の実行の分岐数を制限する")],
  ["max_command_sequence_length", unsupported("maxCommandChainLength", "integer", 65536, "caution",
    "Java はコマンド実行系列ごとの処理数を制限するが、BE の maxCommandChainLength は tick ごとの連鎖コマンド数を制限する。ランタイムは別に 1 回の実行の命令数を制限する")],
  ["max_entity_cramming", unsupported("maxEntityCramming", "integer", 24, "caution",
    "BE にエンティティの詰め込みによるダメージがなく、上限を設定できない", { fixed: 0 })],
  ["max_minecart_speed", unsupported("minecartMaxSpeed", "integer", 8, "action",
    "トロッコの最高速度の設定が BE にない")],
  ["max_snow_accumulation_height", unsupported("snowAccumulationHeight", "integer", 1, "caution",
    "降雪で積もる雪の高さの設定が BE にない")],
  ["mob_drops", bool("doMobLoot")],
  ["mob_explosion_drop_decay", unsupported("mobExplosionDropDecay", "bool", true, "caution",
    "BE で爆発のドロップの減り方を変えられるのは TNT だけで、モブの爆発の設定がない")],
  ["mob_griefing", bool("mobGriefing")],
  ["natural_health_regeneration", bool("naturalRegeneration")],
  ["player_movement_check", unsupported("disablePlayerMovementCheck", "bool", true, "caution",
    "プレイヤーの移動速度の検査（不正対策）に対応する設定が BE にない", { legacyDefault: false })],
  ["players_nether_portal_creative_delay", unsupported("playersNetherPortalCreativeDelay", "integer", 0, "caution",
    "クリエイティブでポータルに入ってから移動するまでの時間の設定が BE にない", { otherDefault: 1 })],
  ["players_nether_portal_default_delay", unsupported("playersNetherPortalDefaultDelay", "integer", 80, "caution",
    "ポータルに入ってから移動するまでの時間の設定が BE にない")],
  ["players_sleeping_percentage", integer("playersSleepingPercentage", -2147483648, 2147483647)],
  ["projectiles_can_break_blocks", bool("projectilesCanBreakBlocks")],
  ["pvp", bool("pvp")],
  ["raids", unsupported("disableRaids", "bool", true, "caution",
    "襲撃を止める設定が BE にない。不吉な予感を持つプレイヤーが村に入ると襲撃が起き得る", { legacyDefault: false })],
  ["random_tick_speed", integer("randomTickSpeed", 0, 4096)],
  ["reduced_debug_info", unsupported("reducedDebugInfo", "bool", false, "caution",
    "Java のデバッグ画面（F3）の情報を減らす設定で、BE にはデバッグ画面がない", { fixed: true })],
  ["respawn_radius", integer("spawnRadius", 0, 128)],
  ["send_command_feedback", bool("sendCommandFeedback")],
  ["show_advancement_messages", unsupported("announceAdvancements", "bool", true, "caution",
    "BE では進捗の達成をチャットに知らせない", { fixed: false })],
  ["show_death_messages", bool("showDeathMessages")],
  ["spawn_mobs", bool("doMobSpawning")],
  ["spawn_monsters", unsupported("spawnMonsters", "bool", true, "action",
    "BE の設定はモブ全体に作用する。敵対モブだけに絞るルールが BE にない")],
  ["spawn_patrols", unsupported("doPatrolSpawning", "bool", true, "caution",
    "略奪隊の発生だけを止める設定が BE にない")],
  ["spawn_phantoms", bool("doInsomnia")],
  ["spawn_wandering_traders", unsupported("doTraderSpawning", "bool", true, "caution",
    "行商人の発生だけを止める設定が BE にない")],
  ["spawn_wardens", unsupported("doWardenSpawning", "bool", true, "caution",
    "ウォーデンの発生だけを止める設定が BE にない。スカルクシュリーカーから現れ得る")],
  ["spawner_blocks_work", unsupported("spawnerBlocksEnabled", "bool", true, "action",
    "スポナーを止める設定が BE にない")],
  ["spectators_generate_chunks", unsupported("spectatorsGenerateChunks", "bool", true, "caution",
    "スペクテイターがチャンクを生成するかの設定が BE にない")],
  ["spread_vines", unsupported("doVinesSpread", "bool", true, "caution",
    "ツタの広がりだけを止める設定が BE にない。ランダムティックが動いていればツタが伸びる")],
  ["tnt_explodes", bool("tntExplodes")],
  ["tnt_explosion_drop_decay", bool("tntExplosionDropDecay")],
  ["universal_anger", unsupported("universalAnger", "bool", false, "caution",
    "怒った中立モブが近くのプレイヤー全員を襲う設定が BE にない")],
  ["water_source_conversion", unsupported("waterSourceConversion", "bool", true, "caution",
    "流れる水を水源にしない設定が BE にない")],
]);

// 1.21.11 で 2 つの旧ルールが延焼距離に置き換わった。旧版のオン・オフは個別に変換する。
const legacyRules = new Map(Array.from(gameRules, ([id, rule]) => [rule.legacy, { id, rule }]));
legacyRules.set("allowFireTicksAwayFromPlayer", {
  id: "fire_spread_radius_around_player",
  rule: unsupported("allowFireTicksAwayFromPlayer", "bool", false, "caution",
    "BE にプレイヤーから離れた場所の延焼だけを切り替える設定がない"),
});
legacyRules.set("doFireTick", { id: "fire_spread_radius_around_player", rule: bool("doFireTick") });
// Java 1.20.5〜1.21.8 だけにあり、1.21.9 で廃止された（#865）。
legacyRules.set("spawnChunkRadius", {
  id: "spawnChunkRadius",
  rule: unsupported("spawnChunkRadius", "integer", 2, "caution",
    "常に読み込むスポーンチャンクの範囲の設定が BE にない"),
});

export function gameRuleByJavaName(name: string): { id: string; rule: GameRule } | undefined {
  const id = name.startsWith("minecraft:") ? name.slice("minecraft:".length) : name;
  const rule = gameRules.get(id);
  return rule ? { id, rule } : legacyRules.get(name);
}

/** Java の値を設定する BE のルールと、そこに書く値。value が分からないときは、すべての値を移せるルールだけを返す。 */
export function bedrockGameRule(rule: GameRule, value: boolean | number | undefined): { target: BedrockRule; value: boolean | number | undefined } | undefined {
  if (rule.bedrock) return { target: rule.bedrock, value };
  const mapped = typeof value === "number" ? rule.partial?.values.get(value) : undefined;
  return rule.partial && mapped !== undefined ? { target: { name: rule.partial.name, type: "bool" }, value: mapped } : undefined;
}

/**
 * 対応するルールがない設定の値を BE でどう扱うか（#898）。same：設定しなくても BE が同じ動作をする。
 * value が分からない（マクロの穴など）ときは、違いがあるものとして扱う。
 */
export function unsupportedGameRuleEffect(rule: GameRule, value: boolean | number | undefined): { effect: "same" | GameRuleImpact; reason: string } | undefined {
  if (bedrockGameRule(rule, value)) return;
  return { effect: rule.fixed !== undefined && value === rule.fixed ? "same" : rule.impact ?? "action", reason: rule.difference ?? "BE に対応するゲームルールがない" };
}
