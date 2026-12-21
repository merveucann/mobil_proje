// src/app/index.tsx — Oyunlar ekranı: tek kategori seçimi, yeni oyun, kayıt listesi (CRUD), ayarlar
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch,
  Text, TextInput, useColorScheme, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Colors } from '@/constants/theme';
import { useSimulation } from '@/context/simulation-context';
import {
  createSimulation, deleteSimulation, getSetting, listSimulations,
  setSetting, updateSimulationMeta,
} from '@/db/database';
import {
  API_URL_SETTING_KEY, checkHealth, getDefaultApiUrl, normalizeBaseUrl,
} from '@/services/api';
import { cancelReminders, scheduleDailyReminder, triggerHaptic } from '@/services/device';
import type { SavedSimulation } from '@/types/simulation';
import { formatDateTime, formatSignedTL, formatTL, statusLabel } from '@/utils/format';

const REMINDER_KEY = 'daily_reminder';

interface CategoryOption {
  name: string;
  price: number;
  baseStock: number;
  costRatio: number;
  note: string;
}

const CATEGORIES: CategoryOption[] = [
  {
    name: 'Soya Mum',
    price: 300,
    baseStock: 60,
    costRatio: 0.55,
    note: 'Dengeli talep, orta risk',
  },
  {
    name: 'Hediye Sabun Seti',
    price: 250,
    baseStock: 80,
    costRatio: 0.5,
    note: 'Yüksek hacim, yüksek marj',
  },
  {
    name: 'Oda Kokusu Difüzörü',
    price: 400,
    baseStock: 40,
    costRatio: 0.62,
    note: 'Yüksek birim fiyat, niş talep',
  },
];

const parseNum = (s: string) => {
  const n = Number(String(s).replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};

export default function GamesScreen() {
  const scheme = useColorScheme();
  const c = Colors[scheme === 'dark' ? 'dark' : 'light'];
  const router = useRouter();
  const sim = useSimulation();

  const [items, setItems] = useState<SavedSimulation[]>([]);
  const [dbError, setDbError] = useState<string | null>(null);

  // Yeni oyun formu (Mod B: tek kategori seçimi)
  const [selectedName, setSelectedName] = useState<string>(CATEGORIES[0].name);
  const [title, setTitle] = useState('');
  const [days, setDays] = useState('7');
  const [budget, setBudget] = useState('100000');

  // Silme onayı (iki dokunuş)
  const [confirmId, setConfirmId] = useState<number | null>(null);

  // Düzenleme modalı
  const [editing, setEditing] = useState<SavedSimulation | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNote, setEditNote] = useState('');

  // Ayarlar modalı
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [apiUrl, setApiUrl] = useState('');
  const [healthMsg, setHealthMsg] = useState<string | null>(null);
  const [healthOk, setHealthOk] = useState<boolean | null>(null);
  const [reminderOn, setReminderOn] = useState(false);
  const [reminderMsg, setReminderMsg] = useState<string | null>(null);

  const errText = (e: unknown) => (e instanceof Error ? e.message : 'Bilinmeyen hata');

  const refresh = useCallback(async () => {
    try {
      setItems(await listSimulations());
      setDbError(null);
    } catch (e) {
      setDbError(errText(e));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );

  const selected = CATEGORIES.find((item) => item.name === selectedName) ?? CATEGORIES[0];
  const effectiveBudget = Math.max(0, parseNum(budget) || 100000);
  const effectiveDays = Math.max(1, Math.min(30, Math.round(parseNum(days) || 7)));
  const stockScale = Math.max(0, effectiveBudget / 100000);
  const scaledStock = Math.max(10, Math.round(selected.baseStock * stockScale));
  const dailyFixedCost = Math.max(100, Math.min(3500, Math.round(effectiveBudget * 0.012)));

  // CREATE: seçilen tek kategoriyi backend'e gönder, SQLite'a kaydet, Kriz ekranına geç
  const handleStart = async () => {
    triggerHaptic('light');
    const st = await sim.start({
      starting_budget: effectiveBudget,
      max_steps: effectiveDays,
      category: selected.name,
      products: [
        {
          name: selected.name,
          price: selected.price,
          stock_count: scaledStock,
          cost_ratio: selected.costRatio,
        },
      ],
    });
    if (!st) return;
    try {
      const autoTitle = title.trim() || `${selected.name} · ${effectiveDays} gün`;
      const id = await createSimulation({ title: autoTitle, category: selected.name, state: st });
      sim.setActiveId(id);
      setTitle('');
      await refresh();
    } catch (e) {
      setDbError(errText(e));
    }
    router.navigate('/play');
  };

  // Kayıtlı oyunu aç (bittiyse doğrudan Finans ekranına)
  const openGame = (g: SavedSimulation) => {
    triggerHaptic('light');
    sim.restore(g.id, g.state, g.report);
    router.navigate(g.state.is_game_over ? '/finance' : '/play');
  };

  // DELETE
  const handleDelete = async (id: number) => {
    if (confirmId !== id) {
      triggerHaptic('warning');
      setConfirmId(id);
      return;
    }
    try {
      await deleteSimulation(id);
      if (sim.activeId === id) sim.reset();
      setConfirmId(null);
      triggerHaptic('light');
      await refresh();
    } catch (e) {
      setDbError(errText(e));
    }
  };

  // UPDATE
  const openEdit = (g: SavedSimulation) => {
    setEditing(g);
    setEditTitle(g.title);
    setEditNote(g.note);
  };
  const saveEdit = async () => {
    if (!editing) return;
    try {
      await updateSimulationMeta(editing.id, { title: editTitle, note: editNote });
      setEditing(null);
      await refresh();
    } catch (e) {
      setDbError(errText(e));
    }
  };

  // Ayarlar
  const openSettings = async () => {
    setHealthMsg(null);
    setHealthOk(null);
    setReminderMsg(null);
    let saved: string | null = null;
    let reminder: string | null = null;
    try {
      saved = await getSetting(API_URL_SETTING_KEY);
      reminder = await getSetting(REMINDER_KEY);
    } catch {
      // SQLite henüz hazır değilse varsayılana düş
    }
    setApiUrl(saved ?? getDefaultApiUrl());
    setReminderOn(reminder === '1');
    setSettingsOpen(true);
  };

  const saveSettings = async () => {
    try {
      await setSetting(API_URL_SETTING_KEY, normalizeBaseUrl(apiUrl));
      setSettingsOpen(false);
    } catch (e) {
      setHealthOk(false);
      setHealthMsg(errText(e));
    }
  };

  const testHealth = async () => {
    setHealthOk(null);
    setHealthMsg('Kontrol ediliyor...');
    try {
      const r = await checkHealth(normalizeBaseUrl(apiUrl));
      setHealthOk(true);
      setHealthMsg(`Bağlandı: ${r.service} (${r.status})`);
    } catch (e) {
      setHealthOk(false);
      setHealthMsg(errText(e));
    }
  };

  const toggleReminder = async (value: boolean) => {
    setReminderMsg(null);
    try {
      if (value) {
        const ok = await scheduleDailyReminder(20, 0);
        if (!ok) {
          setReminderOn(false);
          setReminderMsg('Hatırlatma yalnızca telefonda ve bildirim izni verildiğinde çalışır.');
          return;
        }
        await setSetting(REMINDER_KEY, '1');
        setReminderOn(true);
        setReminderMsg('Her akşam 20:00’de bildirim gönderilecek.');
      } else {
        await cancelReminders();
        await setSetting(REMINDER_KEY, '0');
        setReminderOn(false);
        setReminderMsg('Günlük hatırlatma kapatıldı.');
      }
    } catch (e) {
      setReminderMsg(errText(e));
    }
  };

  const inputStyle = [
    styles.input,
    { color: c.text, backgroundColor: c.backgroundElement, borderColor: c.border },
  ];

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
        {/* Sayfa Başlığı */}
        <View style={styles.header}>
          <View style={{ gap: 2 }}>
            <Text style={[styles.title, { color: c.text }]}>Oyunlar</Text>
            <Text style={[styles.subtitle, { color: c.textSecondary }]}>
              Kategori seçip yeni bir atölye simülasyonu başlatın.
            </Text>
          </View>
          <Pressable
            onPress={openSettings}
            style={({ pressed }) => [
              styles.settingsBtn,
              { backgroundColor: c.backgroundElement, borderColor: c.border, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Text style={[styles.settingsText, { color: c.text }]}>Ayarlar</Text>
          </Pressable>
        </View>

        {/* Yeni Simülasyon Formu */}
        <View style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
          <Text style={[styles.sectionTitle, { color: c.text }]}>Yeni simülasyon</Text>

          {/* Kategori Radio Listesi */}
          <View style={styles.fieldGroup}>
            <Text style={[styles.label, { color: c.textSecondary }]}>Kategori seçin</Text>
            <View style={[styles.radioList, { borderColor: c.border }]}>
              {CATEGORIES.map((item, idx) => {
                const active = item.name === selected.name;
                const unitCost = Math.round(item.price * item.costRatio);
                const marginPct = Math.round((1 - item.costRatio) * 100);
                const itemStock = Math.max(10, Math.round(item.baseStock * stockScale));
                return (
                  <Pressable
                    key={item.name}
                    onPress={() => {
                      triggerHaptic('light');
                      setSelectedName(item.name);
                    }}
                    style={({ pressed }) => [
                      styles.radioRow,
                      idx > 0 && { borderTopWidth: 1, borderTopColor: c.border },
                      {
                        backgroundColor: active ? c.primaryLight : c.backgroundElement,
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.radioOuter,
                        { borderColor: active ? c.primary : c.borderStrong },
                      ]}
                    >
                      {active ? <View style={[styles.radioInner, { backgroundColor: c.primary }]} /> : null}
                    </View>
                    <View style={{ flex: 1, gap: 2 }}>
                      <View style={styles.radioTopLine}>
                        <Text style={[styles.radioTitle, { color: c.text }]}>{item.name}</Text>
                        <Text style={[styles.radioPrice, { color: c.text }]}>{formatTL(item.price)}</Text>
                      </View>
                      <Text style={[styles.radioMeta, { color: c.textSecondary }]}>
                        Maliyet {formatTL(unitCost)} (%{marginPct} marj) · {itemStock} adet · {item.note}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* Gün ve Bütçe */}
          <View style={styles.twoCol}>
            <View style={[styles.fieldGroup, { flex: 1 }]}>
              <Text style={[styles.label, { color: c.textSecondary }]}>Gün sayısı</Text>
              <TextInput
                keyboardType="numeric"
                value={days}
                onChangeText={setDays}
                placeholder="7"
                placeholderTextColor={c.textSecondary}
                style={inputStyle}
              />
            </View>
            <View style={[styles.fieldGroup, { flex: 1.4 }]}>
              <Text style={[styles.label, { color: c.textSecondary }]}>Başlangıç bütçesi (₺)</Text>
              <TextInput
                keyboardType="numeric"
                value={budget}
                onChangeText={setBudget}
                placeholder="100000"
                placeholderTextColor={c.textSecondary}
                style={inputStyle}
              />
            </View>
          </View>

          {/* İsteğe Bağlı Başlık */}
          <View style={styles.fieldGroup}>
            <Text style={[styles.label, { color: c.textSecondary }]}>Oyun adı (isteğe bağlı)</Text>
            <TextInput
              value={title}
              onChangeText={setTitle}
              placeholder={`${selected.name} denemesi`}
              placeholderTextColor={c.textSecondary}
              style={inputStyle}
            />
          </View>

          <Text style={[styles.helperText, { color: c.textSecondary }]}>
            Başlangıç stoğu: {scaledStock} adet · Günlük sabit gider: {formatTL(dailyFixedCost)}
          </Text>

          <Pressable
            onPress={handleStart}
            disabled={sim.loading}
            style={({ pressed }) => [
              styles.primaryBtn,
              { backgroundColor: c.primary, opacity: sim.loading ? 0.6 : pressed ? 0.88 : 1 },
            ]}
          >
            {sim.loading ? (
              <View style={styles.btnInner}>
                <ActivityIndicator color="#FFFFFF" size="small" />
                <Text style={styles.primaryBtnText}>Başlatılıyor...</Text>
              </View>
            ) : (
              <Text style={styles.primaryBtnText}>Simülasyonu başlat</Text>
            )}
          </Pressable>

          {sim.error ? <Text style={[styles.errorText, { color: c.danger }]}>{sim.error}</Text> : null}
        </View>

        {dbError ? <Text style={[styles.errorText, { color: c.danger }]}>Veritabanı: {dbError}</Text> : null}

        {/* Kayıtlı Simülasyonlar */}
        <View style={styles.listHead}>
          <Text style={[styles.sectionTitle, { color: c.text }]}>Kayıtlı simülasyonlar</Text>
          <Text style={[styles.countText, { color: c.textSecondary }]}>{items.length}</Text>
        </View>

        {items.length === 0 ? (
          <View style={[styles.emptyBox, { borderColor: c.border, backgroundColor: c.backgroundElement }]}>
            <Text style={[styles.emptyTitle, { color: c.text }]}>Henüz kayıt yok</Text>
            <Text style={[styles.helperText, { color: c.textSecondary, textAlign: 'center' }]}>
              Başlattığınız oyunlar bu alanda otomatik olarak saklanır.
            </Text>
          </View>
        ) : (
          items.map((g) => {
            const isOver = g.state.is_game_over;
            const isBankrupt = g.state.bankruptcy;
            const progressPct = Math.max(
              0,
              Math.min(100, (g.current_day / Math.max(1, g.max_steps)) * 100),
            );
            const statusColor = isBankrupt ? c.danger : isOver ? c.success : c.textSecondary;
            const profitColor = g.net_profit >= 0 ? c.success : c.danger;

            return (
              <View
                key={g.id}
                style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}
              >
                <View style={styles.gameHead}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[styles.gameTitle, { color: c.text }]} numberOfLines={1}>
                      {g.title}
                    </Text>
                    <Text style={[styles.helperText, { color: c.textSecondary }]}>
                      <Text style={{ color: statusColor, fontWeight: '600' }}>
                        {statusLabel(g.status)}
                      </Text>
                      {' · '}
                      Gün {g.current_day}/{g.max_steps}
                      {' · '}
                      {formatDateTime(g.updated_at)}
                    </Text>
                  </View>

                  {g.grade ? (
                    <View style={[styles.gradeBox, { borderColor: c.border, backgroundColor: c.cardMuted }]}>
                      <Text style={[styles.gradeText, { color: c.text }]}>{g.grade}</Text>
                      {g.final_score !== null ? (
                        <Text style={[styles.gradeScore, { color: c.textSecondary }]}>
                          {g.final_score}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}
                </View>

                <View style={[styles.progressTrack, { backgroundColor: c.backgroundSelected }]}>
                  <View
                    style={[
                      styles.progressFill,
                      { width: `${progressPct}%`, backgroundColor: isBankrupt ? c.danger : c.primary },
                    ]}
                  />
                </View>

                <View style={styles.metricsRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Kasa</Text>
                    <Text style={[styles.metricVal, { color: c.text }]}>{formatTL(g.current_cash)}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Net kâr / zarar</Text>
                    <Text style={[styles.metricVal, { color: profitColor }]}>
                      {formatSignedTL(g.net_profit)}
                    </Text>
                  </View>
                </View>

                {g.note ? (
                  <Text style={[styles.noteLine, { color: c.textSecondary, borderTopColor: c.border }]}>
                    Not: {g.note}
                  </Text>
                ) : null}

                <View style={styles.actionsRow}>
                  <Pressable
                    onPress={() => openGame(g)}
                    style={({ pressed }) => [
                      styles.btnPrimarySm,
                      { backgroundColor: c.primary, opacity: pressed ? 0.85 : 1 },
                    ]}
                  >
                    <Text style={styles.btnPrimarySmText}>
                      {isOver ? 'Finansı aç' : 'Devam et'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => openEdit(g)}
                    style={({ pressed }) => [
                      styles.btnGhostSm,
                      { borderColor: c.border, opacity: pressed ? 0.7 : 1 },
                    ]}
                  >
                    <Text style={[styles.btnGhostSmText, { color: c.text }]}>Düzenle</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => handleDelete(g.id)}
                    style={({ pressed }) => [
                      styles.btnGhostSm,
                      {
                        borderColor: confirmId === g.id ? c.danger : c.border,
                        backgroundColor: confirmId === g.id ? c.danger : 'transparent',
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.btnGhostSmText,
                        { color: confirmId === g.id ? '#FFFFFF' : c.danger },
                      ]}
                    >
                      {confirmId === g.id ? 'Silmeyi onayla' : 'Sil'}
                    </Text>
                  </Pressable>
                  {confirmId === g.id ? (
                    <Pressable
                      onPress={() => setConfirmId(null)}
                      style={[styles.btnGhostSm, { borderColor: c.border }]}
                    >
                      <Text style={[styles.btnGhostSmText, { color: c.textSecondary }]}>Vazgeç</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </ScrollView>

      {/* Düzenleme Modalı */}
      <Modal
        visible={editing !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setEditing(null)}
      >
        <View style={styles.overlay}>
          <View style={[styles.modal, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.sectionTitle, { color: c.text }]}>Kaydı düzenle</Text>
            <View style={styles.fieldGroup}>
              <Text style={[styles.label, { color: c.textSecondary }]}>Başlık</Text>
              <TextInput
                value={editTitle}
                onChangeText={setEditTitle}
                placeholder="Başlık"
                placeholderTextColor={c.textSecondary}
                style={inputStyle}
              />
            </View>
            <View style={styles.fieldGroup}>
              <Text style={[styles.label, { color: c.textSecondary }]}>Not</Text>
              <TextInput
                value={editNote}
                onChangeText={setEditNote}
                placeholder="Kısa not"
                placeholderTextColor={c.textSecondary}
                multiline
                style={[inputStyle, { minHeight: 84, textAlignVertical: 'top' }]}
              />
            </View>
            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setEditing(null)}
                style={[styles.btnGhostSm, { borderColor: c.border, flex: 1, alignItems: 'center' }]}
              >
                <Text style={[styles.btnGhostSmText, { color: c.text }]}>İptal</Text>
              </Pressable>
              <Pressable
                onPress={saveEdit}
                style={[styles.btnPrimarySm, { backgroundColor: c.primary, flex: 1, alignItems: 'center' }]}
              >
                <Text style={styles.btnPrimarySmText}>Kaydet</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Ayarlar Modalı */}
      <Modal
        visible={settingsOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setSettingsOpen(false)}
      >
        <View style={styles.overlay}>
          <View style={[styles.modal, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.sectionTitle, { color: c.text }]}>Ayarlar</Text>

            <View style={styles.fieldGroup}>
              <Text style={[styles.label, { color: c.textSecondary }]}>Sunucu (API) adresi</Text>
              <TextInput
                value={apiUrl}
                onChangeText={setApiUrl}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="https://sunucu-adresin.onrender.com"
                placeholderTextColor={c.textSecondary}
                style={inputStyle}
              />
              <Text style={[styles.helperText, { color: c.textSecondary }]}>
                Adres sonunda eğik çizgi (/) olmamalıdır.
              </Text>
            </View>

            <Pressable
              onPress={testHealth}
              style={[styles.btnGhostSm, { borderColor: c.border, alignItems: 'center' }]}
            >
              <Text style={[styles.btnGhostSmText, { color: c.text }]}>Bağlantıyı test et</Text>
            </Pressable>

            {healthMsg ? (
              <Text
                style={[
                  styles.helperText,
                  {
                    color:
                      healthOk === true ? c.success : healthOk === false ? c.danger : c.textSecondary,
                    fontWeight: '600',
                  },
                ]}
              >
                {healthMsg}
              </Text>
            ) : null}

            <View style={[styles.divider, { backgroundColor: c.border }]} />

            <View style={styles.switchRow}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[styles.radioTitle, { color: c.text }]}>Günlük hatırlatma</Text>
                <Text style={[styles.helperText, { color: c.textSecondary }]}>
                  Her akşam 20:00’de kriz kontrolü bildirimi
                </Text>
              </View>
              <Switch
                value={reminderOn}
                onValueChange={toggleReminder}
                trackColor={{ false: c.borderStrong, true: c.primary }}
                thumbColor="#FFFFFF"
                ios_backgroundColor={c.borderStrong}
              />
            </View>

            {reminderMsg ? (
              <Text style={[styles.helperText, { color: c.textSecondary }]}>{reminderMsg}</Text>
            ) : null}

            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setSettingsOpen(false)}
                style={[styles.btnGhostSm, { borderColor: c.border, flex: 1, alignItems: 'center' }]}
              >
                <Text style={[styles.btnGhostSmText, { color: c.text }]}>Kapat</Text>
              </Pressable>
              <Pressable
                onPress={saveSettings}
                style={[styles.btnPrimarySm, { backgroundColor: c.primary, flex: 1, alignItems: 'center' }]}
              >
                <Text style={styles.btnPrimarySmText}>Kaydet</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 16,
    paddingTop: 20,
    paddingBottom: 40,
    gap: 14,
    maxWidth: 680,
    width: '100%',
    alignSelf: 'center',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    marginBottom: 2,
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  subtitle: {
    fontSize: 13,
  },
  settingsBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  settingsText: {
    fontSize: 13,
    fontWeight: '600',
  },

  card: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    gap: 12,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  fieldGroup: {
    gap: 6,
  },
  label: {
    fontSize: 12,
    fontWeight: '600',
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
    fontWeight: '500',
  },
  helperText: {
    fontSize: 12,
    lineHeight: 17,
  },

  radioList: {
    borderWidth: 1,
    borderRadius: 10,
    overflow: 'hidden',
  },
  radioRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  radioOuter: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioInner: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  radioTopLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  radioTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  radioPrice: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  radioMeta: {
    fontSize: 12,
    lineHeight: 16,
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
  errorText: {
    fontSize: 13,
    fontWeight: '500',
  },

  listHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 2,
    marginTop: 6,
  },
  countText: {
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  emptyBox: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 24,
    alignItems: 'center',
    gap: 4,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: '600',
  },

  gameHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  gameTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  gradeBox: {
    borderWidth: 1,
    borderRadius: 8,
    minWidth: 44,
    paddingVertical: 4,
    paddingHorizontal: 8,
    alignItems: 'center',
  },
  gradeText: {
    fontSize: 14,
    fontWeight: '700',
  },
  gradeScore: {
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  progressTrack: {
    height: 3,
    borderRadius: 999,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
  },
  metricsRow: {
    flexDirection: 'row',
    gap: 12,
  },
  metricLabel: {
    fontSize: 11,
    fontWeight: '500',
  },
  metricVal: {
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  noteLine: {
    fontSize: 12,
    borderTopWidth: 1,
    paddingTop: 8,
  },

  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    alignItems: 'center',
  },
  btnPrimarySm: {
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  btnPrimarySmText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
  btnGhostSm: {
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  btnGhostSmText: {
    fontSize: 13,
    fontWeight: '500',
  },

  overlay: {
    flex: 1,
    backgroundColor: 'rgba(12, 18, 16, 0.45)',
    justifyContent: 'center',
    padding: 20,
  },
  modal: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 18,
    gap: 12,
    maxWidth: 460,
    width: '100%',
    alignSelf: 'center',
  },
  modalActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  divider: {
    height: 1,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
});