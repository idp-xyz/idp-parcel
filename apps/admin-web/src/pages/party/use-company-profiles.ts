import { useRef, useState } from 'react';
import { suggestedProfileRevision } from './legal-entity-profile';
import type { LegalEntityProfileRevisionRecord } from './api';
import { useQueries } from '@tanstack/react-query';
import { useTenantKey } from '../use-operator-binding';
import { listLegalEntityProfileRevisions, resolveLegalEntityProfile, type GroupLegalEntityRecord } from './api';
import { legalEntityReadKey, legalEntityReadVersion } from './legal-entity-reads';
import { companyProfileCell } from './legal-entity-references';

// 与详情、资料历史共用按租户、主体和版本隔离的查询。只有无生效版时需要区分未填写和已排期。
export function useCompanyDirectoryProfiles(rows: readonly GroupLegalEntityRecord[]) {
  const tenant = useTenantKey();
  const profiles = useQueries({
    queries: rows.map((row) => ({
      queryKey: [tenant, ...legalEntityReadKey('profile', row.legalEntityId, legalEntityReadVersion(row))],
      enabled: tenant !== null,
      queryFn: () => resolveLegalEntityProfile(row.legalEntityId, new Date().toISOString()),
    })),
  });
  const histories = useQueries({
    queries: rows.map((row, i) => {
      const result = profiles[i].data;
      return {
        queryKey: [tenant, ...legalEntityReadKey('profileRevisions', row.legalEntityId, legalEntityReadVersion(row))],
        enabled: tenant !== null && result?.kind === 'outcome' && result.body.incompleteCause === 'NO_EFFECTIVE_REVISION',
        queryFn: () => listLegalEntityProfileRevisions(row.legalEntityId),
      };
    }),
  });
  return rows.map((row, i) => {
    const answer = profiles[i].data;
    const cell = companyProfileCell(answer ?? null, row.legalEntityId, histories[i].data ?? null);
    const content = cell.kind === 'status' && cell.effectiveRevision !== undefined && answer?.kind === 'outcome'
      ? answer.body.effectiveRevision : undefined;
    return { cell, content };
  });
}

export function useCompanyProfiles(rows: readonly GroupLegalEntityRecord[]) {
  return useCompanyDirectoryProfiles(rows).map(profile => profile.cell);
}

// 整版和分区都提交完整快照。只用打开时的修订号，避免重读后拿旧草稿覆盖别人刚提交的内容。
export function useProfileRevisionGuard(
  id: string,
  known: LegalEntityProfileRevisionRecord[] | null,
  prefilledRevision: number | undefined,
  reload: () => void,
) {
  const [conflict, setConflict] = useState('');
  const original = useRef(prefilledRevision);
  const baseline = useRef<number | null>(null);
  if (known && baseline.current === null) baseline.current = suggestedProfileRevision(known, id);
  const check = async () => {
    // 打开时的版本清单与预填是两次独立查询，除核对最新修订号，还要核对草稿基于哪一版。
    const [latest, resolved] = await Promise.all([
      listLegalEntityProfileRevisions(id),
      resolveLegalEntityProfile(id, new Date().toISOString()),
    ]);
    if (
      latest.kind !== 'outcome' ||
      latest.body.legalEntityId !== id ||
      resolved.kind !== 'outcome' ||
      resolved.body.legalEntityId !== id
    ) {
      setConflict('暂时无法核对资料版本。草稿已保留，请重试。');
      return false;
    }
    if (
      suggestedProfileRevision(latest.body.revisions, id) !== baseline.current ||
      resolved.body.effectiveRevision?.revision !== original.current
    ) {
      setConflict('已有更新版本，未覆盖。草稿已保留，请在「资料版本」核对差异后重新打开编辑。');
      reload();
      return false;
    }
    setConflict('');
    return true;
  };
  return { conflict, check, revision: baseline.current ?? 1 };
}
