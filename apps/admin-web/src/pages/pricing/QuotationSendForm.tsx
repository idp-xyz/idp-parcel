import { useEffect, useRef, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { currentDisplayTimeZone } from '../moment';
import { listBusinessParties, listGroupLegalEntities } from '../party/api';
import { registrationGroup, useUnsavedGuard } from '../party/unsaved-guard';
import { readWholeRegister } from '../party/whole-register';
import { quotationHash } from './quotation-address';
import { downloadQuotationWorkbook, sendQuotation, type QuotationSendResponseBody } from './quotation-api';
import type { ApiResult } from '../catalogue-api';
import { OutstandingQuotationsNote } from './OutstandingQuotationsNote';
import { QuotationWriteNote } from './QuotationWriteNote';
import {
  quotationHandOverNote,
  quotationSendOutcomeLabels,
  quotationSendPayload,
  type QuotationPriceLane,
} from './quotation-send';

const fieldClass = 'mt-0.5 w-full rounded border border-idpxyz-border bg-transparent px-2 py-1 type-body text-idpxyz-text';

/**
 * 从已有往来单位和责任法人里选，填有效期与条款后发出。不在这页建档。
 * 发出成功后的下载走再导出，那一次不新增记录。
 */
export function QuotationSendForm({
  lane,
  planId,
  planVersion,
  contentDigest,
  onDirty,
}: {
  lane: QuotationPriceLane;
  planId: string;
  planVersion: string;
  contentDigest: string;
  /** 填了还没发出：换一张、关右栏之前要先问。 */
  onDirty?: (dirty: boolean) => void;
}) {
  const [parties, setParties] = useState<{ id: string; name: string }[]>([]);
  const [entities, setEntities] = useState<{ id: string; name: string }[]>([]);
  const [counterparty, setCounterparty] = useState('');
  const [legalEntity, setLegalEntity] = useState('');
  const [validFrom, setValidFrom] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [terms, setTerms] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [failed, setFailed] = useState<ApiResult<QuotationSendResponseBody> | null>(null);
  const [quotationId, setQuotationId] = useState<string | null>(null);
  const timeZone = currentDisplayTimeZone();
  const unsent = quotationId === null && [counterparty, legalEntity, validFrom, validUntil, terms].some((v) => v.trim() !== '');
  useUnsavedGuard(registrationGroup('quotation-send'), unsent);
  const report = useRef(onDirty);
  report.current = onDirty;
  useEffect(() => {
    report.current?.(unsent);
    return () => report.current?.(false);
  }, [unsent]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [partyAnswer, entityAnswer] = await Promise.all([
        readWholeRegister((after) => listBusinessParties({ pageSize: 200 }, after), (body) => body.parties),
        readWholeRegister((after) => listGroupLegalEntities({ pageSize: 200 }, after), (body) => body.entities),
      ]);
      if (cancelled) return;
      if (partyAnswer.kind === 'outcome') {
        setParties(partyAnswer.body.map((party) => ({ id: party.partyId, name: party.partyName })));
      }
      if (entityAnswer.kind === 'outcome') {
        setEntities(
          entityAnswer.body.map((entity) => ({
            id: entity.legalEntityId,
            name: entity.partyNameKnown ? (entity.partyName ?? entity.legalEntityId) : entity.legalEntityId,
          })),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = async () => {
    setBusy(true);
    setNote(null);
    setFailed(null);
    // 上一条发出的链接与下载不留到这一次的答复旁边：这一次没发出时，它指着的是另一位客户的报价。
    setQuotationId(null);
    const draft = {
      lane,
      planId,
      planVersion,
      contentDigest,
      counterpartyPartyId: counterparty,
      legalEntityId: legalEntity,
      validFrom,
      validUntil,
      terms,
    };
    const answer = await sendQuotation(quotationSendPayload(draft, timeZone));
    setBusy(false);
    if (answer.kind !== 'outcome') {
      setFailed(answer);
      return;
    }
    setNote(quotationSendOutcomeLabels[answer.body.outcome] ?? answer.body.conclusion ?? answer.body.outcome);
    if (answer.body.outcome === 'SENT' && answer.body.quotationId) {
      setQuotationId(answer.body.quotationId);
    }
  };

  const download = async () => {
    if (!quotationId) return;
    setBusy(true);
    const answer = await downloadQuotationWorkbook(quotationId);
    setBusy(false);
    if (answer.kind === 'file') {
      const url = URL.createObjectURL(answer.blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = answer.fileName;
      link.click();
      URL.revokeObjectURL(url);
      return;
    }
    if (answer.kind === 'outcome') {
      const body = answer.body as { conclusion?: string };
      setNote(body.conclusion ?? '这份文件没有再导出');
      return;
    }
    setNote(answer.kind === 'transport' ? answer.message : '这份文件没有再导出');
  };

  return (
    <form
      className="mt-2 flex max-w-md flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h4 className="type-section font-medium text-idpxyz-textBright">报给客户</h4>
      <p className="type-caption text-idpxyz-textMuted">
        把这版价格报给一位客户。客户要先在「往来单位」里建好档。{quotationHandOverNote}
      </p>
      <label className="type-caption text-idpxyz-textMuted">
        客户
        <select className={fieldClass} value={counterparty} required onChange={(event) => setCounterparty(event.target.value)}>
          <option value="">选择客户</option>
          {parties.map((party) => (
            <option key={party.id} value={party.id}>
              {party.name}（{party.id}）
            </option>
          ))}
        </select>
      </label>
      {counterparty ? <OutstandingQuotationsNote counterpartyPartyId={counterparty} planId={planId} /> : null}
      <label className="type-caption text-idpxyz-textMuted">
        由哪家公司报价
        <select className={fieldClass} value={legalEntity} required onChange={(event) => setLegalEntity(event.target.value)}>
          <option value="">选择公司主体</option>
          {entities.map((entity) => (
            <option key={entity.id} value={entity.id}>
              {entity.name}（{entity.id}）
            </option>
          ))}
        </select>
      </label>
      <label className="type-caption text-idpxyz-textMuted">
        从什么时候起有效
        <input className={fieldClass} type="datetime-local" value={validFrom} onChange={(event) => setValidFrom(event.target.value)} />
      </label>
      <label className="type-caption text-idpxyz-textMuted">
        到什么时候为止
        <input className={fieldClass} type="datetime-local" value={validUntil} onChange={(event) => setValidUntil(event.target.value)} />
      </label>
      <p className="type-caption text-idpxyz-textMuted">按当地时间（{timeZone}）填。想让 12 月 31 日整天都有效，就填到 1 月 1 日 00:00。</p>
      <label className="type-caption text-idpxyz-textMuted">
        附加条款
        <textarea className={fieldClass} rows={2} value={terms} onChange={(event) => setTerms(event.target.value)} />
      </label>
      <div className="flex gap-2">
        <Button size="sm" type="submit" className={primaryActionClass} disabled={busy || contentDigest === ''}>
          {busy ? '发出中…' : '发出报价'}
        </Button>
        {quotationId ? (
          <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => void download()}>
            下载报价单
          </Button>
        ) : null}
      </div>
      {note ? (
        <p role="status" className="type-caption text-idpxyz-text">
          {note}
          {quotationId ? (
            <a className="ml-2 text-idpxyz-accent hover:underline" href={quotationHash('#/quotation-sends', quotationId)}>
              查看这条报价
            </a>
          ) : null}
        </p>
      ) : null}
      {failed ? <QuotationWriteNote answer={failed} what="发出" /> : null}
    </form>
  );
}
