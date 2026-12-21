import { CountryLabel } from '../refdata-labels';
import { canReviseCompanyProfile } from './identity-write-entries';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMarkUnsavedInput } from '../../templates/unsaved-input';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { usePushedAddress } from '../../templates/use-pushed-address';
import { ArrowLeft, Info, Plus, X } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@idpxyz/ui-primitives';
import {
  WorkbenchPageTemplate,
  toggleWorkbenchSort,
  useTabReturn,
  type WorkbenchSort,
} from '../../templates';
import { moduleInfoById } from '../../navigation';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { hasUnsavedDraft, registrationGroup } from './unsaved-guard';
import { primaryActionClass } from '../../components/primary-action';
import { catalogueViewState } from '../catalogue-view';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { partyAnswersDomain } from './party-writes';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import {
  listGroupLegalEntities,
  listRegistrationNumberTypes,
  resolveLegalEntityProfile,
  type GroupLegalEntityRecord,
  type RegistrationNumberTypeRecord,
} from './api';
import { retainSelectedRows, selectedRows } from '../../templates/list-selection';
import { downloadTextFile } from '../../templates/download-text-file';
import { legalEntityExportCsv, legalEntityExportFileName } from './legal-entity-export';
import { localDateOf } from './license-validity';
import { formatInstant } from '../moment';
import { countryLabel, currencyLabel } from '../refdata-names';
import { labelFor } from '../../vocabulary/status';
import { useBoundTenant } from '../use-operator-binding';
import { groupLegalEntitiesViewOf, objectHash, profileEditHash, profileEditRequested, registerViewHash } from './group-legal-entities-address';
import { LegalEntityRegistrationForm } from './LegalEntityRegistrationForm';
import {
  registrationNumberTypeNamesOf,
  type RegistrationNumberTypeNameOf,
} from './legal-entity-identity';
import { LegalEntityDetailPage } from './LegalEntityDetailPage';
import { LegalEntityDetailPanel } from './LegalEntityDetailPanel';
import { filterSelectClass } from './detail-primitives';
import { useTabViewState } from '../../templates/workspace-view-state';
import { useRegisterList } from './register-list';
import { sortableOr } from './list-order';
import { completeRegisterRows } from '../complete-register';
import {
  countLegalEntities,
  defaultLegalEntitySort,
  legalEntityListConditions,
  legalEntityNeedsAttention,
  legalEntityNoMatchNote,
  legalEntitySortColumns,
  registrationCountryOptions,
  type LegalEntityStatusFilter,
} from './legal-entity-list';
import { useMayWriteRegistry } from '../use-operator-grants';
import { entryHint } from '../operator-grants';
import { neighborsOf, prefetchLegalEntityReads } from './legal-entity-reads';
import { companyDirectoryColumns, CompanyMaintenanceDialog } from './CompanyDirectoryColumns';
import { companySummary, matchesCompanyTask, type CompanyTask } from './company-directory';
import type { ProfileEditRequest } from './legal-entity-profile-sections';
import { useCompanyDirectoryProfiles } from './use-company-profiles';
import { readCompanyById } from './legal-entity-intake-reads';
import { useLoaded } from './PublicationFormFields';

// 列表取回后预读右栏的前几行：一行三个很小的读，二十行是六十个请求，再多就只读选中行的邻行。
const prefetchedRowLimit = 20;

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['group-legal-entities'];

/** 「待处理」胶囊的悬停说明：判据在 legal-entity-list.ts 的 legalEntityNeedsAttention，这里只把它说成运营的话。 */
const attentionFilterTitle = '注册地或注册号缺失，或关联的往来单位查不到';

// 胶囊的计数只在整册一页装得下时给（complete-register.ts）：那时按整册数的是真数；装不下时一页里数出来的不是各状态的总数，
// 不给，当前条件下共几家由翻页条说。
interface LegalEntityFilterItem {
  label: string;
  /** 整册里有几家；不给即不显计数。 */
  count?: number;
  active: boolean;
  disabled?: boolean;
  /** 悬停说明；只有判据不自明的胶囊（待处理）给。 */
  title?: string;
  onClick: () => void;
}

function LegalEntityFilterButton({ item }: { item: LegalEntityFilterItem }) {
  return (
    <button
      type="button"
      onClick={item.onClick}
      aria-pressed={item.active}
      title={item.title}
      disabled={item.disabled ?? (item.count === 0 && !item.active)}
      className={`inline-flex h-[34px] items-center gap-1 whitespace-nowrap border-y-2 border-transparent type-body leading-normal transition-colors focus-visible:border-b-idpxyz-accent focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
        item.active
          ? 'border-b-idpxyz-accent font-semibold text-idpxyz-textBright'
          : 'text-idpxyz-breadcrumb hover:text-idpxyz-textBright'
      }`}
    >
      <span>{item.label}</span>
      {item.count === undefined ? null : <span className="font-medium tabular-nums text-idpxyz-textBright">{item.count}家</span>}
    </button>
  );
}

function LegalEntityStatusFilters({ items }: { items: LegalEntityFilterItem[] }) {
  return (
    <div
      role="group"
      aria-label="生命周期状态筛选"
      className="flex flex-wrap items-center gap-x-4 gap-y-2"
    >
      {items.map((item) => (
        <LegalEntityFilterButton key={item.label} item={item} />
      ))}
    </div>
  );
}

// 主体生命周期按目录筛选。身份和开票资料需结合读出的记录判断，目录有多页时明确标出本页范围。
export function GroupLegalEntitiesPage() {
  // 页名里的「集团」是 ADR-0003 三级边界的第一级，即本会话绑定的租户（票 group-legal-entities-uiux/11）。答不出就不显，
  // 不拿列表行上的 tenantId 顶：空册时那一格根本没有，有时有、有时没有的页头比不显更让人疑惑。
  const boundTenant = useBoundTenant();
  // 页名下不再写集团标识：一家公司一套系统，租户是谁不必告诉运营；绑定仍读着，壳层顶栏显公司名用它。
  void boundTenant;
  // 没有登记册配置写授予的操作者不摆登记与发布入口（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const mayWrite = useMayWriteRegistry();
  const tabReturn = useTabReturn();
  // 渲列表、登记视图还是对象页由地址定：对象地址在壳层是自己的一张标签，本组件在那张标签里渲对象页。
  const [hash, setHash] = useState(() => window.location.hash);
  const { addToast } = useToast();
  const view = groupLegalEntitiesViewOf(hash);
  // 从列表压进登记视图的用后退回列表，不再压一条；刷新、深链、或压完之后地址被别处动过的（切过标签）那时后退一格不一定是
  // 列表，改用替换——判法在 usePushedAddress。
  const pushedRegister = usePushedAddress();
  const [configuring, setConfiguring] = useState(false);
  const [busy, setBusy] = useState(false);
  const [registerUnsaved, setRegisterUnsaved] = useState(false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const register = useRegisterList(listGroupLegalEntities, { enabled: view.kind !== 'object' });
  // 注册号类型目录读一次，给「注册地与注册号」列把类型码译成名。读不到（未配置、拒绝、故障）就按码显，不报错、不挡列表：
  // 译名是锦上添花，号本身在答复里。与资料版本的对比表同一份缓存（useLoaded 按读函数认），再开这一页时译名与表同一帧出来。
  const typeCatalogue = useLoaded(listRegistrationNumberTypes);
  const types = useMemo(
    () => (typeCatalogue?.kind === 'outcome' ? typeCatalogue.body.registrationNumberTypes : []),
    [typeCatalogue],
  );
  const typeNameOf = useMemo(() => registrationNumberTypeNamesOf(types), [types]);

  useOwnAddressChange(() => setHash(window.location.hash));

  // 刷新与关页时浏览器自己弹确认；只在登记视图且草稿有没提交的输入时挂。
  const guardUnload = view.kind === 'register' && registerUnsaved;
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

  const openRegister = () => pushedRegister.push(registerViewHash(window.location.hash, true));
  const leaveRegister = () => {
    setConfirmingLeave(false);
    if (pushedRegister.back()) return;
    window.location.replace(registerViewHash(window.location.hash, false));
  };
  // 对象页整版资料的编辑态（票 company-subject-section-edit/03）与登记视图同一套历史收口：本次挂载里自己压进去的用后退退出，
  // 刷新或从别的标签直接落在编辑态的用替换——不然保存或取消之后浏览器后退会回到 `?edit=profile`、重新进入编辑态。
  // 退出后还要去别处（返回列表、表单里的站内链接）时一律替换再走：后退是异步的，接着跳转会打架。压完之后地址被别处动过的
  // （切过标签）也替换，判法在 usePushedAddress。
  const pushedProfileEdit = usePushedAddress();
  const enterProfileEdit = () => pushedProfileEdit.push(profileEditHash(window.location.hash, true));
  const exitProfileEdit = (then?: () => void) => {
    if (then === undefined && pushedProfileEdit.back()) return;
    pushedProfileEdit.forget();
    const next = profileEditHash(window.location.hash, false);
    window.location.replace(next);
    // 自己同步记下：紧接着的 `then` 多半把地址换到别的标签名下，hashchange 回调跑到时那次变化已不归本标签，useOwnAddressChange
    // 会把它滤掉，本页的 hash 状态就停在编辑态上、表单一直挂着。
    setHash(next);
    then?.();
  };
  const requestLeaveRegister = () => (registerUnsaved ? setConfirmingLeave(true) : leaveRegister());

  if (view.kind === 'object') {
    return (
      <LegalEntityObjectView
        key={view.legalEntityId}
        legalEntityId={view.legalEntityId}
        typeNameOf={typeNameOf}
        profileEditing={profileEditRequested(hash)}
        onBack={() => tabReturn.returnTo('group-legal-entities')}
        onEnterProfileEdit={enterProfileEdit}
        onExitProfileEdit={exitProfileEdit}
      />
    );
  }

  // 地址里的登记视图可能是别人发来的链接：没有登记写授予时不进，落回列表。
  if (view.kind === 'register' && mayWrite) {
    // 列表没取到（加载中 / 未配置 / 出错）传 null：登记表单那边建议修订号一律为 1，不拿空数组冒充「册上没有」。

    return (
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-idpxyz-editor">
        {!configuring && <div className="flex shrink-0 items-center gap-4 border-b border-idpxyz-border px-6 py-3">
          <Button variant="ghost" size="sm" className="type-body text-idpxyz-breadcrumb" disabled={busy} onClick={requestLeaveRegister}>
            <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden="true" />
            返回列表
          </Button>
          <div className="min-w-0">
            <h1 className="type-title font-semibold leading-tight text-idpxyz-textBright">新增公司主体</h1>
            <p className="truncate type-body text-idpxyz-breadcrumb">
              登记我方签约、开票和结算主体
            </p>
          </div>
        </div>}
        <LegalEntityRegistrationForm
          onConfiguringChange={setConfiguring}
          onCancel={requestLeaveRegister}
          onBusyChange={setBusy}
          onRegistered={(legalEntityId) => {
            register.retry();
            // 身份登上了，资料还空着：直接进这家公司的资料表单，不让人回列表再找一遍。先把本标签从登记视图替换回列表、再去
            // 对象页（它在壳层是另一张标签）——与 exitProfileEdit「退出后还要去别处时一律替换再走」同一个做法，后退不会回到
            // 一张已经提交过的登记表单。
            if (legalEntityId) {
              addToast({ type: 'success', title: '主体已登记，请完善开票资料并核对生效时间' });
              pushedRegister.forget();
              const list = registerViewHash(window.location.hash, false);
              window.location.replace(list);
              setHash(list);
              window.location.hash = profileEditHash(objectHash(legalEntityId), true);
            }
          }}
          onUnsavedChange={setRegisterUnsaved}
        />
        <ConfirmDialog
          renderFooter={confirmDialogFooter}
          open={confirmingLeave}
          tone="warning"
          title="离开这一页？"
          message="离开将放弃未保存的修改。"
          confirmLabel="离开"
          cancelLabel="继续填写"
          onConfirm={leaveRegister}
          onCancel={() => setConfirmingLeave(false)}
        />
      </div>
    );
  }

  return <LegalEntityListView mayWrite={mayWrite} types={types} typeNameOf={typeNameOf} onOpenRegister={openRegister} />;
}

/**
 * 对象页的那一行。没有按标识的读口：按标识检索法人册（q 覆盖法人标识，包含匹配），从答回的那一页里认标识完全相同的那一行。
 * 不拿不带条件的那一页去认——那一页之外的法人会被说成「没有这个公司主体」。键在参与方域下，写口答到后随整域作废重取。
 */
function LegalEntityObjectView({
  legalEntityId,
  typeNameOf,
  profileEditing,
  onBack,
  onEnterProfileEdit,
  onExitProfileEdit,
}: {
  legalEntityId: string;
  typeNameOf: RegistrationNumberTypeNameOf;
  profileEditing: boolean;
  onBack: () => void;
  onEnterProfileEdit: () => void;
  onExitProfileEdit: (then?: () => void) => void;
}) {
  const lookup = useAnswer([partyAnswersDomain, 'group-legal-entity-by-id', legalEntityId], () =>
    readCompanyById(legalEntityId),
  );
  const row =
    lookup.answer?.kind === 'outcome'
      ? (lookup.answer.body.entities.find((entity) => entity.legalEntityId === legalEntityId) ?? null)
      : null;
  return (
    <LegalEntityDetailPage
      legalEntityId={legalEntityId}
      row={row}
      listAnswer={lookup.answer}
      retry={lookup.retry}
      onBack={onBack}
      typeNameOf={typeNameOf}
      profileEditing={profileEditing}
      onEnterProfileEdit={onEnterProfileEdit}
      onExitProfileEdit={onExitProfileEdit}
    />
  );
}

/**
 * 列表视图：游标只在这里挂——对象页与登记视图不渲它，也就不白取一页。状态记在标签的视图状态上，卸掉再挂回来照旧。
 */
function LegalEntityListView({
  mayWrite,
  types,
  typeNameOf,
  onOpenRegister,
}: {
  mayWrite: boolean;
  types: readonly RegistrationNumberTypeRecord[];
  typeNameOf: RegistrationNumberTypeNameOf;
  onOpenRegister: () => void;
}) {
  // 检索词在地址里（`?q=`）：别处的引用链接带着它过来，筛到那一条；刷新与换标签回来也还在。
  const [search, setSearch] = useAddressKeyword();
  const [status, setStatus] = useTabViewState<LegalEntityStatusFilter>('legal-entities.status', 'ALL');
  const [registrationCountry, setRegistrationCountry] = useTabViewState('legal-entities.registration-country', 'ALL');
  const [task, setTask] = useTabViewState<CompanyTask>('legal-entities.task', 'all');
  const attentionOnly = task === 'identity';
  const invoiceOnly = task === 'invoice';
  const checkingProfiles = !attentionOnly && task !== 'all';
  const [tasksId, showTasks] = useState<string | null>(null);
  // 同一家公司的同一分区也可能跳往另一张证照。确认放弃后需用新请求重新初始化编辑器。
  const [editSession, setEditSession] = useState(0);
  const [editTarget, setEditTarget] = useState<{ id: string; request: ProfileEditRequest } | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpButtonRef = useRef<HTMLButtonElement>(null);
  const [storedSort, setSort] = useTabViewState<WorkbenchSort>('legal-entities.sort', defaultLegalEntitySort);
  // 标签里记着的可能是读口不排的列（名称列从前可排），按缺省序读。
  const sort = sortableOr(storedSort, legalEntitySortColumns, defaultLegalEntitySort);
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('legal-entities.selected', null);
  // 详情栏里的公司资料就地编辑不是模态（票 company-subject-section-edit/02）：换行、关栏会把编辑中的卡连草稿一起卸掉，有没提交的
  // 输入时先问一句。登记簿按组查（unsaved-guard.ts）：资料表单挂着且没提交就在簿上。
  const [pendingLeave, setPendingLeave] = useState<{ proceed: () => void } | null>(null);
  const guardChange = (change: () => void) => {
    if (selectedKey !== null && hasUnsavedDraft(registrationGroup('legal-entity-profile'))) {
      setPendingLeave({ proceed: () => {
        setSelectedKey(null);
        change();
      } });
    } else change();
  };
  const openRow = (key: string | null, edit?: ProfileEditRequest) => {
    if (edit) setEditSession(previous => previous + 1);
    setEditTarget(edit && key ? { id: key, request: edit } : null);
    setSelectedKey(key);
  };
  const selectRow = (key: string | null, edit?: ProfileEditRequest) => {
    if (edit || key !== selectedKey) guardChange(() => openRow(key, edit));
  };
  // 圈进「导出所选」的那几行。选中集只记键；翻页后被翻走的行靠这份记忆找回来（list-selection.ts 的 retainSelectedRows）。
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const checkedRows = useRef<Map<string, GroupLegalEntityRecord>>(new Map());
  const [exporting, setExporting] = useState(false);

  const conditions = legalEntityListConditions(useSettledKeyword(search), status, registrationCountry, sort);
  const { answer, pagination, retry } = useCatalogueCursor('party', conditions, listGroupLegalEntities, 'listGroupLegalEntities');
  const pageEntities = answer?.kind === 'outcome' ? answer.body.entities : null;
  const entities = pageEntities ?? [];
  const profiles = useCompanyDirectoryProfiles(entities);
  const today = localDateOf(new Date());
  const summaries = new Map(entities.map((row, i) => {
    const { cell, content } = profiles[i];
    return [row.legalEntityId, companySummary(cell, content, today)];
  }));
  const lookup = (row: GroupLegalEntityRecord) => summaries.get(row.legalEntityId)!;
  const visible = entities.filter(row => matchesCompanyTask(task, row, lookup(row)));
  const maintenanceRow = visible.find(row => row.legalEntityId === tasksId);
  const unknown = profiles.filter(({ cell }) => cell.kind === 'unavailable').length;
  const pending = checkingProfiles && profiles.some(({ cell }) => cell.kind === 'pending');
  // 只有不带条件的目录完整时才显示整册计数。
  const unfiltered = useRegisterList(listGroupLegalEntities);
  const completeEntities = completeRegisterRows(
    unfiltered.answer?.kind === 'outcome' ? unfiltered.answer.body : null,
    (body) => body.entities,
  );
  const parentNames = new Map((completeEntities ?? entities).filter(row => row.partyNameKnown).map(row => [row.legalEntityId, row.partyName]));
  const columns = companyDirectoryColumns({
    typeNameOf, lookup, mayWrite, showTasks, parentName: id => parentNames.get(id) || id,
  });
  const counts = completeEntities === null ? null : countLegalEntities(completeEntities);
  checkedRows.current = retainSelectedRows(checkedRows.current, checked, entities, (row) => row.legalEntityId);
  // 导出带上每家公司此刻的当前资料：逐家现问一遍（不走缓存——导出去的表会离开这个页面，要的是此刻册上的）。
  const exportChecked = async () => {
    const rows = selectedRows(checkedRows.current, checked);
    if (rows.length === 0) return;
    setExporting(true);
    try {
      const at = new Date().toISOString();
      const resolutions = await Promise.all(rows.map((row) => resolveLegalEntityProfile(row.legalEntityId, at)));
      const today = localDateOf(new Date());
      const known = new Map([...(completeEntities ?? []), ...entities, ...rows].map((row) => [row.legalEntityId, row]));
      const csv = legalEntityExportCsv(
        rows.map((entity, index) => ({ entity, resolution: resolutions[index] })),
        {
          instant: (value) => formatInstant(value),
          status: (code) => labelFor(code),
          country: (code) => countryLabel(code),
          currency: (code) => currencyLabel(code),
          identityType: (country, typeCode) => typeNameOf(country, typeCode, 'IDENTITY') ?? typeCode,
          profileType: (country, typeCode) => typeNameOf(country, typeCode, 'PROFILE') ?? typeCode,
          entityName: (legalEntityId) => known.get(legalEntityId)?.partyName,
        },
        today,
      );
      downloadTextFile(legalEntityExportFileName(today), csv, 'text/csv;charset=utf-8');
    } finally {
      setExporting(false);
    }
  };
  const registrationCountries = registrationCountryOptions(types, completeEntities ?? entities, registrationCountry);

  // 右栏的三种读预先读好（legal-entity-reads.ts）：这一页取回后先把前若干行读进取数层的缓存，选中一行后再把它在当前
  // 次序下的上下邻行读好——点哪一行、方向键走到哪一行，右栏都直接显，不再先清空成「正在读取」再撑开。前若干行之外的行点到
  // 时照常现读（有占位轮廓，不塌）。
  useEffect(() => {
    if (pageEntities === null) return;
    const timer = window.setTimeout(() => {
      for (const entity of pageEntities.slice(0, prefetchedRowLimit)) prefetchLegalEntityReads(entity);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pageEntities]);
  useEffect(() => {
    if (selectedKey === null || pageEntities === null) return;
    const ordered = attentionOnly ? pageEntities.filter(legalEntityNeedsAttention) : pageEntities;
    for (const entity of neighborsOf(ordered, (row) => row.legalEntityId, selectedKey)) prefetchLegalEntityReads(entity);
  }, [selectedKey, pageEntities, attentionOnly]);

  const toggleStatus = (code: LegalEntityStatusFilter) => guardChange(() => {
    setTask('all');
    setStatus(status === code ? 'ALL' : code);
  });
  const toggleTask = (next: CompanyTask) => guardChange(() => {
    setStatus('ALL');
    setTask(task === next ? 'all' : next);
  });
  const allFilter: LegalEntityFilterItem = {
    label: '全部',
    count: counts?.total,
    active: status === 'ALL' && task === 'all',
    disabled: false,
    onClick: () => toggleTask('all'),
  };
  // 无筛选目录与工作台的页大小可能不同，筛选范围只能看实际展示的这一份。
  const pageComplete = completeRegisterRows(answer?.kind === 'outcome' ? answer.body : null, body => body.entities) !== null;
  const localSuffix = pageComplete ? '' : '（本页）';
  const attentionFilter: LegalEntityFilterItem = {
    label: '身份待补' + localSuffix, count: pageComplete ? counts?.attention : undefined, active: attentionOnly, title: attentionFilterTitle,
    onClick: () => toggleTask('identity'),
  };
  const invoiceFilter: LegalEntityFilterItem = {
    label: '开票资料待补' + localSuffix, active: invoiceOnly, title: '已生效且未登记资料或缺开票抬头的公司',
    onClick: () => toggleTask('invoice'),
  };
  const empty = counts?.total === 0 && !search && task === 'all' && registrationCountry === 'ALL' && status === 'ALL';
  const statusItems: LegalEntityFilterItem[] = [
    { label: '待生效', count: counts?.byStatus.REGISTERED, active: status === 'REGISTERED', onClick: () => toggleStatus('REGISTERED') },
    { label: '已生效', count: counts?.byStatus.EFFECTIVE, active: status === 'EFFECTIVE', onClick: () => toggleStatus('EFFECTIVE') },
    { label: '已停用', count: counts?.byStatus.DEACTIVATED, active: status === 'DEACTIVATED', onClick: () => toggleStatus('DEACTIVATED') },
  ];
  const hasActiveFilters = search.length > 0 || status !== 'ALL' || registrationCountry !== 'ALL' || task !== 'all';
  const clearFilters = () => guardChange(() => {
    setSearch('');
    setStatus('ALL');
    setRegistrationCountry('ALL');
    setTask('all');
  });
  const pageSize = pagination?.pageSize;

  return (
    <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
      <WorkbenchPageTemplate<GroupLegalEntityRecord>
      title={info.title}
      viewStateKey="legal-entities"
      savedModuleId={empty ? undefined : 'group-legal-entities'}
      subtitle="管理我方签约、开票和结算主体"
      onRefresh={() => guardChange(() => {
        retry();
        unfiltered.retry();
        invalidateAnswers([partyAnswersDomain, 'legal-entity']);
      })}
      refreshing={answer === null}
      primaryAction={
        <>
          <Button
            ref={helpButtonRef}
            type="button"
            variant="ghost"
            size="sm"
            className="gap-1.5 type-body text-idpxyz-accent"
            aria-haspopup="dialog"
            aria-expanded={helpOpen}
            onClick={() => setHelpOpen(true)}
          >
            <Info className="h-3.5 w-3.5" aria-hidden="true" />
            使用说明
          </Button>
          {mayWrite ? (
            <Button variant="default" className={primaryActionClass} onClick={() => guardChange(onOpenRegister)}>
              <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
              新增公司主体
            </Button>
          ) : null}
        </>
      }
      search={empty ? undefined : { value: search, onChange: value => guardChange(() => setSearch(value)), placeholder: '搜索名称、编码或注册号…' }}
      // 胶囊与注册地常摆：筛空了也要能点回「全部」。
      extraFilters={empty ? undefined :
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <LegalEntityFilterButton item={allFilter} />
          <div role="group" aria-label="待处理事项筛选" className="flex flex-wrap items-center gap-3">
            <LegalEntityFilterButton item={attentionFilter} />
            <LegalEntityFilterButton item={invoiceFilter} />
            {pending && <span role="status" className="type-body text-idpxyz-breadcrumb">正在核对资料…</span>}
            {unknown > 0 && <button className="type-body text-idpxyz-accent" onClick={() => invalidateAnswers([partyAnswersDomain, 'legal-entity'])}>
              {unknown} 家无法判断 · 重试
            </button>}
          </div>
          <LegalEntityStatusFilters items={statusItems} />
          <select
            className={filterSelectClass + ' h-[34px] leading-normal'}
            aria-label="资料维护筛选"
            value={checkingProfiles && !invoiceOnly ? task : 'all'}
            onChange={event => {
              const next = event.target.value as CompanyTask;
              guardChange(() => setTask(next));
            }}
          >
            <option value="all">资料维护{localSuffix}</option>
            <option value="maintenance">全部待完善{localSuffix}</option>
            <option value="bank">未登记收款账户{localSuffix}</option>
            <option value="soon">证照临期{localSuffix}</option>
            <option value="expired">证照已过期{localSuffix}</option>
          </select>
          <select
            className={filterSelectClass + ' h-[34px] leading-normal'}
            value={registrationCountry}
            aria-label="注册国家或地区"
            onChange={event => {
              const next = event.target.value;
              guardChange(() => setRegistrationCountry(next));
            }}
          >
            <option value="ALL">全部注册地</option>
            {registrationCountries.map((country) => (
              <option key={country} value={country}>
                <CountryLabel code={country} />
              </option>
            ))}
          </select>
          {hasActiveFilters ? (
            <button
              type="button"
              className="inline-flex h-[34px] items-center whitespace-nowrap type-body leading-normal text-idpxyz-breadcrumb hover:text-idpxyz-textBright focus-visible:outline-none focus-visible:underline"
              onClick={clearFilters}
            >
              清除
            </button>
          ) : null}
        </div>
      }
      toolbarRight={!pageComplete && task !== 'all' && !pending ? `本页符合 ${visible.length} / ${entities.length} 家` : undefined}
      pagination={pagination && {
        ...pagination,
        onPrevious: () => guardChange(pagination.onPrevious),
        onNext: cursor => guardChange(() => pagination.onNext(cursor)),
        pageSize: pageSize && { ...pageSize, onChange: size => guardChange(() => pageSize.onChange(size)) },
      }}
      columns={columns}
      rows={visible}
      rowKey={(row) => row.legalEntityId}
      selectedKey={selectedKey}
      onSelect={selectRow}
      selection={{ selected: checked, onChange: setChecked }}
      bulkActions={
        <Button variant="ghost" size="sm" className="shrink-0" disabled={exporting} onClick={() => void exportChecked()}>
          {exporting ? '正在导出…' : '导出所选（CSV，含公司资料）'}
        </Button>
      }
      rowAttention={legalEntityNeedsAttention}
      sort={sort}
      onSort={key => guardChange(() => setSort(toggleWorkbenchSort(sort, key)))}
      noMatchText={
        checkingProfiles ? pending ? '正在核对公司资料…' : unknown ? '部分公司的资料未能核对，请重试' :
          pageComplete ? '当前条件下没有符合该筛选的公司' : '本页没有符合该筛选的公司，可翻页查看' :
        !pageComplete && attentionOnly && entities.length > 0
          ? '本页没有身份待补的公司，可翻页查看'
          : legalEntityNoMatchNote
      }
      onClearFilters={clearFilters}
      renderDetail={(key) => {
        const row = visible.find((entity) => entity.legalEntityId === key);
        return row ? (
          <LegalEntityDetailPanel
            key={editSession}
            row={row}
            requestedEdit={editTarget?.id === key ? editTarget.request : undefined}
            onEditReceived={() => setEditTarget(null)}
            onClose={() => selectRow(null)}
            onOpenObjectPage={() => {
              window.location.hash = objectHash(row.legalEntityId);
            }}
            // 游标这一页不在取数层里，参与方整域作废碰不到它：写口答到后由这里重取。
            onChanged={retry}
            typeNameOf={typeNameOf}
          />
        ) : null;
      }}
      // 筛出为空不是空态（票 01 裁决 1）：带着下推条件或翻过页的零行报 ready，表格区另显 noMatchText。
      viewState={catalogueViewState(answer, entities.length, retry, {
        module: info,
        endpoint: 'GET /commercial-group-legal-entities',
        emptyTitle: '还没有登记任何公司主体',
        emptyDescription: `先登记公司主体，再补充注册地址和开票抬头，核对「可开票」状态。${entryHint(mayWrite, '')}`,
        emptyAction: mayWrite ? { label: '登记第一家公司', onClick: onOpenRegister } : undefined,
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
      />
      {maintenanceRow && (
        <CompanyMaintenanceDialog
          row={maintenanceRow} summary={lookup(maintenanceRow)} typeNameOf={typeNameOf} mayWrite={mayWrite}
          close={() => showTasks(null)}
          edit={request => { showTasks(null); selectRow(maintenanceRow.legalEntityId, request); }}
        />
      )}
      <DialogContent
        size="lg"
        className="max-h-[80vh] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          helpButtonRef.current?.focus();
        }}
      >
          <DialogHeader className="items-start">
            <div>
              <DialogTitle>使用说明</DialogTitle>
              <DialogDescription className="mt-1">
                公司主体用于我方签约、开票和结算。客户和供应商请在「往来单位」登记。
              </DialogDescription>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="关闭使用说明"
              onClick={() => setHelpOpen(false)}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </DialogHeader>
          {/* 全文是运营的话（spec 公司主体 UX「统一用语」）：不出现「责任法人」「修订」「身份」这些领域词，它们留在 CONTEXT 与技术详情。 */}
          <DialogBody className="space-y-4 type-body leading-5 text-idpxyz-text">
            <section>
              <h3 className="font-semibold text-idpxyz-textBright">登记与开票</h3>
              <p className="mt-1">登记主体后，补充注册地址和开票主抬头。主体与开票资料均已生效时，开票资料显示「可开票」。</p>
            </section>
            <section>
              <h3 className="font-semibold text-idpxyz-textBright">资料维护</h3>
              <ul className="mt-1 list-disc space-y-1 pl-4">
                <li>「身份待补」表示{attentionFilterTitle}。</li>
                <li>选择「开票资料待补」，可查看需要补充资料的公司。</li>
                <li>注册地或注册号录入有误时，请在「更多动作」中更正。更换法人需新增主体。</li>
                <li>停用后无法恢复，已有单据保留。</li>
              </ul>
            </section>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setHelpOpen(false)}>
              关闭
            </Button>
          </DialogFooter>
      </DialogContent>
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={pendingLeave !== null}
        tone="warning"
        title="放弃修改？"
        message="继续操作将放弃尚未保存的公司资料修改。"
        confirmLabel="放弃"
        cancelLabel="继续编辑"
        onConfirm={() => {
          pendingLeave?.proceed();
          setPendingLeave(null);
        }}
        onCancel={() => setPendingLeave(null)}
      />
    </Dialog>
  );
}
