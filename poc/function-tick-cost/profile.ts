// Only imported by the PoC's esbuild instrumentation, never by the product bundle.
export const profile = {selectorMs: 0, selectorCalls: 0, nativeMs: 0, nativeCalls: 0, commandMs: 0, beforeNativeMs: 0, prepareMs: 0, routeMs: 0, executeNativeMs: 0};
export function resetProfile(): void { for (const key of Object.keys(profile) as (keyof typeof profile)[]) profile[key] = 0; }
export const costLimits = {extended: false};
