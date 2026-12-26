/** Entry point for the execution context. Add host members to execution-host.ts and selector support to entity-selection.ts. */
export { entityRelations, findEntity, hasTag } from "./execution-host.ts";
export type {
  Block, BlockNbtRead, EntityHint, EntityRelation, EntityTransform, ExecutionContext, ExecutionHost, ItemNbtWrite, FunctionLine, Heightmap, Position,
  RewardCall, Rotation, RuntimeEntity, SummonResult,
} from "./execution-host.ts";
export {
  anchoredPosition, defaultExecutionContext, dimensionId, dimensionScale, facingRotation, hasBedrockDimension, inRange,
  resolvePosition,
} from "./position.ts";
export { entityTarget, scoreHolder, selectEntities, selectRuntimeEntities, unsupportedSelectorArgument } from "./entity-selection.ts";
