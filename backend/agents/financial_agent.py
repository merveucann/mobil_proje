"""
agents/financial_agent.py
=========================
Stratejik Risk Simülasyonu — Finansal Denetçi Ajanı (Bütçe Ölçekli & Emojisiz)
"""

from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP
import json
import logging
import os
import re
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

from groq import Groq

if __package__ in (None, ""):
    sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from core.models import FinancialSnapshot, SimulationState

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Sabitler
# ---------------------------------------------------------------------------

FIXED_COST_PER_STEP: float = 3_500.0
SINGLE_FIXED_COST_RATE: float = 0.012
MULTI_FIXED_COST_RATE: float = 0.035
MIN_SINGLE_FIXED_COST: float = 100.0
MIN_MULTI_FIXED_COST: float = 250.0

HOLDING_COST_RATE: float = 0.01
CRITICAL_CASH_THRESHOLD: float = 500.0
RISK_HIGH: float = 75.0
RISK_MEDIUM: float = 40.0

LLM_MODEL: str = os.getenv("GROQ_MODEL", "openai/gpt-oss-20b")
LLM_TURN_MAX_TOKENS: int = 1200
LLM_SCORECARD_MAX_TOKENS: int = 3500
LLM_TURN_TIMEOUT_SECONDS: float = 25.0
LLM_SCORECARD_TIMEOUT_SECONDS: float = 40.0
LLM_MAX_ATTEMPTS: int = 2
LLM_RETRY_DELAY_SECONDS: float = 0.8


# ---------------------------------------------------------------------------
# Format & Profil Yardımcıları
# ---------------------------------------------------------------------------

def _round_half_up(value: float) -> int:
    return int(Decimal(str(value)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def _fmt_tl(value: float) -> str:
    rounded = _round_half_up(value)
    sign = "-" if rounded < 0 else ""
    return f"{sign}{abs(rounded):,}".replace(",", ".") + " TL"


def _fmt_pct(value: float, digits: int = 1) -> str:
    return f"{value:.{digits}f}".replace(".", ",")


def _get_step_offset(state: SimulationState) -> int:
    history = state.financial_history or []
    if history and history[0].step == 0:
        return 1
    return 0


def _calculate_fixed_cost(state: SimulationState) -> float:
    budget = max(state.total_budget, 0.0)
    if len(state.products) == 1:
        scaled = budget * SINGLE_FIXED_COST_RATE
        return round(max(MIN_SINGLE_FIXED_COST, min(FIXED_COST_PER_STEP, scaled)), 2)
    scaled = budget * MULTI_FIXED_COST_RATE
    return round(max(MIN_MULTI_FIXED_COST, min(FIXED_COST_PER_STEP, scaled)), 2)


# ---------------------------------------------------------------------------
# Kural Motoru
# ---------------------------------------------------------------------------

def calculate_burn_rate(state: SimulationState) -> Tuple[float, float, float, float]:
    """Toplam maliyet yükünü hesaplar: (toplam_burn, sabit, holding, reklam)."""
    fixed_cost = _calculate_fixed_cost(state)
    ref_prices = state.reference_prices or {}
    holding_cost = sum(
        p.stock_count * ref_prices.get(p.name, p.price) * HOLDING_COST_RATE
        for p in state.products
    )
    marketing_cost = state.turn_marketing_cost
    total_burn = fixed_cost + holding_cost + marketing_cost
    return (
        round(total_burn, 2),
        round(fixed_cost, 2),
        round(holding_cost, 2),
        round(marketing_cost, 2),
    )


def _get_metaphor(risk_level: str) -> str:
    return {
        "Düşük": "Yüksek operasyonel verimlilik",
        "Orta": "Nakit dengesi izlenmeli",
        "Yüksek": "Likidite riski belirgin",
        "Kritik": "Acil nakit koruması gerekli",
    }.get(risk_level, "Durum analiz ediliyor")


def assess_bankruptcy_risk(state: SimulationState, burn_rate: float) -> Tuple[float, str]:
    score = 0.0
    cash_ratio = max(state.current_cash, 0.0) / max(state.total_budget, 1.0)

    if cash_ratio < 0.05:
        score += 40.0
    elif cash_ratio < 0.20:
        score += 28.0
    elif cash_ratio < 0.40:
        score += 16.0
    elif cash_ratio < 0.70:
        score += 6.0

    runways = (state.current_cash / burn_rate) if burn_rate > 0 else float("inf")
    if runways < 1:
        score += 30.0
    elif runways < 3:
        score += 20.0
    elif runways < 7:
        score += 10.0
    elif runways < 15:
        score += 4.0

    if state.current_market_condition:
        score += (state.current_market_condition.risk_score / 10.0) * 20.0

    if state.net_profit < 0:
        loss_ratio = abs(state.net_profit) / max(state.total_budget, 1.0)
        score += min(10.0, loss_ratio * 20.0)

    score = max(0.0, min(100.0, round(score, 1)))
    label = (
        "Kritik"
        if score >= 85.0
        else "Yüksek"
        if score >= RISK_HIGH
        else "Orta"
        if score >= RISK_MEDIUM
        else "Düşük"
    )
    return score, label


def _build_warnings(state: SimulationState, burn_rate: float, risk_score: float) -> List[str]:
    warnings: List[str] = []
    if state.current_cash <= CRITICAL_CASH_THRESHOLD:
        warnings.append(f"Kasa kritik eşiğin altına indi ({_fmt_tl(max(state.current_cash, 0.0))}).")
    if burn_rate > 0 and state.current_cash < burn_rate * 2:
        warnings.append("Günlük gider temposu mevcut kasayı 2 turdan kısa sürede eritebilir.")
    if risk_score >= 85.0:
        warnings.append("İflas riski kritik seviyede.")
    for p in state.products:
        if p.stock_count == 0:
            warnings.append(f"'{p.name}' stoku tükendi.")
    return warnings


def _build_recommendation(state: SimulationState, snapshot: FinancialSnapshot) -> str:
    if snapshot.risk_level in ("Kritik", "Yüksek"):
        return "Reklam ve stok alımını geçici olarak durdurup nakit rezervini koruyun."
    if snapshot.risk_level == "Orta":
        return "Maliyetin üzerinde fiyatlama yapın ve sabit gider karşılama oranını izleyin."
    return "Nakit dengesi sağlıklı. Kârlı satış temposunu koruyabilirsiniz."


# ---------------------------------------------------------------------------
# Groq LLM Yardımcısı
# ---------------------------------------------------------------------------

def _call_groq_text(
    system_prompt: str,
    user_prompt: str,
    max_tokens: int,
    timeout_seconds: float,
    temperature: float = 0.7,
) -> Tuple[Optional[str], Optional[str]]:
    api_key = os.getenv("GROQ_API_KEY", "").strip()
    if not api_key:
        return None, "no_api_key"

    client = Groq(
        api_key=api_key,
        timeout=timeout_seconds,
        max_retries=0,
    )

    last_error: Optional[Exception] = None
    for attempt in range(1, LLM_MAX_ATTEMPTS + 1):
        try:
            response = client.chat.completions.create(
                model=os.getenv("GROQ_MODEL", LLM_MODEL),
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                max_tokens=max_tokens,
                temperature=temperature,
            )
            content = (response.choices[0].message.content or "").strip()
            if not content:
                raise ValueError("LLM boş yanıt döndürdü.")
            return content, None
        except Exception as exc:
            last_error = exc
            logger.warning(
                "FinancialAgent LLM hatası (deneme %d/%d): %s",
                attempt,
                LLM_MAX_ATTEMPTS,
                exc,
            )
            if attempt < LLM_MAX_ATTEMPTS:
                time.sleep(LLM_RETRY_DELAY_SECONDS)

    logger.error("FinancialAgent LLM devre dışı bırakıldı, fallback kullanılacak: %s", last_error)
    return None, "llm_error"


# ---------------------------------------------------------------------------
# LLM — A: Anlık Tur Yorumu
# ---------------------------------------------------------------------------

def _build_turn_commentary_prompt(
    state: SimulationState,
    snapshot: FinancialSnapshot,
) -> str:
    ref_prices = state.reference_prices or {}
    products_text = "\n".join(
        f"  - {p.name}: {p.units_sold} adet satıldı, satış fiyatı {_fmt_tl(p.price)}, "
        f"birim maliyet {_fmt_tl(ref_prices.get(p.name, p.price) * p.cost_ratio)}, "
        f"kalan stok: {p.stock_count}, memnuniyet: {p.satisfaction:.1f}"
        for p in state.products
    )
    end_cash = max(snapshot.cash_balance, 0.0)
    category_label = state.category or "Doğal ev kokusu ve bakım atölyesi"
    day_cash_flow = (
        snapshot.total_revenue
        - snapshot.burn_rate
        - snapshot.marketing_cost
        - snapshot.inventory_cost
    )

    return f"""Sen "{category_label}" odaklı küçük bir atölyenin finansal danışmanısın.
Aşağıdaki tur verilerini tek paragrafta (2 kısa cümle) değerlendir.

## Tur Verileri (Gün {snapshot.step}/{state.max_steps})
- Satış Geliri     : {_fmt_tl(snapshot.total_revenue)}
- Stok Alımı       : {_fmt_tl(snapshot.inventory_cost)}
- Reklam Gideri    : {_fmt_tl(snapshot.marketing_cost)}
- Sabit + Depolama : {_fmt_tl(snapshot.burn_rate)}
- Günlük Net Akış  : {_fmt_tl(day_cash_flow)}
- Tur Sonu Kasa    : {_fmt_tl(end_cash)}
- Risk Seviyesi    : {snapshot.risk_level} (%{snapshot.bankruptcy_risk:.0f})
- Uyarılar         : {" | ".join(snapshot.warnings) if snapshot.warnings else "Yok"}

## Ürün Durumları
{products_text}

## Kurallar
- 2 kısa cümle, doğal ve sade Türkçe, analitik danışman tonu.
- Kasa düştüyse bunun asıl nedenini (zararına fiyat, stok alımı, reklam veya sabit gider) net belirt.
- Emoji, hayvan lakabı, JSON veya markdown kullanma; yalnızca düz metin döndür.

Yorumunu yaz:"""


def _get_turn_commentary(
    state: SimulationState,
    snapshot: FinancialSnapshot,
    llm_enabled: bool = True,
) -> Tuple[str, str, Optional[str]]:
    end_cash = max(snapshot.cash_balance, 0.0)
    day_cash_flow = (
        snapshot.total_revenue
        - snapshot.burn_rate
        - snapshot.marketing_cost
        - snapshot.inventory_cost
    )
    fallback_text = (
        f"Gün {snapshot.step} sonunda nakit akışı {_fmt_tl(day_cash_flow)}, "
        f"kasa {_fmt_tl(end_cash)} ({snapshot.risk_level} risk). "
        f"{_build_recommendation(state, snapshot)}"
    )

    if not llm_enabled:
        return fallback_text, "FALLBACK", "llm_disabled"

    prompt = _build_turn_commentary_prompt(state, snapshot)
    content, error_reason = _call_groq_text(
        system_prompt=(
            "Sen küçük bir doğal ürün atölyesinin mali denetçisisin. "
            "Emojisiz, sade, sayısal gerçeklerle uyumlu Türkçe tavsiyeler verirsin."
        ),
        user_prompt=prompt,
        max_tokens=LLM_TURN_MAX_TOKENS,
        timeout_seconds=LLM_TURN_TIMEOUT_SECONDS,
        temperature=0.6,
    )

    if content:
        return content, "AI", None
    return fallback_text, "FALLBACK", error_reason


# ---------------------------------------------------------------------------
# Geçmiş Veri & Derecelendirme Yardımcıları
# ---------------------------------------------------------------------------

def _history_to_text(history_df: Any, state: SimulationState) -> Tuple[str, int]:
    if history_df is not None:
        if hasattr(history_df, "to_markdown") and hasattr(history_df, "to_string"):
            total_days = len(history_df)
            if total_days > 0:
                try:
                    return history_df.to_markdown(index=False), total_days
                except Exception:
                    return history_df.to_string(index=False), total_days
        elif isinstance(history_df, list) and history_df:
            return json.dumps(history_df, ensure_ascii=False, indent=2), len(history_df)

    history = state.financial_history or []
    if history:
        offset = _get_step_offset(state)
        rows = [
            {
                "gun": s.step + offset,
                "kasa_tl": _round_half_up(max(s.cash_balance, 0.0)),
                "satis_adet": s.total_sales_units,
                "gelir_tl": _round_half_up(s.total_revenue),
                "stok_alimi_tl": _round_half_up(s.inventory_cost),
                "reklam_tl": _round_half_up(s.marketing_cost),
                "sabit_ve_depo_tl": _round_half_up(s.burn_rate),
                "gunluk_net_tl": _round_half_up(
                    s.total_revenue - s.burn_rate - s.marketing_cost - s.inventory_cost
                ),
                "iflas_riski": round(s.bankruptcy_risk, 1),
                "risk_seviyesi": s.risk_level,
            }
            for s in history
        ]
        return json.dumps(rows, ensure_ascii=False, indent=2), len(rows)

    return "Günlük geçmiş kaydı bulunamadı.", state.step


def _compute_cumulative_sales_by_product(state: SimulationState) -> Dict[str, int]:
    totals: Dict[str, int] = {p.name: 0 for p in state.products}
    if state.financial_history:
        has_breakdown = False
        for snap in state.financial_history:
            for item in getattr(snap, "product_summary", []) or []:
                name = item.get("name")
                if name:
                    has_breakdown = True
                    totals[name] = totals.get(name, 0) + int(item.get("units_sold", 0))
        if has_breakdown:
            return totals
    return {p.name: p.units_sold for p in state.products}


def _compute_rule_based_grade(state: SimulationState) -> Tuple[str, str, float]:
    initial_budget = max(state.total_budget, 1.0)
    final_cash = max(state.current_cash, 0.0)
    cash_change_pct = round(((final_cash - initial_budget) / initial_budget) * 100.0, 1)

    if state.bankruptcy or final_cash <= 0:
        grade = "F"
    elif cash_change_pct >= 50:
        grade = "A+"
    elif cash_change_pct >= 20:
        grade = "A"
    elif cash_change_pct >= 5:
        grade = "B"
    elif cash_change_pct >= -10:
        grade = "C"
    else:
        grade = "D"

    history = state.financial_history or []
    avg_sat = (
        sum(p.satisfaction for p in state.products) / len(state.products)
        if state.products
        else 7.0
    )

    if state.bankruptcy or final_cash <= 0:
        profile = "Yüksek Likidite Riski"
    elif cash_change_pct >= 20.0 and avg_sat >= 7.0:
        profile = "Büyüme Odaklı Yönetim"
    elif cash_change_pct >= 0.0 and avg_sat >= 7.0:
        profile = "Dengeli Nakit Yönetimi"
    elif cash_change_pct >= 0.0:
        profile = "Temkinli Yönetim"
    elif cash_change_pct >= -20.0:
        profile = "Maliyet Baskısı Altında"
    else:
        profile = "Yüksek Sermaye Kaybı"

    return grade, profile, cash_change_pct


def _extract_grade(report_markdown: str, default_grade: str) -> str:
    marker = "Final Notu"
    idx = report_markdown.find(marker)
    snippet = report_markdown[idx + len(marker) :] if idx != -1 else report_markdown[-200:]
    match = re.search(
        r"(?<![A-Za-zÇĞİÖŞÜçğıöşü])(A\+|A|B|C|D|F)(?![A-Za-zÇĞİÖŞÜçğıöşü])",
        snippet,
    )
    return match.group(1) if match else default_grade


# ---------------------------------------------------------------------------
# LLM — B: Oyun Sonu Performans Raporu
# ---------------------------------------------------------------------------

def _build_scorecard_prompt(state: SimulationState, history_df: Any) -> str:
    table_text, total_days = _history_to_text(history_df, state)
    final_cash = max(state.current_cash, 0.0)
    initial_budget = max(state.total_budget, 1.0)
    cash_change_pct = ((final_cash - initial_budget) / initial_budget) * 100.0
    bankrupt = state.bankruptcy or final_cash <= 0
    ref_prices = state.reference_prices or {}

    cumulative_sales = _compute_cumulative_sales_by_product(state)
    prod_summary = "\n".join(
        f"  - {p.name}: Toplam Satış {cumulative_sales.get(p.name, 0)} adet, "
        f"Sabit Toptan Maliyet {_fmt_tl(ref_prices.get(p.name, p.price) * p.cost_ratio)}, "
        f"Son Satış Fiyatı {_fmt_tl(p.price)}, Kalan Stok {p.stock_count}, "
        f"Final Memnuniyet {p.satisfaction:.1f}/10"
        for p in state.products
    )

    return f"""Sen deneyimli bir e-ticaret mali danışmanısın.
Aşağıdaki {total_days} günlük simülasyon verisini nesnel olarak analiz et ve sade bir "Performans Raporu" hazırla.

## Simülasyon Özeti
- Başlangıç Bütçesi : {_fmt_tl(initial_budget)}
- Final Kasa        : {_fmt_tl(final_cash)} ({_fmt_pct(cash_change_pct, 1)}%)
- Toplam Gün        : {total_days}
- İflas             : {"EVET" if bankrupt else "HAYIR"}
- Kategori          : {getattr(state, 'category', 'Bilinmiyor')}

## Ürün Performansı
{prod_summary}

## {total_days} Günlük Nakit Akışı Tablosu
{table_text}

---

## Rapor Bölümleri (Bu başlıkları kullan; metinde hiçbir emoji ve oyunsu lakap kullanma)

### Yönetim Profili
Kısa 2 cümleyle nakit disiplini, fiyatlama ve stok yönetimi tarzını nesnel özetle.

### Genel Değerlendirme
1 kısa paragraf (3-4 cümle). Dönemin neden kârla veya zararla kapandığını gerçek sayılara dayanarak açıkla.

### Öne Çıkan Doğru Hamleler
En fazla 2-3 madde: gün numarası, yapılan hamle ve nakit etkisi.

### Dikkat Gerektiren Kararlar
En fazla 2-3 madde: maliyet altı fiyatlama, aşırı stok alımı, gereksiz reklam veya stok tükenmesi varsa gün numarasıyla belirt.

### Fiyat, Stok ve Reklam Değerlendirmesi
1 kısa paragraf. Reklam giderinin toplam ciroya oranını değerlendir; organik satışların tamamını reklama bağlama.

### Bir Sonraki Deneme İçin Öneriler
3 somut, uygulanabilir madde.

### Final Notu
Tek satır: Harf notu (A+ / A / B / C / D / F) ve 1 kısa cümle gerekçe.

---
Raporu Türkçe, kurumsal ama sade bir dille yaz."""


def _build_fallback_scorecard(state: SimulationState, history_df: Any) -> str:
    _, total_days = _history_to_text(history_df, state)
    grade, profile, cash_change_pct = _compute_rule_based_grade(state)
    history = state.financial_history or []
    offset = _get_step_offset(state)

    total_sales = sum(s.total_sales_units for s in history)
    total_revenue = sum(s.total_revenue for s in history)
    total_marketing = sum(s.marketing_cost for s in history)
    total_inventory = sum(s.inventory_cost for s in history)
    total_fixed = sum(s.fixed_cost for s in history)
    total_holding = sum(s.holding_cost for s in history)
    avg_sat = sum(p.satisfaction for p in state.products) / max(len(state.products), 1)
    stockout_products = [p.name for p in state.products if p.stock_count == 0]
    ad_share_pct = (total_marketing / total_revenue * 100.0) if total_revenue > 0 else 0.0

    best_day = max(history, key=lambda s: s.total_revenue, default=None)
    worst_day = min(
        history,
        key=lambda s: s.total_revenue - s.burn_rate - s.marketing_cost - s.inventory_cost,
        default=None,
    )

    best_move_line = (
        f"Gün {best_day.step + offset}: {best_day.total_sales_units} adet satışla "
        f"{_fmt_tl(best_day.total_revenue)} ciro elde edildi."
        if best_day
        else "Günlük satış geçmişi bulunmadığından en güçlü gün belirlenemedi."
    )
    worst_line = (
        f"Gün {worst_day.step + offset}: günlük net nakit akışı "
        f"{_fmt_tl(worst_day.total_revenue - worst_day.burn_rate - worst_day.marketing_cost - worst_day.inventory_cost)} "
        f"olarak gerçekleşti."
        if worst_day
        else "Günlük risk geçmişi sınırlı."
    )

    return f"""*(Yapay zeka servisine ulaşılamadığı için kural tabanlı finansal özet üretildi.)*

### Yönetim Profili
**{profile}** — {total_days} günlük nakit değişimi (%{_fmt_pct(cash_change_pct, 1)}) ve risk seyrine göre belirlendi.

### Genel Değerlendirme
İşletme {_fmt_tl(state.total_budget)} başlangıç bütçesiyle başladığı {total_days} günlük dönemi {_fmt_tl(max(state.current_cash, 0.0))} kasayla (%{_fmt_pct(cash_change_pct, 1)}) tamamladı. Toplam {total_sales} adet satıştan {_fmt_tl(total_revenue)} gelir elde edilirken; stok alımına {_fmt_tl(total_inventory)}, reklama {_fmt_tl(total_marketing)}, sabit ve depolama giderlerine {_fmt_tl(total_fixed + total_holding)} harcandı.

### Öne Çıkan Doğru Hamleler
- {best_move_line}
- Ortalama müşteri memnuniyeti {avg_sat:.1f}/10 seviyesinde korundu.

### Dikkat Gerektiren Kararlar
- {worst_line}
- {"Stok tükenen ürünler: " + ", ".join(stockout_products) + "." if stockout_products else "Dönem sonunda stok tükenmesi yaşanmadı."}

### Fiyat, Stok ve Reklam Değerlendirmesi
Toplam {_fmt_tl(total_marketing)} reklam harcaması toplam cironun %{_fmt_pct(ad_share_pct, 1)}'ini oluşturdu. Satış gelirinin sabit gider ve birim maliyeti karşılamadığı günlerde fiyat indirimi kasayı hızla aşağı çekmektedir.

### Bir Sonraki Deneme İçin Öneriler
- Satış fiyatını sabit toptan maliyetin üzerinde tutarak birim kâr marjını koruyun.
- Günlük sabit gideri karşılamayan stok alımlarını talep yüksek günlere yayarak yapın.
- Kasa başlangıç bütçesinin %30 altına indiğinde reklam ve stok harcamalarını azaltın.

### Final Notu
**{grade}** — {total_days} gün sonunda nakit değişimi %{_fmt_pct(cash_change_pct, 1)} {"(iflas gerçekleşti)." if state.bankruptcy else "(likidite korundu)."}"""


def generate_ai_scorecard_with_meta(
    state: SimulationState,
    history_df: Any = None,
    llm_enabled: bool = True,
) -> Dict[str, Any]:
    _, total_days = _history_to_text(history_df, state)
    rule_grade, profile, cash_change_pct = _compute_rule_based_grade(state)

    if not llm_enabled:
        return {
            "report_markdown": _build_fallback_scorecard(state, history_df),
            "grade": rule_grade,
            "archetype": profile,
            "cash_change_pct": cash_change_pct,
            "bankrupt": bool(state.bankruptcy),
            "total_days": total_days,
            "engine": "FALLBACK",
            "fallback_reason": "llm_disabled",
        }

    prompt = _build_scorecard_prompt(state, history_df)
    content, error_reason = _call_groq_text(
        system_prompt=(
            "Sen 15 yıllık e-ticaret ve finans deneyimine sahip bir mali danışmansın. "
            "Emojisiz, lakapsız, sayısal verilere sadık ve sade Türkçe rapor yazarsın."
        ),
        user_prompt=prompt,
        max_tokens=LLM_SCORECARD_MAX_TOKENS,
        timeout_seconds=LLM_SCORECARD_TIMEOUT_SECONDS,
        temperature=0.5,
    )

    if content:
        return {
            "report_markdown": content,
            "grade": _extract_grade(content, rule_grade),
            "archetype": profile,
            "cash_change_pct": cash_change_pct,
            "bankrupt": bool(state.bankruptcy),
            "total_days": total_days,
            "engine": "AI",
            "fallback_reason": None,
        }

    return {
        "report_markdown": _build_fallback_scorecard(state, history_df),
        "grade": rule_grade,
        "archetype": profile,
        "cash_change_pct": cash_change_pct,
        "bankrupt": bool(state.bankruptcy),
        "total_days": total_days,
        "engine": "FALLBACK",
        "fallback_reason": error_reason,
    }


def generate_ai_scorecard(
    state: SimulationState,
    history_df: Any = None,
    llm_enabled: bool = True,
) -> str:
    result = generate_ai_scorecard_with_meta(state, history_df, llm_enabled=llm_enabled)
    return result["report_markdown"]


# ---------------------------------------------------------------------------
# RUN
# ---------------------------------------------------------------------------

def run_with_meta(
    state: SimulationState,
    llm_enabled: bool = True,
) -> Tuple[SimulationState, Dict[str, Any]]:
    total_burn, fixed_cost, holding_cost, marketing_cost = calculate_burn_rate(state)
    risk_score, risk_label = assess_bankruptcy_risk(state, total_burn)
    warnings = _build_warnings(state, total_burn, risk_score)

    operational_burn = round(fixed_cost + holding_cost, 2)
    new_cash = round(state.current_cash - operational_burn, 2)
    new_costs = round(state.cumulative_costs + operational_burn, 2)
    played_day = state.step + 1

    product_summary = [
        {
            "name": p.name,
            "revenue": round(p.units_sold * p.price, 2),
            "stock_count": p.stock_count,
            "units_sold": p.units_sold,
        }
        for p in state.products
    ]

    snapshot = FinancialSnapshot(
        step=played_day,
        burn_rate=operational_burn,
        holding_cost=holding_cost,
        fixed_cost=fixed_cost,
        marketing_cost=marketing_cost,
        inventory_cost=state.turn_inventory_cost,
        bankruptcy_risk=risk_score,
        risk_level=risk_label,
        net_profit=round(state.cumulative_revenue - new_costs, 2),
        cash_ratio=round(max(new_cash, 0.0) / max(state.total_budget, 1.0), 4),
        cash_balance=new_cash,
        total_sales_units=sum(p.units_sold for p in state.products),
        total_revenue=round(sum(p.units_sold * p.price for p in state.products), 2),
        product_summary=product_summary,
        warnings=warnings,
        recommendation="",
        metaphor=_get_metaphor(risk_label),
    )

    commentary, engine, fallback_reason = _get_turn_commentary(
        state, snapshot, llm_enabled=llm_enabled
    )
    snapshot = snapshot.model_copy(update={"recommendation": commentary})

    # is_game_over kontrolü step_forward() içinde yapılır; böylece iflasta gün sayacı da artar.
    updates = {
        "current_cash": max(new_cash, 0.0),
        "cumulative_costs": new_costs,
        "bankruptcy": state.bankruptcy or new_cash <= 0,
        "financial_history": state.financial_history + [snapshot],
        "turn_marketing_cost": 0.0,
        "turn_inventory_cost": 0.0,
    }
    new_state = state.model_copy(update=updates)
    new_state.log_event(
        f"Gün {played_day} finans özeti: Gelir {_fmt_tl(snapshot.total_revenue)} | "
        f"Sabit+Depo {_fmt_tl(operational_burn)} | "
        f"Stok {_fmt_tl(snapshot.inventory_cost)} | "
        f"Reklam {_fmt_tl(marketing_cost)} | "
        f"Kasa {_fmt_tl(max(new_cash, 0.0))} ({snapshot.risk_level} risk)"
    )

    meta = {
        "snapshot": snapshot,
        "commentary": commentary,
        "engine": engine,
        "fallback_reason": fallback_reason,
    }
    return new_state, meta


def run(state: SimulationState, llm_enabled: bool = True) -> SimulationState:
    new_state, _ = run_with_meta(state, llm_enabled=llm_enabled)
    return new_state


def get_snapshot(state: SimulationState) -> FinancialSnapshot:
    total_burn, fixed_cost, holding_cost, marketing_cost = calculate_burn_rate(state)
    risk_score, risk_label = assess_bankruptcy_risk(state, total_burn)
    warnings = _build_warnings(state, total_burn, risk_score)
    snapshot = FinancialSnapshot(
        step=state.step,
        burn_rate=total_burn,
        holding_cost=holding_cost,
        fixed_cost=fixed_cost,
        marketing_cost=marketing_cost,
        inventory_cost=state.turn_inventory_cost,
        bankruptcy_risk=risk_score,
        risk_level=risk_label,
        net_profit=round(state.net_profit, 2),
        cash_ratio=round(max(state.current_cash, 0.0) / max(state.total_budget, 1.0), 4),
        cash_balance=round(state.current_cash, 2),
        total_sales_units=sum(p.units_sold for p in state.products),
        total_revenue=round(sum(p.units_sold * p.price for p in state.products), 2),
        product_summary=[
            {
                "name": p.name,
                "revenue": round(p.units_sold * p.price, 2),
                "stock_count": p.stock_count,
                "units_sold": p.units_sold,
            }
            for p in state.products
        ],
        warnings=warnings,
        metaphor=_get_metaphor(risk_label),
    )
    return snapshot.model_copy(
        update={"recommendation": _build_recommendation(state, snapshot)}
    )


if __name__ == "__main__":
    if sys.stdout.encoding and sys.stdout.encoding.lower() != "utf-8":
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    from core.game_state import init_state

    for bud in (10_000.0, 100_000.0):
        st = init_state(
            starting_budget=bud,
            products=[{"name": "Oda Kokusu Difüzörü", "price": 400.0, "stock_count": 10, "cost_ratio": 0.62}],
        )
        st = st.model_copy(update={"reference_prices": {"Oda Kokusu Difüzörü": 400.0}})
        _, meta = run_with_meta(st, llm_enabled=False)
        print(f"Bütçe: {_fmt_tl(bud)} | Sabit Gider: {_fmt_tl(meta['snapshot'].fixed_cost)} | Adım: {meta['snapshot'].step}")