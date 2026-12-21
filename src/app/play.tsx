// src/app/play.tsx — Günlük yönetim ekranı: kategori krizi, sade fiyat/stok/reklam kararları
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text,
  TextInput, useColorScheme, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Colors } from '@/constants/theme';
import { useSimulation } from '@/context/simulation-context';
import { updateSimulationProgress } from '@/db/database';
import { sendLocalAlert, triggerHaptic } from '@/services/device';
import { formatSignedTL, formatTL } from '@/utils/format';

const num = (s: string) => Number(String(s).replace(',', '.')) || 0;
const formatDecimalTR = (n: number, digits = 1) => n.toFixed(digits).replace('.', ',');

export default function PlayScreen() {
  const scheme = useColorScheme();
  const c = Colors[scheme === 'dark' ? 'dark' : 'light'];
  const router = useRouter();
  const sim = useSimulation();
  const { state, market, marketMeta, lastDay } = sim;

  const [prices, setPrices] = useState<Record<string, string>>({});
  const [stocks, setStocks] = useState<Record<string, string>>({});
  const [ads, setAds] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);

  // Yeni gün başlayınca veya oyun değişince girdileri sıfırla
  useEffect(() => {
    if (!state) return;
    const p: Record<string, string> = {};
    const s: Record<string, string> = {};
    const a: Record<string, string> = {};
    state.products.forEach((pr) => {
      p[pr.name] = String(pr.price);
      s[pr.name] = '0';
      a[pr.name] = '0';
    });
    setPrices(p);
    setStocks(s);
    setAds(a);
  }, [state?.step, sim.activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Her durum değişiminde SQLite kaydını güncelle
  useEffect(() => {
    if (!state || sim.activeId === null) return;
    updateSimulationProgress(sim.activeId, state)
      .then(() => setSaveError(null))
      .catch((e) => setSaveError(e instanceof Error ? e.message : 'Kayıt hatası'));
  }, [state, sim.activeId]);

  // Cihaz özellikleri: gün sonunda titreşim, kritik nakit/iflas bildirimi
  const lastAlerted = useRef<number | null>(null);
  useEffect(() => {
    if (!lastDay) {
      lastAlerted.current = null;
      return;
    }
    if (lastAlerted.current === lastDay.played_day) return;
    lastAlerted.current = lastDay.played_day;

    const s = lastDay.state;
    if (s.bankruptcy) {
      triggerHaptic('error');
      sendLocalAlert('İflas', 'Nakit tükendi, simülasyon sona erdi.');
    } else if (s.current_cash < s.total_budget * 0.2) {
      triggerHaptic('warning');
      sendLocalAlert('Kritik nakit', `Kasada sadece ${formatTL(s.current_cash)} kaldı.`);
    } else {
      triggerHaptic('success');
    }
  }, [lastDay]);

  // Oyun bittiğinde otomatik Finans ekranına geç
  const lastRedirected = useRef<string | null>(null);
  useEffect(() => {
    if (!lastDay || !state) {
      lastRedirected.current = null;
      return;
    }
    if (!lastDay.state.is_game_over || !state.is_game_over) return;
    if (
      lastDay.state.step !== state.step ||
      lastDay.state.current_cash !== state.current_cash
    ) {
      return;
    }

    const redirectKey = `${sim.activeId ?? 'none'}-${lastDay.played_day}`;
    if (lastRedirected.current === redirectKey) return;
    lastRedirected.current = redirectKey;

    router.navigate('/finance');
  }, [lastDay, state, sim.activeId, router]);

  // Tahmini harcama: stok = adet x mevcut fiyat x cost_ratio + reklam
  const estimate = useMemo(() => {
    if (!state) return 0;
    return state.products.reduce((sum, p) => {
      const qty = Math.max(0, Math.round(num(stocks[p.name] ?? '0')));
      const ad = Math.max(0, num(ads[p.name] ?? '0'));
      return sum + qty * p.price * p.cost_ratio + ad;
    }, 0);
  }, [state, stocks, ads]);

  const handlePlay = async () => {
    if (!state) return;
    triggerHaptic('light');
    const price_changes: Record<string, number> = {};
    const stock_purchases: Record<string, number> = {};
    const ad_budgets: Record<string, number> = {};
    state.products.forEach((p) => {
      const newPrice = num(prices[p.name] ?? '');
      if (newPrice > 0 && newPrice !== p.price) price_changes[p.name] = newPrice;
      stock_purchases[p.name] = Math.max(0, Math.round(num(stocks[p.name] ?? '0')));
      ad_budgets[p.name] = Math.max(0, num(ads[p.name] ?? '0'));
    });
    await sim.playDay({ price_changes, stock_purchases, ad_budgets });
  };

  const inputStyle = [
    styles.input,
    { color: c.text, backgroundColor: c.backgroundElement, borderColor: c.border },
  ];

  if (!state) {
    return (
      <SafeAreaView
        edges={Platform.OS === 'web' ? ['left', 'right', 'bottom'] : ['top', 'left', 'right', 'bottom']}
        style={{ flex: 1, backgroundColor: c.background, justifyContent: 'center', padding: 20 }}
      >
        <View style={[styles.emptyBox, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
          <Text style={[styles.sectionTitle, { color: c.text }]}>Aktif simülasyon yok</Text>
          <Text style={[styles.helperText, { color: c.textSecondary, textAlign: 'center' }]}>
            Oyunlar sekmesinden kategori seçerek yeni bir oyun başlatın veya kayıtlı bir oyunu açın.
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

  const displayDay = Math.min(state.step + (state.is_game_over ? 0 : 1), state.max_steps);
  const progressPct = Math.max(
    0,
    Math.min(100, (state.step / Math.max(1, state.max_steps)) * 100),
  );
  const lowCash = state.current_cash < state.total_budget * 0.2;
  const overBudget = estimate > state.current_cash;
  const cashAfter = state.current_cash - estimate;

  const isAI = marketMeta?.engine === 'AI';
  const engineLabel = marketMeta ? (isAI ? 'AI' : 'Yedek') : null;
  const categoryLabel =
    state.products.length === 1 ? state.products[0].name : state.category || 'Atölye';

  const impactPct = market ? Math.round((Number(market.impact_multiplier) - 1) * 100) : 0;
  const impactText = market
    ? `${impactPct >= 0 ? '+' : ''}%${impactPct} (x${formatDecimalTR(Number(market.impact_multiplier), 2)})`
    : '—';
  const eventAccent = market ? (market.is_crisis ? c.accent : c.success) : c.border;

  return (
    <SafeAreaView
      edges={Platform.OS === 'web' ? ['left', 'right', 'bottom'] : ['top', 'left', 'right', 'bottom']}
      style={{ flex: 1, backgroundColor: c.background }}
    >
      <ScrollView
        contentContainerStyle={styles.container}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* Üst Gün & Kasa Özeti */}
        <View style={styles.topRow}>
          <View style={{ gap: 2 }}>
            <Text style={[styles.topDay, { color: c.text }]}>
              Gün {displayDay} / {state.max_steps}
            </Text>
            <Text style={[styles.helperText, { color: c.textSecondary }]}>
              {categoryLabel}
            </Text>
          </View>
          <View style={{ alignItems: 'flex-end', gap: 2 }}>
            <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Kasa</Text>
            <Text style={[styles.topCash, { color: lowCash ? c.danger : c.text }]}>
              {formatTL(state.current_cash)}
            </Text>
          </View>
        </View>

        <View style={[styles.progressTrack, { backgroundColor: c.backgroundSelected }]}>
          <View style={[styles.progressFill, { width: `${progressPct}%`, backgroundColor: c.primary }]} />
        </View>

        {/* Oyun Bitti Şeridi */}
        {state.is_game_over ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: state.bankruptcy ? c.dangerLight : c.successLight,
                borderColor: state.bankruptcy ? c.danger : c.success,
              },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: state.bankruptcy ? c.danger : c.success }]}>
              {state.bankruptcy ? 'Nakit tükendi — Oyun bitti' : 'Süre doldu — Oyun tamamlandı'}
            </Text>
            <Text style={[styles.bodyText, { color: c.text }]}>
              Önce finansal özeti inceleyin, ardından performans karnenizi oluşturun.
            </Text>
            <Pressable
              onPress={() => router.navigate('/finance')}
              style={[styles.primaryBtn, { backgroundColor: state.bankruptcy ? c.danger : c.primary }]}
            >
              <Text style={styles.primaryBtnText}>Finans özetini aç</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Seçili Kategoriye Özel Günlük Kriz / Pazar Brifingi */}
        {market ? (
          <View
            style={[
              styles.card,
              styles.eventCard,
              {
                backgroundColor: c.backgroundElement,
                borderColor: c.border,
                borderLeftColor: eventAccent,
              },
            ]}
          >
            <View style={styles.metaRow}>
              <Text style={[styles.eventKind, { color: eventAccent }]}>
                {market.is_crisis ? 'Günlük pazar krizi' : 'Günlük pazar fırsatı'}
                {' · '}
                {categoryLabel}
              </Text>
              {engineLabel ? (
                <View style={[styles.engineTag, { borderColor: c.border, backgroundColor: c.cardMuted }]}>
                  <Text style={[styles.engineText, { color: isAI ? c.success : c.textSecondary }]}>
                    {engineLabel}
                  </Text>
                </View>
              ) : null}
            </View>

            <Text style={[styles.eventTitle, { color: c.text }]}>{market.event_name}</Text>
            <Text style={[styles.bodyText, { color: c.textSecondary }]}>{market.description}</Text>

            <View style={[styles.eventStats, { borderTopColor: c.border }]}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Risk skoru</Text>
                <Text style={[styles.statValue, { color: c.text }]}>
                  {formatDecimalTR(Number(market.risk_score), 1)} / 10
                </Text>
              </View>
              <View style={[styles.statDivider, { backgroundColor: c.border }]} />
              <View style={{ flex: 1, paddingLeft: 12 }}>
                <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Talep etkisi</Text>
                <Text
                  style={[
                    styles.statValue,
                    { color: Number(market.impact_multiplier) >= 1 ? c.success : c.danger },
                  ]}
                >
                  {impactText}
                </Text>
              </View>
            </View>

            {marketMeta?.cost_note ? (
              <Text style={[styles.costNote, { color: c.accent, borderTopColor: c.border }]}>
                Maliyet notu: {marketMeta.cost_note}
              </Text>
            ) : null}

            {marketMeta?.fallback_reason ? (
              <Text style={[styles.helperText, { color: c.textSecondary }]}>
                Yedek kural motoru kullanıldı ({marketMeta.fallback_reason}).
              </Text>
            ) : null}
          </View>
        ) : null}

        {/* Günlük Karar Formu */}
        {!state.is_game_over ? (
          <>
            {state.products.map((p) => {
              const basePrice = state.reference_prices?.[p.name] ?? p.price;
              const unitCost = basePrice * p.cost_ratio;
              const enteredPrice = num(prices[p.name] ?? String(p.price)) || p.price;
              const unitProfit = enteredPrice - unitCost;
              const marginPct = enteredPrice > 0 ? Math.round((unitProfit / enteredPrice) * 100) : 0;
              const belowCost = enteredPrice < unitCost;
              const lowStock = p.stock_count <= 15;
              const priceDiffPct = p.price > 0 ? ((enteredPrice - p.price) / p.price) * 100 : 0;
              const qtyVal = Math.max(0, Math.round(num(stocks[p.name] ?? '0')));
              const stockSubtotal = qtyVal * unitCost;

              return (
                <View
                  key={p.name}
                  style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}
                >
                  <View style={styles.prodHead}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={[styles.sectionTitle, { color: c.text }]}>{p.name}</Text>
                      <Text style={[styles.helperText, { color: c.textSecondary }]}>
                        Birim maliyet {formatTL(unitCost)} · Birim kâr {formatTL(unitProfit)} (%{marginPct} marj)
                      </Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Stok</Text>
                      <Text style={[styles.stockVal, { color: lowStock ? c.danger : c.text }]}>
                        {p.stock_count} adet
                      </Text>
                    </View>
                  </View>

                  <View style={[styles.divider, { backgroundColor: c.border }]} />

                  {/* Satış Fiyatı */}
                  <View style={styles.fieldGroup}>
                    <View style={styles.labelLine}>
                      <Text style={[styles.label, { color: c.textSecondary }]}>Satış fiyatı (₺)</Text>
                      <Text
                        style={[
                          styles.hintText,
                          {
                            color:
                              priceDiffPct > 15
                                ? c.danger
                                : priceDiffPct < 0
                                ? c.success
                                : c.textSecondary,
                          },
                        ]}
                      >
                        {Math.abs(priceDiffPct) >= 0.5
                          ? `${priceDiffPct > 0 ? '+' : ''}${priceDiffPct.toFixed(0)}%${
                              priceDiffPct > 15 ? ' · talep düşebilir' : ''
                            }`
                          : `Mevcut: ${formatTL(p.price)}`}
                      </Text>
                    </View>
                    <TextInput
                      keyboardType="numeric"
                      value={prices[p.name] ?? ''}
                      onChangeText={(v) => setPrices((o) => ({ ...o, [p.name]: v }))}
                      style={inputStyle}
                    />
                  </View>

                  {/* Stok Alımı ve Reklam */}
                  <View style={styles.twoCol}>
                    <View style={[styles.fieldGroup, { flex: 1 }]}>
                      <View style={styles.labelLine}>
                        <Text style={[styles.label, { color: c.textSecondary }]}>Stok alımı (adet)</Text>
                        {qtyVal > 0 ? (
                          <Text style={[styles.hintText, { color: c.text }]}>
                            {formatTL(stockSubtotal)}
                          </Text>
                        ) : null}
                      </View>
                      <TextInput
                        keyboardType="numeric"
                        value={stocks[p.name] ?? ''}
                        onChangeText={(v) => setStocks((o) => ({ ...o, [p.name]: v }))}
                        placeholder="0"
                        placeholderTextColor={c.textSecondary}
                        style={inputStyle}
                      />
                    </View>

                    <View style={[styles.fieldGroup, { flex: 1 }]}>
                      <View style={styles.labelLine}>
                        <Text style={[styles.label, { color: c.textSecondary }]}>Reklam bütçesi (₺)</Text>
                      </View>
                      <TextInput
                        keyboardType="numeric"
                        value={ads[p.name] ?? ''}
                        onChangeText={(v) => setAds((o) => ({ ...o, [p.name]: v }))}
                        placeholder="0"
                        placeholderTextColor={c.textSecondary}
                        style={inputStyle}
                      />
                    </View>
                  </View>
                </View>
              );
            })}

            {/* Karar Özeti ve Günü İlerlet */}
            <View
              style={[
                styles.card,
                {
                  backgroundColor: c.backgroundElement,
                  borderColor: overBudget ? c.danger : c.border,
                },
              ]}
            >
              <View style={styles.summaryRow}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Tahmini harcama</Text>
                  <Text style={[styles.summaryVal, { color: overBudget ? c.danger : c.text }]}>
                    {formatTL(estimate)}
                  </Text>
                </View>
                <View style={{ flex: 1, alignItems: 'flex-end' }}>
                  <Text style={[styles.metricLabel, { color: c.textSecondary }]}>
                    İşlem sonrası kasa
                  </Text>
                  <Text style={[styles.summaryVal, { color: overBudget ? c.danger : c.success }]}>
                    {formatTL(cashAfter)}
                  </Text>
                </View>
              </View>

              {overBudget ? (
                <Text style={[styles.errorText, { color: c.danger }]}>
                  Harcama mevcut kasayı {formatTL(estimate - state.current_cash)} aşıyor. Devam etmek
                  için stok alımını veya reklamı azaltın.
                </Text>
              ) : null}

              <Pressable
                onPress={handlePlay}
                disabled={sim.loading || overBudget}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  {
                    backgroundColor: overBudget ? c.borderStrong : c.primary,
                    opacity: sim.loading ? 0.65 : pressed ? 0.88 : 1,
                  },
                ]}
              >
                {sim.loading ? (
                  <View style={styles.btnInner}>
                    <ActivityIndicator color="#FFFFFF" size="small" />
                    <Text style={styles.primaryBtnText}>Gün hesaplanıyor...</Text>
                  </View>
                ) : (
                  <Text style={styles.primaryBtnText}>Günü ilerlet</Text>
                )}
              </Pressable>
            </View>
          </>
        ) : null}

        {/* Önceki Günün Özeti */}
        {lastDay ? (
          <View style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <View style={styles.metaRow}>
              <Text style={[styles.sectionTitle, { color: c.text }]}>
                Gün {lastDay.played_day} sonucu
                {typeof lastDay.financial_snapshot.net_profit === 'number' ? (
                  <Text
                    style={{
                      color: lastDay.financial_snapshot.net_profit >= 0 ? c.success : c.danger,
                    }}
                  >
                    {'  ·  '}
                    {formatSignedTL(lastDay.financial_snapshot.net_profit)}
                  </Text>
                ) : null}
              </Text>
              <Pressable onPress={() => router.navigate('/finance')}>
                <Text style={[styles.linkText, { color: c.primary }]}>Finans detayı</Text>
              </Pressable>
            </View>
            <Text style={[styles.bodyText, { color: c.textSecondary }]}>
              {lastDay.financial_commentary}
            </Text>
          </View>
        ) : null}

        {sim.error ? <Text style={[styles.errorText, { color: c.danger }]}>{sim.error}</Text> : null}
        {saveError ? (
          <Text style={[styles.errorText, { color: c.danger }]}>Kayıt hatası: {saveError}</Text>
        ) : null}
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

  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    gap: 12,
  },
  topDay: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.3,
    fontVariant: ['tabular-nums'],
  },
  topCash: {
    fontSize: 20,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  progressTrack: {
    height: 3,
    borderRadius: 999,
    overflow: 'hidden',
    marginBottom: 2,
  },
  progressFill: {
    height: '100%',
  },

  card: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    gap: 10,
  },
  eventCard: {
    borderLeftWidth: 3,
  },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  eventKind: {
    fontSize: 12,
    fontWeight: '600',
    flex: 1,
  },
  engineTag: {
    borderWidth: 1,
    borderRadius: 6,
    paddingVertical: 2,
    paddingHorizontal: 8,
  },
  engineText: {
    fontSize: 11,
    fontWeight: '700',
  },
  eventTitle: {
    fontSize: 17,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 20,
  },
  eventStats: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: 1,
    paddingTop: 10,
    marginTop: 2,
  },
  statDivider: {
    width: 1,
    height: 28,
  },
  statValue: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  costNote: {
    fontSize: 12,
    fontWeight: '500',
    borderTopWidth: 1,
    paddingTop: 8,
  },

  prodHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
  },
  stockVal: {
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  divider: {
    height: 1,
  },

  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  fieldGroup: {
    gap: 6,
  },
  labelLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 6,
  },
  label: {
    fontSize: 12,
    fontWeight: '600',
  },
  hintText: {
    fontSize: 11,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  helperText: {
    fontSize: 12,
    lineHeight: 16,
  },
  twoCol: {
    flexDirection: 'row',
    gap: 10,
  },
  input: {
    height: 44,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 15,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },

  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
  },
  metricLabel: {
    fontSize: 11,
    fontWeight: '500',
  },
  summaryVal: {
    fontSize: 17,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    marginTop: 1,
  },
  primaryBtn: {
    height: 46,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
  },
  linkText: {
    fontSize: 13,
    fontWeight: '600',
  },
  errorText: {
    fontSize: 12,
    fontWeight: '500',
    lineHeight: 17,
  },
});