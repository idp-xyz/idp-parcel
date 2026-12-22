import { FieldLabel } from '../../components/FieldHelp';
import { companyHelp } from './legal-entity-help';
import { LegalEntityProfileContent } from './LegalEntityProfileContent';
import { CurrentLegalEntityProfile, type CurrentLegalEntityProfileQuery } from './CurrentLegalEntityProfile';
import type { ProfileStatusCell } from './legal-entity-references';
import { invalidateAnswers } from '../../query/answers';
import { partyAnswersDomain } from './party-writes';
import { useMemo } from 'react';
import { formatInstant } from '../moment';
import { listRegistrationNumberTypes, type LegalEntityProfileResolutionResponseBody } from './api';
import { profileRevisionLabel } from './presentation';
import { legalEntityProfileStatusOf } from './legal-entity-profile';
import { registrationNumberTypeNamesOf, type RegistrationNumberTypeNameOf } from './legal-entity-identity';
import { Instant } from './detail-primitives';
import { useLoaded } from './PublicationFormFields';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import type { ProfileEditRequest, ProfileSectionEditing } from './legal-entity-profile-sections';

/** 公司主体首屏要能判断「现在能不能拿来开票」：这里只读当前时点，不把完整资料表单塞进概要。 */
export function LegalEntityProfileSummary({
  query,
  profileCell,
  onEdit,
  editing,
  onEditEnd,
  notesInAside,
}: {
  query: CurrentLegalEntityProfileQuery;
  profileCell: ProfileStatusCell;
  /** 透给 LegalEntityProfileContent 的同名口：页面在宽屏右栏另摆资料提示时给。 */
  notesInAside?: boolean;
  /** 读出卡上的「编辑」「添加…」与页面持有的编辑态（LegalEntityProfileContent 的同名口）；页面有写授予才给。 */
  onEdit?: (request: ProfileEditRequest) => void;
  editing?: ProfileSectionEditing | null;
  onEditEnd?: () => void;
}) {
  // 注册号类型目录读一次，把税务登记号的类型码译成目录译名；读不到就按码显，译名是锦上添花，号本身在答复里。
  const typeCatalogue = useLoaded(listRegistrationNumberTypes);
  const typeNameOf = useMemo(
    () => registrationNumberTypeNamesOf(typeCatalogue?.kind === 'outcome' ? typeCatalogue.body.registrationNumberTypes : []),
    [typeCatalogue],
  );
  return (
    <CurrentLegalEntityProfile query={query}>
      {(body) => !body.effectiveRevision ? (
        <div className="rounded border border-idpxyz-border p-4 type-body text-idpxyz-breadcrumb">
          {profileCell.kind === 'status' ? profileCell.status.description :
            profileCell.kind === 'pending' ? '正在核对公司资料…' :
              <button className="text-idpxyz-accent hover:underline" onClick={() => invalidateAnswers([partyAnswersDomain, 'legal-entity', body.legalEntityId])}>
                资料版本核对失败，重试
              </button>}
        </div>
      ) : <ProfileSummary body={body} typeNameOf={typeNameOf} onEdit={onEdit} editing={editing} onEditEnd={onEditEnd} notesInAside={notesInAside} />}
    </CurrentLegalEntityProfile>
  );
}

function ProfileSummary({
  body,
  typeNameOf,
  onEdit,
  editing,
  onEditEnd,
  notesInAside,
}: {
  body: LegalEntityProfileResolutionResponseBody;
  notesInAside?: boolean;
  typeNameOf: RegistrationNumberTypeNameOf;
  onEdit?: (request: ProfileEditRequest) => void;
  editing?: ProfileSectionEditing | null;
  onEditEnd?: () => void;
}) {
  const status = legalEntityProfileStatusOf(body);
  const effective = body.effectiveRevision;
  return (
    <section className="legal-entity-profile-readout" aria-label="当前有效公司资料">
      {effective && (
        <div className="flex flex-wrap items-center gap-x-2 type-body text-idpxyz-breadcrumb">
          <FieldLabel label="当前资料" help={companyHelp.version} />
          <span>{profileRevisionLabel(effective.revision)} · <Instant value={effective.effectiveFrom} precision="day" /> 生效</span>
        </div>
      )}
      {status.tone !== 'good' ? (
        <p className="mt-1 type-value leading-6 text-idpxyz-breadcrumb">{status.description}</p>
      ) : null}
      <LegalEntityProfileContent content={effective} legalEntityId={body.legalEntityId} includeContacts={false} typeNameOf={typeNameOf} onEdit={onEdit} editing={editing} onEditEnd={onEditEnd} notesInAside={notesInAside} />
      <TechnicalDetails
        title="资料来源"
        className="mt-4"
        rows={[
          { label: '查询时点', value: formatInstant(body.at) },
          { label: '来源单据', value: effective?.basis ?? '' },
        ]}
      />
    </section>
  );
}
