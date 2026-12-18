import { useState, type ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { Check, Copy, X } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { formatInstant } from '../moment';
import { operatorLabel, type OperatorNames } from '../operator-access/operator-names';
import { listCountryUsage, listCurrencies, type CountryRecord, type EnablementRevisionRecord } from './api';
import { useCatalogue } from './use-catalogue';
import { useScheduledEnablement } from './use-scheduled-enablement';
import { actionFor, actionLabel, compareEnablementTimes, currentEnablement, standingOf, type EnablementAction } from './enablement';
import { pendingChange, splitReason } from './country-model';
import { callingCodeText, postalRuleText } from './country-rules';
import { regionLabel } from './rows';

type Scope = ReturnType<typeof useScheduledEnablement>;

export function CopyCode({ code }: { code: string }) {
  const [feedback, setFeedback] = useState('');
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 font-mono font-medium text-idpxyz-accent"
      aria-label={'复制代码 ' + code}
      title={feedback || '复制代码'}
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(code);
          setFeedback('已复制');
        } catch {
          setFeedback('复制失败，请手动复制');
        }
        setTimeout(() => setFeedback(''), 2000);
      }}
    >
      {code}
      {feedback === '已复制' ? <Check size={13} /> : <Copy size={13} />}
      <span role="status" className="sr-only">
        {feedback}
      </span>
    </button>
  );
}

export function CountryStanding({ scope, code }: { scope: Scope; code: string }) {
  if (!scope.asOf) return <span className="text-idpxyz-breadcrumb">{scope.answer ? '读取失败' : '读取中…'}</span>;
  const standing = standingOf(scope.byCode, code);
  const pending = pendingChange(scope.byCode.get(code), scope.asOf);
  return (
    <div className="flex flex-wrap items-center gap-1">
      <StatusPill code={standing} scope="country-standing" />
      {pending && (
        <span title={formatInstant(pending.effectiveFrom)}>
          <StatusPill scope="country-standing" code={pending.status === 'ENABLED' ? 'PENDING_ENABLE' : 'PENDING_DISABLE'} />
        </span>
      )}
    </div>
  );
}

function CurrencyLinks({ row, onCurrency, writable }: { row: CountryRecord; onCurrency: (code: string) => void; writable: boolean }) {
  const { answer } = useCatalogue(listCurrencies);
  const scope = useScheduledEnablement('CURRENCY');
  return (
    <div className="space-y-2">
      {row.currencies.map((code) => {
        const name = answer?.kind === 'outcome' && answer.body.currencies.find((item) => item.code === code)?.nameZh;
        const enabled = standingOf(scope.byCode, code) === 'ENABLED';
        const pending = pendingChange(scope.byCode.get(code), scope.asOf ?? '');
        return (
          <div key={code} className="flex flex-wrap items-center gap-2">
            <span>
              {name} <span className="font-mono">{code}</span>
            </span>
            <CountryStanding scope={scope} code={code} />
            <button className="text-idpxyz-accent hover:underline" onClick={() => onCurrency(code)}>
              {writable && scope.asOf && !enabled && !pending ? '前往启用' : '查看币种'}
            </button>
          </div>
        );
      })}
      <p className="text-idpxyz-breadcrumb">币种需单独启用。</p>
    </div>
  );
}

export function CountryImpact({ rows }: { rows: CountryRecord[] }) {
  const { answer, retry } = useCatalogue(listCountryUsage);
  if (!answer) return <p role="status">正在读取关联数据…</p>;
  if (answer.kind !== 'outcome')
    return (
      <div role="alert">
        未能读取关联数据，影响范围尚未确认。
        <Button size="sm" variant="ghost" onClick={retry}>
          重试
        </Button>
      </div>
    );
  const { companies, parties, types, areas, fulfillment } = answer.body;
  const counts = [
    ['公司主体', companies],
    ['往来单位', parties],
    ['注册号类型', types],
    ['服务区域', areas],
    ...(fulfillment
      ? ([
          ['仓库', fulfillment.warehouses],
          ['商品原产地', fulfillment.goods],
        ] as const)
      : []),
  ] as const;
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-3 gap-2 rounded bg-idpxyz-editor p-3">
        {counts.map(([label, values]) => (
          <div key={label}>
            <div className="text-idpxyz-breadcrumb">{label}</div>
            <strong className="tabular-nums text-idpxyz-textBright">{rows.reduce((n, r) => n + (values[r.code] ?? 0), 0)}</strong>
          </div>
        ))}
      </div>
      <p className="text-idpxyz-breadcrumb">
        按最新登记统计，含已停用及待生效记录。{rows.length > 1 && '跨国家关联分别计数。'}
        {!fulfillment
          ? '未接入仓库和商品统计。'
          : (!fulfillment.allCustomers || !fulfillment.allWarehouses) && '仓库和商品仅统计你有权查看的范围。'}
      </p>
    </div>
  );
}

function Audit({ entry, names }: { entry: EnablementRevisionRecord; names: OperatorNames }) {
  const { reason, note } = splitReason(entry.source);
  return (
    <div className="space-y-1 break-words">
      <div>
        操作人　{operatorLabel(entry.registeredBy, names)} · {formatInstant(entry.recordedAt)}
      </div>
      <div>生效时间　{formatInstant(entry.effectiveFrom)}</div>
      {reason && <div>操作原因　{reason}</div>}
      {note && (
        <div>
          {reason ? '补充说明' : '来源单据'}　{note}
        </div>
      )}
    </div>
  );
}

export function CountryDetail({
  row,
  scope,
  names,
  writable,
  groupName,
  subdivisions,
  onCurrency,
  onChange,
  close,
}: {
  row: CountryRecord;
  scope: Scope;
  names: OperatorNames;
  writable: boolean;
  groupName: (group: string) => string;
  subdivisions: ReactNode;
  onCurrency: (code: string) => void;
  onChange: (action: EnablementAction) => void;
  close: () => void;
}) {
  const record = scope.byCode.get(row.code);
  const current = currentEnablement(record, scope.asOf ?? '');
  const pending = pendingChange(record, scope.asOf ?? '');
  const action = actionFor(standingOf(scope.byCode, row.code));
  const history = [...(record?.history ?? [])].sort((a, b) => b.revision - a.revision);
  return (
    <div className="flex h-full flex-col bg-idpxyz-bg type-body text-idpxyz-text">
      <header className="flex items-start justify-between gap-2 border-b border-idpxyz-border px-5 py-3">
        <div>
          <h2 className="type-title font-semibold text-idpxyz-textBright">
            {row.nameZh} <CopyCode code={row.code} />
          </h2>
          <p className="text-idpxyz-breadcrumb">{row.nameEn}</p>
        </div>
        <Button variant="ghost" size="icon" onClick={close} aria-label="关闭详情" title="关闭（Esc）">
          <X size={16} />
        </Button>
      </header>
      <div className="min-h-0 flex-1 space-y-5 overflow-auto px-5 py-4">
        <section className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="type-section font-semibold">本公司启用状态</h3>
            <CountryStanding scope={scope} code={row.code} />
            {writable && !pending && (
              <Button className="ml-auto" size="sm" variant="outline" onClick={() => onChange(action)}>
                {actionLabel(action)}
              </Button>
            )}
          </div>
          {pending && (
            <p className="rounded bg-idpxyz-activeItem p-2">
              计划于 {formatInstant(pending.effectiveFrom)} {pending.status === 'ENABLED' ? '启用' : '停用'}，生效前不可重复操作。
            </p>
          )}
          {current ? <Audit entry={current} names={names} /> : scope.asOf && <p className="text-idpxyz-breadcrumb">尚无已生效的登记。</p>}
          {history.length > 0 && (
            <details>
              <summary className="cursor-pointer text-idpxyz-accent">变更历史（{history.length}）</summary>
              {history.map((entry) => (
                <div key={entry.revision} className="mt-2 border-l-2 border-idpxyz-border pl-3">
                  <strong>
                    第 {entry.revision} 次 · {entry.status === 'ENABLED' ? '启用' : '停用'}
                    {entry === current ? '（当前）' : compareEnablementTimes(entry.effectiveFrom, scope.asOf ?? '') > 0 ? '（待生效）' : ''}
                  </strong>
                  <Audit entry={entry} names={names} />
                </div>
              ))}
            </details>
          )}
        </section>
        {row.currencies.length > 0 && (
          <section className="space-y-2">
            <h3 className="type-section font-semibold">法定货币</h3>
            <CurrencyLinks row={row} onCurrency={onCurrency} writable={writable} />
          </section>
        )}
        <section className="space-y-2">
          <h3 className="type-section font-semibold">关联数据</h3>
          <CountryImpact rows={[row]} />
        </section>
        <section className="space-y-2">
          <h3 className="type-section font-semibold">基本信息与地址规范</h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
            <dt>大洲</dt>
            <dd>{regionLabel(row.region)}</dd>
            <dt>国家组</dt>
            <dd>{row.groups.map(groupName).join('、') || '无'}</dd>
            <dt>三位代码</dt>
            <dd>
              <CopyCode code={row.alpha3} />
            </dd>
            <dt>数字代码</dt>
            <dd>
              <CopyCode code={row.numeric} />
            </dd>
            <dt>电话区号</dt>
            <dd>{row.callingCode ? callingCodeText(row.callingCode) : '没有独立区号'}</dd>
            <dt>邮编</dt>
            <dd>{postalRuleText(row.postal)}</dd>
          </dl>
          {row.userAssigned && <p>这是承运商与邮政通行的写法，未经 ISO 正式分配。</p>}
          <p className="text-idpxyz-breadcrumb">邮编与省州写法仅作填写提示。业务覆盖范围请在「服务区域」中查看。</p>
          {subdivisions}
        </section>
        <TechnicalDetails
          rows={[
            { label: '两位代码', value: row.code },
            { label: '区域码', value: row.region },
            ...(row.postal.pattern ? [{ label: '邮编格式（正则）', value: row.postal.pattern }] : []),
            ...(row.subdivisionKind ? [{ label: '省州叫法码', value: row.subdivisionKind }] : []),
            ...(current ? [{ label: '登记账号', value: current.registeredBy }] : []),
          ]}
        />
      </div>
    </div>
  );
}
