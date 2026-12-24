// 中核パッケージの入口。Minecraft・Node固有のAPIに依存しないこと（ゲーム内のScript APIでも動かすため）。

export * from "./nbt/nbt.ts";
export * from "./bedrock/mcstructure.ts";
export * from "./java/world.ts";
export * from "./java/command-blocks.ts";
export * from "./mappings/mappings.ts";
export * from "./mappings/block-reads.ts";
export * from "./command/index.ts";

export * from "./runtime/index.ts";
export { prepareClickText } from "./features/text/prepare-click.ts";
export { copyNbt } from "./runtime/nbt-mutation.ts";
export { prepareSignPlacement } from "./features/text/prepare-sign.ts";
export { prepareBlockPlacement } from "./features/block_nbt/prepare-placement.ts";
export { containerId } from "./features/block_nbt/placement.ts";
export { literalItemsRejection, blockItemValueRejection, entityItemValueRejection, blockItemWarnings, blockNbtForm, functionBlockArgumentRejection, blockNbtNeedsWritablePhase, blockStepRejection, isBlockDataStep } from "./features/block_nbt/capability.ts";
export { facings, loadedFacing, losesFacing, lostFacingFilter, rememberedFacing, testsLostFacing, type BlockValue, type HorizontalFacing, type FacingList, type RememberedBlocks } from "./features/block/remembered.ts";
export { lostStateWarnings, prepareBlockPredicates } from "./features/block/predicate.ts";
export { compileSignClicks, signFacing, signOpFeaturesDataVersion } from "./features/text/sign-click.ts";
export { containerLockKey, lockFamily, lockRejection, lockTest, normalizeLock, type ContainerLock, type ContainerLockTable } from "./features/block_nbt/lock.ts";
export { bedrockTemplate, structureName, templateMirror, templateRotation, type LoadBlock, type LoadBlockTable } from "./features/block_nbt/load-block.ts";
export { templatePosition, templateStructure, templateYaw, type TemplateContainer, type TemplateContents, type TemplateEntity, type TemplateFrameStructures, type TemplatePainting } from "./features/block_nbt/template-contents.ts";
export { frameAngles, frameLooks, frameSelectorWarnings, frameStructureId, isFrameType, plainFrameItem, selectsUntaggedFrames, type FrameSpec, type SavedFrame } from "./features/entity/frame.ts";
export { legacyParts } from "./features/loot/legacy-tag.ts";
export { fireball, isSpecialSummon, itemStack, prepareFallingBlocks, summonStructures, summonsType } from "./features/entity/special-summon.ts";
export { boatWarning, summonBoat, summonShapeErrors, summonInitial as prepareSummon, type SummonInitial } from "./features/entity/summon.ts";
export { bedrockMotif, paintingSize, paintingStructures, paintingVariantIds, type PaintingFacing } from "./features/entity/painting.ts";
export { signClickKey, signSideFacing, type SignClicks, type SignClickTable } from "./features/text/sign-click-table.ts";

export * from "./runtime/scores.ts";
export { JAVA_ATTRIBUTES, JAVA_SPAWN_BASES, javaDefaultAttribute, javaDefaultAttributes, type JavaAttributeRange, type JavaSpawnBase } from "./features/attribute/java-attributes.ts";
export { bedrockEffect } from "./features/effect/ids.ts";
export { nbtTextRuntimeReason } from "./features/text/components.ts";
export { nbtTextRuntime } from "./features/text/nbt-text.ts";
export { assessText, textCommandPlan, type TextCommandPlan } from "./features/text/capability.ts";
export { profileText, textKind, textKinds, textStyles, type TextKind, type TextProfile, type TextStyle } from "./features/text/components.ts";
export { bedrockGameRule, gameRuleByJavaName, gameRules, unsupportedGameRuleEffect, type GameRuleImpact } from "./features/game_rule/rules.ts";
export { bossbarDisplayLoss } from "./features/bossbar/command.ts";
export { spectateViewLoss } from "./features/spectate/command.ts";
export { attributeSupport } from "./features/attribute/loss.ts";
export { damageCauseLoss, damageTypeUnsupported } from "./features/damage/command.ts";
export { damageType, damageTypeIds, scaleDamage } from "./features/damage/types.ts";
export { gameRuleSettingResult, isAcceptedGameRule, isGameRuleQuery } from "./features/game_rule/command.ts";
export * from "./features/score/runtime.ts";
export * from "./features/score/trigger-input.ts";
export * from "./runtime/command.ts";
export * from "./features/storage/runtime.ts";
export { javaEntityName, javaItemName, matchesEntityName, selectorNameWarnings } from "./features/entity/name.ts";
export { entitySelectorNbtRejection, selectorNbtReadsItems } from "./features/entity_nbt/selector.ts";
export { entityNbtRejection } from "./features/entity_nbt/registration.ts";
export { assessEntityNbt, entityNbtNeedsWritablePhase } from "./features/entity_nbt/capability.ts";
export { functionEntityArgumentRejection } from "./runtime/function-arguments.ts";
export type { Block, EntityTransform, ExecutionHost, Heightmap, Position, Rotation, RuntimeEntity } from "./runtime/context.ts";
export { entityTarget, resolvePosition, selectEntities } from "./runtime/context.ts";
export * from "./runtime/datapacks.ts";
export { lineJumps, type LineJumps } from "./runtime/function-table.ts";
export * from "./runtime/init-pack.ts";
export { nativeBlockConditionSource, compileModifier, entityConditionRejection, entityStorePathRejection, executeDimensionRejection, customDimensions } from "./runtime/execute-steps.ts";
export * from "./runtime/command-chain.ts";
export * from "./runtime/host-profile.ts";
export * from "./runtime/line-capability.ts";
export { clickRelationError, executorAfter, executorKinds, followExecutor, functionExecutors, kindOfType, type ClickRelation, type ExecutorEntry, type ExecutorKinds, type StoppableTags } from "./runtime/executor-kinds.ts";
export { macroLineRejection, macroLineWarnings, type MacroLineRejection } from "./runtime/macro-capability.ts";
export { runtimeCommandRejection } from "./runtime/runtime-command.ts";
export * from "./features/lectern/placement.ts";
export { achievableAdvancements, runtimeTriggers } from "./features/advancement/triggers.ts";
export { readAdvancementDefinition, type AdvancementDefinition } from "./features/advancement/state.ts";
export { readAdvancementCommand } from "./features/advancement/command.ts";

export * from "./runtime/predicates.ts";
export { testsComponents } from "./runtime/item-predicate.ts";
export type { EquippedItem, EquipmentSlotName } from "./runtime/item-predicate.ts";

export { irTextFormat, setIrTextFormat } from "./command/ir-codec.ts";
export { itemCommandRejection, itemCommandWarnings, itemConditionRejection, itemRuntime } from "./features/item/command.ts";
export { lootCommandRejection, lootCommandTable, lootRuntime } from "./features/loot/command.ts";
export { missingLootTable, rollLoot } from "./features/loot/evaluate.ts";
export { readLootTable, runtimeLootEntries, runtimeLootFunctions } from "./features/loot/read-table.ts";
export { earlyLootProblems, lootConditions, lootItems, type LootFunction, type LootTable } from "./features/loot/table.ts";
export { componentBlocks, componentStackSpec, isItemLoss, losesItemEffect, nbtItemBlocks, prepareItemBlocks, stackSpec, type Losses, type StackSpec } from "./features/item/components.ts";
export { itemComponentsProperty, joinLore, savedLoreLine, splitLore } from "./features/item/lore-data.ts";
export { VANILLA_ITEM_KEYS } from "./command/legacy-item-keys.ts";
export { parseJsonText } from "./features/item/name.ts";

export { countsFilledBlocks } from "./features/block/fill-count.ts";
export { BEDROCK_BLOCK_LIMIT, volumeIssue, writtenVolume } from "./features/block/volume.ts";
export { nativeCommandLines } from "./command/rewrite-ir.ts";
export { macroStaticBlocks, rewriteRuntimeNative, runtimeBlockTable, type RuntimeBlockTable } from "./command/runtime-native.ts";

export { interactionSizeEvent, interactionNbtFields } from "./features/entity/interaction.ts";

export * from "./features/entity/initial-state.ts";
export { canStopType, noAiTypes, noAiTypeRejection } from "./features/entity/no-ai.ts";
export { mannequinReasons, mannequinType, mannequinJavaType } from "./features/entity/mannequin.ts";
export { naturalBabyState, startsAsBaby, summonedBabyChance } from "./features/entity/babies.ts";
export { noAiRejection } from "./features/entity_nbt/fields.ts";

export { displayTypes, displayFields, isDisplayType, isDisplayField, legacyDisplayBlockState } from "./features/entity/display-schema.ts";
export { bedrockEntityType, javaEntityType } from "./command/bedrock-command-ids.ts";
export { executeSummonWarnings } from "./features/entity/execute-summon.ts";
export { UNSUMMONABLE } from "./features/entity/rewrite.ts";
export { displayModel, displayModelProperty, modelDisplayKinds, type DisplayModel } from "./features/entity/display-model.ts";
export { legacyDisplayItem } from "./command/normalize-1-20-5.ts";
export { legacyDisplayModelData } from "./command/normalize-1-21-4.ts";
export { prepareDisplay, displayWarnings, displaySummonInput } from "./features/entity/display.ts";
export { macroRecipes, type RecipeTable } from "./features/recipe/rewrite.ts";
export { isEarlierJavaRelease } from "./command/java-release.ts";
