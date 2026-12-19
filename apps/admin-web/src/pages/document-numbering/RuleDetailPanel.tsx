import { useEffect, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { X } from 'lucide-react';
import { primaryActionClass } from '../../components/primary-action';
import { checkAlgorithmShortWords } from '../../vocabulary/document-numbering';
import { formatInstant } from '../moment';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { CopyCode } from '../reference-data/ReferenceStatus';
import { readSeries, type UsagePage, type ApiResult, type RuleVersionRecord } from './api';
import { checkAlgorithmOf, registrantWords, ruleHistoryOf, usageViewOf, type RuleRow, type RuleDraft } from './rows';
import { TemplateParts } from './TemplateParts';
import { field, link } from './ChangeFields';
import { pendingVersions, sequenceWarning, widthOf } from './planning';
import { versionLabel } from './TimeZoneDialog';

function Usage({ row, at }: { row: RuleRow; at: string }) {
  const [period, filterPeriod] = useState('');
  const [issuer, filterIssuer] = useState('');
  const [series, filterSeries] = useState('');
  const [offset, page] = useState(0);
  const [attempt, retry] = useState(0);
  const key = JSON.stringify([row.code, at, period, series, issuer, offset, attempt]);
  const [data, set] = useState<{ key: string; answer: ApiResult<UsagePage> }>();
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const answer = await readSeries(row.code, period.trim().replace(/-/g, ''), series.trim(), offset, issuer.trim());
      if (!cancelled) set({ key, answer });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key]);
  const answer = data?.key === key ? data.answer : null;
  const body = answer?.kind === 'outcome' && answer.body.outcome === 'SERIES_USAGE' ? answer.body : null;
  const entries = body ? usageViewOf({ ...row.record, usage: body.usage }).rows : [];
  return (
    <section className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <label>
          周期
          <input
            className={field}
            placeholder="例如 2026-12 或 20261203"
            value={period}
            onChange={(e) => {
              filterPeriod(e.target.value);
              page(0);
            }}
          />
        </label>
        <label>
          号段
          <input
            className={field}
            placeholder="代码或号段关键字"
            value={series}
            onChange={(e) => {
              filterSeries(e.target.value);
              page(0);
            }}
          />
        </label>
        <label className="col-span-2">
          开立方
          <input
            className={field}
            placeholder="客户、网点或仓库代码"
            value={issuer}
            onChange={(e) => {
              filterIssuer(e.target.value);
              page(0);
            }}
          />
        </label>
      </div>
      {issuer && <p className="text-idpxyz-breadcrumb">查询开立方使用过的号段，显示整段用量。升级前未记录的开立方无法检索。</p>}
      <p className="text-idpxyz-breadcrumb">
        按最近使用时间排列，流水含已跳过的空号。预计值不预留号码。
        {row.record.dateTimeZone.source === 'ISSUER_BUSINESS_TIME_ZONE'
          ? '开立方的周期取决于自身时区，请按对应周期查询。'
          : '本期按公司编号时区判断。'}
      </p>
      {!answer ? (
        <p role="status">正在查询…</p>
      ) : !body ? (
        <p role="alert">
          用量读取失败。
          <button className={link} onClick={() => retry((n) => n + 1)}>
            重试
          </button>
        </p>
      ) : entries.length === 0 ? (
        <p>未找到符合条件的流水记录。</p>
      ) : (
        entries.map((item) => {
          const known = item.current && row.record.dateTimeZone.source !== 'ISSUER_BUSINESS_TIME_ZONE';
          const warning = sequenceWarning(row.template, item.nextSequence ?? item.lastSequence);
          return (
            <div key={item.key} className="space-y-1.5 border-b border-idpxyz-border pb-3">
              <div className="flex flex-wrap justify-between gap-1">
                <strong>
                  {item.periodWords} {known ? '· 本期' : ''}
                </strong>
                <span className="break-all">{item.seriesWords || '不分号段'}</span>
              </div>
              <p className="break-all">最近实际编号　{item.lastNumber ? <CopyCode code={item.lastNumber} label="编号" /> : '未记录'}</p>
              <p className="tabular-nums">
                已用至 {item.lastSequence}　{known && '预计下一个流水 ' + item.nextSequence}
              </p>
              <p className="text-idpxyz-breadcrumb">{formatInstant(item.lastIssuedAt)}</p>
              {warning && known && <p className="text-idpxyz-danger">{warning}</p>}
            </div>
          );
        })
      )}
      {(offset > 0 || body?.more) && (
        <div className="flex items-center justify-between">
          <Button size="sm" variant="outline" disabled={!offset} onClick={() => page(offset - 20)}>
            上一页
          </Button>
          <span>第 {offset / 20 + 1} 页</span>
          <Button size="sm" variant="outline" disabled={!body?.more} onClick={() => page(offset + 20)}>
            下一页
          </Button>
        </div>
      )}
    </section>
  );
}

function draftOf(version: RuleVersionRecord): RuleDraft {
  return {
    template: version.template,
    startSequence: version.startSequence ?? 1,
    checkAlgorithm: checkAlgorithmOf(version.checkAlgorithm),
  };
}

export function RuleDetailPanel({
  row,
  at,
  mayWrite,
  edit,
  zone,
  withdraw,
  close,
}: {
  row: RuleRow;
  at: string;
  mayWrite: boolean;
  edit: (draft: RuleDraft) => void;
  zone: () => void;
  withdraw: (at: string) => void;
  close: () => void;
}) {
  const [tab, select] = useState('当前规则');
  const names = useOperatorNames();
  const history = ruleHistoryOf(row.record, at);
  const next = pendingVersions(row.record.versions, at)[0];
  const width = widthOf(row.template);
  const copy = (draft: RuleDraft) => (
    <button className={link} onClick={() => edit(draft)}>
      复制为新规则
    </button>
  );
  return (
    <div className="flex h-full min-w-0 flex-col bg-idpxyz-bg type-body text-idpxyz-text">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
        <div>
          <h2 className="type-title font-semibold text-idpxyz-textBright">{row.type.name}</h2>
          <p className="text-idpxyz-breadcrumb">
            {row.area} · {row.source === 'PRODUCT_DEFAULT' ? '产品默认' : '本公司规则'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {mayWrite && (
            <Button size="sm" className={primaryActionClass} onClick={() => edit(row)}>
              修改编号规则
            </Button>
          )}
          <Button size="icon" variant="ghost" aria-label="关闭详情" onClick={close}>
            <X size={17} />
          </Button>
        </div>
      </div>
      <div className="flex gap-4 border-b border-idpxyz-border px-5">
        {['当前规则', '流水使用情况', '变更历史'].map((name) => (
          <button
            key={name}
            aria-pressed={name === tab}
            className="border-b-2 border-transparent py-2 aria-pressed:border-idpxyz-accent aria-pressed:text-idpxyz-accent"
            onClick={() => select(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <div key={tab} className="min-h-0 flex-1 space-y-4 overflow-auto p-5">
        {tab === '当前规则' ? (
          <>
            {row.dateZone.withoutNumber && (
              <div className="flex flex-wrap justify-between gap-1 rounded bg-idpxyz-activeItem p-3">
                新开单据暂不带号，后续不补号。
                {mayWrite && (
                  <button className={link} onClick={zone}>
                    设置编号时区
                  </button>
                )}
              </div>
            )}
            <div className="space-y-2 rounded-md border border-idpxyz-border bg-idpxyz-editor p-3">
              <p className="text-idpxyz-breadcrumb">编号示例</p>
              {row.sample ? (
                <div className="break-all type-value">
                  <CopyCode label="示例" code={row.sample} />
                </div>
              ) : (
                <span>暂无公司时区示例</span>
              )}
              <div>
                <TemplateParts template={row.template} documentType={row.code} />
              </div>
              <p className="text-idpxyz-breadcrumb">按起始流水展示，实际开单时可能续号或跳号。</p>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-3 [&_dd]:type-value">
              <dt>重置周期</dt>
              <dd>{row.reset.short}</dd>
              <dt>起始流水号</dt>
              <dd>{row.startSequence}</dd>
              <dt>流水位数</dt>
              <dd>{width ? '至少 ' + width + ' 位，超出后请核对编号长度' : '按格式生成'}</dd>
              <dt>校验位</dt>
              <dd>{checkAlgorithmShortWords[row.checkAlgorithm]}</dd>
              <dt>编号时区</dt>
              <dd>{row.dateZone.sentence}</dd>
              <dt>生效时间</dt>
              <dd>{row.effectiveFrom ? formatInstant(row.effectiveFrom) : '产品默认'}</dd>
            </dl>
            {next && (
              <div className="space-y-2 rounded border border-idpxyz-border p-3">
                <p>待生效 · {formatInstant(next.effectiveFrom)}</p>
                <TemplateParts template={next.template} documentType={row.code} />
                <p>
                  起始流水 {row.startSequence} → {next.startSequence ?? 1}　校验位 {checkAlgorithmShortWords[row.checkAlgorithm]} →{' '}
                  {checkAlgorithmShortWords[checkAlgorithmOf(next.checkAlgorithm)]}
                </p>
                <button className={link} onClick={() => select('变更历史')}>
                  查看全部计划
                </button>
              </div>
            )}
            <button className={link} onClick={() => select('流水使用情况')}>
              查看流水使用情况
            </button>
            <details>
              <summary className={link}>技术详情</summary>
              <p className="mt-2 break-all font-mono">
                {row.code} · {row.template}
              </p>
            </details>
          </>
        ) : tab === '流水使用情况' ? (
          <Usage row={row} at={at} />
        ) : (
          history.map((item) => {
            const v = row.record.versions.find((r) => r.effectiveFrom === item.effectiveFrom);
            const draft = v ? draftOf(v) : { template: row.defaultTemplate, startSequence: 1, checkAlgorithm: 'NONE' as const };
            return (
              <section key={item.key} className="space-y-2 border-b border-idpxyz-border pb-3 break-words">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <strong>
                    {versionLabel[item.standing]} · {item.effectiveFrom ? formatInstant(item.effectiveFrom) : '产品默认'}
                  </strong>
                  {mayWrite && item.standing === 'NOT_YET_EFFECTIVE' && v && (
                    <button className={link} onClick={() => withdraw(v.effectiveFrom)}>
                      撤回计划
                    </button>
                  )}
                </div>
                <TemplateParts template={item.template} documentType={row.code} />
                <p>
                  起始流水 {draft.startSequence} · 校验位 {checkAlgorithmShortWords[draft.checkAlgorithm]}
                </p>
                {v && (
                  <>
                    <p>{v.reason || '未记录变更原因'}</p>
                    <p className="text-idpxyz-breadcrumb">
                      {registrantWords(v.registeredBy, names)} · 登记于 {formatInstant(v.registeredAt)}
                    </p>
                    {v.withdrawal && (
                      <p>
                        撤回　{registrantWords(v.withdrawal.by, names)} · {formatInstant(v.withdrawal.at)} · {v.withdrawal.reason}
                      </p>
                    )}
                  </>
                )}
                {mayWrite && item.standing !== 'IN_FORCE' && copy(draft)}
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
