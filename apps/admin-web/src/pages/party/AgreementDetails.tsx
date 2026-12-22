import { useState } from 'react';
import { Button, Tabs, TabsList, TabsTrigger, TabsContent } from '@idpxyz/ui-primitives';
import { ExternalLink, X, ArrowLeft } from 'lucide-react';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { statusWordBadge } from './detail-primitives';
import { agreementDue, agreementEnd, agreementStart, termination, billingReadiness, serviceNames } from './agreement-management';
import { periodText } from './agreement-period';
import { planRefs, chargeText, pricingMode, chargeSummary } from './agreement-terms';
import { AgreementActions, AgreementHistory, AgreementRelated, AgreementFiles } from './AgreementSections';
import { SigningEvidenceSection } from './SigningEvidenceSection';
import { supplierAgreementTechnicalRows, type SupplierAgreementRow } from './supplier-agreement-rows';
import type { SupplierAgreementRecord } from './api';
import { supplierLiabilityLines } from './supplier-liability-terms';
import { useCommercialNameDirectory } from './RefLink';
import { versionObjectHash } from './version-object-address';
import { renewalIssue } from './agreement-options';
import { pendingPublicationsHash } from './publication-draft-flow';

export function AgreementDetails({
  row,
  records,
  mayWrite,
  refresh,
  onClose,
  onCloseOld,
  onSelect,
  standalone = false,
  pendingIds,
  now,
}: {
  row: SupplierAgreementRow;
  records: SupplierAgreementRecord[];
  mayWrite: boolean;
  refresh: () => void;
  onClose: () => void;
  onCloseOld?: () => void;
  onSelect: (version: string) => void;
  standalone?: boolean;
  pendingIds: ReadonlySet<string>;
  now: number;
}) {
  const [tab, setTab] = useState('summary');
  const names = useCommercialNameDirectory();
  const r = row.source,
    v = row.values;
  const ref = versionObjectHash('supplier-agreements', r.objectId, r.version);
  const plans = planRefs(r);
  const liability = supplierLiabilityLines(r.liability, names.references);
  const due = agreementDue(r, now);
  const hasPending = pendingIds.has(r.objectId);
  return (
    <section className={'sa-detail ' + (standalone ? 'sa-standalone' : '')} aria-label={'协议详情 ' + r.objectId}>
      <header>
        <div className="flex items-center gap-2">
          {standalone ? (
            <Button size="sm" variant="ghost" onClick={onClose}>
              <ArrowLeft size={15} />
              返回列表
            </Button>
          ) : null}
          <h2 className="min-w-0 flex-1 break-words type-title font-semibold text-idpxyz-textBright">{r.profile?.name || r.objectId}</h2>
          {!standalone ? (
            <>
              <Button
                size="icon"
                variant="ghost"
                aria-label="打开完整详情"
                onClick={() => {
                  window.location.hash = ref;
                }}
              >
                <ExternalLink size={16} />
              </Button>
              <Button size="icon" variant="ghost" aria-label="关闭详情" onClick={onClose}>
                <X size={16} />
              </Button>
            </>
          ) : null}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <span className="type-body text-idpxyz-textMuted">
            {r.objectId} · {r.version}
          </span>
          {statusWordBadge(v.status)}
          {due ? <span className="sa-alert">即将到期</span> : null}
          {hasPending ? (
            <a className="text-idpxyz-breadcrumb" href={pendingPublicationsHash(r.objectId)}>
              查看审批稿 →
            </a>
          ) : null}
          {mayWrite && r.contentRegistered ? (
            <div className="ml-auto">
              <AgreementActions
                record={r}
                refresh={refresh}
                onCloseOld={onCloseOld}
                issue={renewalIssue(r, records, pendingIds, now)}
                hasPending={hasPending}
                latest={!records.some((other) => other.objectId === r.objectId && Date.parse(other.publishedAt) > Date.parse(r.publishedAt))}
              />
            </div>
          ) : null}
        </div>
      </header>
      <Tabs className="flex min-h-0 flex-1 flex-col gap-0" value={tab} onValueChange={setTab}>
        <TabsList className="mx-4 h-10 shrink-0 gap-4 overflow-x-auto">
          <TabsTrigger value="summary">协议概览</TabsTrigger>
          <TabsTrigger value="pricing">采购条款</TabsTrigger>
          <TabsTrigger value="files">凭证与附件</TabsTrigger>
          <TabsTrigger value="history">版本与记录</TabsTrigger>
        </TabsList>
        <div className="min-h-0 flex-1 overflow-auto" key={tab}>
          <TabsContent value="summary" className="sa-section">
            <dl className="sa-terms">
              <dt>签约主体</dt>
              <dd>{v.companyName || r.legalEntity || '—'}</dd>
              <dt>供应商</dt>
              <dd>{v.supplierName || r.supplier || '—'}</dd>
              <dt>有效期</dt>
              <dd>{periodText(agreementStart(r), termination(r)?.at ?? agreementEnd(r))}</dd>
              <dt>采购服务</dt>
              <dd>{serviceNames(r.profile?.services) || '未指定'}</dd>
              <dt>业务范围</dt>
              <dd>{v.purchaseScope}</dd>
              <dt>外部合同号</dt>
              <dd>{v.external}</dd>
              {agreementEnd(r) ? (
                <>
                  <dt>到期提醒</dt>
                  <dd>{r.profile?.reminderDays === 0 ? '已关闭' : '提前 ' + (r.profile?.reminderDays ?? 30) + ' 天'}</dd>
                </>
              ) : null}
            </dl>
            <div className="sa-group">
              <button type="button" className="sa-jump" onClick={() => setTab('pricing')}>
                采购条款 <span>{v.pricing} →</span>
              </button>
              <p className="mt-1 break-words text-idpxyz-textMuted">{chargeSummary(r)}</p>
              <button type="button" className="sa-jump mt-3" onClick={() => setTab('files')}>
                签署凭证 <span>{v.signingEvidence} →</span>
              </button>
            </div>
            <div className="sa-group">
              <AgreementRelated record={r} />
            </div>
            <TechnicalDetails rows={supplierAgreementTechnicalRows(row)} />
          </TabsContent>
          <TabsContent value="pricing" className="sa-section">
            <h3>采购价格表 · {plans.length} 张</h3>
            <p className="mt-1 text-idpxyz-breadcrumb">{v.pricing}</p>
            {plans.map((plan) => (
              <div key={plan} className="flex justify-between gap-2 border-b border-idpxyz-border py-2">
                <span className="break-all">{plan.split('@')[0]}</span>
                <span className="shrink-0">
                  {pricingMode(plan)} {plan.split('@')[1]}
                </span>
              </div>
            ))}
            <div className="sa-group">
              <h3>计费条件</h3>
              {r.chargeConditions?.length ? (
                r.chargeConditions.map((c) => (
                  <p key={c.reason} className="mt-2">
                    {chargeText(c)}
                  </p>
                ))
              ) : (
                <p className="mt-2">{billingReadiness(r)}</p>
              )}
            </div>
            <div className="sa-group">
              <h3>责任与索赔</h3>
              {liability.length ? (
                liability.map((line, i) => (
                  <p key={i} className="mt-2">
                    {line}
                  </p>
                ))
              ) : (
                <p className="mt-2">未约定</p>
              )}
            </div>
          </TabsContent>
          <TabsContent value="files" className="sa-section">
            <AgreementFiles record={r} />
            <div className="sa-group">
              <h3>签署凭证</h3>
              <SigningEvidenceSection
                kind="SUPPLIER_AGREEMENT"
                objectId={r.objectId}
                version={r.version}
                documents={r.profile?.documents}
                mayWrite={mayWrite}
              />
            </div>
          </TabsContent>
          <TabsContent value="history" className="sa-section">
            <AgreementHistory record={r} records={records} onSelect={onSelect} />
          </TabsContent>
        </div>
      </Tabs>
    </section>
  );
}
