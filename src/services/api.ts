// src/services/api.ts
// Backend ile konuşan katman. Render ücretsiz planda sunucu uyuyabildiği için
// (ilk istek 30-60 sn sürer) uzun zaman aşımı + otomatik yeniden deneme + ısınma isteği var.
import { Platform } from 'react-native';

import { getSetting } from '@/db/database';
import type {
  DefaultsResponse,
  HealthResponse,
  NextDayRequest,
  NextDayResponse,
  ReportRequest,
  ReportResponse,
  StartRequest,
  StartResponse,
} from '@/types/simulation';

export const API_URL_SETTING_KEY = 'api_base_url';

/** Soğuk sunucu (uyuyan Render) için sağlık isteği süresi */
const HEALTH_TIMEOUT_MS = 70000;
/** Ağ hatasında kaç kez daha denenecek (toplam deneme = 1 + bu değer) */
const NETWORK_RETRIES = 1;
const RETRY_DELAY_MS = 3000;

export class ApiError extends Error {
  status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

// --- Sunucu durumu: ekranlar isterse "Sunucu uyanıyor" mesajı gösterebilir ---
export type ServerStatus = 'unknown' | 'waking' | 'ready';
let serverStatus: ServerStatus = 'unknown';
const statusListeners = new Set<(s: ServerStatus) => void>();

function setServerStatus(s: ServerStatus) {
  if (serverStatus === s) return;
  serverStatus = s;
  statusListeners.forEach((fn) => fn(s));
}

export function getServerStatus(): ServerStatus {
  return serverStatus;
}

/** Durum değişince çağrılır. Dönen fonksiyon aboneliği iptal eder. */
export function subscribeServerStatus(fn: (s: ServerStatus) => void): () => void {
  statusListeners.add(fn);
  return () => {
    statusListeners.delete(fn);
  };
}

export const WAKING_MESSAGE = 'Sunucu uyanıyor, lütfen bekleyin (30-60 sn sürebilir)...';

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function getDefaultApiUrl(): string {
  const envUrl = process.env.EXPO_PUBLIC_API_URL;
  if (envUrl && envUrl.trim().length > 0) {
    return normalizeBaseUrl(envUrl);
  }
  if (Platform.OS === 'android') {
    // Android emülatörde bilgisayarın localhost'u 10.0.2.2 adresidir
    return 'http://10.0.2.2:8000';
  }
  return 'http://127.0.0.1:8000';
}

export async function resolveApiUrl(overrideUrl?: string): Promise<string> {
  if (overrideUrl && overrideUrl.trim().length > 0) {
    return normalizeBaseUrl(overrideUrl);
  }
  try {
    const saved = await getSetting(API_URL_SETTING_KEY);
    if (saved && saved.trim().length > 0) {
      return normalizeBaseUrl(saved);
    }
  } catch {
    // Web veya ilk açılışta SQLite henüz hazır değilse varsayılan adrese düş
  }
  return getDefaultApiUrl();
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Tek bir deneme. Ağ/timeout hatalarında ApiError(status 0 veya 408) fırlatır. */
async function requestOnce<T>(
  baseUrl: string,
  path: string,
  options: RequestInit,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${baseUrl}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers ?? {}),
      },
    });

    const rawText = await response.text();
    let payload: unknown = null;
    if (rawText) {
      try {
        payload = JSON.parse(rawText);
      } catch {
        payload = rawText;
      }
    }

    if (!response.ok) {
      const detail =
        payload && typeof payload === 'object' && 'detail' in payload
          ? String((payload as { detail: unknown }).detail)
          : `Sunucu hatası (${response.status})`;
      throw new ApiError(detail, response.status);
    }

    return payload as T;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    if (error instanceof Error && error.name === 'AbortError') {
      throw new ApiError('Sunucu yanıt süresi doldu (timeout).', 408);
    }
    throw new ApiError(
      `API bağlantısı kurulamadı (${baseUrl}). Sunucu uyanıyor olabilir; biraz bekleyip tekrar deneyin. İnternet bağlantınızı ve adresi de kontrol edin.`,
      0,
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * İstek gönderir. Ağ hatası (0) veya timeout (408) olursa soğuk sunucu ihtimaline karşı
 * otomatik yeniden dener. 4xx/5xx gibi sunucu cevapları yeniden denenmez.
 */
async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  overrideUrl?: string,
  timeoutMs = 90000,
  retries = NETWORK_RETRIES,
): Promise<T> {
  const baseUrl = await resolveApiUrl(overrideUrl);
  let lastError: ApiError | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const result = await requestOnce<T>(baseUrl, path, options, timeoutMs);
      setServerStatus('ready');
      return result;
    } catch (error) {
      const apiError = error instanceof ApiError ? error : new ApiError('Bilinmeyen hata', 0);
      lastError = apiError;
      const retryable = apiError.status === 0 || apiError.status === 408;
      if (!retryable || attempt === retries) break;
      setServerStatus('waking');
      await sleep(RETRY_DELAY_MS);
    }
  }

  throw lastError ?? new ApiError('Bilinmeyen hata', 0);
}

/**
 * Sağlık kontrolü. Ayarlar ekranındaki "Bağlantıyı Test Et" de bunu kullanır.
 * Uyuyan sunucu için 70 sn bekler ve bir kez daha dener.
 */
export function checkHealth(overrideUrl?: string): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/health', { method: 'GET' }, overrideUrl, HEALTH_TIMEOUT_MS);
}

/**
 * Uygulama açılışında arka planda çağrılır: uyuyan sunucuyu önceden uyandırır,
 * hata verirse sessizce yutar (kullanıcıyı rahatsız etmez).
 */
export async function warmUpServer(): Promise<void> {
  setServerStatus('waking');
  try {
    await checkHealth();
    setServerStatus('ready');
  } catch {
    setServerStatus('unknown');
  }
}

export function fetchDefaults(overrideUrl?: string): Promise<DefaultsResponse> {
  return requestJson<DefaultsResponse>('/defaults', { method: 'GET' }, overrideUrl, HEALTH_TIMEOUT_MS);
}

export function startSimulation(
  body: StartRequest,
  overrideUrl?: string,
): Promise<StartResponse> {
  return requestJson<StartResponse>(
    '/simulation/start',
    { method: 'POST', body: JSON.stringify(body) },
    overrideUrl,
  );
}

export function runNextDay(
  body: NextDayRequest,
  overrideUrl?: string,
): Promise<NextDayResponse> {
  return requestJson<NextDayResponse>(
    '/simulation/next-day',
    { method: 'POST', body: JSON.stringify(body) },
    overrideUrl,
  );
}

export function buildSimulationReport(
  body: ReportRequest,
  overrideUrl?: string,
): Promise<ReportResponse> {
  return requestJson<ReportResponse>(
    '/simulation/report',
    { method: 'POST', body: JSON.stringify(body) },
    overrideUrl,
  );
}