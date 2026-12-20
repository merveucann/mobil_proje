// src/app/finance.tsx
// Finans ekranı: özet KPI kutuları, risk/kasa sağlık çubuğu, kasa değişim grafiği,
// AI günlük yorumu, gün gün özet, ürün performansı, uyarılar ve olay geçmişi.
import { useRouter } from 'expo-router';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Colors, Spacing } from '@/constants/theme';
import { useSimulation } from '@/context/simulation-context';
import type { FinancialSnapshot } from '@/types/simulation';
import {
  formatPercent,
  formatSignedTL,
  formatTL,
  statusLabel,
} from '@/utils/format';

const ACCENT = '#2563EB';
const SUCCESS = '#16A34A';
const DANGER = '#DC2626';
const WARN = '#D97706';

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

function riskBadgeColor(level: string | null): string {
  if (!level) return ACCENT;
  const normalized = level.toLowerCase();
  if (normalized.includes('yüksek') || normalized.includes('yuksek') || normalized.includes('kritik') || normalized.includes('high')) {
    return DANGER;
  }
  if (normalized.includes('orta') || normalized.includes('medium')) {
    return WARN;
  }
  return SUCCESS;
}

export default function FinanceScreen() {
  const scheme = useColorScheme();
  const colors = Colors[scheme === 'dark' ? 'dark' : 'light'];
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const { state, lastDay } = useSimulation();

  if (!state) {
    return (
      <View
        style={[
          styles.emptyScreen,
          { backgroundColor: colors.background, paddingTop: insets.top + Spacing.four },
        ]}>
        <Text style={[styles.emptyTitle, { color: colors.text }]}>
          Henüz seçili simülasyon yok
        </Text>
        <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
          Finansal verileri ve grafiği görmek için Oyunlar sekmesinden bir simülasyon başlat veya
          kayıtlı bir oyun aç.
        </Text>
        <Pressable onPress={() => router.push('/')} style={styles.primaryBtn}>
          <Text style={styles.primaryBtnText}>Oyunlara Git</Text>
        </Pressable>
      </View>
    );
  }

  const currentStatus = state.bankruptcy
    ? 'IFLAS'
    : state.win
      ? 'KAZANDI'
      : state.is_game_over
        ? 'BITTI'
        : 'DEVAM';

  const history = Array.isArray(state.financial_history) ? state.financial_history : [];
  const latestSnap = history.length > 0 ? history[history.length - 1] : null;

  // Risk / likidite verileri (snapshot alan adları backend'e göre esnek okunur)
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
      ? (state.current_cash - state.total_budget) / state.total_budget
      : 0;

  // Kasa değişim grafiği noktaları
  const chartPoints: { label: string; cash: number }[] = [];
  const hasDayZero = history.some(
    (snap) => readNumber(snap, ['step', 'day', 'turn']) === 0,
  );
  if (!hasDayZero) {
    chartPoints.push({ label: 'G0', cash: state.total_budget });
  }
  history.forEach((snap, idx) => {
    const cashVal = readNumber(snap, ['cash', 'current_cash', 'cash_balance']);
    if (cashVal === null) return;
    const dayVal = readNumber(snap, ['step', 'day', 'turn']) ?? idx + 1;
    chartPoints.push({ label: `G${Math.round(dayVal)}`, cash: cashVal });
  });

  const maxAbsCash = Math.max(
    ...chartPoints.map((pt) => Math.abs(pt.cash)),
    Math.abs(state.total_budget),
    1,
  );
  const BAR_AREA_HEIGHT = 120;

  // Uyarılar
  const warnings: { text: string; severity: 'danger' | 'warn' }[] = [];
  if (state.bankruptcy) {
    warnings.push({ text: 'Şirket iflas etti. Kasa kritik eşiğin altına düştü.', severity: 'danger' });
  } else if (state.current_cash <= 5000) {
    warnings.push({
      text: `Kasa çok düşük (${formatTL(state.current_cash)}). Stok alımını ve reklam harcamalarını azalt.`,
      severity: 'danger',
    });
  } else if (state.total_budget > 0 && state.current_cash < state.total_budget * 0.3) {
    warnings.push({
      text: 'Kasa başlangıç bütçesinin %30 altına indi; nakit akışını dikkatle izle.',
      severity: 'warn',
    });
  }

  state.products.forEach((p) => {
    if (p.stock_count <= 0) {
      warnings.push({ text: `${p.name} tükendi! Satış kaçırmamak için stok ekle.`, severity: 'danger' });
    } else if (p.stock_count <= 10) {
      warnings.push({ text: `${p.name} stoku azaldı (${p.stock_count} adet).`, severity: 'warn' });
    }
    if (Number(p.satisfaction ?? 0) > 0 && Number(p.satisfaction ?? 0) < 5) {
      warnings.push({
        text: `${p.name} müşteri memnuniyeti düşük (${Number(p.satisfaction).toFixed(1)}/10).`,
        severity: 'warn',
      });
    }
  });

  if (latestSnap && Array.isArray(latestSnap.warnings)) {
    latestSnap.warnings.forEach((w) => {
      if (typeof w === 'string' && w.trim() !== '') {
        warnings.push({ text: w.trim(), severity: 'warn' });
      }
    });
  }

  const recentEvents = Array.isArray(state.event_log)
    ? [...state.event_log].slice(-6).reverse()
    : [];

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={[
        styles.content,
        { paddingTop: insets.top + Spacing.three, paddingBottom: insets.bottom + Spacing.five },
      ]}>
      {/* Başlık */}
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.pageTitle, { color: colors.text }]}>Finans Özeti</Text>
          <Text style={[styles.metaText, { color: colors.textSecondary }]}>
            Gün {state.step} / {state.max_steps} • Başlangıç: {formatTL(state.total_budget)}
          </Text>
        </View>
        <View
          style={[
            styles.statusPill,
            {
              backgroundColor: state.bankruptcy
                ? DANGER
                : state.win
                  ? SUCCESS
                  : ACCENT,
            },
          ]}>
          <Text style={styles.statusPillText}>{statusLabel(currentStatus)}</Text>
        </View>
      </View>

      {/* KPI Kartları */}
      <View style={styles.metricsGrid}>
        <View style={[styles.metricBox, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.label, { color: colors.textSecondary }]}>Güncel Kasa</Text>
          <Text
            style={[
              styles.metricVal,
              { color: state.current_cash >= 0 ? colors.text : DANGER },
            ]}>
            {formatTL(state.current_cash)}
          </Text>
          <Text
            style={[
              styles.smallHint,
              { color: cashChangeRatio >= 0 ? SUCCESS : DANGER },
            ]}>
            {cashChangeRatio >= 0 ? '+' : ''}
            {formatPercent(cashChangeRatio)} başlangıca göre
          </Text>
        </View>

        <View style={[styles.metricBox, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.label, { color: colors.textSecondary }]}>Net Kâr / Zarar</Text>
          <Text
            style={[
              styles.metricVal,
              { color: state.net_profit >= 0 ? SUCCESS : DANGER },
            ]}>
            {formatSignedTL(state.net_profit)}
          </Text>
          {latestBurnRate !== null ? (
            <Text style={[styles.smallHint, { color: colors.textSecondary }]}>
              Günlük yakım: {formatTL(latestBurnRate)}
            </Text>
          ) : (
            <Text style={[styles.smallHint, { color: colors.textSecondary }]}>
              Kümülatif sonuç
            </Text>
          )}
        </View>

        <View style={[styles.metricBox, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.label, { color: colors.textSecondary }]}>Toplam Gelir</Text>
          <Text style={[styles.metricVal, { color: colors.text }]}>
            {formatTL(state.cumulative_revenue)}
          </Text>
        </View>

        <View style={[styles.metricBox, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.label, { color: colors.textSecondary }]}>Toplam Gider</Text>
          <Text style={[styles.metricVal, { color: colors.text }]}>
            {formatTL(state.cumulative_costs)}
          </Text>
          {(state.turn_marketing_cost > 0 || state.turn_inventory_cost > 0) ? (
            <Text style={[styles.smallHint, { color: colors.textSecondary }]}>
              Son tur: Reklam {formatTL(state.turn_marketing_cost)} • Stok {formatTL(state.turn_inventory_cost)}
            </Text>
          ) : null}
        </View>
      </View>

      {/* Risk / Kasa Sağlık Çubuğu */}
      <View style={[styles.card, { backgroundColor: colors.backgroundElement }]}>
        <View style={styles.sectionHeaderRow}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            {bankruptcyRiskRatio !== null ? 'İflas Riski' : 'Kasa Sağlık Oranı'}
          </Text>
          {latestRiskLevel ? (
            <View
              style={[
                styles.smallBadge,
                { backgroundColor: riskBadgeColor(latestRiskLevel) },
              ]}>
              <Text style={styles.smallBadgeText}>{latestRiskLevel}</Text>
            </View>
          ) : null}
        </View>

        {bankruptcyRiskRatio !== null ? (
          <>
            <View style={[styles.progressTrack, { backgroundColor: colors.backgroundSelected }]}>
              <View
                style={[
                  styles.progressFill,
                  {
                    width: `${Math.round(bankruptcyRiskRatio * 100)}%`,
                    backgroundColor:
                      bankruptcyRiskRatio >= 0.6
                        ? DANGER
                        : bankruptcyRiskRatio >= 0.3
                          ? WARN
                          : SUCCESS,
                  },
                ]}
              />
            </View>
            <Text style={[styles.metaText, { color: colors.textSecondary }]}>
              Risk oranı: {formatPercent(bankruptcyRiskRatio)}
            </Text>
          </>
        ) : (
          <>
            <View style={[styles.progressTrack, { backgroundColor: colors.backgroundSelected }]}>
              <View
                style={[
                  styles.progressFill,
                  {
                    width: `${Math.round(cashHealthRatio * 100)}%`,
                    backgroundColor:
                      cashHealthRatio < 0.25
                        ? DANGER
                        : cashHealthRatio < 0.6
                          ? WARN
                          : SUCCESS,
                  },
                ]}
              />
            </View>
            <Text style={[styles.metaText, { color: colors.textSecondary }]}>
              Başlangıç bütçesine oranla mevcut nakit seviyesi: {formatPercent(cashHealthRatio)}
              {state.current_cash > state.total_budget ? ' (bütçenin üzerinde)' : ''}
            </Text>
          </>
        )}
      </View>

      {/* Kasa Değişim Grafiği */}
      <View style={[styles.card, { backgroundColor: colors.backgroundElement }]}>
        <Text style={[styles.sectionTitle, { color: colors.text }]}>Kasa Değişim Grafiği</Text>
        {history.length === 0 ? (
          <Text style={[styles.bodyText, { color: colors.textSecondary }]}>
            Henüz oynanmış gün yok. İlk günü oynadığında günlük kasa çubukları burada oluşacak.
          </Text>
        ) : (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={[
              styles.chartRow,
              chartPoints.length <= 7 && { flexGrow: 1 },
            ]}>
            {chartPoints.map((pt, idx) => {
              const barHeight = Math.max(
                8,
                Math.round((Math.abs(pt.cash) / maxAbsCash) * BAR_AREA_HEIGHT),
              );
              const isLast = idx === chartPoints.length - 1;
              const barColor = pt.cash < 0 ? DANGER : isLast ? SUCCESS : ACCENT;

              return (
                <View key={`${pt.label}-${idx}`} style={styles.chartCol}>
                  <Text style={[styles.barValue, { color: colors.textSecondary }]}>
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
                        color: isLast ? colors.text : colors.textSecondary,
                        fontWeight: isLast ? '700' : '500',
                      },
                    ]}>
                    {pt.label}
                  </Text>
                </View>
              );
            })}
          </ScrollView>
        )}
      </View>

      {/* Son Günün AI Finans Yorumu */}
      {lastDay?.financial_commentary ? (
        <View style={[styles.card, { backgroundColor: colors.backgroundElement }]}>
          <View style={styles.sectionHeaderRow}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              Gün {lastDay.played_day} Finans Yorumu
            </Text>
            <View
              style={[
                styles.smallBadge,
                {
                  backgroundColor:
                    lastDay.financial_meta.engine === 'AI' ? SUCCESS : WARN,
                },
              ]}>
              <Text style={styles.smallBadgeText}>{lastDay.financial_meta.engine}</Text>
            </View>
          </View>
          <Text style={[styles.bodyText, { color: colors.textSecondary }]}>
            {lastDay.financial_commentary}
          </Text>
          {lastDay.financial_meta.fallback_reason ? (
            <Text style={[styles.smallHint, { color: colors.textSecondary }]}>
              Yedek motor sebebi: {lastDay.financial_meta.fallback_reason}
            </Text>
          ) : null}
        </View>
      ) : null}

      {/* Uyarılar */}
      {warnings.length > 0 ? (
        <View style={[styles.card, styles.warnBox]}>
          <Text style={[styles.sectionTitle, { color: '#991B1B' }]}>Dikkat & Uyarılar</Text>
          {warnings.map((item, idx) => (
            <View key={idx} style={styles.bulletRow}>
              <Text
                style={{
                  color: item.severity === 'danger' ? DANGER : WARN,
                  fontWeight: '800',
                }}>
                !
              </Text>
              <Text style={[styles.bodyText, { color: '#7F1D1D', flex: 1 }]}>
                {item.text}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {/* Gün Gün Özet */}
      {history.length > 0 ? (
        <View style={[styles.card, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>Gün Gün Finans Özeti</Text>
          {history.map((snap, idx) => {
            const dayVal = readNumber(snap, ['step', 'day', 'turn']) ?? idx + 1;
            const cashVal = readNumber(snap, ['cash', 'current_cash', 'cash_balance']);
            const revVal = readNumber(snap, ['revenue', 'daily_revenue', 'turn_revenue', 'total_revenue']);
            const costVal = readNumber(snap, ['costs', 'daily_costs', 'total_costs', 'expenses']);
            const profitVal = readNumber(snap, ['net_profit', 'profit', 'daily_profit']);
            const riskTxt = readString(snap, ['risk_level', 'risk']);

            return (
              <View
                key={`day-${dayVal}-${idx}`}
                style={[
                  styles.dayRow,
                  idx < history.length - 1 && {
                    borderBottomWidth: 1,
                    borderBottomColor: colors.backgroundSelected,
                    paddingBottom: Spacing.two,
                  },
                ]}>
                <View style={styles.dayTopRow}>
                  <Text style={[styles.dayTitle, { color: colors.text }]}>
                    Gün {Math.round(dayVal)}
                  </Text>
                  <View style={styles.dayBadges}>
                    {riskTxt ? (
                      <View
                        style={[
                          styles.inlineTag,
                          { backgroundColor: riskBadgeColor(riskTxt) },
                        ]}>
                        <Text style={styles.inlineTagText}>{riskTxt}</Text>
                      </View>
                    ) : null}
                    {cashVal !== null ? (
                      <Text style={[styles.dayCash, { color: colors.text }]}>
                        Kasa: {formatTL(cashVal)}
                      </Text>
                    ) : null}
                  </View>
                </View>

                <View style={styles.dayStatsRow}>
                  {revVal !== null ? (
                    <Text style={[styles.smallHint, { color: colors.textSecondary }]}>
                      Gelir: {formatTL(revVal)}
                    </Text>
                  ) : null}
                  {costVal !== null ? (
                    <Text style={[styles.smallHint, { color: colors.textSecondary }]}>
                      Gider: {formatTL(costVal)}
                    </Text>
                  ) : null}
                  {profitVal !== null ? (
                    <Text
                      style={[
                        styles.smallHint,
                        { color: profitVal >= 0 ? SUCCESS : DANGER, fontWeight: '600' },
                      ]}>
                      Net: {formatSignedTL(profitVal)}
                    </Text>
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* Ürün Bazlı Özet */}
      <View style={[styles.card, { backgroundColor: colors.backgroundElement }]}>
        <Text style={[styles.sectionTitle, { color: colors.text }]}>Ürün Performansı</Text>
        {state.products.map((p, idx) => {
          const unitCost = p.price * p.cost_ratio;
          const sat = Number(p.satisfaction ?? 0);
          return (
            <View
              key={`${p.name}-${idx}`}
              style={[
                styles.productRow,
                idx < state.products.length - 1 && {
                  borderBottomWidth: 1,
                  borderBottomColor: colors.backgroundSelected,
                  paddingBottom: Spacing.two,
                },
              ]}>
              <View style={styles.dayTopRow}>
                <Text style={[styles.productName, { color: colors.text }]}>{p.name}</Text>
                <Text style={[styles.productRevenue, { color: ACCENT }]}>
                  Ciro: {formatTL(p.revenue)}
                </Text>
              </View>
              <Text style={[styles.smallHint, { color: colors.textSecondary }]}>
                Satış: {p.units_sold} adet • Stok:{' '}
                <Text
                  style={{
                    color:
                      p.stock_count <= 0
                        ? DANGER
                        : p.stock_count <= 10
                          ? WARN
                          : colors.textSecondary,
                    fontWeight: p.stock_count <= 10 ? '700' : '400',
                  }}>
                  {p.stock_count} adet
                </Text>{' '}
                • Memnuniyet: {sat.toFixed(1)}/10
              </Text>
              <Text style={[styles.smallHint, { color: colors.textSecondary }]}>
                Fiyat: {formatTL(p.price)} • Birim maliyet: {formatTL(unitCost)} ({formatPercent(p.cost_ratio)}) • Reklam: {formatTL(p.ad_budget)}
              </Text>
            </View>
          );
        })}
      </View>

      {/* Son Olay Kayıtları */}
      {recentEvents.length > 0 ? (
        <View style={[styles.card, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>Son Olaylar</Text>
          {recentEvents.map((ev, idx) => (
            <View key={idx} style={styles.bulletRow}>
              <Text style={{ color: ACCENT, fontWeight: '700' }}>•</Text>
              <Text style={[styles.smallHint, { color: colors.textSecondary, flex: 1 }]}>
                {ev}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {/* Alt Gezinme Butonları */}
      <View style={styles.actionRow}>
        {state.is_game_over ? (
          <Pressable
            onPress={() => router.push('/report')}
            style={[styles.primaryBtn, { flex: 1 }]}>
            <Text style={styles.primaryBtnText}>Karneyi Gör</Text>
          </Pressable>
        ) : (
          <>
            <Pressable
              onPress={() => router.push('/play')}
              style={[styles.primaryBtn, { flex: 1 }]}>
              <Text style={styles.primaryBtnText}>Kriz Ekranına Dön</Text>
            </Pressable>
            <Pressable
              onPress={() => router.push('/report')}
              style={[
                styles.secondaryBtn,
                { backgroundColor: colors.backgroundElement },
              ]}>
              <Text style={[styles.secondaryBtnText, { color: colors.text }]}>
                Ara Karne
              </Text>
            </Pressable>
          </>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: Spacing.three,
    gap: Spacing.three,
    maxWidth: 800,
    width: '100%',
    alignSelf: 'center',
  },
  emptyScreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.four,
    gap: Spacing.three,
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptySubtitle: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  pageTitle: {
    fontSize: 26,
    fontWeight: '800',
  },
  metaText: {
    fontSize: 12,
    marginTop: 2,
  },
  statusPill: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  statusPillText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  metricBox: {
    width: '48%',
    flexGrow: 1,
    borderRadius: 12,
    padding: Spacing.three,
    gap: 3,
  },
  label: {
    fontSize: 12,
  },
  metricVal: {
    fontSize: 17,
    fontWeight: '800',
  },
  smallHint: {
    fontSize: 12,
    lineHeight: 17,
  },
  card: {
    borderRadius: 14,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  warnBox: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  smallBadge: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  smallBadgeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  progressTrack: {
    height: 10,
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
    minWidth: 44,
    flex: 1,
    gap: 4,
  },
  barTrack: {
    width: '100%',
    maxWidth: 42,
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  barFill: {
    width: '100%',
    borderRadius: 6,
  },
  barValue: {
    fontSize: 10,
    fontWeight: '600',
  },
  barLabel: {
    fontSize: 11,
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 20,
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  dayRow: {
    gap: 4,
  },
  dayTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  dayTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  dayBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dayCash: {
    fontSize: 13,
    fontWeight: '600',
  },
  dayStatsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  inlineTag: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  inlineTagText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
  },
  productRow: {
    gap: 3,
  },
  productName: {
    fontSize: 14,
    fontWeight: '700',
    flex: 1,
  },
  productRevenue: {
    fontSize: 13,
    fontWeight: '700',
  },
  actionRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  primaryBtn: {
    backgroundColor: ACCENT,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: Spacing.four,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  secondaryBtn: {
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: Spacing.four,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
});