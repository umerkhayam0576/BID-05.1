import React, { useState } from 'react';
import { CompanyEntity } from '../../types/wealth';
import { suggestionsFor } from '../../data/starterSuggestions';

type IndustryType =
  | 'services'
  | 'construction_management'
  | 'agriculture'
  | 'logistics'
  | 'manufacturing'
  | 'other';

type LegalStructure =
  | 'llc'
  | 'corporation'
  | 'partnership'
  | 'sole_proprietorship'
  | 'other';

const COUNTRIES = [
  { name: 'United States', currency: 'USD', taxIdLabel: 'Employer Identification Number (EIN)' },
  { name: 'Pakistan', currency: 'PKR', taxIdLabel: 'National Tax Number (NTN)' },
  { name: 'Canada', currency: 'CAD', taxIdLabel: 'Business Number (BN)' },
  { name: 'United Kingdom', currency: 'GBP', taxIdLabel: 'Company Tax Reference (UTR)' },
  { name: 'United Arab Emirates', currency: 'AED', taxIdLabel: 'Tax Registration Number (TRN)' },
  { name: 'Saudi Arabia', currency: 'SAR', taxIdLabel: 'Tax Identification Number (TIN)' },
  { name: 'Qatar', currency: 'QAR', taxIdLabel: 'Tax Identification Number (TIN)' },
  { name: 'Kuwait', currency: 'KWD', taxIdLabel: 'Tax Registration Number' },
  { name: 'Australia', currency: 'AUD', taxIdLabel: 'Australian Business Number (ABN)' },
  { name: 'India', currency: 'INR', taxIdLabel: 'PAN / Tax Identification Number' },
  { name: 'Germany', currency: 'EUR', taxIdLabel: 'Tax Identification Number' },
  { name: 'France', currency: 'EUR', taxIdLabel: 'SIREN / Tax Identification Number' },
];

type CreatedEntity = { workspaceId: string; name: string; currency: string; industryType: IndustryType };

interface AddCompanyModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAddCompany: (company: CompanyEntity) => void;
}

export const AddCompanyModal: React.FC<AddCompanyModalProps> = ({
  isOpen,
  onClose,
  onAddCompany,
}) => {
  const [name, setName] = useState('');
  const [industryType, setIndustryType] = useState<IndustryType>('services');
  const [industryLabel, setIndustryLabel] = useState('');
  const [legalStructure, setLegalStructure] = useState<LegalStructure>('llc');
  const [country, setCountry] = useState('United States');
  const [taxId, setTaxId] = useState('');
  const [legalOwnership, setLegalOwnership] = useState<number>(100);
  const [profitShare, setProfitShare] = useState<number>(0);
  const [icon, setIcon] = useState('corporate_fare');
  const [color, setColor] = useState<'primary' | 'secondary' | 'tertiary'>('primary');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [createdEntity, setCreatedEntity] = useState<CreatedEntity | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'member' | 'admin'>('member');
  const [inviteOwnership, setInviteOwnership] = useState(0);
  const [inviteProfitShare, setInviteProfitShare] = useState(0);
  const [isSendingInvite, setIsSendingInvite] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [inviteLinkCopied, setInviteLinkCopied] = useState(false);
  const [deptName, setDeptName] = useState('');
  const [serviceName, setServiceName] = useState('');
  const [servicePrice, setServicePrice] = useState('');
  const [addedDepartments, setAddedDepartments] = useState<string[]>([]);
  const [addedServices, setAddedServices] = useState<string[]>([]);
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || isSaving) return;
    if (
      !Number.isFinite(legalOwnership)
      || legalOwnership < 0
      || legalOwnership > 100
      || !Number.isFinite(profitShare)
      || profitShare < 0
      || profitShare > 100
    ) {
      setSaveError('Ownership and profit share must each be between 0 and 100%.');
      return;
    }
    setIsSaving(true);
    setSaveError(null);

    const id = name.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-');
    const ownershipTypeByStructure: Record<LegalStructure, string> = {
      llc: 'Limited Liability Company (LLC)',
      corporation: 'Corporation',
      partnership: 'Partnership',
      sole_proprietorship: 'Sole Proprietorship',
      other: 'Other',
    };

    const newCompany: CompanyEntity = {
      id,
      name: name.trim(),
      industry: industryLabel.trim() || {
        services: 'Services',
        construction_management: 'Construction Management',
        agriculture: 'Agriculture',
        logistics: 'Logistics',
        manufacturing: 'Manufacturing',
        other: 'Other',
      }[industryType],
      role: 'Owner',
      roleType: 'full-signatory',
      roleBadge: `${legalOwnership}% • Owner`,
      statusBadge: 'Active • Real-time Sync',
      legalOwnershipPercent: Number(legalOwnership),
      ownershipType: ownershipTypeByStructure[legalStructure],
      profitSharePercent: Number(profitShare),
      profitTierDescription: 'Pro-rata',
      companyNetProfit: 0,
      attributedProfit: 0,
      distributionsReceived: 0,
      distributionsPending: 0,
      contributedCapital: 0,
      enterpriseValuation: 0,
      equityPositionValue: 0,
      icon,
      color,
      capTable: [
        {
          name: 'You',
          role: 'Owner',
          percentage: Number(legalOwnership),
          initialInvestment: 0,
          votingRights: true,
        },
      ],
      notes: 'Connected via ExactLedger multi-entity corporate books connector.',
    };

    try {
      const response = await fetch('/api/entities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          name: newCompany.name,
          legalStructure,
          industryType,
          industryLabel: industryLabel.trim() || undefined,
          country,
          taxId: taxId.trim() || undefined,
          ownershipPercent: String(newCompany.legalOwnershipPercent),
          profitSharePercent: String(newCompany.profitSharePercent),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.entity?.id) {
        throw new Error(payload.error || 'Unable to create company workspace');
      }

      const workspaceId = String(payload.entity.id);
      const entityName = String(payload.entity.name || newCompany.name);
      onAddCompany({
        ...newCompany,
        id: `workspace-${workspaceId}`,
        workspaceId,
      });
      setCreatedEntity({ workspaceId, name: entityName, currency: String(payload.entity.currency || COUNTRIES.find((c) => c.name === country)?.currency || 'USD'), industryType });
      setInviteError(null);
      setName('');
      setIndustryType('services');
      setIndustryLabel('');
      setLegalStructure('llc');
      setCountry('United States');
      setTaxId('');
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Unable to create company workspace');
    } finally {
      setIsSaving(false);
    }
  };

  const closeModal = () => {
    if (isSaving || isSendingInvite) return;
    setCreatedEntity(null);
    setAddedDepartments([]);
    setAddedServices([]);
    setDeptName('');
    setServiceName('');
    setServicePrice('');
    setSetupError(null);
    setInviteEmail('');
    setInviteLink(null);
    setInviteError(null);
    setSaveError(null);
    onClose();
  };

  const createPartnerInvitation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createdEntity || isSendingInvite) return;
    setIsSendingInvite(true);
    setInviteError(null);

    try {
      const response = await fetch(`/api/entities/${encodeURIComponent(createdEntity.workspaceId)}/invitations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          email: inviteEmail.trim(),
          role: inviteRole,
          ownershipPercent: Number(inviteOwnership),
          profitSharePercent: Number(inviteProfitShare),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      const token = payload.invitation?.token;
      if (!response.ok || typeof token !== 'string' || !token) {
        throw new Error(payload.error || 'Unable to create partner invitation');
      }
      setInviteLink(`${window.location.origin}/?invite=${encodeURIComponent(token)}`);
    } catch (error) {
      setInviteError(error instanceof Error ? error.message : 'Unable to create partner invitation');
    } finally {
      setIsSendingInvite(false);
    }
  };

  const postJson = async (url: string, body: Record<string, unknown>) => {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify(body) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'That did not work');
    return payload;
  };

  const addDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = deptName.trim();
    if (!createdEntity || !value || setupBusy) return;
    setSetupBusy(true);
    setSetupError(null);
    try {
      await postJson('/api/workspace/departments', { workspaceId: createdEntity.workspaceId, name: value });
      setAddedDepartments((list) => [...list, value]);
      setDeptName('');
    } catch (error) {
      setSetupError(error instanceof Error ? error.message : 'Unable to add the department');
    } finally {
      setSetupBusy(false);
    }
  };

  const addService = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = serviceName.trim();
    if (!createdEntity || !value || setupBusy) return;
    setSetupBusy(true);
    setSetupError(null);
    try {
      await postJson('/api/services', {
        workspaceId: createdEntity.workspaceId, name: value, pricingUnit: 'fixed',
        ...(servicePrice.trim() ? { defaultPrice: servicePrice.trim(), currency: createdEntity.currency } : {}),
      });
      setAddedServices((list) => [...list, value]);
      setServiceName('');
      setServicePrice('');
    } catch (error) {
      setSetupError(error instanceof Error ? error.message : 'Unable to add the service');
    } finally {
      setSetupBusy(false);
    }
  };

  const icons = [
    { label: 'Corporate', value: 'corporate_fare' },
    { label: 'Domain', value: 'domain' },
    { label: 'Construction', value: 'construction' },
    { label: 'Logistics', value: 'local_shipping' },
    { label: 'Biotech', value: 'biotech' },
    { label: 'Manufacturing', value: 'precision_manufacturing' },
    { label: 'Cloud / Tech', value: 'cloud' },
    { label: 'Rocket / Startup', value: 'rocket_launch' },
    { label: 'Retail / Store', value: 'storefront' },
  ];

  if (createdEntity) {
    return (
      <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4 overflow-y-auto">
        <div className="bg-[#131b2e] border border-[#2d3449] rounded-xl max-w-xl w-full shadow-2xl overflow-hidden my-8">
          <div className="px-6 py-4 bg-[#060e20] border-b border-[#222a3d]">
            <h2 className="font-bold text-base text-white">Company registered</h2>
            <p className="mt-1 text-sm text-[#a3a3a3]">{createdEntity.name} is connected to your workspace.</p>
          </div>
          <div className="p-6 space-y-5">
            <section aria-label="Set up your company" className="space-y-4">
              <div>
                <h3 className="text-sm font-bold text-white">Set up your company</h3>
                <p className="text-xs text-[#737373] mt-1">Nothing is preset: add the departments and services your company really has. The ideas below are only suggestions. You can add, change or archive all of this later in Settings.</p>
              </div>
              {setupError && <p role="alert" className="text-sm text-red-400">{setupError}</p>}
              <form onSubmit={addDepartment} className="space-y-2">
                <label htmlFor="setup-department" className="block text-[10px] font-bold uppercase tracking-wider text-[#737373]">Departments</label>
                <div className="flex gap-2">
                  <input id="setup-department" aria-label="Department name" value={deptName} onChange={(event) => setDeptName(event.target.value)} placeholder="Name a department" className="min-w-0 flex-1 bg-[#0b1326] border border-[#2d3449] rounded px-3 py-2 text-sm text-white" />
                  <button type="submit" disabled={setupBusy || !deptName.trim()} className="rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 text-sm font-semibold text-white">Add department</button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {suggestionsFor(createdEntity.industryType).departments.filter((d) => !addedDepartments.includes(d)).map((d) => (
                    <button key={d} type="button" onClick={() => setDeptName(d)} className="rounded-full border border-[#2d3449] px-2.5 py-1 text-[11px] text-[#bbcabf] hover:text-white">{d}</button>
                  ))}
                </div>
                {addedDepartments.length > 0 && <p className="text-xs text-emerald-300">Added: {addedDepartments.join(', ')}</p>}
              </form>
              <form onSubmit={addService} className="space-y-2">
                <label htmlFor="setup-service" className="block text-[10px] font-bold uppercase tracking-wider text-[#737373]">Services you offer</label>
                <div className="flex flex-wrap gap-2">
                  <input id="setup-service" aria-label="Service name" value={serviceName} onChange={(event) => setServiceName(event.target.value)} placeholder="Name a service" className="min-w-0 flex-1 bg-[#0b1326] border border-[#2d3449] rounded px-3 py-2 text-sm text-white" />
                  <input aria-label="Service default price" value={servicePrice} onChange={(event) => setServicePrice(event.target.value)} inputMode="decimal" placeholder={`Price (${createdEntity.currency}, optional)`} className="w-44 bg-[#0b1326] border border-[#2d3449] rounded px-3 py-2 text-sm text-white" />
                  <button type="submit" disabled={setupBusy || !serviceName.trim()} className="rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 text-sm font-semibold text-white">Add service</button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {suggestionsFor(createdEntity.industryType).services.filter((d) => !addedServices.includes(d)).map((d) => (
                    <button key={d} type="button" onClick={() => setServiceName(d)} className="rounded-full border border-[#2d3449] px-2.5 py-1 text-[11px] text-[#bbcabf] hover:text-white">{d}</button>
                  ))}
                </div>
                {addedServices.length > 0 && <p className="text-xs text-emerald-300">Added: {addedServices.join(', ')}</p>}
              </form>
            </section>
            <div className="border-t border-[#222a3d] pt-5">
              <h3 className="text-sm font-bold text-white">Invite a partner (optional)</h3>
              <p className="text-xs text-[#737373] mt-1">Create an invite link to give a partner access to this company.</p>
            </div>
            {!inviteLink ? (
              <form onSubmit={createPartnerInvitation} className="space-y-4">
                <div>
                  <label htmlFor="partner-email" className="block text-[10px] font-bold uppercase tracking-wider text-[#737373] mb-2">Partner email</label>
                  <input id="partner-email" type="email" required value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} placeholder="partner@company.com" className="w-full bg-[#0b1326] border border-[#2d3449] rounded px-3 py-2 text-sm text-white outline-none focus:border-emerald-500" />
                </div>
                <div>
                  <label htmlFor="partner-role" className="block text-[10px] font-bold uppercase tracking-wider text-[#737373] mb-2">Access level</label>
                  <select id="partner-role" value={inviteRole} onChange={(event) => setInviteRole(event.target.value as 'member' | 'admin')} className="w-full bg-[#0b1326] border border-[#2d3449] rounded px-3 py-2 text-sm text-white outline-none focus:border-emerald-500">
                    <option value="member">Member — standard employee access</option>
                    <option value="admin">Admin — full company administration</option>
                  </select>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="partner-ownership" className="block text-[10px] font-bold uppercase tracking-wider text-[#737373] mb-2">Ownership percentage</label>
                    <input id="partner-ownership" type="number" min="0" max="100" step="0.01" value={inviteOwnership} onChange={(event) => setInviteOwnership(Number(event.target.value))} className="w-full bg-[#0b1326] border border-[#2d3449] rounded px-3 py-2 text-sm text-white outline-none focus:border-emerald-500" />
                  </div>
                  <div>
                    <label htmlFor="partner-profit-share" className="block text-[10px] font-bold uppercase tracking-wider text-[#737373] mb-2">Profit-share percentage</label>
                    <input id="partner-profit-share" type="number" min="0" max="100" step="0.01" value={inviteProfitShare} onChange={(event) => setInviteProfitShare(Number(event.target.value))} className="w-full bg-[#0b1326] border border-[#2d3449] rounded px-3 py-2 text-sm text-white outline-none focus:border-emerald-500" />
                  </div>
                </div>
                {inviteError && <p role="alert" className="text-sm text-red-400">{inviteError}</p>}
                <button type="submit" disabled={isSendingInvite} className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-bold py-3 rounded-lg">
                  {isSendingInvite ? 'Creating invitation...' : 'Create partner invitation'}
                </button>
              </form>
            ) : (
              <div className="space-y-4">
                <p className="text-sm text-emerald-300">Invitation link created for {inviteEmail}. Share it with them to join.</p>
                <div className="flex gap-2">
                  <input aria-label="Partner invitation link" readOnly value={inviteLink} className="min-w-0 flex-1 bg-[#0b1326] border border-[#2d3449] rounded px-3 py-2 text-xs text-white" />
                  <button type="button" onClick={() => { void navigator.clipboard.writeText(inviteLink).then(() => setInviteLinkCopied(true)).catch(() => setInviteError('Could not copy the invitation link. Please copy it manually.')); }} className="px-4 rounded bg-[#222a3d] text-sm font-semibold text-white">
                    {inviteLinkCopied ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <a href={`mailto:${encodeURIComponent(inviteEmail)}?subject=${encodeURIComponent(`Invitation to join ${createdEntity.name}`)}&body=${encodeURIComponent(`You have been invited to join ${createdEntity.name}. Use this link to accept: ${inviteLink}`)}`} className="block text-center w-full bg-[#222a3d] text-white font-semibold py-3 rounded-lg">
                  Open email draft
                </a>
                <p className="text-xs text-[#737373]">The app creates the invite link but does not send email automatically.</p>
              </div>
            )}
            {inviteError && inviteLink && <p role="alert" className="text-sm text-red-400">{inviteError}</p>}
            <button type="button" onClick={closeModal} className="w-full bg-[#222a3d] text-white font-semibold py-3 rounded-lg">
              {inviteLink ? 'Done' : 'Skip for now'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-[#131b2e] border border-[#2d3449] rounded-xl max-w-2xl w-full shadow-2xl overflow-hidden my-8 animate-in fade-in zoom-in-95 duration-150">
        {saveError && <div role="alert" className="mx-6 mt-4 rounded-lg border border-red-400/30 bg-red-400/10 px-4 py-3 text-sm text-red-200">{saveError}</div>}

                {/* Modal Header */}
        <div className="px-6 py-4 bg-[#060e20] border-b border-[#222a3d] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-[#4edea3] text-xl">domain_add</span>
            <div>
              <h2 className="font-['Manrope'] font-bold text-base text-[#dae2fd]">
                Connect New Company Entity
              </h2>
              <p className="text-xs text-[#bbcabf]">
                Add another operating company to your consolidated portfolio with isolated GAAP books.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="text-[#bbcabf] hover:text-[#dae2fd] p-1 rounded hover:bg-[#171f33] transition-colors disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-lg">close</span>
          </button>
        </div>

        {/* Modal Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Company Name */}
            <div className="space-y-1">
              <label className="block font-mono text-xs font-semibold text-[#dae2fd]">
                Company Legal Name *
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Starlight AI Systems LLC"
                className="w-full bg-[#0b1326] border border-[#2d3449] focus:border-[#4edea3] rounded px-3 py-2 text-sm text-[#dae2fd] outline-none"
              />
            </div>

            {/* Industry */}
            <div className="space-y-1">
              <label className="block font-mono text-xs font-semibold text-[#dae2fd]">
                Industry / Sector
              </label>
              <select
                aria-label="Industry or sector"
                value={industryType}
                onChange={(e) => {
                  const nextIndustry = e.target.value as IndustryType;
                  setIndustryType(nextIndustry);
                  if (nextIndustry === 'construction_management') setIcon('construction');
                }}
                className="w-full bg-[#0b1326] border border-[#2d3449] focus:border-[#4edea3] rounded px-3 py-2 text-sm text-[#dae2fd] outline-none"
              >
                <option value="services">Services</option>
                <option value="construction_management">Construction Management</option>
                <option value="agriculture">Agriculture</option>
                <option value="logistics">Logistics</option>
                <option value="manufacturing">Manufacturing</option>
                <option value="other">Other</option>
              </select>
              <input
                aria-label="What the company does"
                value={industryLabel}
                onChange={(e) => setIndustryLabel(e.target.value)}
                maxLength={80}
                required={industryType === 'other'}
                placeholder={industryType === 'other' ? 'Describe the business (required), e.g. Boat building' : 'In your own words (optional), e.g. Residential estimating'}
                className="mt-2 w-full bg-[#0b1326] border border-[#2d3449] focus:border-[#4edea3] rounded px-3 py-2 text-sm text-[#dae2fd] outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="block font-mono text-xs font-semibold text-[#dae2fd]">
                Legal Structure
              </label>
              <select
                value={legalStructure}
                onChange={(e) => setLegalStructure(e.target.value as LegalStructure)}
                className="w-full bg-[#0b1326] border border-[#2d3449] focus:border-[#4edea3] rounded px-3 py-2 text-sm text-[#dae2fd] outline-none"
              >
                <option value="llc">Limited Liability Company (LLC)</option>
                <option value="corporation">Corporation</option>
                <option value="partnership">Partnership</option>
                <option value="sole_proprietorship">Sole Proprietorship</option>
                <option value="other">Other</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="block font-mono text-xs font-semibold text-[#dae2fd]">
                Country of registration
              </label>
              <select
                value={country}
                onChange={(e) => { setCountry(e.target.value); setTaxId(''); }}
                required
                className="w-full bg-[#0b1326] border border-[#2d3449] focus:border-[#4edea3] rounded px-3 py-2 text-sm text-[#dae2fd] outline-none"
              >
                {COUNTRIES.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
              </select>
              <p className="text-[10px] text-[#86948a]">Default currency: {COUNTRIES.find((item) => item.name === country)?.currency}</p>
            </div>

            <div className="space-y-1">
              <label htmlFor="company-tax-id" className="block font-mono text-xs font-semibold text-[#dae2fd]">
                {COUNTRIES.find((item) => item.name === country)?.taxIdLabel}
              </label>
              <input
                id="company-tax-id"
                type="text"
                value={taxId}
                onChange={(e) => setTaxId(e.target.value)}
                autoComplete="off"
                placeholder="Optional"
                className="w-full bg-[#0b1326] border border-[#2d3449] focus:border-[#4edea3] rounded px-3 py-2 text-sm text-[#dae2fd] outline-none"
              />
            </div>

            {/* Legal Ownership % */}
            <div className="space-y-1">
              <div className="flex justify-between items-center">
                <label className="font-mono text-xs font-semibold text-[#dae2fd]">
                  Legal Equity Ownership %
                </label>
                <span className="font-mono text-xs text-[#4edea3] font-bold">{legalOwnership}%</span>
              </div>
              <input
                type="number"
                min="0"
                max="100"
                step="0.01"
                value={legalOwnership}
                onChange={(e) => setLegalOwnership(parseFloat(e.target.value) || 0)}
                className="w-full bg-[#0b1326] border border-[#2d3449] focus:border-[#4edea3] rounded px-3 py-2 text-sm text-[#dae2fd] outline-none font-mono"
              />
            </div>

            {/* Profit Share % */}
            <div className="space-y-1">
              <div className="flex justify-between items-center">
                <label className="font-mono text-xs font-semibold text-[#dae2fd]">
                  Profit Share Tier %
                </label>
                <span className="font-mono text-xs text-[#4edea3] font-bold">{profitShare}%</span>
              </div>
              <input
                type="number"
                min="0"
                max="100"
                step="0.01"
                value={profitShare}
                onChange={(e) => setProfitShare(parseFloat(e.target.value) || 0)}
                className="w-full bg-[#0b1326] border border-[#2d3449] focus:border-[#4edea3] rounded px-3 py-2 text-sm text-[#dae2fd] outline-none font-mono"
              />
            </div>

            {/* Icon Selector */}
            <div className="space-y-1 sm:col-span-2">
              <label className="block font-mono text-xs font-semibold text-[#dae2fd]">
                Entity Visual Icon
              </label>
              <div className="flex flex-wrap gap-2">
                {icons.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => setIcon(item.value)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-xs transition-colors border ${
                      icon === item.value
                        ? 'bg-[#10b981]/20 border-[#4edea3] text-[#4edea3]'
                        : 'bg-[#0b1326] border-[#2d3449] text-[#bbcabf] hover:bg-[#171f33]'
                    }`}
                  >
                    <span className="material-symbols-outlined text-sm">{item.value}</span>
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Modal Actions */}
          <div className="pt-3 border-t border-[#222a3d] flex items-center justify-end gap-3">
            <button
              type="button"
              disabled={isSaving}
              onClick={closeModal}
              className="px-4 py-2 bg-[#171f33] hover:bg-[#222a3d] text-[#dae2fd] rounded text-xs font-mono font-semibold transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 bg-[#10b981] hover:bg-[#059669] text-[#003824] rounded text-xs font-mono font-bold transition-colors flex items-center gap-1.5 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <span className="material-symbols-outlined text-sm">check</span>
              <span>{isSaving ? 'Connecting…' : 'Connect Entity'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
