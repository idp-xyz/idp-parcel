import { useEffect, useMemo, useRef, useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { formatInstant } from '../moment';
import { DetailRow } from '../party/detail-primitives';
import { dayText, untilText } from '../party/party-network';
import { inputClass, Sheet } from '../party/party-workspace-parts';
import { registrationGroup, useUnsavedGuard } from '../party/unsaved-guard';
import { technicalRows } from '../settlement/ops-ui';
import { approvePriceCardDraft, publishPriceCardDraft, readPriceCardWorkbook, withdrawPriceCardDraft, type PriceCardDraftRow, type PriceCardOverlap, type PriceCardWorkbook } from './api';
import { workbookToDocument } from './card-form/document';
import type { CardFormState } from './card-form/model';
import { NotRepresentable, workbookAsNewVersion } from './card-form/workbook-to-form';
import { cardChanges } from './price-card-compare';
import { parsePriceCardContent, type PriceCardContentView } from './price-card-content';
import { DraftActionFeedback, PriceCardViewSections, ProblemTable } from './price-card-parts';
import { draftActionNoteOf, draftReferencePayload, priceCardDraftStatusLabels, sortPriceCardProblems, withdrawalReason, type DraftActionNote, type PriceCardDraftAction } from './price-card-import';
import type { PlanLine } from './price-book';
import { priceCardPeriodEnd } from './price-card-list';
import { pricingAnswersDomain } from './pricing-writes';
import { sideNames } from './PriceTree';
import { QuotationSendForm } from './QuotationSendForm';
import { servedProductsLabel, servedProductsText } from './service-products';
import { useChargeCodeCatalogue } from './use-charge-code-catalogue';

/** 一版价卡写了什么，从工作簿读：草稿和册上的都读得到，两边同一种说法才比得了。 */
function useWorkbook(planId: string, version: string, digest: string, enabled: boolean) {
  const { answer } = useAnswer([pricingAnswersDomain, 'price-card-workbook', planId, version, digest], () => readPriceCardWorkbook(planId, version), { enabled });
  const catalogue = useChargeCodeCatalogue();
  const workbook = answer?.kind === 'outcome' && answer.body.outcome === 'WORKBOOK' ? answer.body.workbook : undefined;
  const view = useMemo((): PriceCardContentView | null => {
    if (!workbook) return null;
    try {
      return parsePriceCardContent(workbookToDocument(workbook));
    } catch {
      return null;
    }
  }, [workbook, catalogue]);
  return { asked: answer !== null, workbook, view };
}

/** 没发布的一份：看它写了什么、和上一版差在哪，轮到谁就由谁批准、发布，用不上了就撤下。 */
export function PriceDraftPanel({
  draft,
  line,
  scopeName,
  person,
  mayApprove,
  mayWrite,
  following,
  onDirty,
  onClose,
  onRevise,
  onReupload,
  onPublished,
}: {
  draft: PriceCardDraftRow;
  line: PlanLine;
  scopeName: (scope: string) => string;
  person: (reference: string) => string;
  mayApprove: boolean;
  mayWrite: boolean;
  /** 还有别的等批准的：一共几份，打开下一份。 */
  following?: { count: number; run: () => void };
  onDirty: (dirty: boolean, running?: boolean) => void;
  onClose: () => void;
  onRevise: (state: CardFormState) => void;
  onReupload: () => void;
  onPublished: () => void;
}) {
  const { addToast } = useToast();
  const { id, version } = draft.plan;
  const { content, status } = draft;
  const digest = content?.contentDigest ?? '';
  const own = useWorkbook(id, version, digest, !!content);
  // 最近发布的那一版，不按版本号猜。
  const previous = [...line.versions].filter((v) => v.planVersion !== version).sort((a, b) => Date.parse(b.registeredAt) - Date.parse(a.registeredAt))[0];
  const before = useWorkbook(previous?.planId ?? '', previous?.planVersion ?? '', previous?.contentDigest ?? '', !!content && !!previous);
  const span = (from: string, to?: string) => `${dayText(from)} 起，${untilText(to)}`;
  const products = content ? servedProductsText(content.direction, content.serviceProducts) : null;
  const changes =
    content && previous && own.view && before.view
      ? cardChanges(before.view, own.view, [
          { label: servedProductsLabel, was: servedProductsText(previous.direction, previous.serviceProducts) ?? undefined, now: products ?? undefined },
          { label: '有效期', was: span(previous.effectiveFrom, priceCardPeriodEnd(previous)?.at ?? undefined), now: span(content.startsAt, content.endsAt) },
        ])
      : null;

  const [busy, setBusy] = useState<PriceCardDraftAction | null>(null);
  const [told, setTold] = useState<{ note: DraftActionNote; overlaps?: PriceCardOverlap[] } | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [reason, setReason] = useState('');
  const unsent = reason.trim() !== '';
  useUnsavedGuard(registrationGroup('price-draft-withdrawal'), unsent);
  const [quoting, setQuoting] = useState(false);
  const report = useRef(onDirty);
  report.current = onDirty;
  useEffect(() => {
    report.current(unsent || quoting, busy !== null);
    return () => report.current(false);
  }, [unsent, quoting, busy]);

  /** 答复回来时人还看着这一份才往下带：已经打开别的了，就不把右栏抢回来。 */
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
  const act = async (action: PriceCardDraftAction, why?: string) => {
    setBusy(action);
    setTold(null);
    const payload = draftReferencePayload(draft.plan);
    const answer = action === 'approve' ? await approvePriceCardDraft(payload) : action === 'publish' ? await publishPriceCardDraft(payload) : await withdrawPriceCardDraft({ ...payload, reason: why ?? '' });
    setBusy(null);
    const outcome = answer.kind === 'outcome' ? answer.body.outcome : '';
    const overlaps = answer.kind === 'outcome' ? answer.body.overlaps : undefined;
    if (outcome === 'DRAFT_WITHDRAWN' && action === 'withdraw') {
      setWithdrawing(false);
      setReason('');
      addToast({ type: 'success', title: `${id} ${version} 撤下了`, message: '这个版本号不再用，要用就另录一版' });
    } else if (outcome === 'DRAFT_APPROVED') {
      addToast({ type: 'success', title: `${id} ${version} 批准了`, message: mayWrite ? '接着点「发布」，发布以后才按它算' : '等录入的同事发布，发布以后才按它算' });
      setTold(overlaps?.length ? { note: draftActionNoteOf(action, answer), overlaps } : null);
    } else if (outcome === 'DRAFT_PUBLISHED') {
      const starts = content && Date.parse(content.startsAt) > Date.now() ? `${dayText(content.startsAt)} 起按它算` : '新的单就按它算';
      addToast({ type: 'success', title: `${id} ${version} 发布了`, message: overlaps?.some((o) => o.samePlan) ? `${starts}。旧版还没让位，接着办` : starts });
      if (live.current) onPublished();
    } else setTold({ note: draftActionNoteOf(action, answer), overlaps });
  };
  const revise = (workbook: PriceCardWorkbook) => {
    try {
      onRevise(workbookAsNewVersion(workbook));
    } catch (error) {
      if (!(error instanceof NotRepresentable)) throw error;
      addToast({ type: 'info', title: '这张卡要在表格里改', message: `页面表单填不了它的${error.message}，改好 Excel 再导入，还是这一版` });
    }
  };

  const problems = draft.problems ?? [];
  const cleaned = withdrawalReason(reason);
  const waits = status === 'VALIDATED' && !mayApprove ? '等有价卡审批权限的同事批准。' : status === 'APPROVED' && !mayWrite ? '等录入价卡的同事发布。' : '';
  const pill = { label: priceCardDraftStatusLabels[status] ?? status, tone: status === 'DRAFT' ? ('warn' as const) : status === 'WITHDRAWN' ? ('muted' as const) : ('info' as const) };
  return (
    <>
      <Sheet
        icon={FileSpreadsheet}
        title={id}
        intro={
          <span className="flex flex-wrap items-center gap-2">
            {version}
            <StatusPill label={pill.label} tone={pill.tone} />
          </span>
        }
        onClose={onClose}
      >
        <div className="space-y-5 pb-5">
          {told ? (
            <div role="status" className="type-body">
              <DraftActionFeedback note={told.note} overlaps={told.overlaps} direction={content?.direction} />
            </div>
          ) : null}
          {status === 'DRAFT' ? (
            <section aria-label="要改的地方" className="space-y-2">
              <p className="type-body text-idpxyz-text">{problems.length ? `表格里有 ${problems.length} 处要改，改好再导入一次，还是这一版。` : '检查没有通过，请重新导入。'}</p>
              {problems.length ? <ProblemTable problems={sortPriceCardProblems(problems)} /> : null}
            </section>
          ) : null}
          {content ? (
            <dl className="rounded-lg border border-idpxyz-border px-3" aria-label="这张价卡">
              <DetailRow label="给谁用">{sideNames[content.direction as PlanLine['side']] ?? content.direction}</DetailRow>
              <DetailRow label="业务范围">{scopeName(content.scope)}</DetailRow>
              {products ? <DetailRow label={servedProductsLabel}>{products}</DetailRow> : null}
              <DetailRow label="有效期">
                {dayText(content.startsAt)} 起，{untilText(content.endsAt)}
              </DetailRow>
              {own.view ? (
                <DetailRow label="币种与单位">
                  {own.view.header.currency} · {own.view.header.weightUnit} · {own.view.header.aggregation}
                </DetailRow>
              ) : null}
            </dl>
          ) : null}
          {content ? <Changes asked={before.asked && own.asked} {...{ changes, previous: previous?.planVersion }} /> : null}
          {own.view ? (
            <PriceCardViewSections view={own.view} />
          ) : content ? (
            <p className="type-body text-idpxyz-breadcrumb">{own.asked ? '这份的收费内容没有读出来，请下载原来的表格核对。' : '正在读收费内容…'}</p>
          ) : null}
          {status === 'APPROVED' && content?.direction === 'SELL' && content.contentDigest && mayWrite ? (
            <details className="rounded-lg border border-idpxyz-border px-3 py-2">
              <summary className="cursor-pointer type-body font-medium text-idpxyz-text">先拿这份价给客户报价</summary>
              <QuotationSendForm lane="APPROVED_DRAFT" planId={id} planVersion={version} contentDigest={content.contentDigest} onDirty={setQuoting} />
            </details>
          ) : null}
          <dl className="rounded-lg border border-idpxyz-border px-3" aria-label="经手">
            <DetailRow label="录入">
              {person(draft.submitter)}，{formatInstant(draft.submittedAt)}
              <span className="block type-caption text-idpxyz-breadcrumb">{draft.sourceOrigin === 'FORM' ? '在页面上填的' : `从 ${draft.sourceFile.name} 导入`}</span>
            </DetailRow>
            {draft.approver ? (
              <DetailRow label="批准">
                {person(draft.approver)}
                {draft.approvedAt ? `，${formatInstant(draft.approvedAt)}` : ''}
              </DetailRow>
            ) : null}
            {draft.withdrawnAt ? (
              <DetailRow label="撤下">
                {draft.withdrawnBy ? `${person(draft.withdrawnBy)}，` : ''}
                {formatInstant(draft.withdrawnAt)}
                {draft.withdrawalReason ? <span className="block">{draft.withdrawalReason}</span> : null}
              </DetailRow>
            ) : null}
          </dl>
          <TechnicalDetails
            rows={technicalRows([
              { label: '文件名', value: draft.sourceFile.name },
              { label: '文件指纹', value: draft.sourceFile.sha256 },
              { label: '内容摘要', value: content?.contentDigest },
              { label: '规范化版本', value: content?.canonicalization },
              { label: '状态码', value: status },
              { label: '录入人', value: draft.submitter },
              { label: '批准人', value: draft.approver },
              { label: '撤下人', value: draft.withdrawnBy },
            ])}
          />
        </div>
      </Sheet>
      {status === 'WITHDRAWN' ? null : (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-idpxyz-border px-5 py-3">
          {withdrawing ? (
            <>
              <textarea
                autoFocus
                rows={2}
                aria-label="撤下原因"
                placeholder="为什么不用了；撤下以后这个版本号不再用"
                className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ')}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  setWithdrawing(false);
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!!busy}
                onClick={() => {
                  setWithdrawing(false);
                  setReason('');
                }}
              >
                取消
              </Button>
              <Button type="button" variant="outline" size="sm" disabled={!!busy || cleaned === null} onClick={() => void act('withdraw', cleaned!)}>
                {busy === 'withdraw' ? '撤下中…' : '确认撤下'}
              </Button>
            </>
          ) : (
            <>
              {following ? (
                <Button type="button" variant="ghost" size="sm" className="mr-auto" disabled={!!busy} onClick={following.run}>
                  下一份{following.count > 1 ? `（还有 ${following.count} 份）` : ''}
                </Button>
              ) : null}
              {waits ? <p className="type-body leading-5 text-idpxyz-textMuted">{waits}</p> : null}
              {status === 'DRAFT' && mayWrite ? (
                <Button type="button" variant="default" size="sm" className={primaryActionClass} onClick={onReupload}>
                  重新导入
                </Button>
              ) : null}
              {status === 'VALIDATED' && mayWrite && own.workbook ? (
                <Button type="button" variant="outline" size="sm" disabled={!!busy} title="改好再存，还是这一版" onClick={() => revise(own.workbook!)}>
                  改这一份
                </Button>
              ) : null}
              {status === 'APPROVED' && mayWrite ? (
                <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={() => setWithdrawing(true)}>
                  撤下
                </Button>
              ) : null}
              {status === 'VALIDATED' && mayApprove ? (
                <Button type="button" variant="default" size="sm" className={primaryActionClass} disabled={!!busy} onClick={() => void act('approve')}>
                  {busy === 'approve' ? '批准中…' : '批准'}
                </Button>
              ) : null}
              {status === 'APPROVED' && mayWrite ? (
                <Button type="button" variant="default" size="sm" className={primaryActionClass} disabled={!!busy} onClick={() => void act('publish')}>
                  {busy === 'publish' ? '发布中…' : '发布'}
                </Button>
              ) : null}
            </>
          )}
        </div>
      )}
    </>
  );
}

function Changes({ asked, changes, previous }: { asked: boolean; changes: ReturnType<typeof cardChanges> | null; previous?: string }) {
  if (!previous) return <p role="status" className="type-body text-idpxyz-text">第一版，没有旧的可比。</p>;
  if (!asked) return <p role="status" className="type-body text-idpxyz-breadcrumb">正在和 {previous} 比…</p>;
  if (!changes) return <p role="status" className="type-body text-idpxyz-text">{previous} 的内容没有读出来，这里比不出改了什么。</p>;
  if (!changes.length) return <p role="status" className="type-body text-idpxyz-text">收费内容和 {previous} 一样。</p>;
  return (
    <section aria-label="和上一版比" className="space-y-2">
      <p role="status" className="type-body text-idpxyz-text">
        和 {previous} 比，改了 {changes.length} 项：
      </p>
      <dl className="rounded-lg border border-[color:var(--ds-status-warning-border)] px-3">
        {changes.map((c) => (
          <DetailRow key={c.label} label={c.label}>
            {c.now ?? <span className="text-idpxyz-breadcrumb">去掉了</span>}
            <span className="mt-0.5 block type-body text-[color:var(--ds-status-warning-fg)]">{c.was ? `原来：${c.was}` : '新加的'}</span>
          </DetailRow>
        ))}
      </dl>
    </section>
  );
}
