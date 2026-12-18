import { useEffect, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@idpxyz/ui-primitives';
import { UnitWorkspace } from './UnitWorkspace';
import { listSubdivisions, type ApiResult, type CountryRecord, type SubdivisionListResponseBody } from './api';
import { CurrencyWorkspace } from './CurrencyWorkspace';
import { CountryWorkspace } from './CountryWorkspace';
import { subdivisionKindLabel } from './country-rules';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { RegistrationNumberTypesTab } from './RegistrationNumberTypesTab';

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
          {tab === 'units' ? <UnitWorkspace /> : null}
        </TabsContent>
        <TabsContent value="registration-number-types" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          {tab === 'registration-number-types' ? <RegistrationNumberTypesTab /> : null}
        </TabsContent>
      </Tabs>
    </div>
  );
}
