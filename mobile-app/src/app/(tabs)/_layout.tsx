import { Tabs } from 'expo-router/js-tabs'
import { Text } from 'react-native'
import { useWorkspace } from '../../state/workspace'
import { colors } from '../../theme'

const icon = (glyph: string) => ({ focused }: { focused: boolean }) => <Text style={{ fontSize: 18, opacity: focused ? 1 : 0.6 }}>{glyph}</Text>

export default function TabsLayout() {
  const { isClient, can } = useWorkspace()
  const seesMoney = !isClient && can('finance.view', 'finance.manage')
  return (
    <Tabs screenOptions={{ headerShown: false, tabBarActiveTintColor: colors.accent, tabBarInactiveTintColor: colors.textMuted, tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.border } }}>
      <Tabs.Screen name="index" options={{ title: 'Today', tabBarIcon: icon('●') }} />
      <Tabs.Screen name="inbox" options={{ title: 'Inbox', tabBarIcon: icon('✉') }} />
      <Tabs.Screen name="work" options={{ title: isClient ? 'Projects' : 'Work', tabBarIcon: icon('▤') }} />
      <Tabs.Protected guard={seesMoney}>
        <Tabs.Screen name="money" options={{ title: 'Money', tabBarIcon: icon('$') }} />
      </Tabs.Protected>
      <Tabs.Screen name="more" options={{ title: 'More', tabBarIcon: icon('≡') }} />
    </Tabs>
  )
}
