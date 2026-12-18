import { useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { X } from 'lucide-react';
import { selectClass } from '../party/PublicationFormFields';
import type { CurrencyRecord, EnablementRecord } from './api';
import { currencySelection } from './currency-model';
import { ReferenceDialog } from './ReferenceDialogs';

export function CurrencySelection({
  rows,
  selected,
  apply,
  records,
  asOf,
  close,
}: {
  rows: CurrencyRecord[];
  selected: ReadonlySet<string>;
  records: ReadonlyMap<string, EnablementRecord>;
  asOf: string;
  apply: (selection: Set<string>) => void;
  close: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [chosen, setChosen] = useState(new Set(selected));
  const { codes, invalid, duplicates, retired, pending } = currencySelection(draft, rows, records, asOf);
  const next = new Set([...chosen, ...codes]);
  const repeated = [...duplicates, ...codes.filter((code) => chosen.has(code))];
  const selectedRows = rows.filter((row) => next.has(row.code));
  const enabled = selectedRows.filter((row) => records.get(row.code)?.standing === 'ENABLED');
  return (
    <ReferenceDialog
      title="批量选择币种"
      close={close}
      footer={
        <Button
          disabled={!!invalid.length || (!selected.size && !next.size)}
          onClick={() => {
            apply(next);
            close();
          }}
        >
          应用选择（{next.size}）
        </Button>
      }
    >
      <label className="block space-y-1">
        <span>粘贴三位币种代码，支持逗号、空格和换行</span>
        <textarea
          autoFocus
          rows={3}
          placeholder="USD, JPY, CAD, GBP"
          className={selectClass}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      {invalid.length > 0 && (
        <p role="alert" className="break-all">
          无法识别 {invalid.join('、')}，请修改或移除后再应用。
        </p>
      )}
      {repeated.length > 0 && <p>已合并重复代码 {repeated.join('、')}</p>}
      {retired.length > 0 && <p>已撤销，已跳过 {retired.join('、')}</p>}
      {pending.length > 0 && <p>已有待生效计划，已跳过 {pending.join('、')}</p>}
      {enabled.length > 0 && <p>已启用 {enabled.map((row) => row.code).join('、')}，仅可停用。</p>}
      <div className="flex items-center justify-between">
        <strong>已选预览（{next.size}）</strong>
        {!!next.size && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setChosen(new Set());
              setDraft('');
            }}
          >
            清空
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {selectedRows.map((row) => (
          <button
            key={row.code}
            aria-label={'移除' + row.nameZh}
            className="flex items-center gap-1 rounded bg-idpxyz-activeItem px-2 py-1 text-idpxyz-textBright"
            onClick={() => {
              const remaining = new Set(chosen);
              remaining.delete(row.code);
              setChosen(remaining);
              setDraft([...codes.filter((code) => code !== row.code), ...invalid, ...retired, ...pending].join(', '));
            }}
          >
            {row.nameZh} {row.code} <X size={13} />
          </button>
        ))}
      </div>
      <p className="text-idpxyz-breadcrumb">仅更新勾选。启用和停用需分别确认。</p>
    </ReferenceDialog>
  );
}

export function CurrencyHelp({ close }: { close: () => void }) {
  return (
    <ReferenceDialog title="币种使用说明" close={close}>
      <p>币种代码、符号和标准小数位由系统维护。已启用的币种可用于收款账户、价卡、结算政策等新登记，具体以业务表单为准。</p>
      <p>已启用的国家和地区用于推荐币种。你也可以选择其他现行币种。已主动停用的币种不会重新推荐。</p>
      <p>币种与国家、汇率单独配置。停用保留历史金额，撤销的币种可查历史，不能重新启用。</p>
      <p>按 / 搜索币种代码、数字码、名称、符号或国家。多个币种可能共用同一符号，请核对三位代码。</p>
      <p>表头全选只影响当前结果。切换筛选保留勾选，提交前可查看并移除筛选外的选择。批量操作逐项生效。</p>
    </ReferenceDialog>
  );
}
