import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@idpxyz/ui-primitives';
import { feedbackFor } from '../../components/action-feedback';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneText } from '../../components/status-tone';
import { listBusinessParties, type BusinessPartyRecord } from '../party/api';
import { useNumberedVersion } from '../party/use-version-numbering';
import { numberedVersion } from '../party/version-numbering';
import { listCurrencies, type CurrencyRecord } from '../reference-data/api';
import { selectableCurrencies } from '../reference-data/enabled-codes';
import { SupplierPartyOptions } from './SupplierPartyOptions';
import {
  findSupplierBillReceptions,
  listSettlementCharges,
  readSupplierBillNumbering,
  receiveSupplierBill,
  registryConditions,
  type ApiResult,
  type SupplierBillReceptionRecord,
  type SupplierBillReceptionResponseBody,
  type SupplierExpectedCostRecord,
} from './api';
import { instantToLocalInput, localInputToInstant } from './dispute-forms';
import { expectedCostOptionHint, expectedCostOptionLabel } from './expected-cost-picker';
import { formatMoney } from './ops-ui';
import { newClaimId } from './supplier-bill-audit';
import { adjustmentsAsExpectedCosts, listSupplierCostAdjustments, mergeCostsByVersion } from './supplier-cost-adjustments';
import {
  billCurrencyScale,
  billLabel,
  billNumberingKey,
  billNumberingKeyParts,
  billVersionNote,
  billVersionProblem,
  claimedMinorOf,
  classificationChoices,
  currentExpectedCosts,
  hasReceptionProblems,
  linesForSupplier,
  NO_EXPECTED_COST,
  receptionAnswerText,
  receptionPayload,
  receptionProblems,
  receptionSettled,
  unrecordedSupplierCount,
  type ReceptionDraft,
  type ReceptionLineDraft,
} from './supplier-bills';
import { useFeeItemNames } from './use-fee-item-names';

// 「登记供应商账单」任务式表单（ADR-0340 决定一；票 document-numbering/11）：照供应商来件逐格录一份账单，并逐行说清对的是哪一笔
// 预期成本、对上了没有。按 UC-SA-004 输入语义收：供应商、开给本公司哪个主体、供应商的账单号与版本、账期、币种、收到的时间、
// 各行金额与依据；被追加的原账单可缺。供应商的账单号单放一格交给服务端，按外部标识记、按（供应商，账单号）查重（ADR-0357
// 决定一）；主张标识是内部标识，页面在表单开出来时随机生成一个，同一家供应商的同一个账单号已登记过就沿用那一份的，不让人填。
// 版本也不让人填：它说的是这个账单号第几次来件，服务端数得出来（api.ts 的 readSupplierBillNumbering），表单照它答的版本与主张送，
// 并在这个号已经登记过时当场说出来——不等交上去才答版本冲突。
// 入口按「供应商账单接收」授予收起，在页面里判（ADR-0315）。

const fieldClass =
  'w-full rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 py-1.5 type-body text-idpxyz-text focus:border-idpxyz-accent focus:outline-none';

function Field({ label, problem, children, className }: { label: string; problem?: string | null; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className ?? ''}`}>
      <span className="mb-0.5 block type-caption text-idpxyz-textMuted">{label}</span>
      {children}
      {problem ? <span className={`mt-0.5 block type-caption ${statusToneText.warning}`}>{problem}</span> : null}
    </label>
  );
}

const emptyLine = (): ReceptionLineDraft => ({ expected: '', classification: '', claimed: '', feeItem: '', basis: '' });

const emptyDraft = (): Omit<ReceptionDraft, 'receivedAt'> & { receivedLocal: string } => ({
  supplier: '',
  legalEntity: '',
  billNumber: '',
  // 版本是系统排的，这一格不作数；送出去的是排号答的那个。
  version: '',
  period: '',
  currency: '',
  receivedLocal: instantToLocalInput(new Date()),
  supplementsClaim: '',
  lines: [emptyLine()],
});

interface Catalogues {
  parties: BusinessPartyRecord[];
  currencies: CurrencyRecord[];
  costs: SupplierExpectedCostRecord[];
  problem: string | null;
}

/**
 * 表单要的几本册：往来单位、币种、供应商预期成本与人工登记的成本（公司主体由页面读好传进来）。哪本读不到就如实说，不拿空表
 * 冒充「没有」。人工登记的与预期成本并进同一张表：账单行点名哪一样，交上去的都是那一格版本标识。
 */
function useReceptionCatalogues(open: boolean): Catalogues | null {
  const [catalogues, setCatalogues] = useState<Catalogues | null>(null);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setCatalogues(null);
    // 预期成本册按页答，这里只取第一页：页外的那几版在这张表单里选不到。人工登记的这里取近的那些，选定供应商之后表单按它再取一次。
    void Promise.all([
      listBusinessParties(),
      listCurrencies(),
      listSettlementCharges(registryConditions('supplier-expected-cost')),
      listSupplierCostAdjustments(),
    ]).then(([parties, currencies, costs, adjustments]) => {
      if (cancelled) return;
      const failed = [
        parties.kind === 'outcome' ? null : `往来单位（${feedbackFor(parties, '读取').text}）`,
        currencies.kind === 'outcome' ? null : `币种（${feedbackFor(currencies, '读取').text}）`,
        costs.kind === 'outcome' ? null : `供应商预期成本（${feedbackFor(costs, '读取').text}）`,
        adjustments.kind === 'outcome' ? null : `人工登记的成本（${feedbackFor(adjustments, '读取').text}）`,
      ].filter((item): item is string => item !== null);
      setCatalogues({
        parties: parties.kind === 'outcome' ? parties.body.parties.filter((party) => !party.deactivatedAt) : [],
        currencies: currencies.kind === 'outcome' ? selectableCurrencies(currencies.body.currencies) : [],
        costs: [
          ...(costs.kind === 'outcome' ? costs.body.costs : []),
          ...(adjustments.kind === 'outcome' ? adjustmentsAsExpectedCosts(adjustments.body.rows) : []),
        ],
        problem: failed.length > 0 ? `读不到${failed.join('、')}，这几格没法选。` : null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [open]);
  return catalogues;
}

function ReceptionForm({
  catalogues,
  legalEntities,
  bills,
  onReceived,
}: {
  catalogues: Catalogues;
  legalEntities: readonly { id: string; name: string }[];
  bills: readonly SupplierBillReceptionRecord[];
  onReceived: (claim: string, version: string) => void;
}) {
  // 费用项目按目录上的名称显示：名表读回时重绘。
  useFeeItemNames();
  const [draft, setDraft] = useState(emptyDraft);
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState<{ result: ApiResult<SupplierBillReceptionResponseBody>; billNumber: string } | null>(null);
  // 这张表单的新主张标识：开出来时定下，重发与改正后再交都用它，网络重发落回同一份；再登一张时换新的。
  const [freshClaim, setFreshClaim] = useState(() => newClaimId(new Date(), Math.random().toString(36).slice(2)));

  // 人工登记的成本，查看口不带筛选只交回近的那些：选定供应商之后按它再取一次，这家登过的那几笔才都选得到。
  const [ownAdjustments, setOwnAdjustments] = useState<{ supplier: string; costs: SupplierExpectedCostRecord[]; problem: string | null }>({
    supplier: '',
    costs: [],
    problem: null,
  });
  useEffect(() => {
    const supplier = draft.supplier;
    if (supplier === '') return;
    let cancelled = false;
    void listSupplierCostAdjustments('', supplier).then((result) => {
      if (cancelled) return;
      setOwnAdjustments({
        supplier,
        costs: result.kind === 'outcome' ? adjustmentsAsExpectedCosts(result.body.rows) : [],
        problem:
          result.kind === 'outcome' ? null : `读不到这家供应商人工登记的成本（${feedbackFor(result, '读取').text}），能选的只有近的那些。`,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [draft.supplier]);
  const ownAdjustmentsCurrent = ownAdjustments.supplier === draft.supplier;
  const costs = useMemo(
    () => mergeCostsByVersion(catalogues.costs, ownAdjustmentsCurrent ? ownAdjustments.costs : []),
    [catalogues.costs, ownAdjustments.costs, ownAdjustmentsCurrent],
  );
  const costsByVersion = useMemo(() => new Map(costs.map((cost) => [cost.version, cost])), [costs]);
  const options = useMemo(() => currentExpectedCosts(costs, draft.currency, draft.supplier), [costs, draft.currency, draft.supplier]);
  const unrecorded = useMemo(() => unrecordedSupplierCount(costs, draft.currency), [costs, draft.currency]);
  // 被追加的原账单：列表当前那一页上这家供应商的那几份，加上按账单号在全册里找到的页外那几份（同一份只留一个）。别的页上的
  // 原账单不在上面，靠下面那一格去找（findSupplierBillReceptions）。
  const [found, setFound] = useState<SupplierBillReceptionRecord[]>([]);
  const [lookup, setLookup] = useState('');
  const [lookupNote, setLookupNote] = useState<string | null>(null);
  const supplementOptions = [...bills, ...found]
    .filter((bill) => bill.supplier === draft.supplier)
    .filter((bill, index, all) => all.findIndex((other) => other.claim === bill.claim) === index);
  const supplierName = (id: string) => catalogues.parties.find((party) => party.partyId === id)?.partyName ?? id;
  const findOriginal = async () => {
    const number = lookup.trim();
    if (draft.supplier === '' || number === '') return;
    // 先按账单号册找；票 11 期间录的旧主张没进账单号册，再按「供应商/账单号」形的主张标识找一次。
    let result = await findSupplierBillReceptions({ supplier: draft.supplier, supplierBillNumber: number });
    if (result.kind === 'outcome' && result.body.receptions.length === 0) {
      result = await findSupplierBillReceptions({ supplier: draft.supplier, claim: `${draft.supplier}/${number}` });
    }
    if (result.kind !== 'outcome') {
      setLookupNote(`没有找出来：${feedbackFor(result, '检索').text}`);
      return;
    }
    const hits = result.body.receptions;
    setFound((current) => [...current, ...hits]);
    if (hits.length > 0) {
      set('supplementsClaim', hits[0].claim);
      setLookupNote(`找到了，已选上账单 ${billLabel(hits[0])}（${hits[0].period}）。`);
    } else {
      setLookupNote(`这家供应商没有账单号是 ${number} 的账单。账单号逐字比，区分大小写。`);
    }
  };
  // 排号从不暂停：登记过后这张表单换成结果，再登一张时清空重来。答复里的主张记在 holders 里，按排号的键取。
  const numberingNeverPaused = useRef(false);
  const holders = useRef(new Map<string, string | null>());
  const numberingKey = billNumberingKey(draft.supplier, draft.billNumber);
  const { numbering, renumber } = useNumberedVersion(
    'supplier-bill',
    numberingKey,
    async (key) => {
      const { supplier, billNumber } = billNumberingKeyParts(key);
      const result = await readSupplierBillNumbering(supplier, billNumber);
      if (result.kind !== 'outcome' || result.body.outcome !== 'SUPPLIER_BILL_NUMBERING_READ') return { kind: 'failed' };
      holders.current.set(key, result.body.claim ?? null);
      return { kind: 'ready', nextVersion: result.body.nextVersion, replacesPendingDraft: false, takenVersions: result.body.takenVersions };
    },
    numberingNeverPaused,
  );
  const versionNote = billVersionNote(numbering);
  const fullDraft: ReceptionDraft = { ...draft, version: numberedVersion(numbering), receivedAt: localInputToInstant(draft.receivedLocal) };
  const localProblems = receptionProblems(fullDraft, costsByVersion);
  const problems = { ...localProblems, fields: { ...localProblems.fields, version: billVersionProblem(numbering) } };
  const blocked = hasReceptionProblems(problems);
  const scale = billCurrencyScale(draft.currency);
  const total = draft.lines.reduce((sum, line) => {
    const minor = claimedMinorOf(line.claimed, scale);
    return minor === '' ? sum : sum + BigInt(minor);
  }, 0n);

  const set = <Key extends keyof typeof draft>(key: Key, value: (typeof draft)[Key]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setAnswer(null);
  };
  // 一行改了预期成本或金额，对上方式跟着这一行能选的那几种走：只剩一种能选（没有预期成本）或金额正好相等时替人选上，原来选的
  // 不在能选的里就清掉，不留一个匹配门会拒的选择。
  const setLine = (index: number, patch: Partial<ReceptionLineDraft>) => {
    setDraft((current) => {
      const lines = current.lines.map((line, at) => {
        if (at !== index) return line;
        const next = { ...line, ...patch };
        const choices = classificationChoices(
          next.expected,
          claimedMinorOf(next.claimed, billCurrencyScale(current.currency)),
          costsByVersion.get(next.expected)?.settlementAmount,
        );
        if (!choices.some((option) => option.value === next.classification)) next.classification = '';
        if (next.classification === '' && (choices.length === 1 || choices[0]?.value === 'MATCHED')) next.classification = choices[0].value;
        return next;
      });
      return { ...current, lines };
    });
    setAnswer(null);
  };

  const submit = async () => {
    setTouched(true);
    if (blocked) return;
    setPending(true);
    // 这个账单号已登记过就落回那份主张（录的是它的新版本），没登记过用这张表单自己的。
    const payload = receptionPayload(fullDraft, costsByVersion, holders.current.get(numberingKey) ?? freshClaim);
    const result = await receiveSupplierBill(payload);
    setPending(false);
    // 交过之后这个号的处境可能变了（刚登上一版，或被答版本冲突），重排一次。
    renumber();
    setAnswer({ result, billNumber: draft.billNumber });
    if (result.kind === 'outcome' && receptionSettled.has(result.body.outcome)) {
      onReceived(payload.claim, payload.version);
    }
  };

  const settled = answer?.result.kind === 'outcome' && receptionSettled.has(answer.result.body.outcome);
  const answerText =
    answer === null
      ? null
      : answer.result.kind === 'outcome'
        ? receptionAnswerText(answer.result.body, answer.billNumber, supplierName)
        : feedbackFor(answer.result, '登记').text;

  if (settled) {
    return (
      <div className="space-y-3">
        <p role="status" className="rounded border border-idpxyz-border px-3 py-2 type-body leading-5 text-idpxyz-text">
          {answerText}
        </p>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="type-body text-idpxyz-link"
          onClick={() => {
            setDraft(emptyDraft());
            setAnswer(null);
            setTouched(false);
            setFreshClaim(newClaimId(new Date(), Math.random().toString(36).slice(2)));
          }}
        >
          再登一张
        </Button>
      </div>
    );
  }

  return (
    <form
      className="space-y-3"
      aria-label="登记供应商账单"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {catalogues.problem ? <p className={`type-body ${statusToneText.warning}`}>{catalogues.problem}</p> : null}
      {ownAdjustmentsCurrent && ownAdjustments.problem ? <p className={`type-body ${statusToneText.warning}`}>{ownAdjustments.problem}</p> : null}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <Field label="供应商" problem={touched ? problems.fields.supplier : null}>
          <select
            className={fieldClass}
            value={draft.supplier}
            onChange={(event) => {
              const supplier = event.target.value;
              // 换了供应商，各行选的别家预期成本随之清掉：留着就是一个匹配门会拒的选择。
              setDraft((current) => ({
                ...current,
                supplier,
                lines: linesForSupplier(current.lines, currentExpectedCosts(catalogues.costs, current.currency, supplier)),
              }));
              setAnswer(null);
            }}
          >
            <option value="">选一家</option>
            <SupplierPartyOptions parties={catalogues.parties} />
          </select>
        </Field>
        <Field label="开给本公司哪个主体" problem={touched ? problems.fields.legalEntity : null}>
          <select className={fieldClass} value={draft.legalEntity} onChange={(event) => set('legalEntity', event.target.value)}>
            <option value="">选一个</option>
            {legalEntities.map((entity) => (
              <option key={entity.id} value={entity.id}>
                {entity.name}（{entity.id}）
              </option>
            ))}
          </select>
        </Field>
        <Field label="供应商的账单号（照账单上的号填）" problem={touched ? problems.fields.billNumber : null}>
          <input className={`${fieldClass} font-mono`} value={draft.billNumber} onChange={(event) => set('billNumber', event.target.value)} />
        </Field>
        <div>
          <span className="mb-0.5 block type-caption text-idpxyz-textMuted">版本（系统按这个账单号第几次来件排）</span>
          <div className="flex min-h-[30px] flex-wrap items-center gap-x-2 gap-y-1">
            {numbering.status === 'ready' ? <span className="font-mono type-body font-medium text-idpxyz-text">{numbering.version}</span> : null}
            <span className={`type-caption ${versionNote.caution ? `font-medium ${statusToneText.warning}` : 'text-idpxyz-textMuted'}`}>{versionNote.text}</span>
            {numbering.status === 'failed' ? (
              <Button type="button" size="sm" variant="outline" className="type-caption" onClick={renumber}>
                重试
              </Button>
            ) : null}
          </div>
          {touched && problems.fields.version ? (
            <span className={`mt-0.5 block type-caption ${statusToneText.warning}`}>{problems.fields.version}</span>
          ) : null}
        </div>
        <Field label="账期（照账单上写的）" problem={touched ? problems.fields.period : null}>
          <input className={fieldClass} value={draft.period} placeholder="例：2026-10" onChange={(event) => set('period', event.target.value)} />
        </Field>
        <Field label="币种" problem={touched ? problems.fields.currency : null}>
          <select className={fieldClass} value={draft.currency} onChange={(event) => set('currency', event.target.value)}>
            <option value="">选一种</option>
            {catalogues.currencies.map((currency) => (
              <option key={currency.code} value={currency.code}>
                {currency.nameZh}（{currency.code}）
              </option>
            ))}
          </select>
        </Field>
        <Field label="收到账单的时间" problem={touched ? problems.fields.receivedAt : null}>
          <input className={fieldClass} type="datetime-local" value={draft.receivedLocal} onChange={(event) => set('receivedLocal', event.target.value)} />
        </Field>
        <Field label="是对哪张账单的追加或更正（没有就不选）">
          <select
            className={fieldClass}
            value={draft.supplementsClaim}
            disabled={draft.supplier === ''}
            onChange={(event) => set('supplementsClaim', event.target.value)}
          >
            <option value="">不是追加</option>
            {supplementOptions.map((bill) => (
              <option key={`${bill.claim}:${bill.claimVersion}`} value={bill.claim}>
                {billLabel(bill)} · {bill.period}
              </option>
            ))}
          </select>
          <span className="mt-1 flex items-center gap-1.5">
            <input
              className={`${fieldClass} font-mono`}
              value={lookup}
              placeholder="列表只有最近收到的；更早的原账单按账单号找"
              disabled={draft.supplier === ''}
              onChange={(event) => {
                setLookup(event.target.value);
                setLookupNote(null);
              }}
            />
            <Button type="button" size="sm" variant="outline" className="h-7 shrink-0 type-body" disabled={draft.supplier === '' || lookup.trim() === ''} onClick={() => void findOriginal()}>
              找原账单
            </Button>
          </span>
          {lookupNote ? <span className="mt-0.5 block type-caption text-idpxyz-breadcrumb">{lookupNote}</span> : null}
        </Field>
      </div>

      <fieldset className="space-y-2">
        <legend className="mb-1 type-body font-semibold text-idpxyz-textBright">账单各行</legend>
        <p className="type-caption leading-4 text-idpxyz-breadcrumb">
          每一行说清对的是我们记的哪一笔预期成本、对上了没有。金额照账单上写（例如 19.20），小数位不多于这个币种的。
          {draft.supplier === ''
            ? '先选供应商，预期成本只列这家的。'
            : draft.currency === ''
              ? '先选币种，预期成本只列这家供应商同币种的。'
              : `只列这家供应商 ${draft.currency} 的当前预期成本与人工登记的成本；别家的对不上，不同币种没有换算依据也对不上。系统没算出来、但确实该付的，先到「人工登记的成本」登一笔再来选。`}
          {unrecorded > 0 ? `另有 ${unrecorded} 份预期成本还没记是哪家供应商的（较早形成的），这里不列，请运营补记之后再选。` : ''}
        </p>
        {touched && problems.fields.lines ? <p className={`type-caption ${statusToneText.warning}`}>{problems.fields.lines}</p> : null}
        {draft.lines.map((line, index) => {
          const lineProblems = problems.lines[index];
          const expected = costsByVersion.get(line.expected);
          const choices = classificationChoices(line.expected, claimedMinorOf(line.claimed, scale), expected?.settlementAmount);
          return (
            <div key={index} className="space-y-2 rounded border border-idpxyz-border p-2.5">
              <div className="flex items-center justify-between">
                <span className="type-body font-semibold text-idpxyz-textBright">第 {index + 1} 行</span>
                {draft.lines.length > 1 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`删掉第 ${index + 1} 行`}
                    onClick={() => set('lines', draft.lines.filter((_, at) => at !== index))}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <Field label="对的是哪一笔预期成本" problem={touched ? lineProblems.expected : null} className="sm:col-span-2">
                  <select className={fieldClass} value={line.expected} onChange={(event) => setLine(index, { expected: event.target.value })}>
                    <option value="">选一笔（{expectedCostOptionHint}）</option>
                    {options.map((cost) => (
                      <option key={cost.version} value={cost.version}>
                        {expectedCostOptionLabel(cost, supplierName)}
                      </option>
                    ))}
                    <option value={NO_EXPECTED_COST}>找不到对应的成本（我们这边没有这笔）</option>
                  </select>
                </Field>
                <Field label="账单上这一行的金额" problem={touched ? lineProblems.claimed : null}>
                  <input
                    className={`${fieldClass} font-mono`}
                    inputMode="decimal"
                    value={line.claimed}
                    onChange={(event) => setLine(index, { claimed: event.target.value })}
                  />
                </Field>
              </div>
              {expected ? (
                <p className="type-caption text-idpxyz-breadcrumb">
                  我们记的是 {formatMoney(expected.settlementAmount, expected.settlementCurrency)}（费用项目 {expected.feeItem}）。
                </p>
              ) : null}
              {line.expected === NO_EXPECTED_COST ? (
                <Field label="费用项目（照账单上这一行的收费项填）" problem={touched ? lineProblems.feeItem : null}>
                  <input className={`${fieldClass} font-mono`} value={line.feeItem} onChange={(event) => setLine(index, { feeItem: event.target.value })} />
                </Field>
              ) : null}
              {choices.length > 0 ? (
                <fieldset>
                  <legend className="mb-0.5 type-caption text-idpxyz-textMuted">对上了没有</legend>
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {choices.map((option) => (
                      <label key={option.value} className="flex items-start gap-1.5 type-body text-idpxyz-text" title={option.hint}>
                        <input
                          type="radio"
                          name={`line-${index}-classification`}
                          checked={line.classification === option.value}
                          onChange={() => setLine(index, { classification: option.value })}
                        />
                        <span>
                          {option.label}
                          <span className="block type-caption text-idpxyz-textMuted">{option.hint}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                  {touched && lineProblems.classification ? (
                    <span className={`type-caption ${statusToneText.warning}`}>{lineProblems.classification}</span>
                  ) : null}
                </fieldset>
              ) : null}
              {line.classification !== '' && line.classification !== 'MATCHED' ? (
                <Field label="依据：怎么核的" problem={touched ? lineProblems.basis : null}>
                  <input
                    className={fieldClass}
                    value={line.basis}
                    placeholder="例：协议单价 18 元，账单按 20 元计"
                    onChange={(event) => setLine(index, { basis: event.target.value })}
                  />
                </Field>
              ) : null}
            </div>
          );
        })}
        <Button type="button" size="sm" variant="ghost" className="gap-1 type-body text-idpxyz-link" onClick={() => set('lines', [...draft.lines, emptyLine()])}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          加一行
        </Button>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" className={primaryActionClass} disabled={pending}>
          {pending ? '登记中…' : '登记账单'}
        </Button>
        <span className="type-body text-idpxyz-breadcrumb">
          {draft.lines.length} 行 · 合计 {formatMoney(total.toString(), draft.currency)}
        </span>
      </div>
      {answerText ? (
        <p role="status" className="rounded border border-idpxyz-border px-3 py-2 type-body leading-5 text-idpxyz-text">
          {answerText}
        </p>
      ) : null}
    </form>
  );
}

export function SupplierBillReceptionDialog({
  open,
  onOpenChange,
  bills,
  legalEntities,
  onReceived,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bills: readonly SupplierBillReceptionRecord[];
  legalEntities: readonly { id: string; name: string }[];
  onReceived: (claim: string, version: string) => void;
}) {
  const catalogues = useReceptionCatalogues(open);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>登记供应商账单</DialogTitle>
            <DialogDescription className="mt-1">
              照供应商发来的账单逐格录入。登记只是收下账单、记下每一行对上了没有，不形成应付；对上的行登记后在右栏审核。
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="type-body leading-5 text-idpxyz-text">
          {catalogues === null ? <p>正在读供应商、公司主体、币种、预期成本与人工登记的成本…</p> : <ReceptionForm catalogues={catalogues} legalEntities={legalEntities} bills={bills} onReceived={onReceived} />}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
