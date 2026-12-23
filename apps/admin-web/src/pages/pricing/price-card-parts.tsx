// 价卡几处共用的摆法：收费内容怎么念、逐格问题表、批准与发布的答复。
import { ReloginButton } from '../../auth/ReloginButton';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import type { PriceCardOverlap, PriceCardProblem } from './api';
import type { FeeItem, PriceCardContentView, ReferenceRow } from './price-card-content';
import type { DraftActionNote } from './price-card-import';
import { PriceCardOverlapNotice } from './PriceCardOverlapNotice';

const sectionTitle = 'mb-2 type-value font-semibold text-idpxyz-textBright';
export const note = 'type-body text-idpxyz-breadcrumb';

function Lines({ lines }: { lines: readonly string[] }) {
  return (
    <>
      {lines.map((line, index) => (
        <p key={`${index}-${line}`} className={index === 0 ? undefined : 'mt-0.5'}>
          {line}
        </p>
      ))}
    </>
  );
}

function FeeItemRow({ item }: { item: FeeItem }) {
  const unsupported = item.kind === 'unsupported';
  return (
    <tr className="border-b border-idpxyz-border align-top last:border-b-0" data-kind={item.kind}>
      <th scope="row" className="px-2 py-2 text-left font-medium text-idpxyz-textBright">
        {item.name}
      </th>
      <td className="px-2 py-2 text-idpxyz-text">
        <Lines lines={item.how} />
        {unsupported && item.raw !== undefined ? (
          <details className="mt-1">
            <summary className="cursor-pointer select-none text-idpxyz-breadcrumb hover:text-idpxyz-text">查看原文</summary>
            <pre className="mt-1 max-h-48 overflow-auto rounded border border-idpxyz-border bg-idpxyz-sidebar p-2 font-mono type-caption leading-snug">
              {JSON.stringify(item.raw, null, 2)}
            </pre>
          </details>
        ) : null}
      </td>
      <td className="px-2 py-2 text-idpxyz-text">
        {item.when.length > 0 ? <Lines lines={item.when} /> : <span className={note}>—</span>}
        {item.notes.length > 0 ? (
          <div className="mt-0.5 text-idpxyz-breadcrumb">
            <Lines lines={item.notes} />
          </div>
        ) : null}
      </td>
    </tr>
  );
}

function FeeItemsTable({ items }: { items: readonly FeeItem[] }) {
  return (
    <div className="overflow-x-auto rounded border border-idpxyz-border">
      <table className="w-full min-w-[420px] type-body">
        <thead className="bg-idpxyz-sidebar text-left text-idpxyz-breadcrumb">
          <tr className="border-b border-idpxyz-border">
            <th scope="col" className="w-[20%] px-2 py-1.5 font-medium">费用</th>
            <th scope="col" className="w-[42%] px-2 py-1.5 font-medium">怎么收</th>
            <th scope="col" className="w-[38%] px-2 py-1.5 font-medium">什么时候收</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <FeeItemRow key={item.key} item={item} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ReferenceList({ rows }: { rows: readonly ReferenceRow[] }) {
  return (
    <ul className="space-y-2">
      {rows.map((row) => (
        <li key={`${row.kindLabel}:${row.name}`} className="rounded border border-idpxyz-border px-3 py-2 type-body">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="rounded bg-idpxyz-hover px-1.5 py-0.5 text-idpxyz-breadcrumb">{row.kindLabel}</span>
            <span className="font-mono text-idpxyz-textBright">{row.name}</span>
            {/* 有对应的管理台页面才跳；目录今天没有页面，只显示。 */}
            {row.target === 'reference-series' ? (
              <a href="#/reference-series" className="ml-auto text-idpxyz-accent hover:underline focus-visible:underline">
                去「汇率与燃油费率」查看
              </a>
            ) : null}
          </div>
          {row.usedFor.map((line) => (
            <p key={line} className="mt-0.5 text-idpxyz-breadcrumb">
              {line}
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}

/**
 * 一张价卡的内容怎么念：费用项表、重量规则、不接收的情形、引用的参考数据。详情栏与价卡编辑器的预览共用这一份摆法，
 * 所以编辑器里预览到的和保存后详情栏里看到的是同一个样子。
 */
export function PriceCardViewSections({ view }: { view: PriceCardContentView }) {
  return (
    <div className="space-y-5">
      {view.unsupportedCount > 0 ? (
        <p role="note" className="rounded border border-idpxyz-border border-l-2 border-l-[color:var(--ds-status-warning-fg)] px-3 py-2 type-body text-idpxyz-text">
          有 {view.unsupportedCount} 项这版管理台暂不支持展示，已在下表里标出并附上原文；它们是这张卡的收费规则，不是没有。
        </p>
      ) : null}

      <section aria-label="费用项">
        <h3 className={sectionTitle}>费用项</h3>
        <FeeItemsTable items={view.feeItems} />
      </section>

      {view.weightRule !== null || view.amountRounding !== null ? (
        <section aria-label="重量规则">
          <h3 className={sectionTitle}>重量规则</h3>
          {view.weightRule !== null ? <p className="type-body leading-5 text-idpxyz-text">{view.weightRule}</p> : null}
          {view.amountRounding !== null ? <p className="mt-1 type-body leading-5 text-idpxyz-text">{view.amountRounding}。</p> : null}
        </section>
      ) : null}

      {view.refusals.length > 0 ? (
        <section aria-label="不接收的情形">
          <h3 className={sectionTitle}>不接收的情形</h3>
          <ul className="space-y-1 type-body text-idpxyz-text">
            {view.refusals.map((refusal) => (
              <li key={`${refusal.clause}:${refusal.when}`}>
                {refusal.when}时不接收<span className="text-idpxyz-breadcrumb">（条款：{refusal.clause}）</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {view.references.length > 0 ? (
        <section aria-label="引用的参考数据">
          <h3 className={sectionTitle}>引用的参考数据</h3>
          <ReferenceList rows={view.references} />
        </section>
      ) : null}
    </div>
  );
}

const noteClass: Record<DraftActionNote['tone'], string> = {
  answered: 'text-idpxyz-text',
  unconfigured: 'text-idpxyz-textMuted',
  refused: 'text-idpxyz-textMuted',
  problem: 'text-idpxyz-danger',
};

/** 一次批准或发布的答复，连同适用期重叠提示。提示不改那一句结果。 */
export function DraftActionFeedback({
  note,
  overlaps,
  direction,
}: {
  note: DraftActionNote;
  overlaps?: readonly PriceCardOverlap[];
  direction?: string;
}) {
  return (
    <>
      <p className={noteClass[note.tone]}>
        {note.text}
        {note.tone === 'refused' && note.kind === 'loginRequired' ? <ReloginButton size="inline" /> : null}
      </p>
      {note.tone === 'answered' || note.tone === 'problem' ? <TechnicalDetails rows={note.technical} className="mt-1" /> : null}
      <PriceCardOverlapNotice overlaps={overlaps} direction={direction} />
    </>
  );
}

/** 逐格问题表：导入时与没通过检查的草稿上同一种摆法。 */
export function ProblemTable({ problems }: { problems: PriceCardProblem[] }) {
  if (problems.length === 0) return null;
  return (
    <table className="w-full text-left type-body leading-4">
      <thead className="text-idpxyz-textMuted">
        <tr>
          <th className="py-1 pr-3 font-normal">工作表</th>
          <th className="py-1 pr-3 font-normal">行</th>
          <th className="py-1 pr-3 font-normal">列</th>
          <th className="py-1 font-normal">问题</th>
        </tr>
      </thead>
      <tbody>
        {problems.map((problem, index) => (
          <tr key={`${problem.sheet}-${problem.row}-${problem.column}-${problem.code}-${index}`}>
            <td className="py-1 pr-3 font-mono">{problem.sheet}</td>
            <td className="py-1 pr-3 font-mono">{problem.row}</td>
            <td className="py-1 pr-3 font-mono">{problem.column}</td>
            {/* 问题码不上屏，悬停可见：对接模板规则时要它。 */}
            <td className="py-1" title={problem.code}>
              {problem.message}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
