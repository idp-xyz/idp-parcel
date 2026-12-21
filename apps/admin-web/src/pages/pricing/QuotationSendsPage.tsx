import { useTabViewState } from '../../templates/workspace-view-state';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { EmptyState, LoadingState, OperatorRefusalNote, OperatorRefusalState, TechnicalDetails, UnconfiguredState, httpRows } from '../../components/states';
import { moduleInfoById } from '../../navigation';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { useMayWriteRegistry } from '../use-operator-grants';
import { downloadQuotationWorkbook, listQuotationSends, readQuotationSend, recordQuotationReply, registerQuotationPublicationRequirement, type QuotationSendBody, type QuotationSendDetailBody, type QuotationSendListBody } from './quotation-api';
import type { ApiResult } from '../catalogue-api';
import { publishPriceCardDraft } from './api';
import { priceCardPublicationOutcomeLabels } from './price-card-import';
import { labelOf, problemNote } from './presentation';
import { quotationDeliveryNote } from './quotation-send';
import { quotationReadingLabels, quotationReplyOutcomeLabels, quotationReplyPayload } from './quotation-reply';
import {
  quotationCanPublish,
  quotationEffectivenessLines,
  quotationNextStepText,
  quotationPublicationRequirementOutcomeLabels,
  quotationPublicationRequirementText,
} from './quotation-effectiveness';

const info = moduleInfoById['quotation-sends'];

/** 写口答案区：操作者被拒（401/403）按行内一句呈现，与同族页一致；传输与其余各格照旧一句中性话。 */
function writeNote(answer: ApiResult<unknown>, what: string, fallback: string): ReactNode {
  if (answer.kind === 'transport') return answer.message;
  if (answer.kind === 'loginRequired' || answer.kind === 'notGranted') {
    return <OperatorRefusalNote kind={answer.kind} what={what} />;
  }
  return fallback;
}

/** 发出记录的列表与详情。详情上再下载同一份文件，不新增记录。 */
export function QuotationSendsPage() {
  const [list, setList] = useState<ApiResult<QuotationSendListBody> | null>(null);
  const [note, setNote] = useState(quotationDeliveryNote);
  const [selectedId, select] = useTabViewState<string | null>('quotation-sends.selected', null);
  const restore = useRef(selectedId);
  const request = useRef(0);
  const [selected, setSelected] = useState<QuotationSendBody | null>(null);
  const [detail, setDetail] = useState<QuotationSendDetailBody | null>(null);
  const [message, setMessage] = useState<ReactNode | null>(null);
  const [decision, setDecision] = useState<'ACCEPTED' | 'REJECTED'>('ACCEPTED');
  const [repliedAt, setRepliedAt] = useState('');
  const [evidenceIndex, setEvidenceIndex] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [requiresAcceptance, setRequiresAcceptance] = useState(false);
  const mayWrite = useMayWriteRegistry();

  const load = useCallback(async () => {
    const answer = await listQuotationSends();
    // 各格各说各的话：没有授予、未配置、需要登录不是「没有记录」；空态只在读成功且真没有时摆（验收台账 UI/UX 规则）。
    setList(answer);
    if (answer.kind === 'outcome') {
      setNote(answer.body.deliveryNote || quotationDeliveryNote);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const open = async (quotationId: string) => {
    const current = ++request.current;
    const answer = await readQuotationSend(quotationId);
    if (request.current !== current) return;
    if (answer.kind !== 'outcome' || !answer.body.send) {
      setMessage(answer.kind === 'outcome' ? answer.body.deliveryNote : '这一条没有读回来');
      select(null);
      setSelected(null);
      setDetail(null);
      return;
    }
    select(quotationId);
    setSelected(answer.body.send);
    setDetail(answer.body);
    setNote(answer.body.deliveryNote);
  };

  const download = async () => {
    if (!selected) return;
    const answer = await downloadQuotationWorkbook(selected.quotationId);
    if (answer.kind !== 'file') {
      setMessage(answer.kind === 'outcome' ? '这份文件没有再导出' : answer.kind === 'transport' ? answer.message : '这份文件没有再导出');
      return;
    }
    const url = URL.createObjectURL(answer.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = answer.fileName;
    link.click();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    if (list?.kind !== 'outcome' || !restore.current) return;
    const id = restore.current;
    restore.current = null;
    if (list.body.items.some(item => item.quotationId === id)) void open(id);
    else select(null);
  }, [list]);

  const empty = list?.kind === 'outcome' && list.body.items.length === 0;
  return (
    <section className="flex h-full flex-col gap-4 overflow-auto p-5" aria-label={info.title}>
      <header>
        <h1 className="type-title font-semibold text-idpxyz-textBright">{info.title}</h1>
        <p className="type-body text-idpxyz-textMuted">{info.summary}</p>
        <p className="type-caption text-idpxyz-textMuted">{note}</p>
      </header>
      {message ? (
        <div role="status" className="type-body text-idpxyz-text">
          {message}
        </div>
      ) : null}
      <div className={empty && !selected ? 'min-h-0 flex-1' : 'grid gap-4 lg:grid-cols-2'}>
        {list === null ? (
          <LoadingState label="正在读发出记录" />
        ) : empty ? (
          <EmptyState
            compact={!!selected}
            title="还没有发出记录"
            description="从价格表发出报价后，可以在这里下载报价单、记录客户答复。"
            action={<a className="type-body text-idpxyz-accent hover:underline" href="#/price-card-catalog">查看价格表</a>}
          />
        ) : list.kind === 'outcome' ? (
          <ul className="divide-y divide-idpxyz-border rounded border border-idpxyz-border">
            {list.body.items.map((item) => (
              <li key={item.quotationId}>
                <button type="button" className="w-full px-3 py-2 text-left hover:bg-idpxyz-hover" onClick={() => void open(item.quotationId)}>
                  <div className="font-mono text-idpxyz-textBright">{item.quotationId}</div>
                  <div className="type-caption text-idpxyz-textMuted">
                    {item.counterpartyName} · {item.planId} {item.planVersion}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        ) : list.kind === 'unconfigured' ? (
          <UnconfiguredState facts={{ owner: info.owner, endpoint: 'GET /commercial-quotation-sends' }} />
        ) : list.kind === 'loginRequired' || list.kind === 'notGranted' ? (
          <OperatorRefusalState kind={list.kind} facts={{ owner: info.owner, endpoint: 'GET /commercial-quotation-sends' }} />
        ) : list.kind === 'callerProblem' ? (
          <div className="type-body text-idpxyz-danger">
            <p>
              发出记录没有读回来：{problemNote(list.code)}
              {list.detail ? ` ${list.detail}` : ''}
            </p>
            <TechnicalDetails rows={httpRows(list.status, list.code)} className="mt-1 text-idpxyz-text" />
          </div>
        ) : list.kind === 'noAnswer' ? (
          <div className="type-body text-idpxyz-danger">
            <p>这次没读回发出记录：{problemNote(list.code)}；重试是安全的，不会改动任何记录。</p>
            <TechnicalDetails rows={httpRows(list.status, list.code)} className="mt-1 text-idpxyz-text" />
          </div>
        ) : (
          <div className="type-body text-idpxyz-danger">
            <p>连不上系统，没能读出发出记录（{list.message}）；检查网络后重试。</p>
          </div>
        )}
        {selected ? (
          <article className="space-y-2 rounded border border-idpxyz-border p-3" aria-label={`报价 ${selected.quotationId}`}>
            <h2 className="font-mono text-idpxyz-textBright">{selected.quotationId}</h2>
            <p>相对方 {selected.counterpartyName}</p>
            <p>公司主体 {selected.legalEntityName}</p>
            <p>
              有效期 {formatInstant(selected.validFrom)} 至 {formatInstant(selected.validUntil)}（终点不含）
            </p>
            <p>条款 {selected.terms === '' ? '没有另加条款' : selected.terms}</p>
            <p className="type-caption text-idpxyz-textMuted">{quotationDeliveryNote}</p>
            <p>读法 {quotationReadingLabels[detail?.reading ?? ''] ?? '待读'}</p>
            <p>{quotationPublicationRequirementText(detail?.publicationRequirement)}</p>
            {detail ? (
              <ul>
                {quotationEffectivenessLines(detail).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : null}
            {detail?.effectivenessNextStep ? <p>生效 {quotationNextStepText(detail.effectivenessNextStep)}</p> : null}
            {mayWrite && detail?.publicationRequirement !== 'REQUIRED' && detail?.publicationRequirement !== 'NOT_REQUIRED' ? (
              <div className="space-y-2">
                <label className="inline-flex items-center gap-2">
                  <input type="checkbox" checked={requiresAcceptance} onChange={(event) => setRequiresAcceptance(event.target.checked)} />
                  有发出记录的草稿，发布要以一条有效接受为前提
                </label>
                <Button
                  size="sm"
                  onClick={() => {
                    void registerQuotationPublicationRequirement(requiresAcceptance).then((answer) => {
                      setMessage(
                        answer.kind === 'outcome'
                          ? (quotationPublicationRequirementOutcomeLabels[answer.body.outcome] ?? answer.body.outcome)
                          : writeNote(answer, '登记要求', '没有登记'),
                      );
                      void open(selected.quotationId);
                    });
                  }}
                >
                  登记要求
                </Button>
              </div>
            ) : null}
            {detail && quotationCanPublish({
              lane: selected.lane,
              scopeNamed: detail.scopeNamed,
              priceOnRegister: detail.priceOnRegister,
              referencedDraftWithdrawn: detail.referencedDraftWithdrawn,
            }) ? (
              <Button
                size="sm"
                onClick={() => {
                  void publishPriceCardDraft({
                    planId: selected.planId,
                    planVersion: selected.planVersion,
                    publicationBasis: selected.quotationId,
                  }).then((answer) => {
                    setMessage(
                      answer.kind === 'outcome'
                        ? `发布：${labelOf(priceCardPublicationOutcomeLabels, answer.body.outcome)}`
                        : writeNote(answer, '发布这张价卡', '没有发布'),
                    );
                    void open(selected.quotationId);
                  });
                }}
              >
                发布这张价卡
              </Button>
            ) : null}
            {detail?.conclusion ? <p>{detail.conclusion}</p> : null}
            {detail?.reply ? (
              <p>
                答复 {quotationReadingLabels[detail.reply.decision] ?? detail.reply.decision}，客户时刻 {formatInstant(detail.reply.repliedAt)}，证据{' '}
                {detail.reply.evidenceIndex}
              </p>
            ) : (
              <form
                className="space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const payload = quotationReplyPayload(
                    {
                      quotationId: selected.quotationId,
                      decision,
                      repliedAt,
                      evidenceIndex,
                      rejectionReason,
                      contentDigest: selected.contentDigest,
                    },
                    currentDisplayTimeZone(),
                  );
                  if (!payload.repliedAt || payload.evidenceIndex.trim() === '') {
                    setMessage(quotationReplyOutcomeLabels.NOT_ACCEPTED);
                    return;
                  }
                  void recordQuotationReply(payload).then((answer) => {
                    if (answer.kind !== 'outcome') {
                      setMessage(writeNote(answer, '代录答复', '没有记下'));
                      return;
                    }
                    setMessage(quotationReplyOutcomeLabels[answer.body.outcome] ?? answer.body.conclusion ?? answer.body.outcome);
                    void open(selected.quotationId);
                  });
                }}
              >
                <label className="block type-caption text-idpxyz-textMuted">
                  客户答复时刻（按当地时间 {currentDisplayTimeZone()} 填）
                  <input
                    className="mt-0.5 w-full rounded border border-idpxyz-border bg-transparent px-2 py-1"
                    type="datetime-local"
                    value={repliedAt}
                    onChange={(event) => setRepliedAt(event.target.value)}
                    required
                  />
                </label>
                <label className="block type-caption text-idpxyz-textMuted">
                  证据索引
                  <input className="mt-0.5 w-full rounded border border-idpxyz-border bg-transparent px-2 py-1" value={evidenceIndex} onChange={(event) => setEvidenceIndex(event.target.value)} required />
                </label>
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant={decision === 'ACCEPTED' ? 'default' : 'outline'} onClick={() => setDecision('ACCEPTED')}>
                    接受
                  </Button>
                  <Button type="button" size="sm" variant={decision === 'REJECTED' ? 'default' : 'outline'} onClick={() => setDecision('REJECTED')}>
                    拒绝
                  </Button>
                </div>
                {decision === 'REJECTED' ? (
                  <label className="block type-caption text-idpxyz-textMuted">
                    拒绝原因，可以空着
                    <input className="mt-0.5 w-full rounded border border-idpxyz-border bg-transparent px-2 py-1" value={rejectionReason} onChange={(event) => setRejectionReason(event.target.value)} />
                  </label>
                ) : null}
                <Button size="sm" type="submit">
                  代录答复
                </Button>
              </form>
            )}
            <Button size="sm" variant="outline" onClick={() => void download()}>
              再下载同一份文件
            </Button>
          </article>
        ) : null}
      </div>
    </section>
  );
}
