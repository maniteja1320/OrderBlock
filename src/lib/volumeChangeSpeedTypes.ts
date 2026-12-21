/** Client-safe Volume change speed types (no Node / Upstox imports). */

import type { MarketStatus } from "./types";

/** Lookback for volume pace. `day` = full session (existing behaviour). */
export type VolumeSpeedWindow = "day" | "5" | "15" | "30";

export const VOLUME_SPEED_WINDOWS: readonly VolumeSpeedWindow[] = [
  "day",
  "5",
  "15",
  "30",
] as const;

export const VOLUME_SPEED_WINDOW_LABELS: Record<VolumeSpeedWindow, string> = {
  day: "Whole day",
  "5": "5 min",
  "15": "15 min",
  "30": "30 min",
};

export interface VolumeChangeSpeedRow {
  symbol: string;
  name: string;
  sector: string;
  /** Volume used for this window (session total or last N minutes). */
  volume: number;
  /** 20-session avg daily volume */
  sma20: number;
  /** Minutes used for pace (1…375). */
  elapsedMins: number;
  /**
   * Volume change speed %:
   * (vol ÷ session-elapsed-fraction) / SMA20 − 1 × 100
   * i.e. how fast volume is printing vs a typical full-day pace.
   */
  speedPct: number;
}

export interface VolumeChangeSpeedResponse {
  updatedAt: string;
  marketStatus: MarketStatus;
  universe: number;
  scanned: number;
  /** Default / Whole-day rows (same as windows.day). */
  rows: VolumeChangeSpeedRow[];
  /** All windows computed in one payload — client switches without refetch. */
  windows: Record<VolumeSpeedWindow, VolumeChangeSpeedRow[]>;
  source: "upstox";
  error?: string;
}
