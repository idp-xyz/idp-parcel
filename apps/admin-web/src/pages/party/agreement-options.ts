import { naturalDaysCalendar } from './claim-deadline-terms';
import type { BusinessPartyRecord, SupplierAgreementRecord, ScopeNameRecord } from './api';
import type { PriceCardRecord } from '../pricing/api';
import { afterLastDay, annualEnd, localClock, startOfDay, startLabel } from './agreement-period';
import { agreementEnd, agreementReadyToRenew, termination } from './agreement-management';
import { currentDisplayTimeZone } from '../moment';
import { planRefs } from './agreement-terms';

export const shortName = (r?: BusinessPartyRecord) => r?.directory?.commonName?.trim() || r?.partyName;
// 范围名册未提供主体归属。仅从已发布协议判断使用情况，不解析名称，也不推断未使用范围的归属。
export function scopeCandidates(
  scopes: readonly ScopeNameRecord[],
  records: readonly SupplierAgreementRecord[],
  entity: string,
  supplier: string,
  services: readonly string[],
  current: string,
) {
  const byScope = new Map<string, SupplierAgreementRecord[]>();
  for (const r of records) {
    const code = r.agreementScope || r.scope;
    const group = byScope.get(code) ?? [];
    group.push(r);
    byScope.set(code, group);
  }
  const preferred = new Set<string>();
  const choices = scopes.filter((s) => {
    const uses = byScope.get(s.scope) ?? [];
    if (!entity || !uses.length) return true;
    const matches = uses.filter((r) => r.legalEntity === entity);
    if (
      supplier &&
      matches.some(
        (r) => r.supplier === supplier && (!services.length || !r.profile || r.profile.services.some((code) => services.includes(code))),
      )
    )
      preferred.add(s.scope);
    return matches.length > 0 || current === s.scope;
  });
  return { choices, preferred, recommended: preferred.size === 1 ? [...preferred][0] : '' };
}
export function suggestedServices(registered: readonly string[], chosen: readonly string[]) {
  const all = new Set(registered);
  return [...new Set([...chosen.filter((v) => all.has(v)), ...registered])];
}
/** 续签的起止：接着上一版的截止，已经过期的从今天起。until 是已经定下的截止日（含），没给、写坏了或早于起点的先按续一年填。 */
export function renewalDates(source: SupplierAgreementRecord, now: Date, zone = currentDisplayTimeZone(), until = '') {
  const end = agreementEnd(source);
  const starts = end && Date.parse(end) > now.getTime() ? localClock(end, zone) : startOfDay(localClock(now.toISOString(), zone).slice(0, 10));
  const given = afterLastDay(until);
  return { effectiveStartsAt: starts, effectiveEndsAt: given > starts ? given : annualEnd(starts) };
}
export function templateTerms(days: number, notice: number) {
  return {
    claimKind: '',
    startsFrom: 'SERVICE',
    noticeDays: String(notice),
    claimDays: String(days),
    calendar: naturalDaysCalendar(currentDisplayTimeZone()),
    countsWhen: 'SENT',
  };
}

// 后配只写入方案引用，不创建任何价卡。与已知价卡或其他协议占用的编号冲突时禁止自动引用。
export function deferredPlan(code: string, records: readonly SupplierAgreementRecord[], cards: readonly PriceCardRecord[]) {
  if (!code.trim() || /[\s@]/.test(code)) return '';
  const used = new Set([...records.flatMap(planRefs).map((r) => r.split('@')[0]), ...cards.map((c) => c.planId)]);
  const stem = 'BUY-' + code.trim();
  if (!used.has(stem)) return stem;
  for (let i = 2; i <= used.size + 2; i++) if (!used.has(stem + '-' + i)) return stem + '-' + i;
  return '';
}

export function renewalIssue(
  r: SupplierAgreementRecord,
  all: readonly SupplierAgreementRecord[],
  pendingIds: ReadonlySet<string>,
  now: number,
) {
  if (!agreementReadyToRenew(r, now) || termination(r)) return '该版本无法续签';
  if (pendingIds.has(r.objectId)) return '该协议已有审批稿，请先处理';
  if (all.some((o) => o.objectId === r.objectId && o.version !== r.version && Date.parse(o.publishedAt) > Date.parse(r.publishedAt)))
    return '请从最新版本续签';
  if (!agreementEnd(r)) return '长期有效协议请使用条款变更';
  return '';
}

// 以服务端要求为准。签署要求未配置或读不到时，不在客户端另设发布条件。
export function releaseNotice(startsAt: string, now: number, requiresEvidence: boolean, zone = currentDisplayTimeZone()) {
  const notes: string[] = [];
  if (Date.parse(startsAt) > now) notes.push(startLabel(startsAt, zone) + ' 起可手动发布');
  if (requiresEvidence) notes.push('发布前请登记签署凭证');
  return notes.join(' · ');
}
