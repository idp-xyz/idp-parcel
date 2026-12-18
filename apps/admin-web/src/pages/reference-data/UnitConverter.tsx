import { useId, useState } from 'react';
import { ArrowDownUp, ArrowLeftRight, Copy } from 'lucide-react';
import { useToast } from '@idpxyz/ui-theme-runtime';
import type { UnitRecord } from './api';
import { ReferenceDialog } from './ReferenceDialogs';
import { shortUnitName, unitCategoryLabel } from './rows';
import { convertQuantity, quantityProblem, type ConvertedQuantity } from './unit-convert';
import { chooseTarget, unitFamily, unitPairs, unitTargets } from './unit-options';

export interface ConversionDraft {
  from: string;
  to?: string;
  amount: string;
}

function unitName(row: UnitRecord) {
  return shortUnitName(row.nameZh) + ' (' + row.symbol + ')';
}

function CopyResult({ value, symbol }: { value: ConvertedQuantity; symbol: string }) {
  const { addToast } = useToast();
  const text = (value.exact ? '' : '≈ ') + value.text + ' ' + symbol;
  return (
    <button
      type="button"
      className="inline-flex shrink-0 items-center gap-1 text-idpxyz-accent hover:underline"
      aria-label={'复制结果 ' + text}
      title={'复制 ' + text}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          addToast({ type: 'success', title: '已复制换算结果' });
        } catch {
          addToast({ type: 'error', title: '未能访问剪贴板，请手动复制结果' });
        }
      }}
    >
      <Copy size={13} aria-hidden="true" />
      复制
    </button>
  );
}

const field =
  'h-9 min-w-0 w-full rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 text-idpxyz-textBright focus:outline-none focus:ring-1 focus:ring-idpxyz-accent';
const rowStyle = 'grid grid-cols-[minmax(0,1fr)_minmax(0,43%)] items-center gap-2';

export function UnitConverter({
  rows,
  source,
  draft,
  onChange,
  quick = false,
}: {
  rows: UnitRecord[];
  source: UnitRecord;
  draft: ConversionDraft;
  onChange: (next: ConversionDraft) => void;
  quick?: boolean;
}) {
  const id = useId();
  const problem = quantityProblem(draft.amount);
  const targets = unitTargets(source, rows);
  const target = chooseTarget(source, rows, draft.to);
  if (!target) return <p>此类别暂无其他可换算的单位。</p>;
  const result = convertQuantity(draft.amount, source, target);
  const message = problem ?? (!draft.amount.trim() ? '输入数值后显示结果。' : !result ? '换算系数不可用，请刷新目录。' : null);
  const sources = rows.filter(
    (row) =>
      (quick || row.category === source.category) &&
      (unitFamily(row.code) === unitFamily(source.code) ? row.code === source.code : row.code === unitFamily(row.code)),
  );
  const option = (row: UnitRecord) => (
    <option key={row.code} value={row.code}>
      {unitName(row)}
    </option>
  );
  const swap = () => onChange({ ...draft, from: target.code, to: source.code });
  const others = targets.filter((row) => row.code !== target.code);
  return (
    <section aria-label="同类单位换算" className="space-y-3 type-body text-idpxyz-text">
      <div className="space-y-2 rounded-md border border-idpxyz-border bg-idpxyz-editor p-3">
        <div className="flex items-center justify-between gap-2">
          <label className="font-medium" htmlFor={id}>
            输入数值
          </label>
          <span className="text-idpxyz-breadcrumb">{unitCategoryLabel(source.category)}</span>
        </div>
        <div className={rowStyle}>
          <input
            id={id}
            inputMode="decimal"
            autoComplete="off"
            aria-invalid={!!problem}
            aria-describedby={message ? id + '-note' : undefined}
            value={draft.amount}
            placeholder="例如 12.5"
            className={field + ' font-mono type-value tabular-nums aria-[invalid=true]:border-idpxyz-danger'}
            onChange={(e) => onChange({ ...draft, amount: e.target.value })}
          />
          <select
            aria-label="来源单位"
            className={field}
            value={source.code}
            onChange={(e) => {
              const from = e.target.value;
              if (from === target.code) swap();
              else onChange({ ...draft, from, to: target.code });
            }}
          >
            {quick
              ? [...new Set(sources.map((u) => u.category))].map((category) => (
                  <optgroup key={category} label={unitCategoryLabel(category)}>
                    {sources.filter((row) => row.category === category).map(option)}
                  </optgroup>
                ))
              : sources.map(option)}
          </select>
        </div>
        {message && (
          <p id={id + '-note'} role={problem ? 'alert' : 'status'} className={problem ? 'text-idpxyz-danger' : 'text-idpxyz-breadcrumb'}>
            {message}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="font-medium">换算结果</span>
            {result && <span className="text-idpxyz-breadcrumb">{result.exact ? '精确值' : '约值 · 6 位有效数字'}</span>}
          </div>
          <button
            type="button"
            className="inline-flex items-center gap-1 text-idpxyz-accent hover:underline"
            onClick={swap}
            title="交换来源和目标单位，保留输入的数值"
          >
            <ArrowDownUp size={14} aria-hidden="true" />
            交换单位
          </button>
        </div>
        <div className={rowStyle}>
          <output
            aria-label="换算结果"
            aria-live="polite"
            className="min-w-0 break-all font-mono type-value font-semibold tabular-nums text-idpxyz-textBright"
          >
            {result && (
              <>
                {result.exact ? '= ' : '≈ '}
                {result.text} <span className="sr-only">{target.symbol}</span>
              </>
            )}
          </output>
          <select aria-label="目标单位" className={field} value={target.code} onChange={(e) => onChange({ ...draft, to: e.target.value })}>
            {targets.map(option)}
          </select>
        </div>
        {result && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-idpxyz-breadcrumb">复制时包含单位{!result.exact ? '和约等号' : ''}</span>
            <CopyResult value={result} symbol={target.symbol} />
          </div>
        )}
      </div>
      {result && others.length > 0 && (
        <div>
          <h3 className="mb-1 font-medium text-idpxyz-textBright">其他换算结果</h3>
          <table className="w-full table-fixed type-body" aria-label="其他换算结果">
            <tbody>
              {others.map((row) => {
                const value = convertQuantity(draft.amount, source, row);
                return (
                  <tr key={row.code} className="border-t border-idpxyz-border">
                    <th scope="row" className="w-[39%] py-2 text-left font-normal">
                      <button
                        className="text-left text-idpxyz-accent hover:underline"
                        title="设为目标单位"
                        onClick={() => onChange({ ...draft, to: row.code })}
                      >
                        {unitName(row)}
                      </button>
                    </th>
                    <td className="break-all py-2 text-right font-mono tabular-nums text-idpxyz-textBright">
                      {value ? (value.exact ? '= ' : '≈ ') + value.text : '无法换算'}
                    </td>
                    <td className="w-14 text-right">{value && <CopyResult value={value} symbol={row.symbol} />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function QuickConversion({ rows, close, initial }: { rows: UnitRecord[]; close: () => void; initial: ConversionDraft }) {
  const [draft, change] = useState(initial);
  const source = rows.find((row) => row.code === draft.from) ?? rows[0];
  const pairs = unitPairs(rows);
  const target = chooseTarget(source, rows, draft.to);
  return (
    <ReferenceDialog title="单位换算" close={close}>
      <div className="space-y-2">
        <h3 className="font-medium text-idpxyz-textBright">常用换算</h3>
        <div className="flex flex-wrap gap-1.5">
          {pairs.map(([a, b]) => {
            const forward = unitFamily(source.code) === a.code && target?.code === b.code;
            const reverse = unitFamily(source.code) === b.code && target?.code === a.code;
            return (
              <button
                type="button"
                key={a.code + '-' + b.code}
                aria-pressed={forward || reverse}
                aria-label={a.symbol + ' 与 ' + b.symbol + ' 互换'}
                title={unitName(a) + ' 与 ' + unitName(b)}
                className="inline-flex items-center gap-1 rounded border border-idpxyz-border px-2.5 py-1 hover:bg-idpxyz-activeItem aria-pressed:border-idpxyz-accent aria-pressed:bg-idpxyz-activeItem aria-pressed:text-idpxyz-accent"
                onClick={() => change({ ...draft, from: forward ? b.code : a.code, to: forward ? a.code : b.code })}
              >
                {a.symbol}
                <ArrowLeftRight size={12} aria-hidden="true" />
                {b.symbol}
              </button>
            );
          })}
        </div>
      </div>
      <UnitConverter quick rows={rows} source={source} draft={draft} onChange={change} />
      <p className="text-idpxyz-breadcrumb">交换单位会保留输入的数值。换算仅供核对，计费重量和进位按价卡执行。</p>
    </ReferenceDialog>
  );
}
