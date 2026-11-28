import React, { useState } from 'react';
import {
  Banknote,
  BellRing,
  BriefcaseBusiness,
  CalendarCheck,
  CalendarDays,
  ChartNoAxesCombined,
  ChevronRight,
  Clock3,
  Fingerprint,
  FileText,
  HeartHandshake,
  LayoutDashboard,
  Network,
  ShieldCheck,
  Users,
  Wallet,
} from 'lucide-react';

interface RolePortalHrPreviewProps {
  permissionCodes: string[];
}

const sampleEmployees = [
  { name: 'Avery Brooks', title: 'Project Manager', department: 'Operations', status: 'Active', startDate: 'Mar 12, 2023' },
  { name: 'Jordan Patel', title: 'Estimator', department: 'Estimating', status: 'Active', startDate: 'Aug 04, 2024' },
  { name: 'Sam Rivera', title: 'HR Coordinator', department: 'People', status: 'On leave', startDate: 'Jan 19, 2022' },
  { name: 'Taylor Morgan', title: 'Finance Analyst', department: 'Finance', status: 'Active', startDate: 'Jun 03, 2025' },
];

const sampleAttendance = [
  { name: 'Avery Brooks', department: 'Operations', clockIn: '8:12 AM', clockOut: '5:03 PM', status: 'Present' },
  { name: 'Jordan Patel', department: 'Estimating', clockIn: '8:31 AM', clockOut: '—', status: 'Working' },
  { name: 'Sam Rivera', department: 'People', clockIn: '—', clockOut: '—', status: 'On leave' },
  { name: 'Taylor Morgan', department: 'Finance', clockIn: '8:04 AM', clockOut: '—', status: 'Working' },
];

const sampleLeave = [
  { name: 'Jordan Patel', type: 'Annual leave', dates: 'Oct 21–23', days: '3 days', status: 'Pending' },
  { name: 'Avery Brooks', type: 'Personal leave', dates: 'Oct 28', days: '1 day', status: 'Approved' },
  { name: 'Sam Rivera', type: 'Medical leave', dates: 'Oct 16–17', days: '2 days', status: 'Approved' },
];

const samplePayroll = [
  { period: 'Oct 1–15, 2026', employees: '24', gross: '$86,420.00', status: 'Draft' },
  { period: 'Sep 16–30, 2026', employees: '23', gross: '$82,160.00', status: 'Processed' },
  { period: 'Sep 1–15, 2026', employees: '23', gross: '$81,940.00', status: 'Processed' },
];

type SectionId =
  | 'overview'
  | 'employees'
  | 'attendance'
  | 'leave'
  | 'compensation'
  | 'payroll'
  | 'bank-details'
  | 'self-service'
  | 'security'
  | 'manager-self-service'
  | 'hr-operations'
  | 'payroll-operations'
  | 'analytics'
  | 'engagement';

const capabilityPreviews: Partial<Record<SectionId, { intro: string; capabilities: { name: string; description: string }[] }>> = {
  security: {
    intro: 'Security and access-control coverage. This is a capability mockup, not a configuration or security-status screen.',
    capabilities: [
      { name: 'Role-Based Access Control (RBAC)', description: 'Role and permission assignment is represented by the workspace role configuration.' },
      { name: 'Single Sign-On (SSO) & Multi-Factor Authentication (MFA)', description: 'Identity-provider and MFA setup are not connected to this preview.' },
      { name: 'Audit logging & data encryption', description: 'Audit events and encryption controls are not displayed or verified here.' },
    ],
  },
  'self-service': {
    intro: 'Employee self-service scenarios. Actions and personal records below are illustrative only.',
    capabilities: [
      { name: 'Profile & contact information management', description: 'View and update personal contact details.' },
      { name: 'Time, attendance & clock-in/out', description: 'Review time entries, clock in/out, and submit corrections.' },
      { name: 'Leave & PTO requests and balance tracking', description: 'Submit requests, view approval status, and track balances.' },
      { name: 'Paystub & tax document retrieval', description: 'Retrieve pay statements and tax documents.' },
      { name: 'Benefits enrollment & overview', description: 'Review plan options, current elections, and enrollment windows.' },
      { name: 'Performance reviews & goal management', description: 'Review feedback, set goals, and track progress.' },
    ],
  },
  'manager-self-service': {
    intro: 'Manager workflows for direct reports. Team records are fictional and manager actions are disabled.',
    capabilities: [
      { name: 'Team attendance & timesheet approvals', description: 'Review team timecards, exceptions, and approval queues.' },
      { name: 'Leave request approvals', description: 'Review requests, staffing impacts, and approval decisions.' },
      { name: 'Performance evaluation & feedback submission', description: 'Prepare evaluations, add feedback, and track review completion.' },
      { name: 'Direct report directory & team insights', description: 'Review reporting lines, team roster, and high-level team indicators.' },
    ],
  },
  'hr-operations': {
    intro: 'HR administration and employee-lifecycle operations. Workflow examples are not connected to live records.',
    capabilities: [
      { name: 'Centralized employee directory (HRIS)', description: 'Maintain employee profiles, employment status, and job history.' },
      { name: 'Org chart & department hierarchy visualizer', description: 'Explore reporting lines, departments, and organizational structure.' },
      { name: 'Leave accrual & policy configuration', description: 'Configure leave types, eligibility, accrual schedules, and policy rules.' },
      { name: 'Recruitment & applicant tracking system (ATS)', description: 'Track requisitions, applicants, interview stages, and hiring decisions.' },
      { name: 'Digital onboarding & document management', description: 'Coordinate onboarding checklists, forms, and employee documents.' },
      { name: 'Internal HR ticketing & helpdesk', description: 'Route employee questions, cases, and service requests.' },
    ],
  },
  'payroll-operations': {
    intro: 'Payroll and compensation operations. No payroll, expense, or tax system is connected to this preview.',
    capabilities: [
      { name: 'Salary structure & allowance setup', description: 'Represent pay grades, salary components, and allowances.' },
      { name: 'Attendance & leave data sync', description: 'Show the planned handoff of approved time and leave into payroll.' },
      { name: 'Reimbursement & expense claim processing', description: 'Review employee claims, receipts, and reimbursement status.' },
      { name: 'Tax & compliance export generation', description: 'Prepare jurisdiction-specific reports and compliance exports.' },
    ],
  },
  analytics: {
    intro: 'Executive people analytics. All measures are illustrative; no employee analytics are calculated here.',
    capabilities: [
      { name: 'Headcount & attrition dashboards', description: 'Track workforce size, hiring, departures, and retention trends.' },
      { name: 'Attendance & absence metrics', description: 'Review attendance patterns, absence rates, and leave trends.' },
      { name: 'Payroll & compensation analytics', description: 'Summarize compensation costs and payroll trends.' },
      { name: 'Diversity & demographics tracking', description: 'Provide aggregate workforce demographics with appropriate privacy controls.' },
    ],
  },
  engagement: {
    intro: 'Employee communications and engagement. These examples are not published or sent.',
    capabilities: [
      { name: 'Company announcements & newsfeed', description: 'Share company updates and team announcements.' },
      { name: 'Policy repository & knowledge base', description: 'Search HR policies, guidance, and employee resources.' },
      { name: 'Birthdays, work anniversaries & recognition', description: 'Highlight milestones and peer recognition.' },
      { name: 'Automated notifications & reminders', description: 'Notify employees and managers about tasks, approvals, and deadlines.' },
    ],
  },
};

export function RolePortalHrPreview({ permissionCodes }: RolePortalHrPreviewProps) {
  const permissions = new Set(permissionCodes);
  const canViewEmployees = permissions.has('hr.employees.view') || permissions.has('hr.employees.manage');
  const canManageEmployees = permissions.has('hr.employees.manage');
  const canViewAttendance = permissions.has('hr.attendance.view') || permissions.has('hr.attendance.manage');
  const canManageAttendance = permissions.has('hr.attendance.manage');
  const canViewOwnAttendance = permissions.has('hr.attendance.self_view');
  const canViewLeave = permissions.has('hr.leave.view') || permissions.has('hr.leave.manage');
  const canManageLeave = permissions.has('hr.leave.manage');
  const canViewOwnLeave = permissions.has('hr.leave.self_view');
  const canRequestOwnLeave = permissions.has('hr.leave.self_manage');
  const canViewSalary = permissions.has('hr.salary.view') || permissions.has('hr.salary.manage');
  const canManageSalary = permissions.has('hr.salary.manage');
  const canViewPayroll = permissions.has('hr.payroll.view') || permissions.has('hr.payroll.manage')
    || permissions.has('payroll.view') || permissions.has('payroll.manage');
  const canManagePayroll = permissions.has('hr.payroll.manage') || permissions.has('payroll.manage');
  const canViewBankDetails = permissions.has('hr.bank_details.view') || permissions.has('hr.bank_details.manage');
  const canManageBankDetails = permissions.has('hr.bank_details.manage');
  const canViewSecurity = permissions.has('roles.manage') || permissions.has('security.audit');
  const canViewManagerTools = canManageEmployees || canManageAttendance || canManageLeave;
  const canViewHrOperations = canViewEmployees;
  const canViewPayrollOperations = canViewSalary || canViewPayroll
    || permissions.has('expenses.view') || permissions.has('expenses.manage');
  const canViewAnalytics = permissions.has('reports.view') || canViewEmployees
    || canViewAttendance || canViewLeave || canViewSalary || canViewPayroll;
  const canViewEngagement = canViewEmployees || canViewOwnAttendance
    || canViewOwnLeave || canRequestOwnLeave;
  const hasAnyHrAccess = canViewEmployees || canViewAttendance || canViewOwnAttendance
    || canViewLeave || canViewOwnLeave || canRequestOwnLeave || canViewSalary
    || canViewPayroll || canViewBankDetails || canViewSecurity;

  const sections: { id: SectionId; label: string; icon: typeof LayoutDashboard; available: boolean; count?: string }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard, available: hasAnyHrAccess },
    { id: 'employees', label: 'Employee directory', icon: Users, available: canViewEmployees, count: '24' },
    { id: 'attendance', label: 'Attendance & time', icon: Clock3, available: canViewAttendance || canViewOwnAttendance },
    { id: 'leave', label: 'Leave management', icon: CalendarDays, available: canViewLeave || canViewOwnLeave || canRequestOwnLeave, count: canManageLeave ? '3' : undefined },
    { id: 'compensation', label: 'Compensation', icon: Wallet, available: canViewSalary },
    { id: 'payroll', label: 'Payroll', icon: Banknote, available: canViewPayroll },
    { id: 'bank-details', label: 'Bank details', icon: ShieldCheck, available: canViewBankDetails },
    { id: 'self-service', label: 'My HR', icon: CalendarCheck, available: canViewOwnAttendance || canViewOwnLeave || canRequestOwnLeave },
    { id: 'security', label: 'Security & access', icon: Fingerprint, available: canViewSecurity },
    { id: 'manager-self-service', label: 'Manager self-service', icon: BriefcaseBusiness, available: canViewManagerTools },
    { id: 'hr-operations', label: 'HR administration', icon: Network, available: canViewHrOperations },
    { id: 'payroll-operations', label: 'Payroll operations', icon: Banknote, available: canViewPayrollOperations },
    { id: 'analytics', label: 'People analytics', icon: ChartNoAxesCombined, available: canViewAnalytics },
    { id: 'engagement', label: 'Communication & engagement', icon: BellRing, available: canViewEngagement },
  ];
  const availableSections = sections.filter((section) => section.available);
  const navigationGroups = [
    { label: 'Workspace', ids: ['overview'] as SectionId[] },
    { label: 'Employee & manager self-service', ids: ['self-service', 'manager-self-service'] as SectionId[] },
    { label: 'HR administration', ids: ['employees', 'attendance', 'leave', 'hr-operations'] as SectionId[] },
    { label: 'Payroll & reporting', ids: ['compensation', 'payroll', 'bank-details', 'payroll-operations', 'analytics'] as SectionId[] },
    { label: 'Security & engagement', ids: ['security', 'engagement'] as SectionId[] },
  ].map((group) => ({
    label: group.label,
    sections: group.ids
      .map((id) => availableSections.find((section) => section.id === id))
      .filter((section): section is (typeof sections)[number] => section !== undefined),
  })).filter((group) => group.sections.length > 0);
  const [activeSection, setActiveSection] = useState<SectionId>('overview');
  const activeItem = availableSections.find((section) => section.id === activeSection) ?? availableSections[0];
  const displaySection = activeItem?.id ?? 'overview';

  const sectionTitle: Record<SectionId, string> = {
    overview: 'HR overview',
    employees: 'Employee directory',
    attendance: 'Attendance & time',
    leave: 'Leave management',
    compensation: 'Compensation',
    payroll: 'Payroll',
    'bank-details': 'Protected bank details',
    'self-service': 'My HR self-service',
    security: 'Core security & access control',
    'manager-self-service': 'Manager self-service',
    'hr-operations': 'HR administration & operations',
    'payroll-operations': 'Payroll & compensation operations',
    analytics: 'Analytics & executive reporting',
    engagement: 'Communication & engagement',
  };

  function sampleTable(headers: string[], rows: string[][]) {
    return (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[620px] text-left text-sm">
          <thead className="bg-[#101a2b] text-[10px] uppercase tracking-wider text-[#86948a]">
            <tr>{headers.map((header) => <th key={header} className="px-4 py-3 font-medium">{header}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={`${row[0]}-${index}`} className="border-t border-[#222a3d] text-[#cbd5e1]">
                {row.map((cell, cellIndex) => <td key={`${cell}-${cellIndex}`} className="px-4 py-3">{cell}</td>)}
                {row.length < headers.length && <td className="px-4 py-3"><button type="button" disabled className="rounded-md border border-[#334155] px-2 py-1 text-[10px] text-[#86948a] opacity-60">Action disabled</button></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  function renderCapabilityPanel(sectionId: SectionId) {
    const preview = capabilityPreviews[sectionId];
    if (!preview) return null;

    return (
      <section className="space-y-4">
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-amber-200">
          {preview.intro}
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          {preview.capabilities.map((capability) => (
            <article key={capability.name} className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4">
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-sm font-semibold text-white">{capability.name}</h3>
                <span className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/5 px-2 py-1 text-[9px] font-mono uppercase text-amber-200">
                  Mock preview
                </span>
              </div>
              <p className="mt-2 text-xs leading-5 text-[#aeb8c8]">{capability.description}</p>
              <button type="button" disabled className="mt-4 rounded-lg border border-[#334155] px-3 py-2 text-[10px] font-semibold text-[#86948a] opacity-60">
                Not connected
              </button>
            </article>
          ))}
        </div>
      </section>
    );
  }

  function renderSection() {
    switch (displaySection) {
      case 'employees':
        return canViewEmployees ? (
          <section className="overflow-hidden rounded-2xl border border-[#222a3d] bg-[#0d1728]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222a3d] p-4">
              <div><h3 className="font-semibold text-white">People directory</h3><p className="mt-1 text-xs text-[#86948a]">Sample employee profiles and employment details.</p></div>
              <button type="button" disabled className="rounded-lg bg-[#4edea3]/20 px-3 py-2 text-xs font-semibold text-[#4edea3] opacity-60">{canManageEmployees ? 'Add employee (disabled)' : 'View only'}</button>
            </div>
            {sampleTable(['Employee', 'Role', 'Department', 'Start date', 'Status', 'Access'], sampleEmployees.map((employee) => [employee.name, employee.title, employee.department, employee.startDate, employee.status, canManageEmployees ? 'Edit disabled' : 'View only']))}
          </section>
        ) : null;
      case 'attendance':
        return (canViewAttendance || canViewOwnAttendance) ? (
          <section className="overflow-hidden rounded-2xl border border-[#222a3d] bg-[#0d1728]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222a3d] p-4">
              <div><h3 className="font-semibold text-white">{canViewAttendance ? 'Team attendance' : 'My attendance'}</h3><p className="mt-1 text-xs text-[#86948a]">Sample time records for the current pay period.</p></div>
              {canManageAttendance && <button type="button" disabled className="rounded-lg border border-[#334155] px-3 py-2 text-xs text-[#cbd5e1] opacity-60">Add correction (disabled)</button>}
            </div>
            {sampleTable(['Employee', 'Department', 'Clock in', 'Clock out', 'Status', 'Action'], sampleAttendance.filter((row) => canViewAttendance || row.name === 'Jordan Patel').map((row) => [row.name, row.department, row.clockIn, row.clockOut, row.status, canManageAttendance ? 'Manage disabled' : 'View only']))}
          </section>
        ) : null;
      case 'leave':
        return (canViewLeave || canViewOwnLeave || canRequestOwnLeave) ? (
          <section className="overflow-hidden rounded-2xl border border-[#222a3d] bg-[#0d1728]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222a3d] p-4">
              <div><h3 className="font-semibold text-white">{canViewLeave ? 'Leave requests' : 'My leave requests'}</h3><p className="mt-1 text-xs text-[#86948a]">Sample leave activity. Employees can only see their own requests.</p></div>
              {(canManageLeave || canRequestOwnLeave) && <button type="button" disabled className="rounded-lg bg-[#4edea3]/20 px-3 py-2 text-xs font-semibold text-[#4edea3] opacity-60">{canManageLeave ? 'Review requests (disabled)' : 'Request leave (disabled)'}</button>}
            </div>
            {sampleTable(['Employee', 'Type', 'Dates', 'Duration', 'Status', 'Action'], sampleLeave.filter((row) => canViewLeave || row.name === 'Jordan Patel').map((row) => [row.name, row.type, row.dates, row.days, row.status, canManageLeave ? 'Review disabled' : 'View only']))}
          </section>
        ) : null;
      case 'compensation':
        return canViewSalary ? (
          <section className="space-y-4">
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-amber-200">Compensation is sensitive. Values below are fictional samples, not actual salary records.</div>
            <section className="overflow-hidden rounded-2xl border border-[#222a3d] bg-[#0d1728]">
              <div className="flex items-center justify-between border-b border-[#222a3d] p-4"><div><h3 className="font-semibold text-white">Compensation overview</h3><p className="mt-1 text-xs text-[#86948a]">Masked sample records.</p></div>{canManageSalary && <button type="button" disabled className="rounded-lg border border-[#334155] px-3 py-2 text-xs text-[#cbd5e1] opacity-60">Update compensation (disabled)</button>}</div>
              {sampleTable(['Employee', 'Department', 'Annual salary', 'Effective date', 'Access'], [['Avery Brooks', 'Operations', '$••,•••', 'Jan 01, 2026', canManageSalary ? 'Manage disabled' : 'View only'], ['Jordan Patel', 'Estimating', '$••,•••', 'Aug 04, 2025', canManageSalary ? 'Manage disabled' : 'View only']])}
            </section>
          </section>
        ) : null;
      case 'payroll':
        return canViewPayroll ? (
          <section className="overflow-hidden rounded-2xl border border-[#222a3d] bg-[#0d1728]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222a3d] p-4"><div><h3 className="font-semibold text-white">Payroll runs</h3><p className="mt-1 text-xs text-[#86948a]">Sample payroll schedules and processing status.</p></div>{canManagePayroll && <button type="button" disabled className="rounded-lg border border-[#334155] px-3 py-2 text-xs text-[#cbd5e1] opacity-60">Prepare payroll (disabled)</button>}</div>
            {sampleTable(['Pay period', 'Employees', 'Gross payroll', 'Status', 'Action'], samplePayroll.map((run) => [run.period, run.employees, run.gross, run.status, canManagePayroll ? 'Manage disabled' : 'View only']))}
          </section>
        ) : null;
      case 'bank-details':
        return canViewBankDetails ? (
          <section className="space-y-4">
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-amber-200">Protected financial information. This permission preview uses masked fictional data only; it does not provide or imply a live bank-details page or API.</div>
            <section className="overflow-hidden rounded-2xl border border-[#222a3d] bg-[#0d1728]">
              <div className="border-b border-[#222a3d] p-4"><h3 className="font-semibold text-white">Employee payment details</h3><p className="mt-1 text-xs text-[#86948a]">Only the access level is simulated.</p></div>
              {sampleTable(['Employee', 'Payment method', 'Account', 'Verification', 'Access'], [['Sample Employee A', 'Bank transfer', '•••• 1842', 'Verified sample', canManageBankDetails ? 'Manage disabled' : 'View only']])}
            </section>
          </section>
        ) : null;
      case 'self-service':
        return (canViewOwnAttendance || canViewOwnLeave || canRequestOwnLeave) ? (
          <div className="space-y-4">
            <section className="grid gap-4 lg:grid-cols-2">
              {canViewOwnAttendance && <article className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-5"><Clock3 className="mb-3 text-[#4edea3]" size={20} /><h3 className="font-semibold text-white">My attendance</h3><p className="mt-2 text-sm text-[#aeb8c8]">Present · 8:30 AM–5:00 PM</p><p className="mt-2 text-xs text-[#86948a]">Fictional preview for self-service permissions.</p></article>}
              {(canViewOwnLeave || canRequestOwnLeave) && <article className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-5"><CalendarDays className="mb-3 text-[#4edea3]" size={20} /><h3 className="font-semibold text-white">My leave</h3>{canViewOwnLeave ? <p className="mt-2 text-sm text-[#aeb8c8]">Annual leave · Oct 21–23 · Pending</p> : <p className="mt-2 text-sm text-[#aeb8c8]">You can submit a leave request, but cannot view existing requests.</p>}{canRequestOwnLeave && <button type="button" disabled className="mt-4 rounded-lg border border-[#334155] px-3 py-2 text-xs text-[#cbd5e1] opacity-60">Request leave (disabled)</button>}</article>}
            </section>
            {renderCapabilityPanel('self-service')}
          </div>
        ) : null;
      case 'security':
      case 'manager-self-service':
      case 'hr-operations':
      case 'payroll-operations':
      case 'analytics':
      case 'engagement':
        return renderCapabilityPanel(displaySection);
      default:
        return renderOverview();
    }
  }

  function renderOverview() {
    const metrics = [
      canViewEmployees ? ['24', 'Active employees', 'Across 5 departments'] : null,
      canViewAttendance || canViewOwnAttendance ? ['21', 'Present today', canViewAttendance ? 'Team attendance sample' : 'Your attendance sample'] : null,
      canViewLeave || canViewOwnLeave || canRequestOwnLeave ? ['3', 'Leave requests', canManageLeave ? 'Awaiting review' : 'Sample activity'] : null,
      canViewPayroll ? ['$86k', 'Current payroll', canManagePayroll ? 'Draft run' : 'Sample total'] : null,
    ].filter((metric): metric is string[] => metric !== null);
    const activity = [
      canViewEmployees ? ['People', 'Employee directory is available', '4 sample profiles'] : null,
      canViewAttendance || canViewOwnAttendance ? ['Attendance', canManageAttendance ? 'Review team time records' : 'Attendance view enabled', canViewAttendance ? 'Team access' : 'Self access'] : null,
      canViewLeave || canViewOwnLeave || canRequestOwnLeave ? ['Leave', canManageLeave ? 'Review pending leave requests' : canRequestOwnLeave ? 'Leave requests enabled' : 'Own leave view enabled', canManageLeave ? '3 sample requests' : 'Self service'] : null,
      canViewSalary ? ['Compensation', 'Sensitive compensation area enabled', canManageSalary ? 'Manage access' : 'View access'] : null,
      canViewPayroll ? ['Payroll', 'Payroll workspace enabled', canManagePayroll ? 'Manage access' : 'View access'] : null,
      canViewBankDetails ? ['Bank details', 'Protected payment details permission enabled', canManageBankDetails ? 'Manage access' : 'View access'] : null,
      canViewSecurity ? ['Security', 'RBAC, identity, and audit capability preview', 'Access controlled'] : null,
      canViewManagerTools ? ['Manager tools', 'Team approvals and performance workflows', 'Mock preview'] : null,
      canViewHrOperations ? ['HR operations', 'HRIS, org structure, recruitment, and service workflows', 'Mock preview'] : null,
      canViewPayrollOperations ? ['Payroll operations', 'Pay setup, reimbursements, and compliance workflows', 'Mock preview'] : null,
      canViewAnalytics ? ['People analytics', 'Headcount, absence, compensation, and demographics', 'Mock preview'] : null,
      canViewEngagement ? ['Engagement', 'Announcements, policies, milestones, and reminders', 'Mock preview'] : null,
    ].filter((item): item is string[] => item !== null);

    return (
      <div className="space-y-5">
        {metrics.length > 0 ? (
          <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {metrics.map(([value, label, note]) => (
              <article key={label} className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4">
                <p className="text-2xl font-semibold text-white">{value}</p><p className="mt-1 text-xs font-medium text-[#bbcabf]">{label}</p><p className="mt-2 text-[10px] font-mono text-[#4edea3]">{note}</p>
              </article>
            ))}
          </section>
        ) : (
          <section className="rounded-2xl border border-dashed border-[#334155] bg-[#0d1728] p-6 text-sm text-[#86948a]">
            This role has HR self-service permissions. Use the sidebar to review your own attendance or leave sample.
          </section>
        )}
        <section className="overflow-hidden rounded-2xl border border-[#222a3d] bg-[#0d1728]">
          <div className="border-b border-[#222a3d] p-4"><h3 className="font-semibold text-white">HR workspace</h3><p className="mt-1 text-xs text-[#86948a]">Areas available to this role based on assigned permissions.</p></div>
          {activity.length ? (
            <div className="divide-y divide-[#222a3d]">
              {activity.map(([label, description, access]) => {
                const target = availableSections.find((section) => (
                  (label === 'People' && section.id === 'employees')
                  || (label === 'Attendance' && section.id === 'attendance')
                  || (label === 'Leave' && section.id === 'leave')
                  || (label === 'Compensation' && section.id === 'compensation')
                  || (label === 'Payroll' && section.id === 'payroll')
                  || (label === 'Bank details' && section.id === 'bank-details')
                  || (label === 'Security' && section.id === 'security')
                  || (label === 'Manager tools' && section.id === 'manager-self-service')
                  || (label === 'HR operations' && section.id === 'hr-operations')
                  || (label === 'Payroll operations' && section.id === 'payroll-operations')
                  || (label === 'People analytics' && section.id === 'analytics')
                  || (label === 'Engagement' && section.id === 'engagement')
                ));
                return (
                  <button key={label} type="button" onClick={() => target && setActiveSection(target.id)} className="flex w-full items-center justify-between gap-3 p-4 text-left hover:bg-[#111c2f]">
                    <span><span className="block text-sm font-medium text-white">{label}</span><span className="mt-1 block text-xs text-[#86948a]">{description}</span></span>
                    <span className="flex shrink-0 items-center gap-2 text-[10px] text-[#4edea3]">{access}<ChevronRight size={14} /></span>
                  </button>
                );
              })}
            </div>
          ) : <p className="p-4 text-sm text-[#86948a]">No HR areas are enabled for this role.</p>}
        </section>
        <section className="rounded-2xl border border-[#222a3d] bg-[#0d1728] p-4">
          <div className="flex items-start gap-3"><FileText className="mt-0.5 text-[#4edea3]" size={18} /><div><h3 className="text-sm font-semibold text-white">People operations</h3><p className="mt-1 text-xs text-[#86948a]">A role-based view of employee lifecycle, time, leave, compensation, payroll, and protected payment details. Only areas granted by the selected role are shown.</p></div></div>
        </section>
      </div>
    );
  }

  if (!hasAnyHrAccess) {
    return (
      <section className="rounded-2xl border border-dashed border-[#334155] bg-[#0d1728] p-6 text-sm text-[#86948a]">
        This role has no supported HR portal permissions. Add an HR or employee self-service permission to preview the HR portal.
      </section>
    );
  }

  return (
    <section className="overflow-hidden rounded-xl border border-[#222a3d] bg-[#080d18] text-[#dae2fd]">
      <div className="flex min-h-[680px]">
        <aside className="hidden w-64 shrink-0 border-r border-[#222a3d] bg-[#0b1326] lg:flex lg:flex-col">
          <div className="border-b border-[#222a3d] p-5">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#4edea3]/10 text-[#4edea3]"><ShieldCheck className="h-5 w-5" /></div>
              <div><p className="text-sm font-bold text-white">HR workspace</p><p className="text-[10px] uppercase tracking-widest text-[#4edea3]">Refay Management LLC</p></div>
            </div>
          </div>
          <div className="border-b border-[#222a3d] p-4"><p className="text-[10px] uppercase tracking-widest text-[#86948a]">Previewing role</p><p className="mt-1 text-sm font-semibold text-white">Selected workspace role</p><p className="text-[11px] text-[#86948a]">Permission-scoped preview</p></div>
          <nav className="flex-1 space-y-1 overflow-y-auto p-3" aria-label="HR portal preview navigation">
            {navigationGroups.map((group) => (
              <div key={group.label} className="mb-3">
                <p className="px-3 pb-2 pt-2 text-[10px] font-semibold uppercase tracking-widest text-[#667085]">{group.label}</p>
                {group.sections.map(({ id, label, icon: Icon, count }) => (
                  <button key={id} type="button" onClick={() => setActiveSection(id)} aria-current={displaySection === id ? 'page' : undefined} className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-xs transition ${displaySection === id ? 'bg-[#4edea3]/10 text-white ring-1 ring-[#4edea3]/20' : 'text-[#aeb8c8] hover:bg-[#131b2e] hover:text-white'}`}>
                    <span className="flex items-center gap-3"><Icon className={`h-4 w-4 ${displaySection === id ? 'text-[#4edea3]' : 'text-[#718096]'}`} />{label}</span>
                    {count && <span className="rounded bg-[#202b42] px-1.5 py-0.5 font-mono text-[9px] text-[#bbcabf]">{count}</span>}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="m-3 rounded-xl border border-[#222a3d] bg-[#0d1728] p-3"><p className="text-[10px] text-[#86948a]">Portal mode</p><p className="mt-1 text-xs font-semibold text-[#4edea3]">Read-only · sample data</p></div>
        </aside>
        <main className="min-w-0 flex-1 p-4 md:p-7">
          <div className="mx-auto max-w-[1400px] space-y-6">
            <header className="flex flex-col gap-4 border-b border-[#222a3d] pb-5 lg:flex-row lg:items-end lg:justify-between">
              <div><p className="text-[10px] font-mono uppercase tracking-[0.24em] text-[#4edea3]">People operations / role preview</p><h2 className="mt-2 text-2xl font-semibold tracking-tight text-white">{sectionTitle[displaySection]}</h2><p className="mt-1 text-sm text-[#86948a]">A permission-scoped view of the HR workspace and employee lifecycle.</p></div>
              <div className="flex items-center gap-2 rounded-xl border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-200"><span className="h-2 w-2 rounded-full bg-amber-300" />Sample data · Actions disabled</div>
            </header>
            <div className="flex gap-2 overflow-x-auto pb-1 lg:hidden" aria-label="HR portal preview navigation">
              {availableSections.map(({ id, label }) => <button key={id} type="button" onClick={() => setActiveSection(id)} aria-current={displaySection === id ? 'page' : undefined} className={`whitespace-nowrap rounded-lg px-3 py-2 text-[10px] ${displaySection === id ? 'bg-[#4edea3] font-bold text-[#07101f]' : 'border border-[#2b3851] text-[#bbcabf]'}`}>{label}</button>)}
            </div>
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-200">
              Simulator only: all records and capability panels are fictional mockups, not proof that listed features are implemented or connected. No HR or finance API is called; actions are disabled.
            </div>
            {displaySection === 'overview' ? renderOverview() : renderSection()}
            <footer className="border-t border-[#222a3d] pt-4 text-[10px] text-[#718096]">
              Preview sections: {availableSections.length} enabled · Assigned permissions control which areas are visible. This mock preview does not test backend authorization.
            </footer>
          </div>
        </main>
      </div>
    </section>
  );
}
