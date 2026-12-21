// src/app/finance.tsx — Sade finans özeti, nakit akışı grafiği ve gün gün döküm
import { useRouter } from 'expo-router';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Colors } from '@/constants/theme';
import { useSimulation } from '@/context/simulation-context';
import type { FinancialSnapshot } from '@/types/simulation';
import {
  formatPercent,
  formatSignedTL,
  formatTL,
  statusLabel,
} from '@/utils/format';

function readNumber(snap: FinancialSnapshot | null, keys: string[]): number | null {
  if (!snap) return null;
  for (const key of keys) {
    const val = snap[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim() !== '') {
      const parsed = Number(val);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function readString(snap: FinancialSnapshot | null, keys: string[]): string | null {
  if (!snap) return null;
  for (const key of keys) {
    const val = snap[key];
    if (typeof val === 'string' && val.trim() !== '') return val.trim();
  }
  return null;
}

function formatCompactTL(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) {
    return `${sign}${(abs / 1_000_000).toFixed(1).replace('.', ',')}M`;
  }
  if (abs >= 1_000) {
    return `${sign}${Math.round(abs / 1_000)}k`;
  }
  return `${sign}${Math.round(abs)}`;
}

export default function FinanceScreen() {
  const scheme = useColorScheme();
  const c = Colors[scheme === 'dark' ? 'dark' : 'light'];
  const router = useRouter();
  const { state, lastDay } = useSimulation();

  const riskBadgeColor = (level: string | null) => {
    if (!level) return c.primary;
    const n = level.toLowerCase();
    if (n.includes('yüksek') || n.includes('yuksek') || n.includes('kritik') || n.includes('high')) {
      return c.danger;
    }
    if (n.includes('orta') || n.includes('medium')) return c.accent;
    return c.success;
  };

  if (!state) {
    return (
      <SafeAreaView
        edges={Platform.OS === 'web' ? ['left', 'right', 'bottom'] : ['top', 'left', 'right', 'bottom']}
        style={{ flex: 1, backgroundColor: c.background, justifyContent: 'center', padding: 20 }}
      >
        <View style={[styles.emptyBox, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
          <Text style={[styles.sectionTitle, { color: c.text }]}>Aktif simülasyon yok</Text>
          <Text style={[styles.helperText, { color: c.textSecondary, textAlign: 'center' }]}>
            Finansal dökümü ve nakit grafiğini görmek için Oyunlar sekmesinden bir oyun açın.
          </Text>
          <Pressable
            onPress={() => router.navigate('/')}
            style={[styles.primaryBtn, { backgroundColor: c.primary, width: '100%', marginTop: 6 }]}
          >
            <Text style={styles.primaryBtnText}>Oyunlara git</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const history = Array.isArray(state.financial_history) ? state.financial_history : [];
  const latestSnap = history.length > 0 ? history[history.length - 1] : null;

  // Eski 0-tabanlı kayıtlarla yeni 1-tabanlı kayıtları birlikte destekle
  const hasZeroBased = history.some((snap) => readNumber(snap, ['step', 'day', 'turn']) === 0);
  const stepOffset = hasZeroBased ? 1 : 0;
  const displayedDay = Math.max(state.step, history.length);

  const currentStatus = state.bankruptcy
    ? 'IFLAS'
    : state.win
      ? 'KAZANDI'
      : state.is_game_over
        ? 'BITTI'
        : 'DEVAM';

  const rawBankruptcyRisk = readNumber(latestSnap, [
    'bankruptcy_risk',
    'bankruptcy_probability',
    'bankruptcy_score',
    'insolvency_risk',
  ]);
  const bankruptcyRiskRatio =
    rawBankruptcyRisk === null
      ? null
      : Math.max(0, Math.min(1, rawBankruptcyRisk > 1 ? rawBankruptcyRisk / 100 : rawBankruptcyRisk));

  const latestRiskLevel = readString(latestSnap, ['risk_level', 'risk']);
  const latestBurnRate = readNumber(latestSnap, ['burn_rate', 'daily_burn', 'operational_burn']);

  const cashHealthRatio =
    state.total_budget > 0
      ? Math.max(0, Math.min(1, state.current_cash / state.total_budget))
      : 0;
  const cashChangeRatio =
    state.total_budget > 0
      ? (Math.max(state.current_cash, 0) - state.total_budget) / state.total_budget
      : 0;

  // Grafik: G0 her zaman başlangıç bütçesidir, G1..GN oynanan günlerdir
  const chartPoints: { label: string; cash: number }[] = [
    { label: 'G0', cash: state.total_budget },
  ];
  history.forEach((snap, idx) => {
    const cashVal = readNumber(snap, ['cash_balance', 'cash', 'current_cash']);
    if (cashVal === null) return;
    const rawStep = readNumber(snap, ['step', 'day', 'turn']);
    const dayNum = rawStep !== null ? Math.round(rawStep) + stepOffset : idx + 1;
    chartPoints.push({ label: `G${dayNum}`, cash: cashVal });
  });

  const maxAbsCash = Math.max(
    ...chartPoints.map((pt) => Math.abs(pt.cash)),
    Math.abs(state.total_budget),
    1,
  );
  const BAR_AREA_HEIGHT = 112;

  // Ürün bazında kümülatif satış & gelir (step_forward sonrası ProductState sıfırlandığı için geçmişten toplanır)
  const productTotals: Record<string, { units: number; revenue: number }> = {};
  state.products.forEach((p) => {
    productTotals[p.name] = { units: 0, revenue: 0 };
  });
  history.forEach((snap) => {
    const list = snap.product_summary;
    if (!Array.isArray(list)) return;
    list.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const rec = item as Record<string, unknown>;
      const name = typeof rec.name === 'string' ? rec.name : '';
      if (!name) return;
      const units = typeof rec.units_sold === 'number' ? rec.units_sold : 0;
      const rev = typeof rec.revenue === 'number' ? rec.revenue : 0;
      if (!productTotals[name]) productTotals[name] = { units: 0, revenue: 0 };
      productTotals[name].units += units;
      productTotals[name].revenue += rev;
    });
  });

  // Uyarılar
  const warnings: { text: string; severity: 'danger' | 'warn' }[] = [];
  if (state.bankruptcy) {
    warnings.push({ text: 'Nakit tükendiği için simülasyon iflasla kapandı.', severity: 'danger' });
  } else if (state.total_budget > 0 && state.current_cash < state.total_budget * 0.25) {
    warnings.push({
      text: `Kasa başlangıç bütçesinin %25 altına indi (${formatTL(state.current_cash)}).`,
      severity: 'warn',
    });
  }
  state.products.forEach((p) => {
    if (p.stock_count <= 0) {
      warnings.push({ text: `${p.name} stoku tükendi.`, severity: 'danger' });
    } else if (p.stock_count <= 10) {
      warnings.push({ text: `${p.name} stoku kritik seviyede (${p.stock_count} adet).`, severity: 'warn' });
    }
  });

  const recentEvents = Array.isArray(state.event_log)
    ? [...state.event_log].slice(-6).reverse()
    : [];

  return (
    <SafeAreaView
      edges={Platform.OS === 'web' ? ['left', 'right', 'bottom'] : ['top', 'left', 'right', 'bottom']}
      style={{ flex: 1, backgroundColor: c.background }}
    >
      <ScrollView
        contentContainerStyle={styles.container}
        showsVerticalScrollIndicator={false}
      >
        {/* Başlık */}
        <View style={styles.headerRow}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.title, { color: c.text }]}>Finans</Text>
            <Text style={[styles.helperText, { color: c.textSecondary }]}>
              Gün {displayedDay} / {state.max_steps} · Başlangıç: {formatTL(state.total_budget)}
            </Text>
          </View>
          <View
            style={[
              styles.statusPill,
              {
                borderColor: state.bankruptcy ? c.danger : state.win ? c.success : c.border,
                backgroundColor: state.bankruptcy
                  ? c.dangerLight
                  : state.win
                    ? c.successLight
                    : c.cardMuted,
              },
            ]}
          >
            <Text
              style={[
                styles.statusText,
                {
                  color: state.bankruptcy ? c.danger : state.win ? c.success : c.text,
                },
              ]}
            >
              {statusLabel(currentStatus)}
            </Text>
          </View>
        </View>

        {/* KPI Özeti */}
        <View style={styles.metricsGrid}>
          <View style={[styles.metricBox, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Güncel kasa</Text>
            <Text style={[styles.metricVal, { color: state.current_cash > 0 ? c.text : c.danger }]}>
              {formatTL(state.current_cash)}
            </Text>
            <Text style={[styles.hintText, { color: cashChangeRatio >= 0 ? c.success : c.danger }]}>
              {formatPercent(cashChangeRatio)} başlangıca göre
            </Text>
          </View>

          <View style={[styles.metricBox, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Net kâr / zarar</Text>
            <Text style={[styles.metricVal, { color: state.net_profit >= 0 ? c.success : c.danger }]}>
              {formatSignedTL(state.net_profit)}
            </Text>
            <Text style={[styles.hintText, { color: c.textSecondary }]}>
              {latestBurnRate !== null ? `Sabit+depo: ${formatTL(latestBurnRate)}/gün` : 'Kasa bazlı sonuç'}
            </Text>
          </View>

          <View style={[styles.metricBox, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Toplam satış geliri</Text>
            <Text style={[styles.metricVal, { color: c.text }]}>
              {formatTL(state.cumulative_revenue)}
            </Text>
          </View>

          <View style={[styles.metricBox, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Toplam nakit çıkışı</Text>
            <Text style={[styles.metricVal, { color: c.text }]}>
              {formatTL(state.cumulative_costs)}
            </Text>
            <Text style={[styles.hintText, { color: c.textSecondary }]}>
              Stok, reklam, sabit ve depo dahil
            </Text>
          </View>
        </View>

        {/* Likidite Riski */}
        <View style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
          <View style={styles.sectionHead}>
            <Text style={[styles.sectionTitle, { color: c.text }]}>
              {bankruptcyRiskRatio !== null ? 'İflas riski' : 'Kasa sağlık oranı'}
            </Text>
            {latestRiskLevel ? (
              <Text style={[styles.riskText, { color: riskBadgeColor(latestRiskLevel) }]}>
                {latestRiskLevel}
              </Text>
            ) : null}
          </View>
          <View style={[styles.progressTrack, { backgroundColor: c.backgroundSelected }]}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${Math.round((bankruptcyRiskRatio ?? cashHealthRatio) * 100)}%`,
                  backgroundColor:
                    bankruptcyRiskRatio !== null
                      ? bankruptcyRiskRatio >= 0.6
                        ? c.danger
                        : bankruptcyRiskRatio >= 0.3
                          ? c.accent
                          : c.success
                      : cashHealthRatio < 0.25
                        ? c.danger
                        : cashHealthRatio < 0.6
                          ? c.accent
                          : c.success,
                },
              ]}
            />
          </View>
          <Text style={[styles.helperText, { color: c.textSecondary }]}>
            {bankruptcyRiskRatio !== null
              ? `Risk oranı: ${formatPercent(bankruptcyRiskRatio)}`
              : `Başlangıç bütçesine oran: ${formatPercent(cashHealthRatio)}`}
          </Text>
        </View>

        {/* Kasa Değişim Grafiği */}
        <View style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
          <Text style={[styles.sectionTitle, { color: c.text }]}>Kasa değişimi</Text>
          {history.length === 0 ? (
            <Text style={[styles.bodyText, { color: c.textSecondary }]}>
              İlk günü oynadıktan sonra günlük kasa çubukları burada oluşur.
            </Text>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={[
                styles.chartRow,
                chartPoints.length <= 7 && { flexGrow: 1 },
              ]}
            >
              {chartPoints.map((pt, idx) => {
                const barHeight = Math.max(
                  6,
                  Math.round((Math.abs(pt.cash) / maxAbsCash) * BAR_AREA_HEIGHT),
                );
                const isLast = idx === chartPoints.length - 1;
                const barColor = pt.cash <= 0 ? c.danger : isLast ? c.primary : c.borderStrong;

                return (
                  <View key={`${pt.label}-${idx}`} style={styles.chartCol}>
                    <Text style={[styles.barValue, { color: pt.cash < 0 ? c.danger : c.textSecondary }]}>
                      {formatCompactTL(pt.cash)}
                    </Text>
                    <View style={[styles.barTrack, { height: BAR_AREA_HEIGHT }]}>
                      <View
                        style={[
                          styles.barFill,
                          { height: barHeight, backgroundColor: barColor },
                        ]}
                      />
                    </View>
                    <Text
                      style={[
                        styles.barLabel,
                        {
                          color: isLast ? c.text : c.textSecondary,
                          fontWeight: isLast ? '700' : '500',
                        },
                      ]}
                    >
                      {pt.label}
                    </Text>
                  </View>
                );
              })}
            </ScrollView>
          )}
        </View>

        {/* Son Günün Yorumu */}
        {lastDay?.financial_commentary ? (
          <View style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <View style={styles.sectionHead}>
              <Text style={[styles.sectionTitle, { color: c.text }]}>
                Gün {lastDay.played_day} değerlendirmesi
              </Text>
              <View style={[styles.tagBox, { borderColor: c.border, backgroundColor: c.cardMuted }]}>
                <Text
                  style={[
                    styles.tagText,
                    { color: lastDay.financial_meta.engine === 'AI' ? c.success : c.textSecondary },
                  ]}
                >
                  {lastDay.financial_meta.engine === 'AI' ? 'AI' : 'Yedek'}
                </Text>
              </View>
            </View>
            <Text style={[styles.bodyText, { color: c.textSecondary }]}>
              {lastDay.financial_commentary}
            </Text>
          </View>
        ) : null}

        {/* Uyarılar */}
        {warnings.length > 0 ? (
          <View style={[styles.card, { backgroundColor: c.dangerLight, borderColor: c.danger }]}>
            <Text style={[styles.sectionTitle, { color: c.danger }]}>Uyarılar</Text>
            {warnings.map((item, idx) => (
              <Text key={idx} style={[styles.bodyText, { color: c.text }]}>
                • {item.text}
              </Text>
            ))}
          </View>
        ) : null}

        {/* Gün Gün Nakit Akışı Dökümü */}
        {history.length > 0 ? (
          <View style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.sectionTitle, { color: c.text }]}>Günlük nakit akışı</Text>
            {history.map((snap, idx) => {
              const rawStep = readNumber(snap, ['step', 'day', 'turn']);
              const dayVal = rawStep !== null ? Math.round(rawStep) + stepOffset : idx + 1;
              const cashVal = readNumber(snap, ['cash_balance', 'cash', 'current_cash']);
              const revVal = readNumber(snap, ['total_revenue', 'revenue', 'daily_revenue']) ?? 0;
              const burnVal = readNumber(snap, ['burn_rate', 'daily_burn']) ?? 0;
              const invVal = readNumber(snap, ['inventory_cost']) ?? 0;
              const mktVal = readNumber(snap, ['marketing_cost']) ?? 0;
              const dayNet = revVal - burnVal - invVal - mktVal;
              const riskTxt = readString(snap, ['risk_level', 'risk']);

              return (
                <View
                  key={`day-${dayVal}-${idx}`}
                  style={[
                    styles.rowItem,
                    idx > 0 && { borderTopWidth: 1, borderTopColor: c.border, paddingTop: 10 },
                  ]}
                >
                  <View style={styles.sectionHead}>
                    <Text style={[styles.rowTitle, { color: c.text }]}>Gün {dayVal}</Text>
                    <View style={styles.rightGroup}>
                      {riskTxt ? (
                        <Text style={[styles.hintText, { color: riskBadgeColor(riskTxt) }]}>
                          {riskTxt}
                        </Text>
                      ) : null}
                      {cashVal !== null ? (
                        <Text style={[styles.rowVal, { color: cashVal <= 0 ? c.danger : c.text }]}>
                          Kasa: {formatTL(Math.max(cashVal, 0))}
                        </Text>
                      ) : null}
                    </View>
                  </View>

                  <View style={styles.breakdownRow}>
                    <Text style={[styles.hintText, { color: c.success }]}>
                      Gelir +{formatTL(revVal)}
                    </Text>
                    <Text style={[styles.hintText, { color: c.textSecondary }]}>
                      Sabit+Depo -{formatTL(burnVal)}
                    </Text>
                    {invVal > 0 ? (
                      <Text style={[styles.hintText, { color: c.textSecondary }]}>
                        Stok -{formatTL(invVal)}
                      </Text>
                    ) : null}
                    {mktVal > 0 ? (
                      <Text style={[styles.hintText, { color: c.textSecondary }]}>
                        Reklam -{formatTL(mktVal)}
                      </Text>
                    ) : null}
                    <Text
                      style={[
                        styles.hintText,
                        { color: dayNet >= 0 ? c.success : c.danger, fontWeight: '700' },
                      ]}
                    >
                      Günlük {formatSignedTL(dayNet)}
                    </Text>
                  </View>
                </View>
              );
            })}
          </View>
        ) : null}

        {/* Ürün Performansı */}
        <View style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
          <Text style={[styles.sectionTitle, { color: c.text }]}>Ürün performansı</Text>
          {state.products.map((p, idx) => {
            const refPrice = state.reference_prices?.[p.name] ?? p.price;
            const unitCost = refPrice * p.cost_ratio;
            const totals = productTotals[p.name] ?? { units: 0, revenue: 0 };
            const sat = Number(p.satisfaction ?? 0);

            return (
              <View
                key={`${p.name}-${idx}`}
                style={[
                  styles.rowItem,
                  idx > 0 && { borderTopWidth: 1, borderTopColor: c.border, paddingTop: 10 },
                ]}
              >
                <View style={styles.sectionHead}>
                  <Text style={[styles.rowTitle, { color: c.text }]}>{p.name}</Text>
                  <Text style={[styles.rowVal, { color: c.primary }]}>
                    Toplam ciro: {formatTL(totals.revenue)}
                  </Text>
                </View>
                <Text style={[styles.helperText, { color: c.textSecondary }]}>
                  Toplam satış: {totals.units} adet · Kalan stok:{' '}
                  <Text
                    style={{
                      color: p.stock_count <= 0 ? c.danger : p.stock_count <= 10 ? c.accent : c.textSecondary,
                      fontWeight: p.stock_count <= 10 ? '700' : '400',
                    }}
                  >
                    {p.stock_count} adet
                  </Text>{' '}
                  · Memnuniyet: {sat.toFixed(1)}/10
                </Text>
                <Text style={[styles.helperText, { color: c.textSecondary }]}>
                  Son fiyat: {formatTL(p.price)} · Sabit toptan maliyet: {formatTL(unitCost)}
                </Text>
              </View>
            );
          })}
        </View>

        {/* Son Kayıtlar */}
        {recentEvents.length > 0 ? (
          <View style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.sectionTitle, { color: c.text }]}>İşlem geçmişi</Text>
            {recentEvents.map((ev, idx) => (
              <Text key={idx} style={[styles.helperText, { color: c.textSecondary }]}>
                • {ev}
              </Text>
            ))}
          </View>
        ) : null}

        {/* Alt Aksiyonlar */}
        <View style={styles.actionRow}>
          {state.is_game_over ? (
            <Pressable
              onPress={() => router.navigate('/report')}
              style={[styles.primaryBtn, { backgroundColor: c.primary, flex: 1 }]}
            >
              <Text style={styles.primaryBtnText}>Karneyi aç</Text>
            </Pressable>
          ) : (
            <>
              <Pressable
                onPress={() => router.navigate('/play')}
                style={[styles.primaryBtn, { backgroundColor: c.primary, flex: 1 }]}
              >
                <Text style={styles.primaryBtnText}>Kriz ekranına dön</Text>
              </Pressable>
              <Pressable
                onPress={() => router.navigate('/report')}
                style={[styles.secondaryBtn, { borderColor: c.border, backgroundColor: c.backgroundElement }]}
              >
                <Text style={[styles.secondaryBtnText, { color: c.text }]}>Ara karne</Text>
              </Pressable>
            </>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 16,
    paddingTop: 20,
    paddingBottom: 40,
    gap: 12,
    maxWidth: 680,
    width: '100%',
    alignSelf: 'center',
  },
  emptyBox: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 24,
    alignItems: 'center',
    gap: 8,
    maxWidth: 420,
    width: '100%',
    alignSelf: 'center',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  statusPill: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  statusText: {
    fontSize: 12,
    fontWeight: '700',
  },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  metricBox: {
    width: '48%',
    flexGrow: 1,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    gap: 3,
  },
  metricLabel: {
    fontSize: 11,
    fontWeight: '500',
  },
  metricVal: {
    fontSize: 17,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  hintText: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  helperText: {
    fontSize: 12,
    lineHeight: 17,
  },
  card: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    gap: 10,
  },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  riskText: {
    fontSize: 12,
    fontWeight: '700',
  },
  progressTrack: {
    height: 6,
    borderRadius: 999,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
  },
  chartRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 10,
    paddingTop: 4,
    paddingBottom: 2,
  },
  chartCol: {
    alignItems: 'center',
    minWidth: 42,
    flex: 1,
    gap: 4,
  },
  barTrack: {
    width: '100%',
    maxWidth: 36,
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  barFill: {
    width: '100%',
    borderRadius: 4,
  },
  barValue: {
    fontSize: 10,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  barLabel: {
    fontSize: 11,
  },
  tagBox: {
    borderWidth: 1,
    borderRadius: 6,
    paddingVertical: 2,
    paddingHorizontal: 8,
  },
  tagText: {
    fontSize: 11,
    fontWeight: '700',
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 20,
  },
  rowItem: {
    gap: 4,
  },
  rowTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  rightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  rowVal: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  breakdownRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 10,
    rowGap: 2,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  primaryBtn: {
    height: 46,
    borderRadius: 8,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
  },
  secondaryBtn: {
    height: 46,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
});