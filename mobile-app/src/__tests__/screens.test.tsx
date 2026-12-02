import { fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import { ApiError, StepUpRequired } from '../core/api'
import { fakeApi, workspace } from '../test/harness'

// Each screen gets its server client, company and sign-in from here, so a test can say exactly what the server "answers".
let mockApi: ReturnType<typeof fakeApi>
let mockWorkspace: ReturnType<typeof workspace>
const mockSignIn = jest.fn()
const mockMarkUnlocked = jest.fn()

jest.mock('../state/auth', () => ({
  useAuth: () => ({ api: mockApi.api, user: { id: 'u1', email: 'ann@example.test', displayName: 'Ann Lee' }, policy: { idleLockSeconds: 120, minAppVersion: '1.0.0', stepUpMinutes: 5 }, status: 'signedIn', endedMessage: null, signIn: mockSignIn, signOut: jest.fn() }),
}))
jest.mock('../state/workspace', () => ({ useWorkspace: () => mockWorkspace }))
jest.mock('../state/lock', () => ({ useLock: () => ({ locked: false, covered: false, deviceCanLock: true, unlock: jest.fn(), markUnlocked: mockMarkUnlocked, lockNow: jest.fn() }) }))

beforeEach(() => {
  jest.clearAllMocks()
  mockWorkspace = workspace()
  mockApi = fakeApi({})
})

describe('sign-in screen', () => {
  const Login = require('../app/login').default
  it('sends the typed email and password, then unlocks without asking the phone again', async () => {
    mockSignIn.mockResolvedValue(undefined)
    await render(<Login />)
    await fireEvent.changeText(screen.getByLabelText('Email'), 'ann@example.test')
    await fireEvent.changeText(screen.getByLabelText('Password'), 'secret-pass')
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(mockSignIn).toHaveBeenCalledWith('ann@example.test', 'secret-pass', undefined))
    await waitFor(() => expect(mockMarkUnlocked).toHaveBeenCalled())
  })

  it('asks for the authenticator code when the server wants it, then signs in with it', async () => {
    mockSignIn.mockRejectedValueOnce(new ApiError(401, 'Enter the 6-digit code from your authenticator app.', 'mfa_required')).mockResolvedValueOnce(undefined)
    await render(<Login />)
    await fireEvent.changeText(screen.getByLabelText('Email'), 'ann@example.test')
    await fireEvent.changeText(screen.getByLabelText('Password'), 'secret-pass')
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }))
    const codeField = await screen.findByLabelText('6-digit code')
    await fireEvent.changeText(codeField, '123456')
    await fireEvent.press(screen.getByRole('button', { name: 'Verify and sign in' }))
    await waitFor(() => expect(mockSignIn).toHaveBeenLastCalledWith('ann@example.test', 'secret-pass', { mfaCode: '123456' }))
    await waitFor(() => expect(mockMarkUnlocked).toHaveBeenCalled())
  })

  it('does not let you press Sign in with nothing typed, and shows the reason when it refuses', async () => {
    mockSignIn.mockRejectedValue(new ApiError(401, 'Invalid email or password'))
    await render(<Login />)
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Email'), 'a@b.test')
    await fireEvent.changeText(screen.getByLabelText('Password'), 'x')
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Invalid email or password')).toBeTruthy()
    expect(mockMarkUnlocked).not.toHaveBeenCalled()
  })
})

describe('approvals', () => {
  const approval = { id: 'a1', title: 'Pay Acme Supplies', requestType: 'payment', amount: '1200', currency: 'USD', justification: 'Monthly order', requesterName: 'Bob', deadlineAt: null }
  const Work = require('../app/(tabs)/work').default

  it('lists what is waiting and approves it', async () => {
    let pending = [approval]
    mockApi = fakeApi({ 'GET /api/approvals/requests': () => ({ requests: pending }), 'POST /api/approvals/requests/a1/decide': () => { pending = []; return { ok: true } } })
    await render(<Work />)
    expect(await screen.findByText('Pay Acme Supplies')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(mockApi.calls.find((c) => c.path.endsWith('/decide'))?.body).toMatchObject({ workspaceId: 'w1', decision: 'approve' }))
    expect(await screen.findByText('Nothing is waiting for your approval.')).toBeTruthy()
  })

  it('asks for the password when the server insists, confirms it, and then completes the approval', async () => {
    let pending = [approval]
    let decided = false
    const retry = async () => { decided = true; pending = []; return { ok: true } }
    mockApi = fakeApi({
      'GET /api/approvals/requests': () => ({ requests: pending }),
      'POST /api/approvals/requests/a1/decide': () => { throw new StepUpRequired(retry) },
      'POST /api/mobile/auth/step-up': () => ({ validUntil: 'later' }),
    })
    await render(<Work />)
    await screen.findByText('Pay Acme Supplies')
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }))
    expect(await screen.findByText('Confirm it is you')).toBeTruthy()
    await fireEvent.changeText(screen.getByLabelText('Password'), 'my-password')
    await fireEvent.press(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(decided).toBe(true))
    expect(mockApi.calls.find((c) => c.path === '/api/mobile/auth/step-up')?.body).toEqual({ password: 'my-password' })
    expect(await screen.findByText('Nothing is waiting for your approval.')).toBeTruthy()
  })

  it('needs a reason before rejecting', async () => {
    mockApi = fakeApi({ 'GET /api/approvals/requests': () => ({ requests: [approval] }), 'POST /api/approvals/requests/a1/decide': () => ({ ok: true }) })
    await render(<Work />)
    await screen.findByText('Pay Acme Supplies')
    await fireEvent.press(screen.getAllByRole('button', { name: 'Reject' })[0])
    const reject = screen.getAllByRole('button', { name: 'Reject' }).slice(-1)[0]
    expect(reject).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Why are you rejecting it?'), 'Over budget')
    await fireEvent.press(reject)
    await waitFor(() => expect(mockApi.calls.find((c) => c.path.endsWith('/decide'))?.body).toMatchObject({ decision: 'reject', comment: 'Over budget' }))
  })

  it('a client sees quotations to decide instead of approvals', async () => {
    mockWorkspace = workspace({ isClient: true, can: () => false })
    mockApi = fakeApi({ 'GET /api/sales/client/quotes': () => ({ quotes: [{ id: 'q1', quoteNumber: 'Q-2026-0001', title: 'Frame detailing', status: 'sent', subtotal: '10000', currency: 'USD', validUntil: null }] }), 'POST /api/sales/client/quotes/q1/decision': () => ({ ok: true }) })
    await render(<Work />)
    expect(await screen.findByText('Frame detailing')).toBeTruthy()
    expect(screen.queryByText('Approvals')).toBeNull()
    await fireEvent.press(screen.getByRole('button', { name: 'Accept quotation' }))
    await waitFor(() => expect(mockApi.calls.find((c) => c.path.endsWith('/decision'))?.body).toMatchObject({ decision: 'accepted' }))
  })
})

describe('RFIs', () => {
  it('shows what is waiting on you first and sends a response', async () => {
    const Work = require('../app/(tabs)/work').default
    const rfis = [
      { id: 'r1', number: 1, projectName: 'Fit-out', subject: 'Old one', question: 'q1', status: 'answered', dueDate: null, overdue: false, needsMyResponse: false, response: 'done' },
      { id: 'r2', number: 2, projectName: 'Fit-out', subject: 'Door hardware', question: 'Which set?', status: 'open', dueDate: '2026-12-01', overdue: false, needsMyResponse: true, response: null },
    ]
    mockApi = fakeApi({ 'GET /api/approvals/requests': () => ({ requests: [] }), 'GET /api/rfis': () => ({ rfis }), 'POST /api/rfis/r2/respond': () => ({ ok: true }) })
    await render(<Work />)
    await fireEvent.press(await screen.findByRole('tab', { name: 'RFIs' }))
    const headings = await screen.findAllByText(/^RFI \d/)
    expect(headings[0].props.children.join('')).toContain('Door hardware')
    await fireEvent.press(screen.getByRole('button', { name: 'Respond' }))
    await fireEvent.changeText(screen.getByLabelText('Your response'), 'Type B')
    await fireEvent.press(screen.getByRole('button', { name: 'Send response' }))
    await waitFor(() => expect(mockApi.calls.find((c) => c.path === '/api/rfis/r2/respond')?.body).toMatchObject({ response: 'Type B' }))
  })
})

describe('inbox', () => {
  it('groups notices by kind, shows unread ones first, and marks one read when opened', async () => {
    const Inbox = require('../app/(tabs)/inbox').default
    const now = new Date().toISOString()
    let list = [
      { id: 'n1', type: 'approval', title: 'A request is waiting', body: 'Pay Acme', readAt: null, createdAt: now },
      { id: 'n2', type: 'expense', title: 'Your claim was approved', body: '', readAt: now, createdAt: now },
    ]
    mockApi = fakeApi({
      'GET /api/comms/notifications': () => ({ notifications: list, unreadCount: list.filter((n) => !n.readAt).length }),
      'POST /api/comms/notifications/n1/read': () => { list = list.map((n) => (n.id === 'n1' ? { ...n, readAt: now } : n)); return { ok: true } },
    })
    await render(<Inbox />)
    expect(await screen.findByText('A request is waiting')).toBeTruthy()
    expect(screen.getByRole('tab', { name: /Approvals · 1/ })).toBeTruthy()
    await fireEvent.press(screen.getByRole('tab', { name: /Money/ }))
    expect(screen.queryByText('A request is waiting')).toBeNull()
    expect(screen.getByText('Your claim was approved')).toBeTruthy()
    await fireEvent.press(screen.getByRole('tab', { name: /^All/ }))
    await fireEvent.press(screen.getByRole('button', { name: 'A request is waiting' }))
    await waitFor(() => expect(mockApi.calls.some((c) => c.path === '/api/comms/notifications/n1/read')).toBe(true))
  })
})

describe('expenses', () => {
  it('will not send a claim until it makes sense, then sends it', async () => {
    const Expenses = require('../app/expenses').default
    mockApi = fakeApi({ 'GET /api/expenses/claims': () => ({ claims: [] }), 'POST /api/expenses/claims': () => ({ claim: { id: 'c1' } }) })
    await render(<Expenses />)
    const send = screen.getByRole('button', { name: 'Send claim' })
    expect(send).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('What was it for?'), 'Taxi to the client site')
    await fireEvent.changeText(screen.getByLabelText('Amount'), '45.505')
    expect(screen.getByRole('button', { name: 'Send claim' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Amount'), '45.50')
    await fireEvent.press(screen.getByRole('button', { name: 'Send claim' }))
    await waitFor(() => expect(mockApi.calls.find((c) => c.path === '/api/expenses/claims' && c.method === 'POST')?.body).toMatchObject({ category: 'travel', description: 'Taxi to the client site', amount: '45.50', currency: 'USD' }))
    expect(await screen.findByText('Claim sent for approval.')).toBeTruthy()
  })
})

describe('time', () => {
  it('shows a running timer with pause and stop, and clock-in when the day has not started', async () => {
    const Time = require('../app/time').default
    mockApi = fakeApi({
      'GET /api/workspace/hr/me': () => ({ employee: { name: 'Ann' }, attendance: [], leaveRequests: [], canClock: true }),
      'GET /api/time/active': () => ({ entry: { id: 't1', projectId: 'p1', projectName: 'Fit-out', status: 'running', approvalStatus: 'open', elapsedSeconds: 3725, startedAt: new Date().toISOString(), note: null } }),
      'GET /api/time/entries': () => ({ entries: [] }),
      'GET /api/projects': () => ({ projects: [] }),
    })
    await render(<Time />)
    expect(await screen.findByText('1:02:05')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Clock in' })).toBeTruthy()
  })
})

describe('more', () => {
  const More = require('../app/(tabs)/more').default
  it('shows staff their tools, and a client only what is theirs', async () => {
    mockApi = fakeApi({})
    const { unmount } = await render(<More />)
    expect(screen.getByRole('button', { name: 'Bank connections' })).toBeTruthy()
    // The owner's app has no employee screens: clocking in, asking for leave, claiming expenses.
    for (const name of ['Time', 'Leave', 'Expenses']) expect(screen.queryByRole('button', { name })).toBeNull()
    await unmount()
    mockWorkspace = workspace({ isClient: true, can: () => false })
    await render(<More />)
    expect(screen.queryByRole('button', { name: 'Bank connections' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Security and devices' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Notification settings' })).toBeTruthy()
  })
})

const homeFixture = (over: Record<string, unknown> = {}) => ({
  today: '2026-10-21', company: 'Test Co', unreadNotifications: 2,
  deliveries: {
    counts: { overdue: 1, dueToday: 1, inReview: 0, awaitingClient: 1, revision: 0, deliveredThisWeek: 2, acceptedThisMonth: 3 },
    items: [
      { id: 'd1', title: 'Late drawings', status: 'draft', bucket: 'overdue', dueDate: '2026-10-19', projectId: 'p1', projectName: 'Frame detailing', projectNumber: 'PRJ-1', responsible: 'Ann', deliveredAt: null },
      { id: 'd2', title: 'Sent set', status: 'submitted', bucket: 'awaiting_client', dueDate: '2026-10-20', projectId: 'p1', projectName: 'Frame detailing', projectNumber: 'PRJ-1', responsible: 'Ann', deliveredAt: '2026-10-20T10:00:00Z' },
    ],
  },
  projects: { byStatus: { active: 2, completed: 1 }, late: [{ id: 'p1', name: 'Frame detailing', dueDate: '2026-10-18', daysLate: 3 }] },
  reminders: [{ id: 'r1', title: 'Call the bank', dueAt: '2026-10-21T08:00:00Z', overdue: true }],
  finance: {
    mainCurrency: 'USD', accounts: [{ id: 'a1', name: 'Main bank', type: 'bank', currency: 'USD', balance: '8000.00' }],
    currencies: [{
      currency: 'USD', cash: '8000.00',
      months: ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'].map((month, i) => ({ month, moneyIn: String(1000 * (i + 1)), moneyOut: String(500 * (i + 1)), net: String(500 * (i + 1)) })),
      thisMonth: { moneyIn: '10000.00', moneyOut: '2000.00', net: '8000.00' }, lastMonth: { moneyIn: '5000.00', moneyOut: '2500.00', net: '2500.00' },
      spendingByCategory: [{ category: 'Rent', amount: '1500.00' }, { category: 'Software', amount: '500.00' }], incomeByCategory: [{ category: 'Consulting', amount: '10000.00' }],
      receivables: { total: '2500.00', overdue: '2000.00', ageing: { current: '500.00', days1to30: '0.00', days31to60: '2000.00', days61plus: '0.00' }, topClients: [{ client: 'Apex Fabrication', amount: '2500.00', overdue: '2000.00' }] },
      agreedToPay: '300.00', loansOutstanding: '0.00', runwayMonths: 6.5,
    }],
  },
  can: { seeMoney: true, manageProjects: true }, ...over,
})

describe('money', () => {
  it('shows the cash flow picture, invoices to collect and payment history with how each was approved', async () => {
    const Money = require('../app/(tabs)/money').default
    mockApi = fakeApi({
      'GET /api/home': () => homeFixture(),
      'GET /api/finance/company/invoices': () => [],
      'GET /api/finance-overview': () => ({ currencies: [], reserve: { band: 'critical', balance: '1000', currency: 'USD', coverageMonths: 1 } }),
      'GET /api/payment-feeds/movements': () => ({ movements: [{ id: 'm1', provider: 'stripe', connectionLabel: 'Stripe', direction: 'in', amount: '500', currency: 'USD', status: 'succeeded', counterpartyName: 'Acme', description: null, method: 'card', occurredAt: '2026-10-20T10:00:00Z', approval: 'none_on_record' }] }),
    })
    await render(<Money />)
    expect((await screen.findAllByText('8,000.00 USD', {}, { timeout: 4000 })).length).toBeGreaterThan(0)
    expect(screen.getByText('Cash flow')).toBeTruthy()
    expect(screen.getByText('Where the money went this month')).toBeTruthy()
    expect(screen.getByText(/Rent/)).toBeTruthy()
    expect(screen.getByText('Below the minimum')).toBeTruthy()
    expect(await screen.findByText('+500.00 USD', {}, { timeout: 4000 })).toBeTruthy()
  })
  it('records money received and a payment on an invoice', async () => {
    const Money = require('../app/(tabs)/money').default
    const income = jest.fn(() => ({}))
    const payment = jest.fn(() => ({}))
    mockApi = fakeApi({
      'GET /api/home': () => homeFixture(),
      'GET /api/finance/company/invoices': () => [{ id: 'i1', invoiceNumber: 'INV-7', issueDate: '2026-09-01', dueDate: '2026-09-30', totalAmount: '1000.00', paidAmount: '400.00', currency: 'USD', status: 'sent' }],
      'GET /api/finance-overview': () => ({ currencies: [], reserve: null }),
      'GET /api/payment-feeds/movements': () => ({ movements: [] }),
      'POST /api/finance/company/transactions': income,
      'POST /api/finance/company/invoices/INV-7/payments': payment,
    })
    await render(<Money />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Record money received' }))
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Amount'), '250.50')
    await fireEvent.changeText(screen.getByLabelText('What was it for?'), 'Sold a spare laptop')
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(income).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', accountId: 'a1', transactionType: 'income', amount: 250.5, description: 'Sold a spare laptop' }), undefined))
    expect(await screen.findByText(/Recorded 250.50 USD received/)).toBeTruthy()
    expect(await screen.findByText('overdue')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Record a payment' }))
    await fireEvent.changeText(screen.getByLabelText('Amount received'), '900')
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Amount received'), '600')
    await fireEvent.press(screen.getByRole('button', { name: 'Record payment' }))
    await waitFor(() => expect(payment).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', amount: 600, paymentMethod: 'wire_transfer', partial: true }), undefined))
  })
  it('adds a payment link to an invoice and sends it to the client', async () => {
    const Money = require('../app/(tabs)/money').default
    const added = jest.fn((_body?: unknown) => ({ id: 'l1' }))
    const sent = jest.fn(() => ({ queued: 1, texts: 0 }))
    let links: unknown[] = []
    mockApi = fakeApi({
      'GET /api/home': () => homeFixture(),
      'GET /api/finance/company/invoices': () => [{ id: 'i1', invoiceNumber: 'INV-7', issueDate: '2026-09-01', dueDate: '2026-09-30', totalAmount: '1000.00', paidAmount: '400.00', currency: 'USD', status: 'sent' }],
      'GET /api/finance-overview': () => ({ currencies: [], reserve: null }),
      'GET /api/payment-feeds/movements': () => ({ movements: [] }),
      'GET /api/finance/company/invoices/INV-7/payment-links': () => ({ owing: '600.00', stripeAvailable: false, links }),
      'POST /api/finance/company/invoices/INV-7/payment-links': (body: unknown) => { links = [{ id: 'l1', provider: 'other', url: 'https://pay.example.test/x', label: null, amount: null, currency: 'USD', status: 'active', sentAt: null }]; return added(body) },
      'POST /api/finance/company/payment-links/l1/send': sent,
    })
    await render(<Money />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Payment link' }))
    expect(screen.getByRole('button', { name: 'Add this link' })).toBeDisabled()
    await fireEvent.changeText(await screen.findByLabelText('Link from your payment gateway (https://…)'), 'http://insecure.example.test')
    expect(screen.getByRole('button', { name: 'Add this link' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Link from your payment gateway (https://…)'), 'https://pay.example.test/x')
    await fireEvent.press(screen.getByRole('button', { name: 'Add this link' }))
    await waitFor(() => expect(added).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', provider: 'other', url: 'https://pay.example.test/x' })))
    await fireEvent.press(await screen.findByRole('button', { name: 'Send to client' }))
    await waitFor(() => expect(sent).toHaveBeenCalled())
    expect(await screen.findByText('Sent to 1 address.')).toBeTruthy()
  })
})

describe('today', () => {
  const Today = require('../app/(tabs)/index').default
  const base = () => ({
    'GET /api/comms/summary': () => ({ unreadNotifications: 2, openReminders: 1 }),
    'GET /api/approvals/requests': () => ({ requests: [] }),
    'GET /api/rfis': () => ({ summary: { needsMyResponse: 0, overdue: 0 } }),
    'GET /api/projects': () => ({ projects: [] }),
  })
  it('shows reminders, deliveries, projects and the money picture on one scrolling page', async () => {
    const done = jest.fn(() => ({}))
    mockApi = fakeApi({ ...base(), 'GET /api/home': () => homeFixture(), 'POST /api/comms/reminders/r1/done': done })
    await render(<Today />)
    expect(await screen.findByText('Reminders today')).toBeTruthy()
    expect(screen.getByText('Call the bank')).toBeTruthy()
    expect(screen.getByText('Deliveries')).toBeTruthy()
    expect(screen.getByText('Late drawings')).toBeTruthy()
    expect(screen.getByText('1 overdue')).toBeTruthy()
    expect(screen.getByText('with the client')).toBeTruthy()
    expect(screen.getByText(/Frame detailing is 3 days past its date/)).toBeTruthy()
    expect(screen.getByText('Cash · USD')).toBeTruthy()
    expect(screen.getByText('Cash flow')).toBeTruthy()
    expect(screen.getByText('Clients owe you')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Mark done' }))
    await waitFor(() => expect(done).toHaveBeenCalledWith({ workspaceId: 'w1' }, undefined))
  })
  it('tells the people of a company that is waiting for approval what they can and cannot do yet', async () => {
    const pending = { id: 'w1', name: 'Test Co', role: 'owner', status: 'pending', statusReason: null }
    mockWorkspace = workspace({ workspaces: [pending], current: pending })
    mockApi = fakeApi({ ...base(), 'GET /api/home': () => homeFixture() })
    await render(<Today />)
    expect(await screen.findByText(/Test Co is waiting for Refay Management to approve it/)).toBeTruthy()
    expect(screen.getByText(/inviting clients, sending email and connecting a bank start once it is approved/)).toBeTruthy()
    // It can still be set up: the usual cards are there.
    expect(await screen.findByText('Reminders today')).toBeTruthy()
  })
  it('says why a suspended company is closed, and does not ask it for anything', async () => {
    const suspended = { id: 'w1', name: 'Test Co', role: 'owner', status: 'suspended', statusReason: 'Unpaid invoices' }
    const asked = jest.fn(() => ({}))
    mockWorkspace = workspace({ workspaces: [suspended], current: suspended })
    mockApi = fakeApi({ ...base(), 'GET /api/comms/summary': asked, 'GET /api/home': asked })
    await render(<Today />)
    expect(await screen.findByText(/Test Co is suspended: Unpaid invoices/)).toBeTruthy()
    expect(screen.getByText(/Nothing in it can be opened until Refay Management reactivates it/)).toBeTruthy()
    expect(asked).not.toHaveBeenCalled()
    expect(screen.queryByText('Reminders today')).toBeNull()
  })
  it('names a rejected company and the reason', async () => {
    const rejected = { id: 'w1', name: 'Test Co', role: 'owner', status: 'rejected', statusReason: 'We could not verify the business' }
    mockWorkspace = workspace({ workspaces: [rejected], current: rejected })
    mockApi = fakeApi({ ...base(), 'GET /api/home': () => homeFixture() })
    await render(<Today />)
    expect(await screen.findByText(/Test Co was not approved: We could not verify the business/)).toBeTruthy()
  })
  it('names who is away or absent today for people who can see attendance', async () => {
    const day = new Date().toISOString().slice(0, 10)
    mockWorkspace = workspace({ can: () => true })
    mockApi = fakeApi({
      ...base(), 'GET /api/home': () => homeFixture(),
      'GET /api/workspace/employees': () => ({ employees: [{ id: 'e1', name: 'Sara Khan', department: null, title: null, status: 'active' }, { id: 'e2', name: 'Omar Ali', department: null, title: null, status: 'active' }] }),
      'GET /api/workspace/hr/attendance': () => ({ attendance: [{ employeeId: 'e1', attendanceDate: day, status: 'present', clockIn: null, clockOut: null }, { employeeId: 'e2', attendanceDate: day, status: 'absent', clockIn: null, clockOut: null }] }),
      'GET /api/workspace/hr/leave-requests': () => ({ canManage: false, leaveRequests: [] }),
    })
    await render(<Today />)
    expect(await screen.findByText('Who is in today')).toBeTruthy()
    expect(screen.getByText('1 in · 1 away or absent · 0 not in yet')).toBeTruthy()
    expect(screen.getByText('Omar Ali')).toBeTruthy()
  })
  it('leaves the money out for people without finance access', async () => {
    mockApi = fakeApi({ ...base(), 'GET /api/home': () => homeFixture({ finance: null, can: { seeMoney: false, manageProjects: false } }) })
    await render(<Today />)
    expect(await screen.findByText('Deliveries')).toBeTruthy()
    expect(screen.queryByText('Cash flow')).toBeNull()
  })
})

describe('notification settings', () => {
  const Settings = require('../app/notification-settings').default
  const cats = () => [
    { id: 'money', label: 'Money & finance', description: 'Payments and invoices', locked: false, inApp: true, push: true, email: false },
    { id: 'security', label: 'Security', description: 'Sign-ins', locked: true, inApp: true, push: true, email: true },
  ]
  it('shows a switch per kind and way, saves a flick at once, and puts it back if the server refuses', async () => {
    const put = jest.fn((body?: Record<string, unknown>) => ({ categories: cats().map((c) => (c.id === 'money' ? { ...c, ...(body?.categories as Record<string, object>).money } : c)) }))
    mockApi = fakeApi({ 'GET /api/comms/notification-preferences': () => ({ categories: cats() }), 'PUT /api/comms/notification-preferences': put })
    await render(<Settings />)
    const phone = await screen.findByLabelText('Money & finance: On this phone')
    expect(phone.props.value).toBe(true)
    // Security is always on in the app.
    expect(screen.getByLabelText('Security: In the app').props.disabled || screen.getByLabelText('Security: In the app').props.accessibilityState?.disabled).toBeTruthy()
    await fireEvent(phone, 'valueChange', false)
    await waitFor(() => expect(put).toHaveBeenCalledWith({ workspaceId: 'w1', categories: { money: { push: false } } }, undefined))
    await waitFor(() => expect(screen.getByLabelText('Money & finance: On this phone').props.value).toBe(false))
    expect(await screen.findByText('Saved.')).toBeTruthy()
  })
  it('shows the reason and restores the switch when saving fails', async () => {
    mockApi = fakeApi({ 'GET /api/comms/notification-preferences': () => ({ categories: cats() }), 'PUT /api/comms/notification-preferences': () => { throw new ApiError(400, 'Not allowed') } })
    await render(<Settings />)
    await fireEvent(await screen.findByLabelText('Money & finance: By email'), 'valueChange', true)
    expect(await screen.findByText('Not allowed')).toBeTruthy()
    expect(screen.getByLabelText('Money & finance: By email').props.value).toBe(false)
  })
})

describe('project management', () => {
  it('creates a project only when it makes sense, and opens it', async () => {
    const NewProject = require('../app/project-new').default
    const { router } = require('expo-router')
    router.replace = jest.fn()
    const create = jest.fn(() => ({ id: 'p9' }))
    mockWorkspace = workspace({ can: () => true })
    mockApi = fakeApi({ 'GET /api/projects/clients': () => ({ clients: [{ id: 'c1', name: 'Apex', company: null }] }), 'POST /api/projects': create })
    await render(<NewProject />)
    expect(screen.getByRole('button', { name: 'Create project' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Project name'), 'Frame detailing')
    await fireEvent.changeText(screen.getByLabelText('Due date (optional)'), 'soon')
    expect(screen.getByRole('button', { name: 'Create project' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Due date (optional)'), '2027-02-15')
    await fireEvent.press(await screen.findByLabelText('Client Apex'))
    await fireEvent.press(screen.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith({ workspaceId: 'w1', name: 'Frame detailing', clientId: 'c1', dueDate: '2027-02-15' }, undefined))
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith({ pathname: '/project/[id]', params: { id: 'p9' } }))
  })
  it('refuses people without permission', async () => {
    const NewProject = require('../app/project-new').default
    mockWorkspace = workspace({ can: () => false })
    mockApi = fakeApi({})
    await render(<NewProject />)
    expect(screen.getByText('You do not have permission to create projects.')).toBeTruthy()
  })
  it('lets a manager add a task and a deliverable, and upload a file to a draft', async () => {
    const Project = require('../app/project/[id]').default
    require('expo-router').useLocalSearchParams.mockReturnValue({ id: 'p1' })
    const addTask = jest.fn(() => ({}))
    const picker = require('expo-document-picker')
    picker.getDocumentAsync.mockResolvedValueOnce({ canceled: true })
    mockApi = fakeApi({
      'GET /api/projects/p1': () => ({ canManage: true, project: { id: 'p1', name: 'Frame', status: 'planning', dueDate: null }, tasks: [], deliverables: [{ id: 'd1', title: 'Drawings', status: 'draft', dueDate: null }] }),
      'POST /api/projects/p1/tasks': addTask,
    })
    await render(<Project />)
    await fireEvent.changeText(await screen.findByLabelText('Task title'), 'Survey site')
    await fireEvent.press(screen.getByRole('button', { name: 'Add task' }))
    await waitFor(() => expect(addTask).toHaveBeenCalledWith({ workspaceId: 'w1', title: 'Survey site' }, undefined))
    expect(screen.getByRole('button', { name: 'Upload a file' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add deliverable' })).toBeDisabled()
  })
})

describe('client files', () => {
  const Files = require('../app/files').default
  const file = { deliverableId: 'd1', title: 'Shop drawings', status: 'submitted', version: 2, deliveredAt: '2026-10-20T10:00:00Z', projectName: 'Frame detailing', projectNumber: 'PRJ-0001', fileName: 'drawings.pdf', sizeBytes: 250000, mediaType: 'application/pdf', downloadPath: '/api/projects/deliverables/d1/versions/2/download', canEmail: true }
  it('lists what was delivered and sends a file on from the client\'s own mailbox', async () => {
    mockWorkspace = workspace({ isClient: true, can: () => false })
    const share = jest.fn(() => ({ from: 'pat@buyer.example', to: ['boss@buyer.example'] }))
    mockApi = fakeApi({
      'GET /api/client-portal/files': () => ({ files: [file], companyMail: false }),
      'GET /api/connected-apps': () => ({ accounts: [{ id: 'a1', provider: 'google', accountEmail: 'pat@buyer.example', features: ['email'], status: 'active' }] }),
      'POST /api/client-portal/files/share': share,
    })
    await render(<Files />)
    expect(await screen.findByText('Shop drawings')).toBeTruthy()
    expect(screen.getByText(/drawings.pdf/)).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Send by email' }))
    expect(screen.getByRole('button', { name: 'Send file' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Send to (email addresses)'), 'Boss@Buyer.Example, nonsense')
    expect(screen.getByRole('button', { name: 'Send file' })).toBeDisabled()
    expect(screen.getByText(/Not an email address: nonsense/)).toBeTruthy()
    await fireEvent.changeText(screen.getByLabelText('Send to (email addresses)'), 'Boss@Buyer.Example')
    await fireEvent.press(screen.getByRole('button', { name: 'Send file' }))
    await waitFor(() => expect(share).toHaveBeenCalledWith({ workspaceId: 'w1', deliverableId: 'd1', to: ['boss@buyer.example'], message: '', accountId: 'a1' }, undefined))
    expect(await screen.findByText(/Sent to boss@buyer.example from pat@buyer.example/)).toBeTruthy()
  })
  it('says when nothing has been delivered, and when a file is too big to email', async () => {
    mockWorkspace = workspace({ isClient: true, can: () => false })
    mockApi = fakeApi({ 'GET /api/client-portal/files': () => ({ files: [], companyMail: false }), 'GET /api/connected-apps': () => ({ accounts: [] }) })
    const { unmount } = await render(<Files />)
    expect(await screen.findByText(/Nothing has been delivered to you yet/)).toBeTruthy()
    await unmount()
    mockApi = fakeApi({ 'GET /api/client-portal/files': () => ({ files: [{ ...file, canEmail: false }], companyMail: false }), 'GET /api/connected-apps': () => ({ accounts: [] }) })
    await render(<Files />)
    expect(await screen.findByText(/too large to send by email/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send by email' })).toBeNull()
  })
  it('downloads with the sign-in and opens the share sheet', async () => {
    mockWorkspace = workspace({ isClient: true, can: () => false })
    const download = jest.fn(async () => new Uint8Array([1, 2, 3]))
    mockApi = fakeApi({ 'GET /api/client-portal/files': () => ({ files: [file], companyMail: false }), 'GET /api/connected-apps': () => ({ accounts: [] }) })
    ;(mockApi.api as unknown as { download: typeof download }).download = download
    await render(<Files />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Open or save' }))
    await waitFor(() => expect(download).toHaveBeenCalledWith('/api/projects/deliverables/d1/versions/2/download', { workspaceId: 'w1' }))
    await waitFor(() => expect(require('expo-sharing').shareAsync).toHaveBeenCalled())
  })
})

describe('client money', () => {
  it('shows what is owed per currency, late invoices and payments received', async () => {
    const MyMoney = require('../app/my-money').default
    mockWorkspace = workspace({ isClient: true, can: () => false })
    mockApi = fakeApi({
      'GET /api/client-portal/finance': () => ({
        summary: [{ currency: 'USD', invoiced: '1500.00', paid: '900.00', outstanding: '600.00', overdue: '600.00' }],
        invoices: [{ id: 'i1', number: 'INV-1', issueDate: '2026-01-01', dueDate: '2026-02-01', projectName: 'Frame detailing', currency: 'USD', total: '1000.00', paid: '400.00', balance: '600.00', status: 'sent', overdue: true }],
        payments: [{ id: 'p1', invoiceNumber: 'INV-1', amount: '400.00', currency: 'USD', date: '2026-01-20', method: 'wire', reference: 'WIRE-77' }],
      }),
    })
    await render(<MyMoney />)
    expect(await screen.findByText('USD summary')).toBeTruthy()
    expect(screen.getAllByText(/USD 600\.00/).length).toBeGreaterThan(0)
    expect(screen.getByText('overdue')).toBeTruthy()
    expect(screen.getByText(/WIRE-77/)).toBeTruthy()
  })
})

describe('client menu', () => {
  it('gives a client files, invoices and connected email, and staff none of those', async () => {
    const More = require('../app/(tabs)/more').default
    mockApi = fakeApi({})
    mockWorkspace = workspace({ isClient: true, can: () => false })
    const { unmount } = await render(<More />)
    for (const name of ['Files', 'Invoices and payments', 'Connected email', 'Notification settings']) expect(screen.getByRole('button', { name })).toBeTruthy()
    await unmount()
    mockWorkspace = workspace()
    await render(<More />)
    expect(screen.queryByRole('button', { name: 'Files' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Invoices and payments' })).toBeNull()
  })
})

describe('invoicing accepted work', () => {
  it('raises an invoice for work the client accepted', async () => {
    const Money = require('../app/(tabs)/money').default
    const raised = jest.fn(() => ({}))
    mockApi = fakeApi({
      'GET /api/home': () => homeFixture(),
      'GET /api/finance/company/invoices': () => [],
      'GET /api/finance/company/invoiceable-deliverables': () => ({ deliverables: [{ id: 'd9', title: 'Final drawing set', projectName: 'Frame detailing', currency: 'USD' }] }),
      'GET /api/finance-overview': () => ({ currencies: [], reserve: null }),
      'GET /api/payment-feeds/movements': () => ({ movements: [] }),
      'POST /api/finance/company/invoices/from-deliverable': raised,
    })
    await render(<Money />)
    expect(await screen.findByText('Ready to invoice')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Invoice this work' }))
    expect(screen.getByRole('button', { name: 'Raise invoice' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Invoice number'), 'INV-0042')
    await fireEvent.changeText(screen.getByLabelText('Amount (USD)'), '4800')
    await fireEvent.changeText(screen.getByLabelText('Due date'), '2000-01-01')
    expect(screen.getByRole('button', { name: 'Raise invoice' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Due date'), '2099-01-01')
    await fireEvent.press(screen.getByRole('button', { name: 'Raise invoice' }))
    await waitFor(() => expect(raised).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', deliverableId: 'd9', invoiceNumber: 'INV-0042', amount: 4800, currency: 'USD', dueDate: '2099-01-01' }), undefined))
    expect(await screen.findByText(/Invoice INV-0042 raised/)).toBeTruthy()
  })
})

describe('companies', () => {
  const stake = { workspaceId: 'w2', name: 'Second Co', currency: 'USD', role: 'partner', ownershipPercent: '25', equityValue: '50000', distributionsPaid: '1200', distributionsPending: '0' }
  it('shows the stake in each company and switches to another one', async () => {
    const Companies = require('../app/companies').default
    const { router } = require('expo-router')
    router.replace = jest.fn()
    mockWorkspace = workspace({ workspaces: [{ id: 'w1', name: 'Test Co', role: 'owner' }, { id: 'w2', name: 'Second Co', role: 'partner' }] })
    mockApi = fakeApi({ 'GET /api/personal-finance/wealth': () => ({ companies: [stake] }) })
    await render(<Companies />)
    expect(await screen.findByText('25.00%')).toBeTruthy()
    expect(screen.getByText('open now')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Switch to this company' }))
    expect(mockWorkspace.select).toHaveBeenCalledWith('w2')
    expect(router.replace).toHaveBeenCalledWith('/')
  })
})

describe('personal finance', () => {
  const wealth = (accounts: unknown[]) => ({
    currency: 'USD',
    totals: { cash: '900', investments: '0', propertyEquity: '0', liabilities: '0', personalNetWorth: '900', companyInterests: '50000', netWorth: '50900', inflow30Days: '300', outflow30Days: '100' },
    accounts, companies: [], outflowByCategory: [], governance: [],
  })
  const account = { id: 'acc1', name: 'Everyday', accountType: 'cash', currency: 'USD', balance: '900', demo: false }

  it('adds a personal account only with a name and a 3-letter currency', async () => {
    const Personal = require('../app/personal-finance').default
    const added = jest.fn(() => ({}))
    mockApi = fakeApi({ 'GET /api/personal-finance/wealth': () => wealth([]), 'POST /api/personal-finance/accounts': added })
    await render(<Personal />)
    expect(await screen.findByText('Net worth')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Add a personal account' }))
    expect(screen.getByRole('button', { name: 'Save account' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Account name'), 'Savings')
    await fireEvent.changeText(screen.getByLabelText('Opening balance'), '250')
    await fireEvent.press(screen.getByRole('button', { name: 'Save account' }))
    await waitFor(() => expect(added).toHaveBeenCalledWith(expect.objectContaining({ name: 'Savings', currency: 'USD', openingBalance: 250 }), undefined))
  })

  it('records money out against the account', async () => {
    const Personal = require('../app/personal-finance').default
    const recorded = jest.fn(() => ({}))
    mockApi = fakeApi({ 'GET /api/personal-finance/wealth': () => wealth([account]), 'POST /api/personal-finance/transactions': recorded })
    await render(<Personal />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Record money in or out' }))
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Amount'), '40')
    await fireEvent.changeText(screen.getByLabelText('What was it for?'), 'Groceries')
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'acc1', transactionType: 'expense', amount: 40, description: 'Groceries' }), undefined))
    expect(await screen.findByText('Money out recorded.')).toBeTruthy()
  })
})

describe('people', () => {
  it('shows who is away today and approves leave waiting for a decision', async () => {
    const People = require('../app/people').default
    const day = new Date().toISOString().slice(0, 10)
    let status = 'pending'
    const decide = jest.fn(() => { status = 'approved'; return {} })
    mockApi = fakeApi({
      'GET /api/workspace/employees': () => ({ employees: [{ id: 'e1', name: 'Sara Khan', department: 'Design', title: 'Lead', status: 'active' }, { id: 'e2', name: 'Omar Ali', department: null, title: null, status: 'active' }] }),
      'GET /api/workspace/hr/attendance': () => ({ attendance: [{ employeeId: 'e2', attendanceDate: day, status: 'absent', clockIn: null, clockOut: null }] }),
      'GET /api/workspace/hr/leave-requests': () => ({ canManage: true, leaveRequests: [{ id: 'l1', employeeId: 'e1', employeeName: 'Sara Khan', leaveType: 'annual', startDate: day, endDate: day, reason: null, status }] }),
      'PATCH /api/workspace/hr/leave-requests/l1': decide,
    })
    await render(<People />)
    expect(await screen.findByText('Leave waiting for you')).toBeTruthy()
    expect(screen.getAllByText('Absent').length).toBeGreaterThan(0)
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(decide).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', status: 'approved' }), undefined))
    expect(await screen.findByText('Leave approved for Sara Khan.')).toBeTruthy()
    expect((await screen.findAllByText('On leave')).length).toBeGreaterThan(0)
  })
})

describe('sales', () => {
  const stages = [{ key: 'new', label: 'New' }, { key: 'proposal', label: 'Proposal' }]
  it('moves a lead on, approves a quotation and adds a lead', async () => {
    const Sales = require('../app/sales').default
    let stage = 'new'
    let quoteStatus = 'pending_approval'
    const moved = jest.fn(() => { stage = 'proposal'; return {} })
    const created = jest.fn(() => ({}))
    const approved = jest.fn(() => { quoteStatus = 'approved'; return {} })
    mockApi = fakeApi({
      'GET /api/sales/stages': () => ({ stages, canManage: true }),
      'GET /api/sales/leads': () => ({ leads: [{ id: 'l1', companyName: 'Acme Steel', clientName: 'Dana', stage, temperature: 'warm', estimatedValue: '12000', nextFollowUpAt: null }] }),
      'GET /api/sales/quotes': () => ({ canApprove: true, quotes: [{ id: 'q1', quoteNumber: 'Q-7', title: 'Frame detailing', currency: 'USD', status: quoteStatus, subtotal: '9000' }] }),
      'GET /api/sales/follow-ups': () => ({ leads: [{ id: 'l1' }], quotes: [] }),
      'PATCH /api/sales/leads/l1': moved, 'POST /api/sales/leads': created, 'POST /api/sales/quotes/q1/approve': approved,
    })
    await render(<Sales />)
    expect(await screen.findByText('Acme Steel')).toBeTruthy()
    expect(screen.getByText('1 follow-up is due this week.')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Move to Proposal' }))
    await waitFor(() => expect(moved).toHaveBeenCalledWith({ workspaceId: 'w1', stage: 'proposal' }, undefined))
    await fireEvent.press(screen.getByRole('button', { name: 'Approve quotation' }))
    await waitFor(() => expect(approved).toHaveBeenCalledWith({ workspaceId: 'w1' }, undefined))
    await fireEvent.press(screen.getByRole('button', { name: 'Add a lead' }))
    expect(screen.getByRole('button', { name: 'Save lead' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Company'), 'Beta Works')
    await fireEvent.changeText(screen.getByLabelText('Contact person'), 'Lee')
    await fireEvent.press(screen.getByRole('button', { name: 'Save lead' }))
    await waitFor(() => expect(created).toHaveBeenCalledWith(expect.objectContaining({ companyName: 'Beta Works', clientName: 'Lee', stage: 'new' }), undefined))
  })
})

describe('payroll', () => {
  const item = { id: 'i1', employeeName: 'Sara Khan', grossAmount: '3000', currency: 'USD' }
  it('creates a draft, approves it, and pays it only after choosing an account and confirming', async () => {
    const Payroll = require('../app/payroll').default
    let runs: unknown[] = []
    let status = 'draft'
    const created = jest.fn(() => { runs = [{ id: 'r1', periodMonth: '2026-10-01', currency: 'USD', status, totalGross: '3000', items: [item] }]; return {} })
    const patched = jest.fn((body?: Record<string, unknown>) => { status = String(body?.status); runs = [{ id: 'r1', periodMonth: '2026-10-01', currency: 'USD', status, totalGross: '3000', items: [item] }]; return {} })
    mockApi = fakeApi({
      'GET /api/workspace/hr/payroll-runs': () => ({ runs, availableCurrencies: ['USD'], canManage: true }),
      'GET /api/finance/company/accounts': () => [{ id: 'a1', name: 'Main bank', currency: 'USD', status: 'active' }, { id: 'a2', name: 'Euro bank', currency: 'EUR', status: 'active' }],
      'POST /api/workspace/hr/payroll-runs': created, 'PATCH /api/workspace/hr/payroll-runs/r1': patched,
    })
    await render(<Payroll />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Create USD draft' }))
    expect(await screen.findByText('Sara Khan')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Approve payroll' }))
    expect(await screen.findByText('Pay from')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Euro bank' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Mark as paid' })).toBeDisabled()
    await fireEvent.press(screen.getByRole('button', { name: 'Main bank' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Mark as paid' }))
    expect(patched).toHaveBeenCalledTimes(1)
    await fireEvent.press(screen.getByRole('button', { name: /Yes, pay now/ }))
    await waitFor(() => expect(patched).toHaveBeenCalledTimes(2))
    expect(patched).toHaveBeenLastCalledWith({ workspaceId: 'w1', status: 'paid', accountId: 'a1' }, undefined)
    expect(created).toHaveBeenCalledWith(expect.objectContaining({ currency: 'USD' }), undefined)
  })
})

describe('loans and advances', () => {
  it('shows a loan schedule, sets the payout account for an approved application, and pays out an approved advance', async () => {
    const Lending = require('../app/lending').default
    const setAccount = jest.fn(() => ({}))
    const disburse = jest.fn(() => ({}))
    mockApi = fakeApi({
      'GET /api/finance/company/loans': () => [{ id: 'ln1', currency: 'USD', loanNumber: 'LN-1', borrowerName: 'Sara Khan', principalAmount: '5000', currentBalance: '4000', status: 'active', nextPaymentDue: '2026-11-01' }],
      'GET /api/finance/company/loan-applications': () => [{ id: 'ap1', currency: 'USD', applicantName: 'Omar Ali', requestedAmount: '2000', requestedTermMonths: 6, status: 'pending', metadata: { approvalRequestId: 'r1' } }],
      'GET /api/finance/company/accounts': () => [{ id: 'a1', name: 'Main bank', currency: 'USD', status: 'active' }],
      'GET /api/workspace/hr/advances/meta': () => ({ canSeeAll: true, canDisburse: true, accounts: [{ id: 'a1', name: 'Main bank', currency: 'USD' }] }),
      'GET /api/workspace/hr/advances': () => ({ advances: [{ id: 'ad1', employeeName: 'Omar Ali', amount: '500', currency: 'USD', installments: 2, installmentAmount: '250', reason: 'Rent', status: 'approved', outstanding: '500' }] }),
      'GET /api/loans/ln1/schedule': () => ({ installments: [{ id: 'i1', sequence: 1, dueDate: '2026-11-01', totalDue: '900', status: 'scheduled', overdue: true, outstanding: '900' }] }),
      'PUT /api/loans/applications/ap1/account': setAccount, 'POST /api/workspace/hr/advances/ad1/disburse': disburse,
    })
    await render(<Lending />)
    expect(await screen.findByText('LN-1 · Sara Khan')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Repayment schedule' }))
    expect(await screen.findByText(/overdue/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Set account' })).toBeDisabled()
    const banks = screen.getAllByRole('button', { name: 'Main bank' })
    await fireEvent.press(banks[0])
    await fireEvent.press(screen.getByRole('button', { name: 'Set account' }))
    await waitFor(() => expect(setAccount).toHaveBeenCalledWith({ workspaceId: 'w1', accountId: 'a1' }, undefined))
    await fireEvent.press(screen.getAllByRole('button', { name: 'Main bank' })[1])
    await fireEvent.press(screen.getByRole('button', { name: 'Record payout' }))
    await waitFor(() => expect(disburse).toHaveBeenCalledWith({ workspaceId: 'w1', accountId: 'a1' }, undefined))
  })
})

describe('company and distributions', () => {
  it('shows owners and profit, proposes a distribution, and sets the payout account', async () => {
    const Company = require('../app/company').default
    const proposed = jest.fn(() => ({}))
    const setAccount = jest.fn(() => ({}))
    mockWorkspace = workspace({ can: () => true })
    mockApi = fakeApi({
      'GET /api/entities/w1/dashboard': () => ({
        year: 2026, company: { name: 'Test Co', legalStructure: 'LLC', country: 'US', currency: 'USD' }, you: { ownershipPercent: '60', profitSharePercent: '60' },
        can: { seeMoney: true, seeOwners: true, govern: true },
        valuation: { amount: '100000', currency: 'USD', asOf: '2026-09-30', yourEquityValue: '60000' },
        owners: { rows: [{ userId: 'u1', name: 'Ann Lee', ownershipPercent: '60', profitSharePercent: '60', role: 'founder' }, { userId: 'u2', name: 'Bob Roy', ownershipPercent: '30', profitSharePercent: '40', role: 'partner' }], unallocatedPercent: '10' },
        profitAndLoss: [{ currency: 'USD', income: '50000', expenses: '30000', netIncome: '20000' }], yourProfit: [{ currency: 'USD', attributed: '12000' }],
        governance: { approvalsWaiting: 2, ownershipChangesOpen: 0, documents: { expiringSoon: 1, expired: 0 } },
      }),
      'GET /api/distributions': () => ({ distributions: [{ id: 'd1', currency: 'USD', totalAmount: '5000', reason: 'Q3 profit', status: 'approved', accountId: null, lines: [{ partnerUserId: 'u1', partnerName: 'Ann Lee', amount: '3000', status: 'pending' }, { partnerUserId: 'u2', partnerName: 'Bob Roy', amount: '2000', status: 'pending' }] }] }),
      'GET /api/finance/company/accounts': () => [{ id: 'a1', name: 'Main bank', currency: 'USD', status: 'active' }],
      'POST /api/distributions': proposed, 'PUT /api/distributions/d1/account': setAccount,
    })
    await render(<Company />)
    expect((await screen.findAllByText('60.00%')).length).toBe(2)
    expect(screen.getAllByText('Bob Roy').length).toBeGreaterThan(0)
    expect(screen.getByText(/2 approvals waiting/)).toBeTruthy()
    expect(screen.getByText(/10.00% is not yet allocated/)).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Main bank' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Set payout account' }))
    await waitFor(() => expect(setAccount).toHaveBeenCalledWith({ workspaceId: 'w1', accountId: 'a1' }, undefined))
    await fireEvent.press(screen.getByRole('button', { name: 'Propose a distribution' }))
    expect(screen.getByRole('button', { name: 'Submit for approval' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Amount'), '1500')
    await fireEvent.changeText(screen.getByLabelText('What is it for?'), 'Q4 profit')
    await fireEvent.press(screen.getByRole('button', { name: 'Submit for approval' }))
    await waitFor(() => expect(proposed).toHaveBeenCalledWith({ workspaceId: 'w1', amount: 1500, currency: 'USD', reason: 'Q4 profit' }, undefined))
  })
})

describe('legal', () => {
  it('approves an agreement waiting for me, and flags a document that is about to expire', async () => {
    const Legal = require('../app/legal').default
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10)
    let status = 'pending_approval'
    const decided = jest.fn(() => { status = 'approved'; return {} })
    mockApi = fakeApi({
      'GET /api/ownership-legal/w1/agreements': () => ({ agreements: [{ id: 'g1', title: 'Shareholder agreement', agreementType: 'shareholder', status, expirationDate: null }] }),
      'GET /api/ownership-legal/w1/legal-documents': () => ({ documents: [{ id: 'd1', title: 'Trade licence', documentType: 'licence', status: 'active', expirationDate: soon }] }),
      'GET /api/ownership-legal/w1/agreements/g1/detail': () => ({ parties: [], signatures: [], approvals: [{ id: 'p1', approverUserId: 'u1', name: 'Ann Lee', status: status === 'approved' ? 'approved' : 'pending', comments: null }] }),
      'POST /api/ownership-legal/w1/agreements/g1/decide': decided,
    })
    await render(<Legal />)
    expect(await screen.findByText('Shareholder agreement')).toBeTruthy()
    expect(screen.getByText('10 days left')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Open' }))
    expect(screen.getByRole('button', { name: 'Reject agreement' })).toBeDisabled()
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve agreement' }))
    await waitFor(() => expect(decided).toHaveBeenCalledWith({ decision: 'approved', comments: '' }, undefined))
  })
})

describe('hr records', () => {
  it('moves an onboarding task on and adds a task for a person', async () => {
    const Records = require('../app/hr-records').default
    let status = 'pending'
    const patched = jest.fn(() => { status = 'completed'; return {} })
    const created = jest.fn(() => ({}))
    mockApi = fakeApi({
      'GET /api/workspace/hr/records': () => ({ canManage: true, records: [{ id: 'r1', recordType: 'onboarding_task', title: 'Set up laptop', status, dueDate: '2026-11-05', employeeName: 'Sara Khan', parentId: null }] }),
      'GET /api/workspace/employees': () => ({ employees: [{ id: 'e1', name: 'Sara Khan', department: null, title: null, status: 'active' }] }),
      'PATCH /api/workspace/hr/records/r1': patched, 'POST /api/workspace/hr/records': created,
    })
    await render(<Records />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Onboarding (1)' }))
    expect(screen.getByText('Set up laptop')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Mark completed' }))
    await waitFor(() => expect(patched).toHaveBeenCalledWith({ workspaceId: 'w1', status: 'completed' }, undefined))
    await fireEvent.press(screen.getByRole('button', { name: 'Add to onboarding' }))
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Title'), 'Sign contract')
    await fireEvent.press(screen.getByRole('button', { name: 'Sara Khan' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(created).toHaveBeenCalledWith({ workspaceId: 'w1', recordType: 'onboarding_task', title: 'Sign contract', employeeId: 'e1' }, undefined))
  })
})

describe('offboarding', () => {
  it('shows what blocks an exit, settles the advance from final pay, and only completes when ready', async () => {
    const Offboarding = require('../app/offboarding').default
    let treatment = 'none'
    let ready = false
    const treated = jest.fn((body?: Record<string, unknown>) => { treatment = String(body?.treatment); ready = true; return {} })
    const completed = jest.fn(() => ({}))
    mockApi = fakeApi({
      'GET /api/workspace/hr/offboarding': () => ({
        canManage: true, canWriteOff: false,
        offboardings: [{ id: 'o1', employeeName: 'Omar Ali', lastWorkingDay: '2026-10-01', reason: 'Moving abroad', status: 'initiated', advanceTreatment: treatment,
          checklist: { ready, blockers: ready ? [] : ['500.00 USD of salary advance is still owed'], advance: { id: 'ad1', status: 'disbursed', outstanding: '500.00', currency: 'USD' }, unusedAnnualLeaveDays: 4 } }],
      }),
      'GET /api/workspace/employees': () => ({ employees: [] }),
      'PUT /api/workspace/hr/offboarding/o1/advance-treatment': treated, 'POST /api/workspace/hr/offboarding/o1/complete': completed,
    })
    await render(<Offboarding />)
    expect(await screen.findByText('500.00 USD of salary advance is still owed')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Complete offboarding' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Write off the advance' })).toBeNull()
    await fireEvent.press(screen.getByRole('button', { name: 'Settle from final pay' }))
    await waitFor(() => expect(treated).toHaveBeenCalledWith({ workspaceId: 'w1', treatment: 'settle_in_final_pay' }, undefined))
    expect(await screen.findByText('Everything is in order. This can be completed.')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Complete offboarding' }))
    await waitFor(() => expect(completed).toHaveBeenCalledWith({ workspaceId: 'w1' }, undefined))
  })
})

describe('admin', () => {
  it('archives a service, retries a failed job, and lists the audit log', async () => {
    const Admin = require('../app/admin').default
    let status = 'active'
    const archived = jest.fn(() => { status = 'archived'; return {} })
    const retried = jest.fn(() => ({}))
    mockWorkspace = workspace({ can: () => true })
    mockApi = fakeApi({
      'GET /api/services': () => ({ canManage: true, pricingUnits: ['fixed', 'hourly'], services: [{ id: 's1', name: 'Shop drawings', description: null, pricingUnit: 'fixed', defaultPrice: '1200', currency: 'USD', status }] }),
      'PATCH /api/services/s1': archived,
      'GET /api/system/status': () => ({ canManage: true, scheduler: { enabled: true, running: true, lastScanAt: null, note: null }, email: { configured: true, lastTest: null, note: null }, jobs: { byStatus: { blocked: 2 } }, problems: [{ id: 'j1', kind: 'send-email', status: 'dead', attempts: 5, maxAttempts: 5, lastError: 'Mailbox full', summary: null }] }),
      'POST /api/system/jobs/j1/retry': retried,
      'GET /api/workspace/audit-logs': () => ({ logs: [{ id: 'a1', actorName: 'Ann Lee', action: 'payroll.paid', entityType: 'payroll_run', createdAt: '2026-10-28T09:00:00Z', reason: null, source: 'human' }] }),
    })
    await render(<Admin />)
    expect(await screen.findByText('Shop drawings')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Archive' }))
    await waitFor(() => expect(archived).toHaveBeenCalledWith({ workspaceId: 'w1', status: 'archived' }, undefined))
    await fireEvent.press(screen.getByRole('button', { name: 'System health' }))
    expect(await screen.findByText(/Mailbox full/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send 2 waiting messages' })).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(retried).toHaveBeenCalledWith({ workspaceId: 'w1' }, undefined))
    await fireEvent.press(screen.getByRole('button', { name: 'Audit log' }))
    expect(await screen.findByText('payroll paid')).toBeTruthy()
  })
})

describe('sales extras', () => {
  it('logs a call, sets the follow-up, creates a quotation and turns an accepted quote into a project', async () => {
    const Sales = require('../app/sales').default
    const logged = jest.fn(() => ({}))
    const patched = jest.fn(() => ({}))
    const quoted = jest.fn(() => ({}))
    const converted = jest.fn(() => ({}))
    mockApi = fakeApi({
      'GET /api/sales/stages': () => ({ stages: [{ key: 'new', label: 'New' }], canManage: true }),
      'GET /api/sales/leads': () => ({ leads: [{ id: 'l1', companyName: 'Acme Steel', clientName: 'Dana', email: 'dana@acme.test', stage: 'new', temperature: 'warm', estimatedValue: '12000', nextFollowUpAt: null }] }),
      'GET /api/sales/quotes': () => ({ canApprove: true, canConvert: true, quotes: [{ id: 'q1', quoteNumber: 'Q-7', title: 'Frame detailing', currency: 'USD', status: 'accepted', subtotal: '9000' }] }),
      'GET /api/sales/follow-ups': () => ({ leads: [], quotes: [] }),
      'GET /api/sales/leads/l1/activities': () => ({ activities: [{ id: 'a1', activityType: 'call', subject: 'Intro call', notes: null, createdAt: '2026-10-20T10:00:00Z' }] }),
      'POST /api/sales/leads/l1/activities': logged, 'PATCH /api/sales/leads/l1': patched, 'POST /api/sales/quotes': quoted, 'POST /api/sales/quotes/q1/convert-to-project': converted,
    })
    await render(<Sales />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Details and activity' }))
    expect(await screen.findByText('Intro call')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'hot' }))
    await waitFor(() => expect(patched).toHaveBeenCalledWith({ workspaceId: 'w1', temperature: 'hot' }, undefined))
    await fireEvent.changeText(screen.getByLabelText('What happened'), 'Sent drawings')
    await fireEvent.press(screen.getByRole('button', { name: 'Save activity' }))
    await waitFor(() => expect(logged).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', activityType: 'call', subject: 'Sent drawings' }), undefined))
    await fireEvent.press(screen.getByRole('button', { name: 'New quotation' }))
    expect(screen.getByRole('button', { name: 'Create quotation' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Quotation title'), 'Frame detailing')
    await fireEvent.changeText(screen.getByLabelText('Line 1: what you are quoting'), 'Shop drawings')
    await fireEvent.changeText(screen.getByLabelText('Line 1: price each'), '800')
    await fireEvent.press(screen.getByRole('button', { name: 'Add another line' }))
    expect(screen.getByRole('button', { name: 'Create quotation' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Line 2: what you are quoting'), 'Site visit')
    await fireEvent.changeText(screen.getByLabelText('Line 2: quantity'), '2')
    await fireEvent.changeText(screen.getByLabelText('Line 2: price each'), '150')
    expect(screen.getByText('Total 1,100.00 USD', { exact: false })).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Create quotation' }))
    await waitFor(() => expect(quoted).toHaveBeenCalledWith({ workspaceId: 'w1', leadId: 'l1', title: 'Frame detailing', clientEmail: 'dana@acme.test', currency: 'USD', items: [{ description: 'Shop drawings', quantity: 1, unitPrice: 800 }, { description: 'Site visit', quantity: 2, unitPrice: 150 }] }, undefined))
    await fireEvent.press(screen.getByRole('button', { name: 'Create the project' }))
    await waitFor(() => expect(converted).toHaveBeenCalledWith({ workspaceId: 'w1' }, undefined))
  })
})

describe('clients', () => {
  it('lists clients with portal access, adds one, and invites a contact', async () => {
    const Clients = require('../app/clients').default
    const added = jest.fn(() => ({ id: 'c9' }))
    const invited = jest.fn(() => ({ emailQueued: true, inviteUrl: null, note: '' }))
    mockWorkspace = workspace({ can: () => true })
    mockApi = fakeApi({
      'GET /api/projects/clients': () => ({ clients: [{ id: 'c1', name: 'Dana Cole', company: 'Acme Steel', email: 'dana@acme.test', phone: null, status: 'active' }] }),
      'GET /api/clients/portal-status': () => ({ statuses: { c1: { status: 'invited', contacts: 1, active: 0 } } }),
      'POST /api/projects/clients': added, 'POST /api/clients/c1/invite': invited,
    })
    await render(<Clients />)
    expect(await screen.findByText('Dana Cole')).toBeTruthy()
    expect(screen.getByText('invited')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Invite to the portal' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Send invitation' }))
    await waitFor(() => expect(invited).toHaveBeenCalledWith({ workspaceId: 'w1', email: 'dana@acme.test', name: 'Dana Cole' }, undefined))
    expect(await screen.findByText('Invitation emailed to dana@acme.test.')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Add a client' }))
    expect(screen.getByRole('button', { name: 'Save client' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Client name'), 'Beta Works')
    await fireEvent.press(screen.getByRole('button', { name: 'Save client' }))
    await waitFor(() => expect(added).toHaveBeenCalledWith({ workspaceId: 'w1', name: 'Beta Works' }, undefined))
  })
})

describe('time to review', () => {
  it('approves one entry and sends another back with a reason', async () => {
    const Review = require('../app/time-review').default
    const reviewed = jest.fn(() => ({}))
    mockWorkspace = workspace({ can: () => true })
    mockApi = fakeApi({
      'GET /api/time/entries': () => ({ entries: [
        { id: 't1', userId: 'u1', projectName: 'Plant', accumulatedSeconds: 7200, startedAt: '2026-10-20T08:00:00Z', note: null },
        { id: 't2', userId: 'u1', projectName: 'Yard', accumulatedSeconds: 1800, startedAt: '2026-10-21T08:00:00Z', note: null },
      ] }),
      'GET /api/entities/w1/members': () => ({ members: [{ userId: 'u1', email: 'ann@example.test', displayName: 'Ann Lee' }] }),
      'POST /api/time/entries/t1/review': reviewed, 'POST /api/time/entries/t2/review': reviewed,
    })
    await render(<Review />)
    expect((await screen.findAllByText('Ann Lee')).length).toBe(2)
    expect(screen.getByText('2 h 0 min')).toBeTruthy()
    await fireEvent.press(screen.getAllByRole('button', { name: 'Approve' })[0])
    await waitFor(() => expect(reviewed).toHaveBeenCalledWith({ workspaceId: 'w1', decision: 'approved' }, undefined))
    await fireEvent.press(screen.getAllByRole('button', { name: 'Send back' })[1])
    expect(screen.getAllByRole('button', { name: 'Send back' })[1]).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Why is it sent back?'), 'Wrong project')
    await fireEvent.press(screen.getAllByRole('button', { name: 'Send back' })[1])
    await waitFor(() => expect(reviewed).toHaveBeenCalledWith({ workspaceId: 'w1', decision: 'rejected', note: 'Wrong project' }, undefined))
  })
})

describe('quotation editing', () => {
  it('shows the lines of a draft quotation and saves changed lines', async () => {
    const { EditQuote } = require('../components/QuoteEdit')
    const patched = jest.fn(() => ({}))
    mockApi = fakeApi({ 'PATCH /api/sales/quotes/q1': patched })
    await render(<EditQuote workspaceId="w1" onDone={async () => {}} quote={{ id: 'q1', title: 'Detailing', currency: 'USD', validUntil: null, notes: null, items: [{ description: 'Drawings', quantity: '1.0000', unitPrice: '800.00' }] }} />)
    await fireEvent.press(screen.getByRole('button', { name: 'Edit quotation' }))
    await fireEvent.changeText(screen.getByLabelText('Line 1: price each'), '900')
    await fireEvent.press(screen.getByRole('button', { name: 'Add another line' }))
    await fireEvent.changeText(screen.getByLabelText('Line 2: what you are quoting'), 'Revisions')
    await fireEvent.changeText(screen.getByLabelText('Line 2: price each'), '100')
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patched).toHaveBeenCalledWith({ workspaceId: 'w1', title: 'Detailing', validUntil: null, notes: null, items: [{ description: 'Drawings', quantity: 1, unitPrice: 900 }, { description: 'Revisions', quantity: 1, unitPrice: 100 }] }, undefined))
  })
})

describe('invoices', () => {
  it('lists every invoice by status and raises a new one', async () => {
    const Invoices = require('../app/invoices').default
    const created = jest.fn(() => ({ id: 'n1' }))
    mockWorkspace = workspace({ can: () => true })
    mockApi = fakeApi({
      'GET /api/finance/company/invoices': () => [
        { id: 'a', invoiceNumber: 'INV-1', issueDate: '2020-01-01', dueDate: '2020-02-01', totalAmount: '100.00', paidAmount: '0.00', currency: 'USD', status: 'issued', notes: JSON.stringify({ client: 'Apex', project: 'Plant' }) },
        { id: 'b', invoiceNumber: 'INV-2', issueDate: '2020-01-01', dueDate: '2020-02-01', totalAmount: '50.00', paidAmount: '50.00', currency: 'USD', status: 'paid', notes: null },
      ],
      'GET /api/projects/clients': () => ({ clients: [{ id: 'c1', name: 'Apex' }] }),
      'POST /api/finance/company/invoices': created,
    })
    await render(<Invoices />)
    expect(await screen.findByText('INV-1')).toBeTruthy()
    expect(screen.getByText('INV-2')).toBeTruthy()
    expect(screen.getByText('Apex · Plant')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Paid (1)' }))
    expect(screen.queryByText('INV-1')).toBeNull()
    await fireEvent.press(screen.getByRole('button', { name: 'New invoice' }))
    expect(screen.getByRole('button', { name: 'Save invoice' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Project or job'), 'Plant')
    await fireEvent.changeText(screen.getByLabelText('Invoice number'), 'INV-3')
    await fireEvent.changeText(screen.getByLabelText('Amount'), '250')
    await fireEvent.press(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() => expect(created).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', invoiceNumber: 'INV-3', client: 'Apex', project: 'Plant', amount: '250', currency: 'USD' }), undefined))
  })
})

describe('books and cash movement', () => {
  it('shows the ledger per currency, reconciliation, money in and money out', async () => {
    const Ledger = require('../app/ledger').default
    mockWorkspace = workspace({ can: () => true })
    mockApi = fakeApi({
      'GET /api/ledger/report': () => ({ byCurrency: [{ currency: 'USD', assets: '900.00', liabilities: '0.00', equity: '0.00', income: '1000.00', expenses: '100.00', netIncome: '900.00', balanced: true }] }),
      'GET /api/ledger/reconciliation': () => ({ accounts: [{ financeAccountId: 'f1', name: 'Main bank', currency: 'USD', financeBalance: '900.00', ledgerBalance: '850.00', difference: '50.00', inLedger: true }] }),
      'GET /api/ledger/accounts': () => ({ accounts: [{ id: 'l1', code: '1000', name: 'Cash', currency: 'USD', accountType: 'asset', status: 'active' }] }),
      'GET /api/finance/company/payments': () => [{ id: 'p1', amount: '400.00', currency: 'USD', paymentDate: '2026-10-01', paymentMethod: 'wire_transfer', reference: 'REF1', status: 'completed', notes: null }],
      'GET /api/finance/company/expenses': () => [{ id: 'e1', category: 'Fuel', description: 'Truck diesel', amount: '60.00', currency: 'USD', expenseDate: '2026-10-02', status: 'approved' }, { id: 'e2', category: 'Fuel', description: 'Rejected one', amount: '9.00', currency: 'USD', expenseDate: '2026-10-03', status: 'rejected' }],
    })
    await render(<Ledger />)
    expect(await screen.findByText('balanced')).toBeTruthy()
    expect(screen.getByText('differs')).toBeTruthy()
    expect(screen.getByText('1000 · Cash')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Money in' }))
    expect(await screen.findByText('REF1', { exact: false })).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Money out' }))
    expect(await screen.findByText('Truck diesel')).toBeTruthy()
    expect(screen.queryByText('Rejected one')).toBeNull()
  })
})

describe('team and access', () => {
  it('lists members, invites someone as admin, and revokes a pending invitation', async () => {
    const Team = require('../app/team').default
    const invited = jest.fn(() => ({ emailQueued: true, invitation: {} }))
    const revoked = jest.fn(() => ({}))
    mockApi = fakeApi({
      'GET /api/entities/w1/members': () => ({ members: [{ userId: 'u1', email: 'ann@example.test', displayName: 'Ann Lee', membershipRole: 'owner', ownershipPercent: '60' }] }),
      'GET /api/entities/w1/invitations': () => ({ invitations: [{ id: 'i1', email: 'new@example.test', role: 'member', status: 'pending', expiresAt: '2026-11-04T00:00:00Z', message: null }] }),
      'POST /api/entities/w1/invitations': invited, 'POST /api/entities/w1/invitations/i1/revoke': revoked,
    })
    await render(<Team />)
    expect(await screen.findByText('Ann Lee')).toBeTruthy()
    expect(screen.getByText(/owns 60.00%/)).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Invite someone' }))
    expect(screen.getByRole('button', { name: 'Send invitation' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Email to invite'), 'bob@example.test')
    await fireEvent.press(screen.getByRole('button', { name: 'Admin' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Send invitation' }))
    await waitFor(() => expect(invited).toHaveBeenCalledWith({ email: 'bob@example.test', role: 'admin' }, undefined))
    await fireEvent.press(screen.getByRole('button', { name: 'Revoke for new@example.test' }))
    await waitFor(() => expect(revoked).toHaveBeenCalled())
  })
})

describe('more, when permissions do not load', () => {
  it('says so and offers to try again instead of silently hiding sections', async () => {
    const More = require('../app/(tabs)/more').default
    mockWorkspace = workspace({ permissionsFailed: true, can: () => false })
    mockApi = fakeApi({})
    await render(<More />)
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }))
    expect(mockWorkspace.reload).toHaveBeenCalled()
  })
})

describe('contractors', () => {
  it('adds a contractor, then approves and pays an invoice step by step', async () => {
    const Contractors = require('../app/contractors').default
    let status = 'submitted'
    const created = jest.fn(() => ({ id: 'c2' }))
    const changed = jest.fn((body?: Record<string, unknown>) => { status = String(body?.status); return {} })
    mockApi = fakeApi({
      'GET /api/workspace/contractors': () => ({
        canManage: true,
        contractors: [{ id: 'c1', name: 'Kavita Patel', discipline: 'Mechanical QTO', hourlyRate: '125.00', currency: 'USD', taxFormStatus: 'received', status: 'active' }],
        invoices: [{ id: 'i1', contractorId: 'c1', invoiceNumber: '7', description: 'March takeoff', hours: '8.00', amount: '1000.00', currency: 'USD', invoiceDate: '2026-03-01', status }],
      }),
      'POST /api/workspace/contractors': created,
      'PATCH /api/workspace/contractors/invoices/i1': changed,
    })
    await render(<Contractors />)
    expect(await screen.findByText('Kavita Patel')).toBeTruthy()
    expect(screen.getByText('Waiting for approval')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Mark as paid' })).toBeNull()
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(changed).toHaveBeenCalledWith({ workspaceId: 'w1', status: 'approved' }, undefined))
    await fireEvent.press(await screen.findByRole('button', { name: 'Mark as paid' }))
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith({ workspaceId: 'w1', status: 'paid' }, undefined))

    await fireEvent.press(screen.getByRole('button', { name: 'Add a contractor' }))
    expect(screen.getByRole('button', { name: 'Save contractor' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Name or firm'), 'Apex Geotechnical')
    await fireEvent.changeText(screen.getByLabelText('Hourly rate'), '165')
    await fireEvent.press(screen.getByRole('button', { name: 'Save contractor' }))
    await waitFor(() => expect(created).toHaveBeenCalledWith({ workspaceId: 'w1', name: 'Apex Geotechnical', discipline: '', hourlyRate: 165, currency: 'USD' }, undefined))
  })
})

describe('bids and RFIs', () => {
  it('shows the pipeline, moves a bid to awarded, and applies an RFI cost change to its bid', async () => {
    const Bids = require('../app/bids').default
    const moved = jest.fn(() => ({}))
    const applied = jest.fn(() => ({}))
    const created = jest.fn(() => ({ number: 2 }))
    mockApi = fakeApi({
      'GET /api/bid-tracker': () => ({
        canManage: true,
        summary: { pipeline: [{ currency: 'USD', total: 250000 }], submittedCount: 0, bidsTracked: 1, openRfis: 1, overdueRfis: 0, averageRfiTurnHours: null, winRatePercent: null },
        bids: [{ number: 1, title: 'St Jude expansion', clientName: 'Turner', amount: '250000.00', currency: 'USD', dueDate: '2030-06-01', status: 'active', winPercent: 60, estimator: 'Ana' }],
        rfis: [{ number: 1, year: 2030, title: 'Schedule revision', clientName: 'Turner', projectName: 'Tower', priority: 'critical', status: 'under_review', deltaCost: '500.00', linkedBidNumber: 1, deltaApplied: false, assignedTo: null }],
      }),
      'PATCH /api/bid-tracker/bids/1': moved,
      'POST /api/bid-tracker/rfis/1/apply-to-bid': applied,
      'POST /api/bid-tracker/bids': created,
    })
    await render(<Bids />)
    expect(await screen.findByText('BID-0001 · St Jude expansion')).toBeTruthy()
    expect(screen.getByText(/1 open RFIs/)).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Mark awarded' }))
    await waitFor(() => expect(moved).toHaveBeenCalledWith({ workspaceId: 'w1', status: 'awarded' }, undefined))

    await fireEvent.press(screen.getByRole('button', { name: 'Add a bid' }))
    expect(screen.getByRole('button', { name: 'Save bid' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Bid title'), 'Harbor warehouse')
    await fireEvent.changeText(screen.getByLabelText('Client'), 'Skanska')
    await fireEvent.changeText(screen.getByLabelText('Estimated amount'), '100000')
    await fireEvent.press(screen.getByRole('button', { name: 'Save bid' }))
    await waitFor(() => expect(created).toHaveBeenCalledWith({ workspaceId: 'w1', title: 'Harbor warehouse', clientName: 'Skanska', amount: 100000, currency: 'USD' }, undefined))

    await fireEvent.press(screen.getByRole('button', { name: /RFIs \(1\)/ }))
    expect(await screen.findByText('RFI-2030-001 · Schedule revision')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Apply cost change to the bid' }))
    await waitFor(() => expect(applied).toHaveBeenCalledWith({ workspaceId: 'w1' }, undefined))
  })
})

describe('monthly statements', () => {
  const Statements = require('../app/statements').default
  const payload = {
    canManage: true, emailConfigured: true, recipients: ['owner@example.test'],
    settings: { enabled: true, sendDay: 1, extraRecipients: [], passwordSet: false, passwordAvailable: true },
    statements: [{ id: 's1', period: '2026-10', label: 'October 2026', hash: 'abcdef0123456789', deliveries: { 'owner@example.test': { status: 'sent' } }, totals: [{ currency: 'USD', revenue: '1000.00', expenses: '500.00', netResult: '500.00' }] }],
  }

  it('shows each month with its totals, and sends one again', async () => {
    const sent = jest.fn(() => ({ queued: 1, madeNow: false }))
    mockApi = fakeApi({ 'GET /api/statements': () => payload, 'POST /api/statements/send': sent })
    await render(<Statements />)
    expect(await screen.findByText('October 2026')).toBeTruthy()
    expect(screen.getByText('1000.00 USD')).toBeTruthy()
    expect(screen.getByText('Sent to 1')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Send again' }))
    await waitFor(() => expect(mockApi.calls.find((c) => c.path === '/api/statements/send')?.body).toEqual({ workspaceId: 'w1', period: '2026-10' }))
    expect(await screen.findByText('Statement queued for 1 address.')).toBeTruthy()
  })

  it('lets only people who manage finance send or change anything', async () => {
    mockApi = fakeApi({ 'GET /api/statements': () => ({ ...payload, canManage: false }) })
    await render(<Statements />)
    expect(await screen.findByText('October 2026')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save addresses' })).toBeNull()
  })
})

describe('personal monthly statements', () => {
  const Personal = require('../app/personal-statements').default
  const payload = {
    emailConfigured: true, recipients: ['ann@example.test'],
    settings: { enabled: true, sendDay: 1, extraRecipients: [], passwordSet: false, passwordAvailable: true },
    statements: [{ id: 'p1', period: '2026-10', label: 'October 2026', hash: 'abcdef0123456789', deliveries: { 'ann@example.test': { status: 'sent' } }, totals: [{ currency: 'USD', income: '400.00', spending: '200.00', saved: '200.00', netWorth: '5600.00' }] }],
  }

  it('shows each month of the person\'s own money and sends one again', async () => {
    mockApi = fakeApi({ 'GET /api/personal-finance/statements': () => payload, 'POST /api/personal-finance/statements/send': () => ({ queued: 1, madeNow: false }) })
    await render(<Personal />)
    expect(await screen.findByText('October 2026')).toBeTruthy()
    expect(screen.getByText('5600.00 USD')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Send again' }))
    await waitFor(() => expect(mockApi.calls.find((c) => c.path === '/api/personal-finance/statements/send')?.body).toEqual({ period: '2026-10' }))
    expect(await screen.findByText('Statement queued for 1 address.')).toBeTruthy()
  })

  it('saves extra addresses', async () => {
    mockApi = fakeApi({ 'GET /api/personal-finance/statements': () => payload, 'PUT /api/personal-finance/statements/settings': () => ({ ok: true }) })
    await render(<Personal />)
    await fireEvent.changeText(await screen.findByLabelText('Extra addresses (commas)'), 'me@mail.test, you@mail.test')
    await fireEvent.press(screen.getByRole('button', { name: 'Save addresses' }))
    await waitFor(() => expect(mockApi.calls.find((c) => c.path.endsWith('/settings'))?.body).toEqual({ extraRecipients: ['me@mail.test', 'you@mail.test'] }))
  })
})

describe('plan and billing', () => {
  const PlanBilling = require('../app/plan-billing').default
  const payload = {
    plan: { name: 'Team', status: 'active', price: '120.00', currency: 'USD', interval: 'month', trialEndsOn: null, renewsOn: '2026-12-01' },
    usage: { seats: { used: 3, waiting: 1, limit: 10 }, storage: { usedBytes: 5 * 1024 * 1024, limitBytes: 500 * 1024 * 1024 } },
    invoices: [{ id: 'i1', number: 'INV-2026-00007', periodStart: '2026-11-01', periodEnd: '2026-11-30', amount: '120.00', currency: 'USD', status: 'open', dueOn: '2026-11-15', paidOn: null, overdue: true }],
    owed: [{ currency: 'USD', amount: '120.00' }], overdueCount: 1, howToPay: 'Bank: Example Bank\nAccount: 123-456',
  }

  it('shows the plan, what is used, the invoices with what is overdue, and how to pay', async () => {
    mockApi = fakeApi({ 'GET /api/billing': () => payload })
    await render(<PlanBilling />)
    expect(await screen.findByText('Team')).toBeTruthy()
    expect(screen.getByText('3 of 10 (+1 invited)')).toBeTruthy()
    expect(screen.getByText('INV-2026-00007')).toBeTruthy()
    expect(screen.getByText('Overdue')).toBeTruthy()
    expect(screen.getByText(/1 invoice is overdue/)).toBeTruthy()
    expect(screen.getByText(/Account: 123-456/)).toBeTruthy()
  })

  it('says so when the company has no plan yet', async () => {
    mockApi = fakeApi({ 'GET /api/billing': () => ({ ...payload, plan: null, usage: null, invoices: [], owed: [], overdueCount: 0, howToPay: '' }) })
    await render(<PlanBilling />)
    expect(await screen.findByText(/not on a plan yet/)).toBeTruthy()
  })
})

describe('support requests', () => {
  const Support = require('../app/support-requests').default
  const list = { seesAll: false, requests: [{ id: 'r1', subject: 'Invoice PDF will not open', category: 'question', status: 'answered', by: 'Ann Lee', mine: true, lastMessageAt: '2026-11-28T10:00:00Z', newReply: true }] }
  const detail = { id: 'r1', subject: 'Invoice PDF will not open', status: 'answered', by: 'Ann Lee', messages: [
    { id: 'm1', fromPlatform: false, author: 'Ann Lee', body: 'The PDF is blank on my phone.', createdAt: '2026-11-28T09:00:00Z' },
    { id: 'm2', fromPlatform: true, author: 'Refay Management support', body: 'Please update the app.', createdAt: '2026-11-28T10:00:00Z' },
  ] }

  it('lists the requests with a new reply, opens one, and sends a reply', async () => {
    const replied = jest.fn(() => ({ status: 'open' }))
    mockApi = fakeApi({ 'GET /api/support-requests': () => list, 'GET /api/support-requests/r1': () => detail, 'POST /api/support-requests/r1/reply': replied })
    await render(<Support />)
    expect(await screen.findByText('Invoice PDF will not open')).toBeTruthy()
    expect(screen.getByText('New reply')).toBeTruthy()
    await fireEvent.press(screen.getByLabelText('Invoice PDF will not open'))
    expect(await screen.findByText('Please update the app.')).toBeTruthy()
    expect(screen.getByText(/Refay Management support/)).toBeTruthy()
    await fireEvent.changeText(screen.getByLabelText('Your reply'), 'Thanks, fixed.')
    await fireEvent.press(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(mockApi.calls.find((c) => c.path === '/api/support-requests/r1/reply')?.body).toEqual({ workspaceId: 'w1', body: 'Thanks, fixed.' }))
  })

  it('sends a new request, and will not send an empty one', async () => {
    mockApi = fakeApi({ 'GET /api/support-requests': () => ({ seesAll: false, requests: [] }), 'POST /api/support-requests': () => ({ id: 'r9' }), 'GET /api/support-requests/r9': () => ({ ...detail, id: 'r9', subject: 'Help', status: 'open', messages: [] }) })
    await render(<Support />)
    expect(await screen.findByText('No requests yet.')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'New request' }))
    expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Subject'), 'Help with invoices')
    await fireEvent.changeText(screen.getByLabelText('Tell us more'), 'I need help.')
    await fireEvent.press(screen.getByRole('button', { name: 'Send request' }))
    await waitFor(() => expect(mockApi.calls.find((c) => c.path === '/api/support-requests' && c.method === 'POST')?.body).toMatchObject({ workspaceId: 'w1', subject: 'Help with invoices', category: 'question', body: 'I need help.' }))
  })
})

describe('your data', () => {
  const YourData = require('../app/your-data').default
  const state = { companyName: 'Acme Fab', canAct: true, graceDays: 14, keepDays: 7, exports: [{ id: 'e1', status: 'ready', bytes: 1000, createdAt: '2026-11-28T10:00:00Z', expiresAt: '2026-12-05T10:00:00Z' }], deletion: null }

  it('asks for the password to make a copy', async () => {
    const started = jest.fn(() => ({ id: 'e2' }))
    mockApi = fakeApi({ 'GET /api/data-rights': () => state, 'POST /api/data-rights/exports': started })
    await render(<YourData />)
    expect(await screen.findByText('Take a copy of your data')).toBeTruthy()
    expect(screen.getByText('Ready on the website')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Make a copy' }))
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Your password'), 'secret-pass')
    await fireEvent.press(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => expect(mockApi.calls.find((c) => c.path === '/api/data-rights/exports')?.body).toEqual({ workspaceId: 'w1', password: 'secret-pass' }))
  })

  it('will not schedule a deletion until the company name is typed and the password given', async () => {
    mockApi = fakeApi({ 'GET /api/data-rights': () => state, 'POST /api/data-rights/deletion': () => ({ id: 'd1', scheduledFor: '2026-12-12T10:00:00Z' }) })
    await render(<YourData />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Delete this company…' }))
    expect(screen.getByRole('button', { name: 'Schedule the deletion' })).toBeDisabled()
    await fireEvent.changeText(screen.getByLabelText('Type the company name: Acme Fab'), 'acme fab')
    await fireEvent.changeText(screen.getByLabelText('Your password'), 'secret-pass')
    await fireEvent.press(screen.getByRole('button', { name: 'Schedule the deletion' }))
    await waitFor(() => expect(mockApi.calls.find((c) => c.path === '/api/data-rights/deletion')?.body).toEqual({ workspaceId: 'w1', password: 'secret-pass', confirmName: 'acme fab' }))
  })

  it('shows a scheduled deletion and lets the owner cancel it; others only read', async () => {
    const scheduled = { ...state, deletion: { id: 'd1', scheduledFor: '2026-12-12T10:00:00Z', onHold: false } }
    mockApi = fakeApi({ 'GET /api/data-rights': () => scheduled, 'POST /api/data-rights/deletion/cancel': () => ({ status: 'cancelled' }) })
    await render(<YourData />)
    expect(await screen.findByText(/will be permanently deleted on/)).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel the deletion' }))
    await fireEvent.changeText(screen.getByLabelText('Your password'), 'secret-pass')
    await fireEvent.press(screen.getByRole('button', { name: 'Keep my company' }))
    await waitFor(() => expect(mockApi.calls.find((c) => c.path === '/api/data-rights/deletion/cancel')?.body).toEqual({ workspaceId: 'w1', password: 'secret-pass' }))
    mockApi = fakeApi({ 'GET /api/data-rights': () => ({ ...scheduled, canAct: false, exports: [] }) })
    await render(<YourData />)
    expect((await screen.findAllByText(/Only the owner of the company/)).length).toBeGreaterThan(0)
  })
})
