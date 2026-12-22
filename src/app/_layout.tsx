import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { useColorScheme } from 'react-native';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import AppTabs from '@/components/app-tabs';
import { Colors } from '@/constants/theme';
import { SimulationProvider } from '@/context/simulation-context';
import { warmUpServer } from '@/services/api';

SplashScreen.preventAutoHideAsync();

const lightNavTheme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    primary: Colors.light.primary,
    background: Colors.light.background,
    card: Colors.light.backgroundElement,
    text: Colors.light.text,
    border: Colors.light.border,
  },
};

const darkNavTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    primary: Colors.dark.primary,
    background: Colors.dark.background,
    card: Colors.dark.backgroundElement,
    text: Colors.dark.text,
    border: Colors.dark.border,
  },
};

export default function TabLayout() {
  const colorScheme = useColorScheme();

  // Uygulama açılır açılmaz uyuyan Render sunucusunu arka planda uyandır
  useEffect(() => {
    warmUpServer();
  }, []);

  return (
    <ThemeProvider value={colorScheme === 'dark' ? darkNavTheme : lightNavTheme}>
      <SimulationProvider>
        <AnimatedSplashOverlay />
        <AppTabs />
      </SimulationProvider>
    </ThemeProvider>
  );
}