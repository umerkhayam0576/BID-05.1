import { useState } from 'react'
import { isDate } from '../core/validate'
import { useAuth } from '../state/auth'
import { Button, Field, Notice } from '../ui'
import { type Line, linesOk, QuoteLines, toItems } from './QuoteLines'

export interface QuoteItem { description: string; quantity: string; unitPrice: string }
export interface EditableQuote { id: string; title: string; currency: string; validUntil?: string | null; notes?: string | null; items?: QuoteItem[] }

const clean = (v: string) => String(Number(v))

/** Change a draft quotation, or one sent back for changes: its title, how long it stands, a note and every line. */
export function EditQuote({ quote, workspaceId, onDone }: { quote: EditableQuote; workspaceId: string; onDone: () => Promise<void> }) {
  const { api } = useAuth()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState(quote.title)
  const [valid, setValid] = useState(quote.validUntil ? quote.validUntil.slice(0, 10) : '')
  const [notes, setNotes] = useState(quote.notes ?? '')
  const [lines, setLines] = useState<Line[]>((quote.items ?? []).map((i) => ({ description: i.description, quantity: clean(i.quantity), price: clean(i.unitPrice) })))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ok = !!title.trim() && (!valid || isDate(valid)) && linesOk(lines)
  const save = async () => {
    setBusy(true); setError(null)
    try {
      await api.request(`/api/sales/quotes/${quote.id}`, { method: 'PATCH', body: { workspaceId, title: title.trim(), validUntil: valid || null, notes: notes.trim() || null, items: toItems(lines) } })
      setOpen(false); await onDone()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the changes') } finally { setBusy(false) }
  }
  if (!open) return <Button title="Edit quotation" kind="secondary" onPress={() => setOpen(true)} />
  return (
    <>
      {error ? <Notice>{error}</Notice> : null}
      <Field label="Quotation title" value={title} onChangeText={setTitle} />
      <Field label="Valid until (2026-12-31)" value={valid} onChangeText={setValid} autoCapitalize="none" />
      <Field label="Note for the client" value={notes} onChangeText={setNotes} />
      <QuoteLines lines={lines} onChange={setLines} currency={quote.currency} />
      <Button title="Save changes" busy={busy} disabled={!ok} onPress={() => void save()} />
      <Button title="Cancel" kind="secondary" onPress={() => setOpen(false)} />
    </>
  )
}
