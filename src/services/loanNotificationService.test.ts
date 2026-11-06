import { describe, expect, it } from 'vitest'
import { LoanNotificationService, type OverdueLoanAlert } from './loanNotificationService'

const alert = (overrides: Partial<OverdueLoanAlert>): OverdueLoanAlert => ({
  loanId: 'L-1', loanName: 'Equipment lease', borrowerName: 'Pat Doe', borrowerEmail: 'pat@example.test', monthlyPayment: 1200, currentBalance: 9000,
  nextPaymentDue: '2026-10-01', daysOverdue: 5, direction: 'company_loaned_out', repaymentMethod: 'ACH', alertType: 'CRITICAL_OVERDUE', ...overrides,
})

describe('loan alert e-mail', () => {
  it('never lets text from a loan record become markup', () => {
    const { bodyHtml } = LoanNotificationService.generateEmailAlertContent(
      alert({ borrowerName: '<img src=x onerror=alert(1)>', loanName: '"><script>alert(2)</script>', loanId: "L'1<b>", repaymentMethod: '<svg onload=alert(3)>', borrowerEmail: 'x@y.test"><script>' }),
      'admin@example.test"><script>alert(4)</script>',
    )
    expect(bodyHtml).not.toMatch(/<img\s+src=x|<script>alert|<svg onload/i)
    expect(bodyHtml).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('still shows ordinary names normally', () => {
    const { bodyHtml } = LoanNotificationService.generateEmailAlertContent(alert({}), 'admin@example.test')
    expect(bodyHtml).toContain('Pat Doe')
    expect(bodyHtml).toContain('Equipment lease')
  })
})
