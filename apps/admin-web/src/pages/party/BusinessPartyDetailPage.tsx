import { useEffect, useState, type ReactNode } from 'react';
import { useWithdrawMissingObject } from '../my-work/use-missing-object';
import { partyAnswersDomain } from './party-writes';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { BusinessPartyIdentityEditMode } from './BusinessPartyIdentityEditMode';
import { partyLiveRelationshipsOf, partyTileKindOf } from './business-parties-workbench';
import { closesTabOnExit, peekEditOrigin, profileEditTabOf, takeEditOrigin, type EditOrigin } from './business-party-edit-origin';
import { BusinessPartyAside } from './BusinessPartyAside';
import { PartyTile } from './party-role-visuals';
import { useTabViewState } from '../../templates/workspace-view-state';
import { PartyRelationshipRegistrationForm } from './PartyRelationshipRegistrationForm';
import { DetailPageTemplate, type DetailMeta, type TemplateViewState, type WorkspaceTabId } from '../../templates';
import { moduleInfoById } from '../../navigation';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import {
  listBusinessPartyRevisions,
  type BusinessPartyListResponseBody,
  type BusinessPartyRecord,
  type BusinessPartyRevisionListResponseBody,
  type PartyRelationshipListResponseBody,
} from './api';
import { updateOrdinalLabel } from './presentation';
import { identityTakesRevisions } from './identity-write-entries';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { StatusPill } from '../../components/StatusPill';
import { businessPartyRevisionHistoryNote, businessPartyRevisionTimeline } from './business-party-revisions';
import { BusinessPartyBanners, BusinessPartyMoreMenu, businessPartyHasBanners } from './BusinessPartyHeaderParts';
import { usePartyRelationships } from './use-party-relationships';
import { PartyOverviewSection, usePartyOverviewStates } from './PartyOverviewSection';
import { RevisionHistorySection, type RevisionHistoryRegister } from './RevisionHistorySection';
import { Instant } from './detail-primitives';
import { RefText } from './copy-affordance';
import { useBusinessPartyIdentificationMeta } from './BusinessPartyIdentificationRows';
import {
  BusinessPartyContactsReadout,
  BusinessPartyProfileEditMode,
  BusinessPartyProfileReadout,
  BusinessPartyProfileVersions,
  effectiveProfileOf,
  ourCompanyProfileNote,
  useBusinessPartyProfiles,
} from './BusinessPartyProfileSection';
import { useRegistryWriteGrant } from '../use-operator-grants';
import { entryHint } from '../operator-grants';

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['business-parties'];

/**
 * 对象页「登记记录」签与工作台详情栏「登记记录」签交给修订历史区的那几样（修订历史区是两册共用件 RevisionHistorySection）：
 * 判读在 business-party-revisions.ts（两册共用的本体在 revision-timeline.ts）。
 */
export const businessPartyRevisionHistory: RevisionHistoryRegister<BusinessPartyRevisionListResponseBody> = {
  subject: '参与方',
  endpoint: 'GET /commercial-business-parties/{partyId}/revisions',
  load: listBusinessPartyRevisions,
  answerKey: (partyId, version) => [partyAnswersDomain, 'business-party', partyId, version, 'revisions'],
  echoedSubjectId: (body) => body.partyId,
  timelineOf: (body) => businessPartyRevisionTimeline(body.revisions, formatInstant),
  noteOf: businessPartyRevisionHistoryNote,
};

function muted(text: string): ReactNode {
  return <span className="text-idpxyz-breadcrumb">{text}</span>;
}

// 版式照公司主体对象页：头区一行元信息、不摆大指标卡；分签走共用模板的固定签——「概要」是往来单位资料（ADR-0369）的读出与
// 技术详情，「联系人」「资料版本」读同一份资料修订链（我方公司不摆，资料登在公司主体上），「登记记录」是身份修订链，「关联」是
// 全景（合作关系、客户账户、公司主体、供应商协议、结算政策）。
// 身份这一层（名称、编码、识别信息、状态、生效与登记版次）只在头区出现一次，与右栏头区同一份；排查用的标识与依据收进技术详情。

function buildMeta(row: BusinessPartyRecord, related: number | undefined, identification: DetailMeta[]): DetailMeta[] {
  return [
    { label: '编码', value: <RefText value={row.partyId} name="编码" /> },
    ...identification,
    { label: '生效', value: <Instant value={row.effectiveFrom} precision="day" /> },
    ...(row.deactivatedAt ? [{ label: '停用', value: <Instant value={row.deactivatedAt} precision="day" /> }] : []),
    { label: '登记', value: updateOrdinalLabel(row.revision) },
    { label: '关联', value: related === undefined ? muted('…') : `${related} 项` },
  ];
}

/** 概要底部的技术详情：行名照原词，给对照排查的人（company-subject-ux「统一用语」表末那条）。 */
function technicalRowsOf(row: BusinessPartyRecord) {
  return [
    { label: '参与方标识', value: row.partyId },
    { label: '当前修订号', value: String(row.revision) },
    { label: '登记依据', value: row.basis },
    ...(row.deactivationBasis ? [{ label: '停用依据', value: row.deactivationBasis }] : []),
    { label: '租户', value: row.tenantId },
  ];
}

/**
 * 对象页的页面态。没有按标识的读口：行从参与方册列表里认。册已取回却没有这一标识，
 * 答「册上没有这个参与方」——不存在与其他租户的对象在这句话里不分，本页也不另发请求去分辨。
 */
function viewStateOf(
  answer: ApiResult<BusinessPartyListResponseBody> | null,
  row: BusinessPartyRecord | null,
  retry: () => void,
  mayWrite: boolean,
): TemplateViewState {
  if (answer === null) return { kind: 'loading' };
  if (answer.kind === 'outcome') {
    return row
      ? { kind: 'ready' }
      : {
          kind: 'empty',
          title: '没有这家单位',
          description: '没有登记过这个编码。请检查链接或编码是否正确。',
        };
  }
  return catalogueViewState(answer, 1, retry, {
    module: info,
    endpoint: 'GET /commercial-business-parties',
    emptyTitle: '还没有登记任何往来单位',
    emptyDescription: `客户、承运商、代理都从这里登记。${entryHint(mayWrite, '回到列表，用页头的「新增往来单位」登记第一家。')}`,
  });
}

/**
 * 参与方对象页（`#/business-parties/<参与方标识>`）。结构同工作台详情栏（BusinessPartyDetailPanel）。关系册答案由列表页
 * 持有、传进来（与关系册同一份），全景区不另取。
 *
 * 与公司主体对象页同一副骨架（LegalEntityDetailPage）：概要、联系人、资料版本、登记记录、关联各是一签，一次只显一签；宽屏上
 * 带右栏，把「找谁」与「和我们有哪些往来」提到首屏。
 *
 * 两个编辑态都住在这一页里、由地址上的键决定（调用方判好传进来）：「更新资料」把概要签的卡换成可填的、联系人签换成表单的
 * 联系人那一组，两签合起来是一张表单、一起存；「更正登记信息」把概要签换成单位身份那一张卡。「保存 / 取消」钉在模板的页脚
 * 动作条，保存前的核对是一个对话框；页头的动作收起——一次只有一个编辑态。别的签照常能看，概要与联系人两签这时不随切签卸载。
 * 不是模态，所以「返回列表」与表单里的站内链接要离开时先问一句。
 */
export function BusinessPartyDetailPage({
  partyId,
  row,
  listAnswer,
  retry,
  relationships,
  retryRelationships,
  onBack,
  onBackClosingTab,
  identityEditing,
  onEnterIdentityEdit,
  onExitIdentityEdit,
  profileEditing,
  onEnterProfileEdit,
  onExitProfileEdit,
  ours: pinned,
  roles,
}: {
  partyId: string;
  /** 册上对得上的那一行；册已取回却没有则为 null。 */
  row: BusinessPartyRecord | null;
  listAnswer: ApiResult<BusinessPartyListResponseBody> | null;
  retry: () => void;
  relationships: ApiResult<PartyRelationshipListResponseBody> | null;
  retryRelationships: () => void;
  onBack: () => void;
  /** 回名录那张标签，并把这张对象页的标签关掉：从名录进来的编辑态退出时用（这张标签是为那一次编辑才开的）。 */
  onBackClosingTab: () => void;
  /** 「更正名称」的编辑态：由地址判出（business-parties-address.ts 的 identityEditRequested）。 */
  identityEditing: boolean;
  /** 进编辑态：调用方改地址。 */
  onEnterIdentityEdit: () => void;
  /** 出编辑态：调用方改地址（后退或替换，由它按历史判）；`then` 是退出后还要去的地方，给了就替换地址再走。 */
  onExitIdentityEdit: (then?: () => void) => void;
  /** 「更新资料」的编辑态（ADR-0369）：由地址判出（business-parties-address.ts 的 profileEditRequested）。 */
  profileEditing: boolean;
  onEnterProfileEdit: () => void;
  onExitProfileEdit: (then?: () => void) => void;
  /**
   * 法人册上有没有公司主体钉着它，已停用的也算（business-party-list.ts 的 partiesPinnedByLegalEntities）：编辑态不摆注册号，也不摆往来单位资料。
   * null 是法人册还没答出；没取到（未配置、出错）由调用方答 false，写口照旧在服务端判。
   */
  ours: boolean | null;
  /** 这家单位此刻持有的角色（读口在这一行上答的类别）；概要按它判要不要提示客户补联系人。 */
  roles: readonly string[];
}) {
  const ours = pinned === true;
  const [tab, setTab] = useTabViewState<WorkspaceTabId>('business-party.object-tab', 'summary');
  // 这家单位名下的合作关系按它筛着读（party-relationships-of.ts），不从整册的第一页里挑；整册的那一页只给登记表单建议修订号。
  const ownRelationships = usePartyRelationships(partyId);
  const retryAllRelationships = () => {
    retryRelationships();
    ownRelationships.retry();
  };
  // 全景各段一页只读一次：签上的合计、右栏的合作关系与「关联」签用同一批缓存的读口。任一段还没答出或答不出，合计就是
  // undefined——签上不显数，不拿半截数冒充总数。
  const overview = usePartyOverviewStates(partyId, ownRelationships.answer);
  const related = Object.values(overview).every((state) => state.kind === 'answered')
    ? Object.values(overview).reduce((total, state) => total + (state.kind === 'answered' ? state.rows.length : 0), 0)
    : undefined;
  // 停用对话框说明里「名下还有几段在用的合作关系」的数取读口在这一行上答的（与工作台右栏同一个数）；行还没读到是 null。
  const liveRelationships = row === null ? null : partyLiveRelationshipsOf(row).live;
  const identificationMeta = useBusinessPartyIdentificationMeta(row);
  // 没有登记册配置写授予的操作者不摆登记与发布入口（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const grant = useRegistryWriteGrant();
  const mayWrite = grant.mayWrite;
  const viewState = viewStateOf(listAnswer, row, retry, mayWrite);
  useWithdrawMissingObject(viewState.kind === 'empty');
  // 查看者拿着编辑态地址进来（票 company-subject-section-edit/05）：授予已答出、明确没有写授予时清掉编辑键（替换地址）。加载期不动。
  useEffect(() => {
    if (identityEditing && grant.settled && !grant.mayWrite) onExitIdentityEdit();
  }, [identityEditing, grant.settled, grant.mayWrite, onExitIdentityEdit]);
  useEffect(() => {
    if (profileEditing && grant.settled && !grant.mayWrite) onExitProfileEdit();
  }, [profileEditing, grant.settled, grant.mayWrite, onExitProfileEdit]);
  // 登过停用的身份不再收新修订，往来单位也不再收新的一版资料（identity-write-entries.ts 的 identityTakesRevisions）：「更正登记
  // 信息」与「更新资料」两个编辑态都不开，页头那两枚与各处的「更新资料」也不摆。拿着编辑态地址进来的，与上面查看者那一种
  // 同样处理——行读到了、确知不收，就清掉编辑键；行还没读到时不动。
  const takesRevisions = row !== null && identityTakesRevisions(row);
  const refusesRevisions = row !== null && !takesRevisions;
  useEffect(() => {
    if (identityEditing && refusesRevisions) onExitIdentityEdit();
  }, [identityEditing, refusesRevisions, onExitIdentityEdit]);
  useEffect(() => {
    if (profileEditing && refusesRevisions) onExitProfileEdit();
  }, [profileEditing, refusesRevisions, onExitProfileEdit]);
  // 往来单位资料（ADR-0369）：概要、联系人与资料版本几处读同一份修订链。我方公司的资料在公司主体上，不读；法人册答出之前
  // 也先不读，免得先发一笔再认出是我方公司。
  const profiles = useBusinessPartyProfiles(partyId, false, pinned === false);
  // 编辑态住在对象页的地址上；一次只开一个，「更正登记信息」在先。不是模态，离开前有没提交的输入先问一句。
  const editing = identityEditing && mayWrite && takesRevisions;
  const editingProfile = profileEditing && !identityEditing && mayWrite && takesRevisions && !ours;
  const anyEditing = editing || editingProfile;
  // 这一次编辑是不是从名录右栏进来的（business-party-edit-origin.ts）：是，退出后回名录那张标签——它一直挂着，进来之前的分栏
  // 与选中行都还在；不是（在本页自己点的、刷新或深链进来的），照旧留在本页。渲染时只看不取，取走放在提交之后。
  const editRequested = identityEditing || profileEditing;
  const [takenOrigin, setTakenOrigin] = useState<EditOrigin | null>(null);
  useEffect(() => {
    if (!editRequested) {
      setTakenOrigin(null);
      return;
    }
    const taken = takeEditOrigin(partyId);
    if (taken !== null) setTakenOrigin(taken);
  }, [editRequested, partyId]);
  const origin = takenOrigin ?? (editRequested ? peekEditOrigin(partyId) : null);
  // 回名录时这张标签关不关（票 business-party-redesign/14，closesTabOnExit）：壳层为这一次编辑才开的那一张一并关掉，人自己
  // 开着的留着——编辑几家，标签条上不该多出几张人没开过的标签。
  const leaveTo = origin === null ? undefined : closesTabOnExit(origin) ? onBackClosingTab : onBack;
  // `then` 是退出后还要去的地方（表单里的站内链接）；没给就按来处走。
  const exitEditing = (then?: () => void) => (editingProfile ? onExitProfileEdit(then ?? leaveTo) : onExitIdentityEdit(then ?? leaveTo));
  // 模板留给表单的三个槽位：页脚动作条、联系人签（装表单的联系人那一组）、右栏（装「本次修改」）。
  const [footerSlot, setFooterSlot] = useState<HTMLElement | null>(null);
  const [contactsSlot, setContactsSlot] = useState<HTMLElement | null>(null);
  const [changesSlot, setChangesSlot] = useState<HTMLElement | null>(null);
  // 进编辑态先落到表单所在的签：人可能正停在「关联」上点的页头按钮，或带着编辑键的地址进来。从名录右栏卡头进来的落到
  // 那一段所在的签（联系人那一段在联系人签）。
  const editEntryTab: WorkspaceTabId = editingProfile && origin?.section ? profileEditTabOf(origin.section) : 'summary';
  useEffect(() => {
    if (anyEditing) setTab(editEntryTab);
    // 只在进出编辑态的那一下换签：之后人自己切到别的签看一眼，不该被拉回来。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyEditing]);
  const [unsaved, setUnsaved] = useState(false);
  // 要确认才做的那件事（放弃编辑态、放弃关系登记、离开）；null 即没在问。
  const [confirming, setConfirming] = useState<(() => void) | null>(null);
  const { addToast } = useToast();
  const knownParties = listAnswer?.kind === 'outcome' ? listAnswer.body.parties : null;
  // 全景区「合作关系」块就地登记（票 business-party-edit-mode/03）；与编辑态互斥，一页一个写口在开。
  const [registeringRelationship, setRegisteringRelationship] = useState(false);
  const [relationshipUnsaved, setRelationshipUnsaved] = useState(false);
  const knownRelationships = relationships?.kind === 'outcome' ? relationships.body.relationships : null;
  const startProfileEdit = () => {
    setRegisteringRelationship(false);
    onEnterProfileEdit();
  };
  // 资料空状态与客户提示里的「更新资料」与页头那一枚同一个去处；查看者、我方公司、登过停用的单位与编辑态中不摆。
  const profileUpdate = mayWrite && !ours && !anyEditing && takesRevisions ? startProfileEdit : undefined;
  const relationshipRegistration =
    mayWrite && row && !anyEditing
      ? {
          active: registeringRelationship,
          onOpen: () => setRegisteringRelationship(true),
          form: (
            <PartyRelationshipRegistrationForm
              key={row.partyId}
              knownRelationships={knownRelationships}
              parties={listAnswer}
              self={{ partyId: row.partyId, name: row.partyName }}
              onRegistered={() => {
                addToast({ type: 'success', title: '合作关系已登记' });
                setRelationshipUnsaved(false);
                setRegisteringRelationship(false);
                retryAllRelationships();
              }}
              onUnsavedChange={setRelationshipUnsaved}
              onCancel={() =>
                relationshipUnsaved ? setConfirming(() => () => setRegisteringRelationship(false)) : setRegisteringRelationship(false)
              }
            />
          ),
        }
      : undefined;
  const confirmDialog = (
    <ConfirmDialog
      renderFooter={confirmDialogFooter}
      open={confirming !== null}
      tone="warning"
      title="放弃修改？"
      message="有内容还没有保存，离开后填写的内容不会保留。"
      confirmLabel="放弃"
      cancelLabel="继续编辑"
      onConfirm={() => {
        const run = confirming;
        setConfirming(null);
        run?.();
      }}
      onCancel={() => setConfirming(null)}
    />
  );

  const contacts = row && !ours ? effectiveProfileOf(profiles, row.partyId) : null;
  const profileVersionCount = contacts?.body ? contacts.body.revisions.length : undefined;
  const contactCount = contacts?.body ? (contacts.record?.contacts.length ?? 0) : undefined;
  const requestCancel = () => (unsaved ? setConfirming(() => () => exitEditing()) : exitEditing());

  return (
    <>
    <DetailPageTemplate
      title={info.title}
      identifier={row?.partyName ?? partyId}
      status={row ? <StatusPill code={row.status} /> : undefined}
      avatar={row ? <PartyTile kind={partyTileKindOf(ours, roles)} /> : undefined}
      aside={
        row ? (
          editingProfile ? (
            <div ref={setChangesSlot} />
          ) : editing ? undefined : (
            <BusinessPartyAside
              ours={ours}
              contacts={contacts?.body ? (contacts.record?.contacts ?? []) : undefined}
              relationships={overview.relationships}
              activeTab={tab}
              onShowTab={setTab}
            />
          )
        ) : undefined
      }
      footer={anyEditing ? <div ref={setFooterSlot} /> : undefined}
      headerActions={
        <>
          {row && !anyEditing ? (
            <>
              {mayWrite && !ours && takesRevisions ? (
                <Button size="sm" variant="default" className={`${primaryActionClass} type-body`} onClick={startProfileEdit}>
                  更新资料
                </Button>
              ) : null}
              {mayWrite && takesRevisions ? (
                <Button
                  size="sm"
                  variant={ours ? 'default' : 'outline'}
                  className={ours ? `${primaryActionClass} type-body` : 'type-body text-idpxyz-breadcrumb'}
                  onClick={() => {
                    setRegisteringRelationship(false);
                    onEnterIdentityEdit();
                  }}
                >
                  更正登记信息
                </Button>
              ) : null}
              <BusinessPartyMoreMenu row={row} parties={listAnswer} liveRelationships={liveRelationships} onChanged={retry} />
            </>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            className="type-body text-idpxyz-breadcrumb"
            onClick={() => {
              if (anyEditing) {
                const leave = () => exitEditing(onBack);
                if (unsaved) setConfirming(() => leave);
                else leave();
              } else if (registeringRelationship && relationshipUnsaved) setConfirming(() => onBack);
              else onBack();
            }}
          >
            返回列表
          </Button>
        </>
      }
      meta={row ? buildMeta(row, related, identificationMeta) : []}
      basicFields={[]}
      sections={
        row
          ? [
              ...(businessPartyHasBanners(row)
                ? [
                    {
                      id: 'attention',
                      title: '需要处理',
                      content: (
                        <div className="flex flex-col gap-2">
                          <BusinessPartyBanners row={row} />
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
                id: 'summary' as const,
                // 编辑时这一签不随切签卸载：人去「关联」「资料版本」查一眼再回来，填了一半的表单还在。
                keepMounted: anyEditing,
                content: editing ? (
                  <section className="bg-idpxyz-bg p-5" aria-label="更正登记信息">
                    <BusinessPartyIdentityEditMode
                      key={row.partyId}
                      row={row}
                      ours={ours}
                      knownParties={knownParties}
                      footerSlot={footerSlot}
                      onLanded={(sent) => {
                        addToast({ type: 'success', title: `登记信息已更正${sent ? `，登记为${updateOrdinalLabel(Number(sent.revision))}` : ''}` });
                        setUnsaved(false);
                        retry();
                        exitEditing();
                      }}
                      onUnsavedChange={setUnsaved}
                      onCancel={requestCancel}
                    />
                  </section>
                ) : editingProfile ? (
                  <section className="bg-idpxyz-bg p-5" aria-label="更新资料">
                    <BusinessPartyProfileEditMode
                      key={row.partyId}
                      partyId={row.partyId}
                      registrationCountry={row.identityLayerRegistered ? row.registrationCountry : undefined}
                      footerSlot={footerSlot}
                      contactsSlot={contactsSlot}
                      changesSlot={changesSlot}
                      onShowTab={setTab}
                      initialSection={origin?.section ?? null}
                      onLanded={(sent) => {
                        addToast({ type: 'success', title: `资料已更新${sent ? `，登记为第 ${sent.revision} 版` : ''}` });
                        setUnsaved(false);
                        exitEditing();
                      }}
                      onUnsavedChange={setUnsaved}
                      onRequestLeave={(href) => {
                        if (href === null) return requestCancel();
                        const leave = () => exitEditing(() => (window.location.hash = href));
                        if (unsaved) setConfirming(() => leave);
                        else leave();
                      }}
                    />
                  </section>
                ) : (
                  <section className="bg-idpxyz-bg p-5">
                    {ours ? (
                      <p className="type-value leading-6 text-idpxyz-breadcrumb">{ourCompanyProfileNote}</p>
                    ) : (
                      <BusinessPartyProfileReadout
                        partyId={row.partyId}
                        query={profiles}
                        registrationCountry={row.identityLayerRegistered ? row.registrationCountry : undefined}
                        roles={roles}
                        takesRevisions={takesRevisions}
                        onUpdate={profileUpdate}
                      />
                    )}
                    <TechnicalDetails className="mt-4" rows={technicalRowsOf(row)} />
                  </section>
                ),
              },
              ...(ours
                ? []
                : [
                    {
                      id: 'contacts' as const,
                      count: contactCount,
                      // 编辑时不随切签卸载：槽位得一直在，表单的联系人那一组才有处落。
                      keepMounted: editingProfile,
                      content: (
                        <section className="bg-idpxyz-bg p-5">
                          {editingProfile ? (
                            // 「更新资料」时表单的联系人那一组落在这里——查看时在哪一签，改的时候就在哪一签。限宽：一位联系人
                            // 点开是两列的格，撑满宽屏的话一格有八百多像素。
                            <div ref={setContactsSlot} className="max-w-[60rem]" />
                          ) : (
                            <BusinessPartyContactsReadout partyId={row.partyId} query={profiles} takesRevisions={takesRevisions} onUpdate={profileUpdate} />
                          )}
                        </section>
                      ),
                    },
                    {
                      id: 'profile-versions' as const,
                      count: profileVersionCount,
                      content: (
                        <section className="bg-idpxyz-bg p-5">
                          <BusinessPartyProfileVersions partyId={row.partyId} query={profiles} takesRevisions={takesRevisions} onUpdate={profileUpdate} />
                        </section>
                      ),
                    },
                  ]),
              {
                id: 'identity-revisions' as const,
                content: (
                  <section className="bg-idpxyz-bg p-5">
                    <RevisionHistorySection register={businessPartyRevisionHistory} subjectId={row.partyId} revision={row.revision} />
                  </section>
                ),
              },
              {
                id: 'related' as const,
                count: related,
                content: (
                  <section className="bg-idpxyz-bg p-5">
                    <PartyOverviewSection
                      partyId={row.partyId}
                      partyName={row.partyName}
                      ours={ours}
                      relationships={ownRelationships.answer}
                      retryRelationships={retryAllRelationships}
                      relationshipRegistration={relationshipRegistration}
                      onRelationshipEnded={mayWrite && !anyEditing ? retryAllRelationships : undefined}
                      accountWrites={mayWrite && !anyEditing ? { parties: listAnswer } : undefined}
                    />
                  </section>
                ),
              },
            ]
          : undefined
      }
      activeTab={tab}
      onActiveTabChange={setTab}
      contentWidth="fluid"
      viewState={viewState}
    />
    {confirmDialog}
    </>
  );
}
