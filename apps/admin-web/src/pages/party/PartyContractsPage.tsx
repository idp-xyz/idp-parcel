import { newDeliveryHash } from './business-parties-address';
import { useTabViewState } from '../../templates/workspace-view-state';
import type { OperatorNames } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { registrantLabel } from './registrant';
import { useEffect, useMemo, useState } from 'react';
import { useAnswer, useRetryWhenChanged } from '../../query/answers';
import { partyAnswersDomain } from './party-writes';
import { commercialVersionReadbackEndpointNote, readCommercialVersion, readVersionOf } from './commercial-version-api';
import { VersionObjectPage } from './VersionObjectPage';
import { versionObjectHash, versionObjectOf, type VersionObjectAddress } from './version-object-address';
import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';
import { useRegisterList } from './register-list';
import { Button, ConfirmDialog, TabsList, TabsTrigger } from '@idpxyz/ui-primitives';
import { ListPageTemplate, WorkbenchPageTemplate, useAddressKeyword, type ListColumn, type WorkbenchColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { CustomerAccountRegistrationForm } from './CustomerAccountRegistrationForm';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { usePushedAddress } from '../../templates/use-pushed-address';
import { useTabReturn } from '../../templates/tab-return-context';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useCarriedAddress } from './use-carried-address';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { CustomerContractPublicationForm } from './CustomerContractPublicationForm';
import { nextRequest, newVersionFrom, type NewVersionRequest } from './new-version';
import { useReplaceDraftGuard } from './ReplaceDraftGuard';
import { hasUnsavedDraft, publicationGroup, registrationGroup } from './unsaved-guard';
import { contractKnownVersions } from './known-versions';
import { closableKeys, closureKeyOf, closureTargetOf, type ClosureTarget } from './version-closure';
import { VersionClosureDialog } from './VersionClosureDialog';
import { VersionDetailPanel } from './VersionDetailPanel';
import { RegisterView } from './RegisterView';
import {
  isPartyContractsRegisterView,
  partyContractsListOf,
  partyContractsStartOf,
  partyContractsViewHash,
  partyContractsViewOf,
  type PartyContractsRegisterView,
  type PartyContractsView,
} from './party-contracts-address';
import { ResolutionKeyForm } from './ResolutionKeyForm';
import { ResolutionKeysWorkbench } from './ResolutionKeysWorkbench';
import { currentResolutionKey } from './resolution-key-form';
import { contractVersionKey, controlPolicyTexts, declaredControls, rulePackageTexts } from './contract-candidates';
import { versionHistoryOf } from './version-history';
import { customerContractDraftFromRecord } from './customer-contract-form';
import { KeepAliveTabs, KeepAliveTabsContent } from './keep-alive-tabs';
import { VersionStatusChips } from './VersionStatusChips';
import {
  groupedByObject,
  versionListConditions,
  versionPoolOf,
  type VersionFacts,
  type VersionStatusFilter,
} from './version-groups';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { RefLink, useCommercialNameDirectory, useNameDirectory } from './RefLink';
import { emptyNameDirectory, type NameDirectory } from './ref-links';
import { loadCustomerAccountSuggestions } from './reference-inputs';
import { useLoaded } from './PublicationFormFields';
import { StatusPill } from '../../components/StatusPill';
import { DeliveryConditionsCell } from './DeliveryConditionsCell';
import { detailColumnsOf, sellPriceListColumn } from './contract-sell-price-columns';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import {
  commercialPolicyLoaders,
  listBusinessParties,
  listCustomerAccounts,
  listCustomerContracts,
  listResolutionKeys,
  type CustomerAccountRecord,
  type CustomerContractListResponseBody,
  type CustomerContractRecord,
  type PreAcceptanceControlRecord,
  type ResolutionKeyListResponseBody,
} from './api';
import type { ApiResult } from '../catalogue-api';
import { labelOf, partyNameUnknownNote, registrationTitles } from './presentation';
import { versionPeriodText, versionStanding } from './version-period';
import { SigningEvidenceSection } from './SigningEvidenceSection';
import { signingEvidenceColumnText } from './signing-evidence';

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
import { useMayWriteRegistry, useRegistryWriteGrant } from '../use-operator-grants';
import { entryHint } from '../operator-grants';

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['party-contracts'];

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

/**
 * 客户合同版本册：合同版本到期或被后续版本替代，不改变已经接受委托所保存的合同依据。
 * 目录是工作台，行详情在右栏（票 commercial-registers-edit-containers/02）；发布走「签订合同」登记视图，那一视图的载体到达
 * 发布那一步时由页面把 `publishedKey` 拨一格，本表随之重读——回到目录（含绑定列）立刻可见。
 */
/** 目录表与详情共用的列：合同列之后插客户列（账户标识旁的客户名称取账户册的第一页，读不到就没有名称）。 */
function useContractColumns(): WorkbenchColumn<CustomerContractRecord>[] {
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
function CustomerContractObjectPage({ objectId, version }: VersionObjectAddress) {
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

function CustomerContractsWorkbench({
  publishedKey,
  onStartNewVersion,
  onOpenView,
}: {
  publishedKey: number;
  /** 右栏头部的「签新版本」：把这一版带去登记视图预填（票 party-commercial-uiux/14）。 */
  onStartNewVersion: (record: CustomerContractRecord) => void;
  onOpenView: (view: PartyContractsView) => void;
}) {
  // 检索词在地址里（`?q=`）：别处的引用链接带着它过来，筛到那一条。与客户账户签共用同一个检索词——它们在一页上。
  const [statusFilter, setStatusFilter] = useTabViewState<VersionStatusFilter>('CustomerContractsWorkbench.statusFilter', 'all');
  const [search, setSearch] = useAddressKeyword();
  // 没有登记册配置写授予的操作者不摆发新版本与收尾（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const mayWrite = useMayWriteRegistry();
  // 读口已迁到 ADR-0144（票 catalogue-read-pagination-rollout/11）：检索词停稳后下推，「在用 / 其余」下推成 status 维，按合同号
  // 翻页（version-groups.ts）；换条件回第一页。检索覆盖哪几格以读口为准。
  const conditions = versionListConditions(useSettledKeyword(search), statusFilter);
  const narrowed = catalogueConditionsNarrow(conditions);
  const { answer, pagination, retry } = useCatalogueCursor('party', conditions, listCustomerContracts, 'listCustomerContracts');
  // 这一页可能带着条件、也只是一页，缺同一合同被筛掉或落在页外的版本：右栏的历史与「收尾…」再并进不带条件的那一页（取数层
  // 缓存，发布表单与收尾对话框读的是同一份）。写口答到后那一页随参与方整域作废自己重取，游标这一页由写后的 retry 重取。
  const unfiltered = useRegisterList(listCustomerContracts);
  useRetryWhenChanged(publishedKey, retry);
  const contractColumns = useContractColumns();
  // 右栏里的「收尾…」：记下是哪一版，对话框据此重读册面（票 party-commercial-uiux/16）。
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  // 右栏里的那一行：行键，与详情抽屉时代同一个键（票 party-commercial-uiux/21）。
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('CustomerContractsWorkbench.selectedKey', null);

  const contracts = answer?.kind === 'outcome' ? answer.body.contracts : [];
  const unfilteredBody = unfiltered.answer?.kind === 'outcome' ? unfiltered.answer.body : null;
  const keyOf = (row: CustomerContractRecord) => `${row.objectId}@${row.version}`;
  // 同一合同的各版排在一起、新版在上；「在用」只看服务端答的状态（票 party-commercial-uiux/08）。
  const visibleContracts = groupedByObject(contracts, contractFacts);
  const pool = versionPoolOf(contracts, unfilteredBody?.contracts ?? [], keyOf);
  const closable = closableKeys([
    ...(answer?.kind === 'outcome' ? contractKnownVersions(answer.body) : []),
    ...(unfilteredBody ? contractKnownVersions(unfilteredBody) : []),
  ]);

  return (
    <>
      <WorkbenchPageTemplate<CustomerContractRecord>
        title="客户合同"
        viewStateKey="party-contracts"
        subtitle="每份客户合同签了什么、什么时候生效：客户、接单规则、财务控制约定与交付条件；要改条款就签新版本"
        onRefresh={retry}
        refreshing={answer === null}
        primaryAction={
          mayWrite ? (
            <Button variant="default" className={primaryActionClass} onClick={() => onOpenView('publish-contract')}>
              签订合同
            </Button>
          ) : undefined
        }
        search={{ value: search, onChange: setSearch, placeholder: '搜索合同、客户账户或规则包' }}
        // 胶囊常摆：筛空了也要能点回「全部」。
        extraFilters={<VersionStatusChips value={statusFilter} onChange={setStatusFilter} />}
        pagination={pagination}
        columns={contractColumns}
        rows={visibleContracts}
        rowKey={keyOf}
        selectedKey={selectedKey}
        onSelect={setSelectedKey}
        noMatchText="这组条件下没有匹配的合同版本"
        onClearFilters={() => {
          setSearch('');
          setStatusFilter('all');
        }}
        renderDetail={(key) => {
          const row = pool.find((candidate) => keyOf(candidate) === key);
          return row ? (
            <VersionDetailPanel<CustomerContractRecord>
              row={row}
              columns={detailColumnsOf(contractColumns)}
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
              status={versionStanding}
              history={(record) => versionHistoryOf(pool, record)}
              currentVersion={(record) => record.version}
              onSelectVersion={(version) => {
                const next = pool.find(
                  (candidate) => candidate.objectId === row.objectId && candidate.scope === row.scope && candidate.version === version,
                );
                if (next) setSelectedKey(keyOf(next));
              }}
              readOnly={!mayWrite}
              onOpenObjectPage={() => {
                window.location.hash = versionObjectHash('party-contracts', row.objectId, row.version);
              }}
              actions={(record) => (
                <>
                  <Button variant="outline" size="sm" className="type-body" onClick={() => onStartNewVersion(record)}>
                    签新版本
                  </Button>
                  {closable.has(closureKeyOf(record)) ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="type-body"
                      onClick={() => setClosing(closureTargetOf('CUSTOMER_CONTRACT', '客户合同', record))}
                    >
                      收尾…
                    </Button>
                  ) : null}
                </>
              )}
              onClose={() => setSelectedKey(null)}
            />
          ) : null;
        }}
        viewState={catalogueViewState(answer, contracts.length, retry, {
          module: info,
          endpoint: 'GET /commercial-customer-contracts',
          emptyTitle: '还没有签订任何客户合同',
          emptyDescription: `客户下单时会按合同约定的产品和价格执行。${entryHint(mayWrite, '')}`,
          emptyAction: mayWrite ? { label: '签订首份客户合同', onClick: () => onOpenView('publish-contract') } : undefined,
          narrowed: narrowed || pastFirstPage(pagination),
        })}
      />
      <VersionClosureDialog target={closing} onClose={() => setClosing(null)} onClosed={retry} />
    </>
  );
}

// 客户账户册的列，与法人册同形：账户钉在一个客户参与方身份上，名称从参与方册转写；
// 停用两件（时点 + 依据）与状态同格——停用签的快照每项必填 basis，读面若只显时点，
// 写进去的依据就无处可见，停用签也就不能按「写签跟着读签走」落在这一页。
/**
 * 「签约公司」一格：取这个账户在用的那一版接单依据上的公司主体——哪家公司接这个账户的委托，登记在那里，账户册自己没有。那一册没读到
 * 与账户没登是两回事，分开说。
 */
function ContractingEntity({
  accountId,
  keys,
  directory,
}: {
  accountId: string;
  keys: ApiResult<ResolutionKeyListResponseBody> | null;
  directory: NameDirectory;
}) {
  if (keys === null) return <span className="text-idpxyz-textMuted">…</span>;
  if (keys.kind !== 'outcome') return <span className="text-idpxyz-textMuted">接单依据读不到</span>;
  const record = keys.body.keys.find((candidate) => candidate.customerAccountId === accountId);
  const current = record ? currentResolutionKey(record) : null;
  if (current === null) return <span className="text-idpxyz-textMuted">还没登接单依据，接不了单</span>;
  return <RefLink kind="legal-entity" id={current.legalEntity} directory={directory} />;
}

/** 客户账户表的列；登记时间下面一行是登记这一笔的人。姓名表、接单依据与名称由表所在的组件读了传进来。 */
const accountColumnsOf = (
  operatorNames: OperatorNames,
  keys: ApiResult<ResolutionKeyListResponseBody> | null,
  directory: NameDirectory = emptyNameDirectory,
): ListColumn<CustomerAccountRecord>[] => [
  {
    id: 'customer-party',
    header: '客户',
    // 名称在参与方册上（账户不抄第二份）；customerPartyNameKnown 为假是写入门失败才会
    // 出现的悬空引用，如实标出让人去查写侧，不补占位文本冒充名称。
    render: (row) => (
      <div className="min-w-36">
        {row.customerPartyNameKnown ? (
          <p className="font-medium text-idpxyz-text">{row.customerPartyName}</p>
        ) : (
          <p className="type-body leading-4 text-idpxyz-textMuted">{partyNameUnknownNote}</p>
        )}
        <p className="mt-0.5 font-mono type-body leading-4 text-idpxyz-textMuted">{row.customerPartyId}</p>
      </div>
    ),
  },
  {
    id: 'account',
    header: '账户编码',
    className: 'font-mono type-body leading-4',
    render: (row) => row.accountId,
  },
  {
    id: 'contracting-entity',
    header: '签约公司',
    render: (row) => <ContractingEntity accountId={row.accountId} keys={keys} directory={directory} />,
  },
  {
    id: 'status',
    header: '状态',
    align: 'center',
    render: (row) => (
      <div>
        <p>
          <StatusPill code={row.status} />
        </p>
        {row.deactivatedAt ? (
          <p className="mt-0.5 font-mono type-body leading-4 text-idpxyz-textMuted">
            自 {formatInstant(row.deactivatedAt)}
          </p>
        ) : null}
        {row.deactivationBasis ? (
          <p className="mt-0.5 font-mono type-body leading-4 text-idpxyz-textMuted">{row.deactivationBasis}</p>
        ) : null}
      </div>
    ),
  },
  {
    id: 'effective-from',
    header: '生效时间',
    className: 'min-w-44 font-mono type-body leading-4',
    render: (row) => formatInstant(row.effectiveFrom),
  },
  {
    id: 'registered-at',
    header: '登记时间',
    className: 'min-w-44 type-body leading-4',
    render: (row) => (
      <div>
        <p className="font-mono">{formatInstant(row.registeredAt)}</p>
        <p className="mt-0.5 text-idpxyz-textMuted" title={row.registeredBy}>
          登记人 {registrantLabel(row.registeredBy, operatorNames)}
        </p>
      </div>
    ),
  },
];

/**
 * 货主客户账户册（票 admin-write-faces/04）。行对象是账户的最新登记修订：账户是运营集团
 * 租户内面向一个货主客户建立的业务隔离与商业关系边界（ADR-0003 三级边界的第三级），必须
 * 显式关联其客户参与方，名称从参与方册转写；登记按修订版本化不可覆盖，停用形成新修订。
 *
 * 落在本页而不是业务参与方页：那页的所有权语言是「角色中立的业务参与方身份」，而账户
 * 引用一个身份、定义里就带着角色（货主客户）——与责任法人落自己的页同一条理由。本页的
 * 所有权语言原句第一项就是「客户账户」，合同的相对方也正是它。
 *
 * 读口已迁到 ADR-0144（票 catalogue-read-pagination/02、05）：检索词沿地址上的 `?q=` 停稳后下推，翻页走游标，换检索词回第一页；
 * 次序是读口的缺省序，本签不另排。不在答回来的那一页上再筛——截断之后再筛，答出的「没有」可能是假的。检索覆盖哪几格以读口为准。
 */
function CustomerAccountsTable({ onOpenView }: { onOpenView: (view: PartyContractsView) => void }) {
  const operatorNames = useOperatorNames();
  const keys = useRegisterList(listResolutionKeys).answer;
  const directory = useNameDirectory();
  const mayWrite = useMayWriteRegistry();
  const accountColumns = useMemo(() => {
    const columns = accountColumnsOf(operatorNames, keys, directory);
    if (mayWrite)
      columns.push({
        id: 'delivery',
        header: '代送授权',
        render: (row) =>
          row.status === 'EFFECTIVE' ? (
            <a className="text-idpxyz-accent hover:underline" href={newDeliveryHash(row.accountId)}>
              登记代送授权
            </a>
          ) : (
            '—'
          ),
      });
    return columns;
  }, [operatorNames, keys, directory, mayWrite]);
  const [search, setSearch] = useAddressKeyword();
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor('party', conditions, listCustomerAccounts, 'listCustomerAccounts');
  const accounts = answer?.kind === 'outcome' ? answer.body.accounts : [];

  return (
    <ListPageTemplate<CustomerAccountRecord>
      title="客户账户"
      description="每个客户账户属于哪家客户、和我们哪家公司签约、什么时候生效；运单、合同与对账都挂在账户上"
      search={{
        value: search,
        onChange: setSearch,
        placeholder: '搜索客户或账户编码',
      }}
      filterSummary={answer?.kind === 'outcome' ? `本页 ${accounts.length} 个客户账户` : undefined}
      headerActions={
        mayWrite ? (
          <Button variant="default" className={primaryActionClass} onClick={() => onOpenView('register')}>
            新增客户账户
          </Button>
        ) : undefined
      }
      columns={accountColumns}
      rows={accounts}
      rowKey={(row) => row.accountId}
      emptyRowsNote="当前检索条件下没有匹配的客户账户"
      pagination={pagination}
      viewState={catalogueViewState(answer, accounts.length, retry, {
        module: info,
        endpoint: 'GET /commercial-customer-accounts',
        emptyTitle: '还没有登记任何客户账户',
        emptyDescription: `客户下单、对账前，需要先登记客户账户。${entryHint(mayWrite, '')}`,
        emptyAction: mayWrite ? { label: '登记首个客户账户', onClick: () => onOpenView('register') } : undefined,
        narrowed: catalogueConditionsNarrow(conditions),
      })}
    />
  );
}

/** 发新版本的起点：上一版的合同行，连同它的合同级财务控制声明；那一条没读到时不带。 */
interface ContractRevision {
  record: CustomerContractRecord;
  control?: PreAcceptanceControlRecord;
}

const viewTitles: Record<PartyContractsRegisterView, { title: string; subtitle: string }> = {
  'publish-contract': { title: '签订合同', subtitle: '客户、接单规则、财务控制、销售价格与交付条件；填好 → 预览 → 存为待批准 → 批准 → 发布' },
  register: { title: registrationTitles['customer-account'], subtitle: '客户在我们这里下单、结算用的账号；客户名称取自往来单位' },
  'register-key': { title: '登记接单依据', subtitle: '接这个客户账户的委托时，按哪家公司主体、哪个范围、哪几种依据去找合同和规则' },
};

/**
 * 客户与合同（party-commercial）：合同版本册、货主客户账户册与接单依据三本列表分签，外加「签订合同」「新增客户账户」「登记接单依据」
 * 三个登记视图。
 *
 * 两册同页分签而不并表：合同是商业版本（草稿→发布→退役），账户是参与方身份（登记→生效→停用），两套状态代数并进一张表，
 * 同一个「已生效」会在两种含义间相互冒充。
 *
 * 容器照 commercial-registers-edit-containers 的决定：合同行详情在工作台右栏（VersionDetailPanel），两张表单是由地址决定的整页
 * 登记视图（RegisterView，`?tab=publish-contract` / `?tab=register`），不再是列表旁边的签；收尾在对话框。两本列表之间换签只替换
 * 地址；进登记视图压一条历史，出来后退或替换（与往来单位、服务产品页同一套）；有没提交的发布草稿时「返回列表」先问一句。
 *
 * 合同版本的运营主路径是「签订合同」（票 admin-write-faces/10：逐字段表单 → 预览摘要 → 存为待批准 → 批准 → 发布，ADR-0126）；
 * 受控 JSON 镜像口留作高级口（票 03）。停用不摆这里——它是一个命令带三种身份，读得最全的往来单位页收下它；本页身份状态格把
 * 停用两件都渲染出来，只是为了让走那一处停掉的账户在这里看得见结果。
 *
 * 墙降之前登记与发布四口必然答 403「接入渠道未配置」，那是诚实答案；墙降当天在装配点换真 Intake 即点亮，本页一行不用改。
 */
export function PartyContractsPage() {
  const grant = useRegistryWriteGrant();
  const mayWrite = grant.mayWrite;
  // 发布视图的载体到达「发布」那一步时拨一格，合同表随之重读（含绑定列）。
  const [publishedKey, setPublishedKey] = useState(0);
  // 地址是位置的唯一权威：视图从 hash 判（party-contracts-address.ts），只读本标签名下的地址变化。
  const carried = useCarriedAddress(
    (next) => partyContractsStartOf(next) !== null,
    () => unsaved(),
  );
  const { hash, setHash } = carried;
  // 对象地址先认（票 commercial-version-object-pages/02）。
  const object = versionObjectOf(hash, 'party-contracts');
  const requested = partyContractsViewOf(hash);
  // 答案到达之前入口照摆，到达后才知道没有登记写授予：停在登记视图上的话落回对应的列表，不留一块空白。
  const view: PartyContractsView = !mayWrite && isPartyContractsRegisterView(requested) ? partyContractsListOf(requested) : requested;
  // 从往来单位带着一户客户账户过来办的：办完、不办了都回那边去。
  const start = mayWrite ? partyContractsStartOf(hash) : null;
  const tabReturn = useTabReturn();
  const { addToast } = useToast();
  // 查看者拿着登记视图的地址进来：授予已答出、明确没有写授予时把键清掉（替换地址）。加载期不动。
  useEffect(() => {
    if (isPartyContractsRegisterView(requested) && grant.settled && !grant.mayWrite) {
      const next = partyContractsViewHash(window.location.hash, partyContractsListOf(requested));
      window.location.replace(next);
      setHash(next);
    }
  }, [requested, grant.settled, grant.mayWrite]);
  const replaceView = (next: PartyContractsView) => {
    const target = partyContractsViewHash(window.location.hash, next);
    window.history.replaceState(window.history.state, '', target);
    setHash(target);
  };
  // 从列表压进登记视图的用后退回列表；刷新、深链、或压完之后地址被别处动过的（切过标签）用替换——判法在 usePushedAddress。
  const pushed = usePushedAddress();
  const openView = (next: PartyContractsView) => pushed.push(partyContractsViewHash(window.location.hash, next));
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const leaveView = () => {
    setConfirmingLeave(false);
    if (start) {
      // 这张标签自己先退回列表，下回点开它不再是这张表。
      replaceView(partyContractsListOf(view));
      tabReturn.returnTo('business-parties');
      return;
    }
    if (pushed.back()) return;
    replaceView(partyContractsListOf(view));
  };
  // 「新增客户账户」视图的表单要账户册（修订号建议）与往来单位册（所属客户的候选）：经取数层读，与各页同一份缓存。
  const accountsList = useRegisterList(listCustomerAccounts);
  const partiesList = useRegisterList(listBusinessParties);
  const knownAccounts = accountsList.answer?.kind === 'outcome' ? accountsList.answer.body.accounts : null;
  const partiesAnswer = partiesList.answer;
  const retryAccounts = accountsList.retry;
  const retryKeys = useRegisterList(listResolutionKeys).retry;
  const [keyFormUnsaved, setKeyFormUnsaved] = useState(false);
  // 从「接单依据」列表某一户的「修改」进登记视图时记下是哪一户；从页头的按钮进来是空的。
  const [keyAccount, setKeyAccount] = useState<string | undefined>(undefined);
  // 登记视图里的发布表单有没提交的输入时先问一句（票 party-commercial-uiux/17 的登记簿）。
  // 「新增客户账户」视图如今是结构化表单，它也登记进簿（useRegistrationForm 自带），一并问。
  const unsaved = () =>
    (view === 'publish-contract' && hasUnsavedDraft(publicationGroup('CUSTOMER_CONTRACT'))) ||
    (view === 'register' && hasUnsavedDraft(registrationGroup('customer-account'))) ||
    (view === 'register-key' && keyFormUnsaved);
  const requestLeave = () => (unsaved() ? setConfirmingLeave(true) : leaveView());

  // 右栏「签新版本」：记下是哪一版，进登记视图；发布表单据此预填并重建（票 party-commercial-uiux/14）。合同级「接单前要不要做
  // 财务控制」不在合同行上，另从那一册里找这一版的声明，发起的那一刻就定下来，不随那一册后到而改预填。
  const controlsAnswer = useLoaded(commercialPolicyLoaders.PRE_ACCEPTANCE_CONTROL);
  const [request, setRequest] = useState<NewVersionRequest<ContractRevision> | null>(null);
  const beginNewVersion = (record: CustomerContractRecord) => {
    const declared = declaredControls(controlsAnswer?.kind === 'outcome' ? controlsAnswer.body : undefined);
    const control = declared.get(contractVersionKey(record.objectId, record.version));
    setRequest((previous) => nextRequest(previous, { record, control }));
    if (view !== 'publish-contract') openView('publish-contract');
  };
  // 登记视图里已填未发布的草稿要被换掉时先问一句（票 party-commercial-uiux/17）。
  const replaceGuard = useReplaceDraftGuard<CustomerContractRecord>(
    () => publicationGroup('CUSTOMER_CONTRACT'),
    beginNewVersion,
    '签订合同',
  );

  if (object) return <CustomerContractObjectPage key={`${object.objectId}@${object.version}`} {...object} />;

  if (isPartyContractsRegisterView(view)) {
    const heading = viewTitles[view];
    return (
      <RegisterView title={heading.title} subtitle={heading.subtitle} onBack={requestLeave} backLabel={start ? '返回往来单位' : undefined}>
        {carried.dialog}
        {view === 'publish-contract' ? (
          <CustomerContractPublicationForm
            // 同一版再发起一次、或换一版、换一户，表单整个重建，不留上一次的预览与草稿。
            key={start ? 'account:' + start.account : (request?.token ?? 0)}
            onPublished={() => setPublishedKey((value) => value + 1)}
            account={start?.account}
            start={
              request && !start
                ? {
                    draft: customerContractDraftFromRecord(request.source.record, request.source.control),
                    from: newVersionFrom('客户合同', request.source.record.objectId, request.source.record.version),
                    caution: request.source.control ? undefined : '没有读到上一版的「接单前要不要做财务控制」，请重新选。',
                  }
                : undefined
            }
          />
        ) : view === 'register-key' ? (
          <ResolutionKeyForm
            key={start ? start.account + '|' + start.company : 'own'}
            accountId={start?.account ?? keyAccount}
            companyId={start?.company}
            onRegistered={() => {
              retryKeys();
              if (!start) return;
              addToast({ type: 'success', title: '接单依据已登记', message: `客户账户 ${start.account}` });
              leaveView();
            }}
            onUnsavedChange={setKeyFormUnsaved}
          />
        ) : (
          <CustomerAccountRegistrationForm
            knownAccounts={knownAccounts}
            parties={partiesAnswer}
            onRegistered={retryAccounts}
          />
        )}
        <ConfirmDialog
          renderFooter={confirmDialogFooter}
          open={confirmingLeave}
          tone="warning"
          title="离开这一页？"
          message="有内容还没有保存，离开后填写的内容不会保留。"
          confirmLabel="离开"
          cancelLabel="继续填写"
          onConfirm={leaveView}
          onCancel={() => setConfirmingLeave(false)}
        />
      </RegisterView>
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
      {replaceGuard.dialog}
      {/* 两本列表分签：换签只替换地址（不压历史）；访问过的签保活，切回来筛选与右栏还在。 */}
      <KeepAliveTabs value={view} onValueChange={(next) => replaceView(next as PartyContractsView)} className="flex-1 flex flex-col overflow-hidden gap-0">
        <TabsList className="px-4 shrink-0">
          <TabsTrigger value="contracts">客户合同</TabsTrigger>
          <TabsTrigger value="accounts">客户账户</TabsTrigger>
          <TabsTrigger value="keys">接单依据</TabsTrigger>
        </TabsList>
        <KeepAliveTabsContent value="contracts" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <CustomerContractsWorkbench publishedKey={publishedKey} onStartNewVersion={replaceGuard.start} onOpenView={openView} />
        </KeepAliveTabsContent>
        <KeepAliveTabsContent value="accounts" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <CustomerAccountsTable onOpenView={openView} />
        </KeepAliveTabsContent>
        <KeepAliveTabsContent value="keys" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <ResolutionKeysWorkbench
            onRegister={(accountId) => {
              setKeyAccount(accountId);
              openView('register-key');
            }}
          />
        </KeepAliveTabsContent>
      </KeepAliveTabs>
    </div>
  );
}
