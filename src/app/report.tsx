// src/app/report.tsx
// Oyun sonu (veya ara) karne ekranı: puan, harf notu, arketip, rozetler,
// güçlü/zayıf yönler, AI CFO değerlendirmesi, SQLite kaydı ve PDF paylaşımı.
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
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
import { updateSimulationProgress } from '@/db/database';
import { shareReportPdf } from '@/services/pdf';
import type { ReportResponse } from '@/types/simulation';
import {
  formatDateTime,
  formatPercent,
  formatSignedTL,
  formatTL,
  statusLabel,
} from '@/utils/format';

const ACCENT = '#2563EB';
const SUCCESS = '#16A34A';
const DANGER = '#DC2626';
const WARN = '#D97706';

function gradeColor(grade: string): string {
  if (grade.startsWith('A')) return SUCCESS;
  if (grade.startsWith('B')) return ACCENT;
  if (grade.startsWith('C')) return WARN;
  return DANGER;
}

/** Satır içi **kalın** metinleri React Native Text bileşenine çevirir */
function renderInlineBold(text: string, color: string) {
  const parts = text.split(/(\*\*.*?\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <Text key={idx} style={{ fontWeight: '700', color }}>
          {part.slice(2, -2)}
        </Text>
      );
    }
    return <Text key={idx}>{part}</Text>;
  });
}

/** AI'dan gelen sade Markdown metnini okunabilir kart satırlarına çevirir */
function MarkdownView({
  markdown,
  textColor,
  secondaryColor,
  dividerColor,
}: {
  markdown: string;
  textColor: string;
  secondaryColor: string;
  dividerColor: string;
}) {
  const lines = markdown.split(/\r?\n/);

  return (
    <View style={styles.mdContainer}>
      {lines.map((rawLine, index) => {
        const line = rawLine.trim();
        if (!line) return <View key={index} style={{ height: 6 }} />;
        if (/^-{3,}$/.test(line)) {
          return (
            <View
              key={index}
              style={[styles.mdDivider, { backgroundColor: dividerColor }]}
            />
          );
        }
        if (line.startsWith('### ')) {
          return (
            <Text key={index} style={[styles.mdH3, { color: textColor }]}>
              {renderInlineBold(line.slice(4), textColor)}
            </Text>
          );
        }
        if (line.startsWith('## ')) {
          return (
            <Text key={index} style={[styles.mdH2, { color: textColor }]}>
              {renderInlineBold(line.slice(3), textColor)}
            </Text>
          );
        }
        if (line.startsWith('# ')) {
          return (
            <Text key={index} style={[styles.mdH1, { color: textColor }]}>
              {renderInlineBold(line.slice(2), textColor)}
            </Text>
          );
        }
        if (/^[-*•]\s+/.test(line)) {
          return (
            <View key={index} style={styles.mdBulletRow}>
              <Text style={[styles.mdBulletDot, { color: ACCENT }]}>•</Text>
              <Text style={[styles.mdBody, { color: secondaryColor, flex: 1 }]}>
                {renderInlineBold(line.replace(/^[-*•]\s+/, ''), textColor)}
              </Text>
            </View>
          );
        }
        return (
          <Text key={index} style={[styles.mdBody, { color: secondaryColor }]}>
            {renderInlineBold(line, textColor)}
          </Text>
        );
      })}
    </View>
  );
}

export default function ReportScreen() {
  const scheme = useColorScheme();
  const colors = Colors[scheme === 'dark' ? 'dark' : 'light'];
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const { state, report, activeId, loading, error, loadReport } = useSimulation();

  const [pdfBusy, setPdfBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  // Yalnızca kullanıcı "Karneyi Oluştur / Yenile" dediğinde yeni sonucu SQLite'a yazar
  const awaitingSaveRef = useRef(false);
  const previousReportRef = useRef<ReportResponse | null>(null);

  useEffect(() => {
    if (!awaitingSaveRef.current || loading) return;
    if (report && report !== previousReportRef.current) {
      awaitingSaveRef.current = false;
      previousReportRef.current = report;

      if (activeId !== null) {
        updateSimulationProgress(activeId, report.state, report)
          .then(() => setSaveMessage('Karne yerel veritabanına kaydedildi.'))
          .catch(() => setSaveMessage('Karne alındı ancak veritabanına kaydedilemedi.'));
      }
      return;
    }
    if (error) {
      awaitingSaveRef.current = false;
    }
  }, [activeId, error, loading, report]);

  const handleGenerateReport = async () => {
    setStatusMessage(null);
    setSaveMessage(null);
    previousReportRef.current = report;
    awaitingSaveRef.current = true;
    await loadReport();
  };

  const handleExportPdf = async () => {
    if (!report) return;
    setPdfBusy(true);
    setStatusMessage(null);
    try {
      const result = await shareReportPdf(report, state?.category ?? undefined);
      if (result === 'printed') {
        setStatusMessage('Yazdır / PDF olarak kaydet penceresi açıldı.');
      } else if (result === 'unavailable') {
        setStatusMessage('Bu cihazda PDF paylaşım özelliği kullanılamıyor.');
      } else {
        setStatusMessage('PDF karnesi paylaşıma hazırlandı.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'PDF oluşturulamadı.';
      if (Platform.OS === 'web') {
        setStatusMessage(`PDF hatası: ${msg}`);
      } else {
        Alert.alert('PDF Hatası', msg);
      }
    } finally {
      setPdfBusy(false);
    }
  };

  // Aktif oyun yoksa kullanıcıyı Oyunlar sekmesine yönlendir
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
          Karne oluşturmak için önce Oyunlar sekmesinden bir simülasyon başlat veya kayıtlı bir
          oyun aç.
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

  // Henüz karne üretilmediyse özet + oluşturma butonu göster
  if (!report) {
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.background }}
        contentContainerStyle={[
          styles.content,
          { paddingTop: insets.top + Spacing.three, paddingBottom: insets.bottom + Spacing.five },
        ]}>
        <Text style={[styles.pageTitle, { color: colors.text }]}>Simülasyon Karnesi</Text>
        <Text style={[styles.pageSubtitle, { color: colors.textSecondary }]}>
          {state.is_game_over
            ? 'Oyun tamamlandı. Yapay zekâ destekli performans karneni oluşturabilirsin.'
            : 'Oyun devam ediyor. İstersen mevcut güne göre ara karne de oluşturabilirsin.'}
        </Text>

        <View
          style={[
            styles.card,
            { backgroundColor: colors.backgroundElement, borderColor: colors.backgroundSelected },
          ]}>
          <View style={styles.summaryRow}>
            <View style={styles.summaryCell}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>Durum</Text>
              <Text style={[styles.value, { color: colors.text }]}>
                {statusLabel(currentStatus)}
              </Text>
            </View>
            <View style={styles.summaryCell}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>Gün</Text>
              <Text style={[styles.value, { color: colors.text }]}>
                {state.step} / {state.max_steps}
              </Text>
            </View>
          </View>
          <View style={styles.summaryRow}>
            <View style={styles.summaryCell}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>Güncel Kasa</Text>
              <Text style={[styles.value, { color: colors.text }]}>
                {formatTL(state.current_cash)}
              </Text>
            </View>
            <View style={styles.summaryCell}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>Net Kâr</Text>
              <Text
                style={[
                  styles.value,
                  { color: state.net_profit >= 0 ? SUCCESS : DANGER },
                ]}>
                {formatSignedTL(state.net_profit)}
              </Text>
            </View>
          </View>
        </View>

        {error ? (
          <View style={[styles.noticeBox, { borderColor: DANGER }]}>
            <Text style={{ color: DANGER, fontSize: 13 }}>{error}</Text>
          </View>
        ) : null}

        <Pressable
          onPress={() => void handleGenerateReport()}
          disabled={loading}
          style={[styles.primaryBtn, loading && styles.disabledBtn]}>
          {loading ? (
            <View style={styles.btnInner}>
              <ActivityIndicator color="#FFFFFF" size="small" />
              <Text style={styles.primaryBtnText}>Karne Hazırlanıyor...</Text>
            </View>
          ) : (
            <Text style={styles.primaryBtnText}>Karneyi Oluştur</Text>
          )}
        </Pressable>
      </ScrollView>
    );
  }

  // Karne verisini güvenli şekilde oku
  const reportData = report.report;
  const scorecard = report.ai_scorecard;
  const finalState = report.state;

  const grade = String(reportData.grade || scorecard.grade || 'D');
  const score = typeof reportData.final_score === 'number' ? Math.round(reportData.final_score) : 0;
  const archetype = String(reportData.archetype || scorecard.archetype || 'İş İnsanı');
  const profitLoss =
    typeof reportData.profit_loss === 'number' ? reportData.profit_loss : finalState.net_profit;
  const survivalDays =
    typeof reportData.survival_days === 'number' ? reportData.survival_days : finalState.step;
  const cashChangeRatio =
    finalState.total_budget > 0
      ? (finalState.current_cash - finalState.total_budget) / finalState.total_budget
      : 0;

  const engine = String(scorecard.engine || 'FALLBACK');
  const fallbackReason = scorecard.fallback_reason ? String(scorecard.fallback_reason) : null;
  const badges = Array.isArray(reportData.badges) ? reportData.badges : [];
  const strengths = Array.isArray(reportData.strengths) ? reportData.strengths : [];
  const weaknesses = Array.isArray(reportData.weaknesses) ? reportData.weaknesses : [];
  const feedback = typeof reportData.feedback === 'string' ? reportData.feedback : '';
  const markdown = typeof scorecard.report_markdown === 'string' ? scorecard.report_markdown : '';

  const badgeBg = gradeColor(grade);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={[
        styles.content,
        { paddingTop: insets.top + Spacing.three, paddingBottom: insets.bottom + Spacing.five },
      ]}>
      <View style={styles.topRow}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.pageTitle, { color: colors.text }]}>Simülasyon Karnesi</Text>
          <Text style={[styles.metaText, { color: colors.textSecondary }]}>
            {formatDateTime(reportData.generated_at)}
          </Text>
        </View>
        <View style={[styles.engineBadge, { backgroundColor: engine === 'AI' ? SUCCESS : WARN }]}>
          <Text style={styles.engineBadgeText}>{engine}</Text>
        </View>
      </View>

      {fallbackReason ? (
        <Text style={[styles.fallbackNote, { color: colors.textSecondary }]}>
          Yedek motor sebebi: {fallbackReason}
        </Text>
      ) : null}

      {/* Puan ve Harf Notu Kartı */}
      <View
        style={[
          styles.heroCard,
          { backgroundColor: colors.backgroundElement, borderColor: badgeBg },
        ]}>
        <View style={[styles.gradeCircle, { backgroundColor: badgeBg }]}>
          <Text style={styles.gradeText}>{grade}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.scoreTitle, { color: colors.text }]}>{score} / 100 Puan</Text>
          <Text style={[styles.archetypeText, { color: ACCENT }]}>{archetype}</Text>
          <Text style={[styles.metaText, { color: colors.textSecondary }]}>
            Durum: {statusLabel(currentStatus)} • {survivalDays}/{finalState.max_steps} gün
          </Text>
        </View>
      </View>

      {/* Özet Sayılar */}
      <View style={styles.metricsGrid}>
        <View style={[styles.metricBox, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.label, { color: colors.textSecondary }]}>Final Kasa</Text>
          <Text style={[styles.metricVal, { color: colors.text }]}>
            {formatTL(finalState.current_cash)}
          </Text>
        </View>
        <View style={[styles.metricBox, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.label, { color: colors.textSecondary }]}>Net Kâr / Zarar</Text>
          <Text style={[styles.metricVal, { color: profitLoss >= 0 ? SUCCESS : DANGER }]}>
            {formatSignedTL(profitLoss)}
          </Text>
        </View>
        <View style={[styles.metricBox, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.label, { color: colors.textSecondary }]}>Nakit Değişimi</Text>
          <Text style={[styles.metricVal, { color: cashChangeRatio >= 0 ? SUCCESS : DANGER }]}>
            {formatPercent(cashChangeRatio)}
          </Text>
        </View>
        <View style={[styles.metricBox, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.label, { color: colors.textSecondary }]}>Toplam Gelir</Text>
          <Text style={[styles.metricVal, { color: colors.text }]}>
            {formatTL(finalState.cumulative_revenue)}
          </Text>
        </View>
      </View>

      {/* Rozetler */}
      {badges.length > 0 ? (
        <View style={[styles.card, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>Kazanılan Rozetler</Text>
          <View style={styles.badgeWrap}>
            {badges.map((badge, idx) => (
              <View key={idx} style={styles.badgePill}>
                <Text style={styles.badgePillText}>{badge}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* Genel Değerlendirme */}
      {feedback ? (
        <View style={[styles.card, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>Genel Değerlendirme</Text>
          <Text style={[styles.bodyText, { color: colors.textSecondary }]}>{feedback}</Text>
        </View>
      ) : null}

      {/* Güçlü ve Zayıf Yönler */}
      {strengths.length > 0 ? (
        <View style={[styles.card, styles.goodCard]}>
          <Text style={[styles.sectionTitle, { color: '#166534' }]}>Güçlü Yönler</Text>
          {strengths.map((item, idx) => (
            <View key={idx} style={styles.bulletRow}>
              <Text style={{ color: '#16A34A', fontWeight: '700' }}>+</Text>
              <Text style={[styles.bodyText, { color: '#14532D', flex: 1 }]}>{item}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {weaknesses.length > 0 ? (
        <View style={[styles.card, styles.warnCard]}>
          <Text style={[styles.sectionTitle, { color: '#991B1B' }]}>Gelişim Alanları</Text>
          {weaknesses.map((item, idx) => (
            <View key={idx} style={styles.bulletRow}>
              <Text style={{ color: DANGER, fontWeight: '700' }}>−</Text>
              <Text style={[styles.bodyText, { color: '#7F1D1D', flex: 1 }]}>{item}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {/* AI CFO Raporu */}
      {markdown ? (
        <View style={[styles.card, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            CFO Yapay Zekâ Değerlendirmesi
          </Text>
          <MarkdownView
            markdown={markdown}
            textColor={colors.text}
            secondaryColor={colors.textSecondary}
            dividerColor={colors.backgroundSelected}
          />
        </View>
      ) : null}

      {/* Durum / Hata Mesajları */}
      {saveMessage ? (
        <Text style={[styles.infoText, { color: SUCCESS }]}>{saveMessage}</Text>
      ) : null}
      {statusMessage ? (
        <Text style={[styles.infoText, { color: ACCENT }]}>{statusMessage}</Text>
      ) : null}
      {error ? (
        <View style={[styles.noticeBox, { borderColor: DANGER }]}>
          <Text style={{ color: DANGER, fontSize: 13 }}>{error}</Text>
        </View>
      ) : null}

      {/* İşlem Butonları */}
      <Pressable
        onPress={() => void handleExportPdf()}
        disabled={pdfBusy}
        style={[styles.primaryBtn, pdfBusy && styles.disabledBtn]}>
        {pdfBusy ? (
          <ActivityIndicator color="#FFFFFF" size="small" />
        ) : (
          <Text style={styles.primaryBtnText}>
            {Platform.OS === 'web' ? 'PDF Kaydet / Yazdır' : 'PDF Olarak Paylaş'}
          </Text>
        )}
      </Pressable>

      <View style={styles.actionRow}>
        <Pressable
          onPress={() => void handleGenerateReport()}
          disabled={loading}
          style={[styles.secondaryBtn, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.secondaryBtnText, { color: colors.text }]}>
            {loading ? 'Yenileniyor...' : 'Karneyi Yenile'}
          </Text>
        </Pressable>
        <Pressable
          onPress={() => router.push('/')}
          style={[styles.secondaryBtn, { backgroundColor: colors.backgroundElement }]}>
          <Text style={[styles.secondaryBtnText, { color: colors.text }]}>Oyunlara Dön</Text>
        </Pressable>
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
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  pageTitle: {
    fontSize: 26,
    fontWeight: '800',
  },
  pageSubtitle: {
    fontSize: 14,
    lineHeight: 20,
  },
  metaText: {
    fontSize: 12,
    marginTop: 2,
  },
  fallbackNote: {
    fontSize: 12,
    marginTop: -Spacing.two,
  },
  engineBadge: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  engineBadgeText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  heroCard: {
    borderWidth: 2,
    borderRadius: 16,
    padding: Spacing.three,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  gradeCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gradeText: {
    color: '#FFFFFF',
    fontSize: 28,
    fontWeight: '800',
  },
  scoreTitle: {
    fontSize: 22,
    fontWeight: '800',
  },
  archetypeText: {
    fontSize: 15,
    fontWeight: '700',
    marginTop: 2,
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
    gap: 4,
  },
  label: {
    fontSize: 12,
  },
  metricVal: {
    fontSize: 16,
    fontWeight: '700',
  },
  summaryRow: {
    flexDirection: 'row',
    gap: Spacing.three,
  },
  summaryCell: {
    flex: 1,
    gap: 2,
  },
  value: {
    fontSize: 16,
    fontWeight: '700',
  },
  card: {
    borderRadius: 14,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  goodCard: {
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#BBF7D0',
  },
  warnCard: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 20,
  },
  bulletRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'flex-start',
  },
  badgeWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  badgePill: {
    backgroundColor: '#FEF3C7',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  badgePillText: {
    color: '#92400E',
    fontSize: 12,
    fontWeight: '700',
  },
  mdContainer: {
    gap: 4,
  },
  mdH1: {
    fontSize: 17,
    fontWeight: '800',
    marginTop: 6,
  },
  mdH2: {
    fontSize: 15,
    fontWeight: '700',
    marginTop: 6,
  },
  mdH3: {
    fontSize: 14,
    fontWeight: '700',
    marginTop: 4,
  },
  mdBody: {
    fontSize: 14,
    lineHeight: 20,
  },
  mdBulletRow: {
    flexDirection: 'row',
    gap: 6,
    alignItems: 'flex-start',
  },
  mdBulletDot: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
  },
  mdDivider: {
    height: 1,
    marginVertical: 6,
  },
  noticeBox: {
    borderWidth: 1,
    borderRadius: 10,
    padding: Spacing.two,
  },
  infoText: {
    fontSize: 12,
    textAlign: 'center',
    fontWeight: '600',
  },
  primaryBtn: {
    backgroundColor: ACCENT,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: Spacing.four,
    alignItems: 'center',
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  btnInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  disabledBtn: {
    opacity: 0.65,
  },
  actionRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  secondaryBtn: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
});