"""
core/models.py
==============
Stratejik Risk Simülasyonu — Pydantic Veri Modelleri (FastAPI & Android Uyumlu)

Tüm oyun durumu ve API JSON sözleşmeleri bu dosyadaki modeller üzerinden taşınır.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, ConfigDict, Field, computed_field


def _utc_now() -> datetime:
    """Saat dilimi bilgili (UTC) güncel zaman damgası döndürür."""
    return datetime.now(timezone.utc)


# ---------------------------------------------------------------------------
# PRODUCTSTATE — Ürün Envanteri
# ---------------------------------------------------------------------------

class ProductState(BaseModel):
    """Tek bir ürünün anlık durumunu temsil eder."""

    model_config = ConfigDict(extra="ignore")

    name: str = Field(..., min_length=1, description="Ürün adı")
    price: float = Field(..., gt=0, description="Birim satış fiyatı (TL)")
    stock_count: int = Field(..., ge=0, description="Mevcut stok adedi")
    cost_ratio: float = Field(
        default=0.60,
        ge=0.0,
        le=1.0,
        description="Stok alım birim maliyeti (satış fiyatının oranı, ör. 0.60 = %60)",
    )
    ad_budget: float = Field(default=0.0, ge=0.0, description="Bu ürüne ayrılan reklam bütçesi (TL)")
    units_sold: int = Field(default=0, ge=0, description="Bu adımda satılan adet")
    satisfaction: float = Field(default=7.0, ge=0.0, le=10.0, description="Müşteri memnuniyet skoru")

    @computed_field
    @property
    def revenue(self) -> float:
        """Bu adımda elde edilen gelir."""
        return round(self.price * self.units_sold, 2)


# ---------------------------------------------------------------------------
# MARKETCONDITION — Günlük Pazar Krizi / Koşulu
# ---------------------------------------------------------------------------

class MarketCondition(BaseModel):
    """Pazar ajanının her adımda ürettiği kriz veya fırsat olayını temsil eder."""

    model_config = ConfigDict(extra="ignore")

    event_name: str = Field(..., min_length=1, description="Olayın adı (örn. 'Tedarik Zinciri Krizi')")
    description: str = Field(default="", description="Olayın açıklaması")
    risk_score: float = Field(..., ge=0.0, le=10.0, description="Risk puanı (0-10 arası)")
    impact_multiplier: float = Field(
        default=1.0,
        gt=0.0,
        description="Satışlara uygulanan çarpan (< 1 → olumsuz, > 1 → olumlu)",
    )
    affected_products: List[str] = Field(
        default_factory=list,
        description="Etkilenen ürün adları listesi (boşsa tümü etkilenir)",
    )
    is_crisis: bool = Field(default=True, description="Kriz mi, fırsat mı?")


# ---------------------------------------------------------------------------
# FINANCIALSNAPSHOT — Tur Özeti
# ---------------------------------------------------------------------------

class FinancialSnapshot(BaseModel):
    """Bir tura ait finansal özetin tamamı."""

    model_config = ConfigDict(extra="ignore")

    step: int = Field(..., ge=0)
    burn_rate: float = Field(..., ge=0.0)
    holding_cost: float = Field(..., ge=0.0)
    fixed_cost: float = Field(..., ge=0.0)
    bankruptcy_risk: float = Field(..., ge=0.0, le=100.0)
    risk_level: str
    net_profit: float
    cash_ratio: float = Field(..., ge=0.0)
    cash_balance: float = 0.0
    total_sales_units: int = Field(default=0, ge=0)
    total_revenue: float = Field(default=0.0, ge=0.0)
    marketing_cost: float = Field(default=0.0, ge=0.0)
    inventory_cost: float = Field(default=0.0, ge=0.0)
    product_summary: List[Dict[str, Any]] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)
    recommendation: str = ""
    metaphor: str = ""


# ---------------------------------------------------------------------------
# AIREPORT — Oyun Sonu AI Karnesi
# ---------------------------------------------------------------------------

class AIReport(BaseModel):
    """Finansal danışman ajanının veya rapor motorunun oyun sonunda ürettiği rapor."""

    model_config = ConfigDict(extra="ignore")

    final_score: float = Field(..., ge=0.0, le=100.0, description="Genel başarı puanı (0-100)")
    profit_loss: float = Field(..., description="Toplam kâr / zarar (TL)")
    survival_days: int = Field(..., ge=0, description="Hayatta kalınan gün sayısı")
    feedback: str = Field(..., description="Metin bazlı değerlendirme")
    strengths: List[str] = Field(default_factory=list, description="Güçlü yönler")
    weaknesses: List[str] = Field(default_factory=list, description="Zayıf yönler")
    grade: str = Field(default="F", description="Harf notu (A+, A, B, C, D, F)")
    archetype: str = Field(default="", description="İş İnsanı Arketipi")
    badges: List[str] = Field(default_factory=list, description="Kazanılan rozetler")
    metrics: Dict[str, Any] = Field(default_factory=dict, description="Detaylı metrikler")
    storyline: List[Dict[str, Any]] = Field(default_factory=list, description="Günlük hikaye akışı")
    decisions: List[Dict[str, Any]] = Field(default_factory=list, description="Kritik karar analizleri")
    generated_at: datetime = Field(
        default_factory=_utc_now,
        description="Raporun oluşturulduğu UTC zamanı",
    )


# ---------------------------------------------------------------------------
# SIMULATIONSTATE — Ana Oyun Durumu
# ---------------------------------------------------------------------------

class SimulationState(BaseModel):
    """
    Simülasyonun tüm anlık durumunu tutan ana model.
    FastAPI JSON istek/yanıtları ve Android istemcisi bu şema üzerinden haberleşir.
    """

    model_config = ConfigDict(extra="ignore")

    # — Kimlik / Bağlam —
    category: Optional[str] = Field(
        default=None,
        description="Seçilen mağaza/sektör kategorisi (opsiyonel)",
    )
    reference_prices: Dict[str, float] = Field(
        default_factory=dict,
        description="Fiyat hassasiyeti hesabı için başlangıç referans fiyatları",
    )

    # — Zaman —
    step: int = Field(default=0, ge=0, description="Mevcut gün / tur sayısı")
    max_steps: int = Field(default=30, ge=1, description="Toplam oyun süresi (gün)")

    # — Finansal —
    total_budget: float = Field(default=100_000.0, gt=0, description="Başlangıç bütçesi (TL)")
    current_cash: float = Field(default=100_000.0, description="Güncel nakit varlık (TL)")
    cumulative_revenue: float = Field(default=0.0, ge=0.0, description="Toplam kümülatif gelir (TL)")
    cumulative_costs: float = Field(default=0.0, ge=0.0, description="Toplam kümülatif gider (TL)")

    # — Ürünler —
    products: List[ProductState] = Field(
        default_factory=list,
        description="Envanterdeki tüm ürünlerin listesi",
    )

    # — Pazar —
    current_market_condition: Optional[MarketCondition] = Field(
        default=None,
        description="Bu adımdaki aktif pazar koşulu / krizi",
    )
    market_history: List[MarketCondition] = Field(
        default_factory=list,
        description="Geçmiş pazar koşulları kaydı",
    )
    financial_history: List[FinancialSnapshot] = Field(
        default_factory=list,
        description="Geçmiş finansal raporlar kaydı",
    )

    # — Adım Harcamaları (Turn Costs) —
    turn_marketing_cost: float = Field(default=0.0, ge=0.0, description="Bu adımda harcanan reklam bütçesi")
    turn_inventory_cost: float = Field(default=0.0, ge=0.0, description="Bu adımda harcanan stok alım maliyeti")

    # — Oyun Durumu —
    is_game_over: bool = Field(default=False, description="Oyun bitti mi?")
    bankruptcy: bool = Field(default=False, description="İflas gerçekleşti mi?")
    win: bool = Field(default=False, description="Hedef bütçeye ulaşıldı mı?")

    generated_at: datetime = Field(
        default_factory=_utc_now,
        description="Simülasyonun başlatıldığı UTC zamanı",
    )

    # — Nihai Rapor —
    ai_report: Optional[AIReport] = Field(
        default=None,
        description="Oyun sonu AI karnesi (sadece is_game_over=True olduğunda dolu)",
    )

    # — Log —
    event_log: List[str] = Field(
        default_factory=list,
        description="Oyun boyunca gerçekleşen önemli olayların metin kaydı",
    )

    @computed_field
    @property
    def net_profit(self) -> float:
        """Toplam kâr = Toplam Gelir − Toplam Gider."""
        return round(self.cumulative_revenue - self.cumulative_costs, 2)

    @computed_field
    @property
    def days_remaining(self) -> int:
        """Kalan gün sayısı."""
        return max(0, self.max_steps - self.step)

    def log_event(self, message: str) -> None:
        """Olay kaydına yeni bir mesaj ekler."""
        timestamp = f"[Gün {self.step + 1:02d}]"
        self.event_log.append(f"{timestamp} {message}")