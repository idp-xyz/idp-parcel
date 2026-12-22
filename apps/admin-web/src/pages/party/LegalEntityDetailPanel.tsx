import { canReviseCompanyProfile } from './identity-write-entries';
import { useEffect, useState } from 'react';
import { FileText } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { RecordDetailHeader, RecordDetailTabs } from '../../templates/RecordDetail';
import { primaryActionClass } from '../../components/primary-action';
import type { GroupLegalEntityRecord } from './api';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { identityLayerCellsOf, type RegistrationNumberTypeNameOf } from './legal-entity-identity';
import { LegalEntityBanners, LegalEntityMoreMenu, legalEntityHeaderFacts } from './LegalEntityHeaderParts';
import { LegalEntityProfileSection } from './LegalEntityProfileSection';
import { profileSectionEditingOf, type ProfileEditRequest, type ProfileSectionEditing } from './legal-entity-profile-sections';
import { objectHash, profileEditHash } from './group-legal-entities-address';
import { LegalEntityProfileSummary } from './LegalEntityProfileSummary';
import { LegalEntityContactsSection } from './LegalEntityContactsSection';
import { useCurrentLegalEntityProfile } from './CurrentLegalEntityProfile';
import { CompanyLogoMark } from './CompanyLogoMark';
import { legalEntityContactCountOf } from './legal-entity-profile';
import { legalEntityRevisionHistoryOf, legalEntityTechnicalRows } from './LegalEntityDetailPage';
import { RevisionHistorySection } from './RevisionHistorySection';
import { LegalEntityReferencesSection, useLegalEntityReferences } from './LegalEntityReferencesSection';
import { useCompanyProfiles } from './use-company-profiles';
import { referencedCount } from './legal-entity-references';
import { useLegalEntityTabCounts } from './legal-entity-tab-counts';
import { legalEntityReadVersion } from './legal-entity-reads';
import { CopyAside, Fact, FactStrip, RefText, UnknownPartyName, DetailRow } from './detail-primitives';
import { useMayWriteRegistry } from '../use-operator-grants';
import { CountryLabel } from '../refdata-labels';
import { identityLayerAbsentNote } from './presentation';
import { useTabViewState } from '../../templates/workspace-view-state';
import type { CompanyPanelTab } from './company-compare';

export function LegalEntityDetailPanel({
  row,
  requestedTab,
  requestedEdit,
  onEditReceived,
  onClose,
  onOpenObjectPage,
  onChanged,
  typeNameOf,
}: {
  row: GroupLegalEntityRecord;
  /** 从别处点过来要看哪一签；换一份才算又点了一次。 */
  requestedTab?: { tab: CompanyPanelTab };
  requestedEdit?: ProfileEditRequest;
  onEditReceived?: () => void;
  onClose: () => void;
  onOpenObjectPage: () => void;
  /** 停用落册后回调；列表页借它重取法人册（GroupLegalEntitiesPage 的 renderDetail 传 retry）。 */
  onChanged?: () => void;
  /** 注册号类型目录的译名（列表页读过的那一份）；不给就按码显。 */
  typeNameOf?: RegistrationNumberTypeNameOf;
}) {
  const [tab, setTab] = useTabViewState<CompanyPanelTab>('legal-entity.panel-tab', 'overview');
  // 没有登记册配置写授予的操作者不摆登记与发布入口（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const mayWrite = useMayWriteRegistry() && canReviseCompanyProfile(row);
  // 读出卡上的「编辑」「添加…」把那张卡切成就地表单（票 company-subject-section-edit/02）。编辑态钉住公司：栏不按行重挂，换了行
  // 就不算这一份。引用稳定——表单按它算打开时的基线。落册后写口整域作废，这里不用再拧什么。
  const [editing, setEditing] = useState<ProfileSectionEditing | null>(null);
  const activeEditing = editing !== null && editing.legalEntityId === row.legalEntityId ? editing : null;
  // 换了行就丢掉上一家的编辑态（换行前列表页已问过「放弃修改？」）：留着的话回到那一行时它会原样复活、按钮又收起。
  useEffect(() => {
    if (editing !== null && editing.legalEntityId !== row.legalEntityId) setEditing(null);
  }, [editing, row.legalEntityId]);
  const onEditEnd = () => setEditing(null);
  // 身份登了下一修订、停用会换身份版本，即换了键；资料更新落册由写口整域作废（party-writes.ts）——当前资料与签上的计数
  // 都随之重读，不另拧钥匙。
  const readVersion = legalEntityReadVersion(row);
  const profileQuery = useCurrentLegalEntityProfile(row.legalEntityId, readVersion);
  const tabCounts = useLegalEntityTabCounts(row.legalEntityId, readVersion);
  const [readiness] = useCompanyProfiles(row ? [row] : []);
  const profileCell = readiness ?? { kind: 'pending' as const };
  const profileMissing = profileCell.kind === 'status' && profileCell.needsInvoice;
  const contactCount = legalEntityContactCountOf(
    profileQuery.answer?.kind === 'outcome' && profileQuery.answer.body.legalEntityId === row.legalEntityId
      ? profileQuery.answer.body
      : undefined,
  );
  // 两册一栏只读一次：事实条「被引用」与「关联」签用同一份答案；方向键换行只换关联、不重读。
  const references = useLegalEntityReferences(row.legalEntityId);
  const referenced = referencedCount(references.states);
  // 注册号的类型码经目录译成名；目录没读到就按码显。
  const identity = identityLayerCellsOf(row, typeNameOf);
  const beginEdit = (request: ProfileEditRequest) => {
    setTab(request.section === 'contacts' ? 'contacts' : 'overview');
    setEditing(profileSectionEditingOf(row.legalEntityId, request));
  };
  const onEdit = mayWrite && !activeEditing ? beginEdit : undefined;
  useEffect(() => {
    if (requestedTab) setTab(requestedTab.tab);
  }, [requestedTab]);
  useEffect(() => {
    if (!requestedEdit) return;
    if (mayWrite) beginEdit(requestedEdit);
    onEditReceived?.();
  }, [requestedEdit, row.legalEntityId, mayWrite]);
  // 整张「更新公司资料」是对象页的编辑态（票 company-subject-section-edit/03）：把人带到对象页带编辑键的地址，栏里不再开抽屉。
  const openProfileForm = () => {
    window.location.hash = profileEditHash(objectHash(row.legalEntityId), true);
  };

  return (
    <div className="flex h-full w-full flex-col bg-idpxyz-bg" aria-label={`公司主体 ${row.legalEntityId}`}>
      <RecordDetailHeader
        mark={
          <CompanyLogoMark
            logo={
              profileQuery.answer?.kind === 'outcome' && profileQuery.answer.body.legalEntityId === row.legalEntityId
                ? profileQuery.answer.body.effectiveRevision?.logo
                : undefined
            }
            name={row.partyNameKnown ? row.partyName : undefined}
            fit
          />
        }
        title={
          row.partyNameKnown && row.partyName ? (
            <CopyAside value={row.partyName} name="公司名" reserveIcon>
              {row.partyName}
            </CopyAside>
          ) : (
            <UnknownPartyName />
          )
        }
        status={<StatusPill code={row.status} />}
        actions={
          <>
            {mayWrite ? (
              <Button
                size="sm"
                variant={profileMissing ? 'default' : 'outline'}
                className={profileMissing ? `${primaryActionClass} type-body` : 'type-body text-idpxyz-breadcrumb'}
                title={profileMissing ? undefined : '编辑全部资料或从历史版本带入'}
                onClick={openProfileForm}
              >
                <FileText className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                {profileMissing ? '完善开票资料' : '更新公司资料'}
              </Button>
            ) : null}
            <LegalEntityMoreMenu row={row} onOpenObjectPage={onOpenObjectPage} onChanged={onChanged} />
          </>
        }
        meta={
          <>
            <Fact inline label="编码">
              <RefText value={row.legalEntityId} name="编码" />
            </Fact>
            <Fact inline label="注册地">
              {identity ? <CountryLabel code={identity.country} /> : <span className="text-idpxyz-breadcrumb">{identityLayerAbsentNote}</span>}
            </Fact>
            {identity?.numberCells.map((cell, index) => (
              <Fact inline label="注册号" key={`${cell.number}#${index}`}>
                <span className="text-idpxyz-breadcrumb">{cell.typeName}</span> <RefText value={cell.number} name={cell.typeName} />
              </Fact>
            ))}
          </>
        }
        onOpen={onOpenObjectPage}
        onClose={onClose}
      >
        <LegalEntityBanners row={row} />
      </RecordDetailHeader>
      <FactStrip inline>
        {legalEntityHeaderFacts(row, profileCell, referenced).map((fact) => (
          <Fact inline key={fact.label} label={fact.label} title={fact.title}>
            {fact.value}
          </Fact>
        ))}
      </FactStrip>

      <RecordDetailTabs<CompanyPanelTab>
        active={tab}
        onChange={setTab}
        scrollKey={'company.' + row.legalEntityId}
        items={[
          {
            id: 'overview',
            icon: 'summary',
            content: (
              <>
                {row.deactivationBasis ? (
                  <dl className="mb-4">
                    <DetailRow label="停用的来源单据">
                      <RefText value={row.deactivationBasis} name="停用的来源单据" />
                    </DetailRow>
                  </dl>
                ) : null}
                <LegalEntityProfileSummary
                  query={profileQuery}
                  profileCell={profileCell}
                  onEdit={onEdit}
                  editing={activeEditing}
                  onEditEnd={onEditEnd}
                />
                <TechnicalDetails className="mt-4" rows={legalEntityTechnicalRows(row)} />
              </>
            ),
          },
          {
            id: 'contacts',
            icon: 'contacts',
            count: contactCount ?? null,
            content: <LegalEntityContactsSection query={profileQuery} onEdit={onEdit} editing={activeEditing} onEditEnd={onEditEnd} />,
          },
          {
            id: 'profile',
            icon: 'profile-versions',
            count: tabCounts.profileRevisions ?? null,
            content: (
              <LegalEntityProfileSection
                version={readVersion}
                key={row.legalEntityId}
                legalEntityId={row.legalEntityId}
                collapseCurrentProfile
                onOpenForm={mayWrite ? openProfileForm : undefined}
              />
            ),
          },
          {
            id: 'history',
            icon: 'identity-revisions',
            count: tabCounts.identityRevisions ?? null,
            content: (
              <RevisionHistorySection
                register={legalEntityRevisionHistoryOf(typeNameOf)}
                subjectId={row.legalEntityId}
                revision={row.revision}
                version={readVersion}
              />
            ),
          },
          {
            id: 'related',
            icon: 'related',
            count: referenced ?? null,
            content: <LegalEntityReferencesSection legalEntityId={row.legalEntityId} references={references} />,
          },
        ]}
      />
    </div>
  );
}
