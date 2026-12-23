import { useAnswer } from '../../query/answers';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { factsAgainst, readPrevious, reviewFacts, shellFacts, type ReviewFact } from './approval-queue';
import { DetailRow } from './detail-primitives';
import { partyAnswersDomain } from './party-writes';
import { canonicalDocumentText, draftTechnicalRows, personOf } from './pending-publications';
import type { PublicationDraftRecord } from './publication-draft-api';
import type { NameDirectory } from './ref-links';
import { payloadOfDraft } from './rule-form';

/** 批的人要核对的内容：每一项写了什么，和上一版比动了哪几项。读不出内容的只剩版本壳可列，也没有东西可比。 */
export function DraftReview({ draft, names, operators }: { draft: PublicationDraftRecord; names: NameDirectory; operators: ReadonlyMap<string, string> }) {
  const zone = currentDisplayTimeZone();
  const { kind, objectId, version } = draft;
  const read = useAnswer([partyAnswersDomain, 'publication-draft-previous', kind, objectId, version], async () => ({ kind: 'outcome' as const, status: 200, body: await readPrevious(draft) }), { enabled: draft.readable });
  const previous = read.answer?.kind === 'outcome' ? read.answer.body : null;
  const payload = payloadOfDraft(draft);
  const now = draft.readable ? reviewFacts(payload, zone, names) : shellFacts(payload, names);
  const facts: readonly ReviewFact[] = previous?.on === 'version' ? factsAgainst(now, reviewFacts(previous.payload, zone, names)) : now;
  const changed = facts.filter((f) => f.change).map((f) => f.label);
  const said = !previous
    ? '正在找上一版来比…'
    : previous.on === 'first'
      ? '第一版，没有旧的可比。'
      : previous.on === 'unpublished'
        ? '还没有发布过的旧版，没有可比的。'
      : previous.on === 'unread'
        ? `没有读到上一版${previous.version ? ` ${previous.version} ` : ''}的内容，这里比不出改了什么。`
        : changed.length
          ? `和上一版 ${previous.version} 比，改了 ${changed.length} 项：${changed.join('、')}。`
          : `和上一版 ${previous.version} 一样。`;
  return (
    <div className="space-y-4">
      {draft.readable ? (
        <p role="status" className="type-body text-idpxyz-text">
          {said}
        </p>
      ) : null}
      <dl className="rounded-lg border border-idpxyz-border px-3" aria-label="提交的内容">
        {facts.map((fact) => (
          <DetailRow key={fact.label} label={fact.label}>
            {fact.value}
            {fact.change ? <span className="mt-0.5 block type-body text-[color:var(--ds-status-warning-fg)]">{fact.change}</span> : null}
          </DetailRow>
        ))}
      </dl>
      <dl className="rounded-lg border border-idpxyz-border px-3" aria-label="经手">
        <DetailRow label="提交">
          {personOf(draft.submitter, operators)}，{formatInstant(draft.submittedAt, { timeZone: zone })}
        </DetailRow>
        {draft.approver ? (
          <DetailRow label="批准">
            {personOf(draft.approver, operators)}
            {draft.approvedAt ? `，${formatInstant(draft.approvedAt, { timeZone: zone })}` : ''}
          </DetailRow>
        ) : null}
        {draft.publishedAt ? <DetailRow label="发布">{formatInstant(draft.publishedAt, { timeZone: zone })}</DetailRow> : null}
      </dl>
      {draft.readable ? (
        <details className="type-body">
          <summary className="cursor-pointer text-idpxyz-breadcrumb hover:text-idpxyz-text">提交原文</summary>
          <pre className="mt-1.5 max-h-[50vh] overflow-auto whitespace-pre-wrap break-all rounded border border-idpxyz-border bg-idpxyz-inputBg p-3 font-mono text-idpxyz-text">{canonicalDocumentText(draft.content)}</pre>
        </details>
      ) : null}
      <TechnicalDetails rows={draftTechnicalRows(draft)} />
    </div>
  );
}
