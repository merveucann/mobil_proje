# -*- coding: utf-8 -*-
"""
agents/report_engine.py
=======================
Stratejik Risk Simülasyonu — Deterministik Rapor Üretim Motoru (FastAPI Uyumlu)

Streamlit veya LLM bağımlılığı yoktur; hızlı, deterministik ve JSON serileştirilebilir
bir AIReport nesnesi üretir.
"""

from __future__ import annotations

import os
import sys
from typing import Any, Dict, List, Tuple

# Dosya doğrudan "python agents/report_engine.py" ile çalıştırılırsa kök dizini ekle
if __package__ in (None, ""):
    sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from core.models import AIReport, SimulationState


def _is_bankrupt(state: SimulationState) -> bool:
    return bool(state.bankruptcy or state.current_cash <= 0)


def _get_step_offset(state: SimulationState) -> int:
    """financial_history 0-tabanlıysa görüntüleme için +1 kaydırır, 1-tabanlıysa 0 döner."""
    history = state.financial_history or []
    if history and history[0].step == 0:
        return 1
    return 0


def generate_report(state: SimulationState) -> AIReport:
    """Tüm simülasyon verilerini analiz ederek nihai AIReport nesnesini üretir."""
    metrics = _calculate_detailed_metrics(state)
    archetype = _determine_archetype(state, metrics)
    storyline = _create_storyline(state)
    decisions = _analyze_critical_decisions(state)
    grade, badges = _assign_grade_and_badges(state, metrics)
    strengths, weaknesses = _identify_swot(state, metrics)

    return AIReport(
        final_score=metrics["overall_score"],
        profit_loss=round(state.net_profit, 2),
        survival_days=state.step,
        feedback=_generate_global_feedback(state, archetype, grade, metrics),
        strengths=strengths,
        weaknesses=weaknesses,
        grade=grade,
        archetype=archetype,
        badges=badges,
        metrics=metrics,
        storyline=storyline,
        decisions=decisions,
    )


def _calculate_detailed_metrics(state: SimulationState) -> Dict[str, Any]:
    history = state.financial_history or []
    step_offset = _get_step_offset(state)
    bankrupt = _is_bankrupt(state)

    total_sales = sum(snap.total_sales_units for snap in history)
    total_revenue = sum(snap.total_revenue for snap in history)
    total_ad_spend = sum(snap.marketing_cost for snap in history)

    avg_satisfaction = 0.0
    if state.products:
        avg_satisfaction = sum(p.satisfaction for p in state.products) / len(state.products)

    # Her 1.000 TL reklam harcamasına düşen satış adedi
    ad_efficiency = (total_sales / total_ad_spend) * 1000.0 if total_ad_spend > 0 else 0.0

    initial_budget = max(state.total_budget, 1.0)
    growth_rate = (state.current_cash / initial_budget - 1.0) * 100.0

    # Günlük faaliyet kârı: o günkü ciro - o gün kasadan düşülen operational burn
    daily_profits = [snap.total_revenue - snap.burn_rate for snap in history]
    if daily_profits:
        best_day_profit = max(daily_profits)
        worst_day_profit = min(daily_profits)
        best_idx = daily_profits.index(best_day_profit)
        worst_idx = daily_profits.index(worst_day_profit)
        best_day = history[best_idx].step + step_offset
        worst_day = history[worst_idx].step + step_offset
    else:
        best_day_profit = 0.0
        worst_day_profit = 0.0
        best_day = 0
        worst_day = 0

    # ===== PUAN HESAPLAMA (Orijinal Dengeli Sistem) =====
    # KURAL 1: İflas = F. İflas Yok = En az D (minimum 40 baz puan).
    base = 0.0 if bankrupt else 40.0

    # Büyüme Puanı (Maks: 30)
    if growth_rate >= 100:
        growth_score = 30.0
    elif growth_rate >= 50:
        growth_score = 20.0 + (growth_rate - 50.0) * 0.2
    elif growth_rate >= 0:
        growth_score = max(3.0, growth_rate * 0.4)
    else:
        growth_score = 0.0
    growth_score = min(30.0, growth_score)

    # Müşteri Memnuniyeti (Maks: 20)
    sat_score = (avg_satisfaction / 10.0) * 20.0

    # Reklam Verimliliği Bonus Puanı (Maks: 10)
    roi_bonus = 0.0
    if ad_efficiency >= 20.0:
        roi_bonus = 10.0
    elif ad_efficiency >= 15.0:
        roi_bonus = 7.0
    elif ad_efficiency >= 10.0:
        roi_bonus = 4.0
    elif ad_efficiency >= 5.0:
        roi_bonus = 2.0

    score = base + growth_score + sat_score + roi_bonus
    if bankrupt:
        score = min(49.0, score)
    score = max(0.0, min(100.0, score))

    return {
        "final_cash": round(max(state.current_cash, 0.0), 2),
        "total_sales": int(total_sales),
        "total_revenue": round(total_revenue, 2),
        "total_ad_spend": round(total_ad_spend, 2),
        "avg_satisfaction": round(avg_satisfaction, 1),
        "ad_efficiency": round(ad_efficiency, 1),
        "best_day": int(best_day),
        "best_day_profit": round(best_day_profit, 2),
        "worst_day": int(worst_day),
        "worst_day_profit": round(worst_day_profit, 2),
        "growth_rate": round(growth_rate, 1),
        "overall_score": round(score, 1),
        "net_profit": round(state.net_profit, 2),
        "is_bankrupt": bankrupt,
    }


def _determine_archetype(state: SimulationState, metrics: Dict[str, Any]) -> str:
    if metrics["growth_rate"] > 100 and metrics["avg_satisfaction"] > 7:
        return "🦅 Dengeli Stratejist"
    if metrics["ad_efficiency"] > 5:
        return "🦁 Cesur Riskçi"
    if metrics["growth_rate"] < 20 and metrics["avg_satisfaction"] > 8:
        return "🐢 Tutucu Koruyucu"
    if metrics["best_day_profit"] > abs(metrics["worst_day_profit"]) * 2:
        return "🦊 Fırsatçı Taktisyen"
    return "🐘 Yavaş Büyüyen"


def _create_storyline(state: SimulationState) -> List[Dict[str, str]]:
    history = state.financial_history or []
    if not history:
        return []

    step_offset = _get_step_offset(state)
    bankrupt = _is_bankrupt(state)
    initial_budget = max(state.total_budget, 1.0)
    entries: List[Tuple[int, Dict[str, str]]] = []

    # 1. Başlangıç Fazı
    first_daily_profit = history[0].total_revenue - history[0].burn_rate
    entries.append((
        0,
        {
            "period": "Başlangıç Fazı",
            "title": "Pazara Giriş",
            "desc": (
                f"Simülasyona {state.total_budget:,.0f} TL sermaye ile başlandı. "
                f"İlk günde pazarın nabzı ölçülerek "
                f"{'dengeli' if first_daily_profit >= 0 else 'agresif'} bir başlangıç yapıldı."
            ),
        },
    ))

    # 2. Günlük Faaliyet Kârı Zirve ve Dip Noktaları
    if len(history) > 1:
        best_snap = max(history, key=lambda s: s.total_revenue - s.burn_rate)
        worst_snap = min(history, key=lambda s: s.total_revenue - s.burn_rate)
        best_daily = best_snap.total_revenue - best_snap.burn_rate
        worst_daily = worst_snap.total_revenue - worst_snap.burn_rate

        best_day_num = best_snap.step + step_offset
        worst_day_num = worst_snap.step + step_offset

        if best_daily > 0:
            entries.append((
                best_day_num,
                {
                    "period": f"Gün {best_day_num}: Stratejik Başarı",
                    "title": "Kârlılık Zirvesi",
                    "desc": (
                        f"Doğru operasyonel hamleler sayesinde günlük faaliyet kârı "
                        f"{best_daily:,.0f} TL seviyesine ulaştı. "
                        f"Pazar adaptasyonunun en yüksek olduğu gün oldu."
                    ),
                },
            ))

        if worst_daily < 0 and worst_day_num != best_day_num:
            entries.append((
                worst_day_num,
                {
                    "period": f"Gün {worst_day_num}: Operasyonel Darboğaz",
                    "title": "Likidite Basıncı",
                    "desc": (
                        f"Piyasa koşulları ve stratejik kararların etkisiyle günlük nakit akışında "
                        f"daralma yaşandı (Günlük Zarar: {abs(worst_daily):,.0f} TL). "
                        f"Bu gün, kriz yönetiminin test edildiği kritik bir dönemeçti."
                    ),
                },
            ))

    # 3. Kapanış / Tasfiye
    final_day_num = max(state.step, history[-1].step + step_offset)
    if bankrupt:
        entries.append((
            final_day_num + 1,
            {
                "period": f"Gün {final_day_num}: Tasfiye",
                "title": "Sürdürülebilirlik Kaybı",
                "desc": (
                    "Nakit rezervlerinin tükenmesi sonucu operasyonlar durduruldu. "
                    "Risk yönetimi ve nakit tamponu stratejilerinin yeniden değerlendirilmesi gerekiyor."
                ),
            },
        ))
    else:
        growth = (state.current_cash / initial_budget - 1.0) * 100.0
        entries.append((
            final_day_num + 1,
            {
                "period": f"Gün {final_day_num}: Kapanış",
                "title": "Performans Özeti",
                "desc": (
                    f"Simülasyon, %{growth:.1f} büyüme oranı ve {state.current_cash:,.0f} TL "
                    f"final nakit varlığı ile tamamlandı."
                ),
            },
        ))

    entries.sort(key=lambda item: item[0])
    return [card for _, card in entries]


def _analyze_critical_decisions(state: SimulationState) -> List[Dict[str, Any]]:
    history = state.financial_history or []
    if not history:
        return []

    step_offset = _get_step_offset(state)
    decisions: List[Dict[str, Any]] = []

    # 1. Kritik Gün (en düşük günlük faaliyet kârı)
    worst_snap = min(history, key=lambda s: s.total_revenue - s.burn_rate)
    worst_profit = worst_snap.total_revenue - worst_snap.burn_rate
    decisions.append({
        "day": worst_snap.step + step_offset,
        "action": "Kritik Gün",
        "reason": "Günlük faaliyet kârının (Ciro - Burn Rate) en düşük olduğu gün.",
        "impact": (
            f"Negatif - Faaliyet Kârı: {worst_profit:,.0f} TL "
            f"(Ciro: {worst_snap.total_revenue:,.0f} TL, Burn: {worst_snap.burn_rate:,.0f} TL)."
        ),
        "alternative": "Stok maliyetleri veya reklam giderleri kısılarak nakit çıkışı yavaşlatılabilirdi.",
    })

    # 2. En Başarılı Gün (en yüksek ciro)
    best_snap = max(history, key=lambda s: s.total_revenue)
    decisions.append({
        "day": best_snap.step + step_offset,
        "action": "En Başarılı Gün",
        "reason": "Günlük cironun zirve yaptığı gün.",
        "impact": f"Pozitif - {best_snap.total_revenue:,.0f} TL satış geliri elde edildi.",
        "alternative": "Bu turdaki fiyat/reklam dengesi diğer günlere uyarlanarak performans artırılabilirdi.",
    })

    # 3. İlk Stok Tükenme Günü
    out_of_stock_snap = next(
        (s for s in history if any(p.get("stock_count", 0) == 0 for p in (s.product_summary or []))),
        None,
    )
    if out_of_stock_snap:
        out_of_stock_products = [
            p.get("name", "Ürün")
            for p in (out_of_stock_snap.product_summary or [])
            if p.get("stock_count", 0) == 0
        ]
        prod_names = ", ".join(out_of_stock_products)
        decisions.append({
            "day": out_of_stock_snap.step + step_offset,
            "action": "Stok Tükenme",
            "reason": f"'{prod_names}' stokları sıfırlandı.",
            "impact": "Negatif - Karşılanamayan talep nedeniyle müşteri memnuniyeti ve gelir kaybı yaşandı.",
            "alternative": "Talep trendi önceden takip edilip zamanında stok siparişi verilebilirdi.",
        })

    decisions.sort(key=lambda x: x.get("day", 0))
    return decisions


def _assign_grade_and_badges(
    state: SimulationState,
    metrics: Dict[str, Any],
) -> Tuple[str, List[str]]:
    score = metrics["overall_score"]
    bankrupt = metrics["is_bankrupt"]

    if bankrupt:
        grade = "F"
    elif score >= 90:
        grade = "A+"
    elif score >= 80:
        grade = "A"
    elif score >= 70:
        grade = "B"
    elif score >= 60:
        grade = "C"
    else:
        # İflas yoksa minimum not D (base = 40.0 kuralıyla tutarlı)
        grade = "D"

    badges: List[str] = []
    if metrics["growth_rate"] > 150:
        badges.append("📈 Üst Düzey Büyüme")
    if metrics["avg_satisfaction"] > 8.5:
        badges.append("🤝 Müşteri Sadakati")
    if metrics["total_ad_spend"] > 0 and metrics["ad_efficiency"] >= 5.0:
        badges.append("🎯 Yüksek Reklam Verimliliği")
    if bankrupt:
        badges.append("⚠️ Finansal Sürdürülebilirlik Riski")

    return grade, badges


def _identify_swot(
    state: SimulationState,
    metrics: Dict[str, Any],
) -> Tuple[List[str], List[str]]:
    strengths: List[str] = []
    weaknesses: List[str] = []

    if metrics["avg_satisfaction"] > 7.5:
        strengths.append("Yüksek Müşteri Sadakati")
    if metrics["growth_rate"] > 50:
        strengths.append("Hızlı Büyüme Kapasitesi")
    if not strengths and not metrics["is_bankrupt"]:
        strengths.append("Operasyonel Süreklilik ve Likidite Korundu")

    if metrics["total_ad_spend"] == 0:
        weaknesses.append("Reklam Bütçesi Kullanılmadı")
    elif metrics["ad_efficiency"] < 5.0:
        weaknesses.append("Düşük Reklam Verimliliği")

    if metrics["worst_day_profit"] < -5000:
        weaknesses.append("Kriz Anında Yüksek Günlük Kayıp")
    if metrics["is_bankrupt"]:
        weaknesses.append("Nakit Akışı Kontrolü Kaybedildi")
    if not weaknesses and metrics["growth_rate"] < 50:
        weaknesses.append("Büyüme Hızı Geliştirilebilir")

    return strengths, weaknesses


def _generate_global_feedback(
    state: SimulationState,
    archetype: str,
    grade: str,
    metrics: Dict[str, Any],
) -> str:
    growth = metrics.get("growth_rate", 0.0)
    ad_eff = metrics.get("ad_efficiency", 0.0)
    total_ad_spend = metrics.get("total_ad_spend", 0.0)
    sat = metrics.get("avg_satisfaction", 0.0)
    final = metrics.get("final_cash", 0.0)
    budget = max(state.total_budget, 1.0)
    days = state.step
    bankrupt = metrics.get("is_bankrupt", _is_bankrupt(state))

    # 1. Büyüme / hayatta kalma
    if bankrupt:
        growth_line = (
            "Simülasyon iflasla sonlandı. Nakit akışını kontrol altında tutamadınız ve "
            "sermayeniz tamamen eridi. Gerçek hayatta bu tablo ciddi bir sürdürülebilirlik "
            "sorununa işaret eder."
        )
    elif growth >= 100:
        growth_line = (
            f"Sermayenizi %{growth:.1f} büyüterek {final:,.0f} TL'ye ulaştırdınız — "
            f"bu, başlangıç bütçenizin {final / budget:.1f} katı anlamına geliyor. "
            f"Kriz koşullarında bu denli güçlü bir büyüme ciddi bir yönetsel kapasite göstergesi."
        )
    elif growth >= 20:
        growth_line = (
            f"Sermayenizi %{growth:.1f} artırarak {days} günü pozitif nakitle kapattınız. "
            f"Kriz dönemini hasarsız atlatmanız, stres altında soğukkanlı karar alabildiğinizi gösteriyor."
        )
    elif growth >= 0:
        growth_line = (
            f"Sermayenizi korudunuz (%{growth:.1f} büyüme) ancak yüksek kârlılık hedeflerini "
            f"tam yakalayamadınız. Hayatta kalmak önemli bir eşik, fakat büyüme temposu artırılmalı."
        )
    else:
        growth_line = (
            f"Sermayenizin %{abs(growth):.1f}'i eridi ve simülasyon {final:,.0f} TL ile sonlandı. "
            f"Nakit yönetiminde kritik hatalar mevcut; maliyet ve fiyat dengesi yeniden kurulmalı."
        )

    # 2. Reklam verimliliği (1.000 TL reklam başına satış adedi)
    if total_ad_spend <= 0:
        roi_line = (
            "Reklam bütçesi hiç kullanılmadı. Kısa vadede nakit korundu "
            "ancak talep büyütme fırsatları masada bırakıldı."
        )
    elif ad_eff >= 20:
        roi_line = (
            f"Reklam verimliliğiniz çok güçlü: her 1.000 TL reklam harcaması ortalama "
            f"{ad_eff:.1f} adet satış üretti."
        )
    elif ad_eff >= 15:
        roi_line = (
            f"Reklam verimliliğiniz hedef bandın üzerinde: her 1.000 TL harcamada "
            f"ortalama {ad_eff:.1f} adet satış yakalandı."
        )
    elif ad_eff >= 5:
        roi_line = (
            f"Reklam verimliliğiniz orta-düşük seviyede: her 1.000 TL harcama "
            f"ortalama {ad_eff:.1f} adet satış getirdi; kampanya zamanlaması iyileştirilebilir."
        )
    else:
        roi_line = (
            f"Reklam verimliliğiniz zayıf kaldı: her 1.000 TL harcamada yalnızca "
            f"{ad_eff:.1f} adet satış oluştu. Bütçeyi talep çarpanı yüksek günlere kaydırmanız gerekir."
        )

    # 3. Müşteri memnuniyeti
    if sat >= 8.0:
        sat_line = (
            f"Müşteri memnuniyetiniz {sat:.1f}/10 ile güçlü — "
            f"bu sürdürülebilir bir müşteri tabanı oluşturduğunuzu gösteriyor."
        )
    elif sat >= 6.0:
        sat_line = (
            f"Müşteri memnuniyetiniz {sat:.1f}/10; kabul edilebilir ama "
            f"fiyat ve stok dengesiyle daha yukarı taşınabilir."
        )
    else:
        sat_line = (
            f"Müşteri memnuniyetiniz {sat:.1f}/10 ile tehlikeli bölgede. "
            f"Fiyat ve stok kararlarınız müşteri kaybına yol açtı; bu durum uzun vadede büyümeyi sınırlar."
        )

    # 4. Genel Değerlendirme
    verdicts = {
        "A+": (
            "Değerlendirme: Mükemmel bir performans. Hem kârlılık hem verimlilik hem de "
            "risk yönetimini aynı anda başardınız."
        ),
        "A": (
            "Değerlendirme: Çok güçlü bir performans. İşletmeyi kârlı tutmayı ve krizleri "
            "yönetmeyi başardınız; reklam verimliliği ve memnuniyeti birlikte optimize ederek zirveye çıkabilirsiniz."
        ),
        "B": (
            "Değerlendirme: İyi ama geliştirilebilir bir performans. Temel becerileri gösterdiniz "
            "ancak büyüme hızı veya reklam verimliliği beklentinin bir adım gerisinde kaldı."
        ),
        "C": (
            "Değerlendirme: Ortalama bir performans. Hayatta kaldınız ancak ölçeklenemediniz; "
            "fiyatlandırma, stok ve reklam dengesi üzerine ek pratik yapmanız faydalı olur."
        ),
        "D": (
            "Değerlendirme: Sınırda bir performans. İflastan kaçındınız ama nakit tamponunuz daraldı; "
            "maliyet disiplini ve kriz planlamasına ağırlık vermelisiniz."
        ),
    }
    verdict = verdicts.get(
        grade,
        (
            "Değerlendirme: İflas veya ağır sermaye kaybı yaşandı. Temel nakit akışı, "
            "stok planlaması ve risk yönetimi adımlarını yeniden kurgulamanız gerekiyor."
        ),
    )

    return f"{growth_line} {roi_line} {sat_line} {verdict}"


if __name__ == "__main__":
    if sys.stdout.encoding and sys.stdout.encoding.lower() != "utf-8":
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    from core.game_state import init_state

    print("\n>>> ReportEngine Terminal Testi Başlatılıyor...\n")
    test_state = init_state()
    report = generate_report(test_state)
    print(f"Not: {report.grade} | Puan: {report.final_score} | Arketip: {report.archetype}")
    print(f"Özet: {report.feedback}")
    print("\n[OK] ReportEngine testi tamamlandı.\n")