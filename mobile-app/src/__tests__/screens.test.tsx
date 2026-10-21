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
    await waitFor(() => expect(mockSignIn).toHaveBeenCalledWith('ann@example.test', 'secret-pass'))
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
    expect(screen.getByRole('button', { name: 'Expenses' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Bank connections' })).toBeTruthy()
    await unmount()
    mockWorkspace = workspace({ isClient: true, can: () => false })
    await render(<More />)
    expect(screen.queryByRole('button', { name: 'Expenses' })).toBeNull()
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
    await waitFor(() => expect(payment).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', amount: 600, paymentMethod: 'wire_transfer' }), undefined))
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
