// Only imported by the PoC's esbuild instrumentation and entity probe (#663), never by the product bundle.
export const entityProfile = {
  selectorAllMs: 0, selectorAllCalls: 0, selectorSelfMs: 0, selectorSelfCalls: 0,
  hostEntitiesMs: 0, hostEntitiesCalls: 0, entityByIdMs: 0, entityByIdCalls: 0, matchBlockMs: 0, matchBlockCalls: 0, readBlockMs: 0, readBlockCalls: 0,
  executeNativeMs: 0, nativeMs: 0, nativeCalls: 0,
  commandMs: 0, syncMs: 0, syncCalls: 0, snapshotMs: 0, snapshotCalls: 0, projectMs: 0, projectCalls: 0,
};
export function resetEntityProfile(): void { for (const key of Object.keys(entityProfile) as (keyof typeof entityProfile)[]) entityProfile[key] = 0; }
