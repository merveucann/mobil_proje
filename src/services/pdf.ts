// src/services/pdf.ts
// Karne verisini temiz bir HTML belgesine çevirip PDF olarak yazdırır veya paylaşır.
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

import type { ReportResponse } from '@/types/simulation';
import { formatDateTime, formatPercent, formatSignedTL, formatTL } from '@/utils/format';

/** HTML içine eklenen dinamik metinleri güvenli hâle getirir */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Satır içindeki **kalın** işaretlerini <strong> etiketine çevirir */
function inlineMarkdownToHtml(line: string): string {
  return escapeHtml(line).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

/** AI'dan gelen sade Markdown raporunu HTML paragraf/listelere dönüştürür */
function markdownToHtml(md: string): string {
  const lines = md.split(/\r?\n/);
  const parts: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      parts.push('</ul>');
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    if (/^-{3,}$/.test(line)) {
      closeList();
      parts.push('<hr />');
      continue;
    }
    if (line.startsWith('### ')) {
      closeList();
      parts.push(`<h4>${inlineMarkdownToHtml(line.slice(4))}</h4>`);
      continue;
    }
    if (line.startsWith('## ')) {
      closeList();
      parts.push(`<h3>${inlineMarkdownToHtml(line.slice(3))}</h3>`);
      continue;
    }
    if (line.startsWith('# ')) {
      closeList();
      parts.push(`<h2>${inlineMarkdownToHtml(line.slice(2))}</h2>`);
      continue;
    }
    if (/^[-*•]\s+/.test(line)) {
      if (!inList) {
        parts.push('<ul>');
        inList = true;
      }
      parts.push(`<li>${inlineMarkdownToHtml(line.replace(/^[-*•]\s+/, ''))}</li>`);
      continue;
    }
    closeList();
    parts.push(`<p>${inlineMarkdownToHtml(line)}</p>`);
  }

  closeList();
  return parts.join('\n');
}

function buildReportHtml(reportData: ReportResponse, title?: string): string {
  const { report, ai_scorecard: scorecard, state } = reportData;
  const grade = String(report.grade || scorecard.grade || '-');
  const score = typeof report.final_score === 'number' ? Math.round(report.final_score) : 0;
  const archetype = String(report.archetype || scorecard.archetype || 'İş İnsanı');
  const profitLoss =
    typeof report.profit_loss === 'number' ? report.profit_loss : state.net_profit;
  const survivalDays =
    typeof report.survival_days === 'number' ? report.survival_days : state.step;
  const cashChangeRatio =
    state.total_budget > 0 ? (state.current_cash - state.total_budget) / state.total_budget : 0;

  const engine = String(scorecard.engine || 'FALLBACK');
  const badges = Array.isArray(report.badges) ? report.badges : [];
  const strengths = Array.isArray(report.strengths) ? report.strengths : [];
  const weaknesses = Array.isArray(report.weaknesses) ? report.weaknesses : [];
  const feedback = typeof report.feedback === 'string' ? report.feedback : '';
  const markdown = typeof scorecard.report_markdown === 'string' ? scorecard.report_markdown : '';

  const listHtml = (items: string[]) =>
    items.length > 0
      ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
      : '<p class="muted">Kayıt yok.</p>';

  return `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <title>StressCore Simülasyon Karnesi</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #111827;
      margin: 28px;
      line-height: 1.45;
      font-size: 13px;
    }
    .header {
      border-bottom: 2px solid #2563EB;
      padding-bottom: 12px;
      margin-bottom: 18px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .brand { font-size: 20px; font-weight: 800; color: #1E3A8A; }
    .sub { font-size: 11px; color: #6B7280; margin-top: 2px; }
    .grade-box {
      background: #2563EB;
      color: #FFFFFF;
      padding: 10px 18px;
      border-radius: 10px;
      text-align: center;
    }
    .grade { font-size: 24px; font-weight: 800; line-height: 1.1; }
    .score { font-size: 11px; opacity: 0.92; }
    .archetype {
      background: #EFF6FF;
      border: 1px solid #BFDBFE;
      padding: 10px 14px;
      border-radius: 8px;
      margin-bottom: 14px;
      font-weight: 600;
    }
    .grid {
      display: flex;
      gap: 10px;
      margin-bottom: 16px;
    }
    .metric {
      flex: 1;
      background: #F3F4F6;
      border-radius: 8px;
      padding: 10px;
    }
    .metric-label { font-size: 10px; color: #6B7280; text-transform: uppercase; }
    .metric-value { font-size: 15px; font-weight: 700; margin-top: 2px; }
    .pos { color: #15803D; }
    .neg { color: #DC2626; }
    .badges { margin-bottom: 14px; }
    .badge {
      display: inline-block;
      background: #FEF3C7;
      color: #92400E;
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 11px;
      font-weight: 600;
      margin-right: 6px;
      margin-bottom: 6px;
    }
    .section {
      border: 1px solid #E5E7EB;
      border-radius: 8px;
      padding: 12px 14px;
      margin-bottom: 12px;
    }
    .section h3 { margin: 0 0 8px 0; font-size: 13px; color: #1F2937; }
    .two-col { display: flex; gap: 12px; margin-bottom: 12px; }
    .two-col .section { flex: 1; margin-bottom: 0; }
    .good { background: #F0FDF4; border-color: #BBF7D0; }
    .warn { background: #FEF2F2; border-color: #FECACA; }
    ul { margin: 0; padding-left: 18px; }
    li { margin-bottom: 4px; }
    p { margin: 0 0 6px 0; }
    hr { border: none; border-top: 1px solid #E5E7EB; margin: 10px 0; }
    h2, h4 { margin: 8px 0 4px 0; }
    .muted { color: #6B7280; font-size: 11px; }
    .footer {
      margin-top: 18px;
      padding-top: 8px;
      border-top: 1px solid #E5E7EB;
      font-size: 10px;
      color: #6B7280;
    }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand">StressCore Mobile — Simülasyon Karnesi</div>
      <div class="sub">${escapeHtml(title || state.category || 'Doğal Ev Kokusu ve Bakım Atölyesi')} • ${escapeHtml(formatDateTime(report.generated_at))}</div>
    </div>
    <div class="grade-box">
      <div class="grade">${escapeHtml(grade)}</div>
      <div class="score">${score} / 100 Puan</div>
    </div>
  </div>

  <div class="archetype">
    Arketip: ${escapeHtml(archetype)} &nbsp;|&nbsp; Analiz Motoru: ${escapeHtml(engine)}
  </div>

  <div class="grid">
    <div class="metric">
      <div class="metric-label">Güncel Kasa</div>
      <div class="metric-value">${escapeHtml(formatTL(state.current_cash))}</div>
    </div>
    <div class="metric">
      <div class="metric-label">Net Kâr / Zarar</div>
      <div class="metric-value ${profitLoss >= 0 ? 'pos' : 'neg'}">${escapeHtml(formatSignedTL(profitLoss))}</div>
    </div>
    <div class="metric">
      <div class="metric-label">Süre</div>
      <div class="metric-value">${survivalDays} / ${state.max_steps} gün</div>
    </div>
    <div class="metric">
      <div class="metric-label">Nakit Değişimi</div>
      <div class="metric-value ${cashChangeRatio >= 0 ? 'pos' : 'neg'}">${escapeHtml(formatPercent(cashChangeRatio))}</div>
    </div>
  </div>

  ${
    badges.length > 0
      ? `<div class="badges">${badges.map((b) => `<span class="badge">${escapeHtml(b)}</span>`).join('')}</div>`
      : ''
  }

  ${
    feedback
      ? `<div class="section"><h3>Genel Değerlendirme</h3><p>${escapeHtml(feedback)}</p></div>`
      : ''
  }

  <div class="two-col">
    <div class="section good">
      <h3>Güçlü Yönler</h3>
      ${listHtml(strengths)}
    </div>
    <div class="section warn">
      <h3>Gelişim Alanları</h3>
      ${listHtml(weaknesses)}
    </div>
  </div>

  ${
    markdown
      ? `<div class="section"><h3>CFO Yapay Zekâ Değerlendirmesi</h3>${markdownToHtml(markdown)}</div>`
      : ''
  }

  <div class="footer">
    StressCore Mobile tarafından oluşturuldu. Ürünler: ${escapeHtml(state.products.map((p) => p.name).join(', '))}.
  </div>
</body>
</html>`;
}

/**
 * Web'de karne HTML'ini gizli bir iframe içinde yazdırır.
 * Print.printAsync web'de açık sayfanın kendisini bastığı için (sekme çubuğu dahil,
 * ScrollView yüzünden yalnızca görünen kısım) kendi belgemizi ayrı bir çerçevede basıyoruz.
 */
function printHtmlOnWeb(html: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';

    iframe.onload = () => {
      try {
        const win = iframe.contentWindow;
        if (!win) throw new Error('Yazdırma penceresi oluşturulamadı.');
        win.focus();
        win.print(); // "Yazdır / PDF olarak kaydet" penceresi açılır
        setTimeout(() => {
          iframe.remove();
          resolve();
        }, 1000);
      } catch (e) {
        iframe.remove();
        reject(e);
      }
    };

    iframe.srcdoc = html;
    document.body.appendChild(iframe);
  });
}

/** PDF oluşturur: web'de yazdır/PDF kaydet penceresi, mobilde yerel paylaşım menüsü açılır. */
export async function shareReportPdf(
  reportData: ReportResponse,
  title?: string,
): Promise<'shared' | 'printed' | 'unavailable'> {
  const html = buildReportHtml(reportData, title);

  if (Platform.OS === 'web') {
    await printHtmlOnWeb(html);
    return 'printed';
  }

  const { uri } = await Print.printToFileAsync({ html });
  const canShare = await Sharing.isAvailableAsync();
  if (!canShare) {
    return 'unavailable';
  }

  await Sharing.shareAsync(uri, {
    mimeType: 'application/pdf',
    dialogTitle: 'StressCore Karnesini Paylaş',
    UTI: 'com.adobe.pdf',
  });
  return 'shared';
}