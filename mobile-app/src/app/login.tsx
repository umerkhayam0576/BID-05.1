import { useState } from 'react'
import { Text, View } from 'react-native'
import { ApiError } from '../core/api'
import { pinningViolation } from '../platform/pinning'
import { useAuth } from '../state/auth'
import { useLock } from '../state/lock'
import { colors, space } from '../theme'
import { Body, Button, Field, Notice, Screen } from '../ui'

export default function Login() {
  const { signIn, endedMessage } = useAuth()
  const lock = useLock()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [needsCode, setNeedsCode] = useState(false)
  const [useRecovery, setUseRecovery] = useState(false)
  const [second, setSecond] = useState('')

  const submit = async () => {
    setBusy(true); setError(null)
    try {
      await signIn(email, password, needsCode ? (useRecovery ? { recoveryCode: second } : { mfaCode: second }) : undefined)
      lock.markUnlocked() // the password was just typed
    } catch (e) {
      if (e instanceof ApiError && e.code === 'mfa_required') { setNeedsCode(true); setError(null); return }
      if (e instanceof ApiError && e.code === 'mfa_invalid') setSecond('')
      setError(pinningViolation() ? 'The secure connection to the server could not be verified, so the app stopped. Do not use public Wi-Fi; try again on your mobile data or contact your administrator.' : e instanceof ApiError ? e.message : 'Could not sign in. Please try again.')
    } finally { setBusy(false) }
  }

  return (
    <Screen>
      <View style={{ paddingTop: space.xl * 2, gap: space.sm }}>
        <Text style={{ color: colors.accent, fontSize: 32, fontWeight: '800' }}>Refay Management</Text>
        <Body muted>Sign in with the email and password you use on the web.</Body>
      </View>
      {endedMessage ? <Notice kind="warn">{endedMessage}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" textContentType="username" />
      <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoComplete="current-password" textContentType="password" onSubmitEditing={submit} />
      {needsCode ? <Notice kind="warn">{useRecovery ? 'Type one of your recovery codes.' : 'Two-step sign-in: type the 6-digit code from your authenticator app.'}</Notice> : null}
      {needsCode ? <Field label={useRecovery ? 'Recovery code' : '6-digit code'} value={second} onChangeText={setSecond} autoCapitalize={useRecovery ? 'characters' : 'none'} autoCorrect={false} keyboardType={useRecovery ? 'default' : 'number-pad'} autoComplete="one-time-code" textContentType="oneTimeCode" onSubmitEditing={submit} /> : null}
      <Button title={needsCode ? 'Verify and sign in' : 'Sign in'} onPress={submit} busy={busy} disabled={!email || !password || (needsCode && !second)} />
      {needsCode ? <Button title={useRecovery ? 'Use the app code instead' : 'Use a recovery code'} onPress={() => { setUseRecovery(!useRecovery); setSecond('') }} /> : null}
      <Body small muted>Forgot your password? Reset it on the Refay Management website, then sign in here again.</Body>
    </Screen>
  )
}
