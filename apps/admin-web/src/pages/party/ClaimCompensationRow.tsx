import type { ReactNode } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import type { ApiResult } from '../catalogue-api';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';
import { claimCompensationTermsOf, compensationRowCoversGoods, type ClaimCompensationDraft } from './claim-compensation-form';
import { compensationBasisLabels, compensationExample, noGoodsValue } from './claim-compensation-terms';
import { fieldProblemText } from './field-problem-text';
import type { CommercialObjectKindName, PublicationVocabularyResponseBody } from './publication-draft-api';
import { Field, ProblemText, VocabularySelect } from './PublicationFormFields';

const note = 'block type-body text-idpxyz-breadcrumb mt-1';

/** 同一种行在两份文件里话不一样：客户服务规则说的是赔给客户，供应商协议说的是对方赔给我们。 */
export interface CompensationRowWords {
  freightRefund: string;
  provenValue: string;
}

export const customerCompensationWords: CompensationRowWords = {
  freightRefund: '按这件包裹已确认的费用算，不受货值的上限约束。',
  provenValue: '客户没有凭据证明货值时系统不估，由核定的人照收到的凭据填。',
};

export const supplierCompensationWords: CompensationRowWords = {
  freightRefund: '按这件包裹付给这家供应商的费用算，不受货值的上限约束。',
  provenValue: '要拿得出货值凭据对方才认；金额由核定的人照凭据填。',
};

/**
 * 一行赔付规则：哪种索赔、按什么价值赔、赔多少，以及退不退运费。选了不赔货值就只剩退运费一格——那是一句明说的「这一类不赔货」，
 * 与没有这一行不同：没有行时系统算不出，要人逐笔定。
 *
 * 比例填百分数、金额填主单位，换算在 claim-compensation-terms.ts；写了免赔或上限就举一个例子，让人看得见哪一道先起作用。
 */
export function ClaimCompensationRow({
  index,
  path,
  book,
  words,
  row,
  problems,
  locked,
  basisCodes,
  vocabulary,
  kindField,
  onChange,
  onRemove,
}: {
  index: number;
  path: string;
  /** 正在填的是哪一册：词表按册问。 */
  book: CommercialObjectKindName;
  words: CompensationRowWords;
  row: ClaimCompensationDraft;
  problems: Record<string, string[]>;
  locked: boolean;
  basisCodes: string[] | null;
  vocabulary: ApiResult<PublicationVocabularyResponseBody> | null;
  /** 索赔类型那一格，由表单给：候选与就地登记和另两张表同一套。 */
  kindField: ReactNode;
  onChange: (change: Partial<ClaimCompensationDraft>) => void;
  onRemove: () => void;
}) {
  const goods = compensationRowCoversGoods(row);
  const example = compensationExample(claimCompensationTermsOf(row));
  const amount = (label: string, key: string, field: 'deductible' | 'parcelCap' | 'kilogramCap', placeholder: string) => (
    <Field label={label} path={`${path}.${key}`} problems={problems}>
      <Input
        value={row[field]}
        disabled={locked}
        inputMode="decimal"
        className="type-value"
        placeholder={placeholder}
        onChange={(event) => onChange({ [field]: event.target.value })}
      />
    </Field>
  );
  return (
    <div className="rounded border border-idpxyz-border p-3 flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="type-body text-idpxyz-textMuted">第 {index + 1} 条赔付</span>
        <Button type="button" variant="outline" disabled={locked} onClick={onRemove}>
          去掉
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {kindField}
        <VocabularySelect
          label="货物按什么价值赔 *"
          path={`${path}.basis`}
          setName="basis"
          kind={book}
          codes={basisCodes}
          vocabulary={vocabulary}
          labels={compensationBasisLabels}
          problems={problems}
          value={row.basis}
          locked={locked}
          onChange={(basis) => onChange({ basis })}
        />
        {goods ? (
          <>
            <Field label="赔这个价值的百分之几 *" path={`${path}.ratioBasisPoints`} problems={problems}>
              <Input
                value={row.ratio}
                disabled={locked}
                inputMode="decimal"
                className="type-value"
                placeholder="全额赔填 100"
                onChange={(event) => onChange({ ratio: event.target.value })}
              />
            </Field>
            <Field label="免赔与上限的币种" path={`${path}.currency`} problems={problems}>
              <EnabledCurrencyPicker
                value={row.currency}
                disabled={locked}
                ariaLabel="免赔与上限的币种"
                onChange={(currency) => onChange({ currency })}
              />
            </Field>
            {amount('每件最多赔', 'parcelCapMinor', 'parcelCap', '例如 100.00；留空即不设上限')}
            {amount('每公斤最多赔', 'kilogramCapMinor', 'kilogramCap', '例如 20.00；留空即不按重量封顶')}
            {amount('免赔额', 'deductibleMinor', 'deductible', '先从货值里减掉；留空即没有免赔')}
          </>
        ) : null}
        <Field label="退运费的百分之几" path={`${path}.freightRefundBasisPoints`} problems={problems}>
          <Input
            value={row.freightRefund}
            disabled={locked}
            inputMode="decimal"
            className="type-value"
            placeholder="全退填 100；留空即不退"
            onChange={(event) => onChange({ freightRefund: event.target.value })}
          />
          <span className={note}>{words.freightRefund}</span>
        </Field>
      </div>
      {row.basis === 'PROVEN_VALUE' ? <p className="type-body text-idpxyz-text">{words.provenValue}</p> : null}
      {row.basis === noGoodsValue && row.freightRefund.trim() === '' ? (
        <p className="type-body text-idpxyz-text">此规则不赔偿货值，也不退还运费。</p>
      ) : null}
      {example ? <p className="type-body text-idpxyz-text">{example}</p> : null}
      {(problems[path] ?? []).map((line) => (
        <span key={line} className="block type-caption text-idpxyz-danger">
          <ProblemText problem={fieldProblemText(line)} />
        </span>
      ))}
    </div>
  );
}
