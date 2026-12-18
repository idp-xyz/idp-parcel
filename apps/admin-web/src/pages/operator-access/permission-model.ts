import type { GrantAction, OperatorGrantRecord, OperatorListResponseBody } from './api';
import type { GrantDraft } from './grant-checklist';
import { decisionBundles } from './operator-brief';
import { faceLabel, grantQualifier, grantStandingAt } from './presentation';

export type Vocabulary = Pick<OperatorListResponseBody, 'faces' | 'decisionKinds' | 'workScopeKinds' | 'visibilityKinds'>;
export type Scope = { kind: string; reference: string };
export type Permission = Pick<OperatorGrantRecord, 'capabilityFace' | 'decisionKind' | 'workScope' | 'dataVisibility'>;
export type Selection = {
  faces: string[];
  decisionKinds: string[];
  allVisibilityKinds: string[];
  visibilities: Scope[];
  workScopes: Scope[];
};

export const readFace = 'MASTER_DATA_AND_OPERATIONS_READ';
export const adminFace = 'OPERATOR_ACCESS_ADMINISTRATION';

export function emptySelection(): Selection {
  return { faces: [], decisionKinds: [], allVisibilityKinds: [], visibilities: [], workScopes: [] };
}

export function permissionName(line: Permission): string {
  return grantQualifier(line) || faceLabel(line.capabilityFace);
}

export function category(line: Permission): string {
  if (line.decisionKind) return decisionBundles.find((bundle) => bundle.kinds.includes(line.decisionKind!))?.label ?? '其他';
  if (line.dataVisibility) return '数据可见范围';
  if (line.workScope) return '现场作业';
  return '基本权限';
}

export function permissionMatches(item: Permission, query: string): boolean {
  return [category(item), permissionName(item), item.decisionKind, item.capabilityFace]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase());
}

export function revokeBlock(grant: OperatorGrantRecord, self: boolean, at: Date): string {
  if (grant.revocation) return Date.parse(grant.revocation.revokedAt) <= at.getTime() ? '已撤销' : '已安排撤销';
  const state = grantStandingAt(grant, at);
  if (state === 'expired') return '已到期';
  if (self && state === 'effective' && grant.capabilityFace === adminFace) return '不能撤销自己的管理权限';
  return '';
}

function latestCorrection(grant: OperatorGrantRecord) {
  const corrections = grant.actions?.filter((event) => event.kind === 'CORRECT') ?? [];
  return corrections[corrections.length - 1];
}

export function currentBasis(grant: OperatorGrantRecord): string {
  return latestCorrection(grant)?.basis ?? grant.basis;
}

export function revisionOf(grant: OperatorGrantRecord): number {
  return latestCorrection(grant)?.revision ?? 0;
}

export interface HistoryGroup extends GrantAction {
  key: string;
  grants: OperatorGrantRecord[];
  previous: string[];
}

/** 旧批文没有批次或经办人，逐笔列出。同一批次中不同经办人、操作和原因分开显示。 */
export function grantHistory(grants: OperatorGrantRecord[]): HistoryGroup[] {
  const groups = new Map<string, HistoryGroup>();
  for (const grant of grants) {
    const actions = [...(grant.actions ?? [])];
    if (!actions.some((item) => item.kind === 'GRANT')) {
      actions.unshift({ kind: 'GRANT', basis: grant.basis, recordedAt: grant.recordedAt, revision: 0 });
    }
    const revocation = grant.revocation;
    if (revocation && !actions.some((item) => item.kind === 'REVOKE')) {
      actions.push({ kind: 'REVOKE', basis: revocation.basis, recordedAt: revocation.recordedAt ?? revocation.revokedAt, revision: 0 });
    }
    let previous = grant.basis;
    for (const event of actions) {
      const key = JSON.stringify([event.batchId || null, event.batchId ? null : grant.grantId, event.issuer, event.subject, event.kind, event.basis]);
      const group: HistoryGroup = groups.get(key) ?? { ...event, key, grants: [], previous: [] };
      group.grants.push(grant);
      if (Date.parse(event.recordedAt) > Date.parse(group.recordedAt)) group.recordedAt = event.recordedAt;
      if (event.kind === 'CORRECT') {
        group.previous.push(previous);
        previous = event.basis;
      }
      groups.set(key, group);
    }
  }
  return [...groups.values()].sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt));
}

export function grantTemplates(offered: readonly string[]) {
  return decisionBundles.map((bundle) => ({
    id: bundle.id,
    label: bundle.label,
    selection: { ...emptySelection(), faces: [readFace], decisionKinds: bundle.kinds.filter((kind) => offered.includes(kind)) },
  })).filter((template) => template.selection.decisionKinds.length > 0);
}

export function permissionsFrom(grants: OperatorGrantRecord[], at: Date): Selection {
  const selection = emptySelection();
  for (const grant of grants) {
    if (grant.effectiveEndsAt || grant.revocation || grantStandingAt(grant, at) !== 'effective') continue;
    if (grant.decisionKind) selection.decisionKinds.push(grant.decisionKind);
    else if (grant.workScope) selection.workScopes.push(grant.workScope);
    else if (grant.dataVisibility?.reference === '*') continue; // 全部范围必须由管理员亲自勾选。
    else if (grant.dataVisibility) selection.visibilities.push(grant.dataVisibility);
    else selection.faces.push(grant.capabilityFace);
  }
  return mergeSelection(emptySelection(), selection);
}

export function mergeSelection(base: Selection, extra: Selection): Selection {
  const merge = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  const scopes = (a: Scope[], b: Scope[]) => [...new Map([...a, ...b].map((row) => [JSON.stringify([row.kind, row.reference]), row])).values()];
  const allVisibilityKinds = merge(base.allVisibilityKinds, extra.allVisibilityKinds);
  return {
    faces: merge(base.faces, extra.faces),
    decisionKinds: merge(base.decisionKinds, extra.decisionKinds),
    workScopes: scopes(base.workScopes, extra.workScopes),
    allVisibilityKinds,
    visibilities: scopes(base.visibilities, extra.visibilities).filter(({ kind }) => !allVisibilityKinds.includes(kind)),
  };
}

export function needsPreview(add: Permission[], remove: OperatorGrantRecord[], imported: boolean) {
  return imported || remove.length > 0 || add.length > 1 ||
    add.some((line) => [adminFace, 'COMMERCIAL_APPROVAL', 'PRICE_CARD_APPROVAL', 'PRICING_REFERENCE_REVIEW'].includes(line.capabilityFace) || line.dataVisibility?.reference === '*');
}

/** 对变更后的组合给出提示。可见范围和操作权限各自独立，不能因为缺失依赖就擅自补授。 */
export function grantWarnings(grants: OperatorGrantRecord[], add: GrantDraft[], remove: OperatorGrantRecord[], at: Date): string[] {
  const warnings: string[] = [];
  const active = grants.filter((grant) => grantStandingAt(grant, at) === 'effective');
  const kept = active.filter((g) => !remove.includes(g));
  const lines = [...kept, ...add];
  const read = lines.some((g) => g.capabilityFace === readFace);
  if (!read && lines.some((g) => g.decisionKind || g.workScope || g.dataVisibility)) {
    warnings.push('缺少「数据查看」，部分业务页面可能无法查阅。');
  }
  if ((read || lines.some((g) => g.decisionKind)) && !lines.some((g) => g.dataVisibility)) warnings.push('尚未指定客户或仓库范围，相关数据可能不可见。');
  if (lines.some((g) => g.workScope?.kind === 'WAREHOUSE' && !lines.some((line) =>
    line.dataVisibility?.kind === 'WAREHOUSE' && ['*', g.workScope?.reference].includes(line.dataVisibility.reference)))) {
    warnings.push('现场作业的仓库未完全包含在可见范围中。');
  }
  if (lines.some((g) => category(g) === '仓配') && !lines.some((g) => g.workScope)) {
    warnings.push('已有仓配业务权限，如需现场登记，请指定作业范围。');
  }
  if (remove.some((g) => g.capabilityFace === readFace || g.dataVisibility || g.workScope)) {
    warnings.push('撤销查看或范围权限可能影响其他业务操作，请核对保留的权限。');
  }
  return warnings;
}
