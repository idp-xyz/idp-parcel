import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { operatorOfEvidence } from '../operator-access/operator-names';
import { claimCompensationDecision } from '../operator-grants';
import { noGoodsValue } from '../party/claim-compensation-terms';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';
import { currencyMinorScale } from '../refdata-names';
import {
  decideClaimCompensation,
  readClaimCompensation,
  type CompensationDecisionRecord,
  type CompensationDecisionResponseBody,
  type CompensationMoney,
  type CompensationStandingRecord,
  type CompensationStandingResponseBody,
} from '../settlement/claim-compensation-api';
import {
  compensationAnswerText,
  compensationBlockTexts,
  compensationDecided,
  compensationHoldText,
  compensationMethodLabels,
  compensationProgressScope,
  compensationReasonAsk,
  decidedAmountText,
  deliveredBefore,
  entryNote,
  latestDecision,
  lossRefusalText,
  offsetMethod,
  payoutMethod,
  progressText,
  referenceSteps,
} from '../settlement/claim-compensation-words';
import { formatMoney, majorOfMinor, minorOfMajor } from '../settlement/money';
import { Field, inputClass } from '../shipment-request/controls';
import { commandNoteOf } from '../shipment-request/words';
import { useMayMakeDecision } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import type { ClaimReference } from './claim-api';
import type { ClaimWords } from './claim-handling';
import { Block, Blocked, NotYours, card } from './ClaimDetailParts';
import { CompensationSteps, StepRows } from './CompensationSteps';

// 索赔详情的「赔付」一段：责任认定之后定赔多少、怎么给，以及核定过的走到哪。
//
// 系统照客户下单时适用的赔付规则算出一个数，连同每一步摆出来；人可以改，改了要写依据。算在服务端：改一次货损就问一次，页面不另算。
// 这一段直接读结算，不等索赔那一侧的状态跟上——那边要收到「赔付已核定」才翻过去，晚几秒。

/** 敲字停一停再去重算，不为每一位数字问一次。 */
const recomputeAfterMs = 400;

function inputOf(minor: string | null | undefined, currency: string): string {
  const scale = currencyMinorScale(currency);
  return minor === null || minor === undefined || scale === undefined ? '' : majorOfMinor(BigInt(minor), scale);
}

function minorFrom(raw: string, currency: string): bigint | null {
  const scale = currencyMinorScale(currency);
  return scale === undefined || raw.trim() === '' ? null : minorOfMajor(raw, scale);
}

export function ClaimCompensationBlock({ claim, conclusionVersion, partial, words, onDecided }: {
  claim: ClaimReference;
  /** 责任结论换了一版就重读：先前核定的那个数可能已经不对了。 */
  conclusionVersion: number | undefined;
  /** 责任只部分成立：规则不替人打折，要核定的人自己把货损往下改。 */
  partial: boolean;
  words: ClaimWords;
  onDecided: (text: string) => void;
}) {
  useRefdataNames();
  const mayDecide = useMayMakeDecision(claimCompensationDecision);
  const [answer, setAnswer] = useState<ApiResult<CompensationStandingResponseBody> | null>(null);
  const [revising, setRevising] = useState(false);
  /** 没定成的那句答复。留在这一层：别人刚核定过时表单会随之重来，话不能跟着没了。 */
  const [note, setNote] = useState<string | null>(null);
  const asked = useRef(0);
  const { batch, item } = claim;

  const read = useCallback(
    (loss?: CompensationMoney) => {
      const turn = ++asked.current;
      return readClaimCompensation({ batch, item }, loss).then((next) => {
        if (turn === asked.current) setAnswer(next);
      });
    },
    [batch, item],
  );
  useEffect(() => {
    setRevising(false);
    void read();
    return () => {
      asked.current += 1;
    };
  }, [read, conclusionVersion]);

  if (answer === null) {
    return (
      <Block title="赔付">
        <p>正在算该赔多少…</p>
      </Block>
    );
  }
  if (answer.kind !== 'outcome') {
    return (
      <Block title="赔付">
        <p>{commandNoteOf('读取赔付', answer, () => '', () => '').text}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void read()}>
          再读一次
        </Button>
      </Block>
    );
  }
  const { standing, lossRefusal } = answer.body;
  if (standing.hold) {
    const text = compensationHoldText(standing.hold);
    if (text === null) return null;
    return (
      <Block title="赔付">
        <p className="text-idpxyz-text">{text}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void read()}>
          再读一次
        </Button>
      </Block>
    );
  }
  const latest = latestDecision(standing.decisions);
  const settled = latest !== undefined && latest.conclusionVersion === standing.claim.conclusionVersion;
  const earlier = standing.decisions.filter((decision) => decision !== latest || !settled);
  const form = (
    <CompensationForm
      key={standing.decisions.length}
      standing={standing}
      partial={partial}
      lossRefusal={lossRefusal}
      onLoss={read}
      onCancel={settled ? () => setRevising(false) : undefined}
      onAnswered={(body) => {
        setNote(body.outcome === compensationDecided ? null : compensationAnswerText(body));
        if (body.standing) setAnswer({ kind: 'outcome', status: 200, body: { outcome: 'CLAIM_COMPENSATION_STANDING', standing: body.standing } });
        if (body.outcome === compensationDecided) {
          setRevising(false);
          const decided = latestDecision(body.standing?.decisions ?? []);
          onDecided(decided ? `赔付已核定：${decidedAmountText(decided)}` : '赔付已核定');
        }
      }}
    />
  );
  return (
    <Block title="赔付">
      <Blocked text={note} />
      {settled && latest ? (
        <>
          <CompensationCard decision={latest} words={words} />
          {revising ? (
            form
          ) : mayDecide ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setRevising(true)}>
              改定赔付…
            </Button>
          ) : null}
        </>
      ) : (
        <>
          {latest ? <p className="text-idpxyz-text">上次核定之后责任结论变了，要重新核定。</p> : null}
          {mayDecide ? (
            form
          ) : (
            <>
              {standing.computation ? <CompensationSteps computation={standing.computation} /> : null}
              <NotYours action="核定赔付" decision={claimCompensationDecision} />
            </>
          )}
        </>
      )}
      {earlier.length > 0 ? (
        <details className="type-body leading-5">
          <summary className="cursor-pointer text-idpxyz-breadcrumb">先前的核定（{earlier.length}）</summary>
          <div className="mt-2 space-y-2">
            {[...earlier].sort((left, right) => right.sequence - left.sequence).map((decision) => (
              <CompensationCard key={decision.compensation} decision={decision} words={words} />
            ))}
          </div>
        </details>
      ) : null}
    </Block>
  );
}

/** 核定过的一次：赔多少、怎么给、走到哪、谁定的；那个数怎么来的收在下面。 */
export function CompensationCard({ decision, words }: { decision: CompensationDecisionRecord; words: Pick<ClaimWords, 'operator'> }) {
  const entry = entryNote(decision);
  return (
    <div className={`${card} space-y-1.5`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="type-body font-semibold text-idpxyz-textBright">{decidedAmountText(decision)}</span>
        <StatusPill code={decision.progress} scope={compensationProgressScope} />
      </div>
      <p className="break-words type-body leading-5 text-idpxyz-text">
        {entry}
        {progressText(decision)}
      </p>
      {decision.reason ? <p className="break-words type-body leading-5 text-idpxyz-text">依据：{decision.reason}</p> : null}
      <p className="type-caption leading-4 text-idpxyz-breadcrumb">
        {words.operator(operatorOfEvidence(decision.decidedBy))} 核定，<time dateTime={decision.decidedAt}>{formatInstant(decision.decidedAt)}</time>，编号 {decision.compensation}
      </p>
      {decision.computation.terms ? (
        <details className="type-body leading-5">
          <summary className="cursor-pointer text-idpxyz-breadcrumb">系统当时怎么算的</summary>
          <div className="mt-2">
            <CompensationSteps computation={decision.computation} />
          </div>
        </details>
      ) : null}
    </div>
  );
}

function CompensationForm({ standing, partial, lossRefusal, onLoss, onCancel, onAnswered }: {
  standing: CompensationStandingRecord;
  partial: boolean;
  lossRefusal: string | undefined;
  onLoss: (loss?: CompensationMoney) => Promise<void>;
  onCancel?: () => void;
  onAnswered: (body: CompensationDecisionResponseBody) => void;
}) {
  const { claim, computation, decisions, declaredValue } = standing;
  const currency = standing.account?.currency ?? '';
  const established = claim.liability === 'ESTABLISHED';
  const references = referenceSteps(standing);
  const basis = computation?.terms?.basis;
  const asksLoss = established && basis !== undefined && basis !== noGoodsValue;
  // 没动过的几格跟着系统给的走；动过的留着人填的，货损改了也不冲掉。
  const [lossTyped, setLossTyped] = useState<string | null>(null);
  const [lossCurrencyPicked, setLossCurrencyPicked] = useState<string | null>(null);
  const [goodsTyped, setGoodsTyped] = useState<string | null>(null);
  const [freightTyped, setFreightTyped] = useState<string | null>(null);
  const [method, setMethod] = useState(offsetMethod);
  const [reason, setReason] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // 货损改了、新的数还没回来时不让核定：那时两格金额还是照旧货损算的。
  const [recomputing, setRecomputing] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const lossCurrency = declaredValue?.currency ?? lossCurrencyPicked ?? computation?.terms?.currency ?? currency;
  const lossText = lossTyped ?? (declaredValue ? inputOf(declaredValue.amountMinor, declaredValue.currency) : '');
  /** 填的货损换成最小单位；没动过、读不出的没有，此时照规则默认的算。 */
  const lossOf = (typed: string | null, inCurrency: string): CompensationMoney | undefined => {
    const minor = typed === null ? null : minorFrom(typed, inCurrency);
    return minor === null ? undefined : { currency: inCurrency, amountMinor: minor.toString() };
  };
  const changeLoss = (typed: string | null, inCurrency: string) => {
    setLossTyped(typed);
    if (!declaredValue) setLossCurrencyPicked(inCurrency);
    setBlocked(null);
    setRecomputing(true);
    window.clearTimeout(timer.current);
    const turn = window.setTimeout(() => {
      void onLoss(lossOf(typed, inCurrency)).then(() => {
        if (timer.current === turn) setRecomputing(false);
      });
    }, recomputeAfterMs);
    timer.current = turn;
  };
  const goodsText = goodsTyped ?? inputOf(computation?.goodsMinor, currency);
  const freightText = freightTyped ?? inputOf(computation?.freightMinor, currency);
  const goods = established ? minorFrom(goodsText, currency) : 0n;
  const freight = established ? minorFrom(freightText, currency) : 0n;
  const total = goods === null || freight === null ? null : goods + freight;
  const given = deliveredBefore(decisions);
  const entry = total === null ? null : total - given;
  const recovers = entry !== null && entry < 0n;
  const reasonAsk = established ? compensationReasonAsk(standing, goods, freight) : '先前核定的要撤掉，写明原因。';
  const show = (minor: bigint) => formatMoney(minor.toString(), currency);

  const send = async () => {
    setConfirming(false);
    if (goods === null || freight === null) return;
    setPending(true);
    const entered = asksLoss ? lossOf(lossTyped, lossCurrency) : undefined;
    const reply = await decideClaimCompensation({
      claimBatch: claim.batch,
      claimItem: claim.item,
      conclusionVersion: claim.conclusionVersion,
      priorDecisions: decisions.length,
      loss: entered ?? null,
      goodsMinor: goods.toString(),
      freightMinor: freight.toString(),
      method,
      reason: reason.trim(),
    });
    setPending(false);
    if (reply.kind === 'outcome') onAnswered(reply.body);
    else setBlocked(commandNoteOf('核定赔付', reply, () => '', () => '').text);
  };
  const press = () => {
    if (currencyMinorScale(currency) === undefined) return setBlocked('币种的小数位还没读到，稍后再试。');
    if (asksLoss && lossTyped !== null && lossTyped.trim() !== '' && lossOf(lossTyped, lossCurrency) === undefined) {
      return setBlocked('货损金额照凭据写数字，例如 120.00，并选好币种。');
    }
    if (lossRefusal) return setBlocked(lossRefusalText(lossRefusal));
    if (goods === null) return setBlocked('请填赔多少货值；不赔的填 0。');
    if (freight === null) return setBlocked('请填退多少运费；不退的填 0。');
    if (reasonAsk && reason.trim() === '') return setBlocked(`请写依据。${reasonAsk}`);
    if (method === payoutMethod && entry !== null && entry <= 0n) return setBlocked('这次没有要再付给客户的，给付方式选「记进下一张对账单」。');
    setBlocked(null);
    if (recovers) setConfirming(true);
    else void send();
  };

  return (
    <div className={`${card} space-y-3`}>
      {established && computation ? <CompensationSteps computation={computation} /> : null}
      {established
        ? compensationBlockTexts(standing).map((text) => (
            <p key={text} className="text-idpxyz-textBright">
              {text}
            </p>
          ))
        : null}
      {established && references.length > 0 ? <StepRows steps={references} /> : null}
      {established && partial ? (
        <p className="text-idpxyz-textBright">
          责任只部分成立，系统没有替你打折：{asksLoss ? '把货损改成我方要担的那一部分，' : '按我方要担的那一部分改下面的金额，'}写明依据。
        </p>
      ) : null}
      {asksLoss ? (
        <div className="space-y-1">
          <div className="grid grid-cols-2 gap-2">
            <Field
              label="货损金额"
              hint={declaredValue ? `整件丢了或全坏，就是申报的 ${formatMoney(declaredValue.amountMinor, declaredValue.currency)}；只坏了一部分的往下改。` : '照发票、采购单或检验结果填。'}
            >
              <input
                className={`${inputClass} font-mono`}
                inputMode="decimal"
                aria-label="货损金额"
                value={lossText}
                disabled={pending}
                onChange={(event) => changeLoss(event.target.value, lossCurrency)}
              />
            </Field>
            <Field label="货损的币种">
              {declaredValue ? (
                <span className="block py-1.5 font-mono type-value text-idpxyz-text">{declaredValue.currency}</span>
              ) : (
                <EnabledCurrencyPicker value={lossCurrency} disabled={pending} ariaLabel="货损的币种" onChange={(next) => changeLoss(lossTyped, next)} />
              )}
            </Field>
          </div>
          <Blocked text={lossRefusal ? lossRefusalText(lossRefusal) : null} />
        </div>
      ) : null}
      {established ? (
        <div className="grid grid-cols-2 gap-2">
          <Field label={`赔货值（${currency}）`} required>
            <input
              className={`${inputClass} font-mono`}
              inputMode="decimal"
              aria-label="赔货值"
              value={goodsText}
              disabled={pending}
              onChange={(event) => {
                setGoodsTyped(event.target.value);
                setBlocked(null);
              }}
            />
          </Field>
          <Field label={`退运费（${currency}）`} required>
            <input
              className={`${inputClass} font-mono`}
              inputMode="decimal"
              aria-label="退运费"
              value={freightText}
              disabled={pending}
              onChange={(event) => {
                setFreightTyped(event.target.value);
                setBlocked(null);
              }}
            />
          </Field>
        </div>
      ) : (
        <p className="text-idpxyz-text">{claim.liability === 'UNDETERMINABLE' ? '责任认定不了' : '责任不成立'}，这一项核定为不赔。</p>
      )}
      {total !== null && given !== 0n ? (
        <p className="text-idpxyz-text">
          先前已经给出去 {show(given)}，
          {entry === 0n ? '这次不再给也不收回。' : recovers ? `这次要从客户收回 ${show(-(entry ?? 0n))}。` : `这次再给 ${show(entry ?? 0n)}。`}
        </p>
      ) : null}
      {established ? (
        <fieldset className="space-y-1">
          <legend className="type-body text-idpxyz-textMuted">怎么给客户</legend>
          {[offsetMethod, payoutMethod].map((code) => (
            <label key={code} className="flex items-baseline gap-2 type-body leading-5 text-idpxyz-text">
              <input type="radio" name="compensation-method" checked={method === code} disabled={pending} onChange={() => setMethod(code)} />
              <span>
                {compensationMethodLabels[code]}
                <span className="ml-1.5 type-caption text-idpxyz-breadcrumb">{code === offsetMethod ? '抵掉客户要付的运费' : '财务付款之后到「收付款核销」核销'}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <Field label="依据" required={reasonAsk !== null} hint={reasonAsk ?? '照规则算的，可以不写。'}>
        <textarea
          className={inputClass}
          rows={2}
          aria-label="核定的依据"
          value={reason}
          disabled={pending}
          onChange={(event) => {
            setReason(event.target.value);
            setBlocked(null);
          }}
        />
      </Field>
      <Blocked text={blocked} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" className={primaryActionClass} disabled={pending || recomputing} onClick={press}>
          {recomputing ? '正在重算…' : total === null ? '核定赔付' : total === 0n ? '核定为不赔' : `核定赔付 ${show(total)}`}
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
            取消
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={confirming}
        tone="danger"
        title={`从客户收回 ${recovers && entry !== null ? show(-entry) : ''}`}
        message={`先前已经给出去 ${show(given)}，改定之后少了。差的这部分会记进客户的下一张对账单，由客户付回来。`}
        confirmLabel="收回并核定"
        cancelLabel="再看看"
        onConfirm={() => void send()}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}
