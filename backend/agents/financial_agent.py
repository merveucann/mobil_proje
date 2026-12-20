"""
agents/financial_agent.py
=========================
Stratejik Risk Simülasyonu — Finansal Denetçi Ajanı (FastAPI & LLM Uyumlu)

İki katmanlı mimari:
1. Kural motoru: Deterministik finansal hesaplar (burn rate, iflas riski, uyarılar)
2. LLM katmanı:
   a. Her tur sonu → Kısa "Finansal Yorum" (2-3 cümle anlık analiz)
   b. Oyun sonu    → Tam "AI Karnesi" (arkeotip, değerlendirme, not, rozetler)

Groq API yanıt vermezse veya anahtar yoksa HTTP 500 üretmeden kural tabanlı
dinamik fallback devreye girer.

Kullanım:
    from agents.financial_agent import run, run_with_meta
    from agents.financial_agent import generate_ai_scorecard, generate_ai_scorecard_with_meta

    # Her tur (yalnızca SimulationState döner — tuple riski yok):
    state = run(state)

    # FastAPI'de motor bilgisiyle birlikte:
    state, meta = run_with_meta(state)

    # Oyun sonu karne:
    scorecard_md = generate_ai_scorecard(state, history_df)
    scorecard_payload = generate_ai_scorecard_with_meta(state, history_df)
"""

from __future__ import annotations

import json
import logging
import os
import re
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

from groq import Groq

# Dosya doğrudan "python agents/financial_agent.py" ile çalıştırılırsa kök dizini ekle
if __package__ in (None, ""):
    sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from core.models import FinancialSnapshot, SimulationState

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Sabitler (Orijinal Değerler Korundu)
# ---------------------------------------------------------------------------

FIXED_COST_PER_STEP: float = 3_500.0
HOLDING_COST_RATE: float = 0.01
CRITICAL_CASH_THRESHOLD: float = 500.0
WARNING_CASH_THRESHOLD: float = 2_000.0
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
# Kural Motoru (Orijinal Formüller Korundu)
# ---------------------------------------------------------------------------

def calculate_burn_rate(state: SimulationState) -> Tuple[float, float, float, float]:
    """Toplam maliyet yükünü hesaplar: (toplam_burn, sabit, holding, reklam)."""
    fixed_cost = FIXED_COST_PER_STEP
    holding_cost = sum(p.stock_count * p.price * HOLDING_COST_RATE for p in state.products)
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
        "Düşük": "Yüksek Operasyonel Verimlilik ✅",
        "Orta": "Nakit Dengesi İzlenmeli ⚖️",
        "Yüksek": "Likidite Riski Belirgin ⚠️",
        "Kritik": "Acil Finansal Müdahale Gerekli! 🚨",
    }.get(risk_level, "Durum Analiz Ediliyor")


def assess_bankruptcy_risk(state: SimulationState, burn_rate: float) -> Tuple[float, str]:
    score = 0.0
    cash_ratio = state.current_cash / max(state.total_budget, 1.0)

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
        warnings.append(f"KRİTİK: Kasa ({state.current_cash:,.0f} TL) boşalmak üzere!")
    if burn_rate > 0 and state.current_cash < burn_rate * 2:
        warnings.append("Burn rate kasayı 2 turdan kısa sürede bitirebilir.")
    if risk_score >= 85.0:
        warnings.append("İflas riski kritik seviyede!")
    for p in state.products:
        if p.stock_count == 0:
            warnings.append(f"'{p.name}' stoku tükendi.")
    return warnings


def _build_recommendation(state: SimulationState, snapshot: FinancialSnapshot) -> str:
    if snapshot.risk_level in ("Kritik", "Yüksek"):
        return "Acil nakit koruması: Reklamları kısın ve stok alımını durdurun."
    if snapshot.risk_level == "Orta":
        return "Nakit rezervini koruyun, marjınızı artıracak fiyat hamleleri yapın."
    return "Durum sağlıklı. Stratejik büyüme yatırımları yapılabilir."


# ---------------------------------------------------------------------------
# Ortak Groq LLM Çağrı Yardımcısı
# ---------------------------------------------------------------------------

def _call_groq_text(
    system_prompt: str,
    user_prompt: str,
    max_tokens: int,
    timeout_seconds: float,
    temperature: float = 0.7,
) -> Tuple[Optional[str], Optional[str]]:
    """
    Groq API'den düz metin veya markdown yanıt alır.
    Returns: (content, error_reason)
    """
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

def _build_turn_commentary_prompt(state: SimulationState, snapshot: FinancialSnapshot) -> str:
    """Her tur sonunda gösterilecek kısa LLM yorumu için prompt."""
    products_text = "\n".join(
        f"  - {p.name}: {p.units_sold} adet satıldı, stok: {p.stock_count}, "
        f"memnuniyet: {p.satisfaction:.1f}"
        for p in state.products
    )
    end_cash = max(snapshot.cash_balance, 0.0)

    return f"""Sen bir B2B e-ticaret simülasyonunun Finansal Danışmanısın.
Aşağıdaki tur verilerini tek paragrafta (2-3 cümle) yorumla.

## Tur Verileri (Gün {state.step}/{state.max_steps})
- Kasa (Tur Sonu) : {end_cash:,.0f} TL
- Operasyonel Burn: {snapshot.burn_rate:,.0f} TL/tur
- Risk Seviyesi   : {snapshot.risk_level}
- Net Kâr         : {snapshot.net_profit:,.0f} TL
- İflas Riski     : %{snapshot.bankruptcy_risk:.0f}
- Uyarılar        : {" | ".join(snapshot.warnings) if snapshot.warnings else "Yok"}

## Ürün Durumları
{products_text}

## Kurallar
- 2-3 cümle, Türkçe, finansal danışman sesi
- Sayıları tekrar etme — içgörü üret
- Risk yüksekse uyarıcı ton, düşükse motive edici ton
- Sadece düz metin döndür, JSON yok, markdown yok

Yorumunu yaz:"""


def _get_turn_commentary(
    state: SimulationState,
    snapshot: FinancialSnapshot,
    llm_enabled: bool = True,
) -> Tuple[str, str, Optional[str]]:
    """
    Her tur için LLM'den kısa yorum alır; hata veya kapalı modda fallback döner.
    Returns: (commentary_text, engine, fallback_reason)
    """
    end_cash = max(snapshot.cash_balance, 0.0)
    fallback_text = (
        f"{snapshot.risk_level} risk seviyesinde operasyon sürdürüldü. "
        f"Burn rate {snapshot.burn_rate:,.0f} TL, kasa durumu: {end_cash:,.0f} TL. "
        f"Öneri: {_build_recommendation(state, snapshot)}"
    )

    if not llm_enabled:
        return fallback_text, "FALLBACK", "llm_disabled"

    prompt = _build_turn_commentary_prompt(state, snapshot)
    content, error_reason = _call_groq_text(
        system_prompt=(
            "Sen bir B2B stres testi simülasyonunda şirketin mali denetçisisin (CFO). "
            "Tur sonlarındaki finansal durumu inceleyip Türkçe, gerçekçi ve yapıcı tavsiyeler verirsin."
        ),
        user_prompt=prompt,
        max_tokens=LLM_TURN_MAX_TOKENS,
        timeout_seconds=LLM_TURN_TIMEOUT_SECONDS,
        temperature=0.7,
    )

    if content:
        return content, "AI", None
    return fallback_text, "FALLBACK", error_reason


# ---------------------------------------------------------------------------
# Geçmiş Veri & Derecelendirme Yardımcıları (Pandas Zorunlu Değil)
# ---------------------------------------------------------------------------

def _history_to_text(history_df: Any, state: SimulationState) -> Tuple[str, int]:
    """
    DataFrame, list[dict] veya None kabul ederek LLM'e uygun tablo metni üretir.
    Returns: (table_text, total_days)
    """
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

    # history_df boşsa veya verilmediyse state.financial_history üzerinden tablo üret
    if state.financial_history:
        rows = [
            {
                "gun": s.step,
                "kasa_tl": round(max(s.cash_balance, 0.0), 2),
                "net_kar_tl": round(s.net_profit, 2),
                "satis_adet": s.total_sales_units,
                "ciro_tl": round(s.total_revenue, 2),
                "burn_tl": round(s.burn_rate, 2),
                "reklam_tl": round(s.marketing_cost, 2),
                "iflas_riski": round(s.bankruptcy_risk, 1),
                "risk_seviyesi": s.risk_level,
            }
            for s in state.financial_history
        ]
        return json.dumps(rows, ensure_ascii=False, indent=2), len(rows)

    return "Günlük geçmiş kaydı bulunamadı.", state.step


def _compute_cumulative_sales_by_product(state: SimulationState) -> Dict[str, int]:
    """financial_history içinden ürün bazında toplam satış adetlerini toplar."""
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
    """Returns: (grade, archetype, cash_change_pct)"""
    initial_budget = max(state.total_budget, 1.0)
    cash_change_pct = round(((state.current_cash - state.total_budget) / initial_budget) * 100, 1)

    if state.bankruptcy:
        grade = "F"
    elif cash_change_pct >= 50:
        grade = "A+"
    elif cash_change_pct >= 25:
        grade = "A"
    elif cash_change_pct >= 5:
        grade = "B"
    elif cash_change_pct >= -15:
        grade = "C"
    else:
        grade = "D"

    history = state.financial_history or []
    avg_risk = (
        sum(s.bankruptcy_risk for s in history) / len(history) if history else 50.0
    )

    if avg_risk >= 65.0:
        archetype = "🦁 Cesur Riskçi"
    elif avg_risk <= 25.0 and cash_change_pct >= 0:
        archetype = "🐢 Tutucu Koruyucu"
    elif cash_change_pct >= 20.0:
        archetype = "🦊 Fırsatçı Taktisyen"
    elif cash_change_pct >= 0:
        archetype = "🦅 Dengeli Stratejist"
    else:
        archetype = "🐘 Yavaş Büyüyen"

    return grade, archetype, cash_change_pct


def _extract_grade(report_markdown: str, default_grade: str) -> str:
    """LLM çıktısındaki 'Final Notu' bölümünden harf notunu güvenli biçimde ayıklar."""
    marker = "Final Notu"
    idx = report_markdown.find(marker)
    snippet = report_markdown[idx + len(marker) :] if idx != -1 else report_markdown[-200:]
    match = re.search(
        r"(?<![A-Za-zÇĞİÖŞÜçğıöşü])(A\+|A|B|C|D|F)(?![A-Za-zÇĞİÖŞÜçğıöşü])",
        snippet,
    )
    return match.group(1) if match else default_grade


# ---------------------------------------------------------------------------
# LLM — B: Oyun Sonu AI Karnesi
# ---------------------------------------------------------------------------

def _build_scorecard_prompt(state: SimulationState, history_df: Any) -> str:
    """Simülasyon geçmişini ve final metriklerini alarak AI Karnesi prompt'u üretir."""
    table_text, total_days = _history_to_text(history_df, state)
    final_cash = state.current_cash
    initial_budget = state.total_budget
    cash_change_pct = ((final_cash - initial_budget) / max(initial_budget, 1.0)) * 100
    bankrupt = state.bankruptcy

    cumulative_sales = _compute_cumulative_sales_by_product(state)
    prod_summary = "\n".join(
        f"  - {p.name}: Toplam Satış {cumulative_sales.get(p.name, 0)} adet, "
        f"Kalan Stok {p.stock_count}, Final Memnuniyet {p.satisfaction:.1f}"
        for p in state.products
    )

    return f"""Sen deneyimli bir B2B e-ticaret finansal danışmanısın.
Aşağıdaki {total_days} günlük simülasyon verisini derinlemesine analiz et ve
profesyonel bir "Yapay Zeka Karnesi" hazırla.

## Simülasyon Özeti
- Başlangıç Bütçesi : {initial_budget:,.0f} TL
- Final Kasa        : {final_cash:,.0f} TL ({cash_change_pct:+.1f}%)
- Toplam Gün        : {total_days}
- İflas             : {"EVET ❌" if bankrupt else "HAYIR ✅"}
- Kategori          : {getattr(state, 'category', 'Bilinmiyor')}

## Ürün Performansı
{prod_summary}

## {total_days} Günlük Detaylı Veri Tablosu
{table_text}

---

## Karnenin Bölümleri (Aşağıdaki formatı TAM olarak uygula)

### 🏷️ İş İnsanı Arketipi
Kullanıcının {total_days} günlük karar örüntüsüne göre şu arketiplerden birini seç ve 2 cümleyle neden seçtiğini açıkla:
- 🦁 Cesur Riskçi | 🐢 Tutucu Koruyucu | 🦊 Fırsatçı Taktisyen | 🐘 Yavaş Büyüyen | 🦅 Dengeli Stratejist

### 📊 Genel Değerlendirme
1 paragraf (4-5 cümle). {total_days} günün genel hikayesini anlat. Dramatik ama nesnel ol.

### ✅ En Başarılı 3 Hamle
Her biri için: Gün numarası, ne yapıldı, neden başarılıydı, sayısal etkisi.

### ❌ 3 Kritik Hata
Her biri için: Gün numarası, ne yapıldı, neden hataydı, alternatif ne olabilirdi, sayısal maliyeti.

### 📈 Fiyatlandırma Stratejisi Analizi
2-3 paragraf. Fiyat kararları kriz günleriyle örtüşüyor muydu? Hangi fiyat aralığı en verimli çalıştı?

### 📦 Stok Yönetimi Analizi
2-3 paragraf. Stok tükenme günleri var mıydı? Fazla stok bağlandı mı? Optimal stok seviyesi ne olurdu?

### 📣 Reklam Verimliliği Analizi
2 paragraf. Her 1.000 TL reklamın ortalama kaç satış ürettiğini hesapla ve değerlendir.

### 🎯 Bir Sonraki {total_days} Gün İçin 5 Stratejik Öneri
Madde madde, kişiselleştirilmiş (kullanıcının hatalarına dayalı), somut ve uygulanabilir.

### 🏅 Rozetler
Aşağıdaki rozetlerden hak ettiklerini ver (her biri için kısa gerekçe):
- 🏅 "Kriz Avcısı" | 🏅 "Demir Stok" | 🏅 "Reklam Dehası" | 🏅 "Hızlı Toparlanan"
- ⚠️ "Panik Butonu" | ⚠️ "Stok Kumarbazı" | ⚠️ "Reklam İsrafçısı"

### 📊 Final Notu
Sadece bir satır: Not (A+ / A / B / C / D / F) ve 1 cümle gerekçe.

---
Raporu Türkçe, profesyonel ama samimi bir dille yaz. Genel tavsiye değil, BU kullanıcının BU verilerine özel analiz yap."""


def _build_fallback_scorecard(state: SimulationState, history_df: Any) -> str:
    """LLM kapalıyken veya API hatasında gerçek simülasyon metrikleriyle karne üretir."""
    _, total_days = _history_to_text(history_df, state)
    grade, archetype, cash_change_pct = _compute_rule_based_grade(state)
    history = state.financial_history or []

    total_sales = sum(s.total_sales_units for s in history)
    total_revenue = sum(s.total_revenue for s in history)
    total_marketing = sum(s.marketing_cost for s in history)
    total_fixed = sum(s.fixed_cost for s in history)
    total_holding = sum(s.holding_cost for s in history)
    avg_sat = (
        sum(p.satisfaction for p in state.products) / max(len(state.products), 1)
    )
    stockout_products = [p.name for p in state.products if p.stock_count == 0]
    sales_per_1k_ad = (total_sales / (total_marketing / 1000.0)) if total_marketing > 0 else 0.0

    best_day = max(history, key=lambda s: s.total_revenue, default=None)
    riskiest_day = max(history, key=lambda s: s.bankruptcy_risk, default=None)

    best_move_line = (
        f"Gün {best_day.step} tarihinde {best_day.total_sales_units} adet satış ve "
        f"{best_day.total_revenue:,.0f} TL ciro elde edilerek simülasyonun en güçlü günü yakalandı."
        if best_day
        else "Günlük satış geçmişi bulunmadığından en iyi gün hesaplanamadı."
    )
    risk_line = (
        f"Gün {riskiest_day.step} tarihinde iflas riski %{riskiest_day.bankruptcy_risk:.1f} "
        f"seviyesine çıktı (Kasa: {max(riskiest_day.cash_balance, 0.0):,.0f} TL)."
        if riskiest_day
        else "Günlük risk geçmişi sınırlı olduğu için tepe risk günü çıkarılamadı."
    )

    badges: List[str] = []
    if not state.bankruptcy and riskiest_day and riskiest_day.bankruptcy_risk >= 75:
        badges.append('- 🏅 **"Hızlı Toparlanan"**: Yüksek risk seviyesine rağmen simülasyonu iflas etmeden tamamladı.')
    if not stockout_products:
        badges.append('- 🏅 **"Demir Stok"**: Simülasyon sonunda hiçbir üründe stok sıfırlanmadı.')
    if sales_per_1k_ad >= 5:
        badges.append('- 🏅 **"Reklam Dehası"**: Her 1.000 TL reklam harcamasında güçlü satış dönüşümü sağlandı.')
    if stockout_products:
        badges.append(f'- ⚠️ **"Stok Kumarbazı"**: Şu ürünlerde stok tükendi: {", ".join(stockout_products)}.')
    if total_marketing > 0 and sales_per_1k_ad < 1.5:
        badges.append('- ⚠️ **"Reklam İsrafçısı"**: Reklam harcaması başına satış verimi düşük kaldı.')
    if not badges:
        badges.append('- 🏅 **"Kriz Avcısı"**: Dengeli bir performansla operasyon sürdürüldü.')

    return f"""*(Not: Yapay zeka analiz servisine ulaşılamadığı için bu karne kural tabanlı finansal motorla üretildi.)*

### 🏷️ İş İnsanı Arketipi
**{archetype}** — {total_days} günlük nakit değişimi ({cash_change_pct:+.1f}%) ve ortalama iflas riski profiline göre belirlendi.

### 📊 Genel Değerlendirme
İşletme {state.total_budget:,.0f} TL başlangıç bütçesiyle başladığı {total_days} günlük dönemi {state.current_cash:,.0f} TL final kasayla ({cash_change_pct:+.1f}%) tamamladı. Toplam {total_sales} adet satıştan {total_revenue:,.0f} TL ciro elde edildi; ortalama müşteri memnuniyeti {avg_sat:.1f}/10 seviyesinde gerçekleşti. Sabit giderler {total_fixed:,.0f} TL, stok tutma maliyeti {total_holding:,.0f} TL ve reklam harcaması {total_marketing:,.0f} TL olarak kayda geçti. {"Dönem iflasla sonuçlandı." if state.bankruptcy else "Şirket likiditesini koruyarak dönemi ayakta tamamladı."}

### ✅ Öne Çıkan Başarılı Nokta
- {best_move_line}
- Ortalama müşteri memnuniyeti {avg_sat:.1f}/10 seviyesinde tutuldu.

### ❌ Dikkat Gerektiren Risk Noktası
- {risk_line}
- {"Stok tükenen ürünler: " + ", ".join(stockout_products) + "." if stockout_products else "Belirgin bir stok tükenmesi yaşanmadı."}

### 📈 Fiyatlandırma & Stok Özeti
Kasa değişimi {cash_change_pct:+.1f}% olarak gerçekleşti. Sabit + holding maliyetleri toplam {total_fixed + total_holding:,.0f} TL yük oluşturduğu için yüksek marjlı ve hızlı dönen stok dengesi sonraki denemede kârlılığı belirgin artıracaktır.

### 📣 Reklam Verimliliği Analizi
Toplam {total_marketing:,.0f} TL reklam harcamasına karşılık {total_sales} adet satış üretildi. {f"Her 1.000 TL reklam harcaması ortalama {sales_per_1k_ad:.1f} adet satış getirdi." if total_marketing > 0 else "Dönem boyunca reklam bütçesi kullanılmadı."}

### 🎯 Bir Sonraki {total_days} Gün İçin Stratejik Öneriler
- Sabit ve stok tutma maliyetlerini ({total_fixed + total_holding:,.0f} TL) karşılayacak minimum günlük ciro hedefi belirleyin.
- Kritik kasa eşiği ({CRITICAL_CASH_THRESHOLD:,.0f} TL) yaklaşmadan önce reklam ve stok siparişlerini kademeli ayarlayın.
- Stok sıfırlanan ürünlerde güvenli stok tamponu bulundurun.
- Kriz günlerinde ani yüksek zam yerine sınırlı fiyat ayarlamalarını test edin.
- Aynı senaryoyu farklı fiyat/reklam dengesiyle tekrar oynayıp sonuçları kıyaslayın.

### 🏅 Rozetler
{chr(10).join(badges)}

### 📊 Final Notu
**{grade}** — {total_days} gün sonunda kasa değişimi {cash_change_pct:+.1f}% {"(iflas gerçekleşti)" if state.bankruptcy else "(likidite korundu)"}."""


def generate_ai_scorecard_with_meta(
    state: SimulationState,
    history_df: Any = None,
    llm_enabled: bool = True,
) -> Dict[str, Any]:
    """
    FastAPI ve Android için yapılandırılmış oyun sonu karnesi döndürür.
    Asla hata fırlatmaz; LLM erişilemezse kural tabanlı fallback üretir.
    """
    _, total_days = _history_to_text(history_df, state)
    rule_grade, archetype, cash_change_pct = _compute_rule_based_grade(state)

    if not llm_enabled:
        return {
            "report_markdown": _build_fallback_scorecard(state, history_df),
            "grade": rule_grade,
            "archetype": archetype,
            "cash_change_pct": cash_change_pct,
            "bankrupt": bool(state.bankruptcy),
            "total_days": total_days,
            "engine": "FALLBACK",
            "fallback_reason": "llm_disabled",
        }

    prompt = _build_scorecard_prompt(state, history_df)
    content, error_reason = _call_groq_text(
        system_prompt=(
            "Sen 15 yıllık B2B ve finans deneyimine sahip, şirketlerin yönetim kararlarını "
            "değerlendiren üst düzey bir CFO ve strateji danışmanısın. Raporlarını analitik, "
            "tarafsız ama samimi bir Türkçe ile sunarsın."
        ),
        user_prompt=prompt,
        max_tokens=LLM_SCORECARD_MAX_TOKENS,
        timeout_seconds=LLM_SCORECARD_TIMEOUT_SECONDS,
        temperature=0.7,
    )

    if content:
        return {
            "report_markdown": content,
            "grade": _extract_grade(content, rule_grade),
            "archetype": archetype,
            "cash_change_pct": cash_change_pct,
            "bankrupt": bool(state.bankruptcy),
            "total_days": total_days,
            "engine": "AI",
            "fallback_reason": None,
        }

    return {
        "report_markdown": _build_fallback_scorecard(state, history_df),
        "grade": rule_grade,
        "archetype": archetype,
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
    """
    Geriye dönük uyumlu karne fonksiyonu (doğrudan Markdown string döndürür).
    """
    result = generate_ai_scorecard_with_meta(state, history_df, llm_enabled=llm_enabled)
    return result["report_markdown"]


# ---------------------------------------------------------------------------
# RUN — Her Tur Ana Fonksiyonu
# ---------------------------------------------------------------------------

def run_with_meta(
    state: SimulationState,
    llm_enabled: bool = True,
) -> Tuple[SimulationState, Dict[str, Any]]:
    """
    Finansal ajanı çalıştırır; güncellenmiş state ve FastAPI metadata'sını döndürür.
    """
    total_burn, fixed_cost, holding_cost, marketing_cost = calculate_burn_rate(state)
    risk_score, risk_label = assess_bankruptcy_risk(state, total_burn)
    warnings = _build_warnings(state, total_burn, risk_score)

    operational_burn = round(fixed_cost + holding_cost, 2)
    new_cash = round(state.current_cash - operational_burn, 2)
    new_costs = round(state.cumulative_costs + operational_burn, 2)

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
        step=state.step,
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

    updates = {
        "current_cash": max(new_cash, 0.0),
        "cumulative_costs": new_costs,
        "bankruptcy": state.bankruptcy or new_cash <= 0,
        "is_game_over": state.is_game_over or new_cash <= 0,
        "financial_history": state.financial_history + [snapshot],
        "turn_marketing_cost": 0.0,
        "turn_inventory_cost": 0.0,
    }
    new_state = state.model_copy(update=updates)
    new_state.log_event(
        f"📊 Finansal Rapor: {snapshot.risk_level} Risk | "
        f"Operasyonel Burn: {operational_burn:,.0f} TL "
        f"(Sabit: {fixed_cost:,.0f} + Holding: {holding_cost:,.0f}) | "
        f"Reklam: {marketing_cost:,.0f} TL (önceki adımda düşüldü) | "
        f"Kasa: {max(new_cash, 0.0):,.0f} TL | "
        f"İflas Riski: %{risk_score:.0f} | Motor: {engine}"
    )

    meta = {
        "snapshot": snapshot,
        "commentary": commentary,
        "engine": engine,
        "fallback_reason": fallback_reason,
    }
    return new_state, meta


def run(state: SimulationState, llm_enabled: bool = True) -> SimulationState:
    """
    Finansal ajanı çalıştırır ve YALNIZCA güncellenmiş SimulationState döndürür
    (tuple-wrapping hatalarını önlemek için).
    """
    new_state, _ = run_with_meta(state, llm_enabled=llm_enabled)
    return new_state


def get_snapshot(state: SimulationState) -> FinancialSnapshot:
    """Anlık finansal snapshot üretir."""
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


# ---------------------------------------------------------------------------
# Terminal Testi
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s | %(message)s")

    if sys.stdout.encoding and sys.stdout.encoding.lower() != "utf-8":
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    try:
        from dotenv import load_dotenv
        load_dotenv()
    except ImportError:
        pass

    from core.game_state import init_state

    print("\n>>> Financial Agent Terminal Testi Başlatılıyor...\n")
    test_state = init_state()
    test_state, meta = run_with_meta(test_state, llm_enabled=True)
    snap = meta["snapshot"]

    print(f"Motor          : {meta['engine']} ({meta['fallback_reason']})")
    print(f"Risk           : {snap.risk_level} (%{snap.bankruptcy_risk})")
    print(f"Kasa           : {test_state.current_cash:,.2f} TL")
    print(f"Tur Yorumu     : {meta['commentary']}")

    scorecard = generate_ai_scorecard_with_meta(test_state, llm_enabled=True)
    print(f"Karne Motoru   : {scorecard['engine']} | Not: {scorecard['grade']}")
    print("\n[OK] FinancialAgent testi tamamlandı.\n")