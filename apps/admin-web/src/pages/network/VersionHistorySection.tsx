import { useEffect, useState } from 'react';
import { codeStatus } from '../visibility/exception-list';
import { RowStatusPill } from '../visibility/ExceptionDetailPanel';
import { listNetworkCatalog, networkCatalogConditions, type NetworkCatalogFamily, type NetworkVersionRecord } from './api';
import { rangeText } from './network-fields';
import { adjustmentWindowOf, calendarSummaryOf, validityOf, versionWord } from './network-rows';

type History = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; versions: NetworkVersionRecord[]; partial: boolean };

// 一个对象的版本数有限（改一次一版）；读到这么多页还没完就按已读到的列，并说明没列全。
const pageSize = 50;
const maxPages = 4;

/** 认一个对象的那几维：日历按适用对象（类别与编码），其余按编码。 */
function subjectFiltersOf(family: NetworkCatalogFamily, row: NetworkVersionRecord): Record<string, string[]> {
  return family === 'service-calendar' ? { targetKind: [row.targetKind ?? ''], targetCode: [row.targetCode ?? ''] } : { code: [row.code ?? ''] };
}

/** 读这个对象的全部版本；截止了的旧版一并读。 */
async function loadHistory(family: NetworkCatalogFamily, filters: Record<string, string[]>): Promise<History> {
  const versions: NetworkVersionRecord[] = [];
  let after: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const answer = await listNetworkCatalog(networkCatalogConditions(family, { filters, pageSize }), after);
    if (answer.kind !== 'outcome') return { status: 'failed' };
    versions.push(...answer.body.versions);
    after = answer.body.page.next;
    if (after === null) break;
  }
  return { status: 'ready', versions: versions.sort((left, right) => right.version - left.version), partial: after !== null };
}

/**
 * 详情里的「历次版本」：这个对象登过的每一版，新的在上，标出眼前这一版。列表默认只列没截止的版本，旧版的来龙去脉在这里看，
 * 不用把整本册的旧版都摊进列表。
 */
export function VersionHistorySection({ family, row, title = '历次版本' }: { family: NetworkCatalogFamily; row: NetworkVersionRecord; title?: string }) {
  const [history, setHistory] = useState<History>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // 只认对象，不认行对象本身：列表每次渲染都新造行，认行会让详情开着时每敲一个检索字就重读一遍。
  const subject = JSON.stringify(subjectFiltersOf(family, row));
  useEffect(() => {
    let cancelled = false;
    setHistory({ status: 'loading' });
    loadHistory(family, JSON.parse(subject) as Record<string, string[]>).then(
      (loaded) => {
        if (!cancelled) setHistory(loaded);
      },
      () => {
        if (!cancelled) setHistory({ status: 'failed' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [family, subject, attempt]);

  return (
    <section aria-label={title} className="space-y-2">
      <h3 className="type-body font-semibold text-idpxyz-textBright">{title}</h3>
      {history.status === 'loading' ? <p className="text-idpxyz-textMuted">正在读…</p> : null}
      {history.status === 'failed' ? (
        <p className="text-idpxyz-danger">
          没读到这个对象的历次版本。
          <button type="button" className="ml-2 underline" onClick={() => setAttempt((value) => value + 1)}>
            重试
          </button>
        </p>
      ) : null}
      {history.status === 'ready' ? (
        <ol className="space-y-1">
          {history.versions.map((version, index) => {
            const adjustment = family === 'availability-adjustment';
            const from = adjustment ? version.effectiveAt : version.effectiveFrom;
            const to = adjustment ? version.liftedAt : version.effectiveTo;
            // 停运与恢复的当前陈述是最大的那一版，更早的各版已被它接替，不再按自己的起止说状态（列表的「已截止」同此）。
            const superseded = adjustment && index > 0 ? history.versions[0].version : null;
            const validity = superseded !== null ? null : adjustment ? adjustmentWindowOf(from, to, new Date()) : validityOf(from, to, new Date());
            const current = version.version === row.version;
            return (
              <li
                key={version.version}
                aria-current={current ? 'true' : undefined}
                className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-1.5 ${current ? 'border-idpxyz-accent' : 'border-idpxyz-border'}`}
              >
                <span className="font-semibold text-idpxyz-textBright">{versionWord(version.version)}</span>
                {validity ? <RowStatusPill status={codeStatus(validity)} /> : null}
                {superseded !== null ? <span className="type-caption text-idpxyz-textMuted">已被{versionWord(superseded)}接替</span> : null}
                <span className="type-body">{rangeText(from, to)}</span>
                {family === 'service-calendar' ? <span className="type-body">{calendarSummaryOf(version)}</span> : null}
                {current && history.versions.length > 1 ? <span className="type-caption text-idpxyz-textMuted">（眼前这一版）</span> : null}
              </li>
            );
          })}
        </ol>
      ) : null}
      {history.status === 'ready' && history.partial ? <p className="type-caption">版本太多，只列了最新的 {history.versions.length} 版。</p> : null}
    </section>
  );
}
