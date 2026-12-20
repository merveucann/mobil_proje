"""
core/game_state.py
==================
Stratejik Risk Simülasyonu — Simülasyon Motoru (FastAPI Uyumlu)

Streamlit bağımlılığı yoktur; oyun döngüsünü durumsuz (stateless) fonksiyonlarla yönetir:
- init_state       → Başlangıç durumunu oluşturur
- process_action   → Oyuncu kararını doğrular, uygular ve maliyetleri hesaplar
- step_forward     → Simülasyonu bir tur ilerletir ve oyun sonunu kontrol eder
- get_summary_dict → Geriye dönük uyumlu Türkçe özet sözlük
- get_api_summary  → FastAPI/Android için sabit anahtarlı JSON özet
"""

from __future__ import annotations

import math
import os
import sys
from typing import Any, Dict, List, Optional, Sequence, Union

# Dosya doğrudan "python core/game_state.py" ile çalıştırılırsa kök dizini ekle
if __package__ in (None, ""):
    sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from core.models import ProductState, SimulationState

# ---------------------------------------------------------------------------
# Sabitler (Orijinal Değerler Korundu)
# ---------------------------------------------------------------------------

DEFAULT_PRODUCTS: List[Dict[str, Any]] = [
    {"name": "Soya Mum",            "price": 300.0, "stock_count": 60, "cost_ratio": 0.55},
    {"name": "Hediye Sabun Seti",   "price": 250.0, "stock_count": 80, "cost_ratio": 0.50},
    {"name": "Oda Kokusu Difüzörü", "price": 400.0, "stock_count": 40, "cost_ratio": 0.62},
]

BANKRUPTCY_THRESHOLD: float = 0.0
WIN_TARGET_MULTIPLIER: float = 3.0  
MAX_STEPS: int = 30




# ---------------------------------------------------------------------------
# Doğrulama Yardımcıları
# ---------------------------------------------------------------------------

def _validate_positive_float(value: Any, field_name: str) -> float:
    num = float(value)
    if not math.isfinite(num) or num <= 0:
        raise ValueError(f"{field_name} sıfırdan büyük geçerli bir sayı olmalıdır.")
    return round(num, 2)


def _validate_non_negative_float(value: Any, field_name: str) -> float:
    num = float(value)
    if not math.isfinite(num) or num < 0:
        raise ValueError(f"{field_name} negatif olmayan geçerli bir sayı olmalıdır.")
    return round(num, 2)


def _validate_non_negative_int(value: Any, field_name: str) -> int:
    if isinstance(value, bool):
        raise ValueError(f"{field_name} geçerli bir tam sayı olmalıdır.")
    if isinstance(value, float) and (not math.isfinite(value) or not value.is_integer()):
        raise ValueError(f"{field_name} tam sayı olmalıdır.")
    qty = int(value)
    if qty < 0:
        raise ValueError(f"{field_name} negatif olamaz.")
    return qty


# ---------------------------------------------------------------------------
# INIT_STATE — Başlangıç Durumu Oluşturucu
# ---------------------------------------------------------------------------

def init_state(
    starting_budget: float = 100_000.0,
    max_steps: int = MAX_STEPS,
    products: Optional[Sequence[Union[Dict[str, Any], ProductState]]] = None,
) -> SimulationState:
    """
    Yeni bir simülasyon başlatır ve başlangıç durumunu döndürür.

    Args:
        starting_budget: Başlangıç nakit miktarı (TL, > 0).
        max_steps:       Toplam tur/gün sayısı (>= 1).
        products:        Özel ürün listesi (dict veya ProductState); None/boş ise varsayılanlar kullanılır.
    """
    budget = _validate_positive_float(starting_budget, "starting_budget")
    if isinstance(max_steps, bool) or int(max_steps) < 1:
        raise ValueError("max_steps en az 1 olmalıdır.")
    steps = int(max_steps)

    if products:
        raw_list = list(products)
    else:
        scale = max(0.0, budget / 100_000.0)
        raw_list = [
            {**p, "stock_count": int(round(p["stock_count"] * scale))}
            for p in DEFAULT_PRODUCTS
        ]

    parsed_products: List[ProductState] = [
        p.model_copy(deep=True) if isinstance(p, ProductState) else ProductState(**p)
        for p in raw_list
    ]
    
    state = SimulationState(
        step=0,
        max_steps=steps,
        total_budget=budget,
        current_cash=budget,
        cumulative_revenue=0.0,
        cumulative_costs=0.0,
        products=parsed_products,
        is_game_over=False,
        bankruptcy=False,
        win=False,
        ai_report=None,
        event_log=[],
    )
    state.log_event("🚀 Simülasyon başlatıldı. İyi şanslar!")
    return state


# ---------------------------------------------------------------------------
# PROCESS_ACTION — Oyuncu Kararını Uygula
# ---------------------------------------------------------------------------

def process_action(
    state: SimulationState,
    price_changes: Optional[Dict[str, float]] = None,
    stock_purchases: Optional[Dict[str, int]] = None,
    ad_budgets: Optional[Dict[str, float]] = None,
    allow_overdraft: bool = True,
) -> SimulationState:
    """
    Oyuncunun bu tur için verdiği kararları (fiyat, stok, reklam) uygular.

    Not: Aynı turda hem fiyat değişikliği hem stok alımı verilirse, stok birim
    maliyeti mevcut (eski) satış fiyatı * cost_ratio üzerinden hesaplanır.

    Args:
        state:           Mevcut simülasyon durumu.
        price_changes:   {ürün_adı: yeni_fiyat} — fiyat güncellemeleri (> 0).
        stock_purchases: {ürün_adı: adet} — stok alımları (>= 0).
        ad_budgets:      {ürün_adı: bütçe_TL} — reklam harcamaları (>= 0).
        allow_overdraft: False ise kasa yetersiz olduğunda ValueError fırlatır.
    """
    if state.is_game_over:
        raise ValueError("Oyun sona erdiği için yeni işlem yapılamaz.")

    price_changes = price_changes or {}
    stock_purchases = stock_purchases or {}
    ad_budgets = ad_budgets or {}

    updated_products: List[ProductState] = []
    total_cost = 0.0
    action_log: List[str] = []
    turn_marketing_delta = 0.0
    turn_inventory_delta = 0.0

    for product in state.products:
        updates: Dict[str, Any] = {}

        # 1. Fiyat değişikliği
        if product.name in price_changes:
            new_price = _validate_positive_float(
                price_changes[product.name], f"{product.name} fiyatı"
            )
            updates["price"] = new_price
            action_log.append(f"💰 {product.name} fiyatı {new_price:,.0f} TL olarak güncellendi")

        # 2. Stok alımı (birim maliyet = mevcut fiyat * cost_ratio)
        if product.name in stock_purchases:
            qty = _validate_non_negative_int(
                stock_purchases[product.name], f"{product.name} stok adedi"
            )
            if qty > 0:
                unit_cost = product.price * product.cost_ratio
                cost = round(qty * unit_cost, 2)
                total_cost = round(total_cost + cost, 2)
                turn_inventory_delta = round(turn_inventory_delta + cost, 2)
                updates["stock_count"] = product.stock_count + qty
                action_log.append(
                    f"📦 {product.name}: +{qty} adet stok alındı | Maliyet: {cost:,.0f} TL"
                )

        # 3. Reklam bütçesi
        if product.name in ad_budgets:
            budget = _validate_non_negative_float(
                ad_budgets[product.name], f"{product.name} reklam bütçesi"
            )
            updates["ad_budget"] = budget
            if budget > 0:
                total_cost = round(total_cost + budget, 2)
                turn_marketing_delta = round(turn_marketing_delta + budget, 2)
                action_log.append(f"📣 {product.name}: {budget:,.0f} TL reklam bütçesi atandı")

        updated_products.append(
            product.model_copy(update=updates) if updates else product
        )

    new_cash = round(state.current_cash - total_cost, 2)
    if not allow_overdraft and new_cash < BANKRUPTCY_THRESHOLD:
        raise ValueError(
            f"Yetersiz kasa bakiyesi. Gerekli tutar: {total_cost:,.2f} TL, "
            f"mevcut kasa: {state.current_cash:,.2f} TL."
        )

    new_state = state.model_copy(
        update={
            "products": updated_products,
            "current_cash": new_cash,
            "cumulative_costs": round(state.cumulative_costs + total_cost, 2),
            "turn_marketing_cost": round(state.turn_marketing_cost + turn_marketing_delta, 2),
            "turn_inventory_cost": round(state.turn_inventory_cost + turn_inventory_delta, 2),
            "event_log": list(state.event_log),
        }
    )

    for log in action_log:
        new_state.log_event(log)

    if total_cost > 0:
        new_state.log_event(
            f"💸 Toplam hamle maliyeti: {total_cost:,.0f} TL | Kasa: {new_cash:,.0f} TL"
        )

    return new_state


# ---------------------------------------------------------------------------
# STEP_FORWARD — Turu İlerlet ve Oyun Sonu Kontrolü
# ---------------------------------------------------------------------------

def step_forward(state: SimulationState) -> SimulationState:
    """
    Simülasyonu bir tur ilerletir (T → T+1) ve oyun sonu koşullarını kontrol eder.

    Oyun sonu koşulları:
    - İflas : current_cash <= 0
    - Zafer : current_cash >= total_budget * WIN_TARGET_MULTIPLIER (oyun devam eder)
    - Süre  : step >= max_steps
    """
    if state.is_game_over:
        return state

    new_step = state.step + 1
    updated_products = [
        p.model_copy(update={"units_sold": 0, "ad_budget": 0.0})
        for p in state.products
    ]
    updates: Dict[str, Any] = {
        "step": new_step,
        "turn_marketing_cost": 0.0,
        "turn_inventory_cost": 0.0,
        "products": updated_products,
        "event_log": list(state.event_log),
    }

    # — İflas kontrolü —
    if state.current_cash <= BANKRUPTCY_THRESHOLD:
        updates.update({"current_cash": 0.0, "is_game_over": True, "bankruptcy": True})
        new_state = state.model_copy(update=updates)
        new_state.log_event("💀 İFLAS! Nakit tükendi. Simülasyon sona erdi.")
        return new_state

    extra_logs: List[str] = []

    # — Zafer kontrolü (oyunu durdurmaz; süre bitimine de bakılmaya devam edilir) —
    win_target = state.total_budget * WIN_TARGET_MULTIPLIER
    if state.current_cash >= win_target and not state.win:
        updates["win"] = True
        extra_logs.append(
            f"🏆 BÜYÜK BAŞARI! Hedef nakit ({win_target:,.0f} TL) aşıldı! "
            f"Mevcut kasa: {state.current_cash:,.0f} TL."
        )

    # — Süre doldu kontrolü —
    if new_step >= state.max_steps:
        updates["is_game_over"] = True
        new_state = state.model_copy(update=updates)
        for msg in extra_logs:
            new_state.log_event(msg)
        new_state.log_event(
            f"⏰ Simülasyon süresi doldu ({state.max_steps} gün). "
            f"Final kasa: {state.current_cash:,.0f} TL"
        )
        return new_state

    # — Normal tur geçişi —
    new_state = state.model_copy(update=updates)
    for msg in extra_logs:
        new_state.log_event(msg)
    new_state.log_event(
        f"⏩ Gün {new_step}/{state.max_steps} | "
        f"Kasa: {state.current_cash:,.0f} TL | "
        f"Net K/Z: {state.net_profit:+,.0f} TL"
    )
    return new_state


# ---------------------------------------------------------------------------
# Yardımcı Özet Fonksiyonları
# ---------------------------------------------------------------------------

def get_summary_dict(state: SimulationState) -> Dict[str, Any]:
    """Geriye dönük uyumlu Türkçe özet sözlük."""
    return {
        "Gün": state.step,
        "Kasa (TL)": round(max(state.current_cash, 0.0), 2),
        "Toplam Gelir (TL)": round(state.cumulative_revenue, 2),
        "Toplam Gider (TL)": round(state.cumulative_costs, 2),
        "Net K/Z (TL)": round(state.net_profit, 2),
        "Kalan Gün": state.days_remaining,
        "Oyun Bitti": state.is_game_over,
        "İflas": state.bankruptcy,
        "Zafer": state.win,
    }


def get_api_summary(state: SimulationState) -> Dict[str, Any]:
    """FastAPI ve Android istemcisi için sabit anahtarlı JSON özet."""
    status = "IFLAS" if state.bankruptcy else "BITTI" if state.is_game_over else "DEVAM"
    return {
        "step": state.step,
        "max_steps": state.max_steps,
        "days_remaining": state.days_remaining,
        "status": status,
        "current_cash": round(max(state.current_cash, 0.0), 2),
        "total_budget": round(state.total_budget, 2),
        "cumulative_revenue": round(state.cumulative_revenue, 2),
        "cumulative_costs": round(state.cumulative_costs, 2),
        "net_profit": round(state.net_profit, 2),
        "is_game_over": state.is_game_over,
        "bankruptcy": state.bankruptcy,
        "win": state.win,
    }


# ---------------------------------------------------------------------------
# Terminal Testi
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    if sys.stdout.encoding and sys.stdout.encoding.lower() != "utf-8":
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    print("\n>>> GameState Terminal Testi Başlatılıyor...\n")

    test_state = init_state()
    print(f"[INIT] Başlangıç Kasası: {test_state.current_cash:,.0f} TL")
    for prod in test_state.products:
        print(f"   - {prod.name}: {prod.stock_count} adet | Fiyat: {prod.price} TL")

    print("\n[ACTION] 50 adet Seramik ve Porselen Atölyesi stok alınıyor...")
    test_state = process_action(
        test_state,
        stock_purchases={"Seramik ve Porselen Atölyesi": 50},
        allow_overdraft=False,
    )
    print(f"   - Yeni Seramik Stoku: {test_state.products[0].stock_count}")
    print(f"   - Güncel Kasa: {test_state.current_cash:,.0f} TL")

    print("\n[STEP] Tur ilerletiliyor...")
    test_state = step_forward(test_state)
    print(f"   - Mevcut Gün: {test_state.step}/{test_state.max_steps}")
    print(f"   - API Özeti: {get_api_summary(test_state)}")

    print("\n[OK] GameState modülü hatasız çalışıyor.\n")
    
    
    print("\n[ACTION] 50 adet Soya Mum stok alınıyor...")
    test_state = process_action(
        test_state,
        stock_purchases={"Soya Mum": 50},
        allow_overdraft=False,
    )
    print(f"   - Yeni Soya Mum Stoku: {test_state.products[0].stock_count}")