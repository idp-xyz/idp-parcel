import { useEffect, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button, Tabs, TabsContent, TabsList, TabsTrigger } from '@idpxyz/ui-primitives';
import { WorkbenchPageTemplate, type WorkbenchChip, type WorkbenchColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { TechnicalDetails, type TechnicalRow } from '../../components/TechnicalDetails';
import { CurrencyWorkspace } from './CurrencyWorkspace';
import { CountryWorkspace } from './CountryWorkspace';
import { subdivisionKindLabel } from './country-rules';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { RegistrationNumberTypesTab } from './RegistrationNumberTypesTab';
import { useCatalogue } from './use-catalogue';
import { convertQuantity, quantityProblem } from './unit-convert';
import {
  listSubdivisions,
  listUnits,
  type ApiResult,
  type CountryRecord,
  type SubdivisionListResponseBody,
  type UnitListResponseBody,
  type UnitRecord,
} from './api';
import {
  countByUnitCategory,
  countSummary,
  filterUnits,
  noMatchNote,
  referenceViewState,
  shortUnitName,
  unitCategoryLabel,
  unitConversionText,
  type FilterCount,
} from './rows';

// 主责与出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['reference-data'];

// 基础数据：国家 / 地区、币种、计量单位三本产品内置目录的只读查阅（ADR-0335 决定七）。三签各接一个读口，整表取回、前端检索。
// 国家 / 地区另带着跟它做业务要用的几样：另两种代码、电话区号、邮编怎么写、省州目录（点开一行才取）、所在的国家组与法定货币。
// 币种另带数字代码与使用它的国家和地区；ISO 撤销了的币种照旧列着（已有的金额要查它的名称与小数位），标「已撤销」、不能启用。
// 目录本身没有写入口——随产品发布，租户与操作者都改不了；要的码不在里面是发版的事，不是登记的事。国家和币种两签另有一列
// “启用状态”与“启用 / 停用”动作：那是本公司自己的登记（ADR-0345），登记的码只能从目录里选，登记不改目录，只约束使用该码的新登记。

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
  const [country, setCountry] = useState(() => hashQueryValue(window.location.hash, 'country') ?? '');
  const [currency, setCurrency] = useState(() => hashQueryValue(window.location.hash, 'currency') ?? '');
  useOwnAddressChange(() => {
    setTabState(tabOf(window.location.hash));
    setCountry(hashQueryValue(window.location.hash, 'country') ?? '');
    setCurrency(hashQueryValue(window.location.hash, 'currency') ?? '');
  });
  const setTab = (next: string, code = '') => {
    setTabState(next);
    setCountry(next === 'countries' ? code : '');
    setCurrency(next === 'currencies' ? code : '');
    const target = hashWithQueryValue(window.location.hash, TAB_PARAM, next === 'countries' ? '' : next);
    const link = hashWithQueryValue(target, 'currency', next === 'currencies' ? code : '');
    window.location.replace(hashWithQueryValue(link, 'country', next === 'countries' ? code : ''));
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
          {tab === 'countries' ? (
            <CountryWorkspace key={country} country={country}
              onCurrency={(code) => setTab('currencies', code)}
              subdivisions={(row) => <SubdivisionSection key={row.code} country={row} />}
            />
          ) : null}
        </TabsContent>
        <TabsContent value="currencies" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          {tab === 'currencies' ? <CurrencyWorkspace key={currency} currency={currency} onCountry={(code) => setTab('countries',code)} /> : null}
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
