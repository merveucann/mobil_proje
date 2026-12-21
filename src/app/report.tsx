// src/app/report.tsx — Sade performans karnesi, AI değerlendirmesi, SQLite kaydı ve PDF çıktısı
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
import { SafeAreaView } from 'react-native-safe-area-context';

import { Colors } from '@/constants/theme';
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

function MarkdownView({
  markdown,
  textColor,
  secondaryColor,
  dividerColor,
  bulletColor,
}: {
  markdown: string;
  textColor: string;
  secondaryColor: string;
  dividerColor: string;
  bulletColor: string;
}) {
  const lines = markdown.split(/\r?\n/);

  return (
    <View style={styles.mdContainer}>
      {lines.map((rawLine, index) => {
        const line = rawLine.trim();
        if (!line) return <View key={index} style={{ height: 4 }} />;
        if (/^-{3,}$/.test(line)) {
          return <View key={index} style={[styles.mdDivider, { backgroundColor: dividerColor }]} />;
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
              <Text style={[styles.mdBulletDot, { color: bulletColor }]}>•</Text>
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
  const c = Colors[scheme === 'dark' ? 'dark' : 'light'];
  const router = useRouter();
  const { state, report, activeId, loading, error, loadReport } = useSimulation();

  const [pdfBusy, setPdfBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const awaitingSaveRef = useRef(false);
  const previousReportRef = useRef<ReportResponse | null>(null);

  const gradeColor = (grade: string) => {
    if (grade.startsWith('A')) return c.success;
    if (grade.startsWith('B')) return c.primary;
    if (grade.startsWith('C')) return c.accent;
    return c.danger;
  };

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
        setStatusMessage('PDF raporu paylaşıma hazırlandı.');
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

  if (!state) {
    return (
      <SafeAreaView
        edges={Platform.OS === 'web' ? ['left', 'right', 'bottom'] : ['top', 'left', 'right', 'bottom']}
        style={{ flex: 1, backgroundColor: c.background, justifyContent: 'center', padding: 20 }}
      >
        <View style={[styles.emptyBox, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
          <Text style={[styles.sectionTitle, { color: c.text }]}>Aktif simülasyon yok</Text>
          <Text style={[styles.helperText, { color: c.textSecondary, textAlign: 'center' }]}>
            Karne oluşturmak için Oyunlar sekmesinden bir simülasyon başlatın veya kayıtlı bir oyunu açın.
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

  const currentStatus = state.bankruptcy
    ? 'IFLAS'
    : state.win
      ? 'KAZANDI'
      : state.is_game_over
        ? 'BITTI'
        : 'DEVAM';
  const displayedDay = Math.max(state.step, state.financial_history?.length ?? 0);

  if (!report) {
    return (
      <SafeAreaView
        edges={Platform.OS === 'web' ? ['left', 'right', 'bottom'] : ['top', 'left', 'right', 'bottom']}
        style={{ flex: 1, backgroundColor: c.background }}
      >
        <ScrollView contentContainerStyle={styles.container} showsVerticalScrollIndicator={false}>
          <View style={{ gap: 2 }}>
            <Text style={[styles.title, { color: c.text }]}>Karne</Text>
            <Text style={[styles.helperText, { color: c.textSecondary }]}>
              {state.is_game_over
                ? 'Oyun tamamlandı. Dönem performans karnenizi oluşturabilirsiniz.'
                : 'Oyun devam ediyor. Mevcut günlere göre ara karne alabilirsiniz.'}
            </Text>
          </View>

          <View style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <View style={styles.summaryRow}>
              <View style={styles.summaryCell}>
                <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Durum</Text>
                <Text style={[styles.summaryVal, { color: c.text }]}>{statusLabel(currentStatus)}</Text>
              </View>
              <View style={styles.summaryCell}>
                <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Gün</Text>
                <Text style={[styles.summaryVal, { color: c.text }]}>
                  {displayedDay} / {state.max_steps}
                </Text>
              </View>
            </View>
            <View style={styles.summaryRow}>
              <View style={styles.summaryCell}>
                <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Güncel kasa</Text>
                <Text style={[styles.summaryVal, { color: c.text }]}>{formatTL(state.current_cash)}</Text>
              </View>
              <View style={styles.summaryCell}>
                <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Net kâr / zarar</Text>
                <Text
                  style={[
                    styles.summaryVal,
                    { color: state.net_profit >= 0 ? c.success : c.danger },
                  ]}
                >
                  {formatSignedTL(state.net_profit)}
                </Text>
              </View>
            </View>
          </View>

          {error ? <Text style={[styles.errorText, { color: c.danger }]}>{error}</Text> : null}

          <Pressable
            onPress={() => void handleGenerateReport()}
            disabled={loading}
            style={[
              styles.primaryBtn,
              { backgroundColor: c.primary, opacity: loading ? 0.65 : 1 },
            ]}
          >
            {loading ? (
              <View style={styles.btnInner}>
                <ActivityIndicator color="#FFFFFF" size="small" />
                <Text style={styles.primaryBtnText}>Karne hazırlanıyor...</Text>
              </View>
            ) : (
              <Text style={styles.primaryBtnText}>Karneyi oluştur</Text>
            )}
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    );
  }

  const reportData = report.report;
  const scorecard = report.ai_scorecard;
  const finalState = report.state;

  const grade = String(reportData.grade || scorecard.grade || 'D');
  const score = typeof reportData.final_score === 'number' ? Math.round(reportData.final_score) : 0;
  const profile = String(reportData.archetype || scorecard.archetype || 'Dönem Özeti');
  const profitLoss =
    typeof reportData.profit_loss === 'number' ? reportData.profit_loss : finalState.net_profit;
  const rawSurvival =
    typeof reportData.survival_days === 'number' ? reportData.survival_days : finalState.step;
  const survivalDays = Math.max(rawSurvival, finalState.financial_history?.length ?? 0);
  const cashChangeRatio =
    finalState.total_budget > 0
      ? (Math.max(finalState.current_cash, 0) - finalState.total_budget) / finalState.total_budget
      : 0;

  const engine = String(scorecard.engine || 'FALLBACK');
  const fallbackReason = scorecard.fallback_reason ? String(scorecard.fallback_reason) : null;
  const indicators = Array.isArray(reportData.badges) ? reportData.badges : [];
  const strengths = Array.isArray(reportData.strengths) ? reportData.strengths : [];
  const weaknesses = Array.isArray(reportData.weaknesses) ? reportData.weaknesses : [];
  const feedback = typeof reportData.feedback === 'string' ? reportData.feedback : '';
  const markdown = typeof scorecard.report_markdown === 'string' ? scorecard.report_markdown : '';
  const badgeColor = gradeColor(grade);

  return (
    <SafeAreaView
      edges={Platform.OS === 'web' ? ['left', 'right', 'bottom'] : ['top', 'left', 'right', 'bottom']}
      style={{ flex: 1, backgroundColor: c.background }}
    >
      <ScrollView contentContainerStyle={styles.container} showsVerticalScrollIndicator={false}>
        <View style={styles.headerRow}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.title, { color: c.text }]}>Karne</Text>
            <Text style={[styles.helperText, { color: c.textSecondary }]}>
              {formatDateTime(reportData.generated_at)}
            </Text>
          </View>
          <View style={[styles.tagBox, { borderColor: c.border, backgroundColor: c.cardMuted }]}>
            <Text
              style={[
                styles.tagText,
                { color: engine === 'AI' ? c.success : c.textSecondary },
              ]}
            >
              {engine === 'AI' ? 'AI' : 'Yedek'}
            </Text>
          </View>
        </View>

        {fallbackReason ? (
          <Text style={[styles.helperText, { color: c.textSecondary }]}>
            Yedek analiz motoru kullanıldı ({fallbackReason}).
          </Text>
        ) : null}

        {/* Puan Özeti */}
        <View
          style={[
            styles.scoreCard,
            { backgroundColor: c.backgroundElement, borderColor: c.border, borderLeftColor: badgeColor },
          ]}
        >
          <View style={[styles.gradeBox, { borderColor: badgeColor }]}>
            <Text style={[styles.gradeText, { color: badgeColor }]}>{grade}</Text>
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.scoreTitle, { color: c.text }]}>{score} / 100 Puan</Text>
            <Text style={[styles.profileText, { color: c.primary }]}>{profile}</Text>
            <Text style={[styles.helperText, { color: c.textSecondary }]}>
              {statusLabel(currentStatus)} · {survivalDays} / {finalState.max_steps} gün
            </Text>
          </View>
        </View>

        {/* Özet Rakamlar */}
        <View style={styles.metricsGrid}>
          <View style={[styles.metricBox, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Final kasa</Text>
            <Text style={[styles.metricVal, { color: c.text }]}>
              {formatTL(finalState.current_cash)}
            </Text>
          </View>
          <View style={[styles.metricBox, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Net kâr / zarar</Text>
            <Text style={[styles.metricVal, { color: profitLoss >= 0 ? c.success : c.danger }]}>
              {formatSignedTL(profitLoss)}
            </Text>
          </View>
          <View style={[styles.metricBox, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Nakit değişimi</Text>
            <Text style={[styles.metricVal, { color: cashChangeRatio >= 0 ? c.success : c.danger }]}>
              {formatPercent(cashChangeRatio)}
            </Text>
          </View>
          <View style={[styles.metricBox, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.metricLabel, { color: c.textSecondary }]}>Toplam gelir</Text>
            <Text style={[styles.metricVal, { color: c.text }]}>
              {formatTL(finalState.cumulative_revenue)}
            </Text>
          </View>
        </View>

        {/* Öne Çıkan Göstergeler */}
        {indicators.length > 0 ? (
          <View style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.sectionTitle, { color: c.text }]}>Öne çıkan göstergeler</Text>
            <View style={styles.chipWrap}>
              {indicators.map((item, idx) => (
                <View
                  key={idx}
                  style={[styles.chip, { borderColor: c.border, backgroundColor: c.cardMuted }]}
                >
                  <Text style={[styles.chipText, { color: c.text }]}>{item}</Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {/* Genel Değerlendirme */}
        {feedback ? (
          <View style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.sectionTitle, { color: c.text }]}>Genel değerlendirme</Text>
            <Text style={[styles.bodyText, { color: c.textSecondary }]}>{feedback}</Text>
          </View>
        ) : null}

        {/* Güçlü ve Gelişim Alanları */}
        {strengths.length > 0 ? (
          <View style={[styles.card, { backgroundColor: c.successLight, borderColor: c.success }]}>
            <Text style={[styles.sectionTitle, { color: c.success }]}>Güçlü yönler</Text>
            {strengths.map((item, idx) => (
              <Text key={idx} style={[styles.bodyText, { color: c.text }]}>
                + {item}
              </Text>
            ))}
          </View>
        ) : null}

        {weaknesses.length > 0 ? (
          <View style={[styles.card, { backgroundColor: c.dangerLight, borderColor: c.danger }]}>
            <Text style={[styles.sectionTitle, { color: c.danger }]}>Gelişim alanları</Text>
            {weaknesses.map((item, idx) => (
              <Text key={idx} style={[styles.bodyText, { color: c.text }]}>
                − {item}
              </Text>
            ))}
          </View>
        ) : null}

        {/* Detaylı Mali Değerlendirme */}
        {markdown ? (
          <View style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
            <Text style={[styles.sectionTitle, { color: c.text }]}>Detaylı mali değerlendirme</Text>
            <MarkdownView
              markdown={markdown}
              textColor={c.text}
              secondaryColor={c.textSecondary}
              dividerColor={c.border}
              bulletColor={c.primary}
            />
          </View>
        ) : null}

        {saveMessage ? (
          <Text style={[styles.infoText, { color: c.success }]}>{saveMessage}</Text>
        ) : null}
        {statusMessage ? (
          <Text style={[styles.infoText, { color: c.primary }]}>{statusMessage}</Text>
        ) : null}
        {error ? <Text style={[styles.errorText, { color: c.danger }]}>{error}</Text> : null}

        <Pressable
          onPress={() => void handleExportPdf()}
          disabled={pdfBusy}
          style={[
            styles.primaryBtn,
            { backgroundColor: c.primary, opacity: pdfBusy ? 0.65 : 1 },
          ]}
        >
          {pdfBusy ? (
            <ActivityIndicator color="#FFFFFF" size="small" />
          ) : (
            <Text style={styles.primaryBtnText}>
              {Platform.OS === 'web' ? 'PDF kaydet / yazdır' : 'PDF olarak paylaş'}
            </Text>
          )}
        </Pressable>

        <View style={styles.actionRow}>
          <Pressable
            onPress={() => void handleGenerateReport()}
            disabled={loading}
            style={[styles.secondaryBtn, { borderColor: c.border, backgroundColor: c.backgroundElement }]}
          >
            <Text style={[styles.secondaryBtnText, { color: c.text }]}>
              {loading ? 'Yenileniyor...' : 'Karneyi yenile'}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => router.navigate('/')}
            style={[styles.secondaryBtn, { borderColor: c.border, backgroundColor: c.backgroundElement }]}
          >
            <Text style={[styles.secondaryBtnText, { color: c.text }]}>Oyunlara dön</Text>
          </Pressable>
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
  helperText: {
    fontSize: 12,
    lineHeight: 17,
  },
  tagBox: {
    borderWidth: 1,
    borderRadius: 6,
    paddingVertical: 3,
    paddingHorizontal: 8,
  },
  tagText: {
    fontSize: 11,
    fontWeight: '700',
  },
  scoreCard: {
    borderWidth: 1,
    borderLeftWidth: 3,
    borderRadius: 12,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  gradeBox: {
    width: 56,
    height: 56,
    borderRadius: 10,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gradeText: {
    fontSize: 24,
    fontWeight: '700',
  },
  scoreTitle: {
    fontSize: 19,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  profileText: {
    fontSize: 14,
    fontWeight: '600',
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
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  summaryRow: {
    flexDirection: 'row',
    gap: 12,
  },
  summaryCell: {
    flex: 1,
    gap: 2,
  },
  summaryVal: {
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  card: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    gap: 10,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 20,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  mdContainer: {
    gap: 5,
  },
  mdH1: {
    fontSize: 16,
    fontWeight: '700',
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
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '700',
  },
  mdDivider: {
    height: 1,
    marginVertical: 6,
  },
  infoText: {
    fontSize: 12,
    textAlign: 'center',
    fontWeight: '600',
  },
  errorText: {
    fontSize: 12,
    fontWeight: '500',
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
  btnInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  secondaryBtn: {
    flex: 1,
    height: 44,
    borderWidth: 1,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
});