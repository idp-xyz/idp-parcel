import { useTabViewState } from '../../templates/workspace-view-state';
import { useEffect, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { CircleHelp, ClipboardList, X } from 'lucide-react';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { selectClass } from '../party/PublicationFormFields';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { operatorLabel } from '../operator-access/operator-names';
import { formatInstant } from '../moment';
import { useCatalogue } from './use-catalogue';
import { listCountries, listCurrencies, listCurrencyUsage, type CurrencyRecord } from './api';
import {
  countByMinorUnitScale,
  currencyUsageText,
  filterCurrencies,
  minorUnitScaleText,
  referenceViewState,
  usedByEnabledCountries,
} from './rows';
import { enabledCodesFromAnswer } from './enabled-codes';
import { useScheduledEnablement } from './use-scheduled-enablement';
import { useMayConfigureEnablement } from './EnablementControls';
import { actionLabel, type EnablementAction } from './enablement';
import { pendingChange } from './enablement-model';
import { referenceStatusText, CopyCode } from './ReferenceStatus';
import { CurrencyDetail, CurrencyStanding } from './CurrencyDetail';
import { CurrencySelection, CurrencyHelp } from './CurrencySelection';
import { EnablementChangeDialog, type ChangePlan } from './ReferenceDialogs';
import {
  currencyAction,
  currencyStatusParts,
  currencyScopeMatch,
  currencyStatusMatch,
  currencySummary,
  recommendedCurrencies,
  type StatusFilter,
  type UsageFilter,
} from './currency-model';
import './country-workspace.css';

const statuses = [
  ['ALL', '全部'],
  ['ENABLED', '已启用'],
  ['NOT_CONFIGURED', '未启用'],
  ['DISABLED', '已停用'],
  ['PENDING', '待生效'],
  ['WITHDRAWN', '已撤销'],
] as const;

export function CurrencyWorkspace({ currency, onCountry }: { currency: string; onCountry: (code: string) => void }) {
  const catalogue = useCatalogue(listCurrencies);
  const countries = useCatalogue(listCountries);
  const scope = useScheduledEnablement('CURRENCY');
  const countryScope = useScheduledEnablement('COUNTRY');
  const names = useOperatorNames();
  const mayWrite = useMayConfigureEnablement();
  const [key, select] = useTabViewState<string | null>(`currencies.${currency}.key`, currency || null);
  const associations = useCatalogue(listCurrencyUsage, key);
  const [search, setSearch] = useTabViewState(`currencies.${currency}.search`, currency);
  const [more, setMore] = useTabViewState(`currencies.${currency}.more`, false);
  const [scale, setScale] = useTabViewState(`currencies.${currency}.scale`, 'ALL');
  const [usage, setUsage] = useTabViewState<UsageFilter>(`currencies.${currency}.usage`, 'ALL');
  const [status, setStatus] = useTabViewState<StatusFilter>(`currencies.${currency}.status`, 'ALL');
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<'help' | 'selection' | null>(null);
  const [plan, setPlan] = useState<ChangePlan | null>(null);
  const [summary, setSummary] = useState('');
  const { answer, byCode, asOf } = scope;
  const ready = catalogue.answer?.kind === 'outcome';
  const rows = catalogue.answer?.kind === 'outcome' ? catalogue.answer.body.currencies : [];
  const countryRows = countries.answer?.kind === 'outcome' ? countries.answer.body.countries : [];
  const countryName = (code: string) => countryRows.find((row) => row.code === code)?.nameZh ?? code;
  const enabled = enabledCodesFromAnswer(countryScope.answer);
  const related = enabled ?? [];
  const writable = mayWrite && ready && !!asOf;
  const actionOf = (row: CurrencyRecord) => currencyAction(row, byCode.get(row.code), asOf);
  const recommendations = recommendedCurrencies(rows, byCode, asOf, related);
  const eligible = rows.filter((row) => actionOf(row));
  const disabledKeys = new Set(rows.filter((row) => !actionOf(row)).map((row) => row.code));
  const stats = currencySummary(rows, byCode, asOf);
  const find = (expand: boolean) => filterCurrencies(rows, { search, scale: 'ALL', countryName, more: expand });
  const found = find(more);
  const canExpand = !!search.trim() && (more || find(true).length > found.length);
  const visible = found.filter(
    (row) =>
      (scale === 'ALL' || String(row.minorUnitScale) === scale) &&
      currencyScopeMatch(row, usage, related, recommendations) &&
      currencyStatusMatch(row, status, byCode, asOf),
  );
  const shown = new Set(visible.map((r) => r.code));
  const selected = eligible.filter((row) => checked.has(row.code));
  const hidden = selected.filter((row) => !shown.has(row.code)).length;
  const selectedKeys = new Set(selected.map((row) => row.code));
  const refreshing = scope.refreshing || catalogue.refreshing || countries.refreshing || countryScope.refreshing || associations.refreshing;
  const refreshError =
    key && associations.answer && (associations.answer.kind !== 'outcome' || associations.answer.body.outcome !== 'CURRENCY_USAGE_LISTED')
      ? '未能读取业务关联和关联汇率，请在详情中重试。'
      : !enabled || !asOf || countries.answer?.kind !== 'outcome'
        ? '部分国家或币种信息读取失败，请重试。'
        : undefined;
  const unavailable = !!countryScope.answer && !enabled;
  const reset = () => {
    setScale('ALL');
    setSearch('');
    setMore(false);
    setUsage('ALL');
    setStatus('ALL');
  };
  const openCurrency = (code: string) => {
    reset();
    setSearch(code);
    select(code);
  };
  const viewRecommended = () => {
    reset();
    setUsage('RECOMMENDED');
    select(null);
  };
  const refresh = () => {
    scope.reload();
    countryScope.reload();
    catalogue.retry();
    countries.retry();
    if (key) associations.retry();
  };
  const close = () => setDialog(null);
  const clearChoice = (label: string, clear: () => void) => (
    <button
      className="rounded p-1 text-idpxyz-breadcrumb hover:bg-idpxyz-activeItem"
      aria-label={'清除' + label}
      title={'清除' + label}
      onClick={clear}
    >
      <X size={14} />
    </button>
  );
  const targets = (items: CurrencyRecord[], action: EnablementAction) => items.filter((row) => actionOf(row) === action);
  const ask = (items: CurrencyRecord[], action: EnablementAction) => {
    const changes = targets(items, action);
    if (!changes.length || !writable || scope.refreshing) return;
    setSummary('');
    setPlan({
      kind: 'CURRENCY',
      action,
      initial: byCode.size === 0,
      targets: changes.map((row) => ({ row, revision: (byCode.get(row.code)?.latestRevision ?? 0) + 1 })),
      hidden: changes.filter((row) => !shown.has(row.code)).length,
      skipped: items.length - changes.length,
    });
  };
  const single = (row: CurrencyRecord) => {
    const action = actionOf(row);
    if (action) ask([row], action);
  };
  // 打开确认窗之后，若有其他操作已改变目标的修订或状态，须重新选择，不向未来计划上叠加。
  const stale = plan?.targets.some(({ row, revision }) => {
    const item = rows.find((current) => current.code === row.code);
    return !item || (byCode.get(row.code)?.latestRevision ?? 0) + 1 !== revision || actionOf(item) !== plan.action;
  });
  useEffect(() => {
    if (!ready || !asOf) return;
    setChecked((previous) => {
      const next = new Set([...previous].filter((code) => !disabledKeys.has(code)));
      return next.size === previous.size ? previous : next;
    });
  }, [asOf, ready]);
  const usageText = (row: CurrencyRecord) => {
    const preferred = row.countries.filter((code) => related.includes(code));
    if (!preferred.length) return currencyUsageText(row, countryName, (code) => rows.find((r) => r.code === code)?.nameZh ?? code) || '—';
    const first = preferred.slice(0, 2).map(countryName).join('、');
    return row.countries.length <= 2 && row.countries.length === preferred.length
      ? first
      : first + '等 ' + row.countries.length + ' 个国家和地区';
  };
  const columns: WorkbenchColumn<CurrencyRecord>[] = [
    { key: 'code', header: '代码', csvText: row => row.code, width: '82px', render: (row) => <CopyCode code={row.code} /> },
    {
      key: 'name',
      csvText: row => [row.nameZh, row.nameEn].filter(Boolean).join(' / '),
      header: '币种名称',
      render: (row) => (
        <>
          <div className="truncate font-medium text-idpxyz-textBright" title={row.nameZh}>
            {row.nameZh}
          </div>
          <div className="truncate text-idpxyz-breadcrumb" title={row.nameEn}>
            {row.nameEn}
          </div>
        </>
      ),
    },
    { key: 'symbol', header: '符号', csvText: row => row.symbol || '—', minListWidth: 630, width: '78px', render: (row) => row.symbol || '—' },
    { key: 'scale', header: '小数位', csvText: row => minorUnitScaleText(row.minorUnitScale), width: '88px', minListWidth: 535, render: (row) => minorUnitScaleText(row.minorUnitScale) },
    {
      key: 'countries',
      csvText: usageText,
      header: '使用地区',
      minListWidth: 806,
      width: '22%',
      render: (row) => (
        <span className="block truncate" title={usageText(row)}>
          {usageText(row)}
        </span>
      ),
    },
    {
      key: 'status',
      csvText: row => {
        const { retired, showStanding } = currencyStatusParts(row, byCode, asOf);
        return [retired, showStanding && referenceStatusText(scope, row.code)].filter(Boolean).join(' · ');
      },
      header: '启用状态',
      width: '114px',
      render: (row) => {
        const change = pendingChange(byCode.get(row.code), asOf ?? '');
        return (
          <>
            <CurrencyStanding scope={scope} row={row} />
            {change && (
              <div className="whitespace-normal text-idpxyz-breadcrumb">{formatInstant(change.effectiveFrom, { precision: 'minute' })}</div>
            )}
          </>
        );
      },
    },
    {
      key: 'operator',
      header: '最近操作人',
      width: '136px',
      minListWidth: 960,
      render: (row) => {
        const record = byCode.get(row.code);
        const last = record?.history.find((entry) => entry.revision === record.latestRevision);
        return last ? (
          <span className="block truncate" title={'操作时间 ' + formatInstant(last.recordedAt)}>
            {operatorLabel(last.registeredBy, names)}
          </span>
        ) : (
          '—'
        );
      },
    },
  ];
  if (writable)
    columns.push({
      key: 'action',
      defaultPin: 'right',
      header: '操作',
      right: true,
      width: '96px',
      render: (row) => {
        const action = actionOf(row);
        return action ? (
          <Button
            className="text-idpxyz-accent"
            size="sm"
            variant="ghost"
            disabled={scope.refreshing}
            aria-label={actionLabel(action) + row.nameZh}
            onClick={(e) => {
              e.stopPropagation();
              single(row);
            }}
          >
            {actionLabel(action)}
          </Button>
        ) : (
          <span className="text-idpxyz-breadcrumb">—</span>
        );
      },
    });
  return (
    <div className="country-workspace flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkbenchPageTemplate<CurrencyRecord>
        title="币种"
        virtualRows={{ estimate: 57, threshold: 200 }}
        subtitle="管理本公司登记、计价和结算可用的币种。"
        titleHelp={
          <button title="使用说明" aria-label="使用说明" className="text-idpxyz-breadcrumb" onClick={() => setDialog('help')}>
            <CircleHelp size={15} />
          </button>
        }
        primaryAction={
          writable && (
            <Button size="sm" onClick={() => setDialog('selection')}>
              <ClipboardList size={15} />
              批量选择
            </Button>
          )
        }
        onRefresh={refresh}
        refreshing={refreshing}
        refreshError={refreshError}
        beforeToolbar={
          ready && (
            <div className="shrink-0 space-y-2 border-b border-idpxyz-border px-6 py-2 type-body">
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="币种状态">
                {statuses.map(([value, label]) => {
                  if (value === 'PENDING' && !stats.PENDING && value !== status) return null;
                  const unknown = !asOf && value !== 'ALL' && value !== 'WITHDRAWN';
                  return (
                    <button
                      key={value}
                      data-status={value}
                      aria-pressed={status === value}
                      disabled={unknown && value !== status}
                      className="flex items-center gap-1.5 rounded px-2.5 py-1 text-idpxyz-text hover:bg-idpxyz-activeItem aria-pressed:bg-idpxyz-accent aria-pressed:text-white"
                      onClick={() => setStatus(status === value ? 'ALL' : value)}
                    >
                      {label} <span className="tabular-nums">{unknown ? '—' : stats[value]}</span>
                    </button>
                  );
                })}
              </div>
              {answer && !asOf && (
                <p role="alert">
                  币种启用状态读取失败，暂时无法操作。
                  <Button size="sm" variant="ghost" onClick={scope.reload}>
                    重新读取
                  </Button>
                </p>
              )}
              {unavailable && (
                <p role="alert">
                  国家启用范围读取失败，暂时无法提供推荐。
                  <Button size="sm" variant="ghost" onClick={countryScope.reload}>
                    重试读取国家
                  </Button>
                </p>
              )}
              {countries.answer && countries.answer.kind !== 'outcome' && (
                <p role="alert">
                  国家名称暂不可用，可用代码检索。
                  <Button size="sm" variant="ghost" onClick={countries.retry}>
                    重试读取名称
                  </Button>
                </p>
              )}
              {recommendations.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 text-idpxyz-breadcrumb">
                  <span>根据已启用的国家和地区，推荐 {recommendations.length} 个未启用币种</span>
                  <button className="text-idpxyz-accent hover:underline" onClick={usage === 'RECOMMENDED' ? reset : viewRecommended}>
                    {usage === 'RECOMMENDED' ? '返回全部' : '查看推荐'}
                  </button>
                  {writable && (
                    <button
                      className="text-idpxyz-accent hover:underline"
                      onClick={() => {
                        viewRecommended();
                        setChecked(new Set([...selectedKeys, ...recommendations.map((row) => row.code)]));
                      }}
                    >
                      选择全部推荐
                    </button>
                  )}
                </div>
              )}
              {summary && (
                <div role="status" className="flex items-center gap-1">
                  {summary}
                  {clearChoice('操作结果', () => setSummary(''))}
                </div>
              )}
            </div>
          )
        }
        search={{
          value: search,
          onChange: (v) => {
            setSearch(v);
            setMore(false);
          },
          placeholder: '搜代码、名称、符号或国家',
        }}
        extraFilters={
          <>
            {!!search &&
              clearChoice('搜索', () => {
                setSearch('');
                setMore(false);
              })}
            <div className="flex items-center">
              <select aria-label="小数位" className={selectClass} value={scale} onChange={(e) => setScale(e.target.value)}>
                <option value="ALL">全部小数位</option>
                {countByMinorUnitScale(rows).map(({ value, label, count }) => (
                  <option value={value} key={value}>
                    {label}（{count}）
                  </option>
                ))}
              </select>
              {scale !== 'ALL' && clearChoice('小数位', () => setScale('ALL'))}
            </div>
            <div className="flex items-center">
              <select aria-label="使用范围" className={selectClass} value={usage} onChange={(e) => setUsage(e.target.value as UsageFilter)}>
                <option value="ALL">全部使用范围</option>
                <option disabled={!enabled} value="RELATED">
                  已启用国家在用（{enabled ? rows.filter((r) => usedByEnabledCountries(r, enabled)).length : '—'}）
                </option>
                <option disabled={!enabled || !asOf} value="RECOMMENDED">
                  推荐币种（{enabled && asOf ? recommendations.length : '—'}）
                </option>
              </select>
              {usage !== 'ALL' && clearChoice('使用范围', () => setUsage('ALL'))}
            </div>
            {canExpand && (
              <button className="type-body text-idpxyz-accent" onClick={() => setMore(!more)}>
                {more ? '仅看精确结果' : '查看更多相关结果'}
              </button>
            )}
            {(search || status !== 'ALL' || scale !== 'ALL' || usage !== 'ALL') && (
              <Button size="sm" variant="ghost" onClick={reset}>
                重置筛选
              </Button>
            )}
          </>
        }
        toolbarRight={ready && '共 ' + visible.length + ' 项'}
        selection={writable ? { selected: selectedKeys, onChange: setChecked, disabledKeys } : undefined}
        csvSelection={{ rows: selected, fileName: '币种.csv' }}
        bulkActions={
          <>
            <span className="type-body">
              当前可见 {selected.length - hidden} 项 · 筛选外 {hidden} 项
            </span>
            <Button size="sm" variant="ghost" onClick={() => setDialog('selection')}>
              查看全部已选
            </Button>
            {(['ENABLE', 'DISABLE'] as const).map((action) => {
              const count = targets(selected, action).length;
              return (
                <Button
                  key={action}
                  variant="outline"
                  size="sm"
                  disabled={!count || scope.refreshing}
                  onClick={() => ask(selected, action)}
                >
                  {actionLabel(action)} {count} 项
                </Button>
              );
            })}
          </>
        }
        rows={visible}
        columns={columns}
        rowKey={(row) => row.code}
        selectedKey={key}
        onSelect={select}
        noMatchText={
          usage !== 'ALL' && !enabled
            ? '暂时无法读取国家启用范围，请重试或清除使用范围。'
            : '没有符合当前条件的币种，请检查启用状态、小数位及使用范围。'
        }
        onClearFilters={reset}
        viewState={referenceViewState(
          catalogue.answer,
          rows.length,
          catalogue.retry,
          moduleInfoById['reference-data'],
          'GET /reference-data/currencies',
          '币种',
        )}
        renderDetail={(code) => {
          const row = rows.find((item) => item.code === code);
          return (
            row && (
              <CurrencyDetail
                key={row.code}
                row={row}
                scope={scope}
                associations={associations}
                names={names}
                countryName={countryName}
                enabledCountries={enabled}
                onCountry={onCountry}
                onCurrency={openCurrency}
                writable={writable && !scope.refreshing}
                ask={() => single(row)}
                close={() => select(null)}
              />
            )
          );
        }}
      />
      {dialog === 'help' && <CurrencyHelp close={close} />}
      {dialog === 'selection' && asOf && writable && (
        <CurrencySelection selected={selectedKeys} rows={rows} apply={setChecked} records={byCode} asOf={asOf} close={close} />
      )}
      {plan && (
        <EnablementChangeDialog
          plan={plan}
          close={() => setPlan(null)}
          writable={writable && !scope.refreshing}
          stale={stale}
          refresh={(done, message) => {
            setChecked((previous) => new Set([...previous].filter((code) => !done.includes(code))));
            if (usage === 'RECOMMENDED' && done.length && recommendations.every((row) => done.includes(row.code))) {
              reset();
              setStatus('ENABLED');
            }
            setSummary(message);
            scope.reload();
          }}
        />
      )}
    </div>
  );
}
