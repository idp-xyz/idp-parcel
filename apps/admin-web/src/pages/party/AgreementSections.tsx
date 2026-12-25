import { pricingAnswersDomain } from '../pricing/pricing-writes';
import { useState } from 'react';
import {
  MoreHorizontal,
  Copy,
  CopyPlus,
  Ban,
  PenLine,
  CalendarCheck,
  History,
  Files,
  ListChecks,
  GitCompare,
  Paperclip,
  FileSignature,
} from 'lucide-react';
import { DropdownMenu, MenuItem, MenuSeparator, MenuLabel, Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { useCopyToClipboard } from './detail-primitives';
import { DetailReadoutCard as Card } from '../../components/DetailReadout';
import { SigningEvidenceSection } from './SigningEvidenceSection';
import { type AgreementDocument, agreementState, attachmentLabels } from './agreement-management';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { hashWithQueryValue, ADDRESS_KEYWORD_PARAM } from '../../templates/address-query';
import { postMasterData } from '../catalogue-api';
import { formatInstant } from '../moment';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { billsHash } from '../supplier-bills/supplier-bills-address';
import type { SupplierAgreementRecord } from './api';
import { channelViewHash } from './channel-workspace-address';
import { agreementStartHash } from './agreement-detail-view';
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
  mayWrite,
  onStart,
}: RecordProps & {
  refresh: () => void;
  onCloseOld?: () => void;
  issue: string;
  hasPending: boolean;
  latest: boolean;
  mayWrite: boolean;
  /** 「供应商与采购」的右栏摆这组动作时接过去：那边还有一份没提交的，打开表单之前先问一句。 */
  onStart?: (action: 'copy' | 'renew' | 'amend') => void;
}) {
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

  const copy = useCopyToClipboard();
  const jump = (action: 'copy' | 'renew' | 'amend') => {
    if (onStart) onStart(action);
    else window.location.hash = agreementStartHash(action, r);
  };
  const active = agreementState(r, Date.now()) === '已生效';
  return (
    <>
      {mayWrite && !issue ? (
        <Button variant="outline" size="sm" className="type-body text-idpxyz-breadcrumb" onClick={() => jump('renew')}>
          <CalendarCheck className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          续签
        </Button>
      ) : null}
      <DropdownMenu
        align="right"
        trigger={
          <Button variant="outline" className="px-2 text-idpxyz-breadcrumb" size="sm" aria-label="更多动作" title="更多动作">
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </Button>
        }
      >
        {mayWrite && issue ? <MenuLabel>{issue}</MenuLabel> : null}
        <MenuItem onSelect={() => copy('协议编号', r.objectId)}>
          <Copy className="mr-2 h-3.5 w-3.5" aria-hidden />
          复制协议编号
        </MenuItem>
        {mayWrite ? (
          <MenuItem onSelect={() => jump('copy')}>
            <CopyPlus className="mr-2 h-3.5 w-3.5" aria-hidden />
            复制为新协议
          </MenuItem>
        ) : null}
        {mayWrite && latest && !hasPending && active ? (
          <MenuItem onSelect={() => jump('amend')}>
            <PenLine className="mr-2 h-3.5 w-3.5" aria-hidden />
            变更条款并发新版
          </MenuItem>
        ) : null}
        {mayWrite && onCloseOld ? (
          <MenuItem onSelect={onCloseOld}>
            <History className="mr-2 h-3.5 w-3.5" aria-hidden />
            按后继版本结束旧版
          </MenuItem>
        ) : null}
        {mayWrite && active ? <MenuSeparator /> : null}
        {mayWrite && active ? (
          <MenuItem
            onSelect={() => {
              setFailure('');
              show(true);
            }}
          >
            <Ban className="mr-2 h-3.5 w-3.5 text-idpxyz-danger" aria-hidden />
            <span className="text-idpxyz-danger">提前终止…</span>
          </MenuItem>
        ) : null}
      </DropdownMenu>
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
    </>
  );
}
export function AgreementTimeline({ record: r }: RecordProps) {
  const names = useOperatorNames();
  return (
    <section className="space-y-2">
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
  base,
  select,
}: RecordProps & { base: string; select: (value: string) => void; records: SupplierAgreementRecord[]; onSelect: (v: string) => void }) {
  const related = records
    .filter((o) => o.objectId === r.objectId && o.version !== r.version)
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));

  const previous =
    related.find((o) => o.version === base) ?? related.find((o) => Date.parse(o.publishedAt) <= Date.parse(r.publishedAt)) ?? related[0];

  return (
    <div className="space-y-3">
      <Card icon={Files} title="版本历史">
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
      </Card>
      {previous ? (
        <Card icon={GitCompare} title="版本差异">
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
        </Card>
      ) : null}

      <Card icon={ListChecks} title="操作记录">
        <AgreementTimeline record={r} />
      </Card>
    </div>
  );
}
export function agreementFilesTab(
  record: Pick<SupplierAgreementRecord, 'objectId' | 'version'>,
  documents: AgreementDocument[] | undefined,
  mayWrite: boolean,
  showRequirement: boolean,
) {
  return {
    id: 'files' as const,
    icon: 'documents' as const,
    label: '凭证与附件',
    count: documents?.length ?? 0,
    countTitle: '归档附件数量',
    content: (
      <div className="space-y-3">
        <Card icon={Paperclip} title="归档附件">
          <AgreementFiles documents={documents} />
        </Card>
        <Card icon={FileSignature} title="签署凭证">
          <SigningEvidenceSection
            kind="SUPPLIER_AGREEMENT"
            objectId={record.objectId}
            version={record.version}
            {...{ documents, mayWrite, showRequirement }}
          />
        </Card>
      </div>
    ),
  };
}
function AgreementFiles({ documents }: { documents?: AgreementDocument[] }) {
  return (
    <section className="space-y-2">
      {documents?.length ? (
        documents.map((d) => (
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
      {plans.map((plan) => (
        <a key={plan} className="break-all text-idpxyz-breadcrumb" href={link('price-card-catalog', plan.split('@')[0])}>
          采购价格表 · {plan} ↗
        </a>
      ))}
      {r.supplier ? (
        <a className="text-idpxyz-breadcrumb" href={billsHash({ keyword: r.supplier })}>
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
        <a className="text-idpxyz-breadcrumb" key={c.channelProductId} href={channelViewHash('providers', { keyword: c.channelProductId })}>
          供应商渠道 · {c.name} ↗
        </a>
      ))}
    </section>
  );
}
