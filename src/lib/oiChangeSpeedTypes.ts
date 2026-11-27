/** Client-safe OI change speed types (no Node / Upstox imports). */

import type { MarketStatus } from "./types";

export interface OiChangeSpeedRow {
  symbol: string;
  name: string;
  sector: string;
  /** Live nearest-futures OI */
  oi: number;
  /** Session-open OI baseline (Option 2) */
  openOi: number;
  /** Raw session OI % = (oi − openOi) / openOi × 100 */
  oiChangePct: number;
  /** Minutes used for pace (1…375). */
  elapsedMins: number;
  /**
   * OI change speed %:
   * oiChangePct / session-elapsed-fraction
   * i.e. how fast OI is building vs a typical full-day pace.
   */
  speedPct: number;
}

export interface OiChangeSpeedResponse {
  updatedAt: string;
  marketStatus: MarketStatus;
  universe: number;
  scanned: number;
  rows: OiChangeSpeedRow[];
  source: "upstox";
  error?: string;
}
