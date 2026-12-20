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

export class ApiError extends Error {
  status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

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

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  overrideUrl?: string,
  timeoutMs = 45000,
): Promise<T> {
  const baseUrl = await resolveApiUrl(overrideUrl);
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
      `API bağlantısı kurulamadı (${baseUrl}). FastAPI sunucusunun açık olduğundan ve IP adresinin doğru olduğundan emin olun.`,
      0,
    );
  } finally {
    clearTimeout(timer);
  }
}

export function checkHealth(overrideUrl?: string): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/health', { method: 'GET' }, overrideUrl, 8000);
}

export function fetchDefaults(overrideUrl?: string): Promise<DefaultsResponse> {
  return requestJson<DefaultsResponse>('/defaults', { method: 'GET' }, overrideUrl, 10000);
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