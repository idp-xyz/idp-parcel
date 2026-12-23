import { ListChecks, ClipboardList, GitCompare, PenLine } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { RecordDetailTabs, type RecordDetailItems } from '../../templates/RecordDetail';
import { DetailReadoutCard as Card, DetailReadoutGrid as Grid, DetailReadoutField as Field } from '../../components/DetailReadout';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { AgreementHeader, useAgreementNavigation } from './AgreementHeader';
import { agreementStartHash, agreementDetailHash, reviewBackLabel, type AgreementSection, type ReviewOrigin } from './agreement-detail-view';
import { approvalLabel, draftFacts, draftTechnicalRows, canonicalDocumentText } from './pending-publications';
import { Fact, FactStrip } from './detail-primitives';
import { periodText } from './agreement-period';
import { agreementFilesTab } from './AgreementSections';
import { AgreementOverlap } from './AgreementOverlap';
import { agreementKnownVersions } from './known-versions';
import { shortPrincipalRef } from '../../components/principal-ref';
import { useMayWriteRegistry } from '../use-operator-grants';
import { currentDisplayTimeZone } from '../moment';
import { agreementFacts as agreementReviewFacts } from './publication-body-summary';
import type { PublicationDraftRecord, SupplierAgreementBodyPayload } from './publication-draft-api';
import { useCommercialNameDirectory } from './RefLink';
import { draftRecord } from './agreement-management';
import { AgreementDiff } from './AgreementDiff';
import { useLoaded } from './PublicationFormFields';
import { everySupplierAgreement } from './whole-register';

export function AgreementReview({
  draft,
  onClose,
  section,
  origin,
  standalone,
  hold,
  operators,
}: {
  draft: PublicationDraftRecord;
  onClose: () => void;
  section?: string;
  origin: ReviewOrigin;
  standalone: boolean;
  hold: string;
  operators: ReadonlyMap<string, string>;
}) {
  const { key, active, change, open } = useAgreementNavigation(draft, standalone, section, origin);
  const mayWrite = useMayWriteRegistry();
  const names = useCommercialNameDirectory();
  const body = (draft.content as { supplierAgreement?: SupplierAgreementBodyPayload } | undefined)?.supplierAgreement;
  const all = useLoaded(everySupplierAgreement);
  const previous =
    all?.kind === 'outcome'
      ? all.body
          .filter((r) => r.objectId === draft.objectId && r.version !== draft.version)
          .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))[0]
      : undefined;
  const current = draftRecord(draft);
  const zone = currentDisplayTimeZone();
  const summary = draftFacts(draft, zone, operators, 'panel');
  const terms = agreementReviewFacts({ ...draft, references: undefined, supplierAgreement: body }, zone, names, 'panel');
  const grid = (facts: typeof terms) => (
    <Grid>
      {facts.map((f, i) => (
        <Field key={f.label + i} label={f.label} value={f.value} />
      ))}
    </Grid>
  );
  const items: RecordDetailItems<AgreementSection> = [
    {
      id: 'summary',
      icon: 'summary',
      content: (
        <div className="space-y-3">
          {all && all.kind !== 'outcome' ? (
            <p role="status" className="type-body text-idpxyz-text">
              没有读到这份协议的其他版本，这里比不出改了什么、有效期撞没撞上。
            </p>
          ) : null}
          <AgreementOverlap known={all?.kind === 'outcome' ? agreementKnownVersions({ agreements: all.body }) : null} payload={draft} />
          {previous && current ? (
            <Card icon={GitCompare} title="版本差异">
              <AgreementDiff renewal previous={previous} current={current} />
            </Card>
          ) : null}
          <Card icon={ClipboardList} title="协议条款">
            {grid([{ label: '业务范围', value: names.scopes.get(draft.scope) ?? draft.scope }, ...terms])}
          </Card>
          <Card icon={ListChecks} title="审批记录">
            {grid(summary)}
          </Card>
          <details className="type-body">
            <summary className="cursor-pointer text-idpxyz-breadcrumb">技术详情 · 提交原文</summary>
            <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap break-all p-3">{canonicalDocumentText(draft.content)}</pre>
          </details>
          <TechnicalDetails rows={draftTechnicalRows(draft)} />
        </div>
      ),
    },
    agreementFilesTab(draft, body?.profile?.documents, mayWrite && draft.status === 'APPROVED', false),
  ];
  const mayRevise = mayWrite && draft.status === 'PENDING_APPROVAL';
  return (
    <>
      <AgreementHeader
        record={draft}
        title={body?.profile?.name || '供应商协议'}
        contract={body?.profile?.contractNumber}
        {...{ onClose, open, standalone }}
        backLabel={reviewBackLabel(origin)}
        status={<StatusPill code={draft.status} label={approvalLabel(draft)} />}
        actions={
          mayRevise ? (
            <Button
              size="sm"
              variant="outline"
              className="type-body text-idpxyz-breadcrumb"
              onClick={() => {
                window.location.hash = agreementStartHash('revise', draft);
              }}
            >
              <PenLine aria-hidden size={14} className="mr-1.5" />
              修改并重新提交
            </Button>
          ) : draft.status === 'PUBLISHED' ? (
            <a className="type-body text-idpxyz-accent" href={agreementDetailHash(draft, 'summary')}>
              查看已发布协议
            </a>
          ) : null
        }
      />
      <FactStrip inline>
        <Fact inline label="有效期">
          {periodText(draft.effectiveStartsAt, draft.effectiveEndsAt)}
        </Fact>
        <Fact inline label="提交人">
          {operators.get(draft.submitter) ?? shortPrincipalRef(draft.submitter)}
        </Fact>
      </FactStrip>
      {draft.returnReason || hold ? (
        <p role="status" className="mx-5 mt-2 max-h-24 overflow-auto break-words type-body text-idpxyz-breadcrumb">
          {draft.returnReason ? '退回意见 · ' + draft.returnReason : hold}
        </p>
      ) : null}
      <RecordDetailTabs items={items} active={active} onChange={change} scrollKey={key} />
    </>
  );
}
