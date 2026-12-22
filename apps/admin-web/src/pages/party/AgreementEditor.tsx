import { renewalDates } from './agreement-options';
import { localClock, draftStart, periodText } from './agreement-period';
import { useAnswer } from '../../query/answers';
import { useRefdataNames } from '../use-refdata-names';
import { partyAnswersDomain } from './party-writes';
import { readCommercialVersion, readVersionOf } from './commercial-version-api';
import { readPublicationDraft } from './publication-draft-api';
import { SupplierAgreementPublicationForm } from './SupplierAgreementPublicationForm';
import { supplierAgreementDraftFromRecord, supplierAgreementScopeCaution, withPurchasePlans } from './supplier-agreement-form';
import { draftRecord, revisedDraft, agreementEnd, agreementStart } from './agreement-management';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { useCommercialNameDirectory } from './RefLink';
import type { SupplierAgreementRecord } from './api';
import type { AgreementMode } from './agreement-detail-view';
import type { RenewalUntil } from './supplier-agreements-address';

export function AgreementEditor({
  mode,
  id,
  version,
  entity = '',
  notBefore = '',
  until = null,
  onPublished,
  completionLabel,
}: {
  mode: AgreementMode;
  id: string;
  version: string;
  /** 复制给另一家签约主体时的那一家。 */
  entity?: string;
  /** 与那一家的合作从什么时候开始。 */
  notBefore?: string;
  /** 续签时已经定下的截止日。 */
  until?: RenewalUntil | null;
  completionLabel?: string;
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
        {(mode === 'revise' ? draft : published).answer ? '该版本不存在、已处理或无法读取，请返回供应商与采购刷新。' : '正在读取协议…'}
      </p>
    );
  const copy = mode === 'copy';
  const title = copy ? '复制自' : mode === 'revise' ? '修改' : mode === 'amend' ? '变更自' : '续签自';
  const dto = mode === 'revise' ? revisedDraft(source) : supplierAgreementDraftFromRecord(source);
  if (copy) {
    dto.objectId = '';
    if (dto.profile) dto.profile = { ...dto.profile, contractNumber: '', name: dto.profile.name.slice(0, 116) + '（副本）' };
    // 适用范围与采购价格表都跟着签约主体走，换了一家就得重选，照抄过去会指着别家的范围和价格表（同 AgreementForm 的 changeParties）。
    if (entity && entity !== dto.legalEntity) Object.assign(dto, { legalEntity: entity, scope: '', ...withPurchasePlans([]) });
  }
  const end = agreementEnd(source);

  const dates = mode === 'renew' ? renewalDates(source, new Date(), currentDisplayTimeZone(), until?.day) : undefined;
  Object.assign(dto, dates);
  if (mode === 'amend' || copy) {
    const today = wallTimeOf(new Date(), currentDisplayTimeZone());
    dto.effectiveStartsAt = copy ? draftStart(new Date(), notBefore, currentDisplayTimeZone()) : today;
    dto.effectiveEndsAt = !copy && end && Date.parse(end) > Date.now() ? localClock(end) : '';
  }
  return (
    <SupplierAgreementPublicationForm
      mode={mode}
      source={source}
      onPublished={onPublished}
      completionLabel={completionLabel}
      asked={dates && until ? { at: until.asked, change: dates } : undefined}
      start={{
        draft: dto,
        from:
          title +
          ' ' +
          id +
          ' · ' +
          version +
          (copy ? '，请核对双方、合同号和有效期。' : mode === 'revise' ? '' : ' · 原有效期 ' + periodText(agreementStart(source), end)),
        caution: editing?.returnReason || supplierAgreementScopeCaution(source, (s) => names.scopes.get(s) ?? s),
      }}
    />
  );
}
