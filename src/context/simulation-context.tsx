// src/context/simulation-context.tsx
// Oyunun ortak durumu. Tüm ekranlar (play, finance, report) aynı veriyi buradan okur.
import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';

import { buildSimulationReport, runNextDay, startSimulation } from '@/services/api';
import type {
  MarketCondition,
  MarketMeta,
  NextDayResponse,
  ReportResponse,
  SimulationState,
  SimulationSummary,
  StartRequest,
} from '@/types/simulation';

/** Oyuncunun bir gün için verdiği kararlar (anahtar = ürün adı) */
export interface DayDecisions {
  price_changes: Record<string, number>; // yeni fiyat (TL, mutlak)
  stock_purchases: Record<string, number>; // alınacak adet
  ad_budgets: Record<string, number>; // reklam bütçesi (TL)
}

interface SimulationContextValue {
  state: SimulationState | null;
  summary: SimulationSummary | null;
  market: MarketCondition | null; // oynanacak günün krizi
  marketMeta: MarketMeta | null; // AI / FALLBACK bilgisi
  lastDay: NextDayResponse | null; // son oynanan günün sonucu
  report: ReportResponse | null;
  activeId: number | null; // SQLite'taki kayıt id'si
  loading: boolean;
  error: string | null;

  start: (req: StartRequest) => Promise<SimulationState | null>;
  playDay: (decisions: DayDecisions) => Promise<void>;
  loadReport: () => Promise<void>;
  restore: (id: number, state: SimulationState, report: ReportResponse | null) => void;
  setActiveId: (id: number | null) => void;
  reset: () => void;
}

const SimulationContext = createContext<SimulationContextValue | null>(null);

export function SimulationProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<SimulationState | null>(null);
  const [summary, setSummary] = useState<SimulationSummary | null>(null);
  const [market, setMarket] = useState<MarketCondition | null>(null);
  const [marketMeta, setMarketMeta] = useState<MarketMeta | null>(null);
  const [lastDay, setLastDay] = useState<NextDayResponse | null>(null);
  const [report, setReport] = useState<ReportResponse | null>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Ortak sarmalayıcı: yükleniyor durumunu ve hatayı tek yerde yönetir
  const run = useCallback(async (job: () => Promise<void>) => {
    setLoading(true);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Bilinmeyen hata');
    } finally {
      setLoading(false);
    }
  }, []);

  const start = useCallback(
    async (req: StartRequest) => {
      let created = null as SimulationState | null;
      await run(async () => {
        const res = await startSimulation(req);
        setState(res.state);
        setSummary(res.summary);
        setMarket(res.market_condition);
        setMarketMeta(res.market_meta);
        setLastDay(null);
        setReport(null);
        created = res.state;
      });
      return created;
    },
    [run],
  );

  const playDay = useCallback(
    (decisions: DayDecisions) =>
      run(async () => {
        if (!state) throw new Error('Önce bir oyun başlatın.');
        const res = await runNextDay({ state, ...decisions, allow_overdraft: false });
        setState(res.state);
        setSummary(res.summary);
        setLastDay(res);
        setMarket(res.next_market_condition);
        setMarketMeta(res.next_market_meta);
      }),
    [run, state],
  );

  const loadReport = useCallback(
    () =>
      run(async () => {
        if (!state) throw new Error('Önce bir oyun başlatın.');
        const res = await buildSimulationReport({ state });
        setReport(res);
      }),
    [run, state],
  );

  // Kayıtlı bir oyunu SQLite'tan geri yükleme
  const restore = useCallback(
    (id: number, saved: SimulationState, savedReport: ReportResponse | null) => {
      setState(saved);
      setSummary(null);
      setMarket(saved.current_market_condition);
      setMarketMeta(null);
      setLastDay(null);
      setReport(savedReport);
      setActiveId(id);
      setError(null);
    },
    [],
  );

  const reset = useCallback(() => {
    setState(null);
    setSummary(null);
    setMarket(null);
    setMarketMeta(null);
    setLastDay(null);
    setReport(null);
    setActiveId(null);
    setError(null);
  }, []);

  const value = useMemo(
    () => ({
      state, summary, market, marketMeta, lastDay, report, activeId, loading, error,
      start, playDay, loadReport, restore, setActiveId, reset,
    }),
    [state, summary, market, marketMeta, lastDay, report, activeId, loading, error,
     start, playDay, loadReport, restore, reset],
  );

  return <SimulationContext.Provider value={value}>{children}</SimulationContext.Provider>;
}

export function useSimulation(): SimulationContextValue {
  const ctx = useContext(SimulationContext);
  if (!ctx) throw new Error('useSimulation, SimulationProvider içinde kullanılmalı.');
  return ctx;
}