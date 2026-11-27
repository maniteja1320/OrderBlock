/** Client-safe Volume change speed types (no Node / Upstox imports). */

import type { MarketStatus } from "./types";

export interface VolumeChangeSpeedRow {
  symbol: string;
  name: string;
  sector: string;
  /** Session / daily volume so far */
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
  rows: VolumeChangeSpeedRow[];
  source: "upstox";
  error?: string;
}
