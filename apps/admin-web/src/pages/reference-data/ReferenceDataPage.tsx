import { useEffect, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button, Tabs, TabsContent, TabsList, TabsTrigger } from '@idpxyz/ui-primitives';
import { WorkbenchPageTemplate, type WorkbenchChip, type WorkbenchColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { TechnicalDetails, type TechnicalRow } from '../../components/TechnicalDetails';
import {
  BulkEnablementDialog,
  EnablementDialog,
  EnablementStandingChips,
  enablementAudit,
  enablementColumns,
  useEnablement,
  useMayConfigureEnablement,
} from './EnablementControls';
import {
  actionLabel,
  bulkTargets,
  enablementScopeNote,
  filterByEnablementStanding,
  rowsInEnablementScope,
  standingOf,
  type EnablementAction,
  type EnablementStandingChoice,
} from './enablement';
import { enabledCodesOf } from './enabled-codes';
import { callingCodeText, postalRuleText, subdivisionKindLabel } from './country-rules';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { RegistrationNumberTypesTab } from './RegistrationNumberTypesTab';
import { useCatalogue } from './use-catalogue';
import { convertQuantity, quantityProblem } from './unit-convert';
import {
  listCountries,
  listCountryGroups,
  listCurrencies,
  listSubdivisions,
  listUnits,
  type ApiResult,
  type CountryGroupListResponseBody,
  type CountryListResponseBody,
  type CountryRecord,
  type SubdivisionListResponseBody,
  type CurrencyListResponseBody,
  type CurrencyRecord,
  type UnitListResponseBody,
  type UnitRecord,
} from './api';
import {
  amountExample,
  countByCountryGroup,
  countByCurrencyScope,
  countByMinorUnitScale,
  countByRegion,
  countByUnitCategory,
  countSummary,
  currencyUsageText,
  filterCountries,
  filterCurrencies,
  filterUnits,
  isWithdrawnCurrency,
  minorUnitScaleText,
  noMatchNote,
  referenceViewState,
  regionLabel,
  shortUnitName,
  unitCategoryLabel,
  unitConversionText,
  withdrawnOnText,
  type CurrencyScope,
  type FilterCount,
} from './rows';

// 主责与出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['reference-data'];

// 基础数据：国家 / 地区、币种、计量单位三本产品内置目录的只读查阅（ADR-0335 决定七）。三签各接一个读口，整表取回、前端检索。
// 国家 / 地区另带着跟它做业务要用的几样：另两种代码、电话区号、邮编怎么写、省州目录（点开一行才取）、所在的国家组与法定货币。
// 币种另带数字代码与使用它的国家和地区；ISO 撤销了的币种照旧列着（已有的金额要查它的名称与小数位），标「已撤销」、不能启用。
// 目录本身没有写入口——随产品发布，租户与操作者都改不了；要的码不在里面是发版的事，不是登记的事。国家和币种两签另有一列
// “启用状态”与“启用 / 停用”动作：那是本公司自己的登记（ADR-0345），登记的码只能从目录里选，登记不改目录也不拦任何业务。

function filterChips(counts: readonly FilterCount[], total: number, active: string, select: (value: string) => void): WorkbenchChip[] {
  return [
    { id: 'ALL', label: '全部', count: total, active: active === 'ALL', onClick: () => select('ALL') },
    ...counts.map((entry) => ({
      id: entry.value,
      label: entry.label,
      count: entry.count,
      active: active === entry.value,
      onClick: () => select(active === entry.value ? 'ALL' : entry.value),
    })),
  ];
}

const codeCell = (code: string) => <span className="truncate font-mono font-medium text-[color:var(--ds-text-link-hover)]">{code}</span>;

/** 详情栏：头部码加名称，几格事实，底部技术详情。目录没有可编辑的东西，所以只有关闭钮。 */
function DetailPanel({
  code,
  name,
  facts,
  note,
  extra,
  technical,
  onClose,
}: {
  code: string;
  name: string;
  facts: readonly { label: string; value: ReactNode }[];
  note?: string;
  /** 事实格与说明之间的一段，这一行自己的附册（国家的省州）。 */
  extra?: ReactNode;
  technical: readonly TechnicalRow[];
  onClose: () => void;
}) {
  return (
    <div className="flex h-full w-full flex-col bg-idpxyz-bg" aria-label={`${name} ${code}`}>
      <div className="flex items-start justify-between gap-3 border-b border-idpxyz-border px-5 pb-3 pt-4">
        <div className="min-w-0">
          <h2 className="truncate type-title font-semibold text-idpxyz-textBright" title={name}>
            {name}
          </h2>
          <p className="mt-0.5 font-mono type-body text-idpxyz-breadcrumb">{code}</p>
        </div>
        <Button className="shrink-0 text-idpxyz-breadcrumb" variant="ghost" size="icon" onClick={onClose} aria-label="关闭详情" title="关闭（Esc）">
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <dl className="grid grid-cols-2 gap-2.5">
          {facts.map((fact) => (
            <div key={fact.label} className="min-w-0 rounded-md border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2">
              <dt className="type-body text-idpxyz-breadcrumb">{fact.label}</dt>
              <dd className="mt-0.5 break-words type-body font-semibold leading-snug text-idpxyz-textBright">{fact.value}</dd>
            </div>
          ))}
        </dl>
        {extra}
        {note ? <p className="mt-3 type-body leading-5 text-idpxyz-breadcrumb">{note}</p> : null}
        <TechnicalDetails className="mt-4" rows={technical} />
      </div>
    </div>
  );
}

// —— 国家 / 地区 ——

const countryColumns: WorkbenchColumn<CountryRecord>[] = [
  { key: 'code', header: '代码', width: '88px', render: (row) => codeCell(row.code) },
  { key: 'name-zh', header: '中文名', render: (row) => <span className="text-idpxyz-textBright">{row.nameZh}</span> },
  { key: 'name-en', header: '英文名', hideWhenDetailOpen: true, render: (row) => <span className="text-idpxyz-text">{row.nameEn}</span> },
  { key: 'region', header: '区域', hideWhenDetailOpen: true, render: (row) => <span className="text-idpxyz-breadcrumb">{regionLabel(row.region)}</span> },
  {
    key: 'calling-code',
    header: '电话区号',
    width: '88px',
    hideWhenDetailOpen: true,
    minListWidth: 960,
    render: (row) => <span className="font-mono text-idpxyz-text">{callingCodeText(row.callingCode)}</span>,
  },
  {
    key: 'postal',
    header: '邮编示例',
    width: '128px',
    hideWhenDetailOpen: true,
    minListWidth: 1080,
    render: (row) =>
      row.postal.used ? (
        <span className="font-mono text-idpxyz-text">{row.postal.examples?.[0] ?? ''}</span>
      ) : (
        <span className="text-idpxyz-breadcrumb">不写邮编</span>
      ),
  },
];

/** 主筛选之外另一维的胶囊（国家的国家组、币种的「谁在用」），跟启用状态分开；再点已按下的那一格回到全部。 */
function DimensionChips({
  label,
  groups,
  active,
  onChange,
}: {
  label: string;
  groups: readonly { value: string; label: string; count: number }[];
  active: string;
  onChange: (next: string) => void;
}) {
  if (groups.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1 border-l border-idpxyz-border pl-3" role="group" aria-label={label}>
      {groups.map((entry) => {
        const pressed = active === entry.value;
        return (
          <button
            key={entry.value}
            type="button"
            aria-pressed={pressed}
            onClick={() => onChange(pressed ? 'ALL' : entry.value)}
            className={`rounded px-2 py-1 type-body transition-colors ${
              pressed ? 'bg-idpxyz-accent text-white' : 'text-idpxyz-breadcrumb hover:bg-idpxyz-hover hover:text-idpxyz-text'
            }`}
          >
            {entry.label}
            <span className="opacity-70"> {entry.count}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 详情里的省州：点开这一行才取，一国一份。每行是地址上的写法（面单认的那一个）、名称与 ISO 码。
 * 目录没收这个国家 / 地区的省州时整段不摆——那不是「没有省州」，是地址上不靠一张固定名单。
 */
function SubdivisionSection({ country }: { country: CountryRecord }) {
  const [answer, setAnswer] = useState<ApiResult<SubdivisionListResponseBody> | null>(null);
  useEffect(() => {
    if (country.subdivisionCount === 0) return undefined;
    let cancelled = false;
    setAnswer(null);
    void listSubdivisions(country.code).then((result) => {
      if (!cancelled) setAnswer(result);
    });
    return () => {
      cancelled = true;
    };
  }, [country.code, country.subdivisionCount]);
  if (country.subdivisionCount === 0) return null;
  const kind = subdivisionKindLabel(country.subdivisionKind);
  const rows = answer?.kind === 'outcome' ? answer.body.subdivisions : [];
  const hasLatin = rows.some((row) => row.latinName);
  return (
    <section className="mt-4" aria-label={`${country.nameZh}的${kind}`}>
      <h3 className="type-body font-semibold text-idpxyz-textBright">
        {kind}
        <span className="ml-2 font-normal text-idpxyz-breadcrumb">{country.subdivisionCount} 个，第一列是面单上的写法</span>
      </h3>
      {answer === null ? (
        <p className="mt-2 type-body text-idpxyz-breadcrumb">正在读…</p>
      ) : answer.kind !== 'outcome' ? (
        <p className="mt-2 type-body text-idpxyz-breadcrumb">这一份没有读到，关掉详情再点开重试。</p>
      ) : (
        <div className="mt-2 max-h-72 overflow-y-auto rounded-md border border-idpxyz-border">
          <table className="w-full type-body">
            <thead className="sticky top-0 bg-idpxyz-sidebar text-left text-idpxyz-breadcrumb">
              <tr>
                <th className="px-3 py-1.5 font-normal">写法</th>
                <th className="px-3 py-1.5 font-normal">名称</th>
                {hasLatin ? <th className="px-3 py-1.5 font-normal">拉丁写法</th> : null}
                <th className="px-3 py-1.5 font-normal">ISO 码</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} className="border-t border-idpxyz-border">
                  <td className="px-3 py-1.5 font-medium text-idpxyz-textBright">{row.key}</td>
                  <td className="px-3 py-1.5 text-idpxyz-text">{row.name === row.key ? '' : row.name}</td>
                  {hasLatin ? <td className="px-3 py-1.5 text-idpxyz-text">{row.latinName ?? ''}</td> : null}
                  <td className="px-3 py-1.5 font-mono text-idpxyz-breadcrumb">{row.isoCode ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function CountriesTab() {
  const { answer, retry, refreshing } = useCatalogue<CountryListResponseBody>(listCountries);
  const enablement = useEnablement('COUNTRY');
  const names = useOperatorNames();
  const mayConfigure = useMayConfigureEnablement();
  const [asking, setAsking] = useState<Parameters<typeof EnablementDialog>[0]['pending']>(null);
  const [search, setSearch] = useState('');
  const [region, setRegion] = useState('ALL');
  const [group, setGroup] = useState('ALL');
  const [standing, setStanding] = useState<EnablementStandingChoice>('ALL');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // 勾选只为成批启用 / 停用：筛到一个国家组、全选、一次启用，比逐行点二十几次省事。没有登记写授予的人不摆勾选框。
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [bulkAction, setBulkAction] = useState<EnablementAction | null>(null);
  const groups = useCatalogue<CountryGroupListResponseBody>(listCountryGroups).answer;
  const currencies = useCatalogue<CurrencyListResponseBody>(listCurrencies).answer;
  const currencyRows = currencies?.kind === 'outcome' ? currencies.body.currencies : [];
  // 「欧元（EUR）」；币种目录没读回时只显码。
  const currencyText = (code: string) => {
    const name = currencyRows.find((row) => row.code === code)?.nameZh;
    return name ? `${name}（${code}）` : code;
  };
  const answered = answer?.kind === 'outcome';
  const enablementReady = enablement.answer?.kind === 'outcome';
  const rows = answered ? answer.body.countries : [];
  const groupRows = groups?.kind === 'outcome' ? groups.body.groups : [];
  const groupName = (code: string) => groupRows.find((row) => row.code === code)?.nameZh ?? code;
  const matched = filterCountries(rows, { search, region, group });
  const visible = enablementReady ? filterByEnablementStanding(matched, standing, enablement.byCode) : matched;
  const checkedCodes = rows.filter((row) => checked.has(row.code)).map((row) => row.code);
  const toEnable = enablementReady ? bulkTargets(checkedCodes, enablement.byCode, 'ENABLE') : [];
  const toDisable = enablementReady ? bulkTargets(checkedCodes, enablement.byCode, 'DISABLE') : [];
  const bulkCodes = bulkAction === 'ENABLE' ? toEnable : bulkAction === 'DISABLE' ? toDisable : [];
  const nameOf = (code: string) => rows.find((row) => row.code === code)?.nameZh ?? code;

  return (
    <>
      <WorkbenchPageTemplate<CountryRecord>
        title="国家和地区"
        subtitle={`国家和地区的标准代码，以及当地的电话区号、邮编与省州写法。${enablementScopeNote}`}
        onRefresh={() => {
          retry();
          enablement.reload();
        }}
        refreshing={refreshing || enablement.refreshing}
        search={{ value: search, onChange: setSearch, placeholder: '搜代码、名称、三位码、电话区号、币种代码…' }}
        statusChips={answered ? filterChips(countByRegion(rows), rows.length, region, setRegion) : undefined}
        extraFilters={
          answered ? (
            <>
              <DimensionChips
                label="国家组"
                groups={countByCountryGroup(filterCountries(rows, { search, region }), groupRows)}
                active={group}
                onChange={setGroup}
              />
              {enablementReady ? (
                <EnablementStandingChips codes={matched.map((row) => row.code)} byCode={enablement.byCode} active={standing} onChange={setStanding} />
              ) : null}
            </>
          ) : undefined
        }
        selection={mayConfigure && enablementReady ? { selected: checked, onChange: setChecked } : undefined}
        bulkActions={
          <>
            {(['ENABLE', 'DISABLE'] as const).map((action) => {
              const count = (action === 'ENABLE' ? toEnable : toDisable).length;
              return (
                <Button
                  key={action}
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={count === 0}
                  title={count === 0 ? `所选里没有可以${actionLabel(action)}的` : undefined}
                  onClick={() => setBulkAction(action)}
                >
                  {actionLabel(action)}
                  {count > 0 ? ` ${count} 个` : ''}
                </Button>
              );
            })}
          </>
        }
        toolbarRight={answered ? countSummary(rows.length, visible.length, '个国家和地区') : undefined}
        columns={[...countryColumns, ...enablementColumns<CountryRecord>(enablement, mayConfigure, (row) => row.nameZh, setAsking, names)]}
        rows={visible}
        rowKey={(row) => row.code}
        selectedKey={selectedKey}
        onSelect={setSelectedKey}
        noMatchText={noMatchNote('国家和地区')}
        onClearFilters={() => {
          setSearch('');
          setRegion('ALL');
          setGroup('ALL');
          setStanding('ALL');
        }}
        renderDetail={(key) => {
          const row = rows.find((item) => item.code === key);
          if (!row) return null;
          const audit = enablementAudit(enablement.byCode.get(row.code), enablement.asOf, names);
          return (
            <DetailPanel
              code={row.code}
              name={row.nameZh}
              facts={[
                { label: '英文名', value: row.nameEn },
                { label: '区域', value: regionLabel(row.region) },
                { label: '三位代码', value: <span className="font-mono">{row.alpha3}</span> },
                { label: '数字代码', value: <span className="font-mono">{row.numeric}</span> },
                { label: '电话区号', value: row.callingCode ? <span className="font-mono">{callingCodeText(row.callingCode)}</span> : '没有独立的区号' },
                { label: '邮编', value: postalRuleText(row.postal) },
                ...(row.currencies.length > 0 ? [{ label: '法定货币', value: row.currencies.map(currencyText).join('、') }] : []),
                ...(row.groups.length > 0 ? [{ label: '国家组', value: row.groups.map(groupName).join('、') }] : []),
                ...audit.facts,
              ]}
              extra={<SubdivisionSection country={row} />}
              note={
                (row.userAssigned ? '这个代码不是 ISO 正式分配的，是承运商与邮政通行的写法。' : '') +
                '邮编与省州的写法随产品发布、取自公开数据集，表单拿它做提醒，不拦登记。区域只用来分组查找，不是服务区域或覆盖范围；那些在“服务区域”里登记。'
              }
              technical={[
                { label: '两位代码', value: row.code },
                { label: '区域码', value: row.region },
                ...(row.postal.pattern ? [{ label: '邮编格式（正则）', value: row.postal.pattern }] : []),
                ...(row.subdivisionKind ? [{ label: '省州叫法码', value: row.subdivisionKind }] : []),
                ...audit.technical,
              ]}
              onClose={() => setSelectedKey(null)}
            />
          );
        }}
        viewState={referenceViewState(answer, rows.length, retry, info, 'GET /reference-data/countries', '国家和地区')}
      />
      <EnablementDialog kind="COUNTRY" pending={asking} enablement={enablement} onClose={() => setAsking(null)} />
      <BulkEnablementDialog
        kind="COUNTRY"
        action={bulkAction}
        targets={bulkCodes.map((code) => ({ code, name: nameOf(code) }))}
        noun="国家和地区"
        enablement={enablement}
        onAllLanded={() => setChecked(new Set())}
        onClose={() => setBulkAction(null)}
      />
    </>
  );
}

// —— 币种 ——

function currencyColumns(countryName: (code: string) => string, currencyName: (code: string) => string): WorkbenchColumn<CurrencyRecord>[] {
  return [
    { key: 'code', header: '代码', width: '88px', render: (row) => codeCell(row.code) },
    { key: 'name-zh', header: '中文名', render: (row) => <span className="text-idpxyz-textBright">{row.nameZh}</span> },
    { key: 'name-en', header: '英文名', hideWhenDetailOpen: true, render: (row) => <span className="text-idpxyz-text">{row.nameEn}</span> },
    { key: 'symbol', header: '符号', width: '72px', render: (row) => <span className="font-mono text-idpxyz-text">{row.symbol}</span> },
    { key: 'scale', header: '小数位', width: '88px', hideWhenDetailOpen: true, render: (row) => <span className="text-idpxyz-breadcrumb">{minorUnitScaleText(row.minorUnitScale)}</span> },
    {
      key: 'usage',
      header: '使用地区',
      hideWhenDetailOpen: true,
      render: (row) => <span className="block truncate text-idpxyz-text">{currencyUsageText(row, countryName, currencyName)}</span>,
    },
  ];
}

function CurrenciesTab() {
  const { answer, retry, refreshing } = useCatalogue<CurrencyListResponseBody>(listCurrencies);
  const enablement = useEnablement('CURRENCY');
  // 国家和地区的目录与启用范围只读来用：给「使用地区」译名，以及筛出「启用的国家在用」的币种。
  const countries = useCatalogue<CountryListResponseBody>(listCountries).answer;
  const countryEnablement = useEnablement('COUNTRY');
  const names = useOperatorNames();
  const mayConfigure = useMayConfigureEnablement();
  const [asking, setAsking] = useState<Parameters<typeof EnablementDialog>[0]['pending']>(null);
  const [search, setSearch] = useState('');
  const [scale, setScale] = useState('ALL');
  const [scope, setScope] = useState<CurrencyScope>('ALL');
  const [standing, setStanding] = useState<EnablementStandingChoice>('ALL');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // 勾选只为成批启用 / 停用：筛出「启用的国家在用」、全选、一次启用。没有登记写授予的人不摆勾选框。
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [bulkAction, setBulkAction] = useState<EnablementAction | null>(null);
  const answered = answer?.kind === 'outcome';
  const enablementReady = enablement.answer?.kind === 'outcome';
  const rows = answered ? answer.body.currencies : [];
  const countryRows = countries?.kind === 'outcome' ? countries.body.countries : [];
  const countryName = (code: string) => countryRows.find((row) => row.code === code)?.nameZh ?? code;
  const nameOf = (code: string) => rows.find((row) => row.code === code)?.nameZh ?? code;
  const enabledCountries = countryEnablement.answer?.kind === 'outcome' ? enabledCodesOf(countryEnablement.answer.body.enablements) : [];
  const filter = { search, scale, enabledCountries, countryName };
  const matched = filterCurrencies(rows, { ...filter, scope });
  const inScope = rowsInEnablementScope(matched, enablement.byCode, isWithdrawnCurrency);
  const visible = enablementReady && standing !== 'ALL' ? filterByEnablementStanding(inScope, standing, enablement.byCode) : matched;
  const checkedRows = rows.filter((row) => checked.has(row.code));
  const toEnable = enablementReady
    ? bulkTargets(checkedRows.filter((row) => !isWithdrawnCurrency(row)).map((row) => row.code), enablement.byCode, 'ENABLE')
    : [];
  const toDisable = enablementReady ? bulkTargets(checkedRows.map((row) => row.code), enablement.byCode, 'DISABLE') : [];
  const bulkCodes = bulkAction === 'ENABLE' ? toEnable : bulkAction === 'DISABLE' ? toDisable : [];

  return (
    <>
      <WorkbenchPageTemplate<CurrencyRecord>
        title="币种"
        subtitle={`标准三位币种代码，各币种金额最小到几位小数，以及哪些国家和地区在用。${enablementScopeNote}`}
        onRefresh={() => {
          retry();
          enablement.reload();
          countryEnablement.reload();
        }}
        refreshing={refreshing || enablement.refreshing}
        search={{ value: search, onChange: setSearch, placeholder: '搜代码、名称、符号、国家…' }}
        statusChips={answered ? filterChips(countByMinorUnitScale(rows), rows.length, scale, setScale) : undefined}
        extraFilters={
          answered ? (
            <>
              <DimensionChips
                label="谁在用"
                groups={countByCurrencyScope(filterCurrencies(rows, filter), enabledCountries)}
                active={scope}
                onChange={(next) => setScope(next as CurrencyScope)}
              />
              {enablementReady ? (
                <EnablementStandingChips codes={inScope.map((row) => row.code)} byCode={enablement.byCode} active={standing} onChange={setStanding} />
              ) : null}
            </>
          ) : undefined
        }
        selection={mayConfigure && enablementReady ? { selected: checked, onChange: setChecked } : undefined}
        bulkActions={
          <>
            {(['ENABLE', 'DISABLE'] as const).map((action) => {
              const count = (action === 'ENABLE' ? toEnable : toDisable).length;
              return (
                <Button
                  key={action}
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={count === 0}
                  title={count === 0 ? `所选里没有可以${actionLabel(action)}的` : undefined}
                  onClick={() => setBulkAction(action)}
                >
                  {actionLabel(action)}
                  {count > 0 ? ` ${count} 个` : ''}
                </Button>
              );
            })}
          </>
        }
        toolbarRight={answered ? countSummary(rows.length, visible.length, '种币种') : undefined}
        columns={[
          ...currencyColumns(countryName, nameOf),
          ...enablementColumns<CurrencyRecord>(enablement, mayConfigure, (row) => row.nameZh, setAsking, names, isWithdrawnCurrency),
        ]}
        rows={visible}
        rowKey={(row) => row.code}
        selectedKey={selectedKey}
        onSelect={setSelectedKey}
        noMatchText={noMatchNote('币种')}
        onClearFilters={() => {
          setSearch('');
          setScale('ALL');
          setScope('ALL');
          setStanding('ALL');
        }}
        renderDetail={(key) => {
          const row = rows.find((item) => item.code === key);
          if (!row) return null;
          const audit = enablementAudit(enablement.byCode.get(row.code), enablement.asOf, names);
          const withdrawn = isWithdrawnCurrency(row);
          const stillEnabled = withdrawn && enablementReady && standingOf(enablement.byCode, row.code) === 'ENABLED';
          return (
            <DetailPanel
              code={row.code}
              name={row.nameZh}
              facts={[
                { label: '英文名', value: row.nameEn },
                { label: '符号', value: row.symbol },
                { label: '小数位', value: minorUnitScaleText(row.minorUnitScale) },
                { label: '金额写法', value: <span className="font-mono">{amountExample(row)}</span> },
                { label: '数字代码', value: <span className="font-mono">{row.numeric}</span> },
                ...(withdrawn
                  ? [
                      {
                        label: '撤销',
                        value: `${withdrawnOnText(row.withdrawnOn ?? '')}撤销${row.replacedBy ? `，由${nameOf(row.replacedBy)}（${row.replacedBy}）接替` : ''}`,
                      },
                    ]
                  : []),
                ...audit.facts,
              ]}
              extra={
                row.countries.length > 0 ? (
                  <section className="mt-4" aria-label={`使用${row.nameZh}的国家和地区`}>
                    <h3 className="type-body font-semibold text-idpxyz-textBright">
                      使用地区
                      <span className="ml-2 font-normal text-idpxyz-breadcrumb">{row.countries.length} 个，把它当法定货币的国家和地区</span>
                    </h3>
                    <p className="mt-2 type-body leading-6 text-idpxyz-text">{row.countries.map(countryName).join('、')}</p>
                  </section>
                ) : undefined
              }
              note={
                withdrawn
                  ? `这个币种已被 ISO 撤销。已经记下的金额照旧按它的名称与小数位显示；新的登记不能再用它，也不能新启用。${stillEnabled ? '本公司还启用着它，可以停用。' : ''}`
                  : '小数位是这个币种金额最小到哪一位：计价与结算把金额合计取整时按它定位数。使用地区取自公开数据集，只供查找，不限制哪张单据用哪个币种。目录之外的三位代码仍可使用，只是这里查不到名称。'
              }
              technical={[
                { label: '三位代码', value: row.code },
                { label: '最小币单位小数位', value: String(row.minorUnitScale) },
                ...(row.withdrawnOn ? [{ label: '撤销月份', value: row.withdrawnOn }] : []),
                ...audit.technical,
              ]}
              onClose={() => setSelectedKey(null)}
            />
          );
        }}
        viewState={referenceViewState(answer, rows.length, retry, info, 'GET /reference-data/currencies', '币种')}
      />
      <EnablementDialog kind="CURRENCY" pending={asking} enablement={enablement} onClose={() => setAsking(null)} />
      <BulkEnablementDialog
        kind="CURRENCY"
        action={bulkAction}
        targets={bulkCodes.map((code) => ({ code, name: nameOf(code) }))}
        noun="币种"
        enablement={enablement}
        onAllLanded={() => setChecked(new Set())}
        onClose={() => setBulkAction(null)}
      />
    </>
  );
}

// —— 计量单位 ——

function unitColumns(all: readonly UnitRecord[]): WorkbenchColumn<UnitRecord>[] {
  return [
    { key: 'code', header: '代码', width: '88px', render: (row) => codeCell(row.code) },
    { key: 'name-zh', header: '中文名', render: (row) => <span className="text-idpxyz-textBright">{row.nameZh}</span> },
    { key: 'name-en', header: '英文名', hideWhenDetailOpen: true, render: (row) => <span className="text-idpxyz-text">{row.nameEn}</span> },
    { key: 'symbol', header: '符号', width: '72px', render: (row) => <span className="text-idpxyz-text">{row.symbol}</span> },
    { key: 'category', header: '类别', width: '88px', hideWhenDetailOpen: true, render: (row) => <span className="text-idpxyz-breadcrumb">{unitCategoryLabel(row.category)}</span> },
    { key: 'conversion', header: '换算', render: (row) => <span className="text-idpxyz-text">{unitConversionText(row, all)}</span> },
  ];
}

/**
 * 详情里的换算：填一个数，列出它在同类别其余单位里是多少。承运商的限重限尺寸常是另一套单位（70 磅、108 英寸），
 * 核对时要一个不出错的换算。同一个量的另一种写法（CBM 之于 M3）不列，列了只是同一个数重复一遍。
 */
function UnitConverter({ unit, all }: { unit: UnitRecord; all: readonly UnitRecord[] }) {
  const [amount, setAmount] = useState('1');
  const others = all.filter(
    (row) => row.category === unit.category && row.code !== unit.code && !(row.baseUnit === unit.baseUnit && row.factorToBase === unit.factorToBase),
  );
  if (others.length === 0) return null;
  const problem = quantityProblem(amount);
  return (
    <section className="mt-4" aria-label={`${unit.nameZh}换算`}>
      <h3 className="type-body font-semibold text-idpxyz-textBright">换算</h3>
      <label className="mt-2 flex items-center gap-2 type-body text-idpxyz-text">
        <input
          className="h-7 w-32 rounded border border-idpxyz-border bg-idpxyz-bg px-2 font-mono type-body text-idpxyz-textBright"
          value={amount}
          inputMode="decimal"
          aria-label={`多少${shortUnitName(unit.nameZh)}`}
          aria-invalid={problem !== null}
          onChange={(event) => setAmount(event.target.value)}
        />
        <span>
          {shortUnitName(unit.nameZh)}（{unit.symbol}）
        </span>
      </label>
      {problem ? (
        <p className="mt-2 type-body text-idpxyz-danger">{problem}</p>
      ) : (
        <table className="mt-2 w-full type-body">
          <tbody>
            {others.map((row) => {
              const converted = convertQuantity(amount, unit, row);
              return (
                <tr key={row.code} className="border-t border-idpxyz-border">
                  <td className="w-8 py-1.5 text-idpxyz-breadcrumb">{converted === null || converted.exact ? '=' : '≈'}</td>
                  <td className="py-1.5 font-mono text-idpxyz-textBright">{converted?.text ?? ''}</td>
                  <td className="py-1.5 text-idpxyz-text">
                    {shortUnitName(row.nameZh)}（{row.symbol}）
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="mt-2 type-body text-idpxyz-breadcrumb">「=」是一位不差的精确值；「≈」是除不尽、四舍五入到六位有效数字。</p>
    </section>
  );
}

function UnitsTab() {
  const { answer, retry, refreshing } = useCatalogue<UnitListResponseBody>(listUnits);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('ALL');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const answered = answer?.kind === 'outcome';
  const rows = answered ? answer.body.units : [];
  const visible = filterUnits(rows, { search, category });

  return (
    <WorkbenchPageTemplate<UnitRecord>
      title="计量单位"
subtitle="重量、长度、体积和件数的单位，以及它们之间精确的换算关系。随产品发布，不能增改。"
      onRefresh={retry}
      refreshing={refreshing}
      search={{ value: search, onChange: setSearch, placeholder: '搜代码、名称、符号…' }}
      statusChips={answered ? filterChips(countByUnitCategory(rows), rows.length, category, setCategory) : undefined}
      toolbarRight={answered ? countSummary(rows.length, visible.length, '个单位') : undefined}
      columns={unitColumns(rows)}
      rows={visible}
      rowKey={(row) => row.code}
      selectedKey={selectedKey}
      onSelect={setSelectedKey}
      noMatchText={noMatchNote('单位')}
      onClearFilters={() => {
        setSearch('');
        setCategory('ALL');
      }}
      renderDetail={(key) => {
        const row = rows.find((item) => item.code === key);
        return row ? (
          <DetailPanel
            code={row.code}
            name={row.nameZh}
            facts={[
              { label: '英文名', value: row.nameEn },
              { label: '符号', value: row.symbol },
              { label: '类别', value: unitCategoryLabel(row.category) },
              { label: '定义', value: unitConversionText(row, rows) },
              { label: '国际代码', value: <span className="font-mono">{row.commonCode}</span> },
            ]}
            extra={<UnitConverter key={row.code} unit={row} all={rows} />}
            note="换算系数是精确的定义值。同一类别的单位之间才能换算。计价时包裹的重量、尺寸单位与价卡不一致，系统按这里的系数换算，并在计价明细里留下原值与所用系数。国际代码是联合国 UN/ECE 第 20 号建议书的写法，报关报文与电子发票上用它。"
            technical={[
              { label: '单位代码', value: row.code },
              { label: '类别码', value: row.category },
              { label: '基准单位', value: row.baseUnit },
              { label: '对基准单位的系数', value: row.factorToBase },
            ]}
            onClose={() => setSelectedKey(null)}
          />
        ) : null;
      }}
      viewState={referenceViewState(answer, rows.length, retry, info, 'GET /reference-data/units', '计量单位')}
    />
  );
}

const TAB_PARAM = 'tab';
const tabs = ['countries', 'currencies', 'units', 'registration-number-types'] as const;

function tabOf(hash: string): string {
  const asked = hashQueryValue(hash, TAB_PARAM);
  return (tabs as readonly string[]).includes(asked ?? '') ? (asked as string) : 'countries';
}

/**
 * 基础数据。前三签是产品内置目录（不属任何限界上下文），各一个读口；第四签「注册号类型」是本公司自己的登记册，放在这里
 * 是因为它同样是登记别的东西之前要先备好的码表，登记表单的提示也指到这里。只渲染当前签，免得几个工作台同时挂着、
 * 各自抢 `/` 与方向键。
 *
 * 当前签记在地址上（`?tab=`）：别的页的提示要能直接指到「注册号类型」那一签，刷新也停在原来那一签。
 */
export function ReferenceDataPage() {
  const [tab, setTabState] = useState(() => tabOf(window.location.hash));
  useOwnAddressChange(() => setTabState(tabOf(window.location.hash)));
  const setTab = (next: string) => {
    setTabState(next);
    window.location.replace(hashWithQueryValue(window.location.hash, TAB_PARAM, next === 'countries' ? '' : next));
  };
  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
      <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col overflow-hidden gap-0">
        <TabsList className="px-4 shrink-0">
          <TabsTrigger value="countries">国家和地区</TabsTrigger>
          <TabsTrigger value="currencies">币种</TabsTrigger>
          <TabsTrigger value="units">计量单位</TabsTrigger>
          <TabsTrigger value="registration-number-types">注册号类型</TabsTrigger>
        </TabsList>
        <TabsContent value="countries" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          {tab === 'countries' ? <CountriesTab /> : null}
        </TabsContent>
        <TabsContent value="currencies" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          {tab === 'currencies' ? <CurrenciesTab /> : null}
        </TabsContent>
        <TabsContent value="units" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          {tab === 'units' ? <UnitsTab /> : null}
        </TabsContent>
        <TabsContent value="registration-number-types" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          {tab === 'registration-number-types' ? <RegistrationNumberTypesTab /> : null}
        </TabsContent>
      </Tabs>
    </div>
  );
}
