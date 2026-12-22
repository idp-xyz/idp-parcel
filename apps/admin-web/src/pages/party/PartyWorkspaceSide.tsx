// 右栏：选中的是一家单位、一段合作（含代送授权、历史外部关系）还是一家我方公司，各用各的面板。
import { useEffect, useMemo } from 'react';
import { ArrowLeft } from 'lucide-react';
import { EmptyState } from '../../components/states';
import { businessPartyObjectHash } from './business-parties-address';
import { partyTileKindOfRow } from './business-parties-workbench';
import { partyIsOurCompany, partyRolesOf } from './business-party-list';
import { BusinessPartyDetailPanel } from './BusinessPartyDetailPanel';
import { ourCompanyNetworkRows } from './our-company-network';
import { OurCompanyNetworkPanel } from './OurCompanyNetworkPanel';
import { PartyRelationshipDetailPanel } from './PartyRelationshipDetailPanel';
import { linkClass } from './party-workspace-parts';
import type { PartiesData } from './use-party-network';
import type { Compose } from './PartyWorkspaceForms';
import { confirmable, unitOf, type Book } from './party-network';
import { useOuter } from './party-workspace-context';

export interface Selection {
  kind: 'unit' | 'relation' | 'company';
  id: string;
}
export const selectionOf = (text: string | null): Selection | null => {
  const [, kind, id] = text?.match(/^(unit|relation|company):(.+)$/) ?? [];
  return id ? { kind: kind as Selection['kind'], id } : null;
};

export function Side({ selection, book, data, onClose, onOpen, onCompose, onShowRelations }: { selection: Selection; book: Book; data: PartiesData; onClose: () => void; onOpen: (next: Selection, focus?: string) => void; onCompose: (what: Compose) => void; onShowRelations: (partyId: string, role?: string) => void }) {
  const outer = useOuter()!;
  const kinds = useMemo(() => new Map(book.records.parties.map((p) => [p.partyId, partyTileKindOfRow(p)])), [book]);
  const tileKindOf = (id: string) => kinds.get(id) ?? null;
  if (selection.kind === 'relation') {
    const record = book.records.relations.find((r) => r.relationshipId === selection.id);
    if (!record) return <Gone onClose={onClose} />;
    const ours = new Set(book.companies.map((c) => c.id));
    const back = [outer.focus, record.holderId, record.counterpartyId].find((id) => id && !ours.has(id) && (id === record.holderId || id === record.counterpartyId)) ?? record.holderId;
    const unit = unitOf(book, back);
    return (
      <>
        {unit && !unit.nameless ? (
          <div className="shrink-0 border-b border-idpxyz-border px-5 py-1.5">
            <button type="button" className={linkClass} onClick={() => onOpen({ kind: 'unit', id: unit.id }, ours.has(record.counterpartyId) ? record.counterpartyId : ours.has(record.holderId) ? record.holderId : '')}>
              <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
              {unit.short}
            </button>
          </div>
        ) : null}
        <div className="flex min-h-0 flex-1">
          <PartyRelationshipDetailPanel row={record} onClose={onClose} onEnded={data.refresh} onApprove={confirmable(book, record) ? (row) => onCompose({ kind: 'approve', record: row }) : undefined} onAmend={(row) => onCompose({ kind: 'amend', record: row })} />
        </div>
      </>
    );
  }
  const row = book.records.parties.find((p) => p.partyId === selection.id);
  if (selection.kind === 'company') {
    const [line] = row ? ourCompanyNetworkRows([row], [...book.records.entities], [...book.records.relations]) : [];
    if (!row || !line) return <Gone onClose={onClose} />;
    return (
      <OurCompanyNetworkPanel key={row.partyId} row={line} party={row} roles={partyRolesOf(row)} tileKindOf={tileKindOf} onClose={onClose} onShowRelationships={(role) => onShowRelations(row.partyId, role)} onOpenUnit={() => onOpen({ kind: 'unit', id: row.partyId })} />
    );
  }
  // 刚登记完那一刻，名录还没重读到它。
  if (!row) return data.refreshing ? <Reading /> : <Gone onClose={onClose} />;
  return (
    <BusinessPartyDetailPanel
      row={row}
      roles={partyRolesOf(row)}
      ours={partyIsOurCompany(row)}
      pinned={(row.directory?.companyIds.length ?? 0) > 0}
      tileKindOf={tileKindOf}
      onShowRelationships={() => onShowRelations(row.partyId)}
      onAmendRelationship={(record) => onCompose({ kind: record.status === 'CANDIDATE' ? 'approve' : 'amend', record })}
      onClose={onClose}
      onOpenObjectPage={() => {
        window.location.hash = businessPartyObjectHash(row.partyId);
      }}
      parties={data.partyList}
      onChanged={data.refresh}
    />
  );
}
const Reading = () => (
  <div role="status" className="space-y-3 p-6" aria-label="正在读取">
    {[60, 90, 75].map((w) => (
      <div key={w} className="h-4 animate-pulse rounded bg-idpxyz-hover" style={{ width: w + '%' }} />
    ))}
  </div>
);
function Gone({ onClose }: { onClose: () => void }) {
  useEffect(() => onClose(), []);
  return <EmptyState compact title="查不到这一条了" description="它可能刚被改过，请在左边重新选。" />;
}
