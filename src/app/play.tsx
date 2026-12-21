// src/app/play.tsx — Kriz ekranı: günün krizi, ürün kararları, günü ilerlet
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Pressable, ScrollView, StyleSheet, Text,
  TextInput, useColorScheme, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Colors } from '@/constants/theme';
import { useSimulation } from '@/context/simulation-context';
import { updateSimulationProgress } from '@/db/database';
import { sendLocalAlert, triggerHaptic } from '@/services/device';
import { formatSignedTL, formatTL } from '@/utils/format';

const ACCENT = '#208AEF';
const num = (s: string) => Number(String(s).replace(',', '.')) || 0;

export default function PlayScreen() {
  const scheme = useColorScheme();
  const c = Colors[scheme === 'dark' ? 'dark' : 'light'];
  const router = useRouter();
  const sim = useSimulation();
  const { state, market, marketMeta, lastDay } = sim;

  // Her ürün için kullanıcı girdileri (anahtar = ürün adı)
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [stocks, setStocks] = useState<Record<string, string>>({});
  const [ads, setAds] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);

  // Yeni gün başlayınca (veya oyun değişince) formu sıfırla: fiyat = mevcut fiyat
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

  // Her durum değişiminde SQLite kaydını güncelle (kalıcı veri)
  useEffect(() => {
    if (!state || sim.activeId === null) return;
    updateSimulationProgress(sim.activeId, state)
      .then(() => setSaveError(null))
      .catch((e) => setSaveError(e instanceof Error ? e.message : 'Kayıt hatası'));
  }, [state, sim.activeId]);

  // Cihaz özellikleri: gün sonunda titreşim, kritik nakitte/iflasta bildirim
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
      sendLocalAlert('💀 İflas!', 'Nakit tükendi, simülasyon sona erdi.');
    } else if (s.current_cash < s.total_budget * 0.2) {
      triggerHaptic('warning');
      sendLocalAlert('⚠️ Kritik nakit', `Kasada sadece ${formatTL(s.current_cash)} kaldı.`);
    } else {
      triggerHaptic('success');
    }
  }, [lastDay]);

  // Oyun bittiğinde otomatik Finans ekranına geç (kullanıcı Kriz sekmesine dönerse tekrar yönlendirme)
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

  // Tahmini maliyet: stok = adet × MEVCUT fiyat × cost_ratio (backend kuralı), reklam = TL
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

  const input = [styles.input, { color: c.text, backgroundColor: c.background }];

  if (!state) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: c.background, justifyContent: 'center', padding: 24 }}>
        <Text style={[styles.h2, { color: c.text, textAlign: 'center' }]}>Aktif oyun yok</Text>
        <Text style={{ color: '#888', textAlign: 'center', marginVertical: 12 }}>
          Oyunlar sekmesinden yeni bir simülasyon başlat veya kayıtlı oyunu aç.
        </Text>
        <Pressable onPress={() => router.navigate('/')} style={[styles.btn, { backgroundColor: ACCENT }]}>
          <Text style={styles.btnText}>Oyunlara Git</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  const isAI = marketMeta?.engine === 'AI';
  const lowCash = state.current_cash < state.total_budget * 0.2;
  const overBudget = estimate > state.current_cash;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.background }}>
      <ScrollView contentContainerStyle={styles.container}>
        {/* Üst bilgi */}
        <View style={styles.header}>
          <Text style={[styles.h1, { color: c.text }]}>
            Gün {Math.min(state.step + 1, state.max_steps)}/{state.max_steps}
          </Text>
          <Text style={[styles.h2, { color: lowCash ? '#D93025' : c.text }]}>
            Kasa: {formatTL(state.current_cash)}
          </Text>
        </View>

        {/* Oyun bitti */}
        {state.is_game_over ? (
          <View style={[styles.card, { backgroundColor: state.bankruptcy ? '#5a1a1a' : '#1a4a2a' }]}>
            <Text style={styles.btnText}>
              {state.bankruptcy ? '💀 İflas ettin. Oyun bitti.' : '⏰ Süre doldu. Oyun bitti.'}
            </Text>
            <Pressable onPress={() => router.navigate('/finance')} style={[styles.btn, { backgroundColor: ACCENT }]}>
              <Text style={styles.btnText}>Finansı Gör</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Günün krizi */}
        {market ? (
          <View style={[styles.card, { backgroundColor: c.backgroundElement }]}>
            <View style={styles.row}>
              <Text style={[styles.h2, { color: c.text, flex: 1 }]}>
                {market.is_crisis ? '🚨 ' : '📰 '}{market.event_name}
              </Text>
              <View style={[styles.badge, { backgroundColor: marketMeta ? (isAI ? '#1E8E3E' : '#E37400') : '#666' }]}>
                <Text style={styles.badgeText}>{marketMeta ? marketMeta.engine : '—'}</Text>
              </View>
            </View>
            <Text style={{ color: c.text }}>{market.description}</Text>
            <Text style={{ color: '#888' }}>
              Risk: {market.risk_score} · Etki çarpanı: {market.impact_multiplier}
            </Text>
            {market.affected_products.length > 0 ? (
              <Text style={{ color: '#888' }}>Etkilenen: {market.affected_products.join(', ')}</Text>
            ) : null}
            {marketMeta?.cost_note ? <Text style={{ color: '#E37400' }}>💡 {marketMeta.cost_note}</Text> : null}
            {marketMeta?.fallback_reason ? (
              <Text style={{ color: '#888' }}>Yedek sebebi: {marketMeta.fallback_reason}</Text>
            ) : null}
          </View>
        ) : null}

        {/* Önceki günün sonucu */}
        {lastDay ? (
          <View style={[styles.card, { backgroundColor: c.backgroundElement }]}>
            <Text style={[styles.h3, { color: c.text }]}>Gün {lastDay.played_day} sonucu</Text>
            {typeof lastDay.financial_snapshot.net_profit === 'number' ? (
              <Text style={{ color: c.text }}>
                Net kâr: {formatSignedTL(lastDay.financial_snapshot.net_profit)}
              </Text>
            ) : null}
            <Text style={{ color: '#888' }}>{lastDay.financial_commentary}</Text>
          </View>
        ) : null}

        {/* Ürün kararları */}
        {!state.is_game_over ? (
          <>
            <Text style={[styles.h2, { color: c.text }]}>Kararların</Text>
            {state.products.map((p) => (
              <View key={p.name} style={[styles.card, { backgroundColor: c.backgroundElement }]}>
                <Text style={[styles.h3, { color: c.text }]}>{p.name}</Text>
                <Text style={{ color: '#888' }}>
                  Fiyat: {formatTL(p.price)} · Stok: {p.stock_count} adet · Birim maliyet:{' '}
                  {formatTL(p.price * p.cost_ratio)}
                </Text>
                <View style={styles.row}>
                  <View style={styles.field}>
                    <Text style={styles.label}>Yeni fiyat (₺)</Text>
                    <TextInput keyboardType="numeric" value={prices[p.name] ?? ''}
                      onChangeText={(v) => setPrices((o) => ({ ...o, [p.name]: v }))} style={input} />
                  </View>
                  <View style={styles.field}>
                    <Text style={styles.label}>Stok al (adet)</Text>
                    <TextInput keyboardType="numeric" value={stocks[p.name] ?? ''}
                      onChangeText={(v) => setStocks((o) => ({ ...o, [p.name]: v }))} style={input} />
                  </View>
                  <View style={styles.field}>
                    <Text style={styles.label}>Reklam (₺)</Text>
                    <TextInput keyboardType="numeric" value={ads[p.name] ?? ''}
                      onChangeText={(v) => setAds((o) => ({ ...o, [p.name]: v }))} style={input} />
                  </View>
                </View>
              </View>
            ))}

            <Text style={{ color: overBudget ? '#D93025' : c.text }}>
              Tahmini harcama: {formatTL(estimate)}
              {overBudget ? ' — kasadan fazla! Bu kararla gün ilerletilemez, harcamayı azalt.' : ''}
            </Text>

            {/* Kasa yetersizse buton gri ve kapalı (backend allow_overdraft=false ile de reddeder) */}
            <Pressable onPress={handlePlay} disabled={sim.loading || overBudget}
              style={[styles.btn, { backgroundColor: overBudget ? '#666' : ACCENT, opacity: sim.loading ? 0.6 : 1 }]}>
              {sim.loading ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnText}>Günü İlerlet ▶</Text>}
            </Pressable>
          </>
        ) : null}

        {sim.error ? <Text style={styles.error}>{sim.error}</Text> : null}
        {saveError ? <Text style={styles.error}>Kayıt hatası: {saveError}</Text> : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 72, gap: 12, maxWidth: 720, width: '100%', alignSelf: 'center' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' },
  h1: { fontSize: 26, fontWeight: '700' },
  h2: { fontSize: 18, fontWeight: '600' },
  h3: { fontSize: 16, fontWeight: '600' },
  card: { padding: 14, borderRadius: 14, gap: 8 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  field: { flex: 1, gap: 4 },
  label: { color: '#888', fontSize: 12 },
  input: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 15 },
  badge: { borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  badgeText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  btn: { borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  btnText: { color: '#fff', fontWeight: '600' },
  error: { color: '#D93025' },
});