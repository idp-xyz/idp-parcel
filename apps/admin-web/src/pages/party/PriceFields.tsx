import { useState } from 'react';
import { Plus } from 'lucide-react';
import { listPriceCards, type PriceCardListResponseBody } from '../pricing/api';
import { pricingAnswersDomain } from '../pricing/pricing-writes';
import { priceCardPurposeLabels } from '../../vocabulary/price-card';
import { listReferenceConfigurations } from './api';
import { inputClass, linkClass } from './party-workspace-parts';
import { asOfSemanticsOptions } from './picker-options';
import { commercialDirectionLabels, labelOf } from './presentation';
import { declaresFx, planBindingConversionOptions, planDirectionOnCard, priceDirectionOptions, showsTaxClassification, taxDispositionOptions, type ClosedSetOption, type PricePolicyDraft } from './price-policy-form';
import { planReferenceOf } from './publication-form-shared';
import { Field, Problems, ReferencePickerFor, selectClass, useLoaded } from './PublicationFormFields';
import { Hint } from './PublicationRun';
import { SuggestInput } from './reference-inputs';
import type { RuleFieldsProps } from './RuleSheet';
import { ScopePicker } from './ScopePicker';

const root = 'pricePolicy';
const cardOptions = (body: PriceCardListResponseBody) =>
  body.cards.map((card) => ({
    value: planReferenceOf(card),
    label: `${planReferenceOf(card)} · ${labelOf(commercialDirectionLabels, card.direction)} · ${labelOf(priceCardPurposeLabels, card.purpose)} · ${card.scope}`,
  }));

export function PriceFields({ draft, patch, problems, locked }: RuleFieldsProps<PricePolicyDraft>) {
  const cards = useLoaded(listPriceCards, { domain: pricingAnswersDomain });
  const rows = cards?.kind === 'outcome' ? cards.body.cards : [];
  const onCard = planDirectionOnCard(rows, draft.pricingPlan);
  const [foreign, setForeign] = useState(declaresFx(draft));
  // 打开时正文的范围就和业务范围不同的，留着单独一格；改成一样的也不收走，免得格子忽隐忽现。
  const [apart] = useState(draft.policyScope !== '' && draft.policyScope !== draft.scope);
  /** 方向一样就没有换算可言，替人定下；不一样了要重新选。 */
  const settle = (next: { direction: string; planDirection: string }) => ({
    ...next,
    conversion: next.direction && next.direction === next.planDirection ? 'NONE' : draft.conversion === 'NONE' ? '' : draft.conversion,
  });
  const select = (path: string, label: string, value: string, options: readonly ClosedSetOption[], onChange: (value: string) => void, disabled = false) => (
    <Field label={label} path={path} problems={problems}>
      <select className={selectClass} value={value} disabled={locked || disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="">未选</option>
        {value && !options.some((o) => o.value === value) ? <option value={value}>{value}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
  const write = (path: string, label: string, key: keyof PricePolicyDraft, placeholder: string) => (
    <Field label={label} path={path} problems={problems}>
      <input className={inputClass} value={draft[key]} disabled={locked} placeholder={placeholder} onChange={(e) => patch({ [key]: e.target.value } as Partial<PricePolicyDraft>)} />
    </Field>
  );
  const differs = draft.direction !== '' && draft.planDirection !== '' && draft.direction !== draft.planDirection;
  return (
    <>
      <ReferencePickerFor
        answer={cards}
        label="用哪份价格表 *"
        path={`${root}.pricingPlan`}
        problems={problems}
        value={draft.pricingPlan}
        locked={locked}
        onChange={(pricingPlan) => {
          const planDirection = planDirectionOnCard(rows, pricingPlan) ?? draft.planDirection;
          // 还没定买卖的，照价格表的来；定过的不动。
          patch({ pricingPlan, ...settle({ direction: draft.direction || planDirection, planDirection }) });
        }}
        optionsOf={cardOptions}
        emptyNote="还没有价格表。先写下它的编号@版本，价格表以后照这个编号登记。"
        unknownNote="价格表还没登记"
        manualWhenEmpty
        manualPlaceholder="价格表编号@版本"
        readFace="价格表"
      />
      <div className="grid grid-cols-2 gap-3">
        {select(`${root}.direction`, '定的是 *', draft.direction, priceDirectionOptions, (direction) => patch(settle({ direction, planDirection: draft.planDirection })))}
        {select(`${root}.planDirection`, '价格表是 *', draft.planDirection, priceDirectionOptions, (planDirection) => patch(settle({ direction: draft.direction, planDirection })), onCard !== undefined && onCard === draft.planDirection)}
      </div>
      {differs || (problems[`${root}.conversion`]?.length && draft.direction && draft.planDirection) ? (
        <div>
          {select(`${root}.conversion`, '两边方向不同，怎么换 *', draft.conversion, planBindingConversionOptions, (conversion) => patch({ conversion }))}
          <Hint>只有卖价可以引用冻结的采购价。</Hint>
        </div>
      ) : null}
      {apart ? (
        <ScopePicker label="价格管哪个范围" must path={`${root}.scope`} problems={problems} value={draft.policyScope} locked={locked} note="上一版在这里记的范围和业务范围不同，照原样带过来。" onChange={(policyScope) => patch({ policyScope })} />
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        {select(`${root}.caliber.taxDisposition`, '含不含税 *', draft.taxDisposition, taxDispositionOptions, (taxDisposition) => patch({ taxDisposition }))}
        {draft.taxDisposition && showsTaxClassification(draft) ? write(`${root}.caliber.taxClassification`, '税务分类 *', 'taxClassification', '税务主数据上的分类编号') : null}
      </div>
      {foreign ? (
        <section>
          <h3 className="mb-1 flex items-center justify-between type-value font-medium text-idpxyz-text">
            汇率怎么取
            <button
              type="button"
              className={linkClass}
              disabled={locked}
              onClick={() => {
                setForeign(false);
                patch({ fxQuoteType: '', fxAsOfSemantics: '', fxAsOfPolicyVersion: '' });
              }}
            >
              不涉及外币
            </button>
          </h3>
          <div className="grid grid-cols-2 gap-3">
            {write(`${root}.caliber.fx.quoteType`, '用哪种牌价 *', 'fxQuoteType', '和银行约定的牌价')}
            {write(`${root}.caliber.fx.asOfPolicyVersion`, '时点规则的版本 *', 'fxAsOfPolicyVersion', '例如 v1')}
          </div>
          <div className="mt-3">
            <SuggestInput
              label="按哪个时点取 *"
              path={`${root}.caliber.fx.asOfSemantics`}
              problems={problems}
              value={draft.fxAsOfSemantics}
              locked={locked}
              onChange={(fxAsOfSemantics) => patch({ fxAsOfSemantics })}
              load={listReferenceConfigurations}
              optionsOf={asOfSemanticsOptions}
              readFace="随产品发布的取价时点"
            />
          </div>
          <Problems lines={problems[`${root}.caliber.fx`]} />
        </section>
      ) : (
        <button type="button" className={linkClass} disabled={locked} onClick={() => setForeign(true)}>
          <Plus aria-hidden className="h-3.5 w-3.5" />
          涉及外币，写明汇率怎么取
        </button>
      )}
      <p className="type-body text-idpxyz-breadcrumb">它管价格表能不能照这个方向登记和使用。包裹按哪份价格表收费，看客户合同。</p>
    </>
  );
}
