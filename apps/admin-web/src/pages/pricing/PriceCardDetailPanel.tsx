import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { OperatorRefusalNote, SectionError, TechnicalDetails, httpRows } from '../../components/states';
import { StatusPill } from '../../components/StatusPill';
import { isOperatorRefusal } from '../../auth/access-refusal';
import { priceCardPurposeLabels, priceDirectionLabels } from '../../vocabulary/price-card';
import { CurrencyLabel } from '../refdata-labels';
import { formatInstant } from '../moment';
import { DetailRow, Fact, FactStrip } from '../party/detail-primitives';
import { dayText, untilText } from '../party/party-network';
import { registrationGroup, useUnsavedGuard } from '../party/unsaved-guard';
import { priceCardPeriodEnd, priceCardPeriodEndNotes } from './price-card-list';
import { problemNote } from './presentation';
import { cutPriceCardSuccessor, downloadPriceCardSpreadsheet, listPriceCards, readPriceCardWorkbook, retirePriceCardVersion, type PriceCardContentFoundBody, type PriceCardDraftRow, type PriceCardRecord } from './api';
import { priceCardListConditions } from './price-card-list';
import { linkClass } from '../party/party-workspace-parts';
import { clashOf, clashText, closureActionFor, closureAnswerNote, yieldsToNewer } from './price-card-closure';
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
  type PriceCardContentView,
} from './price-card-content';
import { note, PriceCardViewSections } from './price-card-parts';
import { usePriceCardContent } from './use-price-card-content';
import { useChargeCodeCatalogue } from './use-charge-code-catalogue';
import { QuotationSendForm } from './QuotationSendForm';
import { serviceProductsCollide, servedProductsLabel, servedProductsText } from './service-products';
import { transportNote } from '../catalogue-view';

// 价格表工作台的详情栏：点开一张价卡，直接看到它有哪些费用项、每项怎么收、什么时候收，不用靠试算一个个试。
// 内容来自价卡内容读口（GET /pricing-price-cards/content）原样交出的规范化文档，翻成人话在 price-card-content.ts；
// 这里只摆。系统引用（方案标识、规范化版本、内容摘要、各引用标识、登记责任方）收进底部的「技术详情」。
//
// 读不到如实显示，不画成空：未配置、没有授予、查无、本构建读不了的格式各说各的话。读到的文档里有看不懂的结构，
// 在费用项表里标「这一项暂不支持展示」并带原文折叠，页头另提示一句——不是这张卡没有这些收费。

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

const offline = '没有连上服务，检查网络后再试一次';

export function PriceCardDetailPanel({
  row,
  mayWrite,
  scopeName = (scope) => scope,
  handled,
  person = (reference) => reference,
  startClosing = false,
  onDirty,
  onYield,
  onClose,
  onRevise,
  onClosed,
  closureNote,
  onClosureNote,
}: {
  row: PriceCardRecord;
  mayWrite: boolean;
  scopeName?: (scope: string) => string;
  /** 这一版走过审批的，谁录入、谁批准；直接登记的没有。 */
  handled?: PriceCardDraftRow;
  person?: (reference: string) => string;
  /** 从「旧版让位」过来的：直接打开那一张。 */
  startClosing?: boolean;
  /** 收尾的依据写了还没提交：页面换一张、关右栏之前要先问。 */
  onDirty?: (dirty: boolean, running?: boolean) => void;
  /** 去办旧版让位。 */
  onYield?: (older: PriceCardRecord) => void;
  onClose: () => void;
  onRevise: (state: CardFormState) => void;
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
  const [closing, setClosing] = useState(startClosing);
  const [reference, setReference] = useState('');
  const [quoting, setQuoting] = useState(false);
  const giving = closing && reference.trim() !== '';
  const unsent = giving || quoting;
  useUnsavedGuard(registrationGroup('price-card-closure'), giving);
  const report = useRef(onDirty);
  report.current = onDirty;
  useEffect(() => {
    report.current?.(unsent);
    return () => report.current?.(false);
  }, [unsent]);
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
  const clash = useMemo(() => {
    const found = siblings === null ? undefined : clashOf(siblings, new Date());
    return found && [found.row, found.successor].some((v) => v.planVersion === row.planVersion) ? found : undefined;
  }, [siblings, row]);
  const givesWay = clash?.row.planVersion === row.planVersion ? clash.action : null;
  const action = useMemo(() => givesWay ?? (siblings === null ? null : closureActionFor(row, siblings, new Date())), [givesWay, siblings, row]);
  const yields = action !== null && (action === givesWay || yieldsToNewer(row, action));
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
      setNotice(answer.kind === 'transport' ? offline : '收费内容没有读到，刷新以后再试');
      return;
    }
    if (answer.body.outcome !== 'WORKBOOK' || answer.body.workbook === undefined) {
      setNotice(answer.body.conclusion ?? '这一版在页面上改不了，请下载电子表格改好再导入');
      return;
    }
    try {
      onRevise(workbookAsNewVersion(answer.body.workbook));
    } catch (error) {
      if (error instanceof NotRepresentable) {
        setNotice(`页面表单填不了它的${error.message}。请下载电子表格，改好再导入。`);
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
      setNotice(body.conclusion ?? '这一版导不出电子表格');
      return;
    }
    setNotice(answer.kind === 'transport' ? offline : '电子表格没有下载下来，再试一次');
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
      setNotice(answer.kind === 'transport' ? offline : '没有办成，请重试');
      return;
    }
    const note = closureAnswerNote(action.kind, row.planVersion, answer.body);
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
              {direction} · {purpose} · {scopeName(row.scope)}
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
                {yields ? '让位给' : '停用，改回'} {action.successor.planVersion}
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
          {dayText(row.effectiveFrom)} 起，{untilText(priceCardPeriodEnd(row)?.at)}
          {priceCardPeriodEndNotes[priceCardPeriodEnd(row)?.cause ?? 'PERIOD']}
        </Fact>
      </FactStrip>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {clash && !closing ? (
          <div role="note" className="mb-4 flex items-start justify-between gap-3 rounded border border-idpxyz-border border-l-2 border-l-[color:var(--ds-status-warning-fg)] px-3 py-2 type-body text-idpxyz-text">
            <span>{clashText(clash, new Date())}</span>
            {onYield && mayWrite && clash.action && clash.successor.planVersion === row.planVersion ? (
              <button type="button" className={linkClass + ' shrink-0'} onClick={() => onYield(clash.row)}>
                让 {clash.row.planVersion} 让位
              </button>
            ) : null}
          </div>
        ) : null}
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
              {yields ? `${row.planVersion} 让位给 ${action.successor.planVersion}` : `停用 ${row.planVersion}，改回 ${action.successor.planVersion}`}
            </p>
            <p className="mt-1 type-body text-idpxyz-breadcrumb">
              {action.kind === 'cut'
                ? `${row.planVersion} 用到 ${formatInstant(action.successor.effectiveFrom)}，之后由 ${action.successor.planVersion} 接上。提交后不能撤回。`
                : `${action.successor.planVersion} 起用得不比它晚，所以 ${row.planVersion} 从提交这一刻起整版停用。已经算出的费用不变，提交后不能撤回。`}
            </p>
            {serviceProductsCollide(row.serviceProducts, action.successor.serviceProducts) ? null : (
              <p role="status" className="mt-1 type-body text-[color:var(--ds-status-warning-fg)]">
                两版管的产品不一样：{row.planVersion} 停下以后，{action.successor.planVersion} 管不到的产品就没有价了。
              </p>
            )}
            <PinningAgreementsNote pinning={pinning} version={row.planVersion} />
            <PinningSourcingsNote kind="buyPlan" objectId={row.planId} version={row.planVersion} />
            <LineCostPinsNote planId={row.planId} version={row.planVersion} successor={action.successor.planVersion} />
            <label className="mt-2 block type-caption text-idpxyz-textMuted">
              依据
              <input
                className="mt-0.5 w-full rounded border border-idpxyz-border bg-transparent px-2 py-1 type-body text-idpxyz-text"
                value={reference}
                onChange={(event) => setReference(event.target.value)}
                placeholder="凭什么换，如调价通知、工单编号"
              />
            </label>
            <div className="mt-2 flex gap-2">
              <Button variant="default" size="sm" disabled={busy || reference.trim() === ''} onClick={() => void submitClosure()}>
                {yields ? '确认让位' : '确认停用'}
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
          <details className="mt-5 rounded-lg border border-idpxyz-border px-3 py-2">
            <summary className="cursor-pointer type-body font-medium text-idpxyz-text">按这一版给客户报价</summary>
            <QuotationSendForm lane="REGISTERED_PRICE_CARD" planId={row.planId} planVersion={row.planVersion} contentDigest={row.contentDigest} onDirty={setQuoting} />
          </details>
        ) : null}
        {handled ? (
          <dl className="mt-5 rounded-lg border border-idpxyz-border px-3" aria-label="经手">
            <DetailRow label="录入">
              {person(handled.submitter)}，{formatInstant(handled.submittedAt)}
            </DetailRow>
            {handled.approver ? (
              <DetailRow label="批准">
                {person(handled.approver)}
                {handled.approvedAt ? `，${formatInstant(handled.approvedAt)}` : ''}
              </DetailRow>
            ) : null}
            {handled.publishedAt ? <DetailRow label="发布">{formatInstant(handled.publishedAt)}</DetailRow> : null}
          </dl>
        ) : null}
      </div>
    </div>
  );
}

/** 让位之前那一句：在用协议里锁定着这一版的有哪些。读不到时照实说读不到，不说成「没有」。 */
function PinningAgreementsNote({ pinning, version }: { pinning: PinningAgreements | 'unread' | null; version: string }) {
  if (pinning === null) return <p className="mt-1 type-body text-idpxyz-textMuted">正在查哪些供应商协议锁定着这一版…</p>;
  if (pinning === 'unread') return <p className="mt-1 type-body text-idpxyz-textMuted">没查到供应商协议，换之前请自己到供应商与采购核一遍有没有锁定这一版的。</p>;
  if (pinning.agreements.length === 0) {
    return (
      <p className="mt-1 type-body text-idpxyz-breadcrumb">
        在用的供应商协议里没有锁定 {version} 的{pinning.truncated ? '（只查了一页，可能不止）' : ''}；跟着价卡调价的协议，换了以后自动按接它的那一版算。
      </p>
    );
  }
  return (
    <div className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 type-body text-idpxyz-text">
      <p>
        这几份在用的供应商协议锁定着 {version}，换了以后走它们的单算不出成本，要给协议发新版本、改约定的价卡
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
