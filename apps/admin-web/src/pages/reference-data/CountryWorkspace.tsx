import { useTabViewState } from '../../templates/workspace-view-state';
import { useState, type ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { CircleHelp, ClipboardList, X } from 'lucide-react';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { selectClass } from '../party/PublicationFormFields';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { operatorLabel } from '../operator-access/operator-names';
import { formatInstant } from '../moment';
import { useCatalogue } from './use-catalogue';
import { listCountries, listCountryGroups, type CountryRecord, type EnablementStanding } from './api';
import { countByRegion, filterCountries, referenceViewState, regionLabel } from './rows';
import { callingCodeText } from './country-rules';
import { useScheduledEnablement } from './use-scheduled-enablement';
import { useMayConfigureEnablement } from './EnablementControls';
import { actionFor, actionLabel, standingOf, type EnablementAction } from './enablement';
import { pendingChange } from './enablement-model';
import { CountryDetail } from './CountryDetail';
import { referenceStatusText, CopyCode, ReferenceStanding } from './ReferenceStatus';
import { CountrySelection, EnablementChangeDialog, CountryHelp, type ChangePlan } from './ReferenceDialogs';
import './country-workspace.css';

const statuses = [
  ['ALL', '全部'],
  ['ENABLED', '已启用'],
  ['NOT_CONFIGURED', '未启用'],
  ['DISABLED', '已停用'],
  ['PENDING', '待生效'],
] as const;
type Filter = 'ALL' | EnablementStanding | 'PENDING';

export function CountryWorkspace({
  country,
  onCurrency,
  subdivisions,
}: {
  country: string;
  onCurrency: (code: string) => void;
  subdivisions: (row: CountryRecord) => ReactNode;
}) {
  const { answer, retry, refreshing } = useCatalogue(listCountries);
  const catalogue = useCatalogue(listCountryGroups);
  const scope = useScheduledEnablement('COUNTRY');
  const names = useOperatorNames();
  const mayWrite = useMayConfigureEnablement();
  const [key, select] = useTabViewState<string | null>(`countries.${country}.key`, country || null);
  const [search, setSearch] = useTabViewState(`countries.${country}.search`, country);
  const [more, setMore] = useTabViewState(`countries.${country}.more`, false);
  const [region, setRegion] = useTabViewState(`countries.${country}.region`, 'ALL');
  const [group, setGroup] = useTabViewState(`countries.${country}.group`, 'ALL');
  const [status, setStatus] = useTabViewState<Filter>(`countries.${country}.status`, 'ALL');
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<'help' | 'selection' | null>(null);
  const [plan, setPlan] = useState<ChangePlan | null>(null);
  const [summary, setSummary] = useState('');
  const rows = answer?.kind === 'outcome' ? answer.body.countries : [];
  const groups = catalogue.answer?.kind === 'outcome' ? catalogue.answer.body.groups : [];
  const groupName = (code: string) => groups.find((g) => g.code === code)?.nameZh ?? code;
  const ready = !!scope.asOf;
  const writable = mayWrite && ready && answer?.kind === 'outcome';
  const standing = (row: CountryRecord) => standingOf(scope.byCode, row.code);
  const pending = (row: CountryRecord) => pendingChange(scope.byCode.get(row.code), scope.asOf ?? '');
  const matches = (row: CountryRecord, value: Filter) =>
    value === 'ALL' || (value === 'PENDING' ? !!pending(row) : standing(row) === value);
  const initial = ready && scope.byCode.size === 0;
  const noEnabled = ready && !rows.some((row) => standing(row) === 'ENABLED');
  const clearChoice = (label: string, clear: () => void) => (
    <button
      type="button"
      className="rounded p-1 text-idpxyz-breadcrumb hover:bg-idpxyz-activeItem"
      onClick={clear}
      title={'清除' + label}
      aria-label={'清除' + label}
    >
      <X size={14} />
    </button>
  );
  const exact = rows.find((row) => !!search.trim() && [row.code, row.alpha3].includes(search.trim().toUpperCase()));
  const found = filterCountries(rows, { search, region: 'ALL', more });
  const canExpand = exact && filterCountries(rows, { search, region: 'ALL', more: true }).length > 1;
  const matched = found.filter((row) => status === 'ALL' || (ready && matches(row, status)));
  const inRegion = (row: CountryRecord) => region === 'ALL' || region === row.region;
  const inGroup = (row: CountryRecord) => group === 'ALL' || row.groups.includes(group);
  const visible = matched.filter((row) => inRegion(row) && inGroup(row));
  const shown = new Set(visible.map((row) => row.code));
  const selected = rows.filter((row) => checked.has(row.code));
  const hidden = selected.filter((row) => !shown.has(row.code)).length;
  const reset = () => {
    setStatus('ALL');
    setRegion('ALL');
    setGroup('ALL');
    setSearch('');
    setMore(false);
  };
  const targets = (items: CountryRecord[], action: EnablementAction) =>
    items.filter((row) => !pending(row) && actionFor(standing(row)) === action);
  const ask = (items: CountryRecord[], action: EnablementAction) => {
    const changes = targets(items, action);
    if (!changes.length) return;
    setSummary('');
    setPlan({
      kind: 'COUNTRY',
      action,
      initial,
      targets: changes.map((row) => ({ row, revision: (scope.byCode.get(row.code)?.latestRevision ?? 0) + 1 })),
      hidden: changes.filter((row) => !shown.has(row.code)).length,
      skipped: items.length - changes.length,
    });
  };
  const columns: WorkbenchColumn<CountryRecord>[] = [
    { key: 'code', header: '代码', csvText: row => row.code, width: '76px', render: (r) => <CopyCode code={r.code} /> },
    {
      key: 'name',
      csvText: row => [row.nameZh, row.nameEn].filter(Boolean).join(' / '),
      header: '国家和地区',
      render: (r) => (
        <>
          <div className="truncate font-medium text-idpxyz-textBright" title={r.nameZh}>
            {r.nameZh}
          </div>
          <div className="truncate text-idpxyz-breadcrumb" title={r.nameEn}>
            {r.nameEn}
          </div>
        </>
      ),
    },
    { key: 'region', header: '大洲', csvText: row => regionLabel(row.region), minListWidth: 610, width: '100px', render: (r) => regionLabel(r.region) },
    {
      key: 'calling',
      csvText: row => callingCodeText(row.callingCode),
      header: '电话区号',
      minListWidth: 850,
      width: '112px',
      render: (r) => <span className="font-mono">{callingCodeText(r.callingCode)}</span>,
    },
    {
      key: 'status',
      csvText: row => referenceStatusText(scope, row.code),
      header: '启用状态',
      width: '116px',
      render: (r) => {
        const change = pending(r);
        return (
          <>
            <ReferenceStanding code={r.code} scope={scope} />
            {change && (
              <div className="whitespace-normal text-idpxyz-breadcrumb">{formatInstant(change.effectiveFrom, { precision: 'minute' })}</div>
            )}
          </>
        );
      },
    },
    {
      key: 'who',
      header: '最近操作人',
      minListWidth: 730,
      width: '154px',
      render: (r) => {
        const record = scope.byCode.get(r.code);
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
        const action = actionFor(standing(row));
        return (
          <Button
            size="sm"
            variant="ghost"
            className="text-idpxyz-accent"
            disabled={!!pending(row) || scope.refreshing}
            onClick={(event) => {
              event.stopPropagation();
              ask([row], action);
            }}
          >
            {actionLabel(action)}
          </Button>
        );
      },
    });

  return (
    <div className="country-workspace flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkbenchPageTemplate<CountryRecord>
        title="国家和地区"
        virtualRows={{ estimate: 57, threshold: 200 }}
        subtitle="管理本公司新登记可用的国家和地区。"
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
        onRefresh={() => {
          retry();
          catalogue.retry();
          scope.reload();
        }}
        refreshing={refreshing || catalogue.refreshing || scope.refreshing}
        beforeToolbar={
          answer?.kind === 'outcome' && (
            <div className="shrink-0 space-y-2 border-b border-idpxyz-border px-6 py-2 type-body">
              {ready ? (
                <div className="flex flex-wrap items-center gap-1" role="group" aria-label="启用状态">
                  {statuses.map(([value, label]) => {
                    const count = rows.filter((row) => matches(row, value)).length;
                    if (value === 'PENDING' && !count && value !== status) return null;
                    return (
                      <button
                        key={value}
                        aria-pressed={status === value}
                        data-status={value}
                        className="flex items-center gap-1.5 rounded px-2.5 py-1 text-idpxyz-text hover:bg-idpxyz-activeItem aria-pressed:bg-idpxyz-accent aria-pressed:text-white"
                        onClick={() => setStatus(status === value ? 'ALL' : value)}
                      >
                        {label} <span className="tabular-nums">{count}</span>
                      </button>
                    );
                  })}
                  {noEnabled && writable && (
                    <span className="ml-2 text-idpxyz-breadcrumb">
                      {initial ? '首次配置' : '暂无已启用的国家，'}可勾选常用国家，或
                      <button className="text-idpxyz-accent hover:underline" onClick={() => setDialog('selection')}>
                        粘贴代码批量选择
                      </button>
                      。
                    </span>
                  )}
                </div>
              ) : scope.answer ? (
                <p role="alert">
                  启用状态读取失败，暂时无法操作。{status !== 'ALL' && <button onClick={() => setStatus('ALL')}>清除状态筛选</button>}
                  <Button size="sm" variant="ghost" onClick={scope.reload}>
                    重新读取
                  </Button>
                </p>
              ) : (
                '正在读取启用状态…'
              )}
              {summary && (
                <div role="status" className="flex items-center gap-2">
                  {summary}
                  <button aria-label="关闭结果" onClick={() => setSummary('')}>
                    <X size={14} />
                  </button>
                </div>
              )}
            </div>
          )
        }
        search={{
          value: search,
          onChange: (value) => {
            setSearch(value);
            setMore(false);
          },
          placeholder: '搜索代码、名称、区号或币种',
        }}
        extraFilters={
          <>
            {search &&
              clearChoice('搜索', () => {
                setSearch('');
                setMore(false);
              })}
            <div className="flex items-center">
              <select className={selectClass} aria-label="大洲" value={region} onChange={(e) => setRegion(e.target.value)}>
                <option value="ALL">全部大洲</option>
                {countByRegion(rows).map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}（{matched.filter((r) => inGroup(r) && r.region === value).length}）
                  </option>
                ))}
              </select>
              {region !== 'ALL' && clearChoice('大洲', () => setRegion('ALL'))}
            </div>
            <div className="flex items-center">
              <select className={selectClass} aria-label="国家组" value={group} onChange={(e) => setGroup(e.target.value)}>
                <option value="ALL">全部国家组</option>
                {groups.map((g) => (
                  <option value={g.code} key={g.code}>
                    {g.nameZh}（{matched.filter((r) => inRegion(r) && r.groups.includes(g.code)).length}）
                  </option>
                ))}
                {!groups.length && group !== 'ALL' && <option value={group}>{group}</option>}
              </select>
              {group !== 'ALL' && clearChoice('国家组', () => setGroup('ALL'))}
            </div>
            {catalogue.answer && catalogue.answer.kind !== 'outcome' && (
              <Button variant="ghost" size="sm" onClick={catalogue.retry}>
                重试读取国家组
              </Button>
            )}
            {canExpand && (
              <button className="type-body text-idpxyz-accent" onClick={() => setMore(!more)}>
                {more ? '仅看精确代码' : '查看更多相关结果'}
              </button>
            )}
            {(region !== 'ALL' || group !== 'ALL' || status !== 'ALL' || search) && (
              <Button variant="ghost" size="sm" onClick={reset}>
                重置筛选
              </Button>
            )}
          </>
        }
        toolbarRight={answer?.kind === 'outcome' && '共 ' + visible.length + ' 项'}
        selection={writable ? { selected: checked, onChange: setChecked } : undefined}
        csvSelection={{ rows: selected, fileName: '国家和地区.csv' }}
        bulkActions={
          <>
            <span className="type-body">
              当前可见 {selected.length - hidden} 项 · 筛选外 {hidden} 项
            </span>
            <Button variant="ghost" size="sm" onClick={() => setDialog('selection')}>
              查看全部已选
            </Button>
            {(['ENABLE', 'DISABLE'] as const).map((action) => {
              const count = targets(selected, action).length;
              return (
                <Button
                  variant="outline"
                  size="sm"
                  key={action}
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
        noMatchText="没有符合当前条件的国家和地区，请检查状态、大洲和国家组。"
        onClearFilters={reset}
        viewState={referenceViewState(
          answer,
          rows.length,
          retry,
          moduleInfoById['reference-data'],
          'GET /reference-data/countries',
          '国家和地区',
        )}
        renderDetail={(code) => {
          const row = rows.find((item) => item.code === code);
          return (
            row && (
              <CountryDetail
                key={code}
                row={row}
                scope={scope}
                names={names}
                writable={writable && !scope.refreshing}
                groupName={groupName}
                subdivisions={subdivisions(row)}
                onCurrency={onCurrency}
                onChange={(action) => ask([row], action)}
                close={() => select(null)}
              />
            )
          );
        }}
      />
      {dialog === 'help' && <CountryHelp close={() => setDialog(null)} />}
      {dialog === 'selection' && <CountrySelection selected={checked} rows={rows} apply={setChecked} close={() => setDialog(null)} />}
      {plan && (
        <EnablementChangeDialog
          plan={plan}
          close={() => setPlan(null)}
          writable={writable && !scope.refreshing}
          refresh={(done, message) => {
            setChecked((previous) => new Set([...previous].filter((code) => !done.includes(code))));
            setSummary(message);
            scope.reload();
          }}
        />
      )}
    </div>
  );
}
