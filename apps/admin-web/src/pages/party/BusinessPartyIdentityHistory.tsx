import type { OperatorNames } from '../operator-access/operator-names';
import { registrationLine } from './registrant';
import { useMemo } from 'react';
import { ClipboardList } from 'lucide-react';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { formatInstant } from '../catalogue-view';
import {
  listBusinessPartyRevisions,
  listRegistrationNumberTypes,
  type BusinessPartyRecord,
  type BusinessPartyRevisionListResponseBody,
} from './api';
import { businessPartyRevisionHistoryNote, businessPartyRevisionTimeline } from './business-party-revisions';
import { PanelBand } from './BusinessPartyPanelParts';
import { DetailRow } from './detail-primitives';
import { useTypeNameOf } from './legal-entity-profile-form-parts';
import { useLoaded } from './PublicationFormFields';
import { partyAnswersDomain } from './party-writes';
import { RevisionHistorySection, type RevisionHistoryRegister } from './RevisionHistorySection';

/**
 * 往来单位「登记记录」签交给修订历史区的那几样（修订历史区是两册共用件 RevisionHistorySection）：判读在
 * business-party-revisions.ts（两册共用的本体在 revision-timeline.ts）。
 */
export const businessPartyRevisionHistory: RevisionHistoryRegister<BusinessPartyRevisionListResponseBody> = {
  subject: '往来单位',
  endpoint: 'GET /commercial-business-parties/{partyId}/revisions',
  load: listBusinessPartyRevisions,
  answerKey: (partyId, version) => [partyAnswersDomain, 'business-party', partyId, version, 'revisions'],
  echoedSubjectId: (body) => body.partyId,
  timelineOf: (body, names) =>
    businessPartyRevisionTimeline(body.revisions, formatInstant, undefined, (by, when) => registrationLine(by, when, names)),
  noteOf: businessPartyRevisionHistoryNote,
};

/**
 * 「登记记录」签的正文：身份修订链的时间线，停用过的在上面摆停用的来源单据，排查用的标识、修订号、来源单据与租户收在底部的
 * 「技术详情」。名录右栏与对象页摆的是这同一份，各自只套外框。
 */
export function BusinessPartyIdentityHistory({ row }: { row: BusinessPartyRecord }) {
  // 修订记录里的注册号按类型名说（「特拉华州公司档案号 0000103」），与头区同一种说法；类型名要查注册号类型目录。
  const typeNameOf = useTypeNameOf(useLoaded(listRegistrationNumberTypes));
  const register = useMemo(
    () => ({
      ...businessPartyRevisionHistory,
      timelineOf: (body: BusinessPartyRevisionListResponseBody, names: OperatorNames) =>
        businessPartyRevisionTimeline(
          body.revisions,
          formatInstant,
          (country, typeCode) => typeNameOf(country, typeCode, 'IDENTITY'),
          (by, when) => registrationLine(by, when, names),
        ),
    }),
    [typeNameOf],
  );
  return (
    <>
      <PanelBand icon={ClipboardList} title="历次更新" />
      <div className="px-6 py-4">
        {row.deactivationBasis ? (
          <dl className="mb-4">
            <DetailRow label="停用的来源单据" mono>
              {row.deactivationBasis}
            </DetailRow>
          </dl>
        ) : null}
        <RevisionHistorySection register={register} subjectId={row.partyId} revision={row.revision} />
        <TechnicalDetails
          className="mt-4"
          rows={[
            { label: '参与方标识', value: row.partyId },
            { label: '当前修订号', value: String(row.revision) },
            { label: '来源单据', value: row.basis },
            { label: '停用的来源单据', value: row.deactivationBasis ?? '' },
            { label: '租户', value: row.tenantId },
          ]}
        />
      </div>
    </>
  );
}
