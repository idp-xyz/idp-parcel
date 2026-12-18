import { useState, type ReactNode } from 'react';
import { Button, Dialog, DialogContent, Input } from '@idpxyz/ui-primitives';
import { X } from 'lucide-react';
import { currentOperatorId } from '../../auth/oidc';
import { selectClass } from '../party/PublicationFormFields';
import { listEnablements, registerImmediateChange, type CountryRecord, type EnablementKind } from './api';
import { actionLabel, enablementByCode, enablementOutcomeNote, sourceProblem, type EnablementAction } from './enablement';
import { changeSource, parseCodes, currencyReasons, reasons, reconcile, type EnablementIntent } from './enablement-model';
import { CurrencyImpact } from './CurrencyDetail';
import { CountryImpact } from './CountryDetail';

export function ReferenceDialog({
  title,
  children,
  footer,
  close,
  busy,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  close: () => void;
  busy?: boolean;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent size="md" aria-label={title} className="w-[min(94vw,38rem)] max-w-[94vw] p-5">
        <div className="flex max-h-[78vh] flex-col gap-4 type-body">
          <h2 className="type-title font-semibold">{title}</h2>
          <div className="min-h-0 space-y-3 overflow-auto pr-1">{children}</div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={close}>
              {footer ? '取消' : '关闭'}
            </Button>
            {footer}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function CountryHelp({ close }: { close: () => void }) {
  return (
    <ReferenceDialog title="国家和地区使用说明" close={close}>
      <p>目录由系统维护。本页的启用、停用只改变本公司新登记或修订时可用的国家和地区。</p>
      <p>
        登记公司主体、往来单位、资料、注册号类型及服务区域时需选择已启用的国家和地区。新增或更换仓库地址国家、商品申报原产国时也会校验。停用保留既有记录。
      </p>
      <p>币种需单独启用。启用国家和地区不会开通运输线路、服务区域或清关业务。</p>
      <p>用 / 聚焦搜索，可查中英文名称、两位或三位代码、数字码、电话区号和币种。用方向键浏览，Esc 关闭详情。</p>
      <p>表头全选只覆盖当前结果。切换筛选会保留选择，提交前可查看、移除跨筛选选中的项目。批量操作逐项生效。</p>
    </ReferenceDialog>
  );
}

export function CountrySelection({
  rows,
  selected,
  apply,
  close,
}: {
  rows: CountryRecord[];
  selected: ReadonlySet<string>;
  apply: (codes: Set<string>) => void;
  close: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [chosen, setChosen] = useState(new Set(selected));
  const { codes, duplicates, invalid } = parseCodes(draft, rows);
  const next = new Set([...chosen, ...codes]);
  const repeated = [...duplicates, ...codes.filter((code) => chosen.has(code))];
  return (
    <ReferenceDialog
      title="批量选择国家和地区"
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
        <span>粘贴两位或三位国家代码，支持逗号、空格和换行</span>
        <textarea
          autoFocus
          rows={3}
          placeholder="CN, SG, US, GB"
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
      {repeated.length > 0 && <p className="break-all">已合并重复代码 {repeated.join('、')}</p>}
      <div className="flex items-center justify-between">
        <strong>已选预览（{next.size}）</strong>
        {!!next.size && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setDraft('');
              setChosen(new Set());
            }}
          >
            清空
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {rows
          .filter((row) => next.has(row.code))
          .map((row) => (
            <button
              className="flex items-center gap-1 rounded bg-idpxyz-activeItem px-2 py-1 text-idpxyz-textBright"
              key={row.code}
              aria-label={'移除' + row.nameZh}
              onClick={() => {
                const remaining = new Set(chosen);
                remaining.delete(row.code);
                setChosen(remaining);
                setDraft([...codes.filter((code) => code !== row.code), ...invalid].join(', '));
              }}
            >
              {row.nameZh} {row.code} <X size={13} />
            </button>
          ))}
      </div>
      <p className="text-idpxyz-breadcrumb">仅更新勾选范围，不会自动启用或停用。</p>
    </ReferenceDialog>
  );
}

type Item = Pick<CountryRecord, 'code' | 'nameZh'>;
export interface ChangePlan {
  kind: EnablementKind;
  action: EnablementAction;
  targets: { row: Item; revision: number }[];
  hidden: number;
  skipped: number;
  initial: boolean;
}

type Result = { intent: EnablementIntent; state: 'unknown' | 'retry' | 'conflict'; message: string };

export function EnablementChangeDialog({
  plan,
  close,
  refresh,
  writable,
  stale,
}: {
  stale?: boolean;
  plan: ChangePlan;
  close: () => void;
  refresh: (done: string[], summary: string) => void;
  writable: boolean;
}) {
  const { targets, action, kind } = plan;
  const currency = kind === 'CURRENCY';
  const [impactState, setImpactState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [acknowledged, setAcknowledged] = useState(false);
  const awaitingImpact = currency && action === 'DISABLE' && (impactState === 'loading' || (impactState === 'failed' && !acknowledged));
  const options = currency ? currencyReasons : reasons;
  const verb = actionLabel(action);
  const [reason, setReason] = useState(plan.initial && action === 'ENABLE' ? '系统初始化' : '');
  const [note, setNote] = useState('');
  const [progress, setProgress] = useState('');
  const [results, setResults] = useState<Result[]>([]);
  const source = changeSource(reason, note);
  const busy = !!progress;
  const retry = results.filter((result) => result.state === 'retry');
  const unknown = results.filter((result) => result.state === 'unknown');
  const initial = results.length === 0;
  const rows = targets.map(({ row }) => row);
  const nameOf = (row: Item) => row.nameZh + ' ' + row.code;
  const title = verb + (rows.length === 1 ? nameOf(rows[0]) : rows.length + (currency ? ' 个币种' : ' 个国家和地区'));

  async function execute() {
    const intents: EnablementIntent[] = initial
      ? targets.map(({ row, revision }) => ({ code: row.code, revision, status: action === 'ENABLE' ? 'ENABLED' : 'DISABLED', source }))
      : retry.map((result) => result.intent);
    const errors = new Map<string, string>();
    if (unknown.length === 0) {
      for (const [index, intent] of intents.entries()) {
        setProgress('正在' + verb + ' ' + (index + 1) + ' / ' + intents.length + ' · ' + intent.code);
        const answer = await registerImmediateChange(kind, intent).catch(() => ({ kind: 'transport' as const, message: '连接中断' }));
        const outcome = enablementOutcomeNote(answer, action);
        if (!outcome.landed) errors.set(intent.code, outcome.text);
      }
    }
    setProgress('正在核对实际状态…');
    const read = await listEnablements(kind).catch(() => null);
    const operator = await currentOperatorId().catch(() => null);
    const actual = read?.kind === 'outcome' ? enablementByCode(read.body.enablements) : null;
    const remaining: Result[] = results.filter((result) => result.state === 'conflict');
    const done: string[] = [];
    for (const intent of unknown.length ? unknown.map((item) => item.intent) : intents) {
      if (!actual) {
        remaining.push({ intent, state: 'unknown', message: '尚未核实结果，请先重新核对。' });
        continue;
      }
      const state = reconcile(intent, actual.get(intent.code), operator);
      if (state === 'done') done.push(intent.code);
      else
        remaining.push({
          intent,
          state,
          message: state === 'conflict' ? '已有其他变更，请关闭后核对历史。' : (errors.get(intent.code) ?? '尚未生效，可重试。'),
        });
    }
    setProgress('');
    setResults(remaining);
    refresh(
      done,
      '已' + verb + ' ' + (rows.length - remaining.length) + ' 项' + (remaining.length ? '，待处理 ' + remaining.length + ' 项' : ''),
    );
    if (remaining.length === 0) close();
  }

  return (
    <ReferenceDialog
      title={title}
      close={close}
      busy={busy}
      footer={
        initial || unknown.length || retry.length ? (
          <Button
            disabled={
              busy ||
              (initial && (stale || awaitingImpact)) ||
              (!writable && !unknown.length) ||
              !reason ||
              !!sourceProblem(source) ||
              (reason === '其他' && !note.trim())
            }
            onClick={execute}
          >
            {busy ? (
              <span role="status">{progress}</span>
            ) : initial ? (
              '确认' + verb
            ) : unknown.length ? (
              '重新核对'
            ) : (
              '仅重试失败项（' + retry.length + '）'
            )}
          </Button>
        ) : undefined
      }
    >
      {rows.length > 1 && <div className="max-h-32 overflow-auto rounded bg-idpxyz-editor p-3">{rows.map(nameOf).join('、')}</div>}
      {initial && stale && <p role="alert">启用状态已变化，请关闭并重新核对。</p>}
      {plan.hidden > 0 && <p role="alert">本次包含 {plan.hidden} 项当前筛选外的选择，请核对完整名单。</p>}
      {plan.skipped > 0 && <p>另有 {plan.skipped} 项状态无需变更或已有计划，已跳过。</p>}
      <p>
        {currency
          ? action === 'ENABLE'
            ? '按服务器时间立即生效。可用于收款账户、价卡、结算等新登记。汇率需单独配置。'
            : '停用后将限制涉及该币种的新增或修订，包括收款账户、价卡、结算政策、商品申报及分户账等。保留已有记录和历史金额，不会自动换币或停用关联国家。'
          : action === 'ENABLE'
            ? '按服务器时间立即生效，可用于新登记和修订。币种及运输线路仍需分别配置。'
            : '确认后立即限制新登记及相关修订，包括主体、往来单位、资料、注册号类型、服务区域以及新增或更换的仓库地址国家和商品原产国。既有记录保留。'}
      </p>
      {action === 'DISABLE' && (
        <section className="space-y-2">
          <h3 className="font-semibold">关联数据</h3>
          {currency ? <CurrencyImpact codes={rows.map((row) => row.code)} onRead={setImpactState} /> : <CountryImpact rows={rows} />}
          {currency && impactState === 'failed' && (
            <label className="flex gap-2">
              <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
              未能核对关联数据，我仍决定继续停用
            </label>
          )}
        </section>
      )}
      <label className="block space-y-1">
        <span>{verb}原因（必选）</span>
        <select className={selectClass} required disabled={busy || !initial} value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="">请选择原因</option>
          {options[action].map((item) => (
            <option key={item}>{item}</option>
          ))}
        </select>
      </label>
      <label className="block space-y-1">
        <span>补充说明或单据编号（{reason === '其他' ? '必填' : '选填'}）</span>
        <Input
          value={note}
          disabled={busy || !initial}
          onChange={(e) => setNote(e.target.value)}
          placeholder="可填写具体原因或关联单据编号"
        />
      </label>
      <p className="text-idpxyz-breadcrumb">原因和说明合计 {[...source].length} / 200 字，将保存在变更历史中。</p>
      {sourceProblem(source) && <p role="alert">合计内容超过 200 字，请精简后再提交。</p>}
      {!initial && (
        <div role="alert" className="space-y-1">
          <strong>
            已{verb} {rows.length - results.length} 项，待处理 {results.length} 项
          </strong>
          {results.map(({ intent, message }) => (
            <p key={intent.code}>
              {rows.find((row) => row.code === intent.code)?.nameZh} {intent.code} · {message}
            </p>
          ))}
        </div>
      )}
    </ReferenceDialog>
  );
}
