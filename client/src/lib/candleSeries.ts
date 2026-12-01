import type { CandleInterval, CandleRecord, CandleSourceKind } from '../types.ts';

export const INTERVAL_SECONDS: Record<CandleInterval, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
};

export interface TaggedCandleSet {
  pairId: string;
  interval: CandleInterval;
  dataSource: CandleSourceKind;
  candles: CandleRecord[];
}

export interface TaggedLiveCandle {
  pairId: string;
  interval: CandleInterval;
  candle: CandleRecord;
}

export function isAlignedToInterval(timeSec: number, interval: CandleInterval): boolean {
  const step = INTERVAL_SECONDS[interval];
  return Number.isFinite(timeSec) && timeSec > 0 && timeSec % step === 0;
}

/**
 * Reconciles an incoming historical candle snapshot against the currently rendered
 * series state. Never mixes candles across different pairs or intervals, clears the
 * state when loading (null or mismatched tag), and preserves newer aligned live bars
 * only when the existing series has the exact same (pairId, interval) tag.
 */
export function reconcileCandleHistory(
  current: TaggedCandleSet | null,
  incoming: TaggedCandleSet | null,
  activePairId: string,
  activeInterval: CandleInterval
): TaggedCandleSet | null {
  if (!incoming) return null;
  if (incoming.pairId !== activePairId || incoming.interval !== activeInterval) {
    return null;
  }

  const mergedMap = new Map<number, CandleRecord>();
  for (const c of incoming.candles) {
    if (isAlignedToInterval(c.time, activeInterval)) {
      mergedMap.set(c.time, { ...c });
    }
  }

  const incomingSorted = [...mergedMap.values()].sort((a, b) => a.time - b.time);
  const lastIncomingTime = incomingSorted.length > 0 ? incomingSorted[incomingSorted.length - 1].time : -1;

  if (
    current &&
    current.pairId === activePairId &&
    current.interval === activeInterval &&
    current.candles.length > 0
  ) {
    for (const bar of current.candles) {
      if (bar.time >= lastIncomingTime && isAlignedToInterval(bar.time, activeInterval)) {
        mergedMap.set(bar.time, { ...bar });
      }
    }
  }

  const candles = [...mergedMap.values()].sort((a, b) => a.time - b.time);
  return {
    pairId: activePairId,
    interval: activeInterval,
    dataSource: incoming.dataSource,
    candles,
  };
}

/**
 * Applies a tagged live candle tick to the currently active tagged series.
 * Strictly refuses any bar whose pairId or interval does not match the active series
 * or whose timestamp is misaligned or older than the latest bar.
 */
export function applyTaggedLiveCandle(
  current: TaggedCandleSet | null,
  live: TaggedLiveCandle | null,
  activePairId: string,
  activeInterval: CandleInterval,
  maxBars = 400
): { next: TaggedCandleSet | null; applied: CandleRecord | null } {
  if (!current || !live) {
    return { next: current, applied: null };
  }
  if (current.pairId !== activePairId || current.interval !== activeInterval) {
    return { next: current, applied: null };
  }
  if (live.pairId !== activePairId || live.interval !== activeInterval) {
    return { next: current, applied: null };
  }
  if (!isAlignedToInterval(live.candle.time, activeInterval)) {
    return { next: current, applied: null };
  }

  const bars = current.candles.map((c) => ({ ...c }));
  const last = bars[bars.length - 1];
  if (last && live.candle.time < last.time) {
    return { next: current, applied: null };
  }

  const clonedBar: CandleRecord = { ...live.candle };
  if (last && clonedBar.time === last.time) {
    bars[bars.length - 1] = clonedBar;
  } else {
    bars.push(clonedBar);
    if (bars.length > maxBars) bars.shift();
  }

  return {
    next: {
      ...current,
      candles: bars,
    },
    applied: clonedBar,
  };
}
