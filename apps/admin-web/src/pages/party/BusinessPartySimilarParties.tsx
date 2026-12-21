import { Search } from 'lucide-react';
import { useAnswer } from '../../query/answers';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { listBusinessParties, type BusinessPartyRecord } from './api';
import { businessPartyObjectHash } from './business-parties-address';
import { businessPartyTypeLabel, partyRolesOf, partyIsOurCompany } from './business-party-list';
import { similarPartiesOf, similarPartyKeywords, similarPartiesShown, type SimilarPartyAnswer } from './business-party-similar';
import { CompanyLogoMark } from './CompanyLogoMark';
import { CreateSection } from './PartyCreateFields';
import { partyAnswersDomain } from './party-writes';
import type { PartyOnboardingDraft } from './business-party-onboarding';
import type { FirstProfile } from './party-create';

interface Match {
  row: BusinessPartyRecord;
  why: string;
  rank: number;
}
function match(d: PartyOnboardingDraft, profile: FirstProfile, row: BusinessPartyRecord): Match {
  if (d.partyId && row.partyId === d.partyId) return { row, why: '单位编码相同', rank: 0 };
  if (
    d.lifetimeNumbers.some((n) => n.number && row.directory?.country === d.registrationCountry && row.directory.numbers.includes(n.number))
  )
    return { row, why: '注册号码相同', rank: 1 };
  if (
    d.externalReferences.some((r) =>
      row.externalReferences?.some((x) => x.code === r.code && x.system === r.system && x.purpose === r.purpose),
    )
  )
    return { row, why: '外部编码相同', rank: 1 };
  if (d.name.trim().toLowerCase() === row.partyName.trim().toLowerCase()) return { row, why: '单位全称相同', rank: 2 };
  const alias = row.directory?.commonName?.toLowerCase();
  const en = row.directory?.englishName?.toLowerCase();
  if (alias && [profile.commonName, d.name].some((word) => word.trim().toLowerCase() === alias)) return { row, why: '常用名相同', rank: 3 };
  if (en && [profile.english, d.name].some((word) => word.trim().toLowerCase() === en)) return { row, why: '英文名称相同', rank: 3 };
  return { row, why: '关键词匹配', rank: 4 };
}

async function search(words: string[]) {
  const replies = await Promise.all(words.map((q) => listBusinessParties({ q })));
  const failure = replies.find((r) => r.kind !== 'outcome');
  if (failure) return failure;
  const groups: (SimilarPartyAnswer | null)[] = replies.map((r) =>
    r.kind === 'outcome' ? { parties: r.body.parties, hasNext: !!r.body.page.next } : null,
  );
  const result = similarPartiesOf(groups, Number.MAX_SAFE_INTEGER);
  return { kind: 'outcome' as const, status: 200, body: result };
}

export function useSimilarParties(d: PartyOnboardingDraft, profile: FirstProfile, enabled: boolean) {
  const words = [
    ...new Set([
      ...similarPartyKeywords(d.name, d.partyId),
      ...similarPartyKeywords(profile.commonName, profile.english),
      ...d.lifetimeNumbers.flatMap((n) => similarPartyKeywords(n.number, '')),
      ...d.externalReferences.flatMap((e) => similarPartyKeywords(e.code, '')),
    ]),
  ];
  const term = enabled ? JSON.stringify(words) : '[]';
  const settled = useSettledKeyword(term);
  const active = enabled && words.length > 0;
  const { answer, retry } = useAnswer([partyAnswersDomain, 'similar-units', settled], () => search(JSON.parse(settled)), {
    enabled: active && term === settled,
  });
  const data = answer?.kind === 'outcome' && active && term === settled ? answer.body : null;
  const matches = (data?.shown ?? []).map((row) => match(d, profile, row)).sort((a, b) => a.rank - b.rank);
  return {
    active,
    matches: matches.slice(0, similarPartiesShown),
    more: data?.more || matches.length > similarPartiesShown,
    pending: active && (term !== settled || !answer),
    unread: active && (data?.unread || (answer !== null && answer.kind !== 'outcome')),
    retry,
  };
}

export function BusinessPartySimilarParties({ result }: { result: ReturnType<typeof useSimilarParties> }) {
  return (
    <CreateSection title="相似单位" icon={Search}>
      <div className="space-y-3 type-body text-idpxyz-breadcrumb" aria-live="polite">
        {result.pending ? (
          '正在查找…'
        ) : result.unread ? (
          <p>
            部分结果未加载。
            <button type="button" className="create-link" onClick={result.retry}>
              重试
            </button>
          </p>
        ) : !result.active ? (
          '输入名称、单位编码或注册号后自动查找。'
        ) : !result.matches.length ? (
          '未找到匹配的单位'
        ) : null}
        {result.matches.map(({ row, why, rank }) => (
          <article key={row.partyId} className="space-y-1 border-b border-idpxyz-border pb-3 last:border-0 last:pb-0">
            <div className="flex items-start gap-2">
              <CompanyLogoMark logo={row.directory?.logo} name={row.partyName} />
              <div className="min-w-0 break-words">
                <div className="type-section text-idpxyz-textBright">{row.partyName}</div>
                <div>{[row.directory?.commonName, row.partyId].filter(Boolean).join(' · ')}</div>
              </div>
            </div>
            <p className={rank <= 2 ? 'font-medium text-idpxyz-text' : ''}>
              {why} · {businessPartyTypeLabel(partyIsOurCompany(row), partyRolesOf(row))}
            </p>
            {row.directory?.country && (
              <div className="break-all font-mono type-caption">{[row.directory.country, ...row.directory.numbers].join(' · ')}</div>
            )}
            <div className="flex flex-wrap gap-3 pt-1">
              <a className="create-link" href={businessPartyObjectHash(row.partyId)}>
                查看单位
              </a>
              {row.status === 'EFFECTIVE' && (
                <a className="create-link" href={businessPartyObjectHash(row.partyId) + '?addRelationship=1'}>
                  添加合作关系
                </a>
              )}
            </div>
          </article>
        ))}
        {result.more && <p>仅显示前 {similarPartiesShown} 家，请补充名称或编码缩小范围。</p>}
      </div>
    </CreateSection>
  );
}
