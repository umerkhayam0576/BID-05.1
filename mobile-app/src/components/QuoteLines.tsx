import { fmtMoney } from '../core/home'
import { isMoney } from '../core/validate'
import { Body, Button, Field, Row } from '../ui'

export interface Line { description: string; quantity: string; price: string }
export const blankLine = (): Line => ({ description: '', quantity: '1', price: '' })

export const lineOk = (l: Line) => !!l.description.trim() && isMoney(l.quantity) && Number(l.quantity) > 0 && isMoney(l.price)
export const linesOk = (lines: Line[]) => lines.length >= 1 && lines.length <= 100 && lines.every(lineOk)
export const lineTotal = (l: Line) => (isMoney(l.quantity) && isMoney(l.price) ? Math.round(Number(l.quantity) * Number(l.price) * 100) / 100 : 0)
export const linesTotal = (lines: Line[]) => Math.round(lines.reduce((s, l) => s + lineTotal(l), 0) * 100) / 100
export const toItems = (lines: Line[]) => lines.map((l) => ({ description: l.description.trim(), quantity: Number(l.quantity), unitPrice: Number(l.price) }))

/** The lines of a quotation: what is quoted, how many, the price each. Lines can be added and removed; the total is worked out as you type. */
export function QuoteLines({ lines, onChange, currency }: { lines: Line[]; onChange: (lines: Line[]) => void; currency: string }) {
  const set = (i: number, patch: Partial<Line>) => onChange(lines.map((l, k) => (k === i ? { ...l, ...patch } : l)))
  return (
    <>
      {lines.map((l, i) => (
        <Row key={`f${i}`} style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          <Field label={`Line ${i + 1}: what you are quoting`} value={l.description} onChangeText={(v) => set(i, { description: v })} />
          <Field label={`Line ${i + 1}: quantity`} keyboardType="decimal-pad" value={l.quantity} onChangeText={(v) => set(i, { quantity: v })} />
          <Field label={`Line ${i + 1}: price each`} keyboardType="decimal-pad" value={l.price} onChangeText={(v) => set(i, { price: v })} />
          {lines.length > 1 ? <Button title={`Remove line ${i + 1}`} kind="secondary" onPress={() => onChange(lines.filter((_, k) => k !== i))} /> : null}
        </Row>
      ))}
      <Button title="Add another line" kind="secondary" disabled={lines.length >= 100} onPress={() => onChange([...lines, blankLine()])} />
      <Body>Total {fmtMoney(linesTotal(lines), currency || 'USD')}</Body>
    </>
  )
}
