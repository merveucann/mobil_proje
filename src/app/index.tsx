// src/app/index.tsx — Oyunlar ekranı: yeni oyun, kayıt listesi (CRUD), ayarlar (API adresi + günlük hatırlatma)
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Switch,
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
import { cancelReminders, scheduleDailyReminder } from '@/services/device';
import type { SavedSimulation } from '@/types/simulation';
import { formatDateTime, formatSignedTL, formatTL, statusLabel } from '@/utils/format';

const ACCENT = '#208AEF';
const REMINDER_KEY = 'daily_reminder'; // ayar tablosunda '1' = açık, '0' = kapalı

export default function GamesScreen() {
  const scheme = useColorScheme();
  const c = Colors[scheme === 'dark' ? 'dark' : 'light'];
  const router = useRouter();
  const sim = useSimulation();

  const [items, setItems] = useState<SavedSimulation[]>([]);
  const [dbError, setDbError] = useState<string | null>(null);

  // Yeni oyun formu
  const [title, setTitle] = useState('');
  const [days, setDays] = useState('7');
  const [budget, setBudget] = useState('100000');

  // Silme onayı (Alert web'de çalışmadığı için iki dokunuşlu onay)
  const [confirmId, setConfirmId] = useState<number | null>(null);

  // Düzenleme modalı
  const [editing, setEditing] = useState<SavedSimulation | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNote, setEditNote] = useState('');

  // Ayarlar modalı
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [apiUrl, setApiUrl] = useState('');
  const [healthMsg, setHealthMsg] = useState<string | null>(null);
  const [reminderOn, setReminderOn] = useState(false);
  const [reminderMsg, setReminderMsg] = useState<string | null>(null);

  const errText = (e: unknown) => (e instanceof Error ? e.message : 'Bilinmeyen hata');

  // READ: ekran her odaklandığında listeyi yeniler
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

  // CREATE: backend'den yeni oyun al, SQLite'a kaydet, Kriz ekranına geç
  const handleStart = async () => {
    const st = await sim.start({
      starting_budget: Number(budget) || 100000,
      max_steps: Math.max(1, Math.round(Number(days) || 7)),
      category: 'E-Ticaret',
    });
    if (!st) return;
    try {
      const id = await createSimulation({ title, category: 'E-Ticaret', state: st });
      sim.setActiveId(id);
      setTitle('');
      await refresh();
    } catch (e) {
      setDbError(errText(e));
    }
    router.navigate('/play');
  };

  // Kayıtlı oyunu geri yükle
  const openGame = (g: SavedSimulation) => {
    sim.restore(g.id, g.state, g.report);
    router.navigate('/play');
  };

  // DELETE
  const handleDelete = async (id: number) => {
    if (confirmId !== id) {
      setConfirmId(id);
      return;
    }
    try {
      await deleteSimulation(id);
      if (sim.activeId === id) sim.reset();
      setConfirmId(null);
      await refresh();
    } catch (e) {
      setDbError(errText(e));
    }
  };

  // UPDATE (başlık/not)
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

  // Ayarlar: API adresi + hatırlatma durumu
  const openSettings = async () => {
    setHealthMsg(null);
    setReminderMsg(null);
    let saved: string | null = null;
    let reminder: string | null = null;
    try {
      saved = await getSetting(API_URL_SETTING_KEY);
      reminder = await getSetting(REMINDER_KEY);
    } catch {
      // SQLite hazır değilse varsayılana düş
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
      setHealthMsg(errText(e));
    }
  };
  const testHealth = async () => {
    setHealthMsg('Test ediliyor...');
    try {
      const r = await checkHealth(normalizeBaseUrl(apiUrl));
      setHealthMsg(`✅ Bağlandı: ${r.service} (${r.status})`);
    } catch (e) {
      setHealthMsg(`❌ ${errText(e)}`);
    }
  };

  // Cihaz özelliği: her akşam 20:00 yerel bildirim (device.ts). Web'de false döner.
  const toggleReminder = async (value: boolean) => {
    setReminderMsg(null);
    try {
      if (value) {
        const ok = await scheduleDailyReminder(20, 0);
        if (!ok) {
          setReminderOn(false);
          setReminderMsg('Hatırlatma yalnızca telefonda ve bildirim izni verilirse çalışır.');
          return;
        }
        await setSetting(REMINDER_KEY, '1');
        setReminderOn(true);
        setReminderMsg('Her akşam 20:00’de hatırlatılacak.');
      } else {
        await cancelReminders();
        await setSetting(REMINDER_KEY, '0');
        setReminderOn(false);
        setReminderMsg('Hatırlatma kapatıldı.');
      }
    } catch (e) {
      setReminderMsg(errText(e));
    }
  };

  const input = [styles.input, { color: c.text, backgroundColor: c.backgroundElement }];

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.background }}>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.header}>
          <Text style={[styles.h1, { color: c.text }]}>StressCore</Text>
          <Pressable onPress={openSettings} style={[styles.btnSmall, { backgroundColor: c.backgroundElement }]}>
            <Text style={{ color: c.text }}>⚙ Ayarlar</Text>
          </Pressable>
        </View>

        {/* Yeni oyun */}
        <View style={[styles.card, { backgroundColor: c.backgroundElement }]}>
          <Text style={[styles.h2, { color: c.text }]}>Yeni Simülasyon</Text>
          <TextInput placeholder="Başlık (boş bırakılabilir)" placeholderTextColor="#888"
            value={title} onChangeText={setTitle} style={input} />
          <View style={styles.row}>
            <TextInput placeholder="Gün" placeholderTextColor="#888" keyboardType="numeric"
              value={days} onChangeText={setDays} style={[input, { flex: 1 }]} />
            <TextInput placeholder="Bütçe (₺)" placeholderTextColor="#888" keyboardType="numeric"
              value={budget} onChangeText={setBudget} style={[input, { flex: 2 }]} />
          </View>
          <Pressable onPress={handleStart} disabled={sim.loading}
            style={[styles.btn, { backgroundColor: ACCENT, opacity: sim.loading ? 0.6 : 1 }]}>
            {sim.loading ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnText}>Başlat</Text>}
          </Pressable>
          {sim.error ? <Text style={styles.error}>{sim.error}</Text> : null}
        </View>

        {dbError ? <Text style={styles.error}>Veritabanı: {dbError}</Text> : null}

        {/* Kayıt listesi */}
        <Text style={[styles.h2, { color: c.text }]}>Kayıtlı Oyunlar ({items.length})</Text>
        {items.length === 0 ? (
          <Text style={{ color: '#888' }}>Henüz kayıt yok. Yukarıdan bir simülasyon başlat.</Text>
        ) : null}

        {items.map((g) => (
          <View key={g.id} style={[styles.card, { backgroundColor: c.backgroundElement }]}>
            <Text style={[styles.h3, { color: c.text }]}>{g.title}</Text>
            <Text style={{ color: '#888' }}>
              {statusLabel(g.status)} · Gün {g.current_day}/{g.max_steps} · {formatDateTime(g.updated_at)}
            </Text>
            <Text style={{ color: c.text }}>
              Kasa: {formatTL(g.current_cash)} · Net: {formatSignedTL(g.net_profit)}
            </Text>
            {g.grade ? <Text style={{ color: c.text }}>Not: {g.grade} ({g.final_score})</Text> : null}
            {g.note ? <Text style={{ color: '#888' }}>📝 {g.note}</Text> : null}
            <View style={styles.row}>
              <Pressable onPress={() => openGame(g)} style={[styles.btnSmall, { backgroundColor: ACCENT }]}>
                <Text style={styles.btnText}>Aç</Text>
              </Pressable>
              <Pressable onPress={() => openEdit(g)} style={[styles.btnSmall, { backgroundColor: c.background }]}>
                <Text style={{ color: c.text }}>Düzenle</Text>
              </Pressable>
              <Pressable onPress={() => handleDelete(g.id)}
                style={[styles.btnSmall, { backgroundColor: confirmId === g.id ? '#D93025' : c.background }]}>
                <Text style={{ color: confirmId === g.id ? '#fff' : c.text }}>
                  {confirmId === g.id ? 'Emin misin?' : 'Sil'}
                </Text>
              </Pressable>
            </View>
          </View>
        ))}
      </ScrollView>

      {/* Düzenleme modalı */}
      <Modal visible={editing !== null} transparent animationType="fade">
        <View style={styles.overlay}>
          <View style={[styles.modal, { backgroundColor: c.background }]}>
            <Text style={[styles.h2, { color: c.text }]}>Kaydı Düzenle</Text>
            <TextInput value={editTitle} onChangeText={setEditTitle} placeholder="Başlık"
              placeholderTextColor="#888" style={input} />
            <TextInput value={editNote} onChangeText={setEditNote} placeholder="Not"
              placeholderTextColor="#888" multiline style={[input, { minHeight: 80 }]} />
            <View style={styles.row}>
              <Pressable onPress={saveEdit} style={[styles.btnSmall, { backgroundColor: ACCENT }]}>
                <Text style={styles.btnText}>Kaydet</Text>
              </Pressable>
              <Pressable onPress={() => setEditing(null)} style={[styles.btnSmall, { backgroundColor: c.backgroundElement }]}>
                <Text style={{ color: c.text }}>İptal</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Ayarlar modalı */}
      <Modal visible={settingsOpen} transparent animationType="fade">
        <View style={styles.overlay}>
          <View style={[styles.modal, { backgroundColor: c.background }]}>
            <Text style={[styles.h2, { color: c.text }]}>API Adresi</Text>
            <TextInput value={apiUrl} onChangeText={setApiUrl} autoCapitalize="none"
              placeholder="http://192.168.1.25:8000" placeholderTextColor="#888" style={input} />
            {healthMsg ? <Text style={{ color: c.text }}>{healthMsg}</Text> : null}
            <View style={styles.row}>
              <Pressable onPress={testHealth} style={[styles.btnSmall, { backgroundColor: c.backgroundElement }]}>
                <Text style={{ color: c.text }}>Bağlantıyı Test Et</Text>
              </Pressable>
            </View>

            {/* Günlük hatırlatma anahtarı */}
            <View style={styles.switchRow}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.h3, { color: c.text }]}>Günlük hatırlatma</Text>
                <Text style={{ color: '#888', fontSize: 12 }}>Her akşam 20:00’de kriz kontrolü bildirimi</Text>
              </View>
              <Switch value={reminderOn} onValueChange={toggleReminder} />
            </View>
            {reminderMsg ? <Text style={{ color: '#888' }}>{reminderMsg}</Text> : null}

            <View style={styles.row}>
              <Pressable onPress={saveSettings} style={[styles.btnSmall, { backgroundColor: ACCENT }]}>
                <Text style={styles.btnText}>Kaydet</Text>
              </Pressable>
              <Pressable onPress={() => setSettingsOpen(false)} style={[styles.btnSmall, { backgroundColor: c.backgroundElement }]}>
                <Text style={{ color: c.text }}>Kapat</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 72, gap: 12, maxWidth: 720, width: '100%', alignSelf: 'center' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  h1: { fontSize: 28, fontWeight: '700' },
  h2: { fontSize: 18, fontWeight: '600' },
  h3: { fontSize: 16, fontWeight: '600' },
  card: { padding: 14, borderRadius: 14, gap: 8 },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  input: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  btn: { borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  btnSmall: { borderRadius: 10, paddingVertical: 8, paddingHorizontal: 14 },
  btnText: { color: '#fff', fontWeight: '600' },
  error: { color: '#D93025' },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 20 },
  modal: { borderRadius: 16, padding: 16, gap: 10, maxWidth: 520, width: '100%', alignSelf: 'center' },
});