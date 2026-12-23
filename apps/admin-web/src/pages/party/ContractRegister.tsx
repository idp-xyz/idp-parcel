import { useMemo, useState, type ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import { useAnswer, useRetryWhenChanged } from '../../query/answers';
import { WorkbenchPageTemplate, type WorkbenchColumn, type WorkbenchHeadParts } from '../../templates';
import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';
import { useTabViewState } from '../../templates/workspace-view-state';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { entryHint } from '../operator-grants';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { useMayWriteRegistry } from '../use-operator-grants';
import { commercialPolicyLoaders, listCustomerContracts, type CustomerContractRecord, type PreAcceptanceControlRecord } from './api';
import { commercialVersionReadbackEndpointNote, readCommercialVersion, readVersionOf } from './commercial-version-api';
import { contractVersionKey, controlPolicyTexts, declaredControls, rulePackageTexts } from './contract-candidates';
import { detailColumnsOf, sellPriceListColumn } from './contract-sell-price-columns';
import { contractProductsText } from './customer-contract-form';
import { DeliveryConditionsCell } from './DeliveryConditionsCell';
import { contractKnownVersions } from './known-versions';
import { partyAnswersDomain } from './party-writes';
import { labelOf } from './presentation';
import { useLoaded } from './PublicationFormFields';
import { loadCustomerAccountSuggestions } from './reference-inputs';
import { nameWithId, type NameDirectory } from './ref-links';
import { RefLink, useCommercialNameDirectory } from './RefLink';
import { useRegisterList } from './register-list';
import { signingEvidenceColumnText } from './signing-evidence';
import { SigningEvidenceSection } from './SigningEvidenceSection';
import { closableKeys, closureKeyOf, closureTargetOf, type ClosureTarget } from './version-closure';
import { groupedByObject, versionListConditions, type VersionFacts, type VersionStatusFilter } from './version-groups';
import { versionHistoryOf } from './version-history';
import { versionObjectHash, type VersionObjectAddress } from './version-object-address';
import { versionPeriodText, versionStanding } from './version-period';
import { VersionClosureDialog } from './VersionClosureDialog';
import { VersionDetailPanel } from './VersionDetailPanel';
import { VersionObjectPage } from './VersionObjectPage';
import { VersionStatusChips } from './VersionStatusChips';

const info = moduleInfoById['party-contracts'];

// 抽屉副题里给状态补一句「所以呢」：运营看到「已退役」要知道的是它不再用于新单。
const contractStatusNotes: Record<string, string> = {
  DRAFT: '还没发布，不作数',
  PUBLISHED: '已发布，到生效时间起作数',
  EFFECTIVE: '现在按这一版办',
  EXPIRED: '已到期，新单不再按它办',
  CUT_OFF: '已截止，新单按后继那一版办',
  RETIRED: '已退役，新单不再按它办',
  SUPERSEDED: '已被新版本替代',
};

// 合同读面带出正文里指名的货主客户账户（customerAccountId）；责任法人合同自己没有，随接单规则包（规则包行上有）。账户的客户
// 名称取自客户账户册的第一页，读不到就只显账户标识，不猜名字。账户册自己在本页「客户账户」签。
// 正文登记了而不指名规则包是多产品合同的常态（ADR-0376 决定三）：规则包随服务产品选，不是缺项。写成「—」或空白会读成漏登。
const unnamedRulePackage = '没有指定，按服务产品选';

function rulePackageFactOf(record: CustomerContractRecord): string {
  if (record.rulePackageId) return record.rulePackageId;
  return record.contentRegistered ? unnamedRulePackage : '';
}

/** 列里要用的各种叫法：范围与产品的名称，控制策略与规则包拿自己的正文说的那一句，以及每版合同整份要不要做财务控制。 */
interface ContractWords {
  names: NameDirectory;
  controls: ReadonlyMap<string, PreAcceptanceControlRecord>;
  controlPolicies: ReadonlyMap<string, string>;
  rulePackages: ReadonlyMap<string, string>;
}

// 主列只留运营要看的：合同与版本、客户、状态、规则与约定、有效期；各标识进右栏详情的「技术详情」。
// 右栏打开时收起次要列（hideWhenDetailOpen），窄栏里仍读得清主身份与状态。
const contractColumnsOf = ({ names, controls, controlPolicies, rulePackages }: ContractWords): WorkbenchColumn<CustomerContractRecord>[] => [
  {
    key: 'contract',
    header: '合同',
    render: (row) => (
      <div className="min-w-40">
        <p className="font-mono font-medium text-idpxyz-text">{row.objectId}</p>
        <p className="mt-0.5 type-body leading-4 text-idpxyz-textMuted">版本 {row.version}</p>
      </div>
    ),
  },
  {
    key: 'status',
    header: '状态',
    render: (row) => <StatusPill code={versionStanding(row)} />,
  },
  {
    key: 'scope',
    header: '适用范围',
    detailOnly: true,
    render: (row) => <span title={row.scope}>{names.scopes.get(row.scope) ?? row.scope}</span>,
  },
  {
    key: 'signing-evidence',
    header: '签署证据',
    render: (row) => signingEvidenceColumnText(row.signingEvidenceRegistered),
  },
  {
    key: 'service-products',
    header: '可用产品',
    hideWhenDetailOpen: true,
    render: (row) =>
      row.contentRegistered ? (
        <span className="type-body leading-4">{contractProductsText(row.serviceProductIds, (id) => nameWithId(names.serviceProducts, id))}</span>
      ) : (
        <span className="font-sans text-idpxyz-textMuted">正文未登记</span>
      ),
  },
  {
    key: 'rule-package',
    header: '接单规则包',
    // 正文未登记与正文登记了但不指名规则包是两件事，各写各的字，不共用空白。
    render: (row) =>
      row.contentRegistered ? (
        row.rulePackageId ? (
          <RefLink kind="rule-package" id={row.rulePackageId} name={rulePackages.get(row.rulePackageId)} />
        ) : (
          <span className="font-sans text-idpxyz-textMuted">{unnamedRulePackage}</span>
        )
      ) : (
        <span className="font-sans text-idpxyz-textMuted">正文未登记</span>
      ),
  },
  {
    // 目录表里只说怎么做；按哪个费用范围、用的哪一份策略在详情里写全。
    key: 'bindings-summary',
    header: '接单前财务控制',
    hideWhenDetailOpen: true,
    tableOnly: true,
    render: (row) => (
      <div className="min-w-32">
        <ControlBindings row={row} control={controls.get(contractVersionKey(row.objectId, row.version))} controlPolicies={controlPolicies} brief />
      </div>
    ),
  },
  {
    key: 'bindings',
    header: '接单前财务控制',
    detailOnly: true,
    render: (row) => (
      <ControlBindings row={row} control={controls.get(contractVersionKey(row.objectId, row.version))} controlPolicies={controlPolicies} />
    ),
  },
  sellPriceListColumn,
  {
    // 合同层交付条件（0030，票 admin-write-faces/25）：与正文是两层各自可缺，这一格不看 contentRegistered，只看键在不在。
    key: 'delivery-conditions',
    header: '交付条件',
    hideWhenDetailOpen: true,
    render: (row) => <DeliveryConditionsCell conditions={row.deliveryConditions} absentNote="按产品上的交付条件办" />,
  },
  {
    key: 'effective',
    header: '有效期',
    hideWhenDetailOpen: true,
    render: (row) => <span className="font-mono type-body leading-4">{versionPeriodText(row.effectiveStartsAt, row.effectiveEndsAt, row)}</span>,
  },
  {
    key: 'published-at',
    header: '发布时间',
    hideWhenDetailOpen: true,
    render: (row) => <span className="font-mono type-body leading-4">{formatInstant(row.publishedAt)}</span>,
  },
];

const contractFacts = (row: CustomerContractRecord): VersionFacts => ({
  objectId: row.objectId,
  version: row.version,
  status: row.status,
  effectiveStartsAt: row.effectiveStartsAt,
});

// 零绑定有两种，说法必须分开：没有正文行是「正文未登记」（去登记正文），有正文行而零子行是合同没按费用范围约定，接单时按适用
// 范围去找控制策略。服务端为此专门给了 contentRegistered，页面照它分，不看数组长度。整份合同声明不用做的先说：那时没有约定行，
// 照零绑定念会说成「按适用范围找」。
function ControlBindings({
  row,
  control,
  controlPolicies,
  brief = false,
}: {
  row: CustomerContractRecord;
  control?: PreAcceptanceControlRecord;
  controlPolicies: ReadonlyMap<string, string>;
  brief?: boolean;
}) {
  if (!row.contentRegistered) {
    return <span className="text-idpxyz-textMuted">正文未登记</span>;
  }
  if (control?.requirement === 'NOT_APPLICABLE') {
    return <span>不用做{control.notApplicableBasis ? `（${control.notApplicableBasis}）` : ''}</span>;
  }
  if (row.bindings.length === 0) {
    return <span className="text-idpxyz-textMuted">没有约定，按适用范围找控制策略</span>;
  }
  if (brief) {
    const said = row.bindings.map((binding) =>
      binding.policyId ? (controlPolicies.get(binding.policyId) ?? binding.policyId) : `不做（${binding.inapplicabilityBasis}）`,
    );
    return <span>{[...new Set(said)].join('；')}</span>;
  }
  return (
    <ul className="space-y-1">
      {row.bindings.map((binding) => (
        <li key={binding.chargeScope} className="type-body leading-4">
          <p className="text-idpxyz-textMuted">
            费用范围 <span className="font-mono text-idpxyz-text">{binding.chargeScope}</span>
          </p>
          {binding.policyId ? (
            <RefLink kind="financial-control-policy" id={binding.policyId} name={controlPolicies.get(binding.policyId)} />
          ) : (
            <span className="text-idpxyz-textMuted">不做控制（{binding.inapplicabilityBasis}）</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** 「客户」一列：客户名称为主（取自账户册已取回的那一页），账户编码为辅；取不到名称时只显编码，不猜。 */
function customerAccountColumn(names: ReadonlyMap<string, string>): WorkbenchColumn<CustomerContractRecord> {
  return {
    key: 'customer-account',
    header: '客户',
    render: (row) => {
      if (row.customerAccountId) {
        const name = names.get(row.customerAccountId);
        return (
          <div className="min-w-40">
            {name ? <p className="font-medium text-idpxyz-text">{name}</p> : null}
            <p className={`font-mono ${name ? 'mt-0.5 text-idpxyz-textMuted' : 'text-idpxyz-text'}`}>{row.customerAccountId}</p>
          </div>
        );
      }
      return <span className="font-sans text-idpxyz-textMuted">{row.contentRegistered ? '—' : '正文未登记'}</span>;
    },
  };
}

/** 目录表与详情共用的列：合同列之后插客户列（账户标识旁的客户名称取账户册的第一页，读不到就没有名称）。 */
export function useContractColumns(): WorkbenchColumn<CustomerContractRecord>[] {
  const accountsAnswer = useLoaded(loadCustomerAccountSuggestions);
  const controls = useLoaded(commercialPolicyLoaders.PRE_ACCEPTANCE_CONTROL);
  const controlPolicies = useLoaded(commercialPolicyLoaders.PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY);
  const rulePackages = useLoaded(commercialPolicyLoaders.ACCEPTANCE_RULE_PACKAGE);
  const names = useCommercialNameDirectory();
  const columns = useMemo(
    () =>
      contractColumnsOf({
        names,
        controls: declaredControls(controls?.kind === 'outcome' ? controls.body : undefined),
        controlPolicies: controlPolicyTexts(controlPolicies?.kind === 'outcome' ? controlPolicies.body : undefined),
        rulePackages: rulePackageTexts(rulePackages?.kind === 'outcome' ? rulePackages.body : undefined, names),
      }),
    [names, controls, controlPolicies, rulePackages],
  );
  const accountNames = new Map(
    accountsAnswer?.kind === 'outcome'
      ? accountsAnswer.body.accounts.flatMap((account) =>
          account.customerPartyNameKnown && account.customerPartyName ? [[account.accountId, account.customerPartyName] as const] : [],
        )
      : [],
  );
  // 客户列紧跟合同列：运营先认合同、再认客户；按列标识找位置，不按下标数。
  const afterContract = columns.findIndex((column) => column.key === 'contract') + 1;
  return [...columns.slice(0, afterContract), customerAccountColumn(accountNames), ...columns.slice(afterContract)];
}

/** 一版客户合同的对象页（票 commercial-version-object-pages/02）：内容按身份读回，历史与可收尾判断从目录来。 */
export function CustomerContractObjectPage({ objectId, version }: VersionObjectAddress) {
  const mayWrite = useMayWriteRegistry();
  const contractColumns = useContractColumns();
  const readback = useAnswer(
    [partyAnswersDomain, 'commercial-version', 'CUSTOMER_CONTRACT', objectId, version],
    () => readCommercialVersion<CustomerContractRecord>('CUSTOMER_CONTRACT', objectId, version),
    { fresh: true },
  );
  const row = readVersionOf(readback.answer);
  const list = useRegisterList(listCustomerContracts);
  const contracts = list.answer?.kind === 'outcome' ? list.answer.body.contracts : [];
  const closable = closableKeys(list.answer?.kind === 'outcome' ? contractKnownVersions(list.answer.body) : []);
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  const historyPool =
    row && !contracts.some((candidate) => candidate.objectId === row.objectId && candidate.version === row.version) ? [...contracts, row] : contracts;
  const refresh = () => {
    readback.retry();
    list.retry();
  };
  return (
    <>
      <VersionObjectPage<CustomerContractRecord>
        kindLabel="客户合同"
        objectId={objectId}
        version={version}
        row={row}
        columns={detailColumnsOf(contractColumns)}
        status={versionStanding}
        technical={(record) => [
          { label: '合同标识', value: record.objectId },
          { label: '版本号', value: record.version },
          { label: '适用范围', value: record.scope },
          { label: '客户账户标识', value: record.customerAccountId ?? '' },
          { label: '接单规则包标识', value: rulePackageFactOf(record) },
          { label: '正文登记时间', value: record.declaredAt ?? '' },
        ]}
        history={row ? versionHistoryOf(historyPool, row) : []}
        extraSections={
          row
            ? [
                {
                  id: 'signing-evidence',
                  title: '签署证据',
                  content: <SigningEvidenceSection kind="CUSTOMER_CONTRACT" objectId={objectId} version={version} mayWrite={mayWrite} />,
                },
              ]
            : undefined
        }
        onSelectVersion={(next) => {
          window.location.hash = versionObjectHash('party-contracts', objectId, next);
        }}
        actions={
          row && mayWrite && closable.has(closureKeyOf(row)) ? (
            <Button variant="outline" size="sm" className="type-body" onClick={() => setClosing(closureTargetOf('CUSTOMER_CONTRACT', '客户合同', row))}>
              收尾…
            </Button>
          ) : undefined
        }
        viewState={catalogueViewState(readback.answer, row ? 1 : 0, readback.retry, {
          module: info,
          endpoint: commercialVersionReadbackEndpointNote,
          emptyTitle: '没有这一版',
          emptyDescription: '这个合同编号与版本号在本公司的册上不存在；地址可能抄错，或这一版尚未发布。',
        })}
        onBack={() => {
          window.location.hash = hashWithQueryValue('#/party-contracts', ADDRESS_KEYWORD_PARAM, objectId);
        }}
      />
      <VersionClosureDialog target={closing} onClose={() => setClosing(null)} onClosed={refresh} />
    </>
  );
}

export const contractRowKey = (row: Pick<CustomerContractRecord, 'objectId' | 'version'>) => `${row.objectId}@${row.version}`;

/** 右栏里的一版合同：列表与「按客户」点开的是同一张。`pool` 是同一合同的各版，历史从它来。 */
export function ContractVersionPanel({
  row,
  pool,
  columns,
  lead,
  actions,
  onSelect,
  onClose,
}: {
  row: CustomerContractRecord;
  pool: readonly CustomerContractRecord[];
  columns: WorkbenchColumn<CustomerContractRecord>[];
  lead?: ReactNode;
  actions?: ReactNode;
  onSelect: (row: CustomerContractRecord) => void;
  onClose: () => void;
}) {
  return (
    <VersionDetailPanel<CustomerContractRecord>
      row={row}
      columns={detailColumnsOf(columns)}
      title={(record) => ({ objectId: record.objectId, version: record.version })}
      subtitle={(record) => `客户合同 · ${labelOf(contractStatusNotes, versionStanding(record))}`}
      technical={(record) => [
        { label: '合同标识', value: record.objectId },
        { label: '版本号', value: record.version },
        { label: '适用范围', value: record.scope },
        { label: '客户账户标识', value: record.customerAccountId ?? '' },
        { label: '接单规则包标识', value: rulePackageFactOf(record) },
        { label: '正文登记时间', value: record.declaredAt ?? '' },
      ]}
      lead={lead}
      status={versionStanding}
      history={(record) => versionHistoryOf([...pool], record)}
      currentVersion={(record) => record.version}
      onSelectVersion={(version) => {
        const next = pool.find((candidate) => candidate.objectId === row.objectId && candidate.scope === row.scope && candidate.version === version);
        if (next) onSelect(next);
      }}
      onOpenObjectPage={() => {
        window.location.hash = versionObjectHash('party-contracts', row.objectId, row.version);
      }}
      actions={() => actions}
      onClose={onClose}
    />
  );
}

/** 列表都长一个样：检索词与别的视图共用，点开的那一行由页面自己摆在右边。 */
export interface RegisterProps {
  /** 办完一件就加一：游标翻到的这一页自己重读。 */
  reloadKey: number;
  search: string;
  onSearch: (search: string) => void;
  /** 右边开着表单或详情：列表照列，收起次要的列。 */
  aside: boolean;
  selected: string | null;
  frame: (parts: WorkbenchHeadParts, filters?: ReactNode) => ReactNode;
  onOpen: (key: string | null) => void;
  onNew: () => void;
}

/** 合同册：一版一行，能筛状态、翻页、保存视图。 */
export function ContractRegister({ reloadKey, search, onSearch, aside, selected, frame, onOpen, onNew }: RegisterProps) {
  const mayWrite = useMayWriteRegistry();
  const [statusFilter, setStatusFilter] = useTabViewState<VersionStatusFilter>('ContractRegister.statusFilter', 'all');
  // 检索词停稳后与「在用 / 其余」一起下推，换条件回第一页；检索覆盖哪几格以读口为准。
  const conditions = versionListConditions(useSettledKeyword(search), statusFilter);
  const { answer, pagination, retry } = useCatalogueCursor('party', conditions, listCustomerContracts, 'listCustomerContracts');
  useRetryWhenChanged(reloadKey, retry);
  const columns = useContractColumns();
  const contracts = answer?.kind === 'outcome' ? answer.body.contracts : [];
  // 胶囊常摆：筛空了也要能点回「全部」。
  const filters = <VersionStatusChips value={statusFilter} onChange={setStatusFilter} />;
  return (
    <WorkbenchPageTemplate<CustomerContractRecord>
      title="客户合同"
      viewStateKey="party-contracts"
      head={(parts) => frame(parts, filters)}
      onRefresh={retry}
      refreshing={answer === null}
      search={{ value: search, onChange: onSearch, placeholder: '搜索合同、客户账户或规则包' }}
      extraFilters={filters}
      pagination={pagination}
      columns={columns}
      // 同一合同的各版排在一起、新版在上。
      rows={groupedByObject(contracts, contractFacts)}
      rowKey={contractRowKey}
      aside={aside}
      selectedKey={selected}
      onSelect={onOpen}
      renderDetail={() => null}
      noMatchText="这组条件下没有匹配的合同版本"
      onClearFilters={() => {
        onSearch('');
        setStatusFilter('all');
      }}
      viewState={catalogueViewState(answer, contracts.length, retry, {
        module: info,
        endpoint: 'GET /commercial-customer-contracts',
        emptyTitle: '还没有签订任何客户合同',
        emptyDescription: `客户下单时会按合同约定的产品和价格执行。${entryHint(mayWrite, '')}`,
        emptyAction: mayWrite ? { label: '签首份客户合同', onClick: onNew } : undefined,
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}
