import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { operatorOfEvidence } from '../operator-access/operator-names';
import { recoveryAmountDecision } from '../operator-grants';
import { noGoodsValue } from '../party/claim-compensation-terms';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';
import { currencyMinorScale } from '../refdata-names';
import type { CompensationMoney } from '../settlement/claim-compensation-api';
import { compensationReasonAsk, referenceSteps } from '../settlement/claim-compensation-words';
import { formatMoney } from '../settlement/money';
import {
  decideRecoveryAmount,
  readRecoveryAmount,
  type RecoveryAmountDecisionRecord,
  type RecoveryAmountDecisionResponseBody,
  type RecoveryAmountStandingRecord,
  type RecoveryAmountStandingResponseBody,
} from '../settlement/recovery-amount-api';
import {
  currencyRequiredHold,
  latestAmount,
  recoveryAmountAnswerText,
  recoveryAmountDecided,
  recoveryAmountHoldText,
  recoveryAmountText,
  recoveryBlockTexts,
  recoveryLossRefusalText,
  supplierVoice,
} from '../settlement/recovery-amount-words';
import { Field, inputClass } from '../shipment-request/controls';
import { commandNoteOf } from '../shipment-request/words';
import { useMayMakeDecision } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import type { ClaimWords } from './claim-handling';
import { Block, Blocked, NotYours, card } from './ClaimDetailParts';
import { CompensationSteps, StepRows } from './CompensationSteps';
import { AmountField, LossFields, majorInputOf, minorFromInput, unreadableLossText, useEnteredLoss, useRecompute } from './entered-loss';

// 追偿详情的「应追偿金额」一段：该向对方要多少。系统照那一版协议的责任条款算一个数、连同每一步摆出来，人可以改，改了要写依据。
//
// 与赔给客户多少是两回事：客户赔多赔少不决定向供应商要多少，那个数只摆出来给人参照。算在服务端，换一次币种、改一次货损就问一次。

const title = '应追偿金额';

interface Asked {
  currency: string;
  loss?: CompensationMoney;
}

const systemDefault: Asked = { currency: '' };

export function RecoveryAmountBlock({ matter, revision, words, onDecided }: {
  matter: string;
  /** 这一项往前走过一步就重读：对方认可之后金额不再改，结束之后也是。 */
  revision: number;
  words: Pick<ClaimWords, 'operator'>;
  onDecided: (text: string) => void;
}) {
  useRefdataNames();
  const mayDecide = useMayMakeDecision(recoveryAmountDecision);
  const [answer, setAnswer] = useState<ApiResult<RecoveryAmountStandingResponseBody> | null>(null);
  const [revising, setRevising] = useState(false);
  /** 没定成的那句答复。留在这一层：别人刚核定过时表单会随之重来，话不能跟着没了。 */
  const [note, setNote] = useState<string | null>(null);
  const turn = useRef(0);
  const asked = useRef<Asked>(systemDefault);

  const read = useCallback(
    (ask: Asked) => {
      const mine = ++turn.current;
      asked.current = ask;
      return readRecoveryAmount(matter, ask.currency, ask.loss).then((next) => {
        if (mine === turn.current) setAnswer(next);
      });
    },
    [matter],
  );
  useEffect(() => {
    // 照上次问的币种与货损再问：人正填着时这一项往前走了一步，不把填的冲掉。
    void read(asked.current);
    return () => {
      turn.current += 1;
    };
  }, [read, revision]);

  if (answer === null) {
    return (
      <Block title={title}>
        <p>正在算该要多少…</p>
      </Block>
    );
  }
  const again = (
    <Button type="button" variant="outline" size="sm" onClick={() => void read(asked.current)}>
      再读一次
    </Button>
  );
  if (answer.kind !== 'outcome') {
    return (
      <Block title={title}>
        <p>{commandNoteOf('读取应追偿金额', answer, () => '', () => '').text}</p>
        {again}
      </Block>
    );
  }
  const { standing, lossRefusal } = answer.body;
  const latest = latestAmount(standing.decisions);
  const earlier = standing.decisions.filter((decision) => decision !== latest).sort((left, right) => right.sequence - left.sequence);
  const closedToChange = standing.hold !== undefined && standing.hold !== currencyRequiredHold;
  const form = (
    <AmountForm
      key={standing.decisions.length}
      standing={standing}
      lossRefusal={lossRefusal}
      onAsk={read}
      onCancel={latest ? () => setRevising(false) : undefined}
      onAnswered={(body) => {
        setNote(body.outcome === recoveryAmountDecided ? null : recoveryAmountAnswerText(body));
        if (body.standing) setAnswer({ kind: 'outcome', status: 200, body: { outcome: 'RECOVERY_AMOUNT_STANDING', standing: body.standing } });
        if (body.outcome !== recoveryAmountDecided) return;
        asked.current = systemDefault;
        setRevising(false);
        onDecided(recoveryAmountAnswerText(body));
      }}
    />
  );
  return (
    <Block title={title}>
      <Blocked text={note} />
      {latest ? <AmountCard decision={latest} words={words} /> : null}
      {closedToChange ? (
        latest && standing.hold === 'MATTER_CLOSED' ? null : (
          <p>{recoveryAmountHoldText(standing.hold ?? '')}</p>
        )
      ) : !mayDecide ? (
        latest ? null : (
          <>
            {standing.computation ? <CompensationSteps computation={standing.computation} voice={supplierVoice} /> : null}
            <NotYours action="核定应追偿金额" decision={recoveryAmountDecision} />
          </>
        )
      ) : !latest || revising ? (
        form
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setRevising(true)}>
          改定金额…
        </Button>
      )}
      {earlier.length > 0 ? (
        <details className="type-body leading-5">
          <summary className="cursor-pointer text-idpxyz-breadcrumb">先前的核定（{earlier.length}）</summary>
          <div className="mt-2 space-y-2">
            {earlier.map((decision) => (
              <AmountCard key={decision.sequence} decision={decision} words={words} />
            ))}
          </div>
        </details>
      ) : null}
    </Block>
  );
}

function AmountCard({ decision, words }: { decision: RecoveryAmountDecisionRecord; words: Pick<ClaimWords, 'operator'> }) {
  return (
    <div className={`${card} space-y-1.5`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="type-body text-idpxyz-text">{recoveryAmountText(decision)}</span>
        <span className="whitespace-nowrap font-mono type-body font-semibold text-idpxyz-textBright">{formatMoney(decision.totalMinor, decision.currency)}</span>
      </div>
      {decision.reason ? <p className="break-words type-body leading-5 text-idpxyz-text">依据：{decision.reason}</p> : null}
      <p className="type-caption leading-4 text-idpxyz-breadcrumb">
        {words.operator(operatorOfEvidence(decision.decidedBy))} 核定，<time dateTime={decision.decidedAt}>{formatInstant(decision.decidedAt)}</time>
      </p>
      {decision.computation.terms ? (
        <details className="type-body leading-5">
          <summary className="cursor-pointer text-idpxyz-breadcrumb">系统当时怎么算的</summary>
          <div className="mt-2">
            <CompensationSteps computation={decision.computation} voice={supplierVoice} />
          </div>
        </details>
      ) : null}
    </div>
  );
}

function AmountForm({ standing, lossRefusal, onAsk, onCancel, onAnswered }: {
  standing: RecoveryAmountStandingRecord;
  lossRefusal: string | undefined;
  onAsk: (ask: Asked) => Promise<void>;
  onCancel?: () => void;
  onAnswered: (body: RecoveryAmountDecisionResponseBody) => void;
}) {
  const { computation, declaredValue, decisions, paidToCustomer } = standing;
  const currency = standing.currency ?? '';
  const basis = computation?.terms?.basis;
  const asksLoss = basis !== undefined && basis !== noGoodsValue;
  // 没动过的几格跟着系统给的走；动过的留着人填的，货损改了也不冲掉。
  const [goodsTyped, setGoodsTyped] = useState<string | null>(null);
  const [freightTyped, setFreightTyped] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const { recomputing, schedule } = useRecompute();
  const loss = useEnteredLoss(declaredValue, computation?.terms?.currency ?? currency, (next) => {
    setBlocked(null);
    schedule(() => onAsk({ currency, loss: next }));
  });
  const goodsText = goodsTyped ?? majorInputOf(computation?.goodsMinor, currency);
  const freightText = freightTyped ?? majorInputOf(computation?.freightMinor, currency);
  const goods = minorFromInput(goodsText, currency);
  const freight = minorFromInput(freightText, currency);
  const total = goods === null || freight === null ? null : goods + freight;
  const reasonAsk = compensationReasonAsk(standing, goods, freight);
  const references = [
    ...referenceSteps(standing, supplierVoice),
    ...(paidToCustomer ? [{ label: '核定赔给客户的', value: formatMoney(paidToCustomer.amountMinor, paidToCustomer.currency), note: '只供参照' }] : []),
  ];

  const pickCurrency = (next: string) => {
    if (next === currency) return;
    // 币种换了，先前照旧币种填的两格不再是那个意思。
    setGoodsTyped(null);
    setFreightTyped(null);
    setBlocked(null);
    if (next !== '') schedule(() => onAsk({ currency: next, loss: loss.money }));
  };
  const press = () => {
    if (currency === '') return setBlocked('请选向对方要哪种币。');
    if (currencyMinorScale(currency) === undefined) return setBlocked('币种的小数位还没读到，稍后再试。');
    if (asksLoss && loss.unreadable) return setBlocked(unreadableLossText);
    if (lossRefusal) return setBlocked(recoveryLossRefusalText(lossRefusal));
    if (goods === null) return setBlocked('请填追多少货值；不追的填 0。');
    if (freight === null) return setBlocked('请填追多少运费；不追的填 0。');
    if (goods + freight === 0n) return setBlocked('两格都是 0，没有要追的。不追的，在下面结束这一项。');
    if (reasonAsk && reason.trim() === '') return setBlocked('请写依据。');
    setBlocked(null);
    setPending(true);
    void decideRecoveryAmount({
      matter: standing.matter.matter,
      priorDecisions: decisions.length,
      currency,
      loss: (asksLoss ? loss.money : undefined) ?? null,
      goodsMinor: goods.toString(),
      freightMinor: freight.toString(),
      reason: reason.trim(),
    }).then((reply) => {
      setPending(false);
      if (reply.kind === 'outcome') onAnswered(reply.body);
      else setBlocked(commandNoteOf('核定应追偿金额', reply, () => '', () => '').text);
    });
  };

  return (
    <div className={`${card} space-y-3`}>
      {computation ? <CompensationSteps computation={computation} voice={supplierVoice} /> : null}
      {recoveryBlockTexts(standing).map((text) => (
        <p key={text} className="text-idpxyz-textBright">
          {text}
        </p>
      ))}
      {references.length > 0 ? <StepRows steps={references} /> : null}
      <Field label="向对方要哪种币" required hint="照协议或它给我方开账的币种；选错了，对方认可的数就对不上。">
        <EnabledCurrencyPicker value={currency} disabled={pending} ariaLabel="向对方要哪种币" onChange={pickCurrency} />
      </Field>
      {asksLoss ? (
        <LossFields loss={loss} declared={declaredValue} disabled={pending} refusal={lossRefusal ? recoveryLossRefusalText(lossRefusal) : null} />
      ) : null}
      {currency === '' ? null : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <AmountField
              label={`追货值（${currency}）`}
              ariaLabel="追货值"
              value={goodsText}
              disabled={pending}
              onChange={(next) => {
                setGoodsTyped(next);
                setBlocked(null);
              }}
            />
            <AmountField
              label={`追运费（${currency}）`}
              ariaLabel="追运费"
              value={freightText}
              disabled={pending}
              onChange={(next) => {
                setFreightTyped(next);
                setBlocked(null);
              }}
            />
          </div>
          <Field label="依据" required={reasonAsk !== null} hint={reasonAsk ?? '照协议算的，可以不写。'}>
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
        </>
      )}
      <Blocked text={blocked} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" className={primaryActionClass} disabled={pending || recomputing} onClick={press}>
          {recomputing ? '正在重算…' : total === null || total === 0n ? '核定应追偿' : `核定应追偿 ${formatMoney(total.toString(), currency)}`}
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
            取消
          </Button>
        ) : null}
      </div>
    </div>
  );
}
