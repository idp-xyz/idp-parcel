import { pricingAnswersDomain } from '../pricing/pricing-writes';
import { useState, useRef, useEffect } from 'react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { hashWithQueryValue, ADDRESS_KEYWORD_PARAM } from '../../templates/address-query';
import { postMasterData } from '../catalogue-api';
import { formatInstant } from '../moment';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import type { SupplierAgreementRecord } from './api';
import { agreementStartHash } from './AgreementReview';
import { agreementState, attachmentLabels } from './agreement-management';
import { AgreementDiff } from './AgreementDiff';
import { useLoaded } from './PublicationFormFields';
import { everyChannelProduct, everyPriceCard } from './whole-register';
import { planRefs } from './agreement-terms';

const link = (route: string, id: string) => hashWithQueryValue('#/' + route, ADDRESS_KEYWORD_PARAM, id);
const eventNames: Record<string, string> = {
  SUBMITTED: '提交审批',
  RETURNED: '退回修改',
  APPROVED: '批准',
  PUBLISHED: '发布',
  TERMINATED: '提前终止',
};

type RecordProps = { record: SupplierAgreementRecord };
export function AgreementActions({
  record: r,
  refresh,
  onCloseOld,
  issue,
  hasPending,
  latest,
}: RecordProps & { refresh: () => void; onCloseOld?: () => void; issue: string; hasPending: boolean; latest: boolean }) {
  const [modal, show] = useState(false);
  const [basis, setBasis] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const terminate = async () => {
    if (busy || !basis.trim()) return;
    setBusy(true);
    const result = await postMasterData<{ outcome: string; cause?: string }>('/commercial-supplier-agreement-terminations', {
      objectId: r.objectId,
      version: r.version,
      reason: basis.trim(),
    });
    setBusy(false);
    if (result.kind === 'outcome' && result.body.outcome === 'TERMINATED') {
      setFailure('');
      setBasis('');
      show(false);
      refresh();
      return;
    }
    setFailure(result.kind === 'outcome' ? (result.body.cause ?? '终止失败，请刷新记录。') : '未确认终止结果，请刷新后核对。');
  };

  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);
  const jump = (action: 'copy' | 'renew' | 'amend') => {
    setOpen(false);
    window.location.hash = agreementStartHash(action, r);
  };
  return (
    <div
      ref={root}
      className="relative flex shrink-0 items-center gap-1.5"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      {!issue ? (
        <Button variant="default" size="sm" onClick={() => jump('renew')}>
          续签
        </Button>
      ) : null}
      <Button variant="outline" size="sm" onClick={() => jump('copy')}>
        复制为新协议
      </Button>
      <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        更多操作 ⌄
      </Button>
      {open ? (
        <div className="sa-actions">
          {latest && !hasPending && agreementState(r, Date.now()) === '已生效' ? (
            <button onClick={() => jump('amend')}>变更条款并发新版</button>
          ) : null}
          {onCloseOld ? (
            <button
              onClick={() => {
                setOpen(false);
                onCloseOld();
              }}
            >
              按后继版本结束旧版
            </button>
          ) : null}
          {agreementState(r, Date.now()) === '已生效' ? (
            <button
              className="text-idpxyz-danger"
              onClick={() => {
                setOpen(false);
                setFailure('');
                show(true);
              }}
            >
              提前终止
            </button>
          ) : null}
          {issue ? <p className="px-3 py-1 type-caption text-idpxyz-textMuted">{issue}</p> : null}
        </div>
      ) : null}
      <ConfirmDialog
        open={modal}
        renderFooter={confirmDialogFooter}
        tone="warning"
        title={'提前终止 ' + r.objectId + ' · ' + r.version + '？'}
        message="确认后该版本立即停止用于新采购，原有委托、账单和历史依据保留。此操作不可撤销。"
        extraContent={
          <>
            <textarea
              disabled={busy}
              value={basis}
              maxLength={500}
              aria-label="终止依据"
              onChange={(e) => setBasis(e.target.value)}
              placeholder="请填写终止原因或依据（必填）"
              className="w-full rounded border border-idpxyz-border bg-idpxyz-inputBg p-2 type-body"
            />
            {failure ? (
              <p role="alert" className="text-idpxyz-danger">
                {failure}
              </p>
            ) : null}
          </>
        }
        onConfirm={() => {
          if (!basis.trim()) setFailure('请填写终止原因或依据。');
          else void terminate();
        }}
        onCancel={() => {
          if (!busy) show(false);
        }}
        confirmLabel={busy ? '终止中…' : '确认终止'}
        cancelLabel="取消"
      />
    </div>
  );
}
export function AgreementTimeline({ record: r }: RecordProps) {
  const names = useOperatorNames();
  return (
    <section className="space-y-2">
      <h3 className="font-medium">操作记录</h3>
      {r.events?.length ? (
        r.events.map((e, i) => (
          <div key={i} className="flex flex-col gap-0.5 break-words border-l-2 border-idpxyz-border pl-3">
            <div>
              {eventNames[e.action] ?? e.action} · {operatorLabel(e.actor, names) ?? '未记录操作人'}
            </div>
            <time className="type-caption text-idpxyz-textMuted">{formatInstant(e.at)}</time>
            {e.reason ? <p>{e.reason}</p> : null}
          </div>
        ))
      ) : (
        <p>
          发布 · {formatInstant(r.publishedAt)}
          {r.publisher ? ' · ' + operatorLabel(r.publisher, names) : ''}
        </p>
      )}
      {r.selectionEndsAt ? <p>按后续版本截止 · {formatInstant(r.selectionEndsAt)}</p> : null}
      {r.retiredAt ? (
        <p>
          已由 {r.successorVersion} 替代 · {formatInstant(r.retiredAt)}
        </p>
      ) : null}
    </section>
  );
}
export function AgreementHistory({
  record: r,
  records,
  onSelect,
}: RecordProps & { records: SupplierAgreementRecord[]; onSelect: (v: string) => void }) {
  const related = records
    .filter((o) => o.objectId === r.objectId && o.version !== r.version)
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  const [base, select] = useState('');
  const previous =
    related.find((o) => o.version === base) ?? related.find((o) => Date.parse(o.publishedAt) <= Date.parse(r.publishedAt)) ?? related[0];

  return (
    <div className="space-y-4">
      <section>
        <h3 className="mb-2 font-medium">版本历史</h3>
        {[r, ...related]
          .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
          .map((item) => (
            <button
              key={item.version}
              className="flex w-full items-center justify-between gap-3 border-b border-idpxyz-border py-2 text-left text-idpxyz-breadcrumb"
              disabled={item === r}
              onClick={() => onSelect(item.version)}
            >
              <span>
                {item.version} {item === r ? '· 当前查看' : ''}
              </span>
              <span>{agreementState(item, Date.now())}</span>
              <span>{formatInstant(item.publishedAt)} 发布</span>
            </button>
          ))}
      </section>
      {previous ? (
        <details>
          <summary className="cursor-pointer font-medium">版本差异</summary>
          <select
            className="my-2 max-w-full rounded border border-idpxyz-border bg-idpxyz-inputBg p-1"
            value={previous.version}
            aria-label="对比版本"
            onChange={(e) => select(e.target.value)}
          >
            {related.map((o) => (
              <option key={o.version} value={o.version}>
                {o.version}
              </option>
            ))}
          </select>
          <AgreementDiff previous={previous} current={r} />
        </details>
      ) : null}

      <AgreementTimeline record={r} />
    </div>
  );
}
export function AgreementFiles({ record: r }: RecordProps) {
  return (
    <section className="space-y-2">
      <h3 className="font-medium">凭证附件</h3>
      {r.profile?.documents?.length ? (
        r.profile.documents.map((d) => (
          <details key={d.libraryIndex}>
            <summary className="cursor-pointer break-all">
              {attachmentLabels[d.kind]} · {d.fileName}
            </summary>
            <p className="break-all">档案索引 · {d.libraryIndex}</p>
            <p className="break-all font-mono type-caption text-idpxyz-textMuted">SHA-256 · {d.sha256}</p>
          </details>
        ))
      ) : (
        <p className="text-idpxyz-textMuted">未关联归档文件</p>
      )}
    </section>
  );
}
export function AgreementRelated({ record: r }: RecordProps) {
  const pricing = useLoaded(everyPriceCard, { domain: pricingAnswersDomain });
  const products = useLoaded(everyChannelProduct);
  const channels = products?.kind === 'outcome' ? products.body.filter((c) => c.providerPartyId === r.supplier) : [];

  const plans = planRefs(r);
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-medium">关联业务</h3>
      {plans.map((plan) => (
        <a key={plan} className="break-all text-idpxyz-breadcrumb" href={link('price-card-catalog', plan.split('@')[0])}>
          采购价格表 · {plan} ↗
        </a>
      ))}
      {r.supplier ? (
        <a className="text-idpxyz-breadcrumb" href={link('supplier-bills', r.supplier)}>
          按供应商查账单与应付 ↗
        </a>
      ) : null}
      {pricing?.kind === 'outcome'
        ? pricing.body
            .filter(
              (c) =>
                c.direction === 'BUY' &&
                c.scope === (r.agreementScope ?? r.scope) &&
                plans.some((p) => p === c.planId || p === c.planId + '@' + c.planVersion),
            )
            .map((c) => (
              <a
                key={c.planId + '@' + c.planVersion}
                className="break-all text-idpxyz-breadcrumb"
                href={link('pricing-evaluation', c.contentDigest)}
              >
                按价卡查计费记录 · {c.planId}@{c.planVersion} ↗
              </a>
            ))
        : null}
      {channels.map((c) => (
        <a className="text-idpxyz-breadcrumb" key={c.channelProductId} href={link('channel-product-catalog', c.channelProductId)}>
          供应商渠道 · {c.name} ↗
        </a>
      ))}
    </section>
  );
}
