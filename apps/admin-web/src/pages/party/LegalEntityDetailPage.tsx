import { canReviseCompanyProfile } from './identity-write-entries';
import { registrationLine } from './registrant';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { useWithdrawMissingObject } from '../my-work/use-missing-object';
import { FileText } from 'lucide-react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import {
  DetailPageTemplate,
  type DetailMeta,
  type TemplateViewState,
  type WorkspaceTabId,
} from '../../templates';
import { moduleInfoById } from '../../navigation';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import {
  listLegalEntityRevisions,
  type GroupLegalEntityListResponseBody,
  type GroupLegalEntityRecord,
  type LegalEntityRevisionListResponseBody,
} from './api';
import { identityLayerAbsentNote, partyNameUnknownNote, profileRevisionLabel } from './presentation';
import {
  LegalEntityBanners,
  LegalEntityMoreMenu,
  legalEntityHasBanners,
  legalEntityHeaderFacts,
} from './LegalEntityHeaderParts';
import { LegalEntityProfileSection, ProfileEditMode } from './LegalEntityProfileSection';
import { profileSectionEditingOf, type ProfileEditRequest, type ProfileSectionEditing } from './legal-entity-profile-sections';
import { useTabViewState } from '../../templates/workspace-view-state';
import { LegalEntityProfileSummary } from './LegalEntityProfileSummary';
import { LegalEntityContactsSection } from './LegalEntityContactsSection';
import { useCurrentLegalEntityProfile } from './CurrentLegalEntityProfile';
import { CompanyLogoMark } from './CompanyLogoMark';
import { LegalEntityAside } from './LegalEntityAside';
import { legalEntityContactCountOf } from './legal-entity-profile';
import { identityLayerCellsOf, type RegistrationNumberTypeNameOf } from './legal-entity-identity';
import { legalEntityRevisionTimeline, revisionHistoryNote } from './legal-entity-revisions';
import { RevisionHistorySection, type RevisionHistoryRegister } from './RevisionHistorySection';
import { LegalEntityReferencesSection, useLegalEntityReferences } from './LegalEntityReferencesSection';
import { useCompanyProfiles } from './use-company-profiles';
import { referencedCount, type ProfileStatusCell } from './legal-entity-references';
import { useLegalEntityTabCounts } from './legal-entity-tab-counts';
import { legalEntityReadKey, legalEntityReadVersion } from './legal-entity-reads';
import { DetailRow, Instant, RefText } from './detail-primitives';
import { CountryLabel } from '../refdata-labels';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useRegistryWriteGrant } from '../use-operator-grants';
import { entryHint } from '../operator-grants';

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['group-legal-entities'];

/** 离开编辑态的去向：取消留在对象页；返回列表；表单里的站内链接。 */
type ProfileLeave = { kind: 'cancel' } | { kind: 'back' } | { kind: 'link'; href: string };

/**
 * 对象页与工作台详情栏共用身份修订历史的判读。按注册号类型目录译名的那一份随页面传进来（票 01 备好的
 * `legalEntityRevisionTimeline` 第三参）；每帧新造的壳不会触发重取——认的是键，不是壳。
 */
export function legalEntityRevisionHistoryOf(
  typeNameOf?: RegistrationNumberTypeNameOf,
): RevisionHistoryRegister<LegalEntityRevisionListResponseBody> {
  return {
    subject: '法人',
    endpoint: 'GET /commercial-group-legal-entities/{legalEntityId}/revisions',
    load: listLegalEntityRevisions,
    echoedSubjectId: (body) => body.legalEntityId,
    timelineOf: (body, names) =>
      legalEntityRevisionTimeline(body.revisions, formatInstant, typeNameOf, (by, when) => registrationLine(by, when, names)),
    noteOf: revisionHistoryNote,
    // 与签上的「登记记录」计数同键（legal-entity-reads.ts）：签上先有数，点进签里不再问。
    answerKey: (legalEntityId, version) => legalEntityReadKey('identityRevisions', legalEntityId, version),
  };
}

function muted(text: string): ReactNode {
  return <span className="text-idpxyz-breadcrumb">{text}</span>;
}

// 身份事实留在头部，当前资料归概要，资料版本与身份修订各用自己的历史链。

/**
 * 头区第二行的 meta，与详情栏头区同一形（票 company-subject-ux/08）：编码、注册地、注册号一行小字，号是号码类、点击即复制
 * （RefText，票 company-subject-ux/14）；
 * 关键事实（legalEntityHeaderFacts）接在后面，生命周期小步进贴在行末。注册号的类型码经目录译成名（统一社会信用代码），
 * 目录没读到就按码显——译名是锦上添花，号本身在答复里；一行小字放得下类型名，就跟在号前面显而不藏进 title。
 *
 * 事实不再走模板的指标卡（summary 不传，模板允许）：卡在宽屏上值只占一角。模板在头区与签之间只留了指标卡那一格，
 * 一行小字只能接在 meta 行后面，放进签里又会与概要签的「当前资料 第 N 版」挨着重复。
 */
function buildMeta(
  row: GroupLegalEntityRecord,
  typeNameOf: RegistrationNumberTypeNameOf | undefined,
  profileCell: ProfileStatusCell,
): DetailMeta[] {
  const identity = identityLayerCellsOf(row, typeNameOf);
  return [
    { label: '编码', value: <RefText value={row.legalEntityId} name="编码" /> },
    {
      label: '注册地',
      value: identity ? <CountryLabel code={identity.country} /> : muted(identityLayerAbsentNote),
    },
    {
      label: '注册号',
      value: identity
        ? identity.numberCells.map((cell, index) => (
            <Fragment key={`${cell.number}#${index}`}>
              {index > 0 ? '；' : null}
              {muted(cell.typeName)} <RefText value={cell.number} name={cell.typeName} />
            </Fragment>
          ))
        : muted(identityLayerAbsentNote),
    },
    ...legalEntityHeaderFacts(row, profileCell).map((fact) => ({
      label: fact.label,
      value: fact.title ? <span title={fact.title}>{fact.value}</span> : fact.value,
    })),
    // 不摆生命周期步进：状态药丸已经说了在哪一格，停用另有横幅带时点，步进是第二遍（用户 2026-11-03 裁定）；详情栏同。
  ];
}

/** 技术详情的行：对象页与详情栏同一份。行名照旧用原词与原码，那是给技术人员对照的；往来单位档案是从首屏撤下来的那一格。 */
export function legalEntityTechnicalRows(row: GroupLegalEntityRecord): { label: string; value: string }[] {
  return [
    { label: '法人标识', value: row.legalEntityId },
    { label: '往来单位档案', value: row.partyNameKnown && row.partyName ? row.partyName : partyNameUnknownNote },
    { label: '参与方标识', value: row.partyId },
    { label: '身份修订号', value: String(row.revision) },
    { label: '来源单据', value: row.basis },
    { label: '登记时间', value: formatInstant(row.registeredAt) },
    { label: '身份更正依据', value: row.identityCorrectionBasis ?? '' },
    { label: '停用的来源单据', value: row.deactivationBasis ?? '' },
    { label: '租户', value: row.tenantId },
  ];
}

/**
 * 对象页的页面态。没有按标识的读口：行从法人册列表里认。册已取回却没有这一标识，
 * 答「册上没有这个法人」——不存在与其他租户的对象在这句话里不分，本页也不另发请求去分辨。
 */
function viewStateOf(
  answer: ApiResult<GroupLegalEntityListResponseBody> | null,
  row: GroupLegalEntityRecord | null,
  retry: () => void,
  mayWrite: boolean,
): TemplateViewState {
  if (answer === null) return { kind: 'loading' };
  if (answer.kind === 'outcome') {
    return row
      ? { kind: 'ready' }
      : {
          kind: 'empty',
          title: '没有这个公司主体',
          description: '本公司没有登记过这个公司主体的编号。请检查链接或编号是否正确。',
        };
  }
  return catalogueViewState(answer, 1, retry, {
    module: info,
    endpoint: 'GET /commercial-group-legal-entities',
    emptyTitle: '还没有登记任何公司主体',
    emptyDescription: `签约、开票都要以公司主体的名义。${entryHint(mayWrite, '回到列表，用页头的「新增公司主体」登记第一个。')}`,
  });
}

/**
 * 对象页按分签摆：概要、联系人、资料版本、登记记录、关联各是一签，一次只显一签。概要是当前生效的那一版资料；另外三签
 * 是两份历史与一份「被谁用着」，各是各的事，摆在一页上纵向滚要翻好几屏，而签栏长得与别的对象页一样、点了却只是滚动。
 * 历史与关联的读口也因此等点到那一签才问。
 *
 * 编辑态（票 company-subject-section-edit/03，参考 Fiori 对象页的显示态 / 编辑态）：由地址上的 `?edit=profile` 决定（调用方
 * 判好传进来，进出经 onEnterProfileEdit / onExitProfileEdit 改地址），概要签的卡换成可填的，联系人签换成表单的联系人那一组
 * ——查看时在哪一签，改的时候就在哪一签，两签合起来是一张表单、一起存。「保存 / 取消」钉在模板的页脚动作条，保存前的
 * 核对是一个对话框；页头的「更新公司资料」与「更多」收起，各卡就地编辑的按钮也收起——一次只有一个编辑态。别的签照常
 * 能看，概要与联系人两签这时不随切签卸载。落册后报 toast、回到显示态，并把资料版本签
 * 按钥匙重挂让版本历史重读。不是模态，所以「返回列表」与表单里的站内链接要离开时先问一句。
 */
export function LegalEntityDetailPage({
  legalEntityId,
  row,
  listAnswer,
  retry,
  onBack,
  typeNameOf,
  profileEditing,
  onEnterProfileEdit,
  onExitProfileEdit,
}: {
  legalEntityId: string;
  /** 整版资料的编辑态：由地址判出（group-legal-entities-address.ts 的 profileEditRequested）。 */
  profileEditing: boolean;
  /** 进编辑态：调用方改地址。 */
  onEnterProfileEdit: () => void;
  /** 出编辑态：调用方改地址（后退或替换，由它按历史判）；`then` 是退出后还要去的地方，给了就替换地址再走。 */
  onExitProfileEdit: (then?: () => void) => void;
  /** 册上对得上的那一行；册已取回却没有则为 null。 */
  row: GroupLegalEntityRecord | null;
  listAnswer: ApiResult<GroupLegalEntityListResponseBody> | null;
  retry: () => void;
  onBack: () => void;
  /** 注册号类型目录的译名（列表页读一次传进来）；不给就按码显。 */
  typeNameOf?: RegistrationNumberTypeNameOf;
}) {
  const [tab, setTab] = useTabViewState<WorkspaceTabId>('legal-entity.object-tab', 'summary');
  // 旧对象页把身份历史放在时间线签，保留工作区已记住的历史查看位置。
  const activeTab = tab === 'timeline' ? 'identity-revisions' : tab;
  // 没有登记册配置写授予的操作者不摆登记与发布入口（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const grant = useRegistryWriteGrant();
  const mayWrite = grant.mayWrite && (!row || canReviseCompanyProfile(row));
  const viewState = viewStateOf(listAnswer, row, retry, mayWrite);
  useWithdrawMissingObject(viewState.kind === 'empty');
  // 编辑态落册的次数：资料版本签按它重挂，让版本历史重读。
  const [headerLanded, setHeaderLanded] = useState(0);
  // 页脚动作条的槽位：模板挂上后表单把「保存 / 取消」portal 进去；联系人签的槽位同理，装表单的联系人那一组。
  const [footerSlot, setFooterSlot] = useState<HTMLElement | null>(null);
  const [contactsSlot, setContactsSlot] = useState<HTMLElement | null>(null);
  // 编辑态下右栏让给表单的「本次修改」（ProfileEditMode 的 changesSlot）：查看用的提醒与联系人这时帮不上手。
  const [changesSlot, setChangesSlot] = useState<HTMLElement | null>(null);
  // 查看者拿着编辑态地址进来（票 05）：授予已答出、明确没有写授予时把编辑键清掉（替换地址，不压历史）。加载期不动。
  useEffect(() => {
    if (profileEditing && grant.settled && !mayWrite) onExitProfileEdit();
  }, [profileEditing, grant.settled, mayWrite, onExitProfileEdit]);
  const [unsaved, setUnsaved] = useState(false);
  // 要离开编辑态的去向：取消（留在对象页）、返回列表、表单里的站内链接；有没提交的输入先问一句再走。
  const [pendingLeave, setPendingLeave] = useState<ProfileLeave | null>(null);
  const { addToast } = useToast();
  const leave = (target: ProfileLeave) => {
    setPendingLeave(null);
    if (target.kind === 'cancel') onExitProfileEdit();
    else if (target.kind === 'back') onExitProfileEdit(onBack);
    else {
      const { href } = target;
      onExitProfileEdit(() => {
        window.location.hash = href;
      });
    }
  };
  const requestLeave = (target: ProfileLeave) => (unsaved ? setPendingLeave(target) : leave(target));
  const editing = profileEditing && mayWrite && row !== null;
  // 进编辑态就丢掉分区的就地编辑态：一次只有一个编辑态，退出后也不让上次的分区表单原样回来。
  useEffect(() => {
    if (editing) setSectionEditing(null);
  }, [editing]);
  // 读出卡上的「编辑」「添加…」把那张卡切成就地表单（票 company-subject-section-edit/02）；编辑态钉住公司。
  const [sectionEditing, setSectionEditing] = useState<ProfileSectionEditing | null>(null);
  const activeEditing = sectionEditing !== null && sectionEditing.legalEntityId === row?.legalEntityId && !editing ? sectionEditing : null;
  useEffect(() => {
    if (sectionEditing !== null && row !== null && sectionEditing.legalEntityId !== row.legalEntityId) setSectionEditing(null);
  }, [sectionEditing, row]);
  const onEdit = mayWrite && row && !editing && !activeEditing ? (request: ProfileEditRequest) => {
    setTab(request.section === 'contacts' ? 'contacts' : 'summary');
    setSectionEditing(profileSectionEditingOf(row.legalEntityId, request));
  } : undefined;
  const onEditEnd = () => setSectionEditing(null);
  // 身份登了下一修订、停用会换身份版本，即换了键；资料更新落册由写口整域作废（party-writes.ts）——当前资料与签上的计数
  // 都随之重读，不另拧钥匙。
  const readVersion = row ? legalEntityReadVersion(row) : undefined;
  const profileQuery = useCurrentLegalEntityProfile(row?.legalEntityId, readVersion);
  // 签上的计数（票 company-subject-ux/09）：模板按 count 字段摆；读不到就不给，不拿 0 冒充。
  const tabCounts = useLegalEntityTabCounts(row?.legalEntityId, readVersion);
  const profileBody =
    profileQuery.answer?.kind === 'outcome' && profileQuery.answer.body.legalEntityId === row?.legalEntityId
      ? profileQuery.answer.body
      : undefined;
  const contactCount = legalEntityContactCountOf(profileBody);
  const [readiness] = useCompanyProfiles(row ? [row] : []);
  const profileCell = readiness ?? { kind: 'pending' as const };
  const profileMissing = profileCell.kind === 'status' && profileCell.needsInvoice;
  // 两册一页只读一次：首屏「被引用」与「关联」签用同一份答案。
  const references = useLegalEntityReferences(row?.legalEntityId ?? legalEntityId);
  const referenced = referencedCount(references.states);
  const openProfileForm = () => {
    setSectionEditing(null);
    setTab('summary');
    onEnterProfileEdit();
  };
  return (
    <>
    <DetailPageTemplate
      title={info.title}
      // 标题位写公司名，与往来单位同一种头区：标签页与面包屑已经说了这是哪个模块，头区再写一遍模块名会把名字挤成小字。
      name={row ? (row.partyNameKnown ? row.partyName : partyNameUnknownNote) : undefined}
      identifier={row ? undefined : legalEntityId}
      status={row ? <StatusPill code={row.status} /> : undefined}
      avatar={row ? <CompanyLogoMark logo={profileBody?.effectiveRevision?.logo} name={row.partyNameKnown ? row.partyName : undefined} fit /> : undefined}
      aside={row ? editing ? <div ref={setChangesSlot} /> : <LegalEntityAside row={row} profile={profileBody} references={references} onEdit={onEdit} /> : undefined}
      headerActions={
        <>
          {row && !editing ? (
            <>
              {mayWrite ? (
                <Button
                  size="sm"
                  // 有当前资料时日常修改走各卡自己的「编辑」，整版表单是次要入口；还没登过资料才是这一页该先做的事。
                  variant={profileMissing ? 'default' : 'outline'}
                  className={profileMissing ? `${primaryActionClass} type-body` : 'type-body text-idpxyz-breadcrumb'}
                  title={profileMissing ? undefined : '编辑全部资料或从历史版本带入'}
                  onClick={openProfileForm}
                >
                  <FileText className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  {profileMissing ? '完善开票资料' : '更新公司资料'}
                </Button>
              ) : null}
              <LegalEntityMoreMenu row={row} onChanged={retry} />
            </>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            className="type-body text-idpxyz-breadcrumb"
            onClick={() => (editing ? requestLeave({ kind: 'back' }) : onBack())}
          >
            返回列表
          </Button>
        </>
      }
      footer={editing ? <div ref={setFooterSlot} /> : undefined}
      meta={row ? buildMeta(row, typeNameOf, profileCell) : []}
      // 头区 meta 行已把身份事实与关键事实显完，概要卡没有自己的格：技术详情跟在当前资料读出之后（与详情栏概要签同位），
      // 停用的来源单据跟在停用横幅下。传空数组——分签形态下模板按有没有字段判要不要画这张卡，空的不画。
      basicFields={[]}
      sections={
        row
          ? [
              ...(legalEntityHasBanners(row)
                ? [
                    {
                      id: 'attention',
                      title: '需要处理',
                      content: (
                        <div className="flex flex-col gap-2">
                          <LegalEntityBanners row={row} />
                          {row.deactivationBasis ? (
                            <dl>
                              <DetailRow label="停用的来源单据" mono>
                                {row.deactivationBasis}
                              </DetailRow>
                            </dl>
                          ) : null}
                        </div>
                      ),
                    },
                  ]
                : []),
            ]
          : undefined
      }
      tabs={
        row
          ? [
              {
                id: 'summary',
                // 编辑时这一签不随切签卸载：人去「关联」「资料版本」查一眼再回来，填了一半的表单还在。
                keepMounted: editing,
                // 读出撑满模板的内容列，卡按自己的宽度排一列或两列（legal-entity-profile-readout.css 的容器查询），
                // 与详情栏同一规矩：不设上限，宽度归容器定。
                content: editing ? (
                  <section className="bg-idpxyz-bg p-5" aria-label="更新公司资料">
                    <ProfileEditMode
                      key={row.legalEntityId}
                      legalEntityId={row.legalEntityId}
                      registrationCountry={row.registrationCountry}
                      companyName={row.partyName}
                      footerSlot={footerSlot}
                      contactsSlot={contactsSlot}
                      changesSlot={changesSlot}
                      onShowTab={setTab}
                      onLanded={(sent) => {
                        addToast({
                          type: 'success',
                          title: `公司资料已更新${sent ? `，登记为${profileRevisionLabel(Number(sent.revision))}` : ''}${sent && !sent.invoiceTitle.trim() ? '，该版本缺开票抬头' : '，请核对生效状态'}`,
                        });
                        setHeaderLanded((count) => count + 1);
                        setUnsaved(false);
                        onExitProfileEdit();
                      }}
                      onUnsavedChange={setUnsaved}
                      onRequestLeave={(href) => requestLeave(href === null ? { kind: 'cancel' } : { kind: 'link', href })}
                    />
                  </section>
                ) : (
                  <section className="bg-idpxyz-bg p-5">
                    <LegalEntityProfileSummary query={profileQuery} profileCell={profileCell} onEdit={onEdit} editing={activeEditing} onEditEnd={onEditEnd} notesInAside />
                    <TechnicalDetails className="mt-4" rows={legalEntityTechnicalRows(row)} />
                  </section>
                ),
              },
              {
                id: 'contacts',
                count: contactCount,
                // 编辑时不随切签卸载：槽位得一直在，表单的联系人那一组才有处落。
                keepMounted: editing,
                content: (
                  <section className="bg-idpxyz-bg p-5">
                    {editing ? (
                      // 编辑态：表单的联系人那一组落在这里（ProfileEditMode 的 contactsSlot）——查看时在哪一签，改的时候就在哪一签。
                      // 限宽：一位联系人点开是两列的格，撑满宽屏的话一格有八百多像素；概要签里可填的卡也就这么宽。
                      <div ref={setContactsSlot} className="max-w-[60rem]" />
                    ) : (
                      <LegalEntityContactsSection query={profileQuery} onEdit={onEdit} editing={activeEditing} onEditEnd={onEditEnd} />
                    )}
                  </section>
                ),
              },
              {
                id: 'profile-versions',
                count: tabCounts.profileRevisions,
                content: (
                  <section className="bg-idpxyz-bg p-5">
                    <LegalEntityProfileSection
                      version={readVersion}
                      key={`${row.legalEntityId}#${headerLanded}`}
                      legalEntityId={row.legalEntityId}
                      collapseCurrentProfile
                      onOpenForm={mayWrite && !editing ? openProfileForm : undefined}
                    />
                  </section>
                ),
              },
              {
                id: 'identity-revisions',
                count: tabCounts.identityRevisions,
                content: (
                  <section className="bg-idpxyz-bg p-5">
                    <RevisionHistorySection
                      register={legalEntityRevisionHistoryOf(typeNameOf)}
                      subjectId={row.legalEntityId}
                      revision={row.revision}
                      version={readVersion}
                    />
                  </section>
                ),
              },
              {
                id: 'related',
                count: referenced ?? undefined,
                content: (
                  <section className="bg-idpxyz-bg p-5">
                    <LegalEntityReferencesSection legalEntityId={row.legalEntityId} references={references} />
                  </section>
                ),
              },
            ]
          : undefined
      }
      activeTab={activeTab}
      onActiveTabChange={setTab}
      contentWidth="fluid"
      viewState={viewState}
    />
    <ConfirmDialog
      renderFooter={confirmDialogFooter}
      open={pendingLeave !== null}
      tone="warning"
      title={pendingLeave?.kind === 'cancel' ? '放弃修改？' : '离开这一页？'}
      message="离开将放弃未保存的修改。"
      confirmLabel={pendingLeave?.kind === 'cancel' ? '放弃' : '离开'}
      cancelLabel="继续编辑"
      onConfirm={() => {
        if (pendingLeave !== null) leave(pendingLeave);
      }}
      onCancel={() => setPendingLeave(null)}
    />
    </>
  );
}
