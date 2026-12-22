import { useAnswer } from '../../query/answers';
import { useRefdataNames } from '../use-refdata-names';
import { partyAnswersDomain } from './party-writes';
import { readCommercialVersion, readVersionOf } from './commercial-version-api';
import { readPublicationDraft } from './publication-draft-api';
import { SupplierAgreementPublicationForm } from './SupplierAgreementPublicationForm';
import { supplierAgreementDraftFromRecord, supplierAgreementScopeCaution } from './supplier-agreement-form';
import { draftRecord, revisedDraft, agreementEnd } from './agreement-management';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { useCommercialNameDirectory } from './RefLink';
import type { SupplierAgreementRecord } from './api';
import type { AgreementMode } from './AgreementReview';

export function AgreementEditor({
  mode,
  id,
  version,
  onPublished,
}: {
  mode: AgreementMode;
  id: string;
  version: string;
  onPublished: () => void;
}) {
  const names = useCommercialNameDirectory();
  useRefdataNames();
  const draft = useAnswer(
    [partyAnswersDomain, 'publication-draft', 'SUPPLIER_AGREEMENT', id, version],
    () => readPublicationDraft('SUPPLIER_AGREEMENT', id, version),
    { enabled: mode === 'revise', fresh: true },
  );
  const published = useAnswer(
    [partyAnswersDomain, 'commercial-version', 'SUPPLIER_AGREEMENT', id, version],
    () => readCommercialVersion<SupplierAgreementRecord>('SUPPLIER_AGREEMENT', id, version),
    { enabled: mode !== 'revise', fresh: true },
  );
  const editing = draft.answer?.kind === 'outcome' ? draft.answer.body.draft : undefined;
  const source = mode !== 'revise' ? readVersionOf(published.answer) : editing?.status === 'PENDING_APPROVAL' ? draftRecord(editing) : null;
  if (!source)
    return (
      <p className="m-4 type-body">
        {(mode === 'revise' ? draft : published).answer ? '该版本不存在、已处理或无法读取，请返回列表刷新。' : '正在读取协议…'}
      </p>
    );
  const copy = mode === 'copy';
  const title = copy ? '复制自' : mode === 'revise' ? '修改' : '续签自';
  const dto = mode === 'revise' ? revisedDraft(source) : supplierAgreementDraftFromRecord(source);
  if (copy) {
    dto.objectId = '';
    if (dto.profile) dto.profile = { ...dto.profile, contractNumber: '', name: dto.profile.name.slice(0, 116) + '（副本）' };
  }
  const end = agreementEnd(source);
  if (mode === 'renew' && end && Date.parse(end) > Date.now()) dto.effectiveStartsAt = wallTimeOf(new Date(end), currentDisplayTimeZone());
  return (
    <SupplierAgreementPublicationForm
      mode={mode}
      source={source}
      onPublished={onPublished}
      start={{
        draft: dto,
        from:
          title +
          ' ' +
          id +
          ' · ' +
          version +
          (copy ? '，请核对双方、合同号和有效期。' : mode === 'renew' ? '，请核对生效时间和原协议截止时间。' : '。'),
        caution: editing?.returnReason || supplierAgreementScopeCaution(source, (s) => names.scopes.get(s) ?? s),
      }}
    />
  );
}
