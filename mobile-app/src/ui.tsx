import { useState } from 'react'
import type { ReactNode } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import type { TextInputProps, ViewStyle } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { colors, radius, space } from './theme'

export function Screen({ children, onRefresh, scroll = true }: { children: ReactNode; onRefresh?: () => Promise<void>; scroll?: boolean }) {
  const [refreshing, setRefreshing] = useState(false)
  const body = scroll ? (
    <ScrollView
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={onRefresh ? <RefreshControl tintColor={colors.accent} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); try { await onRefresh() } finally { setRefreshing(false) } }} /> : undefined}
    >
      {children}
    </ScrollView>
  ) : <View style={styles.content}>{children}</View>
  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>{body}</KeyboardAvoidingView>
    </SafeAreaView>
  )
}

export function Title({ children, sub }: { children: ReactNode; sub?: string }) {
  return (
    <View style={{ marginBottom: space.md }}>
      <Text accessibilityRole="header" style={styles.title}>{children}</Text>
      {sub ? <Text style={styles.sub}>{sub}</Text> : null}
    </View>
  )
}

export function Card({ children, style, onPress, label }: { children: ReactNode; style?: ViewStyle; onPress?: () => void; label?: string }) {
  if (onPress) {
    return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.card, style, pressed && { opacity: 0.8 }]}>{children}</Pressable>
  }
  return <View style={[styles.card, style]}>{children}</View>
}

export function Heading({ children }: { children: ReactNode }) { return <Text style={styles.heading}>{children}</Text> }
export function Body({ children, muted, small }: { children: ReactNode; muted?: boolean; small?: boolean }) {
  return <Text style={[styles.body, muted && { color: colors.textMuted }, small && { fontSize: 12 }]}>{children}</Text>
}

export function Button({ title, onPress, kind = 'primary', busy, disabled }: { title: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'danger'; busy?: boolean; disabled?: boolean }) {
  const off = busy || disabled
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled: !!off, busy: !!busy }} disabled={off} onPress={onPress}
      style={({ pressed }) => [styles.button, kind === 'primary' && { backgroundColor: colors.accent }, kind === 'secondary' && { borderWidth: 1, borderColor: colors.border }, kind === 'danger' && { borderWidth: 1, borderColor: colors.danger }, off && { opacity: 0.5 }, pressed && { opacity: 0.8 }]}>
      {busy ? <ActivityIndicator color={kind === 'primary' ? colors.accentText : colors.text} /> : <Text style={[styles.buttonText, kind === 'primary' ? { color: colors.accentText } : kind === 'danger' ? { color: colors.danger } : { color: colors.text }]}>{title}</Text>}
    </Pressable>
  )
}

export function Field({ label, ...props }: { label: string } & TextInputProps) {
  return (
    <View style={{ marginBottom: space.md }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor={colors.textDim} style={styles.input} {...props} />
    </View>
  )
}

export function Notice({ kind = 'error', children }: { kind?: 'error' | 'ok' | 'warn'; children: ReactNode }) {
  const color = kind === 'error' ? colors.danger : kind === 'warn' ? colors.warn : colors.accent
  return <View accessibilityRole="alert" style={[styles.notice, { borderColor: color }]}><Text style={{ color, fontSize: 13 }}>{children}</Text></View>
}

export function Chip({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'ok' | 'warn' | 'danger' | 'info' }) {
  const color = tone === 'ok' ? colors.accent : tone === 'warn' ? colors.warn : tone === 'danger' ? colors.danger : tone === 'info' ? colors.info : colors.textMuted
  return <View style={[styles.chip, { backgroundColor: `${color}22` }]}><Text style={{ color, fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6 }}>{children}</Text></View>
}

export function Empty({ children }: { children: ReactNode }) { return <View style={styles.empty}><Text style={{ color: colors.textMuted, fontSize: 13, textAlign: 'center' }}>{children}</Text></View> }
export function Loading() { return <View style={{ padding: space.xl }}><ActivityIndicator color={colors.accent} /></View> }
export function Row({ children, style }: { children: ReactNode; style?: ViewStyle }) { return <View style={[{ flexDirection: 'row', alignItems: 'center', gap: space.sm }, style]}>{children}</View> }

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, paddingBottom: space.xl * 2, gap: space.md },
  title: { color: colors.text, fontSize: 24, fontWeight: '700' },
  sub: { color: colors.textMuted, fontSize: 13, marginTop: 2 },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  heading: { color: colors.text, fontSize: 15, fontWeight: '600' },
  body: { color: colors.text, fontSize: 14, lineHeight: 20 },
  button: { minHeight: 48, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg },
  buttonText: { fontSize: 15, fontWeight: '700' },
  label: { color: colors.textMuted, fontSize: 12, marginBottom: 4, textTransform: 'uppercase', letterSpacing: 0.6 },
  input: { minHeight: 48, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceAlt, color: colors.text, paddingHorizontal: space.md, fontSize: 16 },
  notice: { borderWidth: 1, borderRadius: radius.sm, padding: space.md },
  chip: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  empty: { padding: space.xl, borderRadius: radius.md, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border },
})
