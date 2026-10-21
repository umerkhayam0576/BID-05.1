import { useCallback, useRef, useState } from 'react'
import { Modal, View } from 'react-native'
import { StepUpRequired } from '../core/api'
import { useAuth } from '../state/auth'
import { colors, space } from '../theme'
import { Body, Button, Field, Heading, Notice } from '../ui'

/**
 * For actions that move money or change who can get in, the server asks for the password again even though the person is signed in.
 * `guard(action)` runs the action; if the server asks, a password box appears, and the action is repeated once the password is confirmed.
 */
export function useGuarded() {
  const { api } = useAuth()
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef<{ retry: () => Promise<unknown>; resolve: (v: unknown) => void; reject: (e: unknown) => void } | null>(null)

  const guard = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    try {
      return await action()
    } catch (e) {
      if (!(e instanceof StepUpRequired)) throw e
      const needed = e
      return new Promise<T>((resolve, reject) => {
        pending.current = { retry: needed.retry, resolve: resolve as (v: unknown) => void, reject }
        setPassword(''); setError(null); setOpen(true)
      })
    }
  }, [])

  const confirm = async () => {
    const p = pending.current
    if (!p) return
    setBusy(true); setError(null)
    try {
      await api.post('/api/mobile/auth/step-up', { password })
      setOpen(false); setPassword('')
      pending.current = null
      p.resolve(await p.retry())
    } catch (e) {
      if (e instanceof StepUpRequired) setError('Please try again')
      else setError(e instanceof Error ? e.message : 'Could not confirm')
    } finally { setBusy(false) }
  }
  const cancel = () => { setOpen(false); setPassword(''); pending.current?.reject(new Error('Cancelled')); pending.current = null }

  const prompt = (
    <Modal visible={open} transparent animationType="fade" onRequestClose={cancel}>
      <View style={{ flex: 1, backgroundColor: '#000000aa', justifyContent: 'center', padding: space.lg }}>
        <View style={{ backgroundColor: colors.surface, borderRadius: 16, padding: space.lg, gap: space.sm }}>
          <Heading>Confirm it is you</Heading>
          <Body muted>For your security, enter your password to continue.</Body>
          {error ? <Notice>{error}</Notice> : null}
          <Field label="Password" secureTextEntry autoCapitalize="none" autoComplete="current-password" textContentType="password" value={password} onChangeText={setPassword} onSubmitEditing={confirm} />
          <Button title="Confirm" onPress={confirm} busy={busy} disabled={!password} />
          <Button title="Cancel" kind="secondary" onPress={cancel} />
        </View>
      </View>
    </Modal>
  )
  return { guard, prompt }
}
