import { useCallback, useEffect, useState } from 'react';
import { FileText, Handshake } from 'lucide-react';
import { useWithdrawMissingObject } from '../my-work/use-missing-object';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { BusinessPartyIdentityEditMode } from './BusinessPartyIdentityEditMode';
import { partyLiveRelationshipsOf, partyTileKindOf, type PartyTileKind } from './business-parties-workbench';
import { relationshipAmendHash, relationshipsOfPartyHash } from './business-parties-address';
import { identityCorrectionActionLabel } from './business-party-form';
import {
  closesTabOnExit,
  peekEditOrigin,
  profileEditTabOf,
  takeEditOrigin,
  type EditOrigin,
  type ProfileEditSectionId,
} from './business-party-edit-origin';
import { partyIsOurCompany } from './business-party-list';
import { panelProfileTabCountsOf, panelRelatedCountOf, type PanelRelatedTarget } from './business-party-panel-content';
import { panelHeaderActionsOf, panelHintOf } from './business-party-panel-first-screen';
import { businessPartyProfileVersionFact } from './business-party-profile';
import { CompanyLogoMark } from './CompanyLogoMark';
import { useTabViewState } from '../../templates/workspace-view-state';
import { PartyRelationshipRegistrationForm } from './PartyRelationshipRegistrationForm';
import { DetailPageTemplate, type DetailMeta, type TemplateViewState, type WorkspaceTabId } from '../../templates';
import { moduleInfoById } from '../../navigation';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState } from '../catalogue-view';
import type { BusinessPartyListResponseBody, BusinessPartyRecord, PartyRelationshipListResponseBody } from './api';
import { updateOrdinalLabel } from './presentation';
import { identityTakesRevisions } from './identity-write-entries';
import { StatusPill } from '../../components/StatusPill';
import { BusinessPartyMoreMenu, BusinessPartyTypeTags } from './BusinessPartyHeaderParts';
import { BusinessPartyIdentityHistory } from './BusinessPartyIdentityHistory';
import { BusinessPartyPanelRelated } from './BusinessPartyPanelRelated';
import { CompanyPartyProfile, BusinessPartyPanelContacts, BusinessPartyPanelSummary, BusinessPartyPanelVersions } from './BusinessPartyPanelSummary';
import { relationshipGraphDraftOf } from './party-relationship-graph';
import { partyRelationshipsComplete } from './party-relationships-of';
import { leadsNextStep } from './party-next-steps';
import { useBook } from './party-workspace-context';
import { usePartyRelationships } from './use-party-relationships';
import { partyOverviewStatesOf, usePartyOverviewLists } from './PartyOverviewSection';
import { Instant } from './detail-primitives';
import { RefText } from './copy-affordance';
import { useBusinessPartyIdentificationMeta } from './BusinessPartyIdentificationRows';
import { BusinessPartyProfileEditMode, useBusinessPartyProfiles } from './BusinessPartyProfileSection';
import { useRegistryWriteGrant } from '../use-operator-grants';
import { entryHint } from '../operator-grants';

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['business-parties'];

// 同一家单位只有一份读出：这一页各签的正文就是工作台右栏（BusinessPartyDetailPanel）各签的那几件，这里只换容器——页头、签条、
// 页脚动作条走对象页的共用模板（与公司主体对象页同一副骨架）。头区摆的东西与右栏头区同序：图标块、名称、状态与类型标签，下面
// 一行事实（编码、识别信息、生效日、资料版本）；动作也是同一组、同一套主次（panelHeaderActionsOf）。两处各写一套的时候，
// 同一家单位从列表点开与整页打开是两副样子、两组动作，人要学两遍。

/** 头区那一行事实，与右栏头区同一组：编码、识别信息、生效日、资料版本（我方公司的资料登在公司主体上，不摆那一格）。 */
function buildMeta(row: BusinessPartyRecord, identification: DetailMeta[], profileFact: string | null): DetailMeta[] {
  return [
    { label: '编码', value: <RefText value={row.partyId} name="编码" /> },
    ...identification,
    {
      label: row.status === 'REGISTERED' ? '将于' : '自',
      value: (
        <>
          <Instant value={row.effectiveFrom} precision="day" /> 生效
        </>
      ),
    },
    ...(profileFact === null ? [] : [{ label: '资料', value: profileFact }]),
  ];
}

// 通栏的签（登记记录、关联）在右栏里贴着栏边；对象页的正文区垫着底色、四周留白，给它们套一个与卡片同样的框。
const flushTabFrame = 'overflow-hidden rounded-lg border border-idpxyz-border bg-idpxyz-bg';

/**
 * 对象页按单位编码精确查询，关系登记等表单另用未筛选的单位候选。未找到时，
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
    emptyDescription: `客户、承运商、代理都从这里登记。${entryHint(mayWrite, '回到列表，在「新建」里登记第一家。')}`,
  });
}

/**
 * 参与方对象页（`#/business-parties/<参与方标识>`）。关系册由调用方传进来，只给登记表单建议修订号；这家单位名下的关系另按它
 * 筛着读。
 *
 * 与公司主体对象页同一副骨架（LegalEntityDetailPage）：概要、联系人、资料版本、登记记录、关联各是一签，一次只显一签。各签的
 * 正文与工作台右栏是同一份件；「找谁」与「和我们有哪些往来」在概要的右列，所以查看时不另带右栏。
 *
 * 两个编辑态都住在这一页里、由地址上的键决定（调用方判好传进来）：「更新资料」把概要签的卡换成可填的、联系人签换成表单的
 * 联系人那一组，两签合起来是一张表单、一起存；「更正名称与注册号」把概要签换成单位身份那一张卡。「保存 / 取消」钉在模板的页脚
 * 动作条，保存前的核对是一个对话框；页头的动作收起——一次只有一个编辑态。别的签照常能看，概要与联系人两签这时不随切签卸载。
 * 不是模态，所以「返回列表」与表单里的站内链接要离开时先问一句。
 */
export function BusinessPartyDetailPage({
  partyId,
  row,
  objectAnswer,
  addRelationship,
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
  tileKindOf,
}: {
  partyId: string;
  /** 册上对得上的那一行；册已取回却没有则为 null。 */
  row: BusinessPartyRecord | null;
  objectAnswer: ApiResult<BusinessPartyListResponseBody> | null;
  addRelationship: boolean;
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
  /** 关系图与关系表里对方的图标块按它自己的类型取，与名录的行同一份；页面手上有不带条件那一页的角色索引。 */
  tileKindOf?: (partyId: string) => PartyTileKind | null;
}) {
  const ours = pinned === true;
  const book = useBook();
  // 头区的类型标签与图标块按「在用的我方公司」说（读口在这一行上答的类别），与名录的行、右栏头区同一份；`ours` 说的是法人册上
  // 有没有公司主体钉着它（已停用的也算），管的是收不收往来单位资料。
  const oursActive = row !== null && partyIsOurCompany(row);
  const tileKind = partyTileKindOf(oursActive, roles);
  const [tab, setTab] = useTabViewState<WorkspaceTabId>('business-party.object-tab', 'summary');
  // 这家单位名下的合作关系按它筛着读（party-relationships-of.ts），不从整册的第一页里挑；整册的那一页只给登记表单建议修订号。
  const ownRelationships = usePartyRelationships(partyId);
  const retryAllRelationships = () => {
    retryRelationships();
    ownRelationships.retry();
  };
  const relationshipsComplete = partyRelationshipsComplete(ownRelationships.answer);
  // 全景各册一页只读一次：签上的合计、概要的卡与「关联」签用同一批缓存的读口。合计怎么算照右栏（panelRelatedCountOf）：
  // 任一段还没答出、或这家单位名下的关系没读全，签上就不显数，不拿半截数冒充总数。
  const lists = usePartyOverviewLists();
  const overview = partyOverviewStatesOf(partyId, ownRelationships.answer, lists);
  const relatedCount = panelRelatedCountOf(overview, relationshipsComplete);
  // 停用对话框说明里「名下还有几段在用的合作关系」的数取读口在这一行上答的（与工作台右栏同一个数）；行还没读到是 null。
  const liveRelationships = row === null ? null : partyLiveRelationshipsOf(row).live;
  const identificationMeta = useBusinessPartyIdentificationMeta(row);
  // 没有登记册配置写授予的操作者不摆登记与发布入口（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const grant = useRegistryWriteGrant();
  const mayWrite = grant.mayWrite;
  const viewState = viewStateOf(objectAnswer, row, retry, mayWrite);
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
  // 编辑态住在对象页的地址上；一次只开一个，「更正名称与注册号」在先。不是模态，离开前有没提交的输入先问一句。
  const editing = identityEditing && mayWrite && takesRevisions;
  const editingProfile = profileEditing && !identityEditing && mayWrite && takesRevisions && !ours;
  const anyEditing = editing || editingProfile;
  // 各签里的写入口（卡头的「编辑」、就地登记与结束关系、客户账户的新增与停用）在编辑态里都收起：一页一个写口在开。
  const writable = mayWrite && !anyEditing;
  // 这一次编辑是不是从名录右栏进来的（business-party-edit-origin.ts）：是，退出后回名录那张标签——它一直挂着，进来之前的分栏
  // 与选中行都还在；不是（在本页自己点的、刷新或深链进来的），照旧留在本页。渲染时只看不取，取走放在提交之后。
  const editRequested = identityEditing || profileEditing;
  const [takenOrigin, setTakenOrigin] = useState<EditOrigin | null>(null);
  // 在本页卡头点「编辑」进来的那一次要落到哪一段；页头的「更新资料」不指定。出了编辑态就清掉。
  const [ownSection, setOwnSection] = useState<ProfileEditSectionId | null>(null);
  useEffect(() => {
    if (!editRequested) {
      setTakenOrigin(null);
      setOwnSection(null);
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
  const entrySection = origin?.section ?? ownSection;
  const editEntryTab: WorkspaceTabId = editingProfile && entrySection ? profileEditTabOf(entrySection) : 'summary';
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
  // 页头的「更新资料」、各卡头的「编辑」与空状态里的那一枚进的是同一个编辑态；卡头的带上自己那一段，表单开出来就落在那里。
  const startProfileEdit = (section: ProfileEditSectionId | null = null) => {
    setRegisteringRelationship(false);
    setOwnSection(section);
    onEnterProfileEdit();
  };
  // 从概要跳进「关联」签时要落到的那一段；「关联」签落过之后交还。
  const [relatedTarget, setRelatedTarget] = useState<PanelRelatedTarget | null>(null);
  const clearRelatedTarget = useCallback(() => setRelatedTarget(null), []);
  const openRelated = (target: PanelRelatedTarget) => {
    setTab('related');
    setRelatedTarget(target);
  };
  // 「建立合作关系」就是「关联」签里那张就地的表单：切到签、把表单打开、落到那一段，不另造一处写口。
  const openRelationshipForm = () => {
    openRelated({ section: 'relationships' });
    setRegisteringRelationship(true);
  };
  const [openedFromDirectory, setOpenedFromDirectory] = useState(false);
  useEffect(() => {
    if (!addRelationship) { setOpenedFromDirectory(false); return; }
    if (openedFromDirectory || !writable || !grant.settled || row?.status !== 'EFFECTIVE') return;
    setTab('related');
    setRelatedTarget({ section: 'relationships' });
    setRegisteringRelationship(true);
    setOpenedFromDirectory(true);
  }, [addRelationship, openedFromDirectory, writable, grant.settled, row?.status, setTab]);

  // 表单里双方与角色三格此刻的值（表单报上来的，关着时是 null）：关系图上先把正在填的这一段画出来。
  const [draftParties, setDraftParties] = useState<{ holder: string; counterparty: string; role: string } | null>(null);
  const relationshipDraft =
    draftParties === null || !registeringRelationship
      ? null
      : relationshipGraphDraftOf(partyId, draftParties, (id) => knownParties?.find((party) => party.partyId === id)?.partyName ?? null);
  // 看这家单位名下的全部关系、确认或修改一段关系都在列表那张标签的工作台上：这一页在自己的标签上，够不着那边，走地址。本页填了一半的
  // 登记表单先问一句。
  const amendRelationship = (record: { relationshipId: string }) => {
    const leave = () => {
      window.location.hash = relationshipAmendHash(record.relationshipId);
    };
    if (registeringRelationship && relationshipUnsaved) setConfirming(() => leave);
    else leave();
  };
  const showAllRelationships = () => {
    const leave = () => {
      window.location.hash = relationshipsOfPartyHash(partyId);
    };
    if (registeringRelationship && relationshipUnsaved) setConfirming(() => leave);
    else leave();
  };
  const relationshipRegistration =
    writable && row
      ? {
          onOpen: () => setRegisteringRelationship(true),
          form: registeringRelationship ? (
            <PartyRelationshipRegistrationForm
              key={row.partyId}
              knownRelationships={knownRelationships}
              parties={listAnswer}
              self={{ partyId: row.partyId, name: row.partyName,company:!!row.directory?.companyIds.length,effectiveFrom:row.effectiveFrom }}
              onPartiesChange={setDraftParties}
              onRegistered={(_, all = []) => {
                addToast({ type: 'success', title: all.length > 1 ? `${all.length} 段合作关系已登记` : '合作关系已登记' });
                setRelationshipUnsaved(false);
                setRegisteringRelationship(false);
                retryAllRelationships();
              }}
              onUnsavedChange={setRelationshipUnsaved}
              onCancel={() =>
                relationshipUnsaved ? setConfirming(() => () => setRegisteringRelationship(false)) : setRegisteringRelationship(false)
              }
            />
          ) : null,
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

  const profileCounts = panelProfileTabCountsOf(profiles.answer, partyId);
  // 提示与头区两枚写动作的主次照右栏那一套（business-party-panel-first-screen.ts）。在用的段数与角色都取读口在这一行上答的。
  const hint = row === null ? null : panelHintOf(row, oursActive, liveRelationships, roles.length);
  const actions = row === null ? null : panelHeaderActionsOf(mayWrite, pinned, hint, row.status, takesRevisions, leadsNextStep(book, row.partyId));
  const requestCancel = () => (unsaved ? setConfirming(() => () => exitEditing()) : exitEditing());

  return (
    <>
    <DetailPageTemplate
      title={info.title}
      // 行读到了，标题就是这家单位的名称，编码在下面那一行事实里；还没读到（或册上没有）只有地址里的编码可摆。
      name={row?.partyName}
      identifier={row ? undefined : partyId}
      status={
        row ? (
          <>
            <StatusPill code={row.status} />
            <BusinessPartyTypeTags ours={oursActive} roles={roles} />
          </>
        ) : undefined
      }
      avatar={row ? <CompanyLogoMark logo={row.directory?.logo} name={row.partyName} fit /> : undefined}
      // 右栏只在「更新资料」时有，装「本次修改」；查看时「找谁」与「有哪些往来」在概要的右列。
      aside={row && editingProfile ? <div ref={setChangesSlot} /> : undefined}
      footer={anyEditing ? <div ref={setFooterSlot} /> : undefined}
      headerActions={
        <>
          {row && actions && !anyEditing ? (
            <>
              {/* 与右栏头区同一组、同一个次序：更新资料、建立合作关系、「更多」（复制编码、更正名称与注册号、停用）。 */}
              {actions.updateProfile ? (
                <Button
                  size="sm"
                  variant={actions.updateProfile === 'primary' ? 'default' : 'outline'}
                  className={actions.updateProfile === 'primary' ? `${primaryActionClass} type-body` : 'type-body text-idpxyz-breadcrumb'}
                  onClick={() => startProfileEdit()}
                >
                  <FileText className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  更新资料
                </Button>
              ) : null}
              {actions.registerRelationship ? (
                <Button
                  size="sm"
                  variant={actions.registerRelationship === 'primary' ? 'default' : 'outline'}
                  className={actions.registerRelationship === 'primary' ? `${primaryActionClass} type-body` : 'type-body text-idpxyz-breadcrumb'}
                  onClick={openRelationshipForm}
                >
                  <Handshake className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  建立合作关系
                </Button>
              ) : null}
              <BusinessPartyMoreMenu
                row={row}
                parties={listAnswer}
                liveRelationships={liveRelationships}
                onCorrectIdentity={() => {
                  setRegisteringRelationship(false);
                  onEnterIdentityEdit();
                }}
                ours={ours}
                onChanged={retry}
              />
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
      meta={row ? buildMeta(row, identificationMeta, ours ? null : businessPartyProfileVersionFact(profiles.answer, row.partyId)) : []}
      basicFields={[]}
      tabs={
        row
          ? [
              {
                id: 'summary' as const,
                // 编辑时这一签不随切签卸载：人去「关联」「资料版本」查一眼再回来，填了一半的表单还在。
                keepMounted: anyEditing,
                content: editing ? (
                  <section className="bg-idpxyz-bg p-5" aria-label={identityCorrectionActionLabel(ours)}>
                    <BusinessPartyIdentityEditMode
                      key={row.partyId}
                      row={row}
                      ours={ours}
                      knownParties={knownParties}
                      footerSlot={footerSlot}
                      onLanded={(sent) => {
                        addToast({ type: 'success', title: `已更正${sent ? `，登记为${updateOrdinalLabel(Number(sent.revision))}` : ''}` });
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
                      initialSection={entrySection}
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
                  // 概要排一列还是两列按这一块的宽度定（business-party-panel.css 的容器查询），所以外面要有那个容器。
                  <div className="business-party-panel-body">
                    <BusinessPartyPanelSummary
                      row={row}
                      roles={roles}
                      pinned={pinned}
                      profiles={profiles}
                      overview={overview}
                      retryRelationships={ownRelationships.retry}
                      relationshipsComplete={relationshipsComplete}
                      hint={hint}
                      mayWrite={writable}
                      takesRevisions={takesRevisions}
                      onUpdateProfile={(section) => startProfileEdit(section ?? null)}
                      onRegisterRelationship={openRelationshipForm}
                      onConfirmRelationship={amendRelationship}
                      onOpenContacts={() => setTab('contacts')}
                      onOpenRelated={openRelated}
                      onShowRelationships={showAllRelationships}
                    />
                  </div>
                ),
              },
              ...(ours
                ? [{ id: 'contacts' as const, count: row.contactCount, content: <CompanyPartyProfile row={row} contactsOnly /> }]
                : [
                    {
                      id: 'contacts' as const,
                      count: profileCounts.contacts ?? undefined,
                      // 编辑时不随切签卸载：槽位得一直在，表单的联系人那一组才有处落。
                      keepMounted: editingProfile,
                      content: editingProfile ? (
                        <section className="bg-idpxyz-bg p-5">
                          {/* 「更新资料」时表单的联系人那一组落在这里——查看时在哪一签，改的时候就在哪一签。限宽：一位联系人
                              点开是两列的格，撑满宽屏的话一格有八百多像素。 */}
                          <div ref={setContactsSlot} className="max-w-[60rem]" />
                        </section>
                      ) : (
                        <div>
                          <BusinessPartyPanelContacts
                            partyId={row.partyId}
                            profiles={profiles}
                            mayUpdateProfile={writable && takesRevisions}
                            takesRevisions={takesRevisions}
                          />
                        </div>
                      ),
                    },
                    {
                      id: 'profile-versions' as const,
                      count: profileCounts.versions ?? undefined,
                      content: (
                        <div>
                          <BusinessPartyPanelVersions
                            partyId={row.partyId}
                            registrationCountry={row.identityLayerRegistered ? row.registrationCountry : undefined}
                            profiles={profiles}
                            mayUpdateProfile={writable && takesRevisions}
                            takesRevisions={takesRevisions}
                            onUpdateProfile={(section) => startProfileEdit(section ?? null)}
                          />
                        </div>
                      ),
                    },
                  ]),
              {
                id: 'identity-revisions' as const,
                content: (
                  <section className={flushTabFrame}>
                    <BusinessPartyIdentityHistory row={row} />
                  </section>
                ),
              },
              {
                id: 'related' as const,
                count: relatedCount ?? undefined,
                // 就地登记合作关系的表单开着时这一签不随切签卸载：人去概要查一眼再回来，填了一半的表单还在。
                keepMounted: registeringRelationship,
                content: (
                  <section className={`business-party-panel-body ${flushTabFrame}`}>
                    <BusinessPartyPanelRelated
                      row={row}
                      ours={oursActive}
                      roles={roles}
                      centerKind={tileKind}
                      tileKindOf={tileKindOf}
                      overview={overview}
                      lists={lists}
                      relationships={ownRelationships.answer}
                      retryRelationships={ownRelationships.retry}
                      relationshipsComplete={relationshipsComplete}
                      relationshipRegistration={relationshipRegistration}
                      relationshipDraft={relationshipDraft}
                      onRelationshipEnded={writable ? retryAllRelationships : undefined}
                      onAmendRelationship={writable ? amendRelationship : undefined}
                      accountWrites={writable ? { parties: listAnswer } : undefined}
                      onShowRelationships={showAllRelationships}
                      target={relatedTarget}
                      onTargetHandled={clearRelatedTarget}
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
