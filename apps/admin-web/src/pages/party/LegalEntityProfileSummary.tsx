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
import { Instant, RefText } from './detail-primitives';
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
      {/* 读出的小标题只说「读的是哪一版」（票 company-subject-ux/08 第 3 条）：资料状态那枚药丸撤掉，它已在头区事实行里，
          同一块面上出现两次是重复。没有生效版本时没有版可点名，才把结论句「资料状态：…」写在这里。 */}
      <p className="type-value leading-6 text-idpxyz-breadcrumb">
        {effective ? (
          <>
            当前资料 <span className="tabular-nums text-idpxyz-text">{profileRevisionLabel(effective.revision)}</span> ·{' '}
            <span className="text-idpxyz-text"><Instant value={effective.effectiveFrom} precision="day" /></span> 起生效 · 来源单据{' '}
            {/* 来源单据是号码类（票 company-subject-ux/14）：点击即复制；色随外层，这句是弱显的小字，号要正文色，所以套一层。 */}
            <span className="type-value text-idpxyz-text"><RefText value={effective.basis} name="来源单据" /></span>
          </>
        ) : (
          <>资料状态：{status.label}</>
        )}
      </p>
      {status.tone !== 'good' ? (
        <p className="mt-1 type-value leading-6 text-idpxyz-breadcrumb">{status.description}</p>
      ) : null}
      <LegalEntityProfileContent content={effective} legalEntityId={body.legalEntityId} includeContacts={false} typeNameOf={typeNameOf} onEdit={onEdit} editing={editing} onEditEnd={onEditEnd} notesInAside={notesInAside} />
      <TechnicalDetails
        title="资料来源"
        className="mt-4"
        rows={[
          { label: '查询时点', value: formatInstant(body.at) },
          { label: '资料依据', value: effective?.basis ?? '' },
        ]}
      />
    </section>
  );
}
