import type { EntityInitialState } from "../../core/src/features/entity/initial-state.ts";
export interface PlacedEntity {
  type: string;
  dimension: string;
  pos: { x: number; y: number; z: number };
  rot: { x: number; y: number };
  uuid?: string;
  markerNbt?: string;
  interactionNbt?: string;
  initialState?: EntityInitialState;
  name?: string;
  nameNbt?: string;
  tags: string[];
  persistent: boolean;
  invisible?: boolean;
  professionEvent?: string;
  equipment: { slot: string; type: string; count: number; damage?: number }[];
  scores: [string, number][];
}
export type ScoreDisplayData = {displayName?: string; slots: string[]; playerNames: [string, string][]};
export type ObjectiveData = [string, [string, number][], (string | null)?, (string[] | null)?, ScoreDisplayData?][];
