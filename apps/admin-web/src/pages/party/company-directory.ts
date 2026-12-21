import type { GroupLegalEntityRecord, LegalEntityProfileContent, LegalEntityProfileRevisionRecord } from './api';
import { legalEntityNeedsAttention } from './legal-entity-list';
import { profileMaintenanceNotes } from './legal-entity-profile';
import type { ProfileStatusCell } from './legal-entity-references';

export type CompanyTask = 'all' | 'identity' | 'invoice' | 'maintenance' | 'bank' | 'expired' | 'soon';
export type CompanySummary = ReturnType<typeof companySummary>;

// 查询失败、未生效和资料确实缺项要区别显示。证照提醒与详情页共用同一个到期判据。
export function companySummary(cell: ProfileStatusCell, content: LegalEntityProfileContent | undefined, today: string) {
  const profile = cell.kind === 'status' && cell.effectiveRevision === content?.revision ? content : undefined;
  const notes = profile ? profileMaintenanceNotes(profile, { today }) : [];
  const expired = notes.filter(n => n.kind === 'expired').length;
  const soon = notes.filter(n => n.kind === 'soon').length;
  const bankCount = profile ? (profile.bankAccounts?.length ?? 0) : null;
  const currencies = [...new Set(profile?.bankAccounts?.map(account => account.currency))].sort();
  const invoiceMissing = cell.kind === 'status' && !!cell.needsInvoice;
  const count = notes.length + Number(invoiceMissing);
  const maintenance = expired ? '证照已过期' : soon ? '证照临期' : count ? '待完善' : profile ? '无待办' : '—';
  return { cell, profile, notes, expired, soon, bankCount, currencies, invoiceMissing, count, maintenance };
}

export function matchesCompanyTask(task: CompanyTask, row: GroupLegalEntityRecord, summary: CompanySummary): boolean {
  switch (task) {
    case 'all': return true;
    case 'identity': return legalEntityNeedsAttention(row);
    case 'invoice': return summary.invoiceMissing;
    case 'maintenance': return summary.count > 0;
    case 'bank': return summary.bankCount === 0;
    case 'expired': return summary.expired > 0;
    case 'soon': return summary.soon > 0;
  }
}

// 审计列按登记版本取最新一次操作，包含排期中的版本。业务列只展示当前生效版。
export function lastProfileChange(revisions: readonly LegalEntityProfileRevisionRecord[], id: string) {
  let latest: LegalEntityProfileRevisionRecord | undefined;
  for (const revision of revisions) {
    if (revision.legalEntityId === id && (!latest || revision.revision > latest.revision)) latest = revision;
  }
  return latest;
}
