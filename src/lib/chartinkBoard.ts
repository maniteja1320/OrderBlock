import type { BullVsBearResponse } from "./bullVsBearTypes";
import type { ChartinkBoardResponse } from "./chartinkBoardTypes";
import type { FoGainerRow, FoGainersResponse } from "./foGainersTypes";
import {
  getIstClock,
  getMarketStatus,
  NSE_SESSION_MINUTES,
  oiSessionDate,
  sessionElapsedMinutes,
} from "./marketHours";
import type { NarrowCprResponse, NarrowCprRow } from "./narrowCprTypes";
import type {
  Near52WeekHighResponse,
  Near52WeekHighRow,
} from "./near52WeekHighTypes";
import type {
  OiChangeSpeedResponse,
  OiChangeSpeedRow,
} from "./oiChangeSpeedTypes";
import type {
  OiOptionsStockRow,
  OiOptionsStocksResponse,
} from "./oiOptionsStocksTypes";
import {
  loadFoMarketSnapshot,
  type FoMarketSnapshot,
} from "./foMarketSnapshot";
import { FO_STOCKS } from "./symbols";
import type { Candle } from "./types";
import {
  fetchFuturesQuotes,
  fetchSessionOpenOi,
  loadNearestFutures,
  resolveQuoteForContract,
  seedSessionOpenOi,
  type UpstoxQuote,
} from "./upstox";
import {
  avgVolume20d,
  loadFoEquityIntradayCandles,
} from "./upstox/equityCandles";
import {
  equityChangePct,
  type EquityQuote,
} from "./upstox/equityQuotes";
import type {
  VolumeChangeSpeedResponse,
  VolumeChangeSpeedRow,
  VolumeSpeedWindow,
} from "./volumeChangeSpeedTypes";
import type {
  VolumeIncreaseResponse,
  VolumeIncreaseRow,
} from "./volumeIncreaseTypes";

export type { ChartinkBoardResponse } from "./chartinkBoardTypes";

let boardCache: { at: number; data: ChartinkBoardResponse } | null = null;
const BOARD_CACHE_MS = 20_000;
let sessionWarmInflight: Promise<Map<string, Candle[]>> | null = null;
/** In-memory 5m bars for short volume-speed windows (survives empty disk). */
let sessionBarsCache: {
  day: string;
  at: number;
  map: Map<string, Candle[]>;
} | null = null;
/** Fresh enough to skip Upstox; stale entries are still served (SWR). */
const SESSION_BARS_TTL_MS = 180_000;
/** Keep serving memory this long even when ephemeral disk is gone (Netlify). */
const SESSION_BARS_STALE_MS = 45 * 60_000;
/** Leave headroom under Netlify's ~26s function timeout for the rest of the board. */
const SERVERLESS_SESSION_BUDGET_MS = 12_000;

function isServerlessRuntime() {
  return Boolean(
    process.env.NETLIFY ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.VERCEL,
  );
}

function emptyVolumeWindows(): Record<VolumeSpeedWindow, VolumeChangeSpeedRow[]> {
  return { day: [], "5": [], "15": [], "30": [] };
}

function rememberSessionBars(day: string, map: Map<string, Candle[]>) {
  if (map.size === 0) return;
  // Prefer the larger map so a thin disk read never shrinks a warm memory cache.
  if (
    sessionBarsCache?.day === day &&
    sessionBarsCache.map.size > map.size
  ) {
    sessionBarsCache = { ...sessionBarsCache, at: Date.now() };
    return;
  }
  sessionBarsCache = { day, at: Date.now(), map };
}

function mergeSessionMaps(
  a: Map<string, Candle[]>,
  b: Map<string, Candle[]>,
): Map<string, Candle[]> {
  if (a.size === 0) return b;
  if (b.size === 0) return a;
  if (b.size >= a.size) {
    const out = new Map(b);
    for (const [k, v] of a) if (!out.has(k) && v.length) out.set(k, v);
    return out;
  }
  const out = new Map(a);
  for (const [k, v] of b) if (!out.has(k) && v.length) out.set(k, v);
  return out;
}

/** Background refresh after a thin disk hit — invalidates board cache when ready. */
function scheduleSessionWarm(sessionDate: string) {
  if (sessionWarmInflight) return;
  sessionWarmInflight = loadFoEquityIntradayCandles({
    interval: "5minute",
    sessionDate,
    force: true,
    concurrency: isServerlessRuntime() ? 12 : 16,
    diskOnly: false,
    budgetMs: isServerlessRuntime() ? SERVERLESS_SESSION_BUDGET_MS : undefined,
  })
    .then((map) => {
      const merged = mergeSessionMaps(sessionBarsCache?.map ?? new Map(), map);
      rememberSessionBars(sessionDate, merged);
      // Drop board cache so the next poll/refresh picks up 5/15/30 rows.
      if (merged.size > 0) boardCache = null;
      return merged;
    })
    .catch((err) => {
      console.error("Chartink 5m session warm failed", err);
      return new Map<string, Candle[]>();
    })
    .finally(() => {
      sessionWarmInflight = null;
    });
}

/**
 * 5m bars for short volume-speed windows.
 * Prefer memory (incl. stale) → disk → live Upstox.
 * Serverless: await a budgeted fill when empty; SWR when memory already warm.
 */
async function loadSessionBarsForVolumeSpeed(
  sessionDate: string,
  force = false,
): Promise<Map<string, Candle[]>> {
  const mem =
    sessionBarsCache?.day === sessionDate ? sessionBarsCache : null;
  const memAge = mem ? Date.now() - mem.at : Number.POSITIVE_INFINITY;
  const memFresh =
    !!mem && mem.map.size >= 80 && memAge < SESSION_BARS_TTL_MS;
  const memStale =
    !!mem && mem.map.size > 0 && memAge < SESSION_BARS_STALE_MS;

  if (!force && memFresh) return mem!.map;

  let map = await loadFoEquityIntradayCandles({
    interval: "5minute",
    sessionDate,
    force: false,
    diskOnly: true,
  });
  if (memStale) map = mergeSessionMaps(mem!.map, map);
  rememberSessionBars(sessionDate, map);

  if (map.size >= 80 && !force) {
    // Refresh in the background once TTL expires (ephemeral disk often empty).
    if (!memFresh) scheduleSessionWarm(sessionDate);
    return map;
  }

  if (isServerlessRuntime()) {
    // Usable stale/partial: never blank the UI waiting on a full crawl.
    if (map.size > 0 && !force) {
      scheduleSessionWarm(sessionDate);
      return map;
    }
    // Cold empty instance: await a budgeted live fill (fire-and-forget dies
    // when the function freezes after the HTTP response).
    if (sessionWarmInflight) {
      const warmed = await sessionWarmInflight;
      map = mergeSessionMaps(map, warmed);
      rememberSessionBars(sessionDate, map);
      return map;
    }
    map = await loadFoEquityIntradayCandles({
      interval: "5minute",
      sessionDate,
      force: true,
      concurrency: 12,
      diskOnly: false,
      budgetMs: SERVERLESS_SESSION_BUDGET_MS,
    });
    rememberSessionBars(sessionDate, map);
    if (map.size < 80) scheduleSessionWarm(sessionDate);
    return map;
  }

  // Local / long-running: await live fill so 5/15/30 aren't stuck empty.
  if (sessionWarmInflight) {
    const warmed = await sessionWarmInflight;
    if (warmed.size > map.size) map = warmed;
    rememberSessionBars(sessionDate, map);
    return map;
  }

  map = await loadFoEquityIntradayCandles({
    interval: "5minute",
    sessionDate,
    force: true,
    concurrency: 16,
    diskOnly: false,
  });
  rememberSessionBars(sessionDate, map);
  return map;
}

/**
 * Sum 5m bar volume in the last `windowMins` of the session day.
 * Early session: uses min(window, elapsed so far).
 */
function volumeInLastMinutes(
  candles: Candle[],
  windowMins: number,
  sessionDate: string,
): { volume: number; elapsedMins: number } | null {
  const dayBars = candles
    .filter((c) => {
      const d = new Date(c.time * 1000).toLocaleDateString("en-CA", {
        timeZone: "Asia/Kolkata",
      });
      return d === sessionDate;
    })
    .sort((a, b) => a.time - b.time);
  if (!dayBars.length) return null;

  const sessionElapsed = sessionElapsedMinutes();
  const elapsedMins = Math.min(windowMins, Math.max(1, sessionElapsed));
  const lastBar = dayBars[dayBars.length - 1];
  const cutoff = lastBar.time - elapsedMins * 60;

  let volume = 0;
  for (const c of dayBars) {
    if (c.time >= cutoff) volume += c.volume || 0;
  }
  if (!(volume > 0)) return null;
  return { volume, elapsedMins };
}

function speedRowsForVolume(
  volume: number,
  elapsedMins: number,
  sma20: number,
  meta: (typeof FO_STOCKS)[number],
): VolumeChangeSpeedRow | null {
  const frac = elapsedMins / NSE_SESSION_MINUTES;
  if (!(volume > 0) || !(frac > 0) || !(sma20 > 0)) return null;
  const paceVol = volume / frac;
  const speedPct = ((paceVol - sma20) / sma20) * 100;
  if (!Number.isFinite(speedPct)) return null;
  return {
    symbol: meta.symbol,
    name: meta.name,
    sector: meta.sector,
    volume,
    sma20,
    elapsedMins,
    speedPct,
  };
}

function emptyTokenError(msg: string) {
  return {
    updatedAt: new Date().toISOString(),
    marketStatus: getMarketStatus(),
    universe: FO_STOCKS.length,
    scanned: 0,
    source: "upstox" as const,
    error: msg,
  };
}

function buildBullVsBear(quotes: Map<string, EquityQuote>): BullVsBearResponse {
  let bull = 0;
  let bear = 0;
  let flat = 0;
  let scanned = 0;
  for (const meta of FO_STOCKS) {
    const q = quotes.get(meta.symbol);
    if (!q) continue;
    const last = Number(q.last_price ?? 0);
    const prev = Number(q.prev_close_price ?? q.ohlc?.close ?? 0);
    if (!(last > 0) || !(prev > 0)) continue;
    scanned += 1;
    if (last > prev) bull += 1;
    else if (last < prev) bear += 1;
    else flat += 1;
  }
  const decided = bull + bear;
  return {
    updatedAt: new Date().toISOString(),
    marketStatus: getMarketStatus(),
    universe: FO_STOCKS.length,
    scanned,
    bull,
    bear,
    flat,
    net: bull - bear,
    bullPct: decided ? (bull / decided) * 100 : 50,
    source: "upstox",
  };
}

function todayVolumeFromDaily(
  daily: Candle[],
  istDate: string,
): number | null {
  for (let i = daily.length - 1; i >= 0; i--) {
    const c = daily[i];
    const d = new Date(c.time * 1000).toLocaleDateString("en-CA", {
      timeZone: "Asia/Kolkata",
    });
    if (d === istDate && c.volume > 0) return c.volume;
  }
  return null;
}

function buildVolumeIncrease(
  quotes: Map<string, EquityQuote>,
  dailyMap: Map<string, Candle[]>,
  istDate: string,
): VolumeIncreaseResponse {
  const rows: VolumeIncreaseRow[] = [];
  for (const meta of FO_STOCKS) {
    const daily = dailyMap.get(meta.symbol);
    if (!daily?.length) continue;
    const sma20 = avgVolume20d(daily, istDate);
    if (sma20 == null || !(sma20 > 0)) continue;
    const q = quotes.get(meta.symbol);
    const quoteVol = Number(q?.volume ?? 0);
    const candleVol = todayVolumeFromDaily(daily, istDate) ?? 0;
    const volume = quoteVol > 0 ? quoteVol : candleVol;
    if (!(volume > 0)) continue;
    const increasePct = ((volume - sma20) / sma20) * 100;
    if (!Number.isFinite(increasePct)) continue;
    rows.push({
      symbol: meta.symbol,
      name: meta.name,
      sector: meta.sector,
      volume,
      sma20,
      increasePct,
    });
  }
  rows.sort((a, b) => b.increasePct - a.increasePct);
  return {
    updatedAt: new Date().toISOString(),
    marketStatus: getMarketStatus(),
    universe: FO_STOCKS.length,
    scanned: rows.length,
    rows,
    source: "upstox",
  };
}

/**
 * Volume change speed: how fast volume is printing vs a typical full-day pace.
 * speedPct = (volume / (elapsed/375) / SMA20 − 1) × 100
 *
 * Windows:
 * - day: session volume so far (quote / daily bar) — existing behaviour
 * - 5 / 15 / 30: volume from last N minutes of 5m bars, same pace formula
 */
function buildVolumeChangeSpeed(
  quotes: Map<string, EquityQuote>,
  dailyMap: Map<string, Candle[]>,
  istDate: string,
  sessionMap: Map<string, Candle[]>,
): VolumeChangeSpeedResponse {
  const dayElapsed = sessionElapsedMinutes();
  const windows = emptyVolumeWindows();

  for (const meta of FO_STOCKS) {
    const daily = dailyMap.get(meta.symbol);
    if (!daily?.length) continue;
    const sma20 = avgVolume20d(daily, istDate);
    if (sma20 == null || !(sma20 > 0)) continue;

    const q = quotes.get(meta.symbol);
    const quoteVol = Number(q?.volume ?? 0);
    const candleVol = todayVolumeFromDaily(daily, istDate) ?? 0;
    const dayVolume = quoteVol > 0 ? quoteVol : candleVol;
    const dayRow = speedRowsForVolume(dayVolume, dayElapsed, sma20, meta);
    if (dayRow) windows.day.push(dayRow);

    const session = sessionMap.get(meta.symbol) ?? [];
    for (const [key, mins] of [
      ["5", 5],
      ["15", 15],
      ["30", 30],
    ] as const) {
      const slice = volumeInLastMinutes(session, mins, istDate);
      if (!slice) continue;
      const row = speedRowsForVolume(
        slice.volume,
        slice.elapsedMins,
        sma20,
        meta,
      );
      if (row) windows[key].push(row);
    }
  }

  for (const key of Object.keys(windows) as VolumeSpeedWindow[]) {
    windows[key].sort((a, b) => b.speedPct - a.speedPct);
  }

  return {
    updatedAt: new Date().toISOString(),
    marketStatus: getMarketStatus(),
    universe: FO_STOCKS.length,
    scanned: windows.day.length,
    rows: windows.day,
    windows,
    source: "upstox",
  };
}

function buildOiOptions(
  quotes: Map<string, EquityQuote>,
): OiOptionsStocksResponse {
  const rows: OiOptionsStockRow[] = [];
  for (const meta of FO_STOCKS) {
    const q = quotes.get(meta.symbol);
    if (!q) continue;
    const price = Number(q.last_price ?? 0);
    const volume = Number(q.volume ?? 0);
    if (!(price > 0)) continue;
    const changePct = equityChangePct(q);
    if (!Number.isFinite(changePct)) continue;
    rows.push({
      symbol: meta.symbol,
      name: meta.name,
      sector: meta.sector,
      price,
      volume,
      changePct,
    });
  }
  rows.sort(
    (a, b) =>
      Math.abs(b.changePct) - Math.abs(a.changePct) ||
      b.changePct - a.changePct,
  );
  return {
    updatedAt: new Date().toISOString(),
    marketStatus: getMarketStatus(),
    universe: FO_STOCKS.length,
    scanned: rows.length,
    rows,
    source: "upstox",
  };
}

/**
 * OI change speed from nearest-month futures OI vs session-open baseline.
 * speedPct = oiChangePct / (elapsed/375)
 */
function buildOiChangeSpeed(
  futures: Awaited<ReturnType<typeof loadNearestFutures>>,
  futQuotes: Map<string, UpstoxQuote>,
  openOiMap: Map<string, number>,
): OiChangeSpeedResponse {
  const elapsedMins = sessionElapsedMinutes();
  const frac = elapsedMins / NSE_SESSION_MINUTES;
  const rows: OiChangeSpeedRow[] = [];

  for (const meta of FO_STOCKS) {
    const contract = futures.get(meta.symbol);
    if (!contract) continue;
    const q = resolveQuoteForContract(futQuotes, contract);
    if (!q) continue;
    const oi = Number(q.oi ?? 0);
    const openOi = openOiMap.get(meta.symbol);
    if (!(oi > 0) || openOi == null || !(openOi > 0) || !(frac > 0)) continue;
    const oiChangePct = ((oi - openOi) / openOi) * 100;
    if (!Number.isFinite(oiChangePct)) continue;
    const speedPct = oiChangePct / frac;
    if (!Number.isFinite(speedPct)) continue;
    rows.push({
      symbol: meta.symbol,
      name: meta.name,
      sector: meta.sector,
      oi,
      openOi,
      oiChangePct,
      elapsedMins,
      speedPct,
    });
  }

  rows.sort((a, b) => b.speedPct - a.speedPct || b.oiChangePct - a.oiChangePct);
  return {
    updatedAt: new Date().toISOString(),
    marketStatus: getMarketStatus(),
    universe: FO_STOCKS.length,
    scanned: rows.length,
    rows,
    source: "upstox",
  };
}

function buildMovers(
  quotes: Map<string, EquityQuote>,
  side: "gainers" | "losers",
): FoGainersResponse {
  const rows: FoGainerRow[] = [];
  for (const meta of FO_STOCKS) {
    const q = quotes.get(meta.symbol);
    if (!q) continue;
    const price = Number(q.last_price ?? 0);
    if (!(price > 0)) continue;
    const changePct = equityChangePct(q);
    if (!Number.isFinite(changePct)) continue;
    if (side === "gainers" && !(changePct > 0)) continue;
    if (side === "losers" && !(changePct < 0)) continue;
    rows.push({
      symbol: meta.symbol,
      name: meta.name,
      sector: meta.sector,
      price,
      changePct,
    });
  }
  rows.sort((a, b) =>
    side === "gainers" ? b.changePct - a.changePct : a.changePct - b.changePct,
  );
  return {
    updatedAt: new Date().toISOString(),
    marketStatus: getMarketStatus(),
    universe: FO_STOCKS.length,
    scanned: rows.length,
    rows,
    source: "upstox",
  };
}

function priorDayBar(daily: Candle[], istDate: string): Candle | null {
  for (let i = daily.length - 1; i >= 0; i--) {
    const c = daily[i];
    const d = new Date(c.time * 1000).toLocaleDateString("en-CA", {
      timeZone: "Asia/Kolkata",
    });
    if (d !== istDate && c.high > 0 && c.low > 0 && c.close > 0) return c;
  }
  return null;
}

function cprWidthPct(high: number, low: number, close: number): number | null {
  if (!(high > 0 && low > 0 && close > 0) || high < low) return null;
  const pivot = (high + low + close) / 3;
  const bc = (high + low) / 2;
  const tc = 2 * pivot - bc;
  if (!(pivot > 0)) return null;
  return (Math.abs(tc - bc) / pivot) * 100;
}

function buildNarrowCpr(
  quotes: Map<string, EquityQuote>,
  dailyMap: Map<string, Candle[]>,
  istDate: string,
): NarrowCprResponse {
  const rows: NarrowCprRow[] = [];
  for (const meta of FO_STOCKS) {
    const daily = dailyMap.get(meta.symbol);
    if (!daily?.length) continue;
    const prior = priorDayBar(daily, istDate);
    if (!prior) continue;
    const widthPct = cprWidthPct(prior.high, prior.low, prior.close);
    if (widthPct == null || !Number.isFinite(widthPct)) continue;
    const q = quotes.get(meta.symbol);
    const price = Number(q?.last_price ?? 0);
    const volume = Number(q?.volume ?? 0);
    if (!(price > 0)) continue;
    const changePct = q ? equityChangePct(q) : 0;
    if (!Number.isFinite(changePct)) continue;
    rows.push({
      symbol: meta.symbol,
      name: meta.name,
      sector: meta.sector,
      price,
      volume,
      changePct,
      cprWidthPct: widthPct,
    });
  }
  rows.sort(
    (a, b) =>
      b.cprWidthPct - a.cprWidthPct ||
      Math.abs(b.changePct) - Math.abs(a.changePct),
  );
  return {
    updatedAt: new Date().toISOString(),
    marketStatus: getMarketStatus(),
    universe: FO_STOCKS.length,
    scanned: rows.length,
    rows,
    source: "upstox",
  };
}

function buildNear52(quotes: Map<string, EquityQuote>): Near52WeekHighResponse {
  const rows: Near52WeekHighRow[] = [];
  for (const meta of FO_STOCKS) {
    const q = quotes.get(meta.symbol);
    if (!q) continue;
    const maxHigh = Number(q.year_high ?? 0);
    const ltp = Number(q.last_price ?? 0);
    const volume = Number(q.volume ?? 0);
    if (!(maxHigh > 0) || !(ltp > 0)) continue;
    const pctHigh = ((ltp - maxHigh) / maxHigh) * 100;
    if (!Number.isFinite(pctHigh)) continue;
    const changePct = equityChangePct(q);
    if (!Number.isFinite(changePct)) continue;
    rows.push({
      symbol: meta.symbol,
      name: meta.name,
      sector: meta.sector,
      ltp,
      volume,
      pctHigh,
      maxHigh252: maxHigh,
      changePct,
    });
  }
  rows.sort((a, b) => b.pctHigh - a.pctHigh || b.changePct - a.changePct);
  return {
    updatedAt: new Date().toISOString(),
    marketStatus: getMarketStatus(),
    universe: FO_STOCKS.length,
    scanned: rows.length,
    rows,
    source: "upstox",
    ...(rows.length === 0
      ? {
          error:
            "No year_high on Upstox quotes. Try Refresh, or check token/API payload.",
        }
      : {}),
  };
}

function emptyBoard(msg: string): ChartinkBoardResponse {
  const base = emptyTokenError(msg);
  return {
    updatedAt: new Date().toISOString(),
    bullVsBear: {
      ...base,
      bull: 0,
      bear: 0,
      flat: 0,
      net: 0,
      bullPct: 50,
      source: "upstox",
    },
    volumeIncrease: { ...base, rows: [] },
    volumeChangeSpeed: {
      ...base,
      rows: [],
      windows: emptyVolumeWindows(),
    },
    oiOptionsStocks: { ...base, rows: [] },
    oiChangeSpeed: { ...base, rows: [] },
    foGainers: { ...base, rows: [] },
    foLosers: { ...base, rows: [] },
    narrowCpr: { ...base, rows: [] },
    near52WeekHigh: { ...base, rows: [] },
    error: msg,
  };
}

/**
 * Chartink cash dashboards from shared Upstox equity snapshot only.
 * OI change speed is a separate endpoint so futures OI never blocks these.
 */
export async function computeChartinkBoard(
  force = false,
  snapshot?: FoMarketSnapshot,
): Promise<ChartinkBoardResponse> {
  const now = Date.now();
  if (!force && !snapshot && boardCache && now - boardCache.at < BOARD_CACHE_MS) {
    return boardCache.data;
  }

  const tokenMissing = !process.env.UPSTOX_ACCESS_TOKEN?.trim();
  if (tokenMissing) {
    const data = emptyBoard(
      "UPSTOX_ACCESS_TOKEN missing. Add it to .env.local and restart the server.",
    );
    boardCache = { at: now, data };
    return data;
  }

  try {
    // Last/current trading session day — not calendar midnight "today",
    // so volume % / speed stay on the last session overnight / pre-open.
    const istDate = oiSessionDate();
    const snap = snapshot ?? (await loadFoMarketSnapshot(force));
    const { quotes, dailyMap, updatedAt } = snap;

    // 5m bars needed for 5/15/30 windows (day window still works off quotes alone).
    const sessionMap = await loadSessionBarsForVolumeSpeed(istDate, force);

    let volumeChangeSpeed = buildVolumeChangeSpeed(
      quotes,
      dailyMap,
      istDate,
      sessionMap,
    );

    // Cold serverless instance: keep last good 5/15/30 rows while 5m bars warm.
    const prevShort = boardCache?.data.volumeChangeSpeed;
    if (
      volumeChangeSpeed.windows["5"].length === 0 &&
      prevShort &&
      prevShort.windows["5"].length > 0
    ) {
      volumeChangeSpeed = {
        ...volumeChangeSpeed,
        windows: {
          ...volumeChangeSpeed.windows,
          "5": prevShort.windows["5"],
          "15": prevShort.windows["15"],
          "30": prevShort.windows["30"],
        },
      };
      scheduleSessionWarm(istDate);
    }

    const data: ChartinkBoardResponse = {
      updatedAt,
      bullVsBear: buildBullVsBear(quotes),
      volumeIncrease: buildVolumeIncrease(quotes, dailyMap, istDate),
      volumeChangeSpeed,
      oiOptionsStocks: buildOiOptions(quotes),
      // Filled by /api/chartink/oi-speed in parallel on the client.
      oiChangeSpeed: {
        updatedAt,
        marketStatus: getMarketStatus(),
        universe: FO_STOCKS.length,
        scanned: 0,
        rows: [],
        source: "upstox",
      },
      foGainers: buildMovers(quotes, "gainers"),
      foLosers: buildMovers(quotes, "losers"),
      narrowCpr: buildNarrowCpr(quotes, dailyMap, istDate),
      near52WeekHigh: buildNear52(quotes),
    };
    // Don't cache an empty short-window board while 5m bars are still missing.
    const shortReady = volumeChangeSpeed.windows["5"].length > 0;
    if (shortReady || sessionMap.size >= 80) {
      boardCache = { at: now, data };
    } else {
      // Keep prior boardCache for short-window reuse above; still kick a warm.
      scheduleSessionWarm(istDate);
    }
    return data;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Chartink board failed";
    const data = emptyBoard(msg);
    boardCache = { at: now, data };
    return data;
  }
}

let oiSpeedCache: { at: number; data: OiChangeSpeedResponse } | null = null;

/**
 * Futures OI change speed only — disk-first session-open baselines.
 * Kept off the main Chartink board so cash dashboards stay fast.
 */
export async function computeOiChangeSpeedBoard(
  force = false,
): Promise<OiChangeSpeedResponse> {
  const now = Date.now();
  if (!force && oiSpeedCache && now - oiSpeedCache.at < BOARD_CACHE_MS) {
    return oiSpeedCache.data;
  }

  if (!process.env.UPSTOX_ACCESS_TOKEN?.trim()) {
    const data: OiChangeSpeedResponse = {
      updatedAt: new Date().toISOString(),
      marketStatus: getMarketStatus(),
      universe: FO_STOCKS.length,
      scanned: 0,
      rows: [],
      source: "upstox",
      error:
        "UPSTOX_ACCESS_TOKEN missing. Add it to .env.local and restart the server.",
    };
    oiSpeedCache = { at: now, data };
    return data;
  }

  try {
    const futures = await loadNearestFutures(false);
    const contracts = [...futures.values()];
    const [futQuotes, openOiMap] = await Promise.all([
      contracts.length
        ? fetchFuturesQuotes(
            contracts.map((c) => c.instrumentKey),
            force,
          )
        : Promise.resolve(new Map<string, UpstoxQuote>()),
      contracts.length
        ? fetchSessionOpenOi(contracts, force, {
            // Warm today's baselines when disk is empty (new session day).
            // Keep batch modest so Chartink cash boards stay on the other API.
            maxFetch: force ? 80 : 50,
          })
        : Promise.resolve(new Map<string, number>()),
    ]);

    // Early session / missing 5m bar: seed open OI once from live quote.
    const ist = getIstClock();
    const mins = ist.hour * 60 + ist.minute;
    const earlySession = mins >= 9 * 60 + 15 && mins < 9 * 60 + 45;
    if (earlySession || openOiMap.size < 40) {
      for (const c of contracts) {
        if (openOiMap.has(c.symbol)) continue;
        const q = resolveQuoteForContract(futQuotes, c);
        const oi = Number(q?.oi ?? 0);
        if (!(oi > 0)) continue;
        seedSessionOpenOi(c.symbol, oi);
        openOiMap.set(c.symbol, oi);
      }
    }

    const data = buildOiChangeSpeed(futures, futQuotes, openOiMap);
    oiSpeedCache = { at: now, data };
    return data;
  } catch (e) {
    const data: OiChangeSpeedResponse = {
      updatedAt: new Date().toISOString(),
      marketStatus: getMarketStatus(),
      universe: FO_STOCKS.length,
      scanned: 0,
      rows: [],
      source: "upstox",
      error: e instanceof Error ? e.message : "OI change speed failed",
    };
    oiSpeedCache = { at: now, data };
    return data;
  }
}
