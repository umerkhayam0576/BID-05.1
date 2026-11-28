import { jsPDF } from 'jspdf'

/** One invoice from Refay Management to a company, as a PDF. Plain and printable; payment details come from the platform's own "how to pay" text. */
export interface InvoiceForPdf {
  invoiceNumber: string; company: string; plan: string; periodStart: string; periodEnd: string; amount: string; currency: string
  issuedOn: string; dueOn: string; status: string; paidOn: string | null; paymentMethod: string | null; paymentReference: string | null
}

const money = (amount: string, currency: string) => {
  const [whole, frac = '00'] = amount.split('.')
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.padEnd(2, '0')} ${currency}`
}

export function invoicePdf(invoice: InvoiceForPdf, howToPay: string): Buffer {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' })
  const W = 595, M = 48
  let y = M
  const text = (s: string, x: number, size = 10, style: 'normal' | 'bold' = 'normal', align: 'left' | 'right' = 'left') => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.text(s, x, y, { align }) }
  const row = (label: string, value: string, bold = false) => { text(label, M, 10); text(value, W - M, 10, bold ? 'bold' : 'normal', 'right'); y += 18 }

  text('Refay Management', M, 20, 'bold'); y += 26
  text('INVOICE', M, 11, 'bold'); text(invoice.invoiceNumber, W - M, 11, 'bold', 'right'); y += 26
  text('Billed to', M, 9); y += 14
  text(invoice.company, M, 13, 'bold'); y += 28
  doc.setDrawColor(190); doc.line(M, y, W - M, y); y += 20
  row('Plan', invoice.plan)
  row('Period', `${invoice.periodStart} to ${invoice.periodEnd}`)
  row('Issued', invoice.issuedOn)
  row('Due', invoice.dueOn)
  y += 6; doc.line(M, y, W - M, y); y += 24
  text('Amount', M, 12, 'bold'); text(money(invoice.amount, invoice.currency), W - M, 14, 'bold', 'right'); y += 30
  if (invoice.status === 'paid') {
    text(`PAID on ${invoice.paidOn ?? ''}${invoice.paymentMethod ? `, ${invoice.paymentMethod}` : ''}${invoice.paymentReference ? ` (${invoice.paymentReference})` : ''}`, M, 11, 'bold'); y += 26
  } else if (howToPay) {
    text('How to pay', M, 11, 'bold'); y += 16
    for (const line of howToPay.split('\n').slice(0, 14)) { for (const part of doc.splitTextToSize(line || ' ', W - 2 * M) as string[]) { text(part, M, 10); y += 14 } }
    y += 8
    text('Please include the invoice number as the payment reference.', M, 9); y += 14
  }
  return Buffer.from(doc.output('arraybuffer'))
}
