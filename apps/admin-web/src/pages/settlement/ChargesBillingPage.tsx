import { useTabViewState } from '../../templates/workspace-view-state';
import { useState } from 'react';
import { Button, Tabs, TabsList, TabsTrigger, TabsContent } from '@idpxyz/ui-primitives';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { matchesSearch } from '../party/list-order';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { PageOnlySearch } from '../visibility/page-only';
import {
  listSettlementCharges,
  listSettlementParameters,
  registryConditions,
  type CustomerChargeRecord,
  type RegistryConditions,
  type SupplierExpectedCostRecord,
} from './api';
import { labelFor } from '../../vocabulary/status';
import { objectNouns } from '../../vocabulary/objects';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { pageEmptyNote } from './list-conditions';
import { RegistrationRefreshScope, MultiRegistrationPanel, useEntryHiddenHint } from '../../components/registration';
import { useRegisterRead } from '../use-register-read';
import { customerChargeEmptyDescription, customerChargeStallNote, customerChargeStallsOf, settlementStallsHash } from './charge-stalls';
import { chargeConfirmationOptionsOf, chargeDecisionTargetsWith } from './charge-confirmation-picker';
import { chargeDecisionTargets } from './decisions';
import { chargeDecisionPrefill } from './decision-forms';
import { problemNote } from './presentation';
import { AmountCell, TwoLine, technicalRows } from './ops-ui';
import { adjustmentText, feeItemLabel, parcelFromRef, pricedWeightLabel, pricedWeightText, sourceFactLabel, supersededByText, weightBasisText } from './ops-refs';
import { namedRef, usePartyNames, type PartyNames } from './party-names';
import { useRefdataNames } from '../use-refdata-names';
import { useFeeItemNames } from './use-fee-item-names';

// 费用与计费页（主责上下文 settlement-accounting：费用项目、费用明细与费用调整的版本与依据）。
// 页头与列只说运营的话；上下文名、用例号与各种引用都留在本文件的注释和每行的「技术详情」折叠里。
//
// 两本册已迁到 ADR-0144，各按游标翻页（模板的翻页条）。检索框下推成 `q`：客户费用册覆盖费用标识、费用项目码、评价、结算相对方
// 编码与来源事实、确认依据（包裹号在这两格里），预期成本册覆盖版本、发生项、费用项目码、协议、供应商与评价。客户名称在
// party-commercial、费用项目的中文名在用语词典，都不在读口的列里——按它们找留一个只筛本页的小框，字面写明。客户费用册另有
// stage 一维，页面今天没有阶段筛选条，不为此新加控件。条数只数这一页，字面写「本页」。
const info = moduleInfoById['charges-billing'];

// 两册各自成签而不合流成一张「费用明细」表：客户费用有阶段与确认依据、无价卡版本，供应商预期成本有版本链与纠错原因、
// 无阶段。合流要现编一个「收付方向」——客户费用册不存这一维，而 CONTEXT 明写确认费用必须固定收付方向且「不能通过
// 当前组织、当前客户属性或报表筛选临时推断」，由读面按行落在哪张表反推正是这条禁的东西。
//
// 确认时固定的七项（责任法人、结算相对方、收付方向、结算账户、合同或责任依据、主要计费范围、来源事实，ADR-0087 决定一）
// 未确认行整键不出现，那是「这一行还没确认」的正面形状；页面不为它们补默认值、不由别处推断。主列里只拿其中两项给人看
// （结算相对方转写成客户名、来源事实解析成包裹号），其余进技术详情。确认前这两列改读读口另给的两格：形成费用的计价请求
// 指名的包裹，与形成时已登好、确认时才固定的相对方——都是册上已有的事实，标「待确认」，不是页面猜的。

// —— 客户费用签 ——

/** 包裹号从来源事实或确认依据里认（两者都长成 <族>/<包裹号>/…）；都认不出就显费用来源的中文说法。 */
function parcelCell(row: CustomerChargeRecord) {
  const parcel = parcelFromRef(row.sourceFact) ?? parcelFromRef(row.confirmationBasis);
  if (parcel) return <span className="font-mono type-body leading-4 text-idpxyz-textBright">{parcel}</span>;
  const family = sourceFactLabel(row.sourceFact);
  if (family) return <span className="text-idpxyz-text">{family}</span>;
  if (row.parcels && row.parcels.length > 0) {
    return <span className="font-mono type-body leading-4 text-idpxyz-textBright">{row.parcels.join('、')}</span>;
  }
  // 未确认行上来源事实整键不出现：包裹在确认时才随来源事实固定到这一行，不是漏登。
  return (
    <span className="text-idpxyz-textMuted" title="来源事实在费用确认时固定到这一行">
      确认后关联
    </span>
  );
}

function customerCell(row: CustomerChargeRecord, names: PartyNames) {
  if (!row.counterparty && row.pendingCounterparty) {
    const ref = namedRef(names.party(row.pendingCounterparty), row.pendingCounterparty);
    return <TwoLine primary={ref.primary} secondary={`${ref.secondary ? `${ref.secondary} · ` : ''}确认时固定`} />;
  }
  if (!row.counterparty) {
    return (
      <span className="text-idpxyz-textMuted" title="结算相对方在费用确认时固定到这一行">
        确认后固定
      </span>
    );
  }
  const ref = namedRef(names.party(row.counterparty), row.counterparty);
  return <TwoLine primary={ref.primary} secondary={ref.secondary} />;
}

/** 要等签收、包裹却没签收就结束了的预估费用：指明去哪补。比例登没登这一页不知道，所以两步都说。 */
function undeliveredGapText(row: CustomerChargeRecord): string | undefined {
  if (row.stage !== 'ESTIMATED' || row.requiredBasisKind !== 'EFFECTIVE_DELIVERY_FINALIZED') return undefined;
  const ended = row.confirmationBases.find((basis) => undeliveredEndings.has(basis.basisKind));
  return ended
    ? `包裹没有签收，已按「${labelFor(ended.basisKind)}」结束：在结算参数「未签收收费比例」登了这个费用项目的比例之后，点「确认」`
    : undefined;
}

const undeliveredEndings = new Set(['RETURN_COMPLETED', 'SERVICE_TERMINATED', 'PARCEL_LOST', 'REGULATORY_DISPOSITION_EXECUTED']);

/** 技术详情里的行：标识、依据、评价、账户、合同、范围一类排查与对账才要的字。 */
function customerChargeTechnicalRows(row: CustomerChargeRecord) {
  return technicalRows([
    { label: '费用明细', value: row.charge },
    { label: '费用项目码', value: row.feeItem },
    { label: '计费记录', value: row.evaluation },
    { label: '来源事实', value: row.sourceFact },
    { label: '确认依据', value: row.confirmationBasis },
    { label: '要求依据', value: row.requiredBasisKind ? labelFor(row.requiredBasisKind) : '未配置确认条件' },
    { label: '还差什么', value: undeliveredGapText(row) },
    {
      label: '已到依据',
      value: row.confirmationBases
        .map((basis) => `${labelFor(basis.basisKind)} ${basis.basis}（${formatInstant(basis.recordedAt)}）`)
        .join('；'),
    },
    { label: '收付方向', value: row.chargeDirection ? labelFor(row.chargeDirection) : undefined },
    { label: '公司主体', value: row.responsibleEntity },
    { label: '结算账户', value: row.settlementAccount },
    { label: '合同依据', value: row.contractBasis },
    { label: '计费范围', value: row.primaryChargingScope },
    { label: '换算依据', value: row.conversionStep },
    { label: '形成时间', value: formatInstant(row.formedAt) },
    // 两格分开：计价重量是评价进位之后的那一个，来源是它用的实重与尺寸。合成一格只印实重，复测只改了尺寸的那一笔
    // 前后看着一样，金额却变了。
    { label: pricedWeightLabel, value: pricedWeightText(row) },
    { label: '重量与尺寸来源', value: weightBasisText(row, labelFor) },
    { label: '被替代为', value: supersededByText(row) },
    {
      label: '调整',
      value: row.adjustments.map((adjustment) => adjustmentText(adjustment, labelFor)).join('；'),
    },
  ]);
}

function customerChargeColumns(names: PartyNames, onConfirm?: (charge: string) => void): ListColumn<CustomerChargeRecord>[] {
  return [
    { id: 'parcel', header: objectNouns.parcelNumber, className: 'whitespace-nowrap', render: parcelCell },
    { id: 'customer', header: '客户', className: 'whitespace-nowrap', render: (row) => customerCell(row, names) },
    { id: 'fee-item', header: '费用项目', className: 'whitespace-nowrap', render: (row) => feeItemLabel(row.feeItem) },
    {
      id: 'amount',
      header: '金额',
      align: 'right',
      // 原币与结算币同格两行，不拆两栏：它们是从同一个评价采用来的一组，CONTEXT 要求整组重述不拆散。
      render: (row) => (
        <AmountCell
          originalAmount={row.originalAmount}
          originalCurrency={row.originalCurrency}
          settlementAmount={row.settlementAmount}
          settlementCurrency={row.settlementCurrency}
        />
      ),
    },
    {
      id: 'stage',
      header: '阶段',
      align: 'center',
      // 封闭三格，与库上一致；「调整」不是第四格——调整是追加的调整明细，各由唯一创建用例形成、另落自己的册。
      render: (row) => <StatusPill code={row.stage} />,
    },
    {
      id: 'confirmed-at',
      header: '确认时间',
      className: 'whitespace-nowrap font-mono type-body leading-4',
      // 与确认依据成对：未确认时整键不出现，不为它编造零时刻。
      render: (row) => (row.confirmedAt ? formatInstant(row.confirmedAt) : <span className="text-idpxyz-textMuted">未确认</span>),
    },
    {
      id: 'technical',
      header: '',
      className: 'align-top',
      render: (row) => <TechnicalDetails rows={customerChargeTechnicalRows(row)} className="max-w-md open:min-w-[18rem]" />,
    },
    // 待确认的行上直接给「确认」：开运营决定签的确认费用、带上这一笔。没有确认授予的人不摆（onConfirm 不给）。
    ...(onConfirm
      ? [
          {
            id: 'confirm',
            header: '',
            className: 'whitespace-nowrap text-right',
            render: (row: CustomerChargeRecord) =>
              row.stage !== 'CONFIRMED' && row.superseded !== true ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={(event) => {
                    event.stopPropagation();
                    onConfirm(row.charge);
                  }}
                >
                  确认
                </Button>
              ) : null,
          },
        ]
      : []),
  ];
}

const loadCustomerCharges = (conditions: RegistryConditions<'customer-charge'>, after: string | null) =>
  listSettlementCharges(conditions, after);

const loadSettlementParameters = () => listSettlementParameters();

/** 停着的计费那一条：费用册空着或有行都摆，说停了几笔、停在哪，指去结算参数的待处理。 */
function ChargeStallBanner({ note }: { note: string }) {
  return (
    <div
      role="status"
      className="mx-4 mt-3 flex flex-wrap items-start gap-x-4 gap-y-2 rounded border border-[color:var(--ds-status-warning-border)] bg-[color:var(--ds-status-warning-bg-subtle)] px-3 py-2.5"
    >
      <p className="min-w-0 flex-[1_1_240px] type-body text-idpxyz-text">{note}</p>
      <a
        href={settlementStallsHash}
        className="shrink-0 rounded border border-idpxyz-border bg-idpxyz-editor px-2.5 py-1 type-caption text-idpxyz-text hover:border-idpxyz-accent"
      >
        去结算参数 › 待处理
      </a>
    </div>
  );
}

function CustomerChargesTable({
  names,
  onChargePick,
  onConfirm,
}: {
  names: PartyNames;
  onChargePick: (charge: string) => void;
  onConfirm?: (charge: string) => void;
}) {
  // 费用项目按目录上的名称显示：名表读回时重绘。
  useFeeItemNames();
  const parameters = useRegisterRead('settlement', loadSettlementParameters).answer;
  const stalls = parameters?.kind === 'outcome' ? customerChargeStallsOf(parameters.body.rows) : [];
  const stallNote = customerChargeStallNote(stalls);
  const [search, setSearch] = useTabViewState('CustomerChargesTable.search', '');
  const [refine, setRefine] = useTabViewState('CustomerChargesTable.refine', '');
  const conditions = registryConditions('customer-charge', { q: useSettledKeyword(search) });
  const { answer, pagination, retry } = useCatalogueCursor('settlement', conditions, loadCustomerCharges, 'loadCustomerCharges');
  const charges = answer?.kind === 'outcome' ? answer.body.charges : [];
  const visibleCharges = charges.filter((row) => matchesSearch(refine, [names.party(row.counterparty ?? row.pendingCounterparty), feeItemLabel(row.feeItem)]));
  const confirmed = charges.filter((row) => row.stage === 'CONFIRMED').length;

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {stallNote ? <ChargeStallBanner note={stallNote} /> : null}
      <ListPageTemplate<CustomerChargeRecord>
        title="客户费用"
        description="每一票运单该向客户收的费用；确认后才会进对账单"
        search={{
          value: search,
          onChange: setSearch,
          placeholder: `搜${objectNouns.parcelNumber}、客户编码、费用项目码…`,
        }}
        filters={<PageOnlySearch value={refine} onChange={setRefine} subject="客户名称、费用项目名称" />}
        filterSummary={
          // 计数只在拿到业务答案后显示：未配置态与错误态下报「0 条」会与状态区「这不是登记册为空」直接矛盾。
          answer?.kind === 'outcome'
            ? `本页 ${charges.length} 笔 · 已确认 ${confirmed} 笔 · 待确认 ${charges.length - confirmed} 笔`
            : undefined
        }
        columns={customerChargeColumns(names, onConfirm)}
        rows={visibleCharges}
        // 行键循库主键（租户，费用）：一费用一行，册上没有版本列。
        rowKey={(row) => row.charge}
        onRowClick={(row) => onChargePick(row.charge)}
        emptyRowsNote={pageEmptyNote('费用', charges.length)}
        pagination={pagination}
        viewState={catalogueViewState(answer, charges.length, retry, {
          module: info,
          endpoint: 'GET /settlement-charges?registry=customer-charge',
          emptyTitle: '还没有客户费用',
          emptyDescription: customerChargeEmptyDescription(stalls),
          narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
        })}
      />
    </div>
  );
}

const pendingChargeConditions = registryConditions('customer-charge', { filters: { stage: ['ESTIMATED', 'PROVISIONAL'] }, pageSize: 200 });
const loadPendingCharges = () => listSettlementCharges(pendingChargeConditions);

// —— 供应商预期成本签 ——

// 本册不设阶段栏：整册属预估口径（CONTEXT「预期成本属预估口径，从不进对账单」），那是册级事实。补一个恒为「预估」的
// 阶段栏是把册级事实伪装成行级取值。版本现况（首版 / 纠错版）是行级的，才上列。

function supplierCostTechnicalRows(row: SupplierExpectedCostRecord) {
  return technicalRows([
    { label: '成本版本', value: row.version },
    { label: '费用项目码', value: row.feeItem },
    { label: '收费发生项', value: `${row.occurrence}（${row.occurrenceVersion}）` },
    { label: '价格表版本', value: row.purchaseRuleVersion },
    { label: '供应商协议', value: row.agreement },
    { label: '计费记录', value: row.evaluation },
    { label: '换算依据', value: row.conversionStep },
    { label: '前一版', value: row.priorVersion },
    { label: '纠错原因', value: row.correctionReason },
    { label: '登记时间', value: formatInstant(row.recordedAt) },
  ]);
}

const supplierExpectedCostColumns: ListColumn<SupplierExpectedCostRecord>[] = [
  {
    id: 'agreement',
    header: '供应商协议',
    // 本册不带供应商参与方编码，只带协议引用；协议号就是运营认供应商的字，原样作主字。
    render: (row) => <span className="font-mono type-body leading-4 text-idpxyz-textBright">{row.agreement}</span>,
  },
  { id: 'fee-item', header: '费用项目', className: 'whitespace-nowrap', render: (row) => feeItemLabel(row.feeItem) },
  {
    id: 'reason',
    header: '发生原因',
    // 报关费说得出是哪一个报关批次；运输的几种由技术详情里的发生项说。
    render: (row) =>
      row.occurrenceReason === 'CUSTOMS_CLEARANCE' && row.occurrenceScope ? (
        <div className="flex flex-col gap-0.5">
          <span>{labelFor(row.occurrenceReason)}</span>
          <span className="break-all font-mono type-caption text-idpxyz-textMuted">{row.occurrenceScope}</span>
        </div>
      ) : (
        labelFor(row.occurrenceReason)
      ),
  },
  {
    id: 'amount',
    header: '金额',
    align: 'right',
    render: (row) => (
      <AmountCell
        originalAmount={row.originalAmount}
        originalCurrency={row.originalCurrency}
        settlementAmount={row.settlementAmount}
        settlementCurrency={row.settlementCurrency}
      />
    ),
  },
  {
    id: 'version-state',
    header: '版本',
    align: 'center',
    // 前版与纠错原因成对缺席表示首版——计价纠错换版本、原版本保留，一份成本的历史因此是多行而不是一行被改写。
    render: (row) => (row.priorVersion ? <StatusPill code="CORRECTION" label="纠错版" /> : <StatusPill label="首版" tone="muted" />),
  },
  {
    id: 'occurred-at',
    header: '发生时间',
    className: 'whitespace-nowrap font-mono type-body leading-4',
    render: (row) => formatInstant(row.occurredAt),
  },
  {
    id: 'technical',
    header: '',
    className: 'align-top',
    render: (row) => <TechnicalDetails rows={supplierCostTechnicalRows(row)} className="max-w-md open:min-w-[18rem]" />,
  },
];

const loadSupplierExpectedCosts = (conditions: RegistryConditions<'supplier-expected-cost'>, after: string | null) =>
  listSettlementCharges(conditions, after);

function SupplierExpectedCostsTable() {
  // 费用项目按目录上的名称显示：名表读回时重绘。
  useFeeItemNames();
  const [search, setSearch] = useTabViewState('SupplierExpectedCostsTable.search', '');
  const [refine, setRefine] = useTabViewState('SupplierExpectedCostsTable.refine', '');
  const conditions = registryConditions('supplier-expected-cost', { q: useSettledKeyword(search) });
  const { answer, pagination, retry } = useCatalogueCursor('settlement', conditions, loadSupplierExpectedCosts, 'loadSupplierExpectedCosts');
  const costs = answer?.kind === 'outcome' ? answer.body.costs : [];
  const visibleCosts = costs.filter((row) => matchesSearch(refine, [feeItemLabel(row.feeItem)]));

  return (
    <ListPageTemplate<SupplierExpectedCostRecord>
      title="供应商预期成本"
      description="按供应商协议预估的运输与报关成本；只作预估，不进对账单，纠错时另起一版"
      search={{
        value: search,
        onChange: setSearch,
        placeholder: '搜供应商协议、费用项目码、发生项、版本…',
      }}
      filters={<PageOnlySearch value={refine} onChange={setRefine} subject="费用项目名称" />}
      filterSummary={answer?.kind === 'outcome' ? `本页 ${costs.length} 版预期成本` : undefined}
      columns={supplierExpectedCostColumns}
      rows={visibleCosts}
      // 行键即版本标识：一版一行，历史版本连同当前版一并在册。
      rowKey={(row) => row.version}
      emptyRowsNote={pageEmptyNote('成本', costs.length)}
      pagination={pagination}
      viewState={catalogueViewState(answer, costs.length, retry, {
        module: info,
        endpoint: 'GET /settlement-charges?registry=supplier-expected-cost',
        emptyTitle: '还没有供应商预期成本',
        emptyDescription: '运输交接登记、海关全部放行之后，系统会按供应商协议算出预期成本，这里随之出现。协议算不出来的，在「供应商账单与应付 › 人工登记的成本」登。',
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}

/**
 * 费用与计费。两册各自成签：客户费用（UC-SA-002 形成，经历预估、暂估与确认三段）与供应商预期成本（预估口径的版本册）。
 * 「运营决定」签接的是费用确认与调整登记两个口：调整仍只由它的唯一创建用例形成，页面只是把那个口接进来。
 */
export function ChargesBillingPage() {
  // 金额按币种目录的小数位写成主单位（formatMoney）：目录读回时整页重绘一次。
  useRefdataNames();
  // 参与方名称一问放在页级，两签共用，切签不重问。
  const names = usePartyNames();
  const [charge, setCharge] = useState<string | null>(null);
  const [pickNonce, setPickNonce] = useState(0);
  // 行上「确认」指名确认那一口；只点行不指名，运营决定签上人自己选的口不被换掉。
  const [decideTarget, setDecideTarget] = useState<string | undefined>(undefined);
  const [tab, setTab] = useTabViewState('ChargesBillingPage.tab', 'customer');
  const confirmationEndpoint = chargeDecisionTargets.find((target) => target.id === 'charge-confirmation')?.endpoint ?? '';
  const confirmHidden = useEntryHiddenHint(confirmationEndpoint, '确认费用');
  const pending = useRegisterRead('settlement', loadPendingCharges).answer;
  const confirmOptions = pending?.kind === 'outcome' ? chargeConfirmationOptionsOf(pending.body.charges, names.party) : null;
  return (
    <RegistrationRefreshScope>
      <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
        <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col overflow-hidden gap-0">
          <TabsList className="px-4 shrink-0">
            <TabsTrigger value="customer">客户费用</TabsTrigger>
            <TabsTrigger value="supplier">供应商预期成本</TabsTrigger>
            <TabsTrigger value="decisions">运营决定</TabsTrigger>
          </TabsList>
          <TabsContent value="customer" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
            <CustomerChargesTable
              names={names}
              onChargePick={(next) => {
                setCharge(next);
                setDecideTarget(undefined);
                setPickNonce((nonce) => nonce + 1);
              }}
              onConfirm={
                confirmHidden === null
                  ? (next) => {
                      setCharge(next);
                      setDecideTarget('charge-confirmation');
                      setPickNonce((nonce) => nonce + 1);
                      setTab('decisions');
                    }
                  : undefined
              }
            />
          </TabsContent>
          <TabsContent value="supplier" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
            <SupplierExpectedCostsTable />
          </TabsContent>
          {/* forceMount：回费用签点一笔再回来，选的口与填了一半的格都还在。 */}
          <TabsContent value="decisions" forceMount className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
            <MultiRegistrationPanel
              moduleId="charges-billing"
              targets={chargeDecisionTargetsWith(chargeDecisionTargets, confirmOptions, charge)}
              problemNote={problemNote}
              prefillByTarget={chargeDecisionPrefill(charge)}
              pickNonce={pickNonce}
              seedTargetId={decideTarget}
            />
          </TabsContent>
        </Tabs>
      </div>
    </RegistrationRefreshScope>
  );
}
