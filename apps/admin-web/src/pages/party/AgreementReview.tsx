import { AgreementOverlap } from './AgreementOverlap';
import { agreementKnownVersions } from './known-versions';
import { SigningEvidenceSection } from './SigningEvidenceSection';
import { useMayWriteRegistry } from '../use-operator-grants';
import { hashWithQueryValue } from '../../templates/address-query';
import { currentDisplayTimeZone } from '../moment';
import { FactList } from './PublicationAnswerNotes';
import { supplierAgreementsViewHash } from './supplier-agreements-address';
import { publicationBodySummary } from './publication-body-summary';
import type { PublicationDraftRecord, SupplierAgreementBodyPayload } from './publication-draft-api';
import { useCommercialNameDirectory } from './RefLink';
import { draftRecord } from './agreement-management';
import { AgreementDiff } from './AgreementDiff';
import { useLoaded } from './PublicationFormFields';
import { everySupplierAgreement } from './whole-register';

export type AgreementMode = 'copy' | 'renew' | 'revise' | 'amend';
export function agreementStartHash(mode: AgreementMode, source: { objectId: string; version: string }) {
  const base = supplierAgreementsViewHash('#/supplier-agreements', 'publish');
  return hashWithQueryValue(hashWithQueryValue(hashWithQueryValue(base, 'mode', mode), 'from', source.objectId), 'version', source.version);
}
export function AgreementReview({ draft }: { draft: PublicationDraftRecord }) {
  const mayWrite = useMayWriteRegistry();
  const names = useCommercialNameDirectory();
  const body = (draft.content as { supplierAgreement?: SupplierAgreementBodyPayload } | undefined)?.supplierAgreement;
  const all = useLoaded(everySupplierAgreement);
  const previous =
    all?.kind === 'outcome'
      ? all.body.filter((r) => r.objectId === draft.objectId).sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))[0]
      : undefined;
  const current = draftRecord(draft);
  if (!body) return null;
  return (
    <section className="flex flex-col gap-3">
      <h3 className="type-value font-medium">协议条款</h3>
      <AgreementOverlap known={all?.kind === 'outcome' ? agreementKnownVersions({ agreements: all.body }) : null} payload={draft} />
      <FactList
        facts={[
          { label: '适用范围', value: names.scopes.get(draft.scope) ?? draft.scope },
          ...publicationBodySummary({ ...draft, references: undefined, supplierAgreement: body }, currentDisplayTimeZone(), names),
        ]}
      />
      {previous && current ? <AgreementDiff renewal previous={previous} current={current} /> : null}
      <details open={draft.status === 'APPROVED'}>
        <summary className="cursor-pointer font-medium">签署凭证</summary>
        <SigningEvidenceSection
          kind="SUPPLIER_AGREEMENT"
          objectId={draft.objectId}
          version={draft.version}
          documents={body.profile?.documents}
          showRequirement={false}
          mayWrite={mayWrite && draft.status === 'APPROVED'}
        />
      </details>
    </section>
  );
}
