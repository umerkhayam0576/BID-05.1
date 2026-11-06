import React, { useMemo, useState } from 'react';
import {
  Download,
  Search,
  FileText,
  Plus
} from 'lucide-react';
import { useLive } from '../employee/live/liveApi';
import { companyCall } from '../company/companyApi';
import { AgreementsPanel, LegalDocumentsPanel } from '../company/LegalPanels';

interface ServerDoc {
  id: string;
  title: string;
  documentType: string;
  counterparty: string | null;
  status: string;
  effectiveDate: string | null;
  expirationDate: string | null;
  createdAt: string;
  currentVersion: { id: string; fileName: string; fileSize: number } | null;
}

interface ServerAgreement { id: string; title: string; agreementType: string; status: string; expirationDate: string | null }

interface DocumentItem {
  id: string;
  title: string;
  category: string;
  party: string;
  uploadedDate: string;
  fileSize: string;
  status: string;
  file: ServerDoc['currentVersion'];
}

const base = (workspaceId: string) => `/api/ownership-legal/${encodeURIComponent(workspaceId)}`;
const today = () => new Date().toISOString().slice(0, 10);
const sizeText = (bytes: number) => (bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`);
const label = (text: string) => text.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const input = 'w-full rounded border border-[#222a3d] bg-[#0b1326] px-3 py-1.5 text-xs text-white placeholder-[#86948a] focus:outline-none focus:border-[#4edea3]';
const BASE_CATEGORIES = ['Contract', 'Insurance', 'Quality Standard'];

export const DocumentsContractsView: React.FC<{ workspaceId?: string | null }> = ({ workspaceId }) => {
  const docs = useLive<{ documents: ServerDoc[] } | null>(() => (workspaceId ? companyCall<{ documents: ServerDoc[] }>(`${base(workspaceId)}/legal-documents`) : Promise.resolve(null)), [workspaceId], 30_000);
  const agreements = useLive<{ agreements: ServerAgreement[] } | null>(() => (workspaceId ? companyCall<{ agreements: ServerAgreement[] }>(`${base(workspaceId)}/agreements`) : Promise.resolve(null)), [workspaceId], 30_000);
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ title: '', documentType: 'Contract', counterparty: '', expirationDate: '' });
  const [file, setFile] = useState<File | null>(null);

  const documents = useMemo<DocumentItem[]>(() => (docs.data?.documents ?? []).slice().reverse().map((d) => ({
    id: d.id,
    title: d.title,
    category: d.documentType,
    party: d.counterparty ?? '—',
    uploadedDate: d.createdAt.slice(0, 10),
    fileSize: d.currentVersion ? sizeText(d.currentVersion.fileSize) : 'No file yet',
    status: label(d.status),
    file: d.currentVersion,
  })), [docs.data]);

  const categories = useMemo(() => ['all', ...BASE_CATEGORIES, ...[...new Set(documents.map((d) => d.category))].filter((c) => !BASE_CATEGORIES.includes(c))], [documents]);

  const filtered = documents.filter((doc) => {
    const matchesSearch =
      doc.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
      doc.party.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesCategory =
      categoryFilter === 'all' ? true : doc.category === categoryFilter;
    return matchesSearch && matchesCategory;
  });

  const rawDocs = docs.data?.documents ?? [];
  const masters = (agreements.data?.agreements ?? []).filter((a) => ['signed', 'active'].includes(a.status) && /master|msa/i.test(`${a.agreementType} ${a.title}`));
  const insurance = rawDocs.filter((d) => /insur|coi/i.test(`${d.documentType} ${d.title}`) && d.status !== 'archived');
  const insuranceCurrent = insurance.filter((d) => !d.expirationDate || d.expirationDate >= today());
  const nextInsuranceExpiry = insuranceCurrent.map((d) => d.expirationDate).filter((d): d is string => !!d).sort()[0];
  const quality = rawDocs.filter((d) => /quality|iso|sop/i.test(`${d.documentType} ${d.title}`) && d.status !== 'archived');
  const qualityActive = quality.filter((d) => d.status === 'active');

  const handleDownload = async (doc: DocumentItem) => {
    if (!workspaceId || !doc.file) return;
    setError('');
    try {
      const response = await fetch(`${base(workspaceId)}/legal-documents/${doc.id}/versions/${doc.file.id}/download`, { credentials: 'include' });
      if (!response.ok) throw new Error(`Could not download the file (${response.status})`);
      const url = URL.createObjectURL(await response.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.file.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not download the file');
    }
  };

  const upload = async () => {
    if (!workspaceId) return;
    setBusy(true); setError('');
    try {
      const made = await companyCall<{ document: { id: string } }>(`${base(workspaceId)}/legal-documents`, {
        method: 'POST',
        body: { title: form.title, documentType: form.documentType, counterparty: form.counterparty, ...(form.expirationDate ? { expirationDate: form.expirationDate } : {}) },
      });
      if (file) {
        const response = await fetch(`${base(workspaceId)}/legal-documents/${made.document.id}/versions`, {
          method: 'POST', credentials: 'include', body: file,
          headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
        });
        const payload = await response.json().catch(() => null) as { error?: string } | null;
        if (!response.ok) throw new Error(`The document was saved, but the file did not upload: ${payload?.error ?? response.status}`);
      }
      setForm({ title: '', documentType: 'Contract', counterparty: '', expirationDate: '' });
      setFile(null);
      setUploading(false);
      await docs.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the document');
      await docs.reload();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider uppercase text-[#86948a] mb-1">
            <span>GOVERNANCE & COMPLIANCE</span>
            <span>/</span>
            <span>DOCUMENT VAULT</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] ml-1" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Documents & Executed Contracts
          </h1>
          <p className="text-xs sm:text-sm text-[#86948a] mt-0.5">
            Master Service Agreements, Certificate of Insurance (COI), and ISO 9001 SOP standards
          </p>
        </div>

        <button
          onClick={() => setUploading((v) => !v)}
          disabled={!workspaceId}
          className="h-9 px-4 bg-[#4edea3] hover:bg-[#40cf95] active:scale-[0.98] text-[#003824] rounded-md text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer disabled:opacity-50"
        >
          <Plus className="w-4 h-4 stroke-[2.5]" />
          <span>Upload Document</span>
        </button>
      </div>

      {!workspaceId && <div className="rounded border border-[#222a3d] bg-[#131b2e] p-3 text-xs text-[#86948a]">Open a company workspace to see its documents and contracts.</div>}
      {(docs.error || error) && <div role="alert" className="rounded border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">{error || docs.error}</div>}

      {uploading && workspaceId && (
        <form
          aria-label="Upload document"
          className="grid gap-3 rounded-lg border border-[#222a3d] bg-[#131b2e] p-4 sm:grid-cols-4"
          onSubmit={(event) => { event.preventDefault(); void upload(); }}
        >
          <input className={input} aria-label="Document title" placeholder="Document title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required />
          <input className={input} aria-label="Classification" list="document-classifications" placeholder="Classification (Contract, Insurance…)" value={form.documentType} onChange={(e) => setForm({ ...form, documentType: e.target.value })} required />
          <datalist id="document-classifications">{categories.filter((c) => c !== 'all').map((c) => <option key={c} value={c} />)}</datalist>
          <input className={input} aria-label="Counterparty or issuer" placeholder="Counterparty / issuer" value={form.counterparty} onChange={(e) => setForm({ ...form, counterparty: e.target.value })} />
          <input className={input} aria-label="Expiry date" type="date" value={form.expirationDate} onChange={(e) => setForm({ ...form, expirationDate: e.target.value })} />
          <input className={`${input} sm:col-span-3`} aria-label="File" type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <div className="flex gap-2">
            <button className="rounded-md bg-[#4edea3] px-3 py-1.5 text-xs font-semibold text-[#003824] disabled:opacity-50" disabled={busy || !form.title.trim() || !form.documentType.trim()}>{busy ? 'Saving…' : 'Save document'}</button>
            <button type="button" className="rounded border border-[#2d3449] bg-[#171f33] px-3 py-1.5 text-xs text-[#dae2fd]" onClick={() => setUploading(false)}>Cancel</button>
          </div>
        </form>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Vault Documents
          </div>
          <div className="text-2xl font-bold font-mono text-white">{documents.length} Files</div>
          <div className="text-[11px] text-[#4edea3] mt-2">
            {documents.filter((d) => d.file).length} with a file attached
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Active MSAs
          </div>
          <div className="text-2xl font-bold font-mono text-[#4edea3]">{masters.length} Executed</div>
          <div className="text-[11px] text-[#86948a] mt-2">
            {(agreements.data?.agreements ?? []).filter((a) => a.status === 'pending_approval' || a.status === 'awaiting_signature').length} waiting for approval or signature
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Insurance
          </div>
          <div className="text-2xl font-bold font-mono text-white">{insurance.length === 0 ? 'None on file' : insuranceCurrent.length === insurance.length ? 'Current' : `${insurance.length - insuranceCurrent.length} expired`}</div>
          <div className="text-[11px] text-[#4edea3] mt-2">
            {nextInsuranceExpiry ? `Next expiry ${nextInsuranceExpiry}` : `${insuranceCurrent.length} policies in force`}
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">
            Quality Standards
          </div>
          <div className="text-2xl font-bold font-mono text-[#adc6ff]">{quality.length === 0 ? 'None on file' : `${qualityActive.length} Active`}</div>
          <div className="text-[11px] text-[#86948a] mt-2">
            {quality.length} quality documents
          </div>
        </div>
      </div>

      {/* Filter and Table */}
      <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg overflow-hidden">
        <div className="p-4 border-b border-[#222a3d] flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-[#86948a] absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="Search documents by title or entity..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 bg-[#0b1326] border border-[#222a3d] rounded text-xs text-white placeholder-[#86948a] focus:outline-none focus:border-[#4edea3]"
            />
          </div>

          <div className="flex items-center gap-1.5 self-start sm:self-auto font-mono text-xs flex-wrap">
            {categories.map((cat) => (
              <button
                key={cat}
                onClick={() => setCategoryFilter(cat)}
                className={`px-3 py-1 rounded transition-colors ${
                  categoryFilter === cat
                    ? 'bg-[#4edea3]/20 text-[#4edea3] font-bold border border-[#4edea3]/40'
                    : 'text-[#86948a] hover:text-white'
                }`}
              >
                {cat === 'all' ? 'All Types' : cat}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left font-mono text-xs">
            <thead className="bg-[#0b1326] text-[#86948a] uppercase text-[10px] tracking-wider border-b border-[#222a3d]">
              <tr>
                <th className="p-3">Document Title</th>
                <th className="p-3">Classification</th>
                <th className="p-3">Counterparty / Issuer</th>
                <th className="p-3">Upload Date</th>
                <th className="p-3">Size</th>
                <th className="p-3 text-center">Status</th>
                <th className="p-3 text-right">Download</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#222a3d] text-[#dae2fd]">
              {filtered.map((doc) => (
                <tr key={doc.id} className="hover:bg-[#171f33]/70 transition-colors">
                  <td className="p-3 font-sans font-semibold text-white">
                    <div className="flex items-center gap-2">
                      <FileText className="w-4 h-4 text-[#4edea3] shrink-0" />
                      <span>{doc.title}</span>
                    </div>
                  </td>
                  <td className="p-3 text-[#bbcabf] font-sans">{doc.category}</td>
                  <td className="p-3 font-sans text-white">{doc.party}</td>
                  <td className="p-3 text-[#86948a]">{doc.uploadedDate}</td>
                  <td className="p-3 text-[#86948a]">{doc.fileSize}</td>
                  <td className="p-3 text-center">
                    <span className="px-2 py-0.5 rounded text-[10px] bg-[#4edea3]/10 text-[#4edea3] border border-[#4edea3]/20">
                      {doc.status}
                    </span>
                  </td>
                  <td className="p-3 text-right">
                    <button
                      onClick={() => void handleDownload(doc)}
                      disabled={!doc.file}
                      className="p-1.5 rounded bg-[#171f33] hover:bg-[#222a3d] text-[#4edea3] border border-[#2d3449] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      title={doc.file ? 'Download Document' : 'No file has been uploaded yet'}
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr><td className="p-4 text-[#86948a] font-sans" colSpan={7}>{docs.loading && !docs.data ? 'Loading documents…' : documents.length ? 'No document matches that search.' : 'No documents yet.'}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Full management: approvals, signatures, versions and expiry for every agreement and document. */}
      {workspaceId && (
        <div className="space-y-6">
          <AgreementsPanel workspaceId={workspaceId} />
          <LegalDocumentsPanel workspaceId={workspaceId} />
        </div>
      )}
    </div>
  );
};
