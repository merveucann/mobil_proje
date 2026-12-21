/**
 * StressCore tema sistemi — Açık ve koyu mod paletleri.
 * Sade, ince çerçeveli, gerçekçi finans/atölye uygulaması dili.
 */

import '@/global.css';

import { Platform } from 'react-native';

export const Colors = {
  light: {
    // Temel anahtarlar (finance.tsx & report.tsx uyumlu)
    text: '#161C19',
    background: '#F6F7F6',
    backgroundElement: '#FFFFFF',
    backgroundSelected: '#EBF0ED',
    textSecondary: '#5F6B65',

    // Genişletilmiş tokenlar
    cardMuted: '#F3F5F4',
    border: '#E1E6E3',
    borderStrong: '#C6D0CA',
    primary: '#164E3F',
    primaryDark: '#0F382D',
    primaryLight: '#E8F0ED',
    accent: '#B54708',
    accentLight: '#FEF4E6',
    success: '#067647',
    successLight: '#ECFDF3',
    danger: '#B42318',
    dangerLight: '#FEF3F2',
    info: '#175CD3',
    infoLight: '#EFF8FF',

    // Geriye dönük hero tokenları (varsa kullanan yer bozulmasın)
    heroBg: '#164E3F',
    heroCard: '#1F614F',
    heroBorder: '#2C7561',
    heroText: '#FFFFFF',
    heroMuted: '#CFE0D9',
  },
  dark: {
    text: '#EDF2EF',
    background: '#0E1210',
    backgroundElement: '#161C19',
    backgroundSelected: '#202925',
    textSecondary: '#98A59E',

    cardMuted: '#1B2320',
    border: '#27312D',
    borderStrong: '#384640',
    primary: '#34D399',
    primaryDark: '#10B981',
    primaryLight: '#173026',
    accent: '#F59E0B',
    accentLight: '#33240C',
    success: '#34D399',
    successLight: '#122B21',
    danger: '#F97066',
    dangerLight: '#361614',
    info: '#60A5FA',
    infoLight: '#13253B',

    heroBg: '#122A22',
    heroCard: '#19382E',
    heroBorder: '#285245',
    heroText: '#F1F6F3',
    heroMuted: '#A8C3B8',
  },
} as const;

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

// Abartısız, gerçekçi düz yüzey yükseltisi
export const CardShadow = Platform.select({
  ios: {
    shadowColor: '#0C1410',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03,
    shadowRadius: 3,
  },
  android: {
    elevation: 0,
  },
  default: {
    shadowColor: '#0C1410',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03,
    shadowRadius: 2,
  },
});

export const Fonts = Platform.select({
  ios: {
    sans: 'system-ui',
    serif: 'ui-serif',
    rounded: 'ui-rounded',
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: 'var(--font-display)',
    serif: 'var(--font-serif)',
    rounded: 'var(--font-rounded)',
    mono: 'var(--font-mono)',
  },
});

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
export const MaxContentWidth = 800;