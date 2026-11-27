/** Client-safe Chartink unified board types. */

import type { BullVsBearResponse } from "./bullVsBearTypes";
import type { FoGainersResponse } from "./foGainersTypes";
import type { NarrowCprResponse } from "./narrowCprTypes";
import type { Near52WeekHighResponse } from "./near52WeekHighTypes";
import type { OiChangeSpeedResponse } from "./oiChangeSpeedTypes";
import type { OiOptionsStocksResponse } from "./oiOptionsStocksTypes";
import type { VolumeChangeSpeedResponse } from "./volumeChangeSpeedTypes";
import type { VolumeIncreaseResponse } from "./volumeIncreaseTypes";

export interface ChartinkBoardResponse {
  updatedAt: string;
  bullVsBear: BullVsBearResponse;
  volumeIncrease: VolumeIncreaseResponse;
  volumeChangeSpeed: VolumeChangeSpeedResponse;
  oiOptionsStocks: OiOptionsStocksResponse;
  oiChangeSpeed: OiChangeSpeedResponse;
  foGainers: FoGainersResponse;
  foLosers: FoGainersResponse;
  narrowCpr: NarrowCprResponse;
  near52WeekHigh: Near52WeekHighResponse;
  error?: string;
}
