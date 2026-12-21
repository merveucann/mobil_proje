"""
api.py
======
StressCore Mobile — FastAPI Backend Servisi

Çalıştırma:
    python -m uvicorn api:app --host 0.0.0.0 --port 8000 --reload
"""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from dotenv import load_dotenv

# Ajan modülleri import edilmeden önce .env dosyasını yükle
load_dotenv()

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from agents.customer_agent import run as customer_run
from agents.financial_agent import (
    generate_ai_scorecard_with_meta,
    run_with_meta as financial_run_with_meta,
)
from agents.market_agent import MarketAgent
from agents.report_engine import generate_report
from core.game_state import (
    DEFAULT_PRODUCTS,
    MAX_STEPS,
    get_api_summary,
    init_state,
    process_action,
    step_forward,
)
from core.models import AIReport, FinancialSnapshot, MarketCondition, SimulationState

logging.basicConfig(level=logging.INFO, format="%(levelname)s | %(name)s | %(message)s")
logger = logging.getLogger(__name__)

app = FastAPI(
    title="StressCore Mobile API",
    description="E-ticaret kriz ve stres testi simülasyonu için FastAPI servisi.",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# İstek / Yanıt Şemaları
# ---------------------------------------------------------------------------

class ProductInput(BaseModel):
    name: str = Field(..., min_length=1)
    price: float = Field(..., gt=0)
    stock_count: int = Field(..., ge=0)
    cost_ratio: float = Field(default=0.60, ge=0.0, le=1.0)


class StartRequest(BaseModel):
    starting_budget: float = Field(default=100_000.0, gt=0)
    max_steps: int = Field(default=15, ge=1, le=MAX_STEPS)
    category: Optional[str] = None
    products: Optional[List[ProductInput]] = None
    llm_enabled: bool = True
    seed: Optional[int] = None


class StartResponse(BaseModel):
    state: SimulationState
    summary: Dict[str, Any]
    market_condition: MarketCondition
    market_meta: Dict[str, Any]


class NextDayRequest(BaseModel):
    state: SimulationState
    price_changes: Dict[str, float] = Field(default_factory=dict)
    stock_purchases: Dict[str, int] = Field(default_factory=dict)
    ad_budgets: Dict[str, float] = Field(default_factory=dict)
    allow_overdraft: bool = False
    llm_enabled: bool = True
    seed: Optional[int] = None


class NextDayResponse(BaseModel):
    state: SimulationState
    summary: Dict[str, Any]
    played_day: int
    market_condition_played: MarketCondition
    customer_result: Dict[str, Any]
    financial_snapshot: FinancialSnapshot
    financial_commentary: str
    financial_meta: Dict[str, Any]
    next_market_condition: Optional[MarketCondition] = None
    next_market_meta: Optional[Dict[str, Any]] = None


class ReportRequest(BaseModel):
    state: SimulationState
    llm_enabled: bool = True


class ReportResponse(BaseModel):
    state: SimulationState
    summary: Dict[str, Any]
    report: AIReport
    ai_scorecard: Dict[str, Any]


# ---------------------------------------------------------------------------
# Yardımcılar
# ---------------------------------------------------------------------------

def _avg_satisfaction(state: SimulationState) -> float:
    if not state.products:
        return 7.0
    return round(sum(p.satisfaction for p in state.products) / len(state.products), 2)


def _profit_trend(state: SimulationState) -> str:
    history = state.financial_history or []
    if len(history) >= 2:
        delta = history[-1].net_profit - history[-2].net_profit
        if delta > 0:
            return "artışta"
        if delta < 0:
            return "düşüşte"
        return "dengede"
    if len(history) == 1:
        return "pozitif" if history[0].net_profit >= 0 else "negatif"
    return "başlangıç"


def _resolve_category_products(
    category: Optional[str],
    starting_budget: float,
) -> Optional[List[Dict[str, Any]]]:
    """
    products verilmeden yalnızca category (ör. 'Soya Mum') gönderilirse
    varsayılan ürünlerden eşleşeni seçip bütçeye göre stok ölçekler.
    """
    if not category:
        return None
    target = category.strip().lower()
    scale = max(0.0, starting_budget / 100_000.0)
    for item in DEFAULT_PRODUCTS:
        if item["name"].strip().lower() == target:
            scaled_stock = max(10, int(round(item["stock_count"] * scale)))
            return [{**item, "stock_count": scaled_stock}]
    return None


def _generate_market_for_day(
    state: SimulationState,
    day_number: int,
    llm_enabled: bool,
    seed: Optional[int] = None,
) -> tuple[MarketCondition, Dict[str, Any]]:
    day_seed = (seed + day_number) if seed is not None else None
    market_agent = MarketAgent(seed=day_seed, llm_enabled=llm_enabled)
    previous_events = [m.event_name for m in state.market_history]
    available_products = [p.name for p in state.products]
    context = {
        "cash": state.current_cash,
        "avg_satisfaction": _avg_satisfaction(state),
        "net_profit_trend": _profit_trend(state),
        "category": state.category or "",
    }
    return market_agent.generate_with_meta(
        step=day_number,
        context=context,
        category=state.category,
        previous_events=previous_events,
        available_products=available_products,
    )


# ---------------------------------------------------------------------------
# Endpoint'ler
# ---------------------------------------------------------------------------

@app.get("/health")
def health_check() -> Dict[str, str]:
    return {"status": "ok", "service": "stresscore-mobile-api"}


@app.get("/defaults")
def get_defaults() -> Dict[str, Any]:
    return {"max_steps": MAX_STEPS, "products": DEFAULT_PRODUCTS}


@app.post("/simulation/start", response_model=StartResponse)
def start_simulation(req: StartRequest) -> StartResponse:
    try:
        if req.products:
            raw_products = [p.model_dump() for p in req.products]
        else:
            raw_products = _resolve_category_products(req.category, req.starting_budget)

        state = init_state(
            starting_budget=req.starting_budget,
            max_steps=req.max_steps,
            products=raw_products,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    reference_prices = {p.name: p.price for p in state.products}
    category = req.category or (state.products[0].name if state.products else None)
    state = state.model_copy(
        update={
            "category": category,
            "reference_prices": reference_prices,
        }
    )

    condition, market_meta = _generate_market_for_day(
        state=state,
        day_number=1,
        llm_enabled=req.llm_enabled,
        seed=req.seed,
    )
    state = state.model_copy(
        update={
            "current_market_condition": condition,
            "market_history": [condition],
        }
    )

    return StartResponse(
        state=state,
        summary=get_api_summary(state),
        market_condition=condition,
        market_meta=market_meta,
    )


@app.post("/simulation/next-day", response_model=NextDayResponse)
def next_day(req: NextDayRequest) -> NextDayResponse:
    state = req.state
    if state.is_game_over:
        raise HTTPException(status_code=400, detail="Simülasyon zaten sona erdi.")

    played_day = state.step + 1

    # İstemci güncel pazar koşulunu göndermediyse güvenle üret
    if state.current_market_condition is None:
        condition, _ = _generate_market_for_day(
            state=state,
            day_number=played_day,
            llm_enabled=req.llm_enabled,
            seed=req.seed,
        )
        state = state.model_copy(
            update={
                "current_market_condition": condition,
                "market_history": list(state.market_history) + [condition],
            }
        )
    played_condition = state.current_market_condition

    # 1. Oyuncu kararlarını uygula (fiyat, stok, reklam)
    try:
        state = process_action(
            state=state,
            price_changes=req.price_changes,
            stock_purchases=req.stock_purchases,
            ad_budgets=req.ad_budgets,
            allow_overdraft=req.allow_overdraft,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # 2. Müşteri Ajanı (kural motoru + LLM/fallback yorum)
    ref_prices = state.reference_prices or {p.name: p.price for p in state.products}
    state, customer_result = customer_run(
        state=state,
        reference_prices=ref_prices,
        llm_enabled=req.llm_enabled,
    )

    # 3. Finansal Ajan (burn rate, iflas riski, tur yorumu)
    state, fin_meta_full = financial_run_with_meta(
        state=state,
        llm_enabled=req.llm_enabled,
    )
    financial_snapshot: FinancialSnapshot = fin_meta_full["snapshot"]
    financial_commentary: str = fin_meta_full["commentary"]
    financial_meta = {
        "engine": fin_meta_full["engine"],
        "fallback_reason": fin_meta_full["fallback_reason"],
    }

    # 4. Turu ilerlet ve oyun sonunu kontrol et
    state = step_forward(state)

    # 5. Oyun sürüyorsa bir sonraki günün pazar koşulunu hazırla
    next_condition: Optional[MarketCondition] = None
    next_market_meta: Optional[Dict[str, Any]] = None
    if not state.is_game_over:
        next_condition, next_market_meta = _generate_market_for_day(
            state=state,
            day_number=state.step + 1,
            llm_enabled=req.llm_enabled,
            seed=req.seed,
        )
        state = state.model_copy(
            update={
                "current_market_condition": next_condition,
                "market_history": list(state.market_history) + [next_condition],
            }
        )

    return NextDayResponse(
        state=state,
        summary=get_api_summary(state),
        played_day=played_day,
        market_condition_played=played_condition,
        customer_result=customer_result,
        financial_snapshot=financial_snapshot,
        financial_commentary=financial_commentary,
        financial_meta=financial_meta,
        next_market_condition=next_condition,
        next_market_meta=next_market_meta,
    )


@app.post("/simulation/report", response_model=ReportResponse)
def build_report(req: ReportRequest) -> ReportResponse:
    state = req.state
    report = generate_report(state)
    ai_scorecard = generate_ai_scorecard_with_meta(
        state=state,
        history_df=None,
        llm_enabled=req.llm_enabled,
    )
    updated_state = state.model_copy(update={"ai_report": report})

    return ReportResponse(
        state=updated_state,
        summary=get_api_summary(updated_state),
        report=report,
        ai_scorecard=ai_scorecard,
    )