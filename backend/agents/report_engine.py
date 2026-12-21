# -*- coding: utf-8 -*-
"""
agents/report_engine.py
=======================
Stratejik Risk Simülasyonu — Deterministik Rapor Üretim Motoru
"""

from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP
import os
import sys
from typing import Any, Dict, List, Tuple

if __package__ in (None, ""):
    sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from core.models import AIReport, SimulationState


def _round_half_up(value: float) -> int:
    return int(Decimal(str(value)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def _fmt_tl(value: float) -> str:
    rounded = _round_half_up(value)
    sign = "-" if rounded < 0 else ""
    return f"{sign}{abs(rounded):,}".replace(",", ".") + " TL"


def _fmt_pct(value: float, digits: int = 1) -> str:
    return f"{value:.{digits}f}".replace(".", ",")


def _is_bankrupt(state: SimulationState) -> bool:
    return bool(state.bankruptcy or state.current_cash <= 0)


def _get_step_offset(state: SimulationState) -> int:
    history = state.financial_history or []
    if history and history[0].step == 0:
        return 1
    return 0


def _day_cash_flow(snap: Any) -> float:
    return float(snap.total_revenue) - float(snap.burn_rate) - float(snap.marketing_cost) - float(snap.inventory_cost)


def generate_report(state: SimulationState) -> AIReport:
    history = state.financial_history or []
    metrics = _calculate_detailed_metrics(state)
    profile = _determine_profile(state, metrics)
    storyline = _create_storyline(state)
    decisions = _analyze_critical_decisions(state)
    grade, indicators = _assign_grade_and_indicators(state, metrics)
    strengths, weaknesses = _identify_swot(state, metrics)

    return AIReport(
        final_score=metrics["overall_score"],
        profit_loss=round(state.net_profit, 2),
        survival_days=max(state.step, len(history)),
        feedback=_generate_global_feedback(state, grade, metrics),
        strengths=strengths,
        weaknesses=weaknesses,
        grade=grade,
        archetype=profile,
        badges=indicators,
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
    total_inventory_spend = sum(snap.inventory_cost for snap in history)
    total_fixed_holding = sum(snap.burn_rate for snap in history)

    avg_satisfaction = 0.0
    if state.products:
        avg_satisfaction = sum(p.satisfaction for p in state.products) / len(state.products)

    ad_efficiency = (total_sales / total_ad_spend) * 1000.0 if total_ad_spend > 0 else 0.0
    ad_cost_share_pct = (total_ad_spend / total_revenue * 100.0) if total_revenue > 0 else 0.0
    roas = (total_revenue / total_ad_spend) if total_ad_spend > 0 else 0.0

    stockout_days = sum(
        1
        for snap in history
        if any(item.get("stock_count", 0) == 0 for item in (snap.product_summary or []))
    )

    initial_budget = max(state.total_budget, 1.0)
    final_cash = max(state.current_cash, 0.0)
    growth_rate = (final_cash / initial_budget - 1.0) * 100.0

    daily_flows = [_day_cash_flow(snap) for snap in history]
    if daily_flows:
        best_day_profit = max(daily_flows)
        worst_day_profit = min(daily_flows)
        best_day = history[daily_flows.index(best_day_profit)].step + step_offset
        worst_day = history[daily_flows.index(worst_day_profit)].step + step_offset
    else:
        best_day_profit = 0.0
        worst_day_profit = 0.0
        best_day = 0
        worst_day = 0

    # Puan hesabı (toplam 100):
    # İflas yoksa baz 30; sermaye koruma/büyüme maks 35; memnuniyet maks 20; stok & maliyet disiplini maks 15
    if bankrupt:
        score = min(40.0, (avg_satisfaction / 10.0) * 15.0)
    else:
        base = 30.0
        if growth_rate >= 50:
            growth_score = 35.0
        elif growth_rate >= 20:
            growth_score = 25.0 + (growth_rate - 20.0) * (10.0 / 30.0)
        elif growth_rate >= 0:
            growth_score = 15.0 + growth_rate * 0.5
        else:
            growth_score = max(0.0, 15.0 + growth_rate * 0.5)

        sat_score = (avg_satisfaction / 10.0) * 20.0

        stock_disc = 5.0 if stockout_days == 0 else max(0.0, 5.0 - stockout_days * 2.0)
        if total_revenue <= 0:
            ad_disc = 0.0
        elif ad_cost_share_pct <= 15.0:
            ad_disc = 5.0
        elif ad_cost_share_pct <= 30.0:
            ad_disc = 2.5
        else:
            ad_disc = 0.0

        # Zarar eden işletmede maliyet/stok disiplini bonusunu sınırla
        discipline_score = min(10.0, stock_disc + ad_disc)
        if growth_rate < 0:
            discipline_score = min(5.0, discipline_score)

        # Kârla kapanan ve tüm günleri tamamlayan oyunlara ek 5 puan
        sustainability_bonus = 5.0 if growth_rate >= 0 and stockout_days == 0 else 0.0
        score = base + growth_score + sat_score + discipline_score + sustainability_bonus

    score = max(0.0, min(100.0, score))

    return {
        "final_cash": round(final_cash, 2),
        "total_sales": int(total_sales),
        "total_revenue": round(total_revenue, 2),
        "total_ad_spend": round(total_ad_spend, 2),
        "total_inventory_spend": round(total_inventory_spend, 2),
        "total_fixed_holding": round(total_fixed_holding, 2),
        "ad_cost_share_pct": round(ad_cost_share_pct, 1),
        "roas": round(roas, 2),
        "stockout_days": int(stockout_days),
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


def _determine_profile(state: SimulationState, metrics: Dict[str, Any]) -> str:
    if metrics["is_bankrupt"]:
        return "Yüksek Likidite Riski"
    growth = metrics["growth_rate"]
    sat = metrics["avg_satisfaction"]
    if growth >= 20 and sat >= 7.0:
        return "Büyüme Odaklı Yönetim"
    if growth >= 0 and sat >= 7.0:
        return "Dengeli Nakit Yönetimi"
    if growth >= 0:
        return "Temkinli Yönetim"
    if growth >= -20:
        return "Maliyet Baskısı Altında"
    return "Yüksek Sermaye Kaybı"


def _create_storyline(state: SimulationState) -> List[Dict[str, str]]:
    history = state.financial_history or []
    if not history:
        return []

    step_offset = _get_step_offset(state)
    bankrupt = _is_bankrupt(state)
    initial_budget = max(state.total_budget, 1.0)
    entries: List[Tuple[int, Dict[str, str]]] = []

    first_flow = _day_cash_flow(history[0])
    entries.append((
        0,
        {
            "period": "Başlangıç",
            "title": "Dönem Açılışı",
            "desc": (
                f"Simülasyona {_fmt_tl(state.total_budget)} sermaye ile başlandı. "
                f"İlk gün nakit akışı {_fmt_tl(first_flow)} oldu."
            ),
        },
    ))

    if len(history) > 1:
        best_snap = max(history, key=_day_cash_flow)
        worst_snap = min(history, key=_day_cash_flow)
        best_flow = _day_cash_flow(best_snap)
        worst_flow = _day_cash_flow(worst_snap)
        best_day_num = best_snap.step + step_offset
        worst_day_num = worst_snap.step + step_offset

        if best_flow > 0:
            entries.append((
                best_day_num,
                {
                    "period": f"Gün {best_day_num}",
                    "title": "En Güçlü Nakit Günü",
                    "desc": (
                        f"Günlük net nakit akışı {_fmt_tl(best_flow)} seviyesine ulaştı "
                        f"(Gelir: {_fmt_tl(best_snap.total_revenue)})."
                    ),
                },
            ))

        if worst_flow < 0 and worst_day_num != best_day_num:
            entries.append((
                worst_day_num,
                {
                    "period": f"Gün {worst_day_num}",
                    "title": "En Yüksek Nakit Çıkışı",
                    "desc": (
                        f"Günlük net nakit çıkışı {_fmt_tl(abs(worst_flow))} oldu "
                        f"(Sabit+Depo: {_fmt_tl(worst_snap.burn_rate)}, "
                        f"Stok: {_fmt_tl(worst_snap.inventory_cost)}, "
                        f"Reklam: {_fmt_tl(worst_snap.marketing_cost)})."
                    ),
                },
            ))

    final_day_num = max(state.step, history[-1].step + step_offset)
    if bankrupt:
        entries.append((
            final_day_num + 1,
            {
                "period": f"Gün {final_day_num}",
                "title": "Kapanış (İflas)",
                "desc": "Nakit rezervlerinin tükenmesi nedeniyle operasyon sona erdi.",
            },
        ))
    else:
        growth = (max(state.current_cash, 0.0) / initial_budget - 1.0) * 100.0
        entries.append((
            final_day_num + 1,
            {
                "period": f"Gün {final_day_num}",
                "title": "Dönem Kapanışı",
                "desc": (
                    f"Dönem %{_fmt_pct(growth, 1)} nakit değişimi ve "
                    f"{_fmt_tl(max(state.current_cash, 0.0))} final kasayla tamamlandı."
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

    worst_snap = min(history, key=_day_cash_flow)
    worst_flow = _day_cash_flow(worst_snap)
    decisions.append({
        "day": worst_snap.step + step_offset,
        "action": "En Düşük Nakit Akışı",
        "reason": "Günlük gider toplamının (sabit, depolama, stok, reklam) gelire göre en yüksek olduğu gün.",
        "impact": (
            f"Günlük net: {_fmt_tl(worst_flow)} "
            f"(Gelir: {_fmt_tl(worst_snap.total_revenue)})."
        ),
        "alternative": "Fiyat maliyetin üzerinde tutulup stok ve reklam harcamaları kademeli yapılabilirdi.",
    })

    best_snap = max(history, key=lambda s: s.total_revenue)
    decisions.append({
        "day": best_snap.step + step_offset,
        "action": "En Yüksek Ciro",
        "reason": "Satış gelirinin en yüksek seviyeye ulaştığı gün.",
        "impact": f"Satış geliri: {_fmt_tl(best_snap.total_revenue)}.",
        "alternative": "Aynı fiyat ve stok dengesi talep yüksek diğer günlerde de korunabilir.",
    })

    out_of_stock_snap = next(
        (s for s in history if any(p.get("stock_count", 0) == 0 for p in (s.product_summary or []))),
        None,
    )
    if out_of_stock_snap:
        prod_names = ", ".join(
            p.get("name", "Ürün")
            for p in (out_of_stock_snap.product_summary or [])
            if p.get("stock_count", 0) == 0
        )
        decisions.append({
            "day": out_of_stock_snap.step + step_offset,
            "action": "Stok Tükenmesi",
            "reason": f"'{prod_names}' stoku sıfırlandı.",
            "impact": "Karşılanamayan talep nedeniyle ek ciro fırsatı kaçırıldı.",
            "alternative": "Stok azalmadan önce güvenli miktarda takviye verilebilirdi.",
        })

    decisions.sort(key=lambda x: x.get("day", 0))
    return decisions


def _assign_grade_and_indicators(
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
        grade = "D"

    indicators: List[str] = []
    if bankrupt:
        indicators.append("Likidite Tükendi")
    else:
        if metrics["growth_rate"] >= 0:
            indicators.append("Sermaye Korundu")
        if metrics["growth_rate"] >= 20:
            indicators.append("Pozitif Büyüme")
        if metrics["stockout_days"] == 0 and metrics["total_sales"] > 0:
            indicators.append("Stok Kesintisi Yok")
        if metrics["avg_satisfaction"] >= 8.0:
            indicators.append("Yüksek Müşteri Memnuniyeti")
        if metrics["total_ad_spend"] > 0 and metrics["ad_cost_share_pct"] > 30.0:
            indicators.append("Yüksek Reklam Yükü")
        if metrics["stockout_days"] > 0:
            indicators.append("Stok Kesintisi Yaşandı")

    return grade, indicators


def _identify_swot(
    state: SimulationState,
    metrics: Dict[str, Any],
) -> Tuple[List[str], List[str]]:
    strengths: List[str] = []
    weaknesses: List[str] = []

    if metrics["growth_rate"] >= 0 and not metrics["is_bankrupt"]:
        strengths.append("Sermaye korundu ve dönem pozitif/dengeli kapandı.")
    if metrics["avg_satisfaction"] >= 7.5:
        strengths.append(f"Müşteri memnuniyeti yüksek seyretti ({metrics['avg_satisfaction']:.1f}/10).")
    if metrics["stockout_days"] == 0 and metrics["total_sales"] > 0:
        strengths.append("Dönem boyunca stok tükenmesi yaşanmadı.")
    if not strengths and not metrics["is_bankrupt"]:
        strengths.append("Operasyon iflas etmeden tamamlandı.")

    if metrics["is_bankrupt"]:
        weaknesses.append("Nakit akışı tükendiği için işletme iflas etti.")
    elif metrics["growth_rate"] < 0:
        weaknesses.append(f"Sermayede %{_fmt_pct(abs(metrics['growth_rate']), 1)} kayıp oluştu.")
    if metrics["total_ad_spend"] > 0 and metrics["ad_cost_share_pct"] > 25.0:
        weaknesses.append(f"Reklam gideri cironun %{_fmt_pct(metrics['ad_cost_share_pct'], 1)}'ine ulaştı.")
    if metrics["stockout_days"] > 0:
        weaknesses.append(f"{metrics['stockout_days']} günde stok sıfırlandığı için satış kaçırıldı.")
    if not weaknesses and metrics["growth_rate"] < 20:
        weaknesses.append("Kârlılık marjı artırılarak büyüme hızı güçlendirilebilir.")

    return strengths, weaknesses


def _generate_global_feedback(
    state: SimulationState,
    grade: str,
    metrics: Dict[str, Any],
) -> str:
    growth = metrics["growth_rate"]
    ad_spend = metrics["total_ad_spend"]
    ad_share = metrics["ad_cost_share_pct"]
    total_rev = metrics["total_revenue"]
    total_inv = metrics["total_inventory_spend"]
    total_fixed = metrics["total_fixed_holding"]
    sat = metrics["avg_satisfaction"]
    final = metrics["final_cash"]
    days = max(state.step, len(state.financial_history or []))
    bankrupt = metrics["is_bankrupt"]

    if bankrupt:
        growth_line = (
            f"İşletme {days} gün sonunda {_fmt_tl(total_rev)} satış gelirine rağmen "
            f"nakit rezervlerini tüketti."
        )
    elif growth >= 20:
        growth_line = (
            f"Sermaye %{_fmt_pct(growth, 1)} büyüyerek {_fmt_tl(final)} seviyesine ulaştı."
        )
    elif growth >= 0:
        growth_line = (
            f"Sermaye korundu (%{_fmt_pct(growth, 1)}) ve {days} gün {_fmt_tl(final)} kasayla kapandı."
        )
    else:
        growth_line = (
            f"Sermayenin %{_fmt_pct(abs(growth), 1)}'i eridi ve dönem {_fmt_tl(final)} kasayla kapandı."
        )

    expense_line = (
        f"Dönem içinde {_fmt_tl(total_rev)} gelir elde edilirken; "
        f"stok alımına {_fmt_tl(total_inv)}, reklama {_fmt_tl(ad_spend)}, "
        f"sabit ve depolama giderlerine {_fmt_tl(total_fixed)} çıkış oldu."
    )

    if ad_spend <= 0:
        ad_line = "Reklam bütçesi kullanılmadı; yalnızca organik talep üzerinden satış yapıldı."
    else:
        ad_line = f"Reklam harcaması toplam cironun %{_fmt_pct(ad_share, 1)}'ini oluşturdu."

    sat_line = f"Ortalama müşteri memnuniyeti {sat:.1f}/10 olarak kaydedildi."

    verdicts = {
        "A+": "Maliyet kontrolü, fiyatlama ve nakit yönetimi oldukça güçlü.",
        "A": "Kârlı ve dengeli bir dönem geçirildi.",
        "B": "Temel nakit dengesi sağlandı; marj optimizasyonuyla sonuç daha da iyileşebilir.",
        "C": "Sermaye büyük ölçüde korundu ancak büyüme temposu sınırlı kaldı.",
        "D": "İflas yaşanmadı ancak nakit kaybını önlemek için fiyatlama ve gider kontrolü yeniden gözden geçirilmeli.",
    }
    verdict = verdicts.get(
        grade,
        "Nakit çıkışları geliri sürekli aştığı için sürdürülebilirlik kaybedildi.",
    )

    return f"{growth_line} {expense_line} {ad_line} {sat_line} {verdict}"


if __name__ == "__main__":
    if sys.stdout.encoding and sys.stdout.encoding.lower() != "utf-8":
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    from core.game_state import init_state

    st = init_state(starting_budget=10_000, max_steps=3)
    st = st.model_copy(update={"current_cash": 7372.5, "step": 3})
    rep = generate_report(st)
    print(f"Not: {rep.grade} | Puan: {rep.final_score} | Profil: {rep.archetype}")
    print(rep.feedback)