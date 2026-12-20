export interface ProductInput {
  name: string;
  price: number;
  stock_count: number;
  cost_ratio: number;
}

export interface ProductState extends ProductInput {
  ad_budget: number;
  units_sold: number;
  satisfaction: number;
  revenue: number;
}

export interface MarketCondition {
  event_name: string;
  description: string;
  risk_score: number;
  impact_multiplier: number;
  affected_products: string[];
  is_crisis: boolean;
}

export interface MarketMeta {
  engine: 'AI' | 'FALLBACK' | string;
  fallback_reason: string | null;
  cost_note: string | null;
  is_crisis: boolean;
}

export interface FinancialSnapshot {
  step?: number;
  cash?: number;
  revenue?: number;
  costs?: number;
  net_profit?: number;
  burn_rate?: number;
  risk_level?: string;
  [key: string]: unknown;
}

export interface AIReport {
  final_score?: number;
  profit_loss?: number;
  survival_days?: number;
  feedback?: string;
  strengths?: string[];
  weaknesses?: string[];
  grade?: string;
  archetype?: string;
  badges?: string[];
  metrics?: Record<string, unknown>;
  storyline?: Record<string, unknown>[];
  decisions?: Record<string, unknown>[];
  generated_at?: string;
  summary?: string;
  [key: string]: unknown;
}

export interface AIScorecard {
  report_markdown?: string;
  grade?: string;
  archetype?: string;
  cash_change_pct?: number;
  bankrupt?: boolean;
  total_days?: number;
  engine?: 'AI' | 'FALLBACK' | string;
  fallback_reason?: string | null;
  [key: string]: unknown;
}

export interface SimulationSummary {
  step: number;
  max_steps: number;
  days_remaining: number;
  status: string;
  current_cash: number;
  total_budget: number;
  cumulative_revenue: number;
  cumulative_costs: number;
  net_profit: number;
  is_game_over: boolean;
  bankruptcy: boolean;
  win: boolean;
}

export interface SimulationState {
  category: string | null;
  reference_prices: Record<string, number>;
  step: number;
  max_steps: number;
  total_budget: number;
  current_cash: number;
  cumulative_revenue: number;
  cumulative_costs: number;
  products: ProductState[];
  current_market_condition: MarketCondition | null;
  market_history: MarketCondition[];
  financial_history: FinancialSnapshot[];
  turn_marketing_cost: number;
  turn_inventory_cost: number;
  is_game_over: boolean;
  bankruptcy: boolean;
  win: boolean;
  generated_at: string;
  ai_report: AIReport | null;
  event_log: string[];
  net_profit: number;
  days_remaining: number;
}

export interface HealthResponse {
  status: string;
  service: string;
}

export interface DefaultsResponse {
  max_steps: number;
  products: ProductInput[];
}

export interface StartRequest {
  starting_budget: number;
  max_steps: number;
  category?: string | null;
  products?: ProductInput[] | null;
  llm_enabled?: boolean;
  seed?: number | null;
}

export interface StartResponse {
  state: SimulationState;
  summary: SimulationSummary;
  market_condition: MarketCondition;
  market_meta: MarketMeta;
}

export interface NextDayRequest {
  state: SimulationState;
  price_changes: Record<string, number>;
  stock_purchases: Record<string, number>;
  ad_budgets: Record<string, number>;
  allow_overdraft?: boolean;
  llm_enabled?: boolean;
  seed?: number | null;
}

export interface NextDayResponse {
  state: SimulationState;
  summary: SimulationSummary;
  played_day: number;
  market_condition_played: MarketCondition;
  customer_result: Record<string, unknown>;
  financial_snapshot: FinancialSnapshot;
  financial_commentary: string;
  financial_meta: {
    engine: string;
    fallback_reason: string | null;
  };
  next_market_condition: MarketCondition | null;
  next_market_meta: MarketMeta | null;
}

export interface ReportRequest {
  state: SimulationState;
  llm_enabled?: boolean;
}

export interface ReportResponse {
  state: SimulationState;
  summary: SimulationSummary;
  report: AIReport;
  ai_scorecard: AIScorecard;
}

export type SavedSimulationStatus = 'DEVAM' | 'KAZANDI' | 'IFLAS' | 'BITTI';

export interface SavedSimulation {
  id: number;
  title: string;
  category: string;
  note: string;
  status: SavedSimulationStatus;
  current_day: number;
  max_steps: number;
  starting_budget: number;
  current_cash: number;
  net_profit: number;
  final_score: number | null;
  grade: string | null;
  state: SimulationState;
  report: ReportResponse | null;
  created_at: string;
  updated_at: string;
}