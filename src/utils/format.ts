// src/utils/format.ts
// Ekranlarda ortak kullanılacak biçimlendirme yardımcıları.

/** 12345.6 -> "12.346 ₺" (Türkçe sayı biçimi, kuruş yok) */
export function formatTL(value: number | null | undefined): string {
  const n = Number(value ?? 0);
  return `${Math.round(n).toLocaleString('tr-TR')} ₺`;
}

/** 0.256 -> "%26" */
export function formatPercent(ratio: number | null | undefined): string {
  const n = Number(ratio ?? 0);
  return `%${Math.round(n * 100)}`;
}

/** ISO tarih metnini "20.12.2026 14:30" biçimine çevirir */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Kâr pozitifse "+1.200 ₺", negatifse "-1.200 ₺" */
export function formatSignedTL(value: number | null | undefined): string {
  const n = Math.round(Number(value ?? 0));
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toLocaleString('tr-TR')} ₺`;
}

/** Oyun durumunu Türkçe etikete çevirir */
export function statusLabel(status: string): string {
  switch (status) {
    case 'DEVAM':
      return 'Devam ediyor';
    case 'KAZANDI':
      return 'Kazandı';
    case 'IFLAS':
      return 'İflas';
    case 'BITTI':
      return 'Bitti';
    default:
      return status;
  }
}