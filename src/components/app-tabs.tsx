import { NativeTabs } from 'expo-router/native-tabs';
import { useColorScheme } from 'react-native';

import { Colors } from '@/constants/theme';

const TABS = [
  { name: 'index', label: 'Oyunlar', icon: require('@/assets/images/tabIcons/home.png') },
  { name: 'play', label: 'Kriz', icon: require('@/assets/images/tabIcons/explore.png') },
  { name: 'finance', label: 'Finans', icon: require('@/assets/images/tabIcons/explore.png') },
  { name: 'report', label: 'Karne', icon: require('@/assets/images/tabIcons/explore.png') },
];

export default function AppTabs() {
  const scheme = useColorScheme();
  const colors = Colors[scheme === 'dark' ? 'dark' : 'light'];

  return (
    <NativeTabs
      backgroundColor={colors.backgroundElement}
      indicatorColor={colors.primaryLight}
      labelStyle={{ selected: { color: colors.primary } }}>
      {TABS.map((t) => (
        <NativeTabs.Trigger key={t.name} name={t.name}>
          <NativeTabs.Trigger.Label>{t.label}</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon src={t.icon} renderingMode="template" />
        </NativeTabs.Trigger>
      ))}
    </NativeTabs>
  );
}