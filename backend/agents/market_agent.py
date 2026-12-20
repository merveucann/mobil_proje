"""
agents/market_agent.py
======================
Stratejik Risk Simülasyonu — Pazar Ajanı (FastAPI & LLM Uyumlu + Kural Fallback)

Her tur/gün için iki katmanlı senaryo üretir:
1. LLM katmanı (Groq, varsayılan: openai/gpt-oss-20b, GROQ_MODEL ile değiştirilebilir)
2. Kural tabanlı motor (API anahtarı eksik veya hata durumunda deterministik fallback)

Streamlit bağımlılığı yoktur; kategori, geçmiş olaylar ve ürün listesi
doğrudan parametre veya context üzerinden geçirilir.

Kullanım:
    from agents.market_agent import MarketAgent
    agent = MarketAgent(llm_enabled=True)

    # Geriye dönük uyumlu (yalnızca MarketCondition döner):
    condition = agent.generate(step=1, context={"cash": 45000, "avg_satisfaction": 7.2})

    # FastAPI için motor bilgisiyle birlikte:
    condition, meta = agent.generate_with_meta(
        step=1,
        category="Doğal Ev Kokusu ve Bakım",
        previous_events=["Enerji Zammı"],
        available_products=["Soya Mum", "Hediye Sabun Seti", "Oda Kokusu Difüzörü"],
        context={"cash": 45000, "avg_satisfaction": 7.2},
    )
"""

from __future__ import annotations

import json
import logging
import math
import os
import random
import sys
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

from groq import Groq

# Dosya doğrudan "python agents/market_agent.py" ile çalıştırılırsa kök dizini ekle
if __package__ in (None, ""):
    sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from core.models import MarketCondition

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Sabitler (Yeni Doğal Ürün Atölyesi Teması)
# ---------------------------------------------------------------------------

PRODUCT_SOYA_MUM = "Soya Mum"
PRODUCT_SABUN = "Hediye Sabun Seti"
PRODUCT_DIFUZOR = "Oda Kokusu Difüzörü"
ALL_PRODUCTS = [PRODUCT_SOYA_MUM, PRODUCT_SABUN, PRODUCT_DIFUZOR]

LLM_MODEL: str = os.getenv("GROQ_MODEL", "openai/gpt-oss-20b")
LLM_MAX_TOKENS: int = 1600
LLM_TIMEOUT_SECONDS: float = 25.0
LLM_MAX_ATTEMPTS: int = 2
LLM_RETRY_DELAY_SECONDS: float = 0.8


# ---------------------------------------------------------------------------
# Senaryo Şablonları (Kural Motoru Fallback)
# ---------------------------------------------------------------------------

@dataclass
class ScenarioTemplate:
    event_name: str
    description: str
    risk_score_range: Tuple[float, float]
    impact_range: Tuple[float, float]
    affected_products: List[str]
    is_crisis: bool = True
    cost_note: Optional[str] = None


SCENARIO_POOL: List[ScenarioTemplate] = [
    ScenarioTemplate(
        event_name="Enerji Zammı",
        description=(
            "Elektrik ve doğalgaz fiyatları %{pct} oranında arttı. "
            "Soya wax eritme ve doğal sabun kürleme atölye maliyetleri yükseldi."
        ),
        risk_score_range=(5.0, 8.5),
        impact_range=(0.55, 0.80),
        affected_products=[PRODUCT_SOYA_MUM, PRODUCT_SABUN],
        is_crisis=True,
        cost_note="Soya Mum ve Hediye Sabun Seti üretim maliyeti bu tur için +%{pct} arttı.",
    ),
    ScenarioTemplate(
        event_name="İthal Esans ve Şişe Krizi",
        description=(
            "İthal esansiyel yağ ve cam şişe tedarikinde gecikmeler yaşanıyor. "
            "Oda kokusu difüzörü üretimi ve tedariki aksamaya başladı."
        ),
        risk_score_range=(6.0, 9.0),
        impact_range=(0.45, 0.70),
        affected_products=[PRODUCT_DIFUZOR],
        is_crisis=True,
        cost_note="Oda Kokusu Difüzörü esans ve şişe maliyeti bu tur için +%{pct} arttı.",
    ),
    ScenarioTemplate(
        event_name="Lojistik Aksaması",
        description=(
            "Liman grevleri ve karayolu tıkanıklığı nedeniyle teslimat süreleri uzadı. "
            "Cam kavanozlu mum ve difüzör kargolarında hasar oranı yükseldi."
        ),
        risk_score_range=(4.0, 7.5),
        impact_range=(0.60, 0.85),
        affected_products=[PRODUCT_SOYA_MUM, PRODUCT_DIFUZOR],
        is_crisis=True,
        cost_note="Kargo ve kırılma/iade maliyetleri bu tur için +%{pct} arttı.",
    ),
    ScenarioTemplate(
        event_name="Hammadde Fiyat Şoku",
        description=(
            "Soya wax, doğal yağ ve gliserin tedarikçileri fiyatları artırdı. "
            "El yapımı mum ve sabun üreticileri maliyet baskısıyla karşı karşıya."
        ),
        risk_score_range=(5.5, 8.0),
        impact_range=(0.50, 0.75),
        affected_products=[PRODUCT_SOYA_MUM, PRODUCT_SABUN],
        is_crisis=True,
        cost_note="Soya wax ve sabun hammaddesi maliyeti bu tur için +%{pct} arttı.",
    ),
    ScenarioTemplate(
        event_name="Rekabet Baskısı",
        description=(
            "Büyük e-ticaret platformları benzer ev kokusu ve bakım ürünlerini indirimle satışa çıkardı. "
            "Tüm ürün gruplarında fiyat rekabeti kızıştı."
        ),
        risk_score_range=(3.5, 6.5),
        impact_range=(0.65, 0.88),
        affected_products=ALL_PRODUCTS,
        is_crisis=True,
    ),
    ScenarioTemplate(
        event_name="Sürdürülebilirlik Akımı",
        description=(
            "Sosyal medyada 'Sıfır Atık Yaşam' trendi viral oldu. "
            "El yapımı, doğal ve katkısız ev bakım ürünlerine talep fırladı."
        ),
        risk_score_range=(0.5, 2.5),
        impact_range=(1.30, 1.80),
        affected_products=ALL_PRODUCTS,
        is_crisis=False,
    ),
    ScenarioTemplate(
        event_name="Ev Dekorasyonu ve Hediye Sezonu",
        description=(
            "Ev dekorasyonu ve özel gün hediye alışverişi arttı. "
            "Soya mumlar ve hediye sabun setleri vitrinlerde revaçta."
        ),
        risk_score_range=(0.5, 3.0),
        impact_range=(1.20, 1.60),
        affected_products=[PRODUCT_SOYA_MUM, PRODUCT_SABUN],
        is_crisis=False,
    ),
    ScenarioTemplate(
        event_name="Aromaterapi ve Wellness Trendi",
        description=(
            "Aromaterapi mumları ve oda kokusu difüzörü satışları artış gösterdi. "
            "Doğal ev kokusu kategorisinde yoğun talep var."
        ),
        risk_score_range=(0.5, 2.0),
        impact_range=(1.40, 2.00),
        affected_products=[PRODUCT_SOYA_MUM, PRODUCT_DIFUZOR],
        is_crisis=False,
    ),
    ScenarioTemplate(
        event_name="Mevsimsel Durgunluk",
        description=(
            "Genel tüketici harcamaları yavaşladı. "
            "Ev kokusu ve hediyelik ürün talebi pazar genelinde geri çekildi."
        ),
        risk_score_range=(2.0, 4.5),
        impact_range=(0.75, 0.95),
        affected_products=ALL_PRODUCTS,
        is_crisis=True,
    ),
    ScenarioTemplate(
        event_name="Sakin Pazar Günü",
        description=(
            "Piyasalarda olağandışı bir gelişme yaşanmadı. "
            "Tüketici davranışları normal seyrinde devam ediyor."
        ),
        risk_score_range=(0.5, 2.0),
        impact_range=(0.95, 1.10),
        affected_products=ALL_PRODUCTS,
        is_crisis=False,
    ),
]


# ---------------------------------------------------------------------------
# Yardımcı Doğrulama Fonksiyonları
# ---------------------------------------------------------------------------

def _parse_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in ("true", "1", "evet", "yes"):
            return True
        if normalized in ("false", "0", "hayır", "hayir", "no"):
            return False
    raise ValueError(f"is_crisis geçerli bir boolean değil: {value!r}")


def _sanitize_affected_products(
    raw_affected: Any,
    valid_products: List[str],
) -> List[str]:
    """LLM'in döndürdüğü ürün listesini mağazadaki gerçek ürün adlarıyla eşleştirir."""
    if not isinstance(raw_affected, list):
        return list(valid_products)

    valid_lookup = {name.strip().lower(): name for name in valid_products}
    matched: List[str] = []
    for item in raw_affected:
        if not isinstance(item, str):
            continue
        key = item.strip().lower()
        if key in valid_lookup:
            canonical = valid_lookup[key]
            if canonical not in matched:
                matched.append(canonical)
            continue
        # Kısmi eşleşme (ör. "Sabun" -> "Hediye Sabun Seti")
        for v_key, v_name in valid_lookup.items():
            if (key and (key in v_key or v_key in key)) and v_name not in matched:
                matched.append(v_name)

    return matched if matched else list(valid_products)


def _clean_cost_note(raw_note: Any) -> Optional[str]:
    if not isinstance(raw_note, str):
        return None
    cleaned = raw_note.strip()
    if cleaned.lower() in ("", "null", "none", "yok", "-"):
        return None
    return cleaned


# ---------------------------------------------------------------------------
# Kural Motoru (Fallback)
# ---------------------------------------------------------------------------

def _rule_based_generate(
    step: int,
    category: str,
    is_crisis: bool,
    previous_events: Optional[List[str]] = None,
    available_products: Optional[List[str]] = None,
    rng: Optional[random.Random] = None,
) -> Tuple[MarketCondition, Optional[str]]:
    """
    LLM başarısız olursa veya API anahtarı yoksa devreye giren senaryo motoru.
    Aynı olayların art arda tekrarlanmasını mümkün olduğunca önler.
    """
    generator = rng or random
    valid_products = list(available_products) if available_products else list(ALL_PRODUCTS)

    relevant = [
        s for s in SCENARIO_POOL
        if not s.affected_products or not category or category in s.affected_products
    ] or SCENARIO_POOL

    crises = [s for s in relevant if s.is_crisis]
    opps = [s for s in relevant if not s.is_crisis]

    candidates = crises if (is_crisis and crises) else opps if (not is_crisis and opps) else relevant

    # Daha önce kullanılmamış şablonları tercih et
    if previous_events:
        prev_set = {name.strip().lower() for name in previous_events if name}
        fresh = [s for s in candidates if s.event_name.strip().lower() not in prev_set]
        if fresh:
            candidates = fresh

    template = generator.choice(candidates)

    risk_score = round(generator.uniform(*template.risk_score_range), 2)
    impact_multiplier = round(generator.uniform(*template.impact_range), 3)
    pct = abs(round((impact_multiplier - 1.0) * 100))

    description = template.description.replace("{pct}", str(pct))
    cost_note = template.cost_note.replace("{pct}", str(pct)) if template.cost_note else None
    if cost_note:
        description = f"{description}\n📌 Maliyet Notu: {cost_note}"

    affected = [p for p in template.affected_products if p in valid_products] or list(valid_products)

    condition = MarketCondition(
        event_name=template.event_name,
        description=description,
        risk_score=risk_score,
        impact_multiplier=impact_multiplier,
        affected_products=affected,
        is_crisis=template.is_crisis,
    )
    return condition, cost_note


# ---------------------------------------------------------------------------
# LLM Prompt Fabrikası
# ---------------------------------------------------------------------------

def _build_market_prompt(
    step: int,
    category: str,
    context: Dict[str, Any],
    previous_events: List[str],
    available_products: List[str],
    is_crisis: bool,
) -> str:
    prev_text = (
        "\n".join(f"  - {e}" for e in previous_events)
        if previous_events
        else "  (Henüz geçmiş olay yok — ilk gün)"
    )
    products_text = json.dumps(available_products, ensure_ascii=False)

    cash_val = context.get("cash")
    cash = float(cash_val) if cash_val is not None else 50_000.0
    sat_val = context.get("avg_satisfaction")
    avg_sat = float(sat_val) if sat_val is not None else 7.0
    trend = str(context.get("net_profit_trend") or "bilinmiyor")

    event_type = "🔴 KRİZ (Olumsuz gelişme)" if is_crisis else "🟢 FIRSAT (Olumlu gelişme)"
    multiplier_rule = (
        "Kesinlikle 0.40 ile 0.90 arasında olmalıdır (Örn: 0.65 talep düşüşü)."
        if is_crisis
        else "Kesinlikle 1.10 ile 2.00 arasında olmalıdır (Örn: 1.45 talep patlaması)."
    )
    is_crisis_str = "true" if is_crisis else "false"

    return f"""Sen küçük bir doğal ürün atölyesinin (ev kokusu ve bakım) e-ticaret stres testi simülasyonundaki Pazar Ajanısın.
Görevin: Gün {step} için son derece yaratıcı, gerçekçi ve benzersiz bir {event_type} senaryosu üretmek.

## 🇹🇷 TÜRKİYE PAZAR BAĞLAMI (Çok önemli!)
- Tüm senaryolar Türkiye ekonomisinden ve Türkiye pazarından beslenmeli
- Gerçek Türkiye gerçeklikleri kullan: TÜİK enflasyon verileri, TCMB kararları,
  Türk e-ticaret platformları (Trendyol, Hepsiburada, N11), İstanbul/İzmir/Ankara lojistiği,
  Türkiye'nin yerel tatilleri ve bayramları (Ramazan, Kurban Bayramı, Anneler Günü, Yılbaşı vb.),
  Türkiye'nin tedarik zincirleri (Mersin limanı, gümrük süreçleri, cam ambalaj ve esans ithalatı vb.)
- Metinler tamamen Türkçe yazılmalı; senaryoyu ev kokusu, soya mum, el yapımı sabun ve oda kokusu difüzörü sektörüne odaklı tut
- Uluslararası referanslar yalnızca Türkiye'yi etkileyen küresel olaylar bağlamında (örn: esans ithalat fiyatları)

## Simülasyon Bağlamı
- Kategori        : {category or "Doğal Ev Kokusu ve Bakım Atölyesi"}
- Ürün Listesi    : {products_text}
- Mevcut Gün      : {step}
- Kasa Bakiyesi   : {cash:,.0f} TL
- Ort. Memnuniyet : {avg_sat:.1f} / 10
- Net Kâr Trendi  : {trend}

## 🚨 ASLA TEKRAR EDİLMEMESİ GEREKEN GEÇMİŞ OLAYLAR
Aşağıdaki olaylar zaten gerçekleşti. Bu olayların AYNISINI veya ÇOK BENZERİNİ üretmek KESİNLİKLE YASAKTIR:
{prev_text}

## Üretim Kuralları
1. Bu turda mutlaka bir {event_type} üretmelisin.
2. impact_multiplier: {multiplier_rule}
3. risk_score: 0.0-10.0 arası float (Krizlerde 5.0 - 9.5, Fırsatlarda 0.5 - 3.0 aralığında olsun).
4. description: 2-3 cümle, Türkçe, sürükleyici, gerçekçi ve doğal ev kokusu/bakım sektörüne uygun olmalıdır.
5. affected_products: Yalnızca yukarıdaki Ürün Listesi'nden seçilmiş birebir aynı adları kullan.
6. Yukarıdaki yasaklı listedeki olaylardan tamamen farklı, yeni bir kriz/fırsat mekaniği bul:
   Örnek fırsat: Anneler Günü hediye seti yoğunluğu, Trendyol kampanyası, kurumsal yılbaşı siparişi.

## Zorunlu JSON Çıktısı
Sadece aşağıdaki JSON'u döndür, başka hiçbir şey yazma:
{{
    "event_name": "Kısa olay adı (max 4 kelime, Türkçe)",
    "description": "Açıklayıcı Türkçe metin, Türkiye bağlamında",
    "risk_score": 6.5,
    "impact_multiplier": 0.72,
    "is_crisis": {is_crisis_str},
    "affected_products": {products_text},
    "cost_note": "Varsa maliyet etkisi, yoksa null"
}}"""


# ---------------------------------------------------------------------------
# LLM Çağrısı
# ---------------------------------------------------------------------------

def _call_llm_for_market(
    prompt: str,
    expected_is_crisis: bool,
    valid_products: List[str],
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """
    Groq API'yi çağırır ve JSON yanıtını doğrular.
    Returns: (parsed_data, error_reason)
    """
    api_key = os.getenv("GROQ_API_KEY", "").strip()
    if not api_key:
        return None, "no_api_key"

    try:
        client = Groq(
            api_key=api_key,
            timeout=LLM_TIMEOUT_SECONDS,
            max_retries=0,
        )
    except Exception as exc:
        logger.error("MarketAgent Groq client başlatılamadı: %s", exc)
        return None, "client_init_error"

    last_error: Optional[Exception] = None
    for attempt in range(1, LLM_MAX_ATTEMPTS + 1):
        try:
            response = client.chat.completions.create(
                model=os.getenv("GROQ_MODEL", LLM_MODEL),
                messages=[
                    {
                        "role": "system",
                        "content": (
                            "Sen yaratıcı, özgün ve kendini tekrar etmeyen bir doğal ev kokusu ve "
                            "bakım atölyesi e-ticaret stres testi simülasyonu oyun yöneticisisin. "
                            "Tüm senaryolar Türkiye ekonomisi ve Türk iş dünyası bağlamında geçer. "
                            "TCMB, Trendyol, Hepsiburada, yerel tedarik zincirleri ve özel hediye "
                            "dönemleri gibi gerçek Türkiye referanslarını kullan. Yalnızca Türkçe "
                            "metin ve geçerli JSON döndür."
                        ),
                    },
                    {"role": "user", "content": prompt},
                ],
                max_tokens=LLM_MAX_TOKENS,
                temperature=0.9,
            )
            raw_text = (response.choices[0].message.content or "").strip()

            start_idx = raw_text.find("{")
            end_idx = raw_text.rfind("}")
            if start_idx == -1 or end_idx == -1 or end_idx <= start_idx:
                raise ValueError("LLM yanıtında geçerli JSON nesnesi bulunamadı.")

            data = json.loads(raw_text[start_idx : end_idx + 1])
            if not isinstance(data, dict):
                raise ValueError("LLM yanıtı JSON nesnesi değil.")

            required = {"event_name", "description", "risk_score", "impact_multiplier", "is_crisis"}
            if not required.issubset(data.keys()):
                raise ValueError("JSON verisinde zorunlu alanlar eksik.")

            event_name = str(data["event_name"]).strip()
            description = str(data["description"]).strip()
            if not event_name or not description:
                raise ValueError("event_name veya description boş geldi.")

            risk_score = float(data["risk_score"])
            impact_multiplier = float(data["impact_multiplier"])
            if not math.isfinite(risk_score) or not math.isfinite(impact_multiplier):
                raise ValueError("risk_score veya impact_multiplier geçerli bir sayı değil.")

            parsed_is_crisis = _parse_bool(data["is_crisis"])
            risk_score = round(max(0.0, min(10.0, risk_score)), 2)
            impact_multiplier = round(max(0.20, min(2.50, impact_multiplier)), 3)

            # Kriz/fırsat yönü ile talep çarpanı birbiriyle çelişiyorsa yeniden dene
            if parsed_is_crisis != expected_is_crisis:
                raise ValueError("LLM istenen kriz/fırsat türüne uymadı.")
            if parsed_is_crisis and impact_multiplier >= 1.0:
                raise ValueError("Kriz senaryosunda impact_multiplier 1.0'dan küçük olmalıdır.")
            if not parsed_is_crisis and impact_multiplier < 0.95:
                raise ValueError("Fırsat senaryosunda impact_multiplier 0.95'ten küçük olamaz.")

            affected_products = _sanitize_affected_products(
                data.get("affected_products"), valid_products
            )
            cost_note = _clean_cost_note(data.get("cost_note"))

            return {
                "event_name": event_name,
                "description": description,
                "risk_score": risk_score,
                "impact_multiplier": impact_multiplier,
                "is_crisis": parsed_is_crisis,
                "affected_products": affected_products,
                "cost_note": cost_note,
            }, None

        except Exception as exc:
            last_error = exc
            logger.warning(
                "MarketAgent LLM hatası (deneme %d/%d): %s",
                attempt,
                LLM_MAX_ATTEMPTS,
                exc,
            )
            if attempt < LLM_MAX_ATTEMPTS:
                time.sleep(LLM_RETRY_DELAY_SECONDS)

    logger.error("MarketAgent LLM devre dışı bırakıldı, fallback kullanılacak: %s", last_error)
    return None, "llm_error"


# ---------------------------------------------------------------------------
# MarketAgent Sınıfı
# ---------------------------------------------------------------------------

class MarketAgent:
    """
    Pazar Ajanı — LLM destekli senaryo üreticisi (API anahtarı yoksa kural motoru fallback'li).
    FastAPI'de durumsuz kullanım için generate_with_meta() metoduna
    category, previous_events ve available_products parametreleri geçilebilir.
    """

    def __init__(
        self,
        seed: Optional[int] = None,
        crisis_weight: float = 0.55,
        llm_enabled: bool = True,
    ) -> None:
        self.crisis_weight = crisis_weight
        self.llm_enabled = llm_enabled
        self.history: List[MarketCondition] = []
        self.llm_used_count: int = 0
        self.fallback_count: int = 0
        self._rng = random.Random(seed)

    def generate_with_meta(
        self,
        step: int = 0,
        context: Optional[Dict[str, Any]] = None,
        category: Optional[str] = None,
        previous_events: Optional[List[str]] = None,
        available_products: Optional[List[str]] = None,
    ) -> Tuple[MarketCondition, Dict[str, Any]]:
        """
        Bu tur için MarketCondition ve FastAPI metadata'sı döndürür.
        """
        context = context or {}

        resolved_category = str(
            category
            if category is not None
            else context.get("category") or context.get("category_display_name") or ""
        ).strip()

        resolved_prev_events = (
            list(previous_events)
            if previous_events is not None
            else [c.event_name for c in self.history]
        )

        resolved_products = list(
            available_products
            if available_products
            else context.get("available_products") or ALL_PRODUCTS
        )

        dynamic_weight = min(0.80, self.crisis_weight + step * 0.005)
        is_crisis = self._rng.random() < dynamic_weight

        condition: Optional[MarketCondition] = None
        cost_note: Optional[str] = None
        engine = "FALLBACK"
        fallback_reason: Optional[str] = None

        # ── LLM Katmanı ──────────────────────────────────────────────────────
        if self.llm_enabled:
            prompt = _build_market_prompt(
                step=step,
                category=resolved_category,
                context=context,
                previous_events=resolved_prev_events,
                available_products=resolved_products,
                is_crisis=is_crisis,
            )
            llm_data, error_reason = _call_llm_for_market(
                prompt=prompt,
                expected_is_crisis=is_crisis,
                valid_products=resolved_products,
            )

            if llm_data:
                try:
                    cost_note = llm_data.get("cost_note")
                    description = llm_data["description"]
                    if cost_note and cost_note.lower() not in description.lower():
                        description = f"{description}\n📌 Maliyet Notu: {cost_note}"

                    condition = MarketCondition(
                        event_name=llm_data["event_name"],
                        description=description,
                        risk_score=llm_data["risk_score"],
                        impact_multiplier=llm_data["impact_multiplier"],
                        affected_products=llm_data["affected_products"],
                        is_crisis=llm_data["is_crisis"],
                    )
                    engine = "AI"
                    fallback_reason = None
                    self.llm_used_count += 1
                except Exception as exc:
                    logger.warning("MarketAgent MarketCondition parse hatası: %s", exc)
                    condition = None
                    fallback_reason = "parse_error"
            else:
                fallback_reason = error_reason
        else:
            fallback_reason = "llm_disabled"

        # ── Fallback: Kural Motoru (Çökmeyi Önler) ───────────────────────────
        if condition is None:
            condition, cost_note = _rule_based_generate(
                step=step,
                category=resolved_category,
                is_crisis=is_crisis,
                previous_events=resolved_prev_events,
                available_products=resolved_products,
                rng=self._rng,
            )
            engine = "FALLBACK"
            self.fallback_count += 1

        self.history.append(condition)

        meta: Dict[str, Any] = {
            "engine": engine,
            "fallback_reason": fallback_reason,
            "cost_note": cost_note,
            "is_crisis": condition.is_crisis,
        }
        return condition, meta

    def generate(
        self,
        step: int = 0,
        context: Optional[Dict[str, Any]] = None,
        category: Optional[str] = None,
        previous_events: Optional[List[str]] = None,
        available_products: Optional[List[str]] = None,
    ) -> MarketCondition:
        """Geriye dönük uyumlu metot — yalnızca MarketCondition döndürür."""
        condition, _ = self.generate_with_meta(
            step=step,
            context=context,
            category=category,
            previous_events=previous_events,
            available_products=available_products,
        )
        return condition

    def summary(self, condition: MarketCondition) -> str:
        tip = "🔴 KRİZ" if condition.is_crisis else "🟢 FIRSAT"
        affected = ", ".join(condition.affected_products) if condition.affected_products else "Tüm Ürünler"
        direction = "▼" if condition.impact_multiplier < 1.0 else "▲"
        pct = abs(round((condition.impact_multiplier - 1.0) * 100, 1))

        return "\n".join([
            "╔══════════════════════════════════════════╗",
            f"  {tip}  |  {condition.event_name}",
            f"  Risk Skoru    : {condition.risk_score:.1f} / 10",
            f"  Talep Çarpanı : x{condition.impact_multiplier:.3f}  ({direction} %{pct})",
            f"  Etkilenen     : {affected}",
            "──────────────────────────────────────────",
            f"  {condition.description}",
            "╚══════════════════════════════════════════╝",
        ])

    def stats(self) -> Dict[str, int]:
        return {
            "llm_used": self.llm_used_count,
            "fallback": self.fallback_count,
            "total": len(self.history),
        }


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s | %(message)s")

    if sys.stdout.encoding and sys.stdout.encoding.lower() != "utf-8":
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    try:
        from dotenv import load_dotenv
        load_dotenv()
    except ImportError:
        pass

    print("\n>>> MarketAgent Terminal Testi Başlatılıyor...\n")

    test_agent = MarketAgent(llm_enabled=True)

    for turn in range(1, 4):
        ctx = {"cash": 50_000 - turn * 5_000, "avg_satisfaction": 7.5 - turn * 0.3}
        cond, meta = test_agent.generate_with_meta(step=turn, context=ctx)
        print(f"\n[Gün {turn}] Motor: {meta['engine']} ({meta['fallback_reason']})")
        print(test_agent.summary(cond))

    print(f"\n[STATS] {test_agent.stats()}")