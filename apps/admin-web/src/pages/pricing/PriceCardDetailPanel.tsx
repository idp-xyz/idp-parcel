import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { OperatorRefusalNote, SectionError, TechnicalDetails, httpRows } from '../../components/states';
import { StatusPill } from '../../components/StatusPill';
import { isOperatorRefusal } from '../../auth/access-refusal';
import { priceCardPurposeLabels, priceDirectionLabels } from '../../vocabulary/price-card';
import { CurrencyLabel } from '../refdata-labels';
import { formatInstant } from '../moment';
import { Fact, FactStrip, InstantRange } from '../party/detail-primitives';
import { priceCardPeriodEnd, priceCardPeriodEndNotes } from './price-card-list';
import { problemNote } from './presentation';
import { cutPriceCardSuccessor, downloadPriceCardSpreadsheet, listPriceCards, readPriceCardWorkbook, retirePriceCardVersion, type PriceCardContentFoundBody, type PriceCardRecord } from './api';
import { priceCardListConditions } from './price-card-list';
import { closureActionFor, closureAnswerNote } from './price-card-closure';
import { loadAgreementsPinning, loadAgreementsUsingPlan, type PinningAgreements, type PlanUses } from '../party/purchase-plan-pin';
import { priceCardUseLine } from './price-card-use';
import { PinningSourcingsNote } from '../channel-selection/PinningSourcingsNote';
import { LineCostPinsNote } from '../network/LineCostPinsNote';
import { NotRepresentable, workbookAsNewVersion } from './card-form/workbook-to-form';
import type { CardFormState } from './card-form/model';
import {
  amountRoundingMissingWarning,
  parsePriceCardContent,
  priceCardStatus,
  priceCardStatusLabel,
  type FeeItem,
  type PriceCardContentView,
  type ReferenceRow,
} from './price-card-content';
import { usePriceCardContent } from './use-price-card-content';
import { useChargeCodeCatalogue } from './use-charge-code-catalogue';
import { QuotationSendForm } from './QuotationSendForm';
import { servedProductsLabel, servedProductsText } from './service-products';
import { transportNote } from '../catalogue-view';

// 价格表工作台的详情栏：点开一张价卡，直接看到它有哪些费用项、每项怎么收、什么时候收，不用靠试算一个个试。
// 内容来自价卡内容读口（GET /pricing-price-cards/content）原样交出的规范化文档，翻成人话在 price-card-content.ts；
// 这里只摆。系统引用（方案标识、规范化版本、内容摘要、各引用标识、登记责任方）收进底部的「技术详情」。
//
// 读不到如实显示，不画成空：未配置、没有授予、查无、本构建读不了的格式各说各的话。读到的文档里有看不懂的结构，
// 在费用项表里标「这一项暂不支持展示」并带原文折叠，页头另提示一句——不是这张卡没有这些收费。

const sectionTitle = 'mb-2 type-value font-semibold text-idpxyz-textBright';
const note = 'type-body text-idpxyz-breadcrumb';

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
      </td>
      <td className="px-2 py-2 text-idpxyz-breadcrumb">
        {item.notes.length > 0 ? <Lines lines={item.notes} /> : <span>—</span>}
      </td>
    </tr>
  );
}

function FeeItemsTable({ items }: { items: readonly FeeItem[] }) {
  return (
    <div className="overflow-x-auto rounded border border-idpxyz-border">
      <table className="w-full min-w-[560px] type-body">
        <thead className="bg-idpxyz-sidebar text-left text-idpxyz-breadcrumb">
          <tr className="border-b border-idpxyz-border">
            <th scope="col" className="w-[19%] px-2 py-1.5 font-medium">费用</th>
            <th scope="col" className="w-[33%] px-2 py-1.5 font-medium">怎么收</th>
            <th scope="col" className="w-[28%] px-2 py-1.5 font-medium">什么时候收</th>
            <th scope="col" className="w-[20%] px-2 py-1.5 font-medium">备注</th>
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

function Content({ body, view }: { body: PriceCardContentFoundBody; view: PriceCardContentView }) {
  const technical = [
    { label: '方案标识', value: body.planId },
    { label: '版本', value: body.planVersion },
    { label: '规范化版本', value: body.canonicalization },
    { label: '内容摘要', value: body.contentDigest },
    ...view.technicalRefs,
    ...view.references.map((reference) => ({ label: reference.kindLabel, value: reference.name })),
    { label: '登记时间', value: formatInstant(body.registeredAt) },
    { label: '登记责任方', value: body.publicationApprover },
    ...(body.publicationBasis ? [{ label: '发布依据', value: body.publicationBasis }] : []),
  ];
  return (
    <div className="space-y-5">
      <PriceCardViewSections view={view} />
      <TechnicalDetails rows={technical} />
    </div>
  );
}

function Body({
  answer,
  view,
  retry,
}: {
  answer: ReturnType<typeof usePriceCardContent>['answer'];
  view: PriceCardContentView | null;
  retry: () => void;
}): ReactNode {
  if (answer === null) return <p className={note}>正在读取价卡内容…</p>;
  if (answer.kind === 'unconfigured') {
    return (
      <p className={note}>
        暂时读不到价卡内容：接入渠道还没有配置。这不代表这张价卡没有收费规则；配置好之后再看这一栏。
      </p>
    );
  }
  if (isOperatorRefusal(answer)) return <OperatorRefusalNote kind={answer.kind} what="价卡内容" className={note} />;
  if (answer.kind === 'callerProblem') {
    return (
      <div className={note}>
        <p>调用方式问题：{problemNote(answer.code)}</p>
        <TechnicalDetails rows={httpRows(answer.status, answer.code)} />
      </div>
    );
  }
  if (answer.kind === 'noAnswer') {
    return (
      <SectionError
        title="服务端没有形成答案"
        description={problemNote(answer.code)}
        technical={httpRows(answer.status, answer.code)}
        onRetry={retry}
      />
    );
  }
  if (answer.kind === 'transport') {
    return <SectionError title="没有读到数据" description={transportNote(answer.message)} onRetry={retry} />;
  }
  switch (answer.body.outcome) {
    case 'NOT_FOUND':
      return <p className={note}>没有查到这一版价卡登记的内容。列表里有这一行而这里查无，请刷新列表后再看。</p>;
    case 'CANONICALIZATION_UNSUPPORTED':
      return (
        <p className={note}>
          这一版价卡是按另一种内部格式保存的，当前版本的管理台读不了它的内容。这不代表它没有收费规则；升级到支持该格式的版本后再看。
        </p>
      );
    case 'PRICE_CARD_CONTENT_FOUND':
      return view === null ? null : <Content body={answer.body} view={view} />;
  }
}

/** 币种与单位格：「人民币（CNY） · 千克」。内容没读到时诚实地写原因，不留空。 */
export function PriceCardUnits({ row }: { row: PriceCardRecord }) {
  const { answer } = usePriceCardContent(row);
  const view = useParsedView(answer);
  if (answer === null) return <span className="text-idpxyz-breadcrumb">读取中…</span>;
  if (view === null) return <span className="text-idpxyz-breadcrumb">未读到</span>;
  return (
    <span className="whitespace-nowrap">
      <CurrencyLabel code={view.header.currency} /> · {view.header.weightUnit}
    </span>
  );
}

function useParsedView(answer: ReturnType<typeof usePriceCardContent>['answer']): PriceCardContentView | null {
  // 费用名称取「费用代码」目录：目录读回后重新念一遍，名称才换成租户起的。
  const catalogue = useChargeCodeCatalogue();
  return useMemo(() => {
    if (answer === null || answer.kind !== 'outcome' || answer.body.outcome !== 'PRICE_CARD_CONTENT_FOUND') return null;
    return parsePriceCardContent(answer.body.document);
  }, [answer, catalogue]);
}

export function PriceCardDetailPanel({
  row,
  mayWrite,
  onClose,
  onRevise,
  onClosed,
  closureNote,
  onClosureNote,
}: {
  row: PriceCardRecord;
  mayWrite: boolean;
  onClose: () => void;
  onRevise: (revision: { state: CardFormState; fromVersion: string }) => void;
  /** 收尾（截止或退役）落下之后目录页跟着重取列表：旧版的状态胶囊与本面板的入口都要跟着册上走。 */
  onClosed?: () => void;
  /** 目录页替本面板垫着的那句收尾答复：重取会把面板卸了重挂，面板自己的 state 垫不过去，由页面垫。 */
  closureNote?: string | null;
  onClosureNote?: (note: string | null) => void;
}) {
  const { answer, retry } = usePriceCardContent(row);
  const view = useParsedView(answer);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [siblings, setSiblings] = useState<PriceCardRecord[] | null>(null);
  const [closing, setClosing] = useState(false);
  const [reference, setReference] = useState('');
  // 收尾之前要看见：此刻在用的供应商协议里锁定着这一版的那几份，收尾后它们之下的采购评价会答未配置。只提示，不拦。
  const [pinning, setPinning] = useState<PinningAgreements | 'unread' | null>(null);
  useEffect(() => {
    if (!closing) return;
    let live = true;
    setPinning(null);
    void loadAgreementsPinning(row.planId, row.planVersion).then((answer) => {
      if (live) setPinning(answer.kind === 'outcome' ? answer.body : 'unread');
    });
    return () => {
      live = false;
    };
  }, [closing, row.planId, row.planVersion]);
  // 成本价卡平时也说谁在用：「生效中」只说选得到，没有协议约定的卡不会按它算成本（price-card-use.ts）。
  const [uses, setUses] = useState<PlanUses | 'unread' | null>(null);
  useEffect(() => {
    if (row.direction !== 'BUY') return;
    let live = true;
    setUses(null);
    void loadAgreementsUsingPlan(row.planId).then((answer) => {
      if (live) setUses(answer.kind === 'outcome' ? answer.body : 'unread');
    });
    return () => {
      live = false;
    };
  }, [row.direction, row.planId]);
  const useLine = row.direction === 'BUY' ? priceCardUseLine(uses) : null;
  const reloadSiblings = useCallback(async () => {
    const answer = await listPriceCards(priceCardListConditions(row.planId, 'ALL'));
    setSiblings(answer.kind === 'outcome' ? answer.body.cards.filter((card) => card.planId === row.planId) : []);
  }, [row.planId]);
  useEffect(() => {
    if (mayWrite) void reloadSiblings();
  }, [mayWrite, reloadSiblings]);
  const action = useMemo(() => (siblings === null ? null : closureActionFor(row, siblings, new Date())), [siblings, row]);
  const statusCode = priceCardStatus(row, new Date());
  const status = priceCardStatusLabel(statusCode);
  const roundingWarning = amountRoundingMissingWarning(view, statusCode);
  const direction = priceDirectionLabels[row.direction] ?? row.direction;
  const purpose = priceCardPurposeLabels[row.purpose] ?? row.purpose;
  const products = servedProductsText(row.direction, row.serviceProducts);

  const revise = async () => {
    setBusy(true);
    setNotice(null);
    const answer = await readPriceCardWorkbook(row.planId, row.planVersion);
    setBusy(false);
    if (answer.kind !== 'outcome') {
      setNotice(answer.kind === 'transport' ? answer.message : '这张卡的工作簿没有读回来');
      return;
    }
    if (answer.body.outcome !== 'WORKBOOK' || answer.body.workbook === undefined) {
      setNotice(answer.body.conclusion ?? '这张卡交不回可编辑的工作簿');
      return;
    }
    try {
      onRevise({ state: workbookAsNewVersion(answer.body.workbook), fromVersion: row.planVersion });
    } catch (error) {
      if (error instanceof NotRepresentable) {
        setNotice(`表单表达不了这张卡（${error.message}）。可以下载电子表格再改。`);
        return;
      }
      throw error;
    }
  };

  const download = async () => {
    setBusy(true);
    setNotice(null);
    const answer = await downloadPriceCardSpreadsheet(row.planId, row.planVersion);
    setBusy(false);
    if (answer.kind === 'file') {
      const url = URL.createObjectURL(answer.blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = answer.fileName;
      link.click();
      URL.revokeObjectURL(url);
      return;
    }
    if (answer.kind === 'outcome') {
      const body = answer.body as { conclusion?: string };
      setNotice(body.conclusion ?? '这张卡交不回电子表格');
      return;
    }
    setNotice(answer.kind === 'transport' ? answer.message : '电子表格没有下载下来');
  };

  const submitClosure = async () => {
    if (action === null) return;
    setBusy(true);
    setNotice(null);
    const payload = {
      planId: row.planId,
      version: row.planVersion,
      successorVersion: action.successor.planVersion,
      reference: reference.trim(),
    };
    const answer = action.kind === 'cut' ? await cutPriceCardSuccessor(payload) : await retirePriceCardVersion(payload);
    setBusy(false);
    if (answer.kind !== 'outcome') {
      setNotice(answer.kind === 'transport' ? answer.message : '收尾没有落下来');
      return;
    }
    const note = closureAnswerNote(action.kind, answer.body);
    setNotice(note);
    onClosureNote?.(note);
    setClosing(false);
    setReference('');
    await reloadSiblings();
    onClosed?.();
  };

  return (
    <div className="flex h-full w-full flex-col bg-idpxyz-bg" aria-label={`价卡 ${row.planId}`}>
      <div className="space-y-2 border-b border-idpxyz-border px-5 pb-3 pt-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="break-all type-title font-semibold text-idpxyz-textBright">{row.planId}</h2>
              <span className="rounded bg-idpxyz-hover px-1.5 py-0.5 type-body font-medium text-idpxyz-breadcrumb">版本 {row.planVersion}</span>
              <StatusPill label={status.label} tone={status.tone} />
            </div>
            <p className="mt-0.5 type-body text-idpxyz-breadcrumb">
              {direction} · {purpose} · 适用范围 {row.scope}
            </p>
            {products !== null ? (
              <p className="mt-0.5 break-all type-body text-idpxyz-breadcrumb">
                {servedProductsLabel} {products}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {mayWrite ? (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void revise()}>
                改出新版
              </Button>
            ) : null}
            {mayWrite && action !== null && !closing ? (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setNotice(null);
                  setClosing(true);
                }}
              >
                {action.kind === 'cut' ? '后继截止' : '退役'}
              </Button>
            ) : null}
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void download()}>
              下载电子表格
            </Button>
            <Button
              className="shrink-0 text-idpxyz-breadcrumb"
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label="关闭详情"
              title="关闭（Esc）"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
        {notice ?? closureNote ? (
          <p role="status" className="type-body text-idpxyz-text">
            {notice ?? closureNote}
          </p>
        ) : null}
      </div>

      <FactStrip>
        <Fact label="币种">{view ? <CurrencyLabel code={view.header.currency} /> : '—'}</Fact>
        <Fact label="重量单位">{view ? view.header.weightUnit : '—'}</Fact>
        <Fact label="计价口径">{view ? view.header.aggregation : '—'}</Fact>
        {view?.header.shipmentWeightAggregation ? <Fact label="票级计价重量">{view.header.shipmentWeightAggregation}</Fact> : null}
        {view?.header.shipmentWeightRoundingPoint ? <Fact label="进位发生在">{view.header.shipmentWeightRoundingPoint}</Fact> : null}
        <Fact label="适用期">
          <InstantRange from={row.effectiveFrom} to={priceCardPeriodEnd(row)?.at} />
          {priceCardPeriodEndNotes[priceCardPeriodEnd(row)?.cause ?? 'PERIOD']}
        </Fact>
      </FactStrip>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {useLine !== null ? (
          <p
            role="note"
            className={
              useLine.warn
                ? 'mb-4 rounded border border-idpxyz-border border-l-2 border-l-[color:var(--ds-status-warning-fg)] px-3 py-2 type-body text-idpxyz-text'
                : 'mb-4 type-body text-idpxyz-breadcrumb'
            }
          >
            {useLine.text}
          </p>
        ) : null}
        {roundingWarning !== null ? (
          <p role="note" className="mb-4 rounded border border-idpxyz-border border-l-2 border-l-[color:var(--ds-status-warning-fg)] px-3 py-2 type-body text-idpxyz-text">
            {roundingWarning}
          </p>
        ) : null}
        {closing && action !== null ? (
          <div className="mb-4 rounded border border-idpxyz-border bg-idpxyz-sidebar px-4 py-3">
            <p className="type-value font-semibold text-idpxyz-textBright">
              {action.kind === 'cut' ? '后继截止' : '退役'}：{row.planId} {row.planVersion} 让位给 {action.successor.planVersion}
            </p>
            <p className="mt-1 type-body text-idpxyz-breadcrumb">
              {action.kind === 'cut'
                ? `${row.planVersion} 用到 ${formatInstant(action.successor.effectiveFrom)} 为止，此后由 ${action.successor.planVersion} 接上。写入后不能撤回。`
                : `两版同一天起算，所以 ${row.planVersion} 从提交这一刻起整版不再用，由 ${action.successor.planVersion} 接上。已经算出的费用不变，写入后不能撤回。`}
            </p>
            <PinningAgreementsNote pinning={pinning} version={row.planVersion} />
            <PinningSourcingsNote kind="buyPlan" objectId={row.planId} version={row.planVersion} />
            <LineCostPinsNote planId={row.planId} version={row.planVersion} successor={action.successor.planVersion} />
            <label className="mt-2 block type-caption text-idpxyz-textMuted">
              依据
              <input
                className="mt-0.5 w-full rounded border border-idpxyz-border bg-transparent px-2 py-1 type-body text-idpxyz-text"
                value={reference}
                onChange={(event) => setReference(event.target.value)}
                placeholder="做出这个决定的依据，例如决议或工单编号"
              />
            </label>
            <div className="mt-2 flex gap-2">
              <Button variant="default" size="sm" disabled={busy || reference.trim() === ''} onClick={() => void submitClosure()}>
                {action.kind === 'cut' ? '确认截止' : '确认退役'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setClosing(false);
                  setNotice(null);
                }}
              >
                取消
              </Button>
            </div>
          </div>
        ) : null}
        <Body answer={answer} view={view} retry={retry} />
        {row.direction === 'SELL' && mayWrite ? (
          <QuotationSendForm
            lane="REGISTERED_PRICE_CARD"
            planId={row.planId}
            planVersion={row.planVersion}
            contentDigest={row.contentDigest}
          />
        ) : null}
      </div>
    </div>
  );
}

/** 收尾预览里那一句：在用协议里锁定着这一版的有哪些。读不到时照实说读不到，不说成「没有」。 */
function PinningAgreementsNote({ pinning, version }: { pinning: PinningAgreements | 'unread' | null; version: string }) {
  if (pinning === null) return <p className="mt-1 type-body text-idpxyz-textMuted">正在查哪些供应商协议锁定着这一版…</p>;
  if (pinning === 'unread') return <p className="mt-1 type-body text-idpxyz-textMuted">没查到供应商协议，收尾前请自己到供应商与采购核一遍有没有锁定这一版的。</p>;
  if (pinning.agreements.length === 0) {
    return (
      <p className="mt-1 type-body text-idpxyz-breadcrumb">
        在用的供应商协议里没有锁定 {version} 的{pinning.truncated ? '（只查了一页，可能不止）' : ''}；随价卡调价的协议收尾后自动认后继。
      </p>
    );
  }
  return (
    <div className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 type-body text-idpxyz-text">
      <p>
        这几份在用的供应商协议锁定着 {version}，收尾后它们之下的采购评价会答「未配置」，要给协议发新版本改约定的价卡
        {pinning.truncated ? '（只查了一页，可能不止这些）' : ''}：
      </p>
      <ul className="mt-1 list-disc pl-5 font-mono">
        {pinning.agreements.map((agreement) => (
          <li key={`${agreement.objectId}@${agreement.version}`}>
            {agreement.objectId}@{agreement.version}
          </li>
        ))}
      </ul>
    </div>
  );
}
