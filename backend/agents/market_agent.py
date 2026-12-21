"""
agents/market_agent.py
======================
Stratejik Risk Simülasyonu — Pazar Ajanı (Tek ve Çoklu Kategori Uyumlu)

Her tur/gün için iki katmanlı senaryo üretir:
1. LLM katmanı (Groq, varsayılan: openai/gpt-oss-20b, GROQ_MODEL ile değiştirilebilir)
2. Kural tabanlı motor (API anahtarı eksik veya hata durumunda deterministik fallback)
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
# Sabitler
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


# Tek kategori modunda seçilen ürüne özel senaryo havuzu
CATEGORY_SCENARIOS: Dict[str, List[ScenarioTemplate]] = {
    PRODUCT_SOYA_MUM: [
        ScenarioTemplate(
            event_name="Soya Wax İthalat Krizi",
            description=(
                "Gümrükteki gecikme ve kur artışı nedeniyle soya wax tedariki yavaşladı. "
                "El dökümü mum üretim maliyetleri ve teslim süreleri baskı altında."
            ),
            risk_score_range=(6.0, 9.0),
            impact_range=(0.55, 0.78),
            affected_products=[PRODUCT_SOYA_MUM],
            is_crisis=True,
            cost_note="Soya wax hammadde fiyatı bu turda +%{pct} arttı.",
        ),
        ScenarioTemplate(
            event_name="Cam Kavanoz Kırılma Artışı",
            description=(
                "Şehirler arası aktarma merkezlerinde yaşanan yoğunluk nedeniyle "
                "cam kavanozlu soya mum gönderilerinde hasar ve iade oranı yükseldi."
            ),
            risk_score_range=(5.0, 8.0),
            impact_range=(0.60, 0.82),
            affected_products=[PRODUCT_SOYA_MUM],
            is_crisis=True,
            cost_note="Koruyucu ambalaj ve iade gideri bu turda +%{pct} arttı.",
        ),
        ScenarioTemplate(
            event_name="Enerji Maliyeti Artışı",
            description=(
                "Atölye elektrik tarifelerindeki artış nedeniyle mum eritme ve "
                "döküm aşamasındaki operasyon giderleri yükseldi."
            ),
            risk_score_range=(4.5, 7.5),
            impact_range=(0.62, 0.85),
            affected_products=[PRODUCT_SOYA_MUM],
            is_crisis=True,
            cost_note="Atölye enerji maliyeti bu turda +%{pct} arttı.",
        ),
        ScenarioTemplate(
            event_name="Fitil Tedarik Gecikmesi",
            description=(
                "Pamuklu ve ahşap mum fitili tedarikçisinin sevkiyatı bir gün ertelendi. "
                "Yeni parti üretiminde geçici darboğaz oluştu."
            ),
            risk_score_range=(4.5, 7.0),
            impact_range=(0.65, 0.86),
            affected_products=[PRODUCT_SOYA_MUM],
            is_crisis=True,
        ),
        ScenarioTemplate(
            event_name="Pazaryeri İndirim Savaşı",
            description=(
                "Büyük e-ticaret sitelerinde rakip mum markaları agresif kupon "
                "kampanyası başlattı. Fiyat duyarlı müşteriler karşılaştırma yapıyor."
            ),
            risk_score_range=(4.0, 6.8),
            impact_range=(0.65, 0.88),
            affected_products=[PRODUCT_SOYA_MUM],
            is_crisis=True,
        ),
        ScenarioTemplate(
            event_name="Butik Kafe Toplu Siparişi",
            description=(
                "İstanbul ve Ankara'daki bağımsız kafelerden masaüstü soya mum için "
                "toplu teklif talepleri geldi. Haftalık talep beklentinin üzerine çıktı."
            ),
            risk_score_range=(1.0, 2.8),
            impact_range=(1.30, 1.75),
            affected_products=[PRODUCT_SOYA_MUM],
            is_crisis=False,
        ),
        ScenarioTemplate(
            event_name="Kış Akşamı Ev Trendi",
            description=(
                "Sosyal medyada doğal soya mum ve loş ev atmosferi paylaşımları "
                "hızla yayıldı. Mağaza ziyaretleri ve sepet dönüşümü yükseldi."
            ),
            risk_score_range=(0.8, 2.5),
            impact_range=(1.25, 1.65),
            affected_products=[PRODUCT_SOYA_MUM],
            is_crisis=False,
        ),
        ScenarioTemplate(
            event_name="Dengeli Pazar Günü",
            description=(
                "Mum kategorisinde olağandışı bir tedarik veya fiyat dalgalanması yok. "
                "Müşteri trafiği olağan seyrinde ilerliyor."
            ),
            risk_score_range=(0.8, 2.0),
            impact_range=(0.98, 1.15),
            affected_products=[PRODUCT_SOYA_MUM],
            is_crisis=False,
        ),
    ],
    PRODUCT_SABUN: [
        ScenarioTemplate(
            event_name="Doğal Yağ ve Gliserin Zammı",
            description=(
                "Zeytinyağı, hindistan cevizi yağı ve bitkisel gliserin tedarikçileri "
                "yeni fiyat listesini açıkladı. Sabun setlerinde maliyet baskısı arttı."
            ),
            risk_score_range=(5.5, 8.5),
            impact_range=(0.55, 0.80),
            affected_products=[PRODUCT_SABUN],
            is_crisis=True,
            cost_note="Yağ ve gliserin tedarik maliyeti bu turda +%{pct} arttı.",
        ),
        ScenarioTemplate(
            event_name="Kraft Kutu Ambalaj Sıkıntısı",
            description=(
                "Hediye kutusu üreten yerel matbaada kağıt hammaddesi beklendiği için "
                "özel tasarım sabun kutularında teslimat aksadı."
            ),
            risk_score_range=(4.5, 7.5),
            impact_range=(0.60, 0.84),
            affected_products=[PRODUCT_SABUN],
            is_crisis=True,
            cost_note="Hediye kutu ve paketleme gideri bu turda +%{pct} arttı.",
        ),
        ScenarioTemplate(
            event_name="Nem ve Kürleme Aksaklığı",
            description=(
                "Havadaki yüksek nem nedeniyle soğuk proses sabunların kürleme süresi "
                "uzadı. Satışa hazır raf stoku planlanandan yavaş yenileniyor."
            ),
            risk_score_range=(4.5, 7.2),
            impact_range=(0.64, 0.86),
            affected_products=[PRODUCT_SABUN],
            is_crisis=True,
        ),
        ScenarioTemplate(
            event_name="Kozmetik Zinciri Kampanyası",
            description=(
                "Ulusal kozmetik zincirleri hediye bakım setlerinde büyük indirim "
                "başlattı. El yapımı sabun segmentinde fiyat karşılaştırması arttı."
            ),
            risk_score_range=(4.0, 7.0),
            impact_range=(0.62, 0.87),
            affected_products=[PRODUCT_SABUN],
            is_crisis=True,
        ),
        ScenarioTemplate(
            event_name="Kargo Teslimat Gecikmesi",
            description=(
                "Bölgesel kargo dağıtım merkezindeki yoğunluk hediye amaçlı siparişlerin "
                "zamanında ulaşmasını zorlaştırdı; sepet terk oranları hafif yükseldi."
            ),
            risk_score_range=(4.0, 6.5),
            impact_range=(0.68, 0.88),
            affected_products=[PRODUCT_SABUN],
            is_crisis=True,
        ),
        ScenarioTemplate(
            event_name="Hediye Seti Sezon Yoğunluğu",
            description=(
                "Özel gün ve ziyaret alışverişlerinin artmasıyla çoklu doğal sabun "
                "kutularına talep belirgin şekilde yükseldi."
            ),
            risk_score_range=(0.8, 2.5),
            impact_range=(1.30, 1.72),
            affected_products=[PRODUCT_SABUN],
            is_crisis=False,
        ),
        ScenarioTemplate(
            event_name="Kurumsal Hediye Siparişi",
            description=(
                "Çeşitli şirketlerden çalışan ve müşteri hediyesi için doğal sabun "
                "seti talepleri geldi. Günlük sipariş adedi normalin üzerinde."
            ),
            risk_score_range=(1.0, 2.6),
            impact_range=(1.25, 1.68),
            affected_products=[PRODUCT_SABUN],
            is_crisis=False,
        ),
        ScenarioTemplate(
            event_name="Sıfır Atık Bakım Trendi",
            description=(
                "Plastiksiz banyo ve doğal içerikli bakım paylaşımları ilgi gördü. "
                "Hediye sabun setlerine yeni müşteri akışı arttı."
            ),
            risk_score_range=(0.6, 2.2),
            impact_range=(1.20, 1.55),
            affected_products=[PRODUCT_SABUN],
            is_crisis=False,
        ),
    ],
    PRODUCT_DIFUZOR: [
        ScenarioTemplate(
            event_name="İthal Esans ve Kur Artışı",
            description=(
                "Esansiyel yağ ithalatındaki kur farkı nedeniyle oda kokusu difüzörü "
                "hammadde fiyatları yükseldi. Premium segmentte marj baskısı oluştu."
            ),
            risk_score_range=(6.2, 9.2),
            impact_range=(0.50, 0.76),
            affected_products=[PRODUCT_DIFUZOR],
            is_crisis=True,
            cost_note="İthal esans maliyeti bu turda +%{pct} arttı.",
        ),
        ScenarioTemplate(
            event_name="Cam Şişe Gümrük Gecikmesi",
            description=(
                "Mersin limanındaki konteyner yoğunluğu yüzünden kalın tabanlı difüzör "
                "şişelerinin teslimi sarktı. Stok yenileme hızı düştü."
            ),
            risk_score_range=(5.8, 8.8),
            impact_range=(0.54, 0.78),
            affected_products=[PRODUCT_DIFUZOR],
            is_crisis=True,
            cost_note="Ambalaj ve depolama gideri bu turda +%{pct} arttı.",
        ),
        ScenarioTemplate(
            event_name="Rattan Çubuk Tedarik Krizi",
            description=(
                "Doğal rattan çubuk tedarikçisi sınırlı stok ayırdı. Siparişlerde "
                "tamamlayıcı set maliyeti arttı."
            ),
            risk_score_range=(4.8, 7.6),
            impact_range=(0.62, 0.85),
            affected_products=[PRODUCT_DIFUZOR],
            is_crisis=True,
        ),
        ScenarioTemplate(
            event_name="Taşıma Hasarı ve İade Artışı",
            description=(
                "Sıvı sızıntısı ve kırılan şişe şikayetleri nedeniyle kargo iade "
                "oranında geçici bir artış görüldü."
            ),
            risk_score_range=(5.0, 8.0),
            impact_range=(0.60, 0.84),
            affected_products=[PRODUCT_DIFUZOR],
            is_crisis=True,
            cost_note="Sızdırmaz paketleme maliyeti bu turda +%{pct} arttı.",
        ),
        ScenarioTemplate(
            event_name="Büyük Marka İndirim Baskısı",
            description=(
                "İthal oda kokusu markaları online pazaryerlerinde dönemsel indirime "
                "gitti. Yüksek fiyatlı difüzör talebi yavaşladı."
            ),
            risk_score_range=(4.2, 7.0),
            impact_range=(0.64, 0.86),
            affected_products=[PRODUCT_DIFUZOR],
            is_crisis=True,
        ),
        ScenarioTemplate(
            event_name="Otel ve Ofis Toplu Talebi",
            description=(
                "Butik oteller ve paylaşımlı ofisler lobi kokulandırması için yüksek "
                "adetli oda kokusu difüzörü siparişi verdi."
            ),
            risk_score_range=(0.9, 2.6),
            impact_range=(1.32, 1.80),
            affected_products=[PRODUCT_DIFUZOR],
            is_crisis=False,
        ),
        ScenarioTemplate(
            event_name="Aromaterapi ve Ev Yenileme",
            description=(
                "Ev dekorasyonu hesaplarında çubuklu oda kokuları öne çıktı. "
                "Organik aramalar ve sipariş dönüşümleri artış gösterdi."
            ),
            risk_score_range=(0.8, 2.4),
            impact_range=(1.25, 1.65),
            affected_products=[PRODUCT_DIFUZOR],
            is_crisis=False,
        ),
        ScenarioTemplate(
            event_name="Dengeli Pazar Günü",
            description=(
                "Oda kokusu segmentinde tedarik ve talep dengesi korunuyor. "
                "Mevcut fiyat seviyeleri müşteriler tarafından olağan karşılanıyor."
            ),
            risk_score_range=(0.7, 2.0),
            impact_range=(0.98, 1.15),
            affected_products=[PRODUCT_DIFUZOR],
            is_crisis=False,
        ),
    ],
}

# Çoklu ürün modu (eski kayıtlar ve genel testler için korundu)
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
        cost_note="Üretim maliyeti bu tur için +%{pct} arttı.",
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
        cost_note="Oda Kokusu Difüzörü maliyeti bu tur için +%{pct} arttı.",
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
        cost_note="Kargo ve iade maliyetleri bu tur için +%{pct} arttı.",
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
            "Sosyal medyada 'Sıfır Atık Yaşam' trendi öne çıktı. "
            "El yapımı, doğal ve katkısız ev bakım ürünlerine talep arttı."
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
            "Soya mumlar ve hediye sabun setleri revaçta."
        ),
        risk_score_range=(0.5, 3.0),
        impact_range=(1.20, 1.60),
        affected_products=[PRODUCT_SOYA_MUM, PRODUCT_SABUN],
        is_crisis=False,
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
    if len(valid_products) == 1:
        return list(valid_products)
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


def _resolve_single_pool(valid_products: List[str], category: str) -> Optional[List[ScenarioTemplate]]:
    """Tek kategori seçildiğinde ilgili ürüne özel senaryo listesini döndürür."""
    target = valid_products[0] if len(valid_products) == 1 else category
    target_lower = target.strip().lower()
    for name, pool in CATEGORY_SCENARIOS.items():
        if name.strip().lower() == target_lower:
            return pool
    return None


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
    generator = rng or random
    valid_products = list(available_products) if available_products else list(ALL_PRODUCTS)

    single_pool = _resolve_single_pool(valid_products, category)
    if single_pool:
        relevant = single_pool
    else:
        relevant = [
            s for s in SCENARIO_POOL
            if not s.affected_products or not category or category in s.affected_products
        ] or SCENARIO_POOL

    crises = [s for s in relevant if s.is_crisis]
    opps = [s for s in relevant if not s.is_crisis]

    candidates = crises if (is_crisis and crises) else opps if (not is_crisis and opps) else relevant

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

    event_type = "KRİZ (olumsuz gelişme)" if is_crisis else "FIRSAT (olumlu gelişme)"
    multiplier_rule = (
        "Kesinlikle 0.45 ile 0.90 arasında olmalıdır (örnek: 0.72 talep düşüşü)."
        if is_crisis
        else "Kesinlikle 1.10 ile 1.90 arasında olmalıdır (örnek: 1.40 talep artışı)."
    )
    is_crisis_str = "true" if is_crisis else "false"

    single_focus_rule = ""
    if len(available_products) == 1:
        focus_name = available_products[0]
        single_focus_rule = (
            f"\n## Tek Kategori Odağı (Zorunlu)\n"
            f"- Bu işletme YALNIZCA \"{focus_name}\" ürününe odaklanır.\n"
            f"- Başka ürün kategorilerinden (diğer atölye ürünlerinden) bahsetme.\n"
            f"- Olayın adı, açıklaması, hammaddesi, ambalajı ve maliyet notu doğrudan "
            f"\"{focus_name}\" üretimine ve satışına ait olsun.\n"
            f"- affected_products alanında yalnızca [\"{focus_name}\"] bulunmalıdır.\n"
        )

    return f"""Sen küçük bir doğal ürün atölyesinin e-ticaret stres testi simülasyonundaki Pazar Ajanısın.
Görevin: Gün {step} için gerçekçi ve benzersiz bir {event_type} senaryosu üretmek.

## Türkiye Pazar Bağlamı
- Senaryolar Türkiye ekonomisi ve Türk e-ticaret gerçekliğine dayanmalı.
- Örnek referanslar: enflasyon/kur hareketleri, pazaryerleri (Trendyol, Hepsiburada, N11), İstanbul/İzmir/Ankara lojistiği, Mersin limanı, özel hediye dönemleri, hammadde ve ambalaj tedarikçileri.
- Tüm metinler sade, doğal Türkçe olsun; hiçbir emoji kullanma.
{single_focus_rule}
## Simülasyon Bağlamı
- Kategori        : {category or "Doğal Ev Kokusu ve Bakım Atölyesi"}
- Ürün Listesi    : {products_text}
- Mevcut Gün      : {step}
- Kasa Bakiyesi   : {cash:,.0f} TL
- Ort. Memnuniyet : {avg_sat:.1f} / 10
- Net Kâr Trendi  : {trend}

## Tekrar Edilmeyecek Geçmiş Olaylar
{prev_text}

## Üretim Kuralları
1. Bu turda mutlaka bir {event_type} üret.
2. impact_multiplier: {multiplier_rule}
3. risk_score: 0.0-10.0 arası float (Krizlerde 5.0 - 9.0, Fırsatlarda 0.8 - 3.0 aralığında).
4. description: 2 kısa ve net Türkçe cümle; gereksiz abartı ve emoji yok.
5. cost_note: Varsa kısa tek cümle maliyet etkisi (emoji yok), yoksa null.
6. affected_products: Yalnızca yukarıdaki Ürün Listesi'ndeki birebir adları kullan.

Sadece aşağıdaki JSON nesnesini döndür, başka hiçbir şey yazma:
{{
    "event_name": "Kısa olay adı (max 4 kelime)",
    "description": "Açıklayıcı kısa Türkçe metin.",
    "risk_score": 6.5,
    "impact_multiplier": 0.72,
    "is_crisis": {is_crisis_str},
    "affected_products": {products_text},
    "cost_note": null
}}"""


# ---------------------------------------------------------------------------
# LLM Çağrısı
# ---------------------------------------------------------------------------

def _call_llm_for_market(
    prompt: str,
    expected_is_crisis: bool,
    valid_products: List[str],
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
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

    focus = valid_products[0] if len(valid_products) == 1 else "doğal ev kokusu ve bakım atölyesi"
    last_error: Optional[Exception] = None

    for attempt in range(1, LLM_MAX_ATTEMPTS + 1):
        try:
            response = client.chat.completions.create(
                model=os.getenv("GROQ_MODEL", LLM_MODEL),
                messages=[
                    {
                        "role": "system",
                        "content": (
                            f"Sen {focus} odaklı bir Türkiye e-ticaret stres testi "
                            "simülasyonunun Pazar Ajanısın. Gerçekçi, kısa, emojisiz "
                            "Türkçe metin ve yalnızca geçerli JSON döndür."
                        ),
                    },
                    {"role": "user", "content": prompt},
                ],
                max_tokens=LLM_MAX_TOKENS,
                temperature=0.85,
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
                    condition = MarketCondition(
                        event_name=llm_data["event_name"],
                        description=llm_data["description"],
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
        condition, _ = self.generate_with_meta(
            step=step,
            context=context,
            category=category,
            previous_events=previous_events,
            available_products=available_products,
        )
        return condition

    def summary(self, condition: MarketCondition) -> str:
        tip = "KRIZ" if condition.is_crisis else "FIRSAT"
        affected = ", ".join(condition.affected_products) if condition.affected_products else "Tüm Ürünler"
        direction = "-" if condition.impact_multiplier < 1.0 else "+"
        pct = abs(round((condition.impact_multiplier - 1.0) * 100, 1))
        return "\n".join([
            f"[{tip}] {condition.event_name}",
            f"  Risk Skoru    : {condition.risk_score:.1f} / 10",
            f"  Talep Çarpanı : x{condition.impact_multiplier:.3f} ({direction}%{pct})",
            f"  Etkilenen     : {affected}",
            f"  {condition.description}",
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

    print("\n>>> MarketAgent Tek Kategori Testi\n")
    test_agent = MarketAgent(llm_enabled=True)
    for prod in ALL_PRODUCTS:
        cond, meta = test_agent.generate_with_meta(
            step=1,
            category=prod,
            available_products=[prod],
            context={"cash": 100_000, "avg_satisfaction": 7.5},
        )
        print(f"\n[{prod}] Motor: {meta['engine']} ({meta['fallback_reason']})")
        print(test_agent.summary(cond))
        if meta["cost_note"]:
            print(f"  Maliyet Notu  : {meta['cost_note']}")
    print(f"\n[STATS] {test_agent.stats()}")