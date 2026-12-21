import { useTabScroll } from '../../templates/workspace-view-state';
import { useEffect } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { X } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import type { OperatorNames } from '../operator-access/operator-names';
import { listCurrencyUsage, type CurrencyRecord, type CurrencyUsage } from './api';
import { useCatalogue } from './use-catalogue';
import type { useScheduledEnablement } from './use-scheduled-enablement';
import { CopyCode, ReferenceStanding, EnablementHistory } from './ReferenceStatus';
import { actionLabel, standingOf } from './enablement';
import { currencyAction, currencyStatusParts } from './currency-model';
import { amountExample, minorUnitScaleText, withdrawnOnText } from './rows';

type Scope = ReturnType<typeof useScheduledEnablement>;
type CountryName = (code: string) => string;

export function CurrencyStanding({ scope, row }: { scope: Scope; row: CurrencyRecord }) {
  const { retired, showStanding } = currencyStatusParts(row, scope.byCode, scope.asOf);
  return (
    <div className="flex flex-wrap gap-1">
      {retired && <StatusPill label={retired} tone="muted" />}
      {showStanding && <ReferenceStanding scope={scope} code={row.code} />}
    </div>
  );
}

const usageLabels = [
  ['companies', '公司收款账户（主体）'],
  ['capitals', '注册资本（主体）'],
  ['parties', '往来单位收款账户'],
  ['cards', '价卡版本'],
  ['amounts', '金额参考序列版本'],
  ['policies', '结算政策版本'],
  ['accounts', '结算账户'],
  ['payables', '供应商应付账户'],
  ['ceilings', '越权升级上限'],
  ['goods', '商品申报'],
  ['ledgers', '代收分户账'],
] as const;

type UsageQuery = ReturnType<typeof useCatalogue<CurrencyUsage>>;

// 停用确认须独立获取最新影响，不能复用已打开的详情。
export function CurrencyImpact({
  codes,
  onRead,
}: {
  codes: string[];
  onRead?: (status: 'loading' | 'failed' | 'ready') => void;
}) {
  const query = useCatalogue(listCurrencyUsage);
  const { answer, refreshing } = query;
  const state =
    !answer || refreshing ? 'loading' : answer.kind === 'outcome' && answer.body.outcome === 'CURRENCY_USAGE_LISTED' ? 'ready' : 'failed';
  useEffect(() => {
    onRead?.(state);
  }, [state, onRead]);
  return <CurrencyAssociations codes={codes} query={query} />;
}

function CurrencyAssociations({ codes, query, detail = false }: { codes: string[]; query: UsageQuery; detail?: boolean }) {
  const { answer, retry, refreshing } = query;
  if (!answer || refreshing) return <p role="status">正在读取业务关联…</p>;
  if (answer.kind !== 'outcome' || answer.body.outcome !== 'CURRENCY_USAGE_LISTED') {
    return (
      <p role="alert">
        未能读取业务关联，暂时无法确定影响范围。
        <Button size="sm" variant="ghost" onClick={retry}>
          重试
        </Button>
      </p>
    );
  }
  const { counts, rates, allCustomers } = answer.body;
  const related = codes.flatMap((code) => rates[code] ?? []);
  const unique = new Map(related.map((r) => [JSON.stringify([r.from, r.to, r.series]), r]));
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-3 gap-3 rounded bg-idpxyz-editor p-3">
        {usageLabels.map(([key, label]) => {
          const bucket = counts[key];
          if (!bucket && key === 'goods') return null;
          const total = bucket ? codes.reduce((n, code) => n + (bucket[code] ?? 0), 0) : null;
          return (
            <div key={key}>
              <dt className="text-idpxyz-breadcrumb">{label}</dt>
              <dd className="type-value font-semibold tabular-nums">{total ?? '未知'}</dd>
            </div>
          );
        })}
      </dl>
      <p className="text-idpxyz-breadcrumb">
        收款账户及注册资本按最新资料的主体或单位去重，商品按最新申报统计。版本数含历史记录。{codes.length > 1 && '不同币种的关联分别计数。'}
        {!allCustomers && '商品和分户账仅统计你可见的客户。'}
        {!counts.goods && '未接入商品申报统计。'}
      </p>
      {(detail || unique.size > 0) && (
        <section className="space-y-2 border-t border-idpxyz-border pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-section font-semibold">关联汇率</h3>
            {detail && (
              <a className="text-idpxyz-accent hover:underline" href="#/reference-series">
                汇率与燃油费率 ↗
              </a>
            )}
          </div>
          {unique.size === 0 && <p className="text-idpxyz-breadcrumb">暂无经营换算或当前价卡绑定的汇率序列。启用币种不会自动配置汇率。</p>}
          {[...unique.values()].map(({ series, from, to, available }) => (
            <div key={JSON.stringify([series, from, to])} className="flex flex-wrap items-center gap-2">
              <span>{to ? from + ' → ' + to : from + ' 价卡'}</span>
              {detail ? (
                <a
                  className="break-all font-mono text-idpxyz-accent hover:underline"
                  href={'#/reference-series?q=' + encodeURIComponent(series)}
                >
                  {series}
                </a>
              ) : (
                <span className="break-all font-mono">{series}</span>
              )}
              <StatusPill tone={available ? 'good' : 'warn'} label={available ? '当前可用' : '当前缺少可用汇率'} />
            </div>
          ))}
          {[...unique.values()].some((r) => !r.available) && <p>请核对序列的生效期、当期取值和复核状态。</p>}
          {detail && (
            <Button variant="ghost" size="sm" disabled={refreshing} onClick={retry}>
              刷新关联
            </Button>
          )}
        </section>
      )}
    </div>
  );
}

export function CurrencyDetail({
  row,
  scope,
  associations,
  names,
  countryName,
  enabledCountries,
  onCountry,
  onCurrency,
  writable,
  ask,
  close,
}: {
  row: CurrencyRecord;
  scope: Scope;
  associations: UsageQuery;
  names: OperatorNames;
  countryName: CountryName;
  enabledCountries: string[] | null;
  onCountry: (code: string) => void;
  onCurrency: (code: string) => void;
  writable: boolean;
  ask: () => void;
  close: () => void;
}) {
  const record = scope.byCode.get(row.code);
  const action = currencyAction(row, record, scope.asOf);
  const preferred = row.countries.filter((code) => enabledCountries?.includes(code));
  const others = row.countries.filter((code) => !preferred.includes(code));
  const links = (codes: string[]) => (
    <div className="flex flex-wrap gap-x-3 gap-y-2">
      {codes.map((code) => (
        <button key={code} className="text-idpxyz-accent hover:underline" onClick={() => onCountry(code)}>
          {countryName(code)} {code}
        </button>
      ))}
    </div>
  );
  const scroll = useTabScroll(`currency.${row.code}`, true);
  return (
    <div className="flex h-full flex-col bg-idpxyz-bg type-body text-idpxyz-text">
      <header className="flex items-start justify-between gap-2 border-b border-idpxyz-border px-5 py-3">
        <div>
          <h2 className="type-title font-semibold">
            {row.nameZh} <CopyCode code={row.code} />
          </h2>
          <p className="text-idpxyz-breadcrumb">{row.nameEn}</p>
        </div>
        <Button variant="ghost" size="icon" aria-label="关闭详情" title="关闭（Esc）" onClick={close}>
          <X size={16} />
        </Button>
      </header>
      <div {...scroll} className="min-h-0 flex-1 space-y-5 overflow-auto px-5 py-4">
        <section className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="type-section font-semibold">本公司启用状态</h3>
            <CurrencyStanding row={row} scope={scope} />
            {writable && action && (
              <Button className="ml-auto" size="sm" variant="outline" onClick={ask}>
                {actionLabel(action)}
              </Button>
            )}
          </div>
          {row.withdrawnOn && (
            <p>
              已于 {withdrawnOnText(row.withdrawnOn)}撤销。历史金额保留，不能新启用。
              {row.replacedBy && (
                <button className="text-idpxyz-accent hover:underline" onClick={() => onCurrency(row.replacedBy!)}>
                  查看替代币种 {row.replacedBy}
                </button>
              )}
              {standingOf(scope.byCode, row.code) === 'ENABLED' && '本公司仍在启用，可核对影响后停用。'}
            </p>
          )}
          <EnablementHistory scope={scope} code={row.code} names={names} />
        </section>
        <section className="space-y-2">
          <h3 className="type-section font-semibold">金额与精度</h3>
          <dl className="grid grid-cols-[auto_1fr_auto_1fr] gap-x-3 gap-y-2 [&_dd]:type-value">
            <dt>货币符号</dt>
            <dd>{row.symbol || '—'}</dd>
            <dt>数字代码</dt>
            <dd>
              <CopyCode code={row.numeric} />
            </dd>
            <dt>标准精度</dt>
            <dd>{minorUnitScaleText(row.minorUnitScale)}</dd>
            <dt>最小单位</dt>
            <dd>
              {(1 / 10 ** row.minorUnitScale).toFixed(row.minorUnitScale)} {row.code}
            </dd>
            <dt>金额示例</dt>
            <dd className="col-span-3 font-mono">{amountExample(row)}</dd>
          </dl>
          <p className="text-idpxyz-breadcrumb">标准精度用于表示金额。运价、单价和汇率可有不同的计算精度，最终取整按相应业务规则执行。</p>
        </section>
        {!!row.countries.length && (
          <section className="space-y-2">
            <h3 className="type-section font-semibold">使用国家和地区（{row.countries.length}）</h3>
            {preferred.length > 0 && (
              <>
                <p className="text-idpxyz-breadcrumb">本公司已启用</p>
                {links(preferred)}
              </>
            )}
            {enabledCountries === null && <p>暂时无法核对本公司的国家启用范围。</p>}
            {others.length > 0 &&
              (others.length > 3 ? (
                <details>
                  <summary className="mb-2 cursor-pointer text-idpxyz-accent">
                    查看{preferred.length ? '其他' : '全部'} {others.length} 个国家和地区
                  </summary>
                  {links(others)}
                </details>
              ) : (
                links(others)
              ))}
          </section>
        )}
        <section className="space-y-2">
          <h3 className="type-section font-semibold">业务关联</h3>
          <CurrencyAssociations codes={[row.code]} query={associations} detail />
        </section>
      </div>
    </div>
  );
}
