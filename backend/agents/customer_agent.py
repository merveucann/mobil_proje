"""
agents/customer_agent.py
========================
Stratejik Risk Simülasyonu — Müşteri / Talep Davranış Motoru (FastAPI & LLM Uyumlu)

İki katmanlı mimari:
1. Kural motoru: Deterministik talep hesabı (hızlı, her zaman çalışır)
2. LLM katmanı: Kural motorunun sayısal çıktısını yorumlar ve şu üç şeyi ekler:
   - Zengin müşteri geri bildirimi (segment sesinden anlatı)
   - Memnuniyet skoru yorumu (neden yüksek/düşük)
   - Stratejik uyarı (kullanıcıya karar ipucu)

LLM, sayısal satış hesaplarını (units_sold, revenue) DEĞİŞTİRMEZ — sadece zenginleştirir.
Groq API yanıt vermezse kural tabanlı dinamik fallback devreye girer.

Kullanım:
    from agents.customer_agent import run as customer_run
    state, enrichment = customer_run(state, reference_prices={...})
"""

from __future__ import annotations

import json
import logging
import math
import os
import random
import sys
import time
from typing import Dict, List, Optional, Tuple

from groq import Groq

# Dosya doğrudan "python agents/customer_agent.py" ile çalıştırılırsa kök dizini ekle
if __package__ in (None, ""):
    sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from core.models import MarketCondition, ProductState, SimulationState

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Sabitler
# ---------------------------------------------------------------------------

PRICE_SENSITIVITY_THRESHOLD: float = 0.15
DAILY_BASE_DEMAND: Dict[str, int] = {
    "Soya Mum": 12,
    "Hediye Sabun Seti": 16,
    "Oda Kokusu Difüzörü": 8,
}
DEFAULT_BASE_DEMAND: int = 10
AD_BOOST_FACTOR: float = 0.08
MIN_DEMAND_MULTIPLIER: float = 0.05
MAX_DEMAND_MULTIPLIER: float = 2.50

LLM_MODEL: str = os.getenv("GROQ_MODEL", "openai/gpt-oss-20b")
LLM_MAX_TOKENS: int = 1200
LLM_TIMEOUT_SECONDS: float = 20.0
LLM_MAX_ATTEMPTS: int = 2
LLM_RETRY_DELAY_SECONDS: float = 0.8


# ---------------------------------------------------------------------------
# Kural Motoru — Sayısal Hesaplar (Orijinal Formüller Korundu)
# ---------------------------------------------------------------------------

def price_sensitivity(
    current_price: float,
    reference_price: float,
    sensitivity_factor: float = 1.0,
) -> float:
    if reference_price <= 0:
        return 1.0
    change_ratio = (current_price - reference_price) / reference_price
    if change_ratio > PRICE_SENSITIVITY_THRESHOLD:
        excess = change_ratio - PRICE_SENSITIVITY_THRESHOLD
        penalty = 1.0 - (excess * sensitivity_factor * 2.5)
        return max(MIN_DEMAND_MULTIPLIER, penalty)
    if change_ratio < 0:
        boost = 1.0 + abs(change_ratio) * 0.8
        return min(MAX_DEMAND_MULTIPLIER, boost)
    return 1.0


def calculate_demand(
    product: ProductState,
    market_condition: MarketCondition,
    reference_prices: Dict[str, float],
) -> Tuple[int, float, Dict]:
    """
    Kural tabanlı talep hesabı.
    Returns: (units_sold, revenue, calculation_context)
    """
    if product.stock_count == 0:
        return 0, 0.0, {"reason": "stok_yok", "product": product.name}

    base_demand = DAILY_BASE_DEMAND.get(product.name, DEFAULT_BASE_DEMAND)

    is_affected = (
        not market_condition.affected_products
        or product.name in market_condition.affected_products
    )
    market_mult = market_condition.impact_multiplier if is_affected else 1.0

    ref_price = reference_prices.get(product.name, product.price)
    price_mult = price_sensitivity(product.price, ref_price)

    ad_boost = min(0.40, (product.ad_budget / 1_000.0) * AD_BOOST_FACTOR)
    ad_mult = 1.0 + ad_boost

    noise = random.uniform(0.90, 1.10)
    combined = max(
        MIN_DEMAND_MULTIPLIER,
        min(MAX_DEMAND_MULTIPLIER, market_mult * price_mult * ad_mult * noise),
    )

    units_sold = max(0, min(int(base_demand * combined), product.stock_count))
    revenue = round(units_sold * product.price, 2)

    ctx = {
        "product": product.name,
        "current_price": product.price,
        "reference_price": ref_price,
        "price_change_pct": round((product.price - ref_price) / max(ref_price, 1) * 100, 1),
        "base_demand": round(base_demand, 1),
        "market_mult": round(market_mult, 3),
        "price_mult": round(price_mult, 3),
        "ad_mult": round(ad_mult, 3),
        "combined_mult": round(combined, 3),
        "units_sold": units_sold,
        "stock_remaining": product.stock_count - units_sold,
        "revenue_TL": revenue,
        "ad_budget_TL": product.ad_budget,
    }
    return units_sold, revenue, ctx


def purchase_decision(
    product: ProductState,
    market_condition: MarketCondition,
    budget_pressure: float = 0.0,
) -> bool:
    if product.stock_count == 0:
        return False
    crisis_resistance = 1.0 - (market_condition.risk_score / 10.0) * 0.6
    budget_factor = 1.0 - budget_pressure * 0.3
    purchase_prob = max(0.05, min(0.95, crisis_resistance * budget_factor))
    return random.random() < purchase_prob


# ---------------------------------------------------------------------------
# LLM Prompt Fabrikası
# ---------------------------------------------------------------------------

def _build_customer_prompt(
    sales_results: List[Dict],
    market_condition: MarketCondition,
    step: int,
    state_context: Dict,
) -> str:
    """Kural motorunun sayısal çıktısını LLM'e göndererek zengin yorumlama alır."""
    sales_text = json.dumps(sales_results, ensure_ascii=False, indent=2)

    return f"""Sen bir B2B e-ticaret simülasyonunun Müşteri Davranış Analisti'sin.
Aşağıdaki satış verileri kural motoru tarafından hesaplandı. Senin görevin bu
sayısal gerçeklere dayanarak 3 şey üretmek:

1. customer_feedback  : Müşteri segmentinin bu günkü deneyimini yansıtan 1-2 cümle Türkçe yorum
2. satisfaction_score : 1.0-10.0 arası float (sayısal verilere dayanarak hesapla)
3. strategic_warning  : Verilerden çıkan 1 cümle gözlemsel Türkçe stratejik uyarı

## Günün Pazar Koşulu
- Olay          : {market_condition.event_name}
- Açıklama      : {market_condition.description[:150]}
- Risk Skoru    : {market_condition.risk_score:.1f} / 10
- Kriz mi       : {market_condition.is_crisis}
- Talep Çarpanı : x{market_condition.impact_multiplier:.3f}

## Hesaplanan Satış Sonuçları (DEĞİŞTİRME — sadece yorumla)
{sales_text}

## Simülasyon Bağlamı
- Gün                   : {step}
- Kasa Bakiyesi         : {state_context.get('cash', 0):,.0f} TL
- Geçmiş Ort. Memnuniyet: {state_context.get('prev_avg_satisfaction', 7.0):.1f}

## Yorum Kuralları
- Memnuniyet hesapla: Fiyat artışı → düşür | Stok tükenmesi → düşür | Kriz → düşür | Reklam → hafif artır
- customer_feedback müşteri ağzından, doğal Türkçe olsun
- strategic_warning emir vermek yerine gözlemsel olsun (ör. "Reklam bütçesi düşük seyretti, talep potansiyeli tam kullanılamadı.")

Sadece geçerli JSON döndür:
{{
    "customer_feedback": "...",
    "satisfaction_score": 7.2,
    "strategic_warning": "..."
}}"""


# ---------------------------------------------------------------------------
# Fallback (Çevrimdışı / API Hatası Durumunda Kural Tabanlı Yorum)
# ---------------------------------------------------------------------------

def _build_fallback_enrichment(
    sales_data: List[Dict],
    market: MarketCondition,
) -> Dict:
    avg_price_change = (
        sum(s["price_change_pct"] for s in sales_data) / len(sales_data)
    )
    any_stockout = any(s["stock_remaining"] == 0 for s in sales_data)
    avg_ad = sum(s["ad_budget_TL"] for s in sales_data) / len(sales_data)

    score = 7.0
    if market.is_crisis:
        score -= min(2.5, market.risk_score * 0.25)
    elif market.risk_score >= 6.0:
        score -= 0.7

    if avg_price_change > PRICE_SENSITIVITY_THRESHOLD * 100:
        score -= min(2.0, (avg_price_change - 15.0) * 0.08)
    elif avg_price_change < 0:
        score += min(1.0, abs(avg_price_change) * 0.05)

    if any_stockout:
        score -= 0.8
    if avg_ad >= 1_000.0:
        score += 0.3

    score = round(max(1.0, min(10.0, score)), 1)

    if market.is_crisis:
        feedback = (
            f"Piyasadaki '{market.event_name}' nedeniyle siparişlerde temkinli davrandık "
            "ancak ihtiyacımız olan ürünleri temin ettik."
        )
    elif avg_price_change > 15:
        feedback = "Fiyatlardaki artış alım kararımızı zorladı, sepet miktarını düşürdük."
    elif any_stockout:
        feedback = "Bazı ürünlerde stoklar çabuk tükendiği için siparişimizin tamamını karşılayamadık."
    else:
        feedback = "Fiyat ve stok dengesi beklediğimiz seviyedeydi, sipariş süreci sorunsuz ilerledi."

    if any_stockout:
        warning = "Stok tükenen ürünler nedeniyle ek satış fırsatı kaçırıldı."
    elif avg_price_change > 15:
        warning = "Fiyat artışı eşiği aştı, talep çarpanında belirgin baskı oluştu."
    elif market.is_crisis:
        warning = "Yüksek pazar riski nedeniyle talep dalgalı seyretti, nakit tamponu kritik önemde."
    elif avg_ad < 500:
        warning = "Reklam bütçesi düşük seyretti, talep potansiyeli sınırlı kullanıldı."
    else:
        warning = "Satış dengesi korundu; kârlılık ve stok yenileme hızı birlikte takip edilmeli."

    return {
        "customer_feedback": feedback,
        "satisfaction_score": score,
        "strategic_warning": warning,
    }


# ---------------------------------------------------------------------------
# LLM Çağrısı
# ---------------------------------------------------------------------------

def _call_llm_for_customer(prompt: str) -> Tuple[Optional[Dict], Optional[str]]:
    """
    Groq API'yi çağırır, JSON yanıtı doğrular.
    Returns: (parsed_data, error_reason)
    """
    api_key = os.getenv("GROQ_API_KEY", "").strip()
    if not api_key:
        return None, "no_api_key"

    client = Groq(
        api_key=api_key,
        timeout=LLM_TIMEOUT_SECONDS,
        max_retries=0,
    )

    last_error: Optional[Exception] = None
    for attempt in range(1, LLM_MAX_ATTEMPTS + 1):
        try:
            response = client.chat.completions.create(
                model=os.getenv("GROQ_MODEL", LLM_MODEL),
                messages=[
                    {
                        "role": "system",
                        "content": (
                            "Sen bir B2B e-ticaret simülasyonunda müşterileri temsil eden bir ajansın. "
                            "Satış verilerine ve pazar durumuna göre gerçekçi müşteri geri bildirimleri "
                            "ve memnuniyet skorları üretirsin. Yalnızca geçerli JSON döndür."
                        ),
                    },
                    {"role": "user", "content": prompt},
                ],
                max_tokens=LLM_MAX_TOKENS,
                temperature=0.7,
            )
            raw = (response.choices[0].message.content or "").strip()

            start_idx = raw.find("{")
            end_idx = raw.rfind("}")
            if start_idx == -1 or end_idx == -1 or end_idx <= start_idx:
                raise ValueError("LLM yanıtında geçerli JSON nesnesi bulunamadı.")

            data = json.loads(raw[start_idx : end_idx + 1])
            if not isinstance(data, dict):
                raise ValueError("LLM yanıtı JSON nesnesi değil.")

            score = float(data["satisfaction_score"])
            if not math.isfinite(score):
                raise ValueError("satisfaction_score geçerli bir sayı değil.")

            feedback = str(data.get("customer_feedback", "")).strip()
            warning = str(data.get("strategic_warning", "")).strip()
            if not feedback or not warning:
                raise ValueError("JSON verisinde zorunlu metin alanları eksik veya boş.")

            return {
                "customer_feedback": feedback,
                "satisfaction_score": round(max(1.0, min(10.0, score)), 1),
                "strategic_warning": warning,
            }, None

        except Exception as exc:
            last_error = exc
            logger.warning(
                "CustomerAgent LLM hatası (deneme %d/%d): %s",
                attempt,
                LLM_MAX_ATTEMPTS,
                exc,
            )
            if attempt < LLM_MAX_ATTEMPTS:
                time.sleep(LLM_RETRY_DELAY_SECONDS)

    logger.error("CustomerAgent LLM devre dışı bırakıldı, fallback kullanılacak: %s", last_error)
    return None, "llm_error"


# ---------------------------------------------------------------------------
# State Sync (Pydantic uyumlu)
# ---------------------------------------------------------------------------

def state_sync(
    state: SimulationState,
    sales_data: List[Dict],
    enrichment: Dict,
) -> SimulationState:
    """Satış verilerini ve LLM/fallback zenginleştirmesini SimulationState'e yazar."""
    sales_map = {s["name"]: s for s in sales_data}
    updated_prods = []
    total_rev = 0.0

    for product in state.products:
        if product.name in sales_map:
            sale = sales_map[product.name]
            units = sale["units_sold"]
            rev = sale["revenue_TL"]
            total_rev += rev

            base_sat = enrichment.get("satisfaction_score", 6.0)
            price_m = sale.get("price_mult", 1.0)
            adj_sat = base_sat + (price_m - 1.0) * 1.5
            if sale.get("stock_remaining", 1) == 0:
                adj_sat -= 1.0
            adj_sat = max(1.0, min(10.0, round(adj_sat, 1)))

            updated_prods.append(
                product.model_copy(
                    update={
                        "stock_count": max(0, product.stock_count - units),
                        "units_sold": units,
                        "satisfaction": adj_sat,
                    }
                )
            )
        else:
            updated_prods.append(
                product.model_copy(
                    update={
                        "units_sold": 0,
                        "satisfaction": max(1.0, round(product.satisfaction - 0.1, 1)),
                    }
                )
            )

    new_state = state.model_copy(
        update={
            "products": updated_prods,
            "current_cash": round(state.current_cash + total_rev, 2),
            "cumulative_revenue": round(state.cumulative_revenue + total_rev, 2),
        }
    )

    new_state.log_event(
        f"🛒 Müşteri Ajanı → Satış: {sum(s['units_sold'] for s in sales_data)} adet | "
        f"+{total_rev:,.0f} TL | "
        f"Memnuniyet: {enrichment.get('satisfaction_score', 0):.1f} | "
        f"⚠ {enrichment.get('strategic_warning', '')}"
    )
    return new_state


# ---------------------------------------------------------------------------
# RUN — Ana Ajan Orkestratörü
# ---------------------------------------------------------------------------

def run(
    state: SimulationState,
    reference_prices: Optional[Dict[str, float]] = None,
    llm_enabled: bool = True,
) -> Tuple[SimulationState, Dict]:
    """
    Müşteri ajanını bir tur için çalıştırır.

    Returns:
        (updated_state, enrichment_dict)
        enrichment_dict her zaman aynı JSON sözleşmesi alanlarını içerir:
        {
            "customer_feedback", "satisfaction_score", "strategic_warning",
            "engine" ("AI" | "FALLBACK"), "fallback_reason",
            "total_units_sold", "total_revenue", "sales_details"
        }
    """
    if state.current_market_condition is None:
        state.log_event("⚠️ Müşteri Ajanı: Pazar koşulu henüz belirlenmemiş.")
        return state, {
            "customer_feedback": "Pazar koşulu belirlenmediği için müşteri değerlendirmesi yapılamadı.",
            "satisfaction_score": 5.0,
            "strategic_warning": "Önce günlük pazar koşulunun üretilmesi gerekiyor.",
            "engine": "FALLBACK",
            "fallback_reason": "no_market_condition",
            "total_units_sold": 0,
            "total_revenue": 0.0,
            "sales_details": [],
        }

    market = state.current_market_condition
    ref_prices = reference_prices or {p.name: p.price for p in state.products}
    budget_pressure = state.step / max(1, state.max_steps)

    sales_data: List[Dict] = []
    decision_logs: List[str] = []

    # ── Adım 1: Kural Motoru — Sayısal Hesaplar ──────────────────────────────
    for product in state.products:
        will_buy = purchase_decision(product, market, budget_pressure)

        if not will_buy:
            decision_logs.append(f"   ↩ {product.name}: müşteri segmenti bu tur vazgeçti.")
            continue

        units_sold, revenue, ctx = calculate_demand(product, market, ref_prices)

        if units_sold > 0:
            sales_data.append({"name": product.name, **ctx})
            decision_logs.append(f"   ✅ {product.name}: {units_sold} adet → {revenue:,.0f} TL")
        else:
            decision_logs.append(f"   ⚪ {product.name}: talep hesaplandı ama satış sıfır.")

    state.log_event(f"🧠 Müşteri Ajanı karar matrisi (Gün {state.step}):")
    for line in decision_logs:
        state.log_event(line)

    # ── Adım 2: LLM Katmanı / Kural Tabanlı Fallback ─────────────────────────
    total_units_sold = sum(s["units_sold"] for s in sales_data)
    total_revenue = round(sum(s["revenue_TL"] for s in sales_data), 2)

    if sales_data:
        state_context = {
            "cash": state.current_cash,
            "prev_avg_satisfaction": (
                sum(p.satisfaction for p in state.products) / max(len(state.products), 1)
            ),
        }

        if llm_enabled:
            prompt = _build_customer_prompt(sales_data, market, state.step, state_context)
            llm_result, error_reason = _call_llm_for_customer(prompt)
        else:
            llm_result, error_reason = None, "llm_disabled"

        if llm_result:
            enrichment = {
                **llm_result,
                "engine": "AI",
                "fallback_reason": None,
                "total_units_sold": total_units_sold,
                "total_revenue": total_revenue,
                "sales_details": sales_data,
            }
            state.log_event(
                f"🤖 LLM Enrichment: Memnuniyet {llm_result['satisfaction_score']:.1f} | "
                f"{llm_result['strategic_warning'][:60]}..."
            )
        else:
            fallback_data = _build_fallback_enrichment(sales_data, market)
            enrichment = {
                **fallback_data,
                "engine": "FALLBACK",
                "fallback_reason": error_reason,
                "total_units_sold": total_units_sold,
                "total_revenue": total_revenue,
                "sales_details": sales_data,
            }
            state.log_event(
                f"🤖 Fallback Motoru ({error_reason}): Memnuniyet {fallback_data['satisfaction_score']:.1f}"
            )
    else:
        enrichment = {
            "customer_feedback": "Bu turda hiçbir satış gerçekleşmedi.",
            "satisfaction_score": 4.0,
            "strategic_warning": "Satış sıfır. Fiyat, stok veya reklam bütçesini gözden geçirin.",
            "engine": "FALLBACK",
            "fallback_reason": "no_sales",
            "total_units_sold": 0,
            "total_revenue": 0.0,
            "sales_details": [],
        }
        state.log_event("📭 Bu turda hiçbir ürün satılmadı.")

    # ── Adım 3: State Güncelle ────────────────────────────────────────────────
    if sales_data:
        state = state_sync(state, sales_data, enrichment)
    else:
        updated_prods = [p.model_copy(update={"units_sold": 0}) for p in state.products]
        state = state.model_copy(update={"products": updated_prods})

    return state, enrichment


# ---------------------------------------------------------------------------
# Terminal Testi
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    import inspect

    logging.basicConfig(level=logging.INFO, format="%(levelname)s | %(message)s")

    if sys.stdout.encoding and sys.stdout.encoding.lower() != "utf-8":
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    try:
        from dotenv import load_dotenv
        load_dotenv()
    except ImportError:
        pass

    from core.game_state import init_state

    try:
        from agents.market_agent import MarketAgent
        _has_llm_param = "llm_enabled" in inspect.signature(MarketAgent.__init__).parameters
    except Exception:
        MarketAgent = None
        _has_llm_param = False

    print("\n>>> Müşteri Ajanı LLM Terminal Testi Başlatılıyor...\n")

    test_state = init_state()

    if MarketAgent is not None:
        if _has_llm_param:
            market_agent = MarketAgent(llm_enabled=True)
            condition = market_agent.generate(step=1, context={"cash": test_state.current_cash})
        else:
            market_agent = MarketAgent()
            condition = market_agent.generate(step=1)
        test_state = test_state.model_copy(update={"current_market_condition": condition})
        print(f"[PAZAR] {condition.event_name} | Risk: {condition.risk_score} | x{condition.impact_multiplier}")
    else:
        condition = MarketCondition(
            event_name="Test Koşulu",
            description="Terminal testi için oluşturulmuş sahte pazar koşulu.",
            risk_score=3.0,
            impact_multiplier=1.0,
            affected_products=[],
            is_crisis=False,
        )
        test_state = test_state.model_copy(update={"current_market_condition": condition})
        print("[PAZAR] MarketAgent yüklenemedi — sahte koşul kullanılıyor.")

    test_state, test_enrichment = run(test_state, llm_enabled=True)

    print("\n[SONUÇ]")
    print(f"  Motor          : {test_enrichment['engine']} ({test_enrichment['fallback_reason']})")
    print(f"  Kasa           : {test_state.current_cash:,.0f} TL")
    print(f"  Toplam Satış   : {test_enrichment['total_units_sold']} adet | {test_enrichment['total_revenue']:,.2f} TL")
    print(f"  Feedback       : {test_enrichment['customer_feedback']}")
    print(f"  Memnuniyet     : {test_enrichment['satisfaction_score']}")
    print(f"  Uyarı          : {test_enrichment['strategic_warning']}")
    for p in test_state.products:
        print(f"  {p.name:<30} → Satılan: {p.units_sold} | Kalan: {p.stock_count}")

    print("\n[OK] CustomerAgent testi tamamlandı.\n")