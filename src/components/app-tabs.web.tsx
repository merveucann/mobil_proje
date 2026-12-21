// src/components/app-tabs.web.tsx — Sade web üst navigasyon çubuğu
import {
  TabList,
  TabListProps,
  Tabs,
  TabSlot,
  TabTrigger,
  TabTriggerSlotProps,
} from 'expo-router/ui';
import type { ComponentProps } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  useColorScheme,
  useWindowDimensions,
  View,
} from 'react-native';

import { Colors } from '@/constants/theme';

const TABS = [
  { name: 'index', href: '/', label: 'Oyunlar' },
  { name: 'play', href: '/play', label: 'Kriz' },
  { name: 'finance', href: '/finance', label: 'Finans' },
  { name: 'report', href: '/report', label: 'Karne' },
] as const;

export default function AppTabs() {
  const { width } = useWindowDimensions();
  const compact = width < 520;

  return (
    <Tabs>
      <TabList asChild>
        <CustomTabList compact={compact}>
          {TABS.map((t) => (
            <TabTrigger key={t.name} name={t.name} href={t.href} asChild>
              <TabButton compact={compact}>{t.label}</TabButton>
            </TabTrigger>
          ))}
        </CustomTabList>
      </TabList>
      <TabSlot style={{ flex: 1 }} />
    </Tabs>
  );
}

type TabButtonProps = Omit<TabTriggerSlotProps, 'ref'> &
  Pick<ComponentProps<typeof Pressable>, 'ref'> & {
    compact?: boolean;
  };

export function TabButton({
  children,
  compact = false,
  isFocused,
  ...props
}: TabButtonProps) {
  const scheme = useColorScheme();
  const c = Colors[scheme === 'dark' ? 'dark' : 'light'];

  return (
    <Pressable
      {...props}
      style={({ pressed }) => [styles.tabPressable, pressed && styles.pressed]}
    >
      <View
        style={[
          styles.tabButtonView,
          compact && styles.tabButtonCompact,
          { borderBottomColor: isFocused ? c.primary : 'transparent' },
        ]}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.tabLabel,
            compact && styles.tabLabelCompact,
            {
              color: isFocused ? c.text : c.textSecondary,
              fontWeight: isFocused ? '700' : '500',
            },
          ]}
        >
          {children}
        </Text>
      </View>
    </Pressable>
  );
}

type CustomTabListProps = TabListProps & {
  compact?: boolean;
};

export function CustomTabList({
  compact = false,
  children,
  style,
  ...props
}: CustomTabListProps) {
  const scheme = useColorScheme();
  const c = Colors[scheme === 'dark' ? 'dark' : 'light'];

  return (
    <View
      {...props}
      style={[
        styles.barOuter,
        { backgroundColor: c.backgroundElement, borderBottomColor: c.border },
        style,
      ]}
    >
      <View style={[styles.barInner, compact && styles.barInnerCompact]}>
        <View style={styles.brandWrap}>
          <View style={[styles.brandMark, { backgroundColor: c.primary }]}>
            <Text style={styles.brandMarkText}>SC</Text>
          </View>
          {!compact ? (
            <Text style={[styles.brandText, { color: c.text }]}>StressCore</Text>
          ) : null}
        </View>

        <View style={styles.tabsRow}>{children}</View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  barOuter: {
    width: '100%',
    borderBottomWidth: 1,
    alignItems: 'center',
  },
  barInner: {
    width: '100%',
    maxWidth: 720,
    paddingHorizontal: 16,
    height: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  barInnerCompact: {
    paddingHorizontal: 10,
    gap: 8,
  },
  brandWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  brandMark: {
    width: 26,
    height: 26,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandMarkText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  brandText: {
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  tabsRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    height: '100%',
    gap: 2,
  },
  tabPressable: {
    justifyContent: 'center',
    height: '100%',
  },
  pressed: {
    opacity: 0.7,
  },
  tabButtonView: {
    height: '100%',
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderBottomWidth: 2,
  },
  tabButtonCompact: {
    paddingHorizontal: 8,
  },
  tabLabel: {
    fontSize: 14,
  },
  tabLabelCompact: {
    fontSize: 13,
  },
});