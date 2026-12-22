import { ReceiptText, Handshake, PackageOpen, Scale, Paperclip, Link2, ArrowRight } from 'lucide-react';
import { RecordDetailTabs, type RecordDetailItems } from '../../templates/RecordDetail';
import { AgreementHeader, useAgreementNavigation } from './AgreementHeader';
import { DetailReadoutCard as Card, DetailReadoutGrid as Grid, DetailReadoutField as Field } from '../../components/DetailReadout';
import { StatusPill } from '../../components/StatusPill';
import { Fact, FactStrip, CopyAside, RefText, Instant, statusWordBadge } from './detail-primitives';
import { type AgreementSection, agreementDetailKey, agreementDetailHash } from './agreement-detail-view';
import { keepSupplierAgreementsReturn } from './supplier-agreements-address';
import { planBrief, planRefs, chargeEvents, chargeUnit, pricingMode, chargeSummary } from './agreement-terms';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { agreementDue, agreementEnd, agreementStart, termination, billingReadiness, serviceNames } from './agreement-management';
import { startLabel, endLabel, localClock, midnight } from './agreement-period';
import { AgreementActions, AgreementHistory, AgreementRelated, agreementFilesTab } from './AgreementSections';
import { useEffect } from 'react';
import { useTabViewState } from '../../templates/workspace-view-state';
import { supplierAgreementTechnicalRows, type SupplierAgreementRow } from './supplier-agreement-rows';
import type { SupplierAgreementRecord } from './api';
import { supplierLiabilityLines } from './supplier-liability-terms';
import { useCommercialNameDirectory } from './RefLink';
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
  section,
  compare,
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
  section?: string;
  compare?: string;
  pendingIds: ReadonlySet<string>;
  now: number;
}) {
  const names = useCommercialNameDirectory();
  const { source: r, values: v } = row;
  const [savedBase, setBase] = useTabViewState(agreementDetailKey(r) + '.compare', '');
  const versions = records.filter((o) => o.objectId === r.objectId);
  // 只有同一协议下存在的其他版本才能作为比较基准，地址中的陌生值不写入快照。
  const requested = versions.find((o) => o.version === compare && o.version !== r.version)?.version;
  useEffect(() => {
    if (requested) setBase(requested);
  }, [requested, setBase]);
  const base = requested ?? savedBase;
  const { key, active, change, open } = useAgreementNavigation(r, standalone, section, undefined, base);
  const select = (version: string) => {
    setBase(version);
    if (standalone) window.location.replace(keepSupplierAgreementsReturn(agreementDetailHash(r, active, undefined, version)));
  };

  const plans = planRefs(r);
  const liability = supplierLiabilityLines(r.liability, names.references);
  const due = agreementDue(r, now);
  const hasPending = pendingIds.has(r.objectId);
  const end = termination(r)?.at ?? agreementEnd(r);
  const until = endLabel(end);
  const endsLabel = end && !midnight(localClock(end)) ? '截止时刻' : '有效至（含）';
  const title = r.profile?.name || '供应商协议';
  const fileCount = r.profile?.documents?.length ?? 0;

  const company = v.companyName || r.legalEntity;
  const vendor = v.supplierName || r.supplier;
  const jump = (section: AgreementSection, text: string) => (
    <button
      type="button"
      onClick={() => change(section)}
      className="inline-flex items-center gap-1 type-body text-idpxyz-breadcrumb hover:text-idpxyz-accent"
    >
      {text}
      <ArrowRight aria-hidden size={14} />
    </button>
  );
  const tabs: RecordDetailItems<AgreementSection> = [
    {
      id: 'summary',
      icon: 'summary',
      content: (
        <div className="space-y-3">
          <Card icon={Handshake} title="签约信息">
            <Grid>
              <Field
                label="签约主体"
                value={
                  company ? (
                    <CopyAside name="签约主体" value={company}>
                      {company}
                    </CopyAside>
                  ) : null
                }
              />
              <Field
                label="供应商"
                value={
                  vendor ? (
                    <CopyAside name="供应商" value={vendor}>
                      {vendor}
                    </CopyAside>
                  ) : null
                }
              />
              <Field label="采购服务" value={serviceNames(r.profile?.services)} />
              <Field label="业务范围" value={v.purchaseScope} />
              <Field label="生效日期" value={startLabel(agreementStart(r))} />
              <Field
                label="到期提醒"
                value={end ? (r.profile?.reminderDays === 0 ? '已关闭' : '提前 ' + (r.profile?.reminderDays ?? 30) + ' 天') : '—'}
              />
            </Grid>
          </Card>
          <Card icon={ReceiptText} title="采购与计费" actions={jump('pricing', '查看条款')}>
            <Grid>
              <Field label="价格方式" value={planBrief(plans)} />
              <Field label="采购价格表" value={plans.length ? plans.length + ' 张' : '—'} />
              <Field label="计费条件" wide value={chargeSummary(r)} />
              <Field label="责任与索赔" wide value={liability.length ? '已约定 ' + liability.length + ' 项' : '未约定'} />
            </Grid>
          </Card>
          <Card icon={Paperclip} title="凭证与附件" actions={jump('files', '查看凭证')}>
            <Grid>
              <Field label="归档附件" value={fileCount ? fileCount + ' 份' : '未关联'} />
              <Field label="发布时间" value={<Instant value={r.publishedAt} precision="minute" />} />
            </Grid>
          </Card>
          <TechnicalDetails rows={supplierAgreementTechnicalRows(row)} />
        </div>
      ),
    },
    {
      id: 'pricing',
      icon: ReceiptText,
      label: '采购条款',
      count: plans.length,
      countTitle: '引用的采购价格表数量',
      content: (
        <div className="space-y-3">
          <Card icon={ReceiptText} title="采购价格表" extra={plans.length + ' 张'}>
            {plans.length ? (
              <Grid>
                {plans.map((plan, i) => (
                  <Field
                    key={plan}
                    label={'价格表 ' + (i + 1)}
                    value={
                      <span className="inline-flex flex-wrap items-center gap-x-2">
                        <RefText value={plan.split('@')[0]} name="价格表编号" />
                        <span className="type-body text-idpxyz-breadcrumb">
                          {pricingMode(plan)} {plan.split('@')[1]}
                        </span>
                      </span>
                    }
                  />
                ))}
              </Grid>
            ) : (
              <span className="type-body text-idpxyz-breadcrumb">未指定</span>
            )}
          </Card>
          <Card icon={PackageOpen} title="计费条件">
            {r.chargeConditions?.length ? (
              <Grid>
                {r.chargeConditions.map((c) => (
                  <Field key={c.reason} label={chargeEvents[c.reason] ?? c.reason} value={chargeUnit(c)} />
                ))}
              </Grid>
            ) : (
              <p className="type-value">{billingReadiness(r)}</p>
            )}
          </Card>
          <Card icon={Scale} title="责任与索赔">
            {liability.length ? (
              <ul className="space-y-2 type-value leading-6">
                {liability.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            ) : (
              <span className="type-value text-idpxyz-breadcrumb">未约定</span>
            )}
          </Card>
        </div>
      ),
    },
    agreementFilesTab(r, r.profile?.documents, mayWrite, true),
    {
      id: 'history',
      icon: 'timeline',
      label: '版本与记录',
      count: versions.length || null,
      countTitle: '已发布版本数量',
      content: <AgreementHistory record={r} records={versions} onSelect={onSelect} base={base} select={select} />,
    },
    {
      id: 'related',
      icon: 'related',
      content: (
        <Card icon={Link2} title="关联业务">
          <AgreementRelated record={r} />
        </Card>
      ),
    },
  ];
  return (
    <section className="flex h-full min-h-0 w-full min-w-0 flex-col bg-idpxyz-bg text-idpxyz-text" aria-label={'协议详情 ' + r.objectId}>
      <AgreementHeader
        record={r}
        title={title}
        contract={r.profile?.contractNumber}
        {...{ standalone, open, onClose }}
        status={
          <>
            {statusWordBadge(v.status)}
            {due ? <StatusPill label="即将到期" tone="warn" /> : null}
          </>
        }
        actions={
          <AgreementActions
            record={r}
            refresh={refresh}
            mayWrite={mayWrite && r.contentRegistered}
            onCloseOld={onCloseOld}
            issue={renewalIssue(r, records, pendingIds, now)}
            hasPending={hasPending}
            latest={!versions.some((other) => Date.parse(other.publishedAt) > Date.parse(r.publishedAt))}
          />
        }
        meta={
          hasPending ? (
            <Fact inline label="进度">
              <a className="text-idpxyz-accent" href={pendingPublicationsHash(r.objectId)}>
                查看审批稿
              </a>
            </Fact>
          ) : null
        }
      />
      <FactStrip inline>
        <Fact inline label={endsLabel} title={end}>
          {until}
        </Fact>
        <Fact inline label="计价">
          {v.pricing}
        </Fact>
        <Fact inline label="签署凭证">
          {v.signingEvidence}
        </Fact>
      </FactStrip>
      <RecordDetailTabs items={tabs} active={active} onChange={change} scrollKey={key} />
    </section>
  );
}
