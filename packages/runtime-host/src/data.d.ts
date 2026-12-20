// 変換時に converter が書く scripts/data.js（#634）。形は core の InitPackData で converter と共有する。
import type { InitPackData } from "@je2be/core/host";
export const objectives: InitPackData["objectives"];
export const entities: InitPackData["entities"];
export const nativeCommands: InitPackData["nativeCommands"];
export const chains: InitPackData["chains"];
export const itemIds: InitPackData["itemIds"];
export const lecternIds: InitPackData["lecternIds"];
export const blockStates: InitPackData["blockStates"];
export const macroBlocks: InitPackData["macroBlocks"];
export const signClicks: InitPackData["signClicks"];
export const containerLocks: InitPackData["containerLocks"];
export const loadBlocks: InitPackData["loadBlocks"];
export const structureTemplates: InitPackData["structureTemplates"];
export const templateContents: InitPackData["templateContents"];
export const savedForceload: InitPackData["savedForceload"];
export const maxBlockModifications: InitPackData["maxBlockModifications"];
export const displayModels: InitPackData["displayModels"];
export const recipes: InitPackData["recipes"];
