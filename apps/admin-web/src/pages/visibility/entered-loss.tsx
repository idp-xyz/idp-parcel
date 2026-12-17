import { useEffect, useRef, useState } from 'react';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';
import { currencyMinorScale } from '../refdata-names';
import type { CompensationMoney } from '../settlement/claim-compensation-api';
import { formatMoney, majorOfMinor, minorOfMajor } from '../settlement/money';
import { Field, inputClass } from '../shipment-request/controls';
import { Blocked } from './ClaimDetailParts';

// 核定一笔钱的表单里「货损」两格与重算：赔客户多少与向供应商要多少都从货损算起，填法与重算的节奏是同一套。算在服务端，改一次问一次，
// 页面不另算。

/** 敲字停一停再去重算，不为每一位数字问一次。 */
const recomputeAfterMs = 400;

/** 币种的小数位还没读到时答空串，不拿一个猜的位数去写金额。 */
export function majorInputOf(minor: string | null | undefined, currency: string): string {
  const scale = currencyMinorScale(currency);
  return minor === null || minor === undefined || scale === undefined ? '' : majorOfMinor(BigInt(minor), scale);
}

export function minorFromInput(raw: string, currency: string): bigint | null {
  const scale = currencyMinorScale(currency);
  return scale === undefined || raw.trim() === '' ? null : minorOfMajor(raw, scale);
}

/** 重算还没回来时不让核定：那时两格金额还是照旧的算的。 */
export function useRecompute(): { recomputing: boolean; schedule: (ask: () => Promise<void>) => void } {
  const [recomputing, setRecomputing] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const schedule = (ask: () => Promise<void>) => {
    setRecomputing(true);
    window.clearTimeout(timer.current);
    const turn = window.setTimeout(() => {
      void ask().then(() => {
        if (timer.current === turn) setRecomputing(false);
      });
    }, recomputeAfterMs);
    timer.current = turn;
  };
  return { recomputing, schedule };
}

export interface EnteredLoss {
  text: string;
  currency: string;
  /** 填的货损换成最小单位；没动过、读不出的没有，此时照规则默认的算。 */
  money: CompensationMoney | undefined;
  /** 动过、也不是清空，却读不成一个数。 */
  unreadable: boolean;
  change: (text: string | null, currency: string) => void;
}

/** 申报过货值的，货损默认就是它，币种也跟着它；没申报的由人填，币种先给 fallbackCurrency。 */
export function useEnteredLoss(
  declared: CompensationMoney | undefined,
  fallbackCurrency: string,
  onChanged: (loss: CompensationMoney | undefined) => void,
): EnteredLoss {
  const [typed, setTyped] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const currency = declared?.currency ?? picked ?? fallbackCurrency;
  const moneyOf = (text: string | null, inCurrency: string): CompensationMoney | undefined => {
    const minor = text === null ? null : minorFromInput(text, inCurrency);
    return minor === null ? undefined : { currency: inCurrency, amountMinor: minor.toString() };
  };
  const money = moneyOf(typed, currency);
  return {
    text: typed ?? (declared ? majorInputOf(declared.amountMinor, declared.currency) : ''),
    currency,
    money,
    unreadable: typed !== null && typed.trim() !== '' && money === undefined,
    change: (text, inCurrency) => {
      setTyped(text);
      if (!declared) setPicked(inCurrency);
      onChanged(moneyOf(text, inCurrency));
    },
  };
}

export function LossFields({ loss, declared, disabled, refusal }: {
  loss: EnteredLoss;
  declared: CompensationMoney | undefined;
  disabled: boolean;
  /** 填的货损哪里不成立，已经说成话。 */
  refusal: string | null;
}) {
  return (
    <div className="space-y-1">
      <div className="grid grid-cols-2 gap-2">
        <Field
          label="货损金额"
          hint={declared ? `整件丢了或全坏，就是申报的 ${formatMoney(declared.amountMinor, declared.currency)}；只坏了一部分的往下改。` : '照发票、采购单或检验结果填。'}
        >
          <input
            className={`${inputClass} font-mono`}
            inputMode="decimal"
            aria-label="货损金额"
            value={loss.text}
            disabled={disabled}
            onChange={(event) => loss.change(event.target.value, loss.currency)}
          />
        </Field>
        <Field label="货损的币种">
          {declared ? (
            <span className="block py-1.5 font-mono type-value text-idpxyz-text">{declared.currency}</span>
          ) : (
            <EnabledCurrencyPicker value={loss.currency} disabled={disabled} ariaLabel="货损的币种" onChange={(next) => loss.change(loss.text === '' ? null : loss.text, next)} />
          )}
        </Field>
      </div>
      <Blocked text={refusal} />
    </div>
  );
}

export const unreadableLossText = '货损金额照凭据写数字，例如 120.00，并选好币种。';

/** 核定表单里一格主单位金额。 */
export function AmountField({ label, ariaLabel, value, disabled, onChange }: {
  label: string;
  ariaLabel: string;
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  return (
    <Field label={label} required>
      <input
        className={`${inputClass} font-mono`}
        inputMode="decimal"
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
