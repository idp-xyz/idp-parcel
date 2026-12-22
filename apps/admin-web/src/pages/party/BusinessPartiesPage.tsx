import { directAndInternal, cooperationCategories, cooperationCategory, type CooperationCategory } from './cooperation';
import { authorizedDeliveringPartyRole, readAuthorizedDeliveryScope } from './authorized-delivery-scope';
import { newDeliveryHash, newDeliveryAccount, deliveryRecordsIn } from './business-parties-address';
import { listOurCompanies } from './company-parties';
import { useAnswer } from '../../query/answers';
import { partyAnswersDomain } from './party-writes';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { useMarkUnsavedInput } from '../../templates/unsaved-input';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { usePushedAddress } from '../../templates/use-pushed-address';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { AlertTriangle, ArrowLeft, Handshake, MoreHorizontal, Plus } from 'lucide-react';
import { Button, ConfirmDialog, DropdownMenu, MenuItem } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { toggleWorkbenchSort, useTabReturn, type WorkbenchSort } from '../../templates';
import type { TemplateViewState } from '../../templates/state-slot';
import { moduleInfoById } from '../../navigation';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { hasUnsavedDraft, registrationGroup } from './unsaved-guard';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneText } from '../../components/status-tone';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState } from '../catalogue-view';
import { catalogueConditionsNarrow, type CatalogueConditions, type CataloguePage } from '../catalogue-query';
import { useCatalogueCursor, useSettledKeyword, type CatalogueCursor } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import {
  listBusinessParties,
  listGroupLegalEntities,
  listPartyRelationships,
  type BusinessPartyListResponseBody,
  type BusinessPartyRecord,
  type PartyRelationshipRecord,
} from './api';
import { useBoundTenant } from '../use-operator-binding';
import { useVisited } from './keep-alive-tabs';
import { StatusPill } from '../../components/StatusPill';
import { labelOf, partyRoleLabels, serviceCategoriesText } from './presentation';
import { Instant, UnknownPartyName, filterSelectClass } from './detail-primitives';
import { useRegisterList } from './register-list';
import { BusinessPartyRegistrationForm } from './BusinessPartyRegistrationForm';
import { PartyRelationshipRegistrationForm } from './PartyRelationshipRegistrationForm';
import { IdentityDeactivationForm } from './IdentityDeactivationForm';
import {
  businessPartiesViewOf,
  businessPartyObjectHash,
  businessPartyRegisters,
  deactivationPresetOf,
  deliveryAuthorizationPresetOf,
  withoutDeliveryAuthorizationPreset,
  relationshipAmendTargetOf,
  withoutRelationshipAmendTarget,
  relationshipsOfPartyIn,
  withoutRelationshipsOfParty,
  identityEditHash,
  identityEditRequested,
  isRegisterPageBook,
  profileEditHash,
  profileEditRequested,
  registerViewHash,
  listAfterRegistrationHash,
  withoutDeactivationPreset,
  type BusinessPartyRegister,
  type DeactivationPreset,
  type DeliveryAuthorizationPreset,
  type RegisterPageBook,
} from './business-parties-address';
import type { BusinessPartyDraft } from './business-party-form';
import {
  deliveryAuthorizationPrefill,
  partyRelationshipAmendable,
  partyRelationshipAmendPrefill,
  partyRelationshipApprovalPrefill,
  partyRelationshipFormIntro,
  type PartyRelationshipDraft,
} from './party-relationship-form';
import { currentDisplayTimeZone } from '../moment';
import { BusinessPartyDetailPage } from './BusinessPartyDetailPage';
import { BusinessPartyDetailPanel } from './BusinessPartyDetailPanel';
import { retainSelectedRows, selectedRows } from '../../templates/list-selection';
import { directoryConditions, emptyDirectoryFilters, refreshCheckedParties, validityWindow } from './party-directory';
import { useDirectoryColumns } from './PartyDirectoryColumns';
import { PartyDirectoryFilters } from './PartyDirectoryFilters';
import { CompanyLogoMark } from './CompanyLogoMark';
import {
  AttentionItem,
  BusinessPartiesPageHead,
  BusinessPartiesViewTabs,
  PartyFilterChip,
  PartyRosterHead,
  type PartyRefresh,
  type RefreshOutcome,
  type ViewTab,
} from './BusinessPartiesChrome';
import { heldCataloguePage } from './held-catalogue-page';
import { PartyWorkbench, type PartyWorkbenchColumn } from './PartyWorkbench';
import { PartyRoster, PartyRosterStatus, partyRosterSelectClass } from './PartyRoster';
import { partyRosterTypeOf, rememberedPartyExpired, rememberedPartyOnReturn, selectedPartyRowOf, type RememberedParty } from './party-roster';
import {
  facetCountsOf,
  facetOptionShown,
  formatCount,
  partyFilteredFooterCountText,
  partyFooterCountText,
  partyServiceOptionsOf,
  partyStatusOptionsOf,
  partyTileKindOfRow,
  partyTypeAllCount,
  partyTypeChipsOf,
  statusCountsOf,
} from './business-parties-workbench';
import { EmptyState } from '../../components/states';
import { PartyRelationshipDetailPanel } from './PartyRelationshipDetailPanel';
import {
  businessPartyListConditions,
  businessPartyNoMatchNote,
  defaultBusinessPartySort,
  partiesPinnedByLegalEntities,
  partyIsOurCompany,
  partyRolesOf,
  type BusinessPartyServiceFilter,
  type BusinessPartyStatusFilter,
  type BusinessPartyTypeFilter,
} from './business-party-list';
import {
  defaultPartyRelationshipSort,
  partyRelationshipListConditions,
  partyRelationshipNeedsAttention,
  partyRelationshipNoMatchNote,
  partyRelationshipRoleFilterOf,
  partyRelationshipRoleFilterOptions,
  partyRelationshipStatusFilterOptions,
  type PartyRelationshipRoleFilter,
  type PartyRelationshipStatusFilter,
} from './party-relationship-list';
import { completeRegisterRows } from '../complete-register';
import { OurCompanyNetworkPanel } from './OurCompanyNetworkPanel';
import {
  matchesOurCompanySearch,
  ourCompanyNetworkRows,
  ourCompanyRosterLineOf,
  type OurCompanyNetworkRow,
  type RoleCount,
} from './our-company-network';
import { useMayWriteRegistry } from '../use-operator-grants';
import { entryHint } from '../operator-grants';

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['business-parties'];

/**
 * 本页三个视图。身份册与关系册分册而不并表，理由见 BusinessPartiesPage 头注。「我方公司」不是第三本登记册，是以我方公司为
 * 主体把关系册重新组合一遍（our-company-network.ts，票 business-party-relationship-graph/02）。
 */
type Book = 'identities' | 'relationships' | 'network' | 'deliveries';

function cooperationCounts() {
  return listPartyRelationships({ filters: { category: directAndInternal }, pageSize: 20 });
}
function deliveryCounts() {
  return listPartyRelationships({ filters: { category: ['DELIVERY'] }, pageSize: 20 });
}

// 关系状态的圆点：候选与已生效是在用的两格，三种终局一色——终局之间的分别由状态徽章说，圆点只说「还在不在用」。
const relationshipStatusDotClass: Record<string, string> = {
  CANDIDATE: 'bg-sky-400',
  EFFECTIVE: 'bg-emerald-400',
  EXPIRED: 'bg-gray-400',
  REVOKED: 'bg-gray-400',
  SUPERSEDED: 'bg-gray-400',
};

function PartyCell({ id, name, nameKnown }: { id: string; name: string | undefined; nameKnown: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {!nameKnown && <AlertTriangle className={`h-3 w-3 shrink-0 ${statusToneText.warning}`} aria-label="待查" />}
      <span className="truncate text-idpxyz-textBright" title={nameKnown ? `${name}（${id}）` : id}>
        {nameKnown ? name : <UnknownPartyName />}
      </span>
    </div>
  );
}

// 关系册的列。主列只留双方、角色、状态与有效期；关系标识、修订号、适用范围、依据与后继进详情栏底部的「技术详情」。方向由
// 持有方 → 相对方的两列次序表达（CONTEXT：方向由「哪一方对哪一方持有该角色」表达），单设一列没有第二份事实可载。
// 终止时点是状态格的内容：撤销或到期只影响生效边界后的新决定，看这格的人需要知道边界在哪。表头只有有效期可排：排序下推到
// 读口（party-relationship-list.ts 的 partyRelationshipSortColumns），读口不按双方排。列表窄了先收有效期：这一格最宽，
// 两端另在详情栏的事实条上；右栏开着时角色、对方、状态三列各收窄一些，好给持有方的名称留出位置，再窄状态一列也收。
const relationshipColumns: PartyWorkbenchColumn<PartyRelationshipRecord>[] = [
  {
    key: 'holder',
    header: '往来单位',
    width: 280,
    render: (row) => (
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${relationshipStatusDotClass[row.status] ?? 'bg-idpxyz-textMuted'} ${
            partyRelationshipNeedsAttention(row) ? 'animate-pulse' : ''
          }`}
          aria-hidden="true"
        />
        <PartyCell id={row.holderId} name={row.holderName} nameKnown={row.holderNameKnown} />
      </div>
    ),
  },
  {
    key: 'role',
    header: '角色',
    width: 140,
    narrowWidth: 100,
    skeleton: 60,
    render: (row) => {
      const label = labelOf(partyRoleLabels, row.role);
      return (
        <span className="block truncate text-idpxyz-text" title={label}>
          {label}
          <span className="block type-caption text-idpxyz-breadcrumb">{cooperationCategories[cooperationCategory(row)]}</span>
        </span>
      );
    },
  },
  {
    key: 'counterparty',
    header: '合作公司',
    width: 280,
    narrowWidth: 170,
    skeleton: 150,
    render: (row) => <PartyCell id={row.counterpartyId} name={row.counterpartyName} nameKnown={row.counterpartyNameKnown} />,
  },
  {
    key: 'status',
    header: '状态',
    width: 130,
    narrowWidth: 120,
    // 右栏开着、列表窄到四列收到最窄也放不下时这一列不摆：行首的圆点仍说在不在用，选中的那一段的状态在右栏里。
    minListWidth: 570,
    skeleton: 64,
    render: (row) => (
      <div className="flex flex-col items-start gap-0.5 whitespace-nowrap">
        <StatusPill code={row.status} />
        {row.endedAt ? (
          <span className="type-caption leading-4 text-idpxyz-breadcrumb">
            自 <Instant value={row.endedAt} precision="day" />
          </span>
        ) : null}
      </div>
    ),
  },
  {
    key: 'validity',
    header: '有效期',
    width: 150,
    skeleton: 84,
    sortKey: 'effective-start',
    minListWidth: 960,
    // 起止各占一行、只显到日：排成一行、带到秒要两百多像素。无终点说「长期有效」；完整时刻在悬停里。
    render: (row) => (
      <div className="flex flex-col whitespace-nowrap tabular-nums leading-4 text-idpxyz-text">
        <span>
          <Instant value={row.effectiveStartsAt} precision="day" />
        </span>
        <span className="text-idpxyz-breadcrumb">
          → {row.effectiveEndsAt ? <Instant value={row.effectiveEndsAt} precision="day" /> : '长期有效'}
        </span>
      </div>
    ),
  },
];

/**
 * 登记入口与登记视图的用词。册名取读册自己的词，不为登记另造说法；「停用」取身份状态格里的封闭词（已停用）。页头只属于占
 * 整页的那两本册；合作关系的表单摆在合作关系视图里，它的说明在表单自己的头一段。两本册各有各的入口（「新增往来单位」、
 * 某家单位菜单里的「停用」），页上不摆互相切换的签：来新增的人用不着停用，摆着只会让人以为新增还有第二步。
 */
const registerActionLabels: Record<BusinessPartyRegister, string> = {
  'business-party': '新增往来单位',
  'party-relationship': '建立合作关系',
  'identity-deactivation': '停用…',
};

const registerHeadings: Record<RegisterPageBook, { title: string; subtitle: string }> = {
  'business-party': {
    title: '新增往来单位',
    subtitle: '登记单位基本信息，并按需建立合作关系。',
  },
  'identity-deactivation': {
    title: '停用',
    subtitle: '停用后不再按它办新业务，已有记录保留；公司主体与客户账户也在这里停用',
  },
};

// 整页登记视图左上角那枚返回钮的字：退出后回到的是进来之前停着的那个视图，钮上就叫它的名字，不一律叫「返回列表」。
const registerReturnLabels: Record<Book, string> = {
  identities: '返回名录',
  relationships: '返回合作关系',
  deliveries: '返回代送授权',
  network: '返回我方合作网络',
};

// 列表视图里就地开着的表单有没提交的输入、又要被收掉时问的那句话。
const rosterDraftDiscardNote = '有内容还没有保存，离开名录后填写的内容不会保留。';
const relationshipFormDiscardNote = '合作关系登记还没有保存，离开后填写的内容不会保留。';

/** 「我方公司」一行里按角色的段数：「客户 2 · 承运商代理 1」；关系册没答出显「—」，不拿 0 冒充「没有」。 */
function roleCountsText(counts: readonly RoleCount[], answered: boolean): string {
  if (!answered) return '—';
  if (counts.length === 0) return '—';
  return counts.map(({ role, count }) => `${labelOf(partyRoleLabels, role)} ${count}`).join(' · ');
}

/**
 * 整页登记视图里的两张表单：往来单位与停用（ADR-0085，票 admin-write-faces/02 切片 02c；自票 admin-web-group-legal-entities/10
 * 起各册都是逐字段表单，ADR-0101 决定八自裁）。合作关系那一册的表单不在这里：它摆在
 * 合作关系视图里、表的上方（票 business-party-redesign/11）。
 *
 * 停用这一本摆在本页，理由是本页读得见它刚写进去的那两件：停用每项必填 basis，而三个身份读面里只有身份本体册把
 * 停用时点与停用依据都渲染出来——法人册那格只有时点。登在哪里看得见结果就摆哪里，这是「写签跟着读签走」在本册
 * 上的落法。
 *
 * **不按 kind 切成两册**：停用口一个命令带种类，法人与客户账户的停用也走它。切册就得让每页拒收非本页那种 kind，
 * 那是管理台编一条服务端没有的约束——页面不教一条不真的规则。停用表单里种类是一格下拉，别处读面上结果的去处由
 * 格下那句说出。
 *
 * 换册即换表单：各册草稿是各自表单的内部状态，各册的格互不相容，一册的草稿从不带进另一册。访问过的表单切走后仍挂着、
 * 只藏起来，切回来草稿还在（票 party-commercial-uiux/09）：此前切走即卸载，切到别的册查一眼再回来，填了一半的整张表单
 * 就没了。离开登记视图才卸载，卸载前页面按各表单报上来的「有没提交的输入」先确认。
 */
function RegisterForms({
  register,
  parties,
  leaveCreation,
  ourCompanies,
  companyReadFailed,
  retryCompanies,
  onPartyRegistered,
  onDeactivated,
  preset,
  reportUnsaved,
  onCancelPartyRegistration,
}: {
  register: RegisterPageBook;
  /** 页面持有的参与方列表答案：停用表单参与方那一册取它，不另读（票 13 第 5 条）。 */
  parties: ApiResult<BusinessPartyListResponseBody> | null;
  leaveCreation: MutableRefObject<(() => void) | null>;
  /** 建立合作关系时可选择的我方公司。 */
  ourCompanies: readonly BusinessPartyRecord[] | null;
  companyReadFailed: boolean;
  retryCompanies: () => void;
  /** 登记表单落册后的回调，带着登记成的那一笔；页面据它重取并选中刚登的那一行。 */
  onPartyRegistered: (sent: BusinessPartyDraft | null) => void;
  onDeactivated: () => void;
  /** 深链带来的停用预填。 */
  preset: DeactivationPreset | null;
  reportUnsaved: Record<BusinessPartyRegister, (unsaved: boolean) => void>;
  /** 新增往来单位那张表单动作条里的「取消」：与页头的返回钮同一件事，有没提交的输入时页面先问。 */
  onCancelPartyRegistration: () => void;
}) {
  const seen = useVisited(register);
  return (
    <>
      {seen('business-party') ? (
        <div className={register === 'business-party' ? 'contents' : 'hidden'}>
          <BusinessPartyRegistrationForm
            leaveCreation={leaveCreation}
            ourCompanies={ourCompanies}
            companyReadFailed={companyReadFailed}
            retryCompanies={retryCompanies}
            onRegistered={onPartyRegistered}
            onUnsavedChange={reportUnsaved['business-party']}
            onCancel={onCancelPartyRegistration}
          />
        </div>
      ) : null}
      {seen('identity-deactivation') ? (
        <div className={register === 'identity-deactivation' ? 'contents' : 'hidden'}>
          <IdentityDeactivationForm
            parties={parties}
            onDeactivated={onDeactivated}
            preset={preset}
            onUnsavedChange={reportUnsaved['identity-deactivation']}
          />
        </div>
      ) : null}
    </>
  );
}

const noUnsaved: Record<BusinessPartyRegister, boolean> = {
  'business-party': false,
  'party-relationship': false,
  'identity-deactivation': false,
};

/**
 * 一册的游标那一页只在列表视图里取：钩子挂在这一层，页面先按地址判出对象页或登记视图、提前返回时不渲它，也就不白取一页。
 * `load` 要是模块级的读口函数（useCatalogueCursor 的约定）。
 */
function CatalogueCursorScope<C extends CatalogueConditions, Body extends { page: CataloguePage }>({
  table,
  conditions,
  load,
  children,
}: {
  table: string;
  conditions: C;
  load: (conditions: C, after: string | null) => Promise<ApiResult<Body>>;
  children: (cursor: CatalogueCursor<Body>) => ReactNode;
}) {
  return <>{children(useCatalogueCursor('party', conditions, load, table))}</>;
}

// 垫着上一页重读时（held-catalogue-page.ts）表格区的页面态：摆着的是行，不是骨架，也不是空态。
const heldViewState: TemplateViewState = { kind: 'ready' };

/** 游标那一页此刻的样子，页头的刷新钮要的那两样：在不在途、答成了没有。 */
interface CursorRefreshState {
  pending: boolean;
  outcome: RefreshOutcome;
}

/**
 * 把游标那一页的重取、在途与结果报给页头的刷新钮。页头与视图签挂在三个视图之上、换视图不重挂（键盘在签上换视图，焦点才留得
 * 在签上），而游标挂在视图里面（CatalogueCursorScope）——页头够不着它，由视图报上去。不画任何东西。
 */
function CursorRefreshReport({
  retry,
  pending,
  outcome,
  retryRef,
  onReport,
}: {
  retry: () => void;
  pending: boolean;
  outcome: RefreshOutcome;
  retryRef: MutableRefObject<() => void>;
  onReport: (state: CursorRefreshState) => void;
}) {
  // retry 每次渲染都是新闭包（带着这一页的游标与页面上别的重取），每次渲染后都换上最新的一个。
  useEffect(() => {
    retryRef.current = retry;
  });
  const ok = outcome.ok;
  const message = outcome.ok ? undefined : outcome.message;
  useEffect(() => {
    onReport({ pending, outcome: ok ? { ok: true } : { ok: false, message } });
  }, [pending, ok, message, onReport]);
  return null;
}

/**
 * 把选中的那家在当前这一页上的行报给页面记下，并在记着的那一行过期时让页面收起右栏（party-roster.ts 的 selectedPartyRowOf 与
 * rememberedPartyExpired）。分不分栏在页面那一层判，当前这一页挂在视图里面（CatalogueCursorScope）——页面够不着它，由视图报
 * 上去，做法同 CursorRefreshReport。不画任何东西。两个回调要是稳定引用。
 */
function SelectedPartyMemory({
  currentPage,
  onCurrentPage,
  pageRow,
  expired,
  onSeen,
  onExpired,
}: {
  currentPage: BusinessPartyRecord[] | null;
  onCurrentPage: (rows: BusinessPartyRecord[]) => void;
  /** 选中的那家在当前这一页上的行；不在这一页上、或没有选中是 null。 */
  pageRow: BusinessPartyRecord | null;
  expired: boolean;
  onSeen: (row: BusinessPartyRecord) => void;
  onExpired: () => void;
}) {
  useLayoutEffect(() => {
    if (currentPage) onCurrentPage(currentPage);
  }, [currentPage, onCurrentPage]);
  useEffect(() => {
    if (pageRow !== null) onSeen(pageRow);
  }, [pageRow, onSeen]);
  useEffect(() => {
    if (expired) onExpired();
  }, [expired, onExpired]);
  return null;
}

/** 页头刷新钮收尾时报什么：答出来了（空册也是答出来了）报成功，别的把状态件的说明带上。在途时报什么都不会被用到。 */
function refreshOutcomeOf(viewState: TemplateViewState): RefreshOutcome {
  if (viewState.kind === 'ready' || viewState.kind === 'empty' || viewState.kind === 'loading') return { ok: true };
  return { ok: false, message: viewState.description };
}

/** 签上的总数取不带条件那一问答复的 page.total：那一问没有收窄，数的就是整册；没答出或读口不给总数就不显。 */
function registerTotalOf<Body extends { page: CataloguePage }>(answer: ApiResult<Body> | null): number | null {
  return answer?.kind === 'outcome' ? answer.body.page.total : null;
}

/**
 * 业务参与方（party-commercial）。两本读册各成一个视图：参与方身份本体册（单位名录）与参与方关系册（合作关系）。
 *
 * 身份本体册与关系册同页分册而不并进关系表：一个参与方既可以不是法人、也可以不在任何关系里，被停用的那种恰恰如此——
 * 身份生命周期的「已登记」与「已停用」两格只有在身份册上才有实例可显（票 admin-remainder-mechanism-batch/01 的补格裁定）。
 * 关系行对象是参与方关系的最新登记修订：承运商、承运商代理商、转售商、聚合平台与渠道账号持有人都以「双方 + 角色 +
 * 有效区间」的时态关系表达，代理关系不自动合并交易角色；关系登记按修订版本化不可覆盖。两册的状态代数不同——身份状态
 * 按时点导出、关系状态是登记进来的事实，所以分册而不是并表。
 *
 * 版式（票 business-party-redesign/02）：页头一行——页名、一句说明、刷新与登记入口；下面一行视图签——单位名录、合作关系、
 * 我方公司，签上带各自的总数，右端是待办（几段合作关系待确认、几家单位尚未生效，点了带着筛选跳过去）；再下面是各视图自己的
 * 工具条、表与表底翻页条（PartyWorkbench.tsx）。页头与视图签三个视图共用、换视图不重挂；各视图的检索、筛选、排序与选中行
 * 都挂在页面上，换视图再换回来还在。表头点排序、单击行在右栏开详情、详情栏「更多」或对象地址开整页对象标签、
 * ↑/↓ 换行 Esc 收栏 `/` 检索。
 *
 * 名录的右栏是主从分栏（票 business-party-redesign/03，PartyRoster.tsx）：选中一家之后表换成左边一条定宽的名录栏——栏头
 * （页名、刷新、写入口）、视图签、检索与类型和状态两个下拉、一行两句的名单、栏底翻页——右边整块是这一家的详情，页头与整行的
 * 视图签这时不摆。选中的那家不在当前这一页上（翻了页、换了条件）右栏照旧显它，名录栏不为它跳页（party-roster.ts 的
 * selectedPartyRowOf）。「我方公司」选中一家也是同一种分栏（票 business-party-redesign/04）：左边是我方公司的名录栏，右边是这家
 * 公司的关系图与按角色的汇总。合作关系视图的右栏仍在表里对半开、可拖宽——一段关系要与它上下的几段比着看，表留着。
 *
 * 两册的读口都在 ADR-0144 下（票 catalogue-read-pagination-rollout/11、14）：检索词、状态、角色与表头排序下推
 * （business-party-list.ts 的 businessPartyListConditions、party-relationship-list.ts 的 partyRelationshipListConditions），
 * 列表按游标翻页，换条件回第一页；游标只在列表视图里挂（CatalogueCursorScope），换视图、进登记视图或对象页再回来是重新挂上、
 * 回到第一页。类型由读口在行上答、按它筛（ADR-0378，business-party-list.ts 文件头）。筛选项上的数取读口答复里的分面：随别的
 * 条件走、不随这一项自己走（选了角色，各状态只数这个角色的），册再大也是真数；当前条件的那一问还没答出就先不摆，不拿 0 占位。
 * 只有「待查」仍是页面在到手的那一页上筛的（读口没有这一维）：合作关系册一页装得下时筛得准、带数，装不下就标「只筛本页」。
 *
 * 登记从页头进：「建立合作关系」「新增往来单位」两枚按钮位置固定、不随视图换。停用不在页头：每个对象在自己的页上停用
 * （往来单位与公司主体的「更多」、客户账户那一行的「停用…」），那里知道停的是谁、名下还有什么；按地址进来的停用登记视图仍在。
 * 「新增往来单位」占整页的登记视图；「建立合作关系」不换整页，落到合作关系视图、表单摆在表的上方——登一段关系时人要看得见已有的那些
 * （票 business-party-redesign/11）。三者都住在地址上（`?register=<册>`，判读在 business-parties-address.ts）：刷新仍停在
 * 原处、整页那两本之间换册只换键值不压历史，浏览器后退回列表。草稿有没提交的输入时，页内会把表单收掉的动作（左上角的返回钮、
 * 「取消」、换视图、去另一本册）先确认，刷新与关页由 beforeunload 拦；浏览器后退不拦——拦它得改写历史栈，壳层按 hashchange
 * 记每张标签的地址，改写会让两边对不上。
 *
 * 页面另持有两册不带条件的那一页（票 10 第 5 条）：登记表单从这份答案取修订号建议与双方候选，类型列的角色索引、对象页与
 * 签上的总数也取它；登记册答 REGISTERED / DEACTIVATED 时触发对应读册重取，两册各自一份重取序号——登一段关系不必重取参与方册，
 * 反过来也一样。
 */
export function BusinessPartiesPage() {
  const parties = useRegisterList(listBusinessParties);
  const relationships = useRegisterList(listPartyRelationships);
  const cooperationTotals = useRegisterList(cooperationCounts);
  const deliveryTotals = useRegisterList(deliveryCounts);
  // 法人册还读着，但不为推类型：对象页与右栏据它收起资料入口（partiesPinnedByLegalEntities），名录的「注册地」取公司主体登的那
  // 一份，「我方公司」列出钉着每家公司的公司主体编号。读不到时这几处各自缺一格，列表照常。
  const entities = useRegisterList(listGroupLegalEntities);
  // 「我方公司」的行：往来单位读口按类别「我方公司」筛出的那一问（our-company-network.ts 文件头）。
  const ourCompanyParties = useRegisterList(listOurCompanies);
  // 页名下的「集团」是 ADR-0003 三级边界的第一级，即本会话绑定的租户；答不出就不显，不拿列表行上的 tenantId 顶。
  const boundTenant = useBoundTenant();
  // 没有登记册配置写授予的操作者不摆登记与发布入口（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  // 名录这一问已经答了「没有授予」时也不摆：页面正说着「这个账号不能查看或登记这一项」，页头却留着两枚登记按钮，点进去是一张
  // 候选全读不到的表单。自查口被挡住的人写授予是「不知道」（operator-grants.ts 的 writeFacesKnown），光看它收不起来。
  const mayWrite = useMayWriteRegistry() && parties.answer?.kind !== 'notGranted';
  const { addToast } = useToast();
  const tabReturn = useTabReturn();
  // 本页所在的那张壳层标签：对象页退出从名录进来的编辑态时，要把自己这一张关掉（票 business-party-redesign/14）。
  const ownTabId = useWorkspaceTabPanel()?.tabId ?? null;
  // 渲列表、登记视图还是对象页由地址定：对象地址在壳层是自己的一张标签，本组件在那张标签里渲对象页。
  const [hash, setHash] = useState(() => window.location.hash);
  const view = businessPartiesViewOf(hash);
  // 从列表压进登记视图的用后退回列表，不再压一条；刷新、深链、或压完之后地址被别处动过的（切过标签）那时后退一格不一定是
  // 列表，改用替换——判法在 usePushedAddress。
  const pushedRegister = usePushedAddress();
  // 对象页「更正名称」的编辑态（票 business-party-edit-mode/02）与登记视图同一套历史收口：自己压进去的用后退退出，刷新或
  // 直接落在编辑态的用替换；退出后还要去别处时替换再走，并同步 setHash——紧接着切标签时 hashchange 回调已不归本标签，
  // useOwnAddressChange 会把它滤掉。
  const pushedIdentityEdit = usePushedAddress();
  const pushedProfileEdit = usePushedAddress();
  const enterProfileEdit = () => pushedProfileEdit.push(profileEditHash(window.location.hash, true));
  const exitProfileEdit = (then?: () => void) => {
    if (then === undefined && pushedProfileEdit.back()) return;
    pushedProfileEdit.forget();
    const next = profileEditHash(window.location.hash, false);
    window.location.replace(next);
    setHash(next);
    then?.();
  };
  const enterIdentityEdit = () => pushedIdentityEdit.push(identityEditHash(window.location.hash, true));
  const exitIdentityEdit = (then?: () => void) => {
    if (then === undefined && pushedIdentityEdit.back()) return;
    pushedIdentityEdit.forget();
    const next = identityEditHash(window.location.hash, false);
    window.location.replace(next);
    setHash(next);
    then?.();
  };
  // 深链（法人页「停用此责任法人…」、本页详情栏「停用此参与方…」）带来的停用预填：读到就交给停用表单，然后从地址里去掉，
  // 免得换标签回来、页面重新挂载时再预填一次。这一页的标签已开着时地址变了也认：壳层不重挂已开的标签。
  const [preset, setPreset] = useState<DeactivationPreset | null>(null);
  // 正在批准的那一段待确认关系：点右栏的「批准这段关系」记下，登记表单照它预填；表单收掉或登完就清。不进地址——刷新之后
  // 表单是空的，人从右栏再点一次即可，不拿一份可能已经过时的行去预填。
  const [approving, setApproving] = useState<PartyRelationshipRecord | null>(null);
  // 送货交接单送来的授权预填（deliveryAuthorizationLinkHash）：读到就交给合作关系表单并从地址里去掉，理由同停用预填。
  // 与批准互斥——两样都是「照别处的一笔预填这张表单」，后来的那一样作数。
  const [authorizing, setAuthorizing] = useState<DeliveryAuthorizationPreset | null>(null);
  // 正在修改的那一段生效中的关系：从合作关系右栏或名录右栏的「修改…」记下，登记表单照它预填、只放开能改的三样。与批准、
  // 授权预填互斥。对象页在另一张标签上，只送得来关系编号（relationshipAmendHash）：先记在 amendTarget，按编号重取到最新
  // 一版再交给 amending——不拿名录这一页上可能已经过时的行去填。
  const [amending, setAmending] = useState<PartyRelationshipRecord | null>(null);
  const [amendTarget, setAmendTarget] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState<Record<BusinessPartyRegister, boolean>>(noUnsaved);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  // 此刻停在哪个视图按标签保留（票 business-party-redesign/13），理由同下面名录那几格：离开这张标签满新鲜期再回来，壳层按
  // 新开页把本页重挂。不保留的话，从名录右栏「在「合作关系」里看全部」过去、去别的标签查一样东西，回来人却在单位名录。
  const [chosenBook, setBook] = useTabViewState<Book>('business-parties.view', 'identities');
  // 地址上的登记键落到哪：占整页的那两本册进整页的登记视图；合作关系的表单不占整页，摆在合作关系视图里、表的上方
  // （票 business-party-redesign/11）。没有登记写授予时整页视图与表单都不摆，落回列表——地址可能是别人发来的链接。
  const registerPage = view.kind === 'register' && mayWrite && isRegisterPageBook(view.register) ? view.register : null;
  const relationshipRegisterAddress = view.kind === 'register' && view.register === 'party-relationship';
  const manualAccount = relationshipRegisterAddress && !approving && !amending && !authorizing ? newDeliveryAccount(hash) : null;
  const deliveryMode = manualAccount !== null || !!authorizing;
  const registeringRelationship = relationshipRegisterAddress && mayWrite;
  // 列表此刻摆没摆着：不是对象页，也不是整页的登记视图。
  const listShown = view.kind !== 'object' && registerPage === null;
  // 地址上带着合作关系的登记键时视图一律是合作关系：不看记着的是哪一个，也不看有没有授予。没有授予的人拿到这条链接，表单不摆，
  // 落在合作关系上也比落在名录上对题；而授予在答出之前先当有（use-operator-grants.ts 的 useMayWriteRegistry），落点要是跟着
  // 授予走，就会随答复来得早晚而不同。
  const inDelivery = deliveryMode || (approving ?? amending)?.role === authorizedDeliveringPartyRole;
  const book: Book = relationshipRegisterAddress ? (inDelivery ? 'deliveries' : 'relationships') : chosenBook;
  const deliveryBook = book === 'deliveries';
  // 记着的视图跟过去：取消或登完之后人留在合作关系视图，不跳回点入口之前的那一个。
  useEffect(() => {
    if (relationshipRegisterAddress) setBook(inDelivery ? 'deliveries' : 'relationships');
  }, [relationshipRegisterAddress, inDelivery]);
  const relationshipFormHeadingId = useId();

  // 身份册的列表状态。检索词放在地址 `?q=`：别处的引用链接带着它过来，这一册挂载时已经筛到那一行。
  // 筛选、排序与选中的那一家按标签保留（templates/workspace-view-state.tsx），不是普通的组件状态：离开这张标签满新鲜期再回来，
  // 壳层按新开页把本页重挂（Layout.tsx 的 returnNeedsFreshMount）。从名录右栏去对象页更新资料、改完回来，多半已经过了那段
  // 时间——不保留的话，回来时分栏收了、选中的那一行也没了（票 business-party-redesign/11）。
  const [search, setSearch] = useAddressKeyword('private');
  const [status, setStatus] = useTabViewState<BusinessPartyStatusFilter>('business-parties.status', 'ALL');
  const [type, setType] = useTabViewState<BusinessPartyTypeFilter>('business-parties.type', 'ALL');
  const [service, setService] = useTabViewState<BusinessPartyServiceFilter>('business-parties.service', 'ALL');
  const [extra, setExtra] = useTabViewState('business-parties.filter', emptyDirectoryFilters);
  const [chosen, setChosen] = useState(new Map<string, BusinessPartyRecord>());
  const updateSelection = useCallback((rows: BusinessPartyRecord[]) => {
    setChosen(previous => refreshCheckedParties(previous, rows));
  }, []);
  const directoryAvailable = parties.answer?.kind === 'outcome';
  useEffect(() => { if (!directoryAvailable) setChosen(new Map()); }, [directoryAvailable]);
  const [sort, setSort] = useTabViewState<WorkbenchSort>('business-parties.sort', defaultBusinessPartySort);
  const [selectedParty, setSelectedParty] = useTabViewState<string | null>('business-parties.selected', null);
  // 选中的那家最后一次在列表里读到的那一行（party-roster.ts 的 selectedPartyRowOf）：翻了页、换了条件之后它不在手上的任何一页里，
  // 右栏靠这一份接着显。它也按标签保留，但重挂后取回来的那一份要先标成「可能已经变了」（rememberedPartyOnReturn），所以不用
  // useTabViewState 而自己接那一格快照：取初值时过一道折算。
  const rememberedSnapshot = useTabViewRef<RememberedParty | null>('business-parties.selected-row', null);
  const [rememberedParty, setRememberedParty] = useState<RememberedParty | null>(() => rememberedPartyOnReturn(rememberedSnapshot.current));
  useLayoutEffect(() => {
    rememberedSnapshot.current = rememberedParty;
  }, [rememberedSnapshot, rememberedParty]);
  // 右栏刚收起的那一家：名录从主从分栏收回成表时把焦点落回它那一行（PartyWorkbench 的 initialFocusKey）。
  const closedParty = useRef<string | null>(null);
  const applyPartySelection = (key: string | null, row: BusinessPartyRecord | null) => {
    closedParty.current = key === null ? selectedParty : null;
    setSelectedParty(key);
    setRememberedParty(row === null ? null : { row, stale: false });
  };
  // 详情栏全景签里的关系登记不是模态（票 business-party-edit-mode/03）：换行、关栏会把表单连草稿一起卸掉，有没提交的输入时先问一句。
  // 登记簿按组查（unsaved-guard.ts）：列表视图里挂着的关系表单只有详情栏这一份。
  const [pendingSelect, setPendingSelect] = useState<{ key: string | null; row: BusinessPartyRecord | null } | null>(null);
  // 右栏关联签里就地开着的两种表单（登记合作关系、新增客户账户）有没有没提交的输入。
  const panelDraftUnsaved = () => hasUnsavedDraft(registrationGroup('party-relationship')) || hasUnsavedDraft(registrationGroup('customer-account'));
  /** 换行或收栏；`row` 是点的那一行，随选中一起记下，右栏当帧就有行可显。有没提交的输入时，换行先问一句。 */
  const selectParty = (key: string | null, row: BusinessPartyRecord | null = null) => {
    if (key !== selectedParty && panelDraftUnsaved()) setPendingSelect({ key, row });
    else applyPartySelection(key, row);
  };
  const rememberPartyRow = useCallback(
    (row: BusinessPartyRecord) => setRememberedParty((previous) => (previous !== null && previous.row === row && !previous.stale ? previous : { row, stale: false })),
    [],
  );
  const dropSelectedParty = useCallback(() => {
    setSelectedParty(null);
    setRememberedParty(null);
  }, []);
  // 换视图时焦点若在视图签上，换完落到新的那一枚签上：主从分栏时签在名录栏里、不分栏时在整行的签条里，换视图可能把焦点所在的
  // 那一条卸掉。
  const pageRef = useRef<HTMLDivElement>(null);
  const tabFocusPending = useRef(false);
  /** `focusTab`：点的不是视图签、而那一件换过去之后就卸掉了（空册里的「去「单位名录」」）时给，焦点同样落到新的那一枚签上。 */
  const changeBook = (next: Book, focusTab = false) => {
    if (next === book) return;
    // 焦点在不在视图签上要在这里看：下面可能先问一句确认，等人答完焦点早不在签上了。
    const fromTab = focusTab || (document.activeElement instanceof HTMLElement && document.activeElement.hasAttribute('data-view-tab'));
    afterDiscardingDrafts(() => {
      closeRelationshipForm();
      tabFocusPending.current = fromTab;
      closedParty.current = null;
      if (next === 'deliveries' || next === 'relationships') {
        setCategory('ALL');
        setRole('ALL');
        setRelationshipStatus('ALL');
        setAttentionOnly(false);
        setRelationshipSearch('');
        setSelectedRelationship(null);
      }
      setBook(next);
    });
  };
  useLayoutEffect(() => {
    if (!tabFocusPending.current) return;
    tabFocusPending.current = false;
    pageRef.current?.querySelector<HTMLElement>(`[data-view-tab="${book}"]`)?.focus();
  }, [book]);
  // 关系册的列表状态。检索留在页内、不进地址：地址上的 `?q=` 归身份这一册，停用入口与引用链接定位的是它。
  // 这几格与「我方公司」的两格同样按标签保留（票 business-party-redesign/13）。选中的只记标识、不记行：右栏显哪一行每次都从
  // 当前读到的行里认（合作关系是这一页上的行，我方公司是法人册与关系册组合出来的行），重挂之后读回来的册上没有它、或被
  // 筛掉了，右栏就不开——不会拿一行没有重读过的旧样子接着显，所以不必像名录那样另记一行再标「可能已经变了」。
  // 翻到第几页不保留：重挂即重读，游标从第一页起。
  const [relationshipSearch, setRelationshipSearch] = useTabViewState('business-parties.relationships.search', '');
  const [category, setCategory] = useTabViewState<CooperationCategory | 'ALL'>('business-parties.relationships.category', 'ALL');
  const [role, setRole] = useTabViewState<PartyRelationshipRoleFilter>('business-parties.relationships.role', 'ALL');
  const [relationshipStatus, setRelationshipStatus] = useTabViewState<PartyRelationshipStatusFilter>('business-parties.relationships.status', 'ALL');
  const [attentionOnly, setAttentionOnly] = useTabViewState('business-parties.relationships.attention-only', false);
  const [relationshipSort, setRelationshipSort] = useTabViewState<WorkbenchSort>('business-parties.relationships.sort', defaultPartyRelationshipSort);
  const [selectedRelationship, setSelectedRelationship] = useTabViewState<string | null>('business-parties.relationships.selected', null);
  // 「我方公司」一册：检索只在手上这几行里找（our-company-network.ts 的 matchesOurCompanySearch）。
  const [networkSearch, setNetworkSearch] = useTabViewState('business-parties.network.search', '');
  const [selectedOurCompany, setSelectedOurCompany] = useTabViewState<string | null>('business-parties.network.selected', null);
  // 右栏刚收起的那一家：这一视图从主从分栏收回成表时把焦点落回它那一行，做法同名录的 closedParty。
  const closedOurCompany = useRef<string | null>(null);
  const selectOurCompany = (key: string | null) => {
    closedOurCompany.current = key === null ? selectedOurCompany : null;
    setSelectedOurCompany(key);
  };
  // 切到合作关系视图、按这家单位的编码检索，看它名下的关系；给了角色就连角色一起筛（「我方公司」右栏按角色的汇总）。名录右栏
  // （概要与「关联」签的「在「合作关系」里看全部」、关系图的合成节点）与「我方公司」右栏（合成节点、「已结束」那句、段头的
  // 「看全部」）都从这里去。
  const showRelationshipsOf = (partyId: string, relationshipRole: PartyRelationshipRoleFilter = 'ALL') => {
    setBook(relationshipRole === authorizedDeliveringPartyRole ? 'deliveries' : 'relationships');
    setRelationshipSearch(partyId);
    setCategory('ALL');
    setRole(relationshipRole === authorizedDeliveringPartyRole ? 'ALL' : relationshipRole);
    setRelationshipStatus('ALL');
    setAttentionOnly(false);
    setSelectedRelationship(null);
  };
  // 从名录右栏去：名录这一块连右栏一起换掉，「关联」签里就地开着的表单有没提交的输入时先问一句（与换行同一判据）。点的那个
  // 链接随右栏一起卸掉，换过去之后焦点落到「合作关系」那一枚视图签上。
  const leaveRosterForRelationshipsOf = (partyId: string) => {
    tabFocusPending.current = true;
    showRelationshipsOf(partyId);
  };
  const showRelationshipsFromPanel = (partyId: string) => afterDiscardingDrafts(() => leaveRosterForRelationshipsOf(partyId));
  // 发出去的检索词等它停稳（useSettledKeyword）；框里的字照旧逐字跟手。钩子不能挂在下面的提前返回之后，两册的都在这里取。
  const settledSearch = useSettledKeyword(search);
  const settledRelationshipSearch = useSettledKeyword(relationshipSearch);

  // 地址是位置的唯一权威。停用预填读到就收下并从地址去掉（理由见 withoutDeactivationPreset），之后视图按去掉后的地址判。
  // 只读本标签名下的地址（useOwnAddressChange）：藏着的这一页若也读，会把别的标签地址上的预填剥掉。
  const readAddress = () => {
    let current = window.location.hash;
    // 对象页送来的「看这家单位名下的全部合作关系」（relationshipsOfPartyHash）：切过去、筛上，用过就从地址里去掉。
    const relationshipsOf = relationshipsOfPartyIn(current);
    if (relationshipsOf !== null) {
      showRelationshipsOf(relationshipsOf, deliveryRecordsIn(current) ? authorizedDeliveringPartyRole : 'ALL');
      current = withoutRelationshipsOfParty(current);
      window.history.replaceState(window.history.state, '', current);
    }
    const amendment = relationshipAmendTargetOf(current);
    if (amendment !== null) {
      setAmendTarget(amendment);
      current = withoutRelationshipAmendTarget(current);
      window.history.replaceState(window.history.state, '', current);
    }
    const authorization = deliveryAuthorizationPresetOf(current);
    if (authorization !== null) {
      setAuthorizing(authorization);
      setApproving(null);
      setAmending(null);
      current = withoutDeliveryAuthorizationPreset(current);
      window.history.replaceState(window.history.state, '', current);
    }
    const next = deactivationPresetOf(current);
    if (next === null) {
      setHash(current);
      return;
    }
    setPreset(next);
    const cleaned = withoutDeactivationPreset(current);
    window.history.replaceState(window.history.state, '', cleaned);
    setHash(cleaned);
  };
  // 挂载时读一次：首个地址是打开本标签的那一个，必在本标签名下；此后经 useOwnAddressChange。
  useEffect(readAddress, []);
  useOwnAddressChange(readAddress);

  const anyUnsaved = Object.values(unsaved).some(Boolean);
  // 刷新与关页时浏览器自己弹确认；只在登记视图且有表单报了没提交的输入时挂。表单自己也挂了一份（useUnsavedGuard），
  // 停用表单关掉了它（预填不算输入），这里按表单对着带预填的基线报上来的那一格再兜一次。
  const guardUnload = view.kind === 'register' && anyUnsaved;
  useMarkUnsavedInput(guardUnload);
  useEffect(() => {
    if (!guardUnload) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [guardUnload]);

  // 三张表单各一个稳定的回调：表单在卸载时报 false，回调换了引用会在每次渲染多报一轮。
  const reportUnsaved = useMemo(() => {
    const entries = businessPartyRegisters.map(
      (id) =>
        [
          id,
          (next: boolean) => setUnsaved((previous) => (previous[id] === next ? previous : { ...previous, [id]: next })),
        ] as const,
    );
    return Object.fromEntries(entries) as Record<BusinessPartyRegister, (unsaved: boolean) => void>;
  }, []);

  const replaceHash = (next: string) => {
    window.history.replaceState(window.history.state, '', next);
    setHash(next);
  };
  // 要先问一句「放弃修改？」才做的事与问的那句话；`run` 为 null 即没在问（话留着，对话框收起的那一下不至于空着）。
  const [pendingDiscard, setPendingDiscard] = useState<{ message: string; run: (() => void) | null }>({ message: '', run: null });
  /**
   * 做一件会把列表视图里就地开着的表单收掉的事（换视图、点待办去别的视图、去登记另一本册、表单自己的「取消」）：表单有没提交
   * 的输入时先问一句，放弃了再做。就地开着的表单是名录右栏「关联」签里的两种（panelDraftUnsaved），或合作关系视图里表上方的
   * 那一张。
   */
  const afterDiscardingDrafts = (run: () => void) => {
    const message = registeringRelationship
      ? unsaved['party-relationship']
        ? relationshipFormDiscardNote
        : null
      : listShown && book === 'identities' && panelDraftUnsaved()
        ? rosterDraftDiscardNote
        : null;
    if (message === null) run();
    else setPendingDiscard({ message, run });
  };
  const openRegister = (register: BusinessPartyRegister) => {
    // 这一本已经开着：什么都不换，填了一半的不动。
    if (view.kind === 'register' && view.register === register) {
      if (register === 'party-relationship' && (deliveryMode || approving || amending))
        afterDiscardingDrafts(() => {
          setApproving(null);
          setAmending(null);
          setAuthorizing(null);
          replaceHash(registerViewHash(window.location.hash, register));
        });
      return;
    }
    afterDiscardingDrafts(() => {
      // 地址上已经带着登记键时换册只换键值、不压历史：后退一次就该回列表。
      if (view.kind === 'register') {
        replaceHash(registerViewHash(window.location.hash, register));
        return;
      }
      pushedRegister.push(registerViewHash(window.location.hash, register));
    });
  };
  const startDelivery = () =>
    afterDiscardingDrafts(() => {
      setAuthorizing(null);
      setApproving(null);
      setAmending(null);
      if (view.kind === 'register') replaceHash(newDeliveryHash());
      else pushedRegister.push(newDeliveryHash());
    });
  const leaveRegister = () => {
    setConfirmingLeave(false);
    setPreset(null);
    setApproving(null);
    setAuthorizing(null);
    setAmending(null);
    if (pushedRegister.back()) return;
    window.location.replace(registerViewHash(window.location.hash, null));
  };
  /**
   * 地址上带着合作关系的登记键就去掉它，表上方的登记表单随之收起；没带着什么都不做。按地址判而不按表单开没开着：没有授予的人
   * 带着这个键进来时表单不摆，但视图是被这个键定在合作关系上的，不去掉它就换不了视图。
   */
  const closeRelationshipForm = () => {
    if (relationshipRegisterAddress) leaveRegister();
  };
  const leaveCreation = useRef<(() => void) | null>(null);
  const requestLeaveRegister = () => {
    if (registerPage === 'business-party' && leaveCreation.current) return leaveCreation.current();
    if (anyUnsaved) setConfirmingLeave(true);
    else leaveRegister();
  };
  // 登完就去看结果（票 business-party-ux/06）：回列表、选中刚登的那一行，右栏随之打开。离开登记视图会把表单连它的答复区一起
  // 卸掉，所以先报一句 toast，成功不至于没有任何文字反馈。地址用替换而不是后退——后退会带回进登记视图之前那一条地址上的
  // 检索词，刚登的那一行可能正被它筛掉；状态与类型筛选同理由 selectRegistered 清掉。别的表单还有没提交的输入时不自动离开
  // （离开会把那份草稿连表单一起卸掉），只报 toast 与重取，人自己走。JSON 镜像那条路交回 null：不知道登了谁，只回列表。
  const showRegistered = (title: string, otherUnsaved: boolean, selectRegistered: (() => void) | null) => {
    addToast({ type: 'success', title });
    if (otherUnsaved) return;
    setConfirmingLeave(false);
    setPreset(null);
    setApproving(null);
    setAuthorizing(null);
    setAmending(null);
    pushedRegister.forget();
    window.location.replace(listAfterRegistrationHash(window.location.hash));
    selectRegistered?.();
  };
  const onPartyRegistered = (sent: BusinessPartyDraft | null) => {
    ourCompanyParties.retry();
    parties.retry();
    // 新增往来单位那张表单一并登了合作关系：关系册也重取，新单位的页上才立刻看得见那几段。
    relationships.retry();
    showRegistered(
      '往来单位已登记',
      unsaved['identity-deactivation'],
      sent &&
        (() => {
          setBook('identities');
          setStatus('ALL');
          setType('ALL');
          setService('ALL'); setExtra(emptyDirectoryFilters);
          setSelectedParty(null);
          const target = businessPartyObjectHash(sent.partyId);
          // 先让名录标签退出登记态，再按编码打开独立详情，不依赖排序或分页。
          window.setTimeout(() => {
            if (businessPartiesViewOf(window.location.hash).kind === 'list' && window.location.hash.startsWith('#/business-parties')) {
              window.location.hash = target;
            }
          }, 0);
        }),
    );
  };
  /**
   * 批准一段待确认的关系：把它带进「建立合作关系」那张表单。表单已经开着（填了一半别的）时先问一句再换；换了之后表单按新的
   * key 重挂，照这一段预填。
   */
  const startApproval = (row: PartyRelationshipRecord) => {
    if (relationshipRegisterAddress) {
      afterDiscardingDrafts(() => {
        setAuthorizing(null);
        setAmending(null);
        setApproving(row);
      });
      return;
    }
    setAuthorizing(null);
    setAmending(null);
    setApproving(row);
    openRegister('party-relationship');
  };
  /**
   * 修改一段生效中的关系：同一张表单，照这一段预填、只放开结束时间、覆盖范围与来源单据。入口有两处——合作关系右栏，名录
   * 右栏的「关联」签；后者此刻可能就地开着填了一半的表单，所以整件事放在「先问要不要放弃草稿」之后做，记下这一段与换地址
   * 一起发生，不会出现问了一句、人点了留下、表单却已经记成要改这一段。
   */
  const startAmendment = (row: PartyRelationshipRecord) => {
    afterDiscardingDrafts(() => {
      setApproving(null);
      setAuthorizing(null);
      setAmending(row);
      if (relationshipRegisterAddress) return;
      if (view.kind === 'register') replaceHash(registerViewHash(window.location.hash, 'party-relationship'));
      else pushedRegister.push(registerViewHash(window.location.hash, 'party-relationship'));
    });
  };
  // 对象页送来的关系编号：按编号重取，读到生效中的那一段才开始修改；册上没有、或已不是生效中，说一句、表单照旧是空的。
  useEffect(() => {
    if (amendTarget === null) return;
    let cancelled = false;
    void listPartyRelationships({ q: amendTarget }).then((answer) => {
      if (cancelled) return;
      setAmendTarget(null);
      const row = answer.kind === 'outcome' ? answer.body.relationships.find((candidate) => candidate.relationshipId === amendTarget) : undefined;
      if (row && partyRelationshipAmendable(row)) {
        setApproving(null);
        setAuthorizing(null);
        setAmending(row);
      } else {
        addToast({ type: 'error', title: `没有找到生效中的合作关系 ${amendTarget}，可能已经结束` });
      }
    });
    return () => {
      cancelled = true;
    };
    // addToast 不进依赖：要跟的只有送来的那个编号。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amendTarget]);
  const onRelationshipRegistered = (sent: PartyRelationshipDraft | null) => {
    // 表单摆在合作关系视图里，下面的表一直挂着：游标那一页不在取数层里，写口的整域作废碰不到它，这里连同不带条件的那一页一起
    // 重取（cursorRetry 此刻是合作关系视图报上来的那一个），刚登的那一段才进得了表。另两张表单在整页的登记视图里，这时都没
    // 挂着，没有别的草稿要顾。
    cursorRetry.current();
    showRegistered(
      // 从送货交接单过来登的授权：那张单还停在「没有确认」，登完要回去再提交一次，toast 里说一句。
      sent?.role === authorizedDeliveringPartyRole
        ? !sent.approved
          ? '代送授权已登记，待确认'
          : authorizing
            ? '代送授权已确认，请返回送货交接单重新确认'
            : '代送授权已保存'
        : amending
          ? '合作关系已修改'
          : '合作关系已登记',
      false,
      sent &&
        (() => {
          setBook(sent.role === authorizedDeliveringPartyRole ? 'deliveries' : 'relationships');
          setRelationshipSearch('');
          setCategory('ALL');
          setRole('ALL');
          setRelationshipStatus('ALL');
          setAttentionOnly(false);
          setSelectedRelationship(sent.relationshipId);
        }),
    );
  };

  // 列表没取到（加载中 / 未配置 / 出错）传 null：表单那边建议修订号一律为 1，不拿空数组冒充「册上没有」。
  const knownParties = parties.answer?.kind === 'outcome' ? parties.answer.body.parties : null;
  const knownRelationships = relationships.answer?.kind === 'outcome' ? relationships.answer.body.relationships : null;
  const knownEntities = entities.answer?.kind === 'outcome' ? entities.answer.body.entities : null;
  const knownOurCompanies = ourCompanyParties.answer?.kind === 'outcome' ? ourCompanyParties.answer.body.parties : null;
  // 交给合作关系表单算下一个更新序号的那几行：正在批准或修改的那一段一定在内，而且用手上这一份——不带条件的那一页可能
  // 没翻到它，或还是上一版，照那一页算出来的序号会被登记册拒。
  const prefilledRelationship = approving ?? amending;
  const formRelationships =
    knownRelationships && prefilledRelationship
      ? [...knownRelationships.filter((row) => row.relationshipId !== prefilledRelationship.relationshipId), prefilledRelationship]
      : knownRelationships;
  const pinnedParties = useMemo(() => partiesPinnedByLegalEntities(knownEntities), [knownEntities]);
  // 一家单位的图标块，照读口在它那一行上答的类别取，与名录的行同一份：右栏的关系图与关系表里的对方按它画。只认得不带条件
  // 那一页里的单位；不在那一页上的交 null，由图按这段关系里的角色画（PartyRelationshipGraph 的 tileKindOf）。
  const tileKinds = useMemo(() => new Map((knownParties ?? []).map((party) => [party.partyId, partyTileKindOfRow(party)])), [knownParties]);
  const tileKindOf = useCallback((partyId: string) => tileKinds.get(partyId) ?? null, [tileKinds]);
  const networkRows = useMemo(
    () => ourCompanyNetworkRows(knownOurCompanies, knownEntities, knownRelationships ?? []),
    [knownOurCompanies, knownEntities, knownRelationships],
  );

  // 合作关系册不带条件的那一页若已是整册就交出它的行（complete-register.ts）：「待查」是页面在到手的行上筛的，整册到手才筛得准；
  // 我方合作网络的角色段数由名录读口按整册汇总。
  const completeRelationships = completeRegisterRows(
    relationships.answer?.kind === 'outcome' ? relationships.answer.body : null,
    (body) => body.relationships,
  );
  // 不带条件那两问的分面（ADR-0378）：整册里各类别、各状态有几条。摆哪几枚筛选项、视图签右端的待办都看它。
  const partyFacets = parties.answer?.kind === 'outcome' ? parties.answer.body.facets : null;
  const wholeCategories = facetCountsOf(partyFacets, 'categories');
  const wholeServices = facetCountsOf(partyFacets, 'serviceCategories');
  const wholePartyStatus = facetCountsOf(partyFacets, 'status');
  const wholeRelationshipStatus = facetCountsOf(relationships.answer?.kind === 'outcome' ? relationships.answer.body.facets : null, 'status');
  // 「我方公司」的行是往来单位读口（按类别筛出的我方公司）、法人册与关系册组合出来的，这几问重读时旧答案照旧留着（register-list.ts），表本来就不闪；这里只定要不要照
  // 另两个视图那样把「在重读」显出来（票 business-party-redesign/06）。本页挂上来之后的头一轮重读不显：那是取数层见答案过了
  // 新鲜期自己发的，行还是刚才那些，这时把行按住，人一回到这张标签就点的那一下会落空。都静下来过一次之后的重读——刷新钮、
  // 登记之后——才显。
  const networkPending = ourCompanyParties.pending || entities.pending || relationships.pending;
  const networkSettled = useRef(false);
  useEffect(() => {
    if (!networkPending) networkSettled.current = true;
  }, [networkPending]);
  const networkBusy = networkPending && networkSettled.current;
  // 名录与关系两个视图的那一页游标挂在视图里面，页头的刷新钮经这两样够到它（CursorRefreshReport）。
  const cursorRetry = useRef<() => void>(() => {});
  const [cursorRefresh, setCursorRefresh] = useState<CursorRefreshState>({ pending: true, outcome: { ok: true } });
  const identityColumns = useDirectoryColumns();
  const pinned = (row: BusinessPartyRecord) => row.directory ? row.directory.companyIds.length > 0
    : entities.answer?.kind === 'outcome' ? pinnedParties.has(row.partyId) : null;
  const objectId = view.kind === 'object' ? view.partyId : '';
  const windowDates = validityWindow(new Date());
  const object = useAnswer([partyAnswersDomain, 'directory-object', objectId, windowDates],
    () => listBusinessParties({ filters: { exactPartyId: [objectId], validityWindow: [windowDates] } }), { enabled: !!objectId });

  if (view.kind === 'object') {
    const row = object.answer?.kind === 'outcome' ? object.answer.body.parties.find(p => p.partyId === view.partyId) ?? null : null;
    return (
      <BusinessPartyDetailPage
        partyId={view.partyId}
        row={row}
        addRelationship={new URLSearchParams(hash.split('?')[1]).get('addRelationship')==='1'}
        objectAnswer={object.answer}
        listAnswer={parties.answer}
        retry={object.retry}
        relationships={relationships.answer}
        retryRelationships={relationships.retry}
        onBack={() => tabReturn.returnTo('business-parties')}
        // 回名录并把这张对象页的标签关掉（票 14）；壳层没给这张标签的标识（没有多标签的宿主）就只是回去。
        onBackClosingTab={() =>
          ownTabId === null ? tabReturn.returnTo('business-parties') : tabReturn.closeAndReturnTo(ownTabId, 'business-parties')
        }
        identityEditing={identityEditRequested(hash)}
        onEnterIdentityEdit={enterIdentityEdit}
        onExitIdentityEdit={exitIdentityEdit}
        profileEditing={profileEditRequested(hash)}
        onEnterProfileEdit={enterProfileEdit}
        onExitProfileEdit={exitProfileEdit}
        ours={row ? pinned(row) : null}
        roles={row === null ? [] : partyRolesOf(row)}
        tileKindOf={tileKindOf}
      />
    );
  }

  // 整页的登记视图。registerPage 为 null 的两种——没有登记写授予、登的是合作关系——都不进这里，往下摆列表。
  if (registerPage !== null) {
    const heading = registerHeadings[registerPage];
    return (
      <div className="flex flex-1 flex-col overflow-hidden bg-idpxyz-editor">
        <div className="flex shrink-0 flex-wrap items-center gap-4 border-b border-idpxyz-border px-6 py-3">
          <Button variant="ghost" size="sm" className="type-body text-idpxyz-breadcrumb" onClick={requestLeaveRegister}>
            <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {registerReturnLabels[chosenBook]}
          </Button>
          <div className="min-w-0">
            <h1 className="type-title font-semibold leading-tight text-idpxyz-textBright">{heading.title}</h1>
            <p className="truncate type-body text-idpxyz-breadcrumb">{heading.subtitle}</p>
          </div>
        </div>
        <RegisterForms
          register={registerPage}
          parties={parties.answer}
          leaveCreation={leaveCreation}
          ourCompanies={knownOurCompanies}
          companyReadFailed={!!ourCompanyParties.answer && ourCompanyParties.answer.kind !== 'outcome'}
          retryCompanies={ourCompanyParties.retry}
          onPartyRegistered={onPartyRegistered}
          onDeactivated={parties.retry}
          preset={preset}
          reportUnsaved={reportUnsaved}
          onCancelPartyRegistration={leaveRegister}
        />
        <ConfirmDialog
          renderFooter={confirmDialogFooter}
          open={confirmingLeave}
          tone="warning"
          title="离开这一页？"
          message="有内容还没有保存，离开后填写的内容不会保留。"
          confirmLabel="离开"
          cancelLabel="继续填写"
          onConfirm={leaveRegister}
          onCancel={() => setConfirmingLeave(false)}
        />
      </div>
    );
  }

  const partyTotal = registerTotalOf(parties.answer);
  const relationshipTotal = registerTotalOf(cooperationTotals.answer);
  // 名录选中了一家、又读得到它那一行，就摆主从分栏（PartyRoster.tsx）：页头与整行的视图签让出来，右栏从页面顶到底。这里只看
  // 不带条件的那一页与记着的那一行；当前这一页上的行挂在视图里面，由 SelectedPartyMemory 报上来。
  const partySplit = book === 'identities' && selectedPartyRowOf(selectedParty, [], knownParties, rememberedParty) !== null;
  // 「我方公司」同理（票 business-party-redesign/04）：选中的那家还在手上的行里，就摆同一种主从分栏——左边是我方公司的名录栏，
  // 右边是这家公司。这一视图的行是从法人册与关系册组合出来的，都在手上，不必另记一行。
  const networkDetailRow =
    book === 'network' && selectedOurCompany !== null ? (networkRows.find((row) => row.partyId === selectedOurCompany) ?? null) : null;
  const split = partySplit || networkDetailRow !== null;
  // 页名下不写集团标识：一家公司一套系统，租户是谁不必告诉运营；绑定仍读着，壳层顶栏显公司名用它。
  void boundTenant;

  // 写入口位置固定、不随视图换：人记的是位置。没有登记写授予时整组不摆（ADR-0315）。一家往来单位都没有时关系无从建起，
  // 「建立合作关系」点不动并说明原因。
  const noParties = partyTotal === 0;
  const headActions = mayWrite ? (
    <>
      <Button
        variant="outline"
        disabled={noParties}
        title={noParties ? '先登记往来单位，才能建立合作关系' : undefined}
        onClick={() => openRegister('party-relationship')}
      >
        <Handshake className="mr-1.5 h-4 w-4" aria-hidden="true" />
        {registerActionLabels['party-relationship']}
      </Button>
      <Button variant="outline" disabled={noParties} onClick={startDelivery}>
        登记代送授权
      </Button>
      <Button variant="default" className={primaryActionClass} onClick={() => openRegister('business-party')}>
        <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
        {registerActionLabels['business-party']}
      </Button>
    </>
  ) : undefined;
  // 名录栏栏头里的同一组入口（主从分栏时页头不摆）：栏窄，主入口只写「新增」，另外两个收进「更多」。分栏时册上至少有选中的
  // 那一家，「建立合作关系」不必再判空册。
  const rosterActions = mayWrite ? (
    <>
      <Button
        size="sm"
        variant="default"
        className={`${primaryActionClass} type-body`}
        title={registerActionLabels['business-party']}
        onClick={() => openRegister('business-party')}
      >
        <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
        新增
      </Button>
      <DropdownMenu
        align="right"
        trigger={
          <Button variant="outline" size="sm" className="px-2 text-idpxyz-breadcrumb" aria-label="更多登记入口">
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
          </Button>
        }
      >
        <MenuItem onSelect={() => openRegister('party-relationship')}>
          <Handshake className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
          {registerActionLabels['party-relationship']}
        </MenuItem>
        <MenuItem onSelect={startDelivery}>登记代送授权</MenuItem>
      </DropdownMenu>
    </>
  ) : undefined;

  // 签上的数只在拿到业务答案后摆：未配置态与错误态下报「0」会与状态区「这不是目录为空」直接矛盾。
  const viewTabs: ViewTab<Book>[] = [
    { id: 'identities', label: '单位名录', count: partyTotal },
    { id: 'relationships', label: '合作关系', count: relationshipTotal },
    { id: 'deliveries', label: '代送授权', count: registerTotalOf(deliveryTotals.answer) },
    { id: 'network', label: '我方合作网络', count: knownOurCompanies !== null ? networkRows.length : null },
  ];

  // 视图签右端的待办：为零或数不出就不出现；点了带着对应的状态筛选落到那个视图，别的筛选清掉——留着的话落过去可能一行都没有。
  // 数取不带条件那两问的状态分面：读口答的是整册里各状态的条数，册再大也是真数。
  const candidateCount =
    facetCountsOf(cooperationTotals.answer?.kind === 'outcome' ? cooperationTotals.answer.body.facets : null, 'status')?.get(
      'CANDIDATE',
    ) ?? 0;
  const pendingDelivery =
    facetCountsOf(deliveryTotals.answer?.kind === 'outcome' ? deliveryTotals.answer.body.facets : null, 'status')?.get('CANDIDATE') ??
    0;
  const registeredCount = wholePartyStatus?.get('REGISTERED') ?? null;
  const showCandidateRelationships = (next: Book) =>
    afterDiscardingDrafts(() => {
      closeRelationshipForm();
      setCategory('ALL');
      setSelectedRelationship(null);
      setBook(next);
      setRelationshipSearch('');
      setRole('ALL');
      setRelationshipStatus('CANDIDATE');
      setAttentionOnly(false);
    });
  const showRegisteredParties = () => {
    setBook('identities');
    setSearch('');
    setStatus('REGISTERED');
    setType('ALL');
    setService('ALL'); setExtra(emptyDirectoryFilters);
  };
  const attention =
    candidateCount || pendingDelivery || registeredCount ? (
      <>
        {candidateCount ? (
          <AttentionItem onClick={() => showCandidateRelationships('relationships')}>
            {formatCount(candidateCount)} 段合作关系待确认
          </AttentionItem>
        ) : null}
        {pendingDelivery ? (
          <AttentionItem onClick={() => showCandidateRelationships('deliveries')}>
            {formatCount(pendingDelivery)} 条代送授权待确认
          </AttentionItem>
        ) : null}
        {registeredCount ? (
          // 这一项去的是名录：合作关系视图里表上方的登记表单开着时，先过确认、再连表单一起收掉。
          <AttentionItem
            onClick={() =>
              afterDiscardingDrafts(() => {
                closeRelationshipForm();
                showRegisteredParties();
              })
            }
          >
            {formatCount(registeredCount)} 家单位尚未生效
          </AttentionItem>
        ) : null}
      </>
    ) : undefined;

  // 每个视图交出两样：页头刷新钮要的那一组（怎么重取、在不在途、答成了没有），与视图签下面的那一块。
  let refresh: PartyRefresh;
  let body: ReactNode;
  // 名录与关系两个视图的刷新都经游标那一页报上来的那一组（CursorRefreshReport）。
  const cursorPageRefresh: PartyRefresh = {
    onRefresh: () => cursorRetry.current(),
    refreshing: cursorRefresh.pending,
    refreshOutcome: cursorRefresh.outcome,
  };

  if (book === 'network') {
    const visible = networkRows.filter((row) => matchesOurCompanySearch(row, networkSearch));
    const relationshipsAnswered = knownRelationships !== null || networkRows.every(r => !!r.directory);
    // 我方公司、对它担任角色的单位、待确认三列总在；列表窄了先收公司主体，再收「它对其担任角色」（右栏开着时就是这样）。
    // 公司名称这一列给得宽：这个视图一行就是一家公司，名称是唯一认得出它的东西。
    const networkColumns: PartyWorkbenchColumn<OurCompanyNetworkRow>[] = [
      {
        key: 'company',
        header: '我方公司',
        width: 340,
        render: (row) => (
          <div className="flex min-w-0 items-center gap-2.5">
            <CompanyLogoMark logo={row.directory?.logo} name={row.partyName} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate type-section leading-5 text-idpxyz-textBright">{row.partyName}</span>
              <span className="truncate font-mono type-caption leading-4 text-idpxyz-breadcrumb">{[row.directory?.commonName, row.partyId].filter(Boolean).join(' · ')}</span>
            </span>
          </div>
        ),
      },
      {
        key: 'toward',
        header: '合作伙伴角色',
        width: 280,
        narrowWidth: 200,
        skeleton: 140,
        render: (row) => <span className="block truncate text-idpxyz-text">{roleCountsText(row.towardIt, relationshipsAnswered)}</span>,
      },
      {
        key: 'from',
        header: '我方角色',
        width: 280,
        skeleton: 140,
        minListWidth: 990,
        render: (row) => <span className="block truncate text-idpxyz-text">{roleCountsText(row.fromIt, relationshipsAnswered)}</span>,
      },
      {
        key: 'candidates',
        header: '待确认',
        width: 90,
        narrowWidth: 64,
        skeleton: 24,
        render: (row) =>
          row.candidates > 0 ? (
            <span className="tabular-nums text-idpxyz-text">{formatCount(row.candidates)}</span>
          ) : (
            <span className="text-idpxyz-breadcrumb">—</span>
          ),
      },
      {
        key: 'entities',
        header: '公司主体',
        width: 200,
        skeleton: 110,
        minListWidth: 1190,
        render: (row) => <span className="block truncate font-mono type-caption text-idpxyz-breadcrumb">{row.legalEntityIds.join('、')}</span>,
      },
    ];
    const viewState = catalogueViewState(ourCompanyParties.answer, networkRows.length, ourCompanyParties.retry, {
      module: info,
      endpoint: 'GET /commercial-business-parties',
      emptyTitle: '还没有在用的我方公司',
      emptyDescription: '我方公司在「公司主体」页登记；登记之后，这里按公司列出各自的合作关系。',
      narrowed: networkSearch.trim() !== '',
    });
    refresh = {
      onRefresh: () => {
        ourCompanyParties.retry();
        entities.retry();
        relationships.retry();
      },
      refreshing: networkPending,
      refreshOutcome: refreshOutcomeOf(viewState),
    };
    const networkNote = '选择我方公司，查看合作伙伴、业务角色和关系图';
    const searchBox = { value: networkSearch, onChange: setNetworkSearch, placeholder: '搜我方公司名称、编码或公司主体' };
    const clearNetworkSearch = () => setNetworkSearch('');
    // 检索只在手上这几行里找，摆出来几家就是几家。
    const footer = { countText: partyFooterCountText(visible.length, visible.length, '家') };
    if (networkDetailRow !== null) {
      // 选中了一家：主从分栏（PartyRoster.tsx，与名录同一个框）。左边一行两句——名称、在用几段与待确认几段——别的都在右边。
      const detailRow = networkDetailRow;
      // 头区的状态与类型取它在往来单位读口上的那一行：这一视图的行就是从那一问来的，所以总找得到。
      const detailParty = knownOurCompanies?.find((party) => party.partyId === detailRow.partyId) ?? null;
      // 去单位名录看这一家：不带条件的那一页里有它，就清掉名录的筛选、直接选中，右栏当帧就有行可显；没有（往来单位册不止
      // 一页）就按它的编码检索——当前这一页上读得到它，名录才分得了栏（SelectedPartyMemory）。
      const showInRoster = () => {
        setBook('identities');
        setStatus('ALL');
        setType('ALL');
        setService('ALL'); setExtra(emptyDirectoryFilters);
        setSearch(detailParty === null ? detailRow.partyId : '');
        applyPartySelection(detailRow.partyId, detailParty);
      };
      body = (
        <PartyRoster<OurCompanyNetworkRow>
          key="network"
          label="我方公司"
          // 写入口与名录分栏时同一组、同一个位置：人记的是位置，不因为换了视图就没了。
          head={<PartyRosterHead title={info.title} refresh={refresh} actions={rosterActions} />}
          tabs={<BusinessPartiesViewTabs compact tabs={viewTabs} value={book} onChange={changeBook} />}
          search={searchBox}
          rows={visible}
          rowKey={(row) => row.partyId}
          selectedKey={selectedOurCompany}
          onSelect={selectOurCompany}
          renderRow={(row) => (
            <>
              <CompanyLogoMark logo={row.directory?.logo} name={row.partyName} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate type-section leading-5 text-idpxyz-textBright" title={row.partyName}>
                  {row.partyName}
                </span>
                <span className="truncate type-body leading-4 text-idpxyz-breadcrumb">{row.partyId} · {ourCompanyRosterLineOf(row)}</span>
              </span>
            </>
          )}
          noMatchText="没有匹配的我方公司"
          onClearFilters={clearNetworkSearch}
          footer={footer}
          viewState={viewState}
          busy={networkBusy}
          detail={
            // 按公司重挂：换一家时正文从头看，不停在上一家滚到的位置。
            <OurCompanyNetworkPanel
              key={detailRow.partyId}
              row={detailRow}
              party={detailParty}
              roles={detailParty === null ? [] : partyRolesOf(detailParty)}
              tileKindOf={tileKindOf}
              onClose={() => selectOurCompany(null)}
              onShowRelationships={(relationshipRole) => {
                // 点的那一枚随右栏一起卸掉，换过去之后焦点落到「合作关系」那一枚视图签上，与从名录右栏去时同。
                tabFocusPending.current = true;
                showRelationshipsOf(detailRow.partyId, relationshipRole === undefined ? 'ALL' : partyRelationshipRoleFilterOf(relationshipRole));
              }}
              onShowInRoster={showInRoster}
            />
          }
        />
      );
    } else {
      body = (
        <PartyWorkbench<OurCompanyNetworkRow>
          key="network"
          viewStateKey="business-parties.network"
          search={searchBox}
          filters={() => (
            <>
              {/* 段数不全的那一句排在前面、不参与截断：它是提醒，后面那句只是说明。 */}
              <span className="min-w-0 truncate type-caption text-idpxyz-breadcrumb" title={networkNote}>
                {networkNote}
              </span>
            </>
          )}
          columns={networkColumns}
          rows={visible}
          rowKey={(row) => row.partyId}
          // 这一视图的右栏不在表里开：选中一家就换成主从分栏（上面的 PartyRoster），这张表只在没有右栏时摆。
          selectedKey={null}
          onSelect={selectOurCompany}
          renderDetail={() => null}
          initialFocusKey={closedOurCompany.current}
          noMatchText="没有匹配的我方公司"
          onClearFilters={clearNetworkSearch}
          footer={footer}
          viewState={viewState}
          busy={networkBusy}
        />
      );
    }
  } else if (book === 'identities') {
    // 类型与状态一样下推给读口（ADR-0378 的 categories 维）：筛的是整册，不是到手的这一页。
    const conditions = businessPartyListConditions(settledSearch, status, type, sort, service, {
      ...directoryConditions(extra), validityWindow: [windowDates],
    });
    const narrowed = search.trim() !== '' || status !== 'ALL' || type !== 'ALL' || service !== 'ALL' || Object.values(extra).some(Boolean);
    const clearFilters = () => {
      setSearch('');
      setStatus('ALL');
      setType('ALL');
      setService('ALL'); setExtra(emptyDirectoryFilters);
    };
    const emptyTitle = '还没有登记任何往来单位';
    const emptyDescription = `客户、承运商和代理都在这里登记。${entryHint(mayWrite, '')}`;
    refresh = cursorPageRefresh;
    body = (
      <CatalogueCursorScope key="identities" table="identities" conditions={conditions} load={listBusinessParties}>
        {({ answer, previous, pagination, retry }) => {
          // 这一问还在途而上一页有行可垫（票 06，heldCataloguePage）：旧行照摆，表不退回骨架。垫着的只是行——下面的数与空态
          // 仍只认此刻这一问的答复。一行都没有的上一页不垫：那时摆出来的是「筛空」那句话，说的却是上一组条件。
          const held = heldCataloguePage(answer, previous, (body) => body.parties.length > 0);
          const pageRows = answer?.kind === 'outcome' ? answer.body.parties : held ? held.body.parties : [];
          // 类型已由读口筛过：摆出来的就是答回的这一页。
          const visible = pageRows;
          const checked = new Set(directoryAvailable ? chosen.keys() : []);
          const memory = retainSelectedRows(chosen, checked, visible, row => row.partyId);
          // 筛出为空不是空态（票 01 裁决 1）：带着下推条件或翻过页的零行报 ready，表格区另显 noMatchText。
          const viewState = held
            ? heldViewState
            : catalogueViewState(answer, pageRows.length, retry, {
                module: info,
                endpoint: 'GET /commercial-business-parties',
                emptyTitle,
                emptyDescription,
                narrowed: narrowed || !!settledSearch.trim() || pastFirstPage(pagination),
              });
          // 当前条件那一问的分面；这一问还没答出或没答成就是 null——筛选项上不拿 0 占位。垫着的上一页不算：它的数说的是上一组条件。
          const facets = answer?.kind === 'outcome' ? answer.body.facets : null;
          // 类型芯片：摆哪几枚看不带条件那一问（整册里一家都没有的类型不摆），数看当前条件那一问
          // （business-parties-workbench.ts 的 partyTypeChipsOf）。不带条件那一问还没答出时先不摆，免得先摆全、再收掉几枚。
          const typeChips =
            parties.answer === null
              ? null
              : partyTypeChipsOf({
                  whole: wholeCategories,
                  wholeTotal: partyTotal,
                  conditioned: facetCountsOf(facets, 'categories'),
                  allCount: partyTypeAllCount({
                    type,
                    keyword: settledSearch,
                    status,
                    conditionedTotal: answer?.kind === 'outcome' ? answer.body.page.total : null,
                    wholeTotal: partyTotal,
                    wholeStatus: wholePartyStatus,
                    serviceNarrowed: service !== 'ALL' || Object.values(extra).some(Boolean),
                  }),
                  selected: type,
                });
          const statusOptions = partyStatusOptionsOf(facetCountsOf(facets, 'status'));
          // 服务类型下拉：整册里一家都没登过就不摆（partyServiceOptionsOf）。名录栏与表的工具条是同一份。
          const serviceOptions = partyServiceOptionsOf(wholeServices, facetCountsOf(facets, 'serviceCategories'), service);
          const serviceSelect = (className: string, allLabel: string, prefix: string) =>
            serviceOptions === null ? null : (
              <select
                className={className}
                value={service}
                aria-label="服务类型"
                onChange={(event) => setService(event.target.value as BusinessPartyServiceFilter)}
              >
                {serviceOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {`${option.value === 'ALL' ? allLabel : `${prefix}${option.label}`}${
                      option.count !== null ? `（${formatCount(option.count)}）` : ''
                    }`}
                  </option>
                ))}
              </select>
            );
          const searchBox = { value: search, onChange: setSearch, placeholder: '搜索名称、编码、注册号或联系人' };
          const noMatchText = businessPartyNoMatchNote;
          // 垫着上一页时表底照那一页写（共几家、第几页），后面由列表件跟一句「正在读取…」，翻页钮按不动。
          const shownPagination = held ? held.pagination : pagination;
          const footer = { countText: partyFooterCountText(shownPagination?.total ?? null, pageRows.length, '家'), pagination: shownPagination };
          // 点的、方向键走到的都是这一页上摆着的行：连行一起交给页面记下。
          const selectVisible = (key: string | null) => selectParty(key, visible.find((party) => party.partyId === key) ?? null);
          // 右栏显哪一行（party-roster.ts 的 selectedPartyRowOf）。分不分栏在页面那一层按不带条件的那一页与记着的那一行判
          // （partySplit）；这一页上才读得到、页面还没记下的那一行由下面的 SelectedPartyMemory 报上去，下一帧就分栏。
          const detailRow = partySplit ? selectedPartyRowOf(selectedParty, pageRows, knownParties, rememberedParty) : null;
          const report = (
            <>
              <CursorRefreshReport
                // 刷新连不带条件的那一问与法人册一起重取：筛选项摆哪几枚、注册地与收起资料入口的判断读着它们。
                retry={() => {
                  retry();
                  parties.retry();
                  entities.retry();
                  ourCompanyParties.retry();
                }}
                pending={answer === null}
                outcome={refreshOutcomeOf(viewState)}
                retryRef={cursorRetry}
                onReport={setCursorRefresh}
              />
              <SelectedPartyMemory
                currentPage={answer?.kind === 'outcome' ? answer.body.parties : null}
                onCurrentPage={updateSelection}
                pageRow={selectedParty === null ? null : pageRows.find((party) => party.partyId === selectedParty) ?? null}
                expired={rememberedPartyExpired(selectedParty, answer !== null, pageRows, knownParties, rememberedParty)}
                onSeen={rememberPartyRow}
                onExpired={dropSelectedParty}
              />
            </>
          );
          if (detailRow !== null) {
            // 名录栏里类型与状态各是一个下拉：栏窄，摆不下一排芯片。项上的数与表的工具条是同一份。
            const rosterTypeSelect = typeChips === null ? null : (
              <select
                className={partyRosterSelectClass(type !== 'ALL')}
                value={type}
                aria-label="类型"
                onChange={(event) => setType(event.target.value as BusinessPartyTypeFilter)}
              >
                {typeChips.map((chip) => (
                  <option key={chip.type} value={chip.type} disabled={chip.disabled}>
                    {`${chip.type === 'ALL' ? '全部类型' : chip.label}${chip.count !== null ? `（${formatCount(chip.count)}）` : ''}`}
                  </option>
                ))}
              </select>
            );
            return (
              <>
                {report}
                <PartyRoster<BusinessPartyRecord>
                  label="单位名录"
                  head={<PartyRosterHead title={info.title} refresh={cursorPageRefresh} actions={rosterActions} />}
                  tabs={<BusinessPartiesViewTabs compact tabs={viewTabs} value={book} onChange={changeBook} />}
                  search={searchBox}
                  tools={
                    <>
                      {rosterTypeSelect}
                      {/* 状态总在右边那一格：类型那一件晚到或不摆时它不挪位。 */}
                      <select
                        className={`${partyRosterSelectClass(status !== 'ALL')} col-start-2`}
                        value={status}
                        aria-label="状态"
                        onChange={(event) => setStatus(event.target.value as BusinessPartyStatusFilter)}
                      >
                        {statusOptions.map((option) => (
                          <option key={option.value} value={option.value}>
                            {`${option.value === 'ALL' ? '全部状态' : option.label}${option.count !== null ? `（${formatCount(option.count)}）` : ''}`}
                          </option>
                        ))}
                      </select>
                      {/* 服务类型占一整行：词比类型长，半格里会被截。 */}
                      {serviceSelect(`${partyRosterSelectClass(service !== 'ALL')} col-span-2`, '全部服务类型', '')}
                    </>
                  }
                  rows={visible}
                  rowKey={(row) => row.partyId}
                  selectedKey={selectedParty}
                  onSelect={selectVisible}
                  renderRow={(row) => {
                    return (
                      <>
                        <CompanyLogoMark logo={row.directory?.logo} name={row.partyName} />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate type-section leading-5 text-idpxyz-textBright" title={row.partyName}>
                            {row.partyName}
                          </span>
                          <span className="truncate type-body leading-4 text-idpxyz-breadcrumb">
                            {[row.partyId, row.directory?.commonName, partyRosterTypeOf(partyIsOurCompany(row), partyRolesOf(row)), serviceCategoriesText(row.serviceCategories)]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </span>
                        <PartyRosterStatus code={row.status} />
                      </>
                    );
                  }}
                  noMatchText={noMatchText}
                  onClearFilters={clearFilters}
                  footer={footer}
                  viewState={viewState}
                  busy={held !== null}
                  detail={
                    <BusinessPartyDetailPanel
                      row={detailRow}
                      roles={partyRolesOf(detailRow)}
                      ours={partyIsOurCompany(detailRow)}
                      pinned={pinned(detailRow)}
                      relationships={relationships.answer}
                      retryRelationships={relationships.retry}
                      tileKindOf={tileKindOf}
                      onShowRelationships={() => showRelationshipsFromPanel(detailRow.partyId)}
                      onAmendRelationship={startAmendment}
                      onClose={() => selectParty(null)}
                      onOpenObjectPage={() => {
                        window.location.hash = businessPartyObjectHash(detailRow.partyId);
                      }}
                      parties={parties.answer}
                      // 游标这一页不在取数层里，参与方写口的整域作废碰不到它：写后由这里重取。记着的那一行从此可能是旧的，
                      // 标出来，重新读到之前不拿它当新的（party-roster.ts 的 rememberedPartyExpired）。
                      onChanged={() => {
                        setRememberedParty((previous) => previous && { ...previous, stale: true });
                        parties.retry();
                        retry();
                      }}
                    />
                  }
                />
              </>
            );
          }
          return (
            <>
              {report}
              <PartyWorkbench<BusinessPartyRecord>
                viewStateKey="business-parties.identities"
                search={searchBox}
                filters={() => <>
                  <PartyDirectoryFilters value={{ extra, type, status, sort, service }}
                    roles={typeChips} statuses={statusOptions} services={serviceOptions} companies={knownOurCompanies}
                    apply={v => { setType(v.type); setStatus(v.status); setService(v.service); setExtra(v.extra); setSort(v.sort); }} />
                  {narrowed && <ClearFiltersLink onClick={clearFilters} />}
                </>}
                selection={{
                  selected: checked, items: selectedRows(memory, checked),
                  onChange: keys => setChosen(retainSelectedRows(memory, keys, visible, row => row.partyId)),
                }}
                columns={identityColumns}
                rows={visible}
                rowKey={(row) => row.partyId}
                // 名录的右栏不在表里开：选中一家就换成主从分栏（上面的 PartyRoster），这张表只在没有右栏时摆。
                selectedKey={null}
                onSelect={selectVisible}
                renderDetail={() => null}
                initialFocusKey={closedParty.current}
                sort={sort}
                onSort={(key) => setSort(toggleWorkbenchSort(sort, key))}
                noMatchText={noMatchText}
                onClearFilters={clearFilters}
                footer={footer}
                viewState={viewState}
                busy={held !== null}
                // 空册不是死胡同：有登记权限时说明下面另给一枚「新增往来单位」，主按钮仍只有页头那一枚。
                stateOverride={
                  mayWrite
                    ? {
                        empty: () => (
                          <EmptyState
                            title={emptyTitle}
                            description={emptyDescription}
                            action={
                              <Button variant="outline" onClick={() => openRegister('business-party')}>
                                <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
                                {registerActionLabels['business-party']}
                              </Button>
                            }
                          />
                        ),
                      }
                    : undefined
                }
              />
            </>
          );
        }}
      </CatalogueCursorScope>
    );
  } else {
    const activeCategory = deliveryBook ? 'DELIVERY' : category === 'DELIVERY' ? 'ALL' : category;
    const selectedRole = deliveryBook || role === authorizedDeliveringPartyRole ? 'ALL' : role;
    const relationshipConditions = partyRelationshipListConditions(
      settledRelationshipSearch,
      selectedRole,
      relationshipStatus,
      relationshipSort,
      activeCategory,
    );

    const toggleRelationshipStatus = (code: PartyRelationshipStatusFilter) =>
      setRelationshipStatus(relationshipStatus === code ? 'ALL' : code);
    // 「待查」是页面在到手的行上筛的（读口没有这一维）：合作关系册一页装得下时筛得准、带数；装不下就标「只筛本页」、不摆数。
    const attentionExact = completeRelationships !== null;
    // 状态与角色下推成读口的 status 与 role 维。摆哪几枚状态看不带条件那一问的分面：整册里一段都没有的状态不摆，摆出来的不随
    // 角色与检索词增减；没有分面可看时全摆：筛空了也要能点回「全部」。每枚上的数另算，随角色与检索词走（下面的 statusCountOf）。
    const statusChips = partyRelationshipStatusFilterOptions.filter(
      (option) => option.value === 'ALL' || facetOptionShown(wholeRelationshipStatus, option.value, relationshipStatus),
    );
    const narrowed =
      (!deliveryBook && activeCategory !== 'ALL') ||
      relationshipSearch.trim() !== '' ||
      selectedRole !== 'ALL' ||
      relationshipStatus !== 'ALL' ||
      attentionOnly;
    const clearFilters = () => {
      setCategory('ALL');
      setRelationshipSearch('');
      setRole('ALL');
      setRelationshipStatus('ALL');
      setAttentionOnly(false);
    };
    // 空册的话。一家往来单位都没有时关系无从建起——页头的「建立合作关系」这时点不动——下一步是先去「单位名录」登记：说明照此
    // 指路，下面另给一枚去那里的按钮。往来单位册的总数还没答出时不这么说，照常指向页头的入口。
    const emptyTitle = deliveryBook ? '还没有代送授权' : '还没有登记任何合作关系';
    const emptyDescription = deliveryBook
      ? '客户委托其他单位送货时，可按客户账户登记授权。'
      : noParties
        ? '请先登记公司主体和往来单位。'
        : `为往来单位选择与其合作的我方公司和角色。${entryHint(mayWrite, '点击「建立合作关系」开始登记。')}`;
    refresh = cursorPageRefresh;
    body = (
      <CatalogueCursorScope key={book} table={book} conditions={relationshipConditions} load={listPartyRelationships}>
        {({ answer, previous, pagination, retry }) => {
          // 这一问还在途而上一页有行可垫（票 06）：做法与名录同；「只看待查」筛完一行不剩的上一页不垫。
          const held = heldCataloguePage(
            answer,
            previous,
            (body) => !attentionOnly || body.relationships.some(partyRelationshipNeedsAttention),
          );
          const pageRows = answer?.kind === 'outcome' ? answer.body.relationships : held ? held.body.relationships : [];
          const visible = attentionOnly ? pageRows.filter(partyRelationshipNeedsAttention) : pageRows;
          // 筛出为空不是空态（票 01 裁决 1）：带着下推条件或翻过页的零行报 ready，表格区另显 noMatchText。
          const viewState = held
            ? heldViewState
            : catalogueViewState(answer, pageRows.length, retry, {
                module: info,
                endpoint: 'GET /commercial-party-relationships',
                emptyTitle,
                emptyDescription,
                narrowed: narrowed || pastFirstPage(pagination),
              });
          const shownPagination = held ? held.pagination : pagination;
          // 当前条件下答回的行；这一问还没答出或没答成就是 null——筛选项上不拿 0 占位。
          const answeredRows = answer?.kind === 'outcome' ? pageRows : null;
          // 状态芯片上的数取当前条件那一问的状态分面：随角色与检索词走、不随状态自己走，与名录的状态下拉同一条规矩（statusCountsOf）。
          const statusCountOf = statusCountsOf(facetCountsOf(answer?.kind === 'outcome' ? answer.body.facets : null, 'status'));
          // 待查的数看当前条件（检索词、角色、状态）下答回的行里有几段：整册一页装得下时，带条件答回的那一页也是全的。
          const attentionCount =
            completeRelationships === null || answeredRows === null ? null : answeredRows.filter(partyRelationshipNeedsAttention).length;
          return (
            <>
              <CursorRefreshReport
                retry={() => {
                  retry();
                  relationships.retry();
                }}
                pending={answer === null}
                outcome={refreshOutcomeOf(viewState)}
                retryRef={cursorRetry}
                onReport={setCursorRefresh}
              />
              <PartyWorkbench<PartyRelationshipRecord>
                viewStateKey={deliveryBook ? 'business-parties.deliveries' : 'business-parties.relationships'}
                search={{
                  value: relationshipSearch,
                  onChange: setRelationshipSearch,
                  placeholder: deliveryBook ? '搜索单位、账号、网点或关系编号' : '搜索单位名称、编码或关系编号',
                }}
                filters={() => (
                  <>
                    {!deliveryBook && (
                      <>
                        <select
                          className={filterSelectClass}
                          aria-label="关系类别"
                          value={activeCategory}
                          onChange={(event) => {
                            setCategory(event.target.value as CooperationCategory | 'ALL');
                            setRole('ALL');
                            setSelectedRelationship(null);
                          }}
                        >
                          <option value="ALL">全部合作</option>
                          {Object.entries(cooperationCategories)
                            .filter(([k]) => k !== 'DELIVERY')
                            .map(([key, text]) => (
                              <option key={key} value={key}>
                                {text}
                              </option>
                            ))}
                        </select>
                        <select
                          className={`${filterSelectClass} shrink-0`}
                          value={selectedRole}
                          aria-label="角色"
                          onChange={(event) => setRole(event.target.value as PartyRelationshipRoleFilter)}
                        >
                          {partyRelationshipRoleFilterOptions
                            .filter((o) => o.value !== authorizedDeliveringPartyRole)
                            .map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                        </select>
                      </>
                    )}
                    <div role="group" aria-label="状态" className="flex shrink-0 items-center gap-1.5">
                      {statusChips.map((option) => {
                        const count = statusCountOf(option.value);
                        const active = relationshipStatus === option.value;
                        return (
                          <PartyFilterChip
                            key={option.value}
                            label={option.label}
                            count={count}
                            active={active}
                            // 这个角色、这个检索词下一段都没有的状态留在原位、点不动；「全部」总点得动。
                            disabled={count === 0 && !active && option.value !== 'ALL'}
                            onClick={() => (option.value === 'ALL' ? setRelationshipStatus('ALL') : toggleRelationshipStatus(option.value))}
                          />
                        );
                      })}
                    </div>
                    <span className="mx-0.5 h-4 w-px shrink-0 bg-idpxyz-border" aria-hidden="true" />
                    {/* 待查由名称转写推出来（partyRelationshipNeedsAttention），读口没有这一维：整册装不下时只筛到手的这一页。 */}
                    <PartyFilterChip
                      label={attentionExact ? '待查' : '待查（只筛本页）'}
                      count={attentionCount}
                      active={attentionOnly}
                      disabled={attentionCount === 0 && !attentionOnly}
                      title={
                        attentionExact
                          ? '双方有名称查不到的合作关系'
                          : '双方有名称查不到的合作关系。读口筛不了这一项，只在当前这一页上筛，翻页后照新的一页再筛。'
                      }
                      onClick={() => setAttentionOnly(!attentionOnly)}
                    />
                    {narrowed ? <ClearFiltersLink onClick={clearFilters} /> : null}
                  </>
                )}
                columns={relationshipColumns.map((col) =>
                  deliveryBook && col.key === 'role'
                    ? {
                        ...col,
                        header: '客户账户 / 网点',
                        render: (row) => {
                          const scope = readAuthorizedDeliveryScope(row.scope);
                          return scope ? (
                            <div className="truncate" title={scope.customerAccount + ' · ' + (scope.node || '全部网点')}>
                              {scope.customerAccount}
                              <span className="block truncate type-caption text-idpxyz-breadcrumb">{scope.node || '全部网点'}</span>
                            </div>
                          ) : (
                            '—'
                          );
                        },
                      }
                    : col.key === 'holder'
                      ? { ...col, header: deliveryBook ? '代送单位' : '往来单位' }
                      : col.key === 'counterparty'
                        ? { ...col, header: deliveryBook ? '授权客户' : activeCategory === 'LEGACY' ? '关联单位' : '合作公司' }
                        : col,
                )}
                rows={visible}
                rowKey={(row) => row.relationshipId}
                selectedKey={selectedRelationship}
                onSelect={setSelectedRelationship}
                rowAttention={partyRelationshipNeedsAttention}
                sort={relationshipSort}
                onSort={(key) => setRelationshipSort(toggleWorkbenchSort(relationshipSort, key))}
                noMatchText={
                  !attentionExact && attentionOnly && pageRows.length > 0
                    ? '这一页上没有待查的合作关系；待查只筛本页，不看其余几页，翻页看看'
                    : partyRelationshipNoMatchNote
                }
                onClearFilters={clearFilters}
                footer={{
                  countText: partyFilteredFooterCountText({
                    exact: attentionExact,
                    total: shownPagination?.total ?? null,
                    pageRows: pageRows.length,
                    shown: visible.length,
                    pageFiltered: attentionOnly,
                    unit: '段',
                  }),
                  pagination: shownPagination,
                }}
                busy={held !== null}
                renderDetail={(key) => {
                  const row = visible.find((relationship) => relationship.relationshipId === key);
                  return row ? (
                    <PartyRelationshipDetailPanel
                      row={row}
                      onApprove={startApproval}
                      onAmend={startAmendment}
                      onClose={() => setSelectedRelationship(null)}
                      // 游标这一页不在取数层里：结束关系之后连同不带条件的那一页一起重取。
                      onEnded={() => {
                        relationships.retry();
                        retry();
                      }}
                    />
                  ) : null;
                }}
                viewState={viewState}
                // 一家往来单位都没有时的空册：说明下面给一枚去「单位名录」的按钮（看册不是写入，有没有登记权限都摆）。
                stateOverride={
                  noParties
                    ? {
                        empty: () => (
                          <EmptyState
                            title={emptyTitle}
                            description={emptyDescription}
                            action={
                              // 这一枚随空册一起卸掉：换过去之后焦点落到「单位名录」那一枚视图签上。
                              <Button variant="outline" onClick={() => changeBook('identities', true)}>
                                去「单位名录」
                              </Button>
                            }
                          />
                        ),
                      }
                    : undefined
                }
                // 「建立合作关系」的表单摆在这里：表的上方、同一个滚动区里。没有本方，两方都选。
                // 表单开头的那段说明摆在段头上、跟在标题后面：表单每矮一行，下面的表就多露一行。
                aboveRows={
                  registeringRelationship ? (
                    <section aria-labelledby={relationshipFormHeadingId} className="bg-idpxyz-panelBg">
                      <header className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 border-b border-idpxyz-border bg-idpxyz-editor px-6 py-2.5">
                        <Handshake className="h-4 w-4 shrink-0 text-idpxyz-breadcrumb" aria-hidden="true" />
                        <h2 id={relationshipFormHeadingId} className="shrink-0 type-section leading-5 text-idpxyz-textBright">
                          {deliveryMode
                            ? '登记代送授权'
                            : approving
                              ? '确认关系'
                              : amending
                                ? '修改关系'
                                : registerActionLabels['party-relationship']}
                        </h2>
                        <p className="min-w-0 pl-1 type-body leading-5 text-idpxyz-breadcrumb">
                          {approving || amending
                            ? '请核对双方、有效期并填写批准依据和时间。'
                            : authorizing
                              ? '交接单已预填代送信息。请核对账户、网点和开单时的授权。'
                              : deliveryMode
                                ? '指定客户账户和代送单位，可限定送达网点。'
                                : partyRelationshipFormIntro}
                        </p>
                      </header>
                      <div className="px-6 py-4">
                        <PartyRelationshipRegistrationForm
                          key={
                            approving
                              ? `approve:${approving.relationshipId}:${approving.revision}`
                              : amending
                                ? `amend:${amending.relationshipId}:${amending.revision}`
                                : authorizing
                                  ? `authorize:${JSON.stringify(authorizing)}`
                                  : manualAccount !== null
                                    ? 'delivery-' + manualAccount
                                    : 'new'
                          }
                          prefill={
                            approving
                              ? partyRelationshipApprovalPrefill(approving, currentDisplayTimeZone())
                              : amending
                                ? partyRelationshipAmendPrefill(amending, currentDisplayTimeZone())
                                : authorizing
                                  ? deliveryAuthorizationPrefill(authorizing, currentDisplayTimeZone())
                                  : manualAccount !== null
                                    ? { role: authorizedDeliveringPartyRole, scopeCustomerAccount: manualAccount }
                                    : undefined
                          }
                          amending={amending !== null}
                          knownRelationships={formRelationships}
                          parties={parties.answer}
                          onRegistered={onRelationshipRegistered}
                          onUnsavedChange={reportUnsaved['party-relationship']}
                          onCancel={() => afterDiscardingDrafts(leaveRegister)}
                          introHidden
                        />
                      </div>
                    </section>
                  ) : undefined
                }
              />
            </>
          );
        }}
      </CatalogueCursorScope>
    );
  }

  return (
    <div ref={pageRef} className="flex flex-1 flex-col overflow-hidden bg-idpxyz-editor">
      {/* 主从分栏时页头与整行的视图签不摆（名录栏自己带栏头与签），位置留空而不是抽掉：下面那一块在子节点里的位置不变，
          游标那一页才不会因为分栏开合而重挂、退回第一页。 */}
      {split ? null : (
        <BusinessPartiesPageHead
          title={info.title}
          description="客户、供应商、承运代理等与我们有业务往来的单位，以及它们与我方公司之间的合作关系"
          refresh={refresh}
          actions={headActions}
        />
      )}
      {split ? null : <BusinessPartiesViewTabs tabs={viewTabs} value={book} onChange={changeBook} attention={attention} />}
      {body}
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={pendingSelect !== null}
        tone="warning"
        title="放弃修改？"
        message="合作关系登记还没有保存，换行或关闭详情后填写的内容不会保留。"
        confirmLabel="放弃"
        cancelLabel="继续编辑"
        onConfirm={() => {
          const next = pendingSelect;
          setPendingSelect(null);
          applyPartySelection(next?.key ?? null, next?.row ?? null);
        }}
        onCancel={() => setPendingSelect(null)}
      />
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={pendingDiscard.run !== null}
        tone="warning"
        title="放弃修改？"
        message={pendingDiscard.message}
        confirmLabel="放弃"
        cancelLabel="继续编辑"
        onConfirm={() => {
          const run = pendingDiscard.run;
          setPendingDiscard((previous) => ({ ...previous, run: null }));
          run?.();
        }}
        onCancel={() => setPendingDiscard((previous) => ({ ...previous, run: null }))}
      />
    </div>
  );
}

/** 工具条行尾的「清除筛选」：带着任何一项筛选时才出现。 */
function ClearFiltersLink({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="shrink-0 whitespace-nowrap type-caption text-[color:var(--ds-text-link-hover)] hover:underline"
    >
      清除筛选
    </button>
  );
}
