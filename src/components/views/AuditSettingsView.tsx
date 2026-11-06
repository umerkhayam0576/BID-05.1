import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  Download,
  Terminal,
} from 'lucide-react';
import { SecretKeysIntegrationsPanel } from '../integrations/SecretKeysIntegrationsPanel';

interface AuditRow {
  id: string;
  sequence: number | null;
  actorUserId: string | null;
  actorName: string | null;
  actorRole: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  createdAt: string;
  source: string | null;
  reason: string | null;
}
interface Verification { ok: boolean; checked: number; firstBadSequence?: number | null; problem?: string }

async function call<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
    body: method !== 'GET' ? JSON.stringify(body ?? {}) : undefined,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`);
  return payload as T;
}

const words = (value: string) => value.replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim();
const sentence = (row: AuditRow) => {
  const what = words(row.action);
  const label = what.charAt(0).toUpperCase() + what.slice(1);
  return row.reason ? `${label} — ${row.reason}` : label;
};
/** Security events, changes to records, and plain reads or checks. Worked out from the action name. */
const severityOf = (row: AuditRow): 'INFO' | 'SECURITY' | 'MODIFICATION' => {
  const a = row.action.toLowerCase();
  if (/^(auth|security|role|permission|invitation|mfa|session|login|member|access|audit\.)/.test(a) || /(role|permission|invitation|login|secret|key)/.test(row.entityType?.toLowerCase() ?? '')) return 'SECURITY';
  if (/(view|read|export|verif|download|check|list)/.test(a)) return 'INFO';
  return 'MODIFICATION';
};

export const AuditSettingsView: React.FC<{ workspaceId?: string | null }> = ({ workspaceId = null }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [verification, setVerification] = useState<Verification | null>(null);
  const [verifying, setVerifying] = useState(false);

  const load = useCallback(async (before?: string) => {
    if (!workspaceId) return;
    setLoading(true); setError('');
    try {
      const q = `workspaceId=${encodeURIComponent(workspaceId)}&limit=50${before ? `&before=${encodeURIComponent(before)}` : ''}`;
      const page = await call<{ logs: AuditRow[]; nextBefore: string | null }>(`/api/workspace/audit-logs?${q}`);
      setRows((current) => (before ? [...current, ...page.logs] : page.logs));
      setNextBefore(page.nextBefore);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load the audit log'); } finally { setLoading(false); }
  }, [workspaceId]);

  useEffect(() => { setRows([]); setNextBefore(null); setVerification(null); void load(); }, [load]);

  const verify = async () => {
    if (!workspaceId) return;
    setVerifying(true); setError('');
    try { setVerification(await call<Verification>(`/api/workspace/audit-logs/verify?workspaceId=${encodeURIComponent(workspaceId)}`)); } catch (e) { setError(e instanceof Error ? e.message : 'Could not check the log'); } finally { setVerifying(false); }
  };

  const filtered = rows.filter((log) => {
    const q = searchTerm.toLowerCase();
    return sentence(log).toLowerCase().includes(q) || (log.actorName ?? '').toLowerCase().includes(q) || (log.entityType ?? '').toLowerCase().includes(q);
  });
  const people = useMemo(() => new Set(rows.map((r) => r.actorUserId).filter(Boolean)).size, [rows]);
  const securityCount = rows.filter((r) => severityOf(r) === 'SECURITY').length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider uppercase text-[#86948a] mb-1">
            <span>GOVERNANCE & TRUST</span>
            <span>/</span>
            <span>COMPLIANCE AUDIT TRAIL</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] ml-1" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Audit Trail, Security &amp; API Keys Settings
          </h1>
          <p className="text-xs sm:text-sm text-[#86948a] mt-0.5">
            Payment gateway credentials, the tamper-checked record of what was done and by whom, and access security tracking
          </p>
        </div>

        <button
          onClick={() => {
            const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(rows, null, 2));
            const downloadAnchor = document.createElement('a');
            downloadAnchor.setAttribute('href', dataStr);
            downloadAnchor.setAttribute('download', 'audit_trail.json');
            document.body.appendChild(downloadAnchor);
            downloadAnchor.click();
            downloadAnchor.remove();
          }}
          className="h-9 px-3.5 bg-[#171f33] hover:bg-[#222a3d] border border-[#2d3449] rounded-md text-xs font-mono text-[#dae2fd] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-[#86948a]" />
          <span>Export Audit Log (JSON)</span>
        </button>
      </div>

      {!workspaceId && <div className="rounded border border-[#222a3d] bg-[#131b2e] p-3 text-xs text-[#86948a]">Open a company workspace to see its audit trail.</div>}
      {error && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-300">{error}</div>}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">Events Loaded</div>
          <div className="text-2xl font-bold font-mono text-white">{rows.length}{nextBefore ? '+' : ''}</div>
          <div className="text-[11px] text-[#4edea3] mt-2">{nextBefore ? 'More are available below' : 'Everything recorded so far'}</div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">People Acting</div>
          <div className="text-2xl font-bold font-mono text-[#4edea3]">{people}</div>
          <div className="text-[11px] text-[#86948a] mt-2">Different people in the events shown</div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">Integrity Check</div>
          <div className={`text-2xl font-bold font-mono ${verification ? (verification.ok ? 'text-[#4edea3]' : 'text-[#ffb4ab]') : 'text-white'}`}>
            {verification ? (verification.ok ? 'Chain Valid' : 'Chain Broken') : 'Not checked'}
          </div>
          <div className="text-[11px] text-[#86948a] mt-2 flex items-center gap-2">
            <span>{verification ? `${verification.checked} entries checked${verification.ok ? '' : `, ${verification.problem ?? `first problem at #${verification.firstBadSequence ?? "?"}`}`}` : 'Each entry is chained to the one before it'}</span>
            {workspaceId && <button type="button" disabled={verifying} onClick={() => void verify()} className="px-2 py-0.5 rounded bg-[#171f33] border border-[#2d3449] text-[#dae2fd] text-[10px] disabled:opacity-60">{verifying ? 'Checking…' : 'Verify now'}</button>}
          </div>
        </div>

        <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg p-4">
          <div className="text-xs font-mono text-[#86948a] uppercase font-semibold mb-1">Security Events</div>
          <div className={`text-2xl font-bold font-mono ${securityCount > 0 ? 'text-[#e0b44a]' : 'text-[#4edea3]'}`}>{securityCount}</div>
          <div className="text-[11px] text-[#86948a] mt-2">Access, role and invitation changes in the events shown</div>
        </div>
      </div>

      {/* Secret Keys & Integrations Panel (Zero-Code Management) */}
      <SecretKeysIntegrationsPanel />

      {/* Log Feed Table */}
      <div className="bg-[#131b2e] border border-[#222a3d] rounded-lg overflow-hidden">
        <div className="p-4 border-b border-[#222a3d] flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-[#86948a] absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="Search audit action, user, or module..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 bg-[#0b1326] border border-[#222a3d] rounded text-xs text-white placeholder-[#86948a] focus:outline-none focus:border-[#4edea3]"
            />
          </div>
          <div className="flex items-center gap-2 text-xs font-mono text-[#86948a]">
            <Terminal className="w-3.5 h-3.5 text-[#4edea3]" />
            <span>Events cannot be edited or deleted</span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left font-mono text-xs">
            <thead className="bg-[#0b1326] text-[#86948a] uppercase text-[10px] tracking-wider border-b border-[#222a3d]">
              <tr>
                <th className="p-3">Log ID</th>
                <th className="p-3">Timestamp (UTC)</th>
                <th className="p-3">User Principal</th>
                <th className="p-3">Action Description</th>
                <th className="p-3">Module</th>
                <th className="p-3 text-center">Severity</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#222a3d] text-[#dae2fd]">
              {workspaceId && !loading && filtered.length === 0 && (
                <tr><td colSpan={6} className="p-6 text-center text-[#86948a] font-sans">{rows.length === 0 ? 'No events have been recorded yet, or you may not have access to the audit log.' : 'No events match your search.'}</td></tr>
              )}
              {filtered.map((log) => {
                const severity = severityOf(log);
                return (
                  <tr key={log.id} className="hover:bg-[#171f33]/70 transition-colors">
                    <td className="p-3 font-semibold text-[#4edea3]">{log.sequence !== null ? `LOG-${log.sequence}` : `LOG-${log.id.slice(0, 6).toUpperCase()}`}</td>
                    <td className="p-3 text-[#86948a]">{new Date(log.createdAt).toISOString().replace('T', ' ').slice(0, 19)} UTC</td>
                    <td className="p-3 font-sans font-medium text-white">{log.actorName ?? (log.source === 'automation' ? 'Automation' : 'System')}{log.actorRole ? ` (${log.actorRole})` : ''}</td>
                    <td className="p-3 text-[#bbcabf] font-sans">{sentence(log)}</td>
                    <td className="p-3">
                      <span className="px-1.5 py-0.5 rounded bg-[#0b1326] text-[10px] text-[#adc6ff] border border-[#222a3d]">
                        {words(log.entityType ?? 'general')}
                      </span>
                    </td>
                    <td className="p-3 text-center">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] ${
                          severity === 'SECURITY'
                            ? 'bg-[#ff7886]/10 text-[#ffb4ab] border border-[#ff7886]/20'
                            : severity === 'MODIFICATION'
                            ? 'bg-[#e0b44a]/10 text-[#e0b44a] border border-[#e0b44a]/20'
                            : 'bg-[#4edea3]/10 text-[#4edea3] border border-[#4edea3]/20'
                        }`}
                      >
                        {severity}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {(nextBefore || loading) && (
          <div className="p-3 border-t border-[#222a3d] text-center">
            <button type="button" disabled={loading || !nextBefore} onClick={() => void load(nextBefore ?? undefined)} className="px-4 py-1.5 rounded bg-[#171f33] border border-[#2d3449] text-xs text-[#dae2fd] disabled:opacity-60">{loading ? 'Loading…' : 'Load older events'}</button>
          </div>
        )}
      </div>
    </div>
  );
};
