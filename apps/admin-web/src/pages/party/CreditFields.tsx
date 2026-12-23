import { useEffect, useState } from 'react';
import { listCurrencyEnablements } from '../reference-data/api';
import { enabledCodesFromAnswer, enabledCurrencyOptions } from '../reference-data/enabled-codes';
import { useRefdataNames } from '../use-refdata-names';
import { commercialPolicyLoaders, listGroupLegalEntities, listResolutionKeys } from './api';
import { pointsTextOf, creditCurrencies, majorTextOf, minorTextOf, percentInputOf } from './credit-amount';
import { ratioBaseCodesOf, type CreditPolicyDraft } from './credit-policy-form';
import { legalEntityPickerOptions } from './party-registration-fields';
import { inputClass } from './party-workspace-parts';
import { authorityLevelLabels, creditRatioBaseLabels, labelOf } from './presentation';
import { fetchPublicationVocabulary } from './publication-draft-api';
import { Problems, ReferencePicker, SearchableSelect, useLoaded, VocabularySelect } from './PublicationFormFields';
import { Hint, Slot, Wrong } from './PublicationRun';
import { SuggestedInput } from './reference-inputs';
import type { RuleFieldsProps } from './RuleSheet';

const loadVocabulary = () => fetchPublicationVocabulary('CREDIT_POLICY');
const loadSettlements = commercialPolicyLoaders.SETTLEMENT_POLICY;
const loadCredits = commercialPolicyLoaders.CREDIT_POLICY;
const LIMIT = 'creditPolicy.limit';

/** 接单依据和已有的信用政策里用着的词：填得一字不差才对得上，给出来让人选。 */
function useCreditWords() {
  const keys = useLoaded(listResolutionKeys);
  const credits = useLoaded(loadCredits);
  const pairs = [
    ...(keys?.kind === 'outcome' ? keys.body.keys.flatMap((k) => k.versions.flatMap((v) => (v.credit ? [{ level: v.credit.level, type: v.credit.chargeType }] : []))) : []),
    ...(credits?.kind === 'outcome' && credits.body.kind === 'CREDIT_POLICY' ? credits.body.policies.map((p) => ({ level: p.authorityLevel, type: p.chargeType })) : []),
  ];
  const words = (list: string[], names: Record<string, string> = {}) => [...new Set(list)].sort().map((value) => ({ value, label: labelOf(names, value) }));
  return { levels: words(pairs.map((p) => p.level), authorityLevelLabels), types: words(pairs.map((p) => p.type)) };
}

export function CreditFields({ draft, patch, problems, locked }: RuleFieldsProps<CreditPolicyDraft>) {
  const vocabulary = useLoaded(loadVocabulary);
  const settlements = useLoaded(loadSettlements);
  const names = useRefdataNames();
  const enabled = enabledCodesFromAnswer(useLoaded(listCurrencyEnablements));
  const words = useCreditWords();
  const policies = settlements?.kind === 'outcome' && settlements.body.kind === 'SETTLEMENT_POLICY' ? settlements.body.policies : [];
  const used = creditCurrencies(policies, draft.legalEntity);
  const [chosen, setChosen] = useState('');
  const currency = chosen || used[0] || '';
  const [byRatio, setByRatio] = useState(draft.limitRatioBasisPoints.trim() !== '');
  // 敲到一半的原样留在格里，换得成数的才写进草稿。`amount` 是 null 就是没动过：册上记的数额不变，换货币只是换一种念法。
  const [text, setText] = useState<{ amount: string | null; ratio: string }>({ amount: null, ratio: percentInputOf(draft.limitRatioBasisPoints) });
  const amount = text.amount ?? majorTextOf(draft.limitMinor, currency);
  const wrong = byRatio ? pointsTextOf(text.ratio).issue : minorTextOf(amount, currency).issue;
  const lines = problems[LIMIT];
  const [stored, setStored] = useState(draft.limitMinor);
  const minor = text.amount === null ? null : minorTextOf(text.amount, currency).minor;
  // 换公司、换货币、小数位这会儿才读到，都会让同一个数换算出不同的数额：格里显着什么货币，记的就得是哪种货币的数额。
  useEffect(() => {
    if (!byRatio && minor !== null && minor !== draft.limitMinor) patch({ limitMinor: minor });
  }, [byRatio, minor]);
  const pick = (ratio: boolean) => {
    if (ratio === byRatio) return;
    setByRatio(ratio);
    if (ratio) setStored(draft.limitMinor);
    patch(ratio ? { limitMinor: '', limitRatioBasisPoints: pointsTextOf(text.ratio).points } : { limitRatioBasisPoints: '', ratioBase: '', limitMinor: minor ?? stored });
  };
  return (
    <>
      <ReferencePicker
        label="公司主体 *"
        path="creditPolicy.legalEntity"
        problems={problems}
        value={draft.legalEntity}
        locked={locked}
        onChange={(legalEntity) => {
          patch({ legalEntity });
          // 这家公司的账期有自己的货币，就跟着换；没有的话先前选的留着。
          if (policies.length && creditCurrencies(policies, legalEntity).length) setChosen('');
        }}
        load={listGroupLegalEntities}
        optionsOf={legalEntityPickerOptions}
        emptyNote="还没有登记公司主体，先去「公司主体」登记。"
        readFace="公司主体"
      />
      <div className="grid grid-cols-2 gap-3">
        <SuggestedInput label="额度等级 *" path="creditPolicy.authorityLevel" problems={problems} value={draft.authorityLevel} locked={locked} options={words.levels} hint="和接单依据上写的一致才用得上" onChange={(authorityLevel) => patch({ authorityLevel })} />
        <SuggestedInput label="管哪类费用 *" path="creditPolicy.chargeType" problems={problems} value={draft.chargeType} locked={locked} options={words.types} hint="和接单依据上写的一致才用得上" onChange={(chargeType) => patch({ chargeType })} />
      </div>
      <div data-wrong={lines?.length || wrong ? '' : undefined}>
        <div className="mb-1 flex items-center gap-3 type-body text-idpxyz-text">
          <span>
            额度<span className="ml-0.5 text-idpxyz-danger">*</span>
          </span>
          <span role="group" aria-label="额度怎么给" className="bp-seg">
            <button type="button" disabled={locked} aria-pressed={!byRatio} onClick={() => pick(false)}>
              给定数额
            </button>
            <button type="button" disabled={locked} aria-pressed={byRatio} onClick={() => pick(true)}>
              按比例
            </button>
          </span>
        </div>
        {byRatio ? (
          <div className="grid grid-cols-2 gap-3">
            <Slot label="比例（%）">
              <input
                className={inputClass}
                inputMode="decimal"
                disabled={locked}
                placeholder="例如 30"
                value={text.ratio}
                onChange={(e) => {
                  setText({ ...text, ratio: e.target.value });
                  patch({ limitRatioBasisPoints: pointsTextOf(e.target.value).points });
                }}
              />
            </Slot>
            <VocabularySelect
              label="按什么算 *"
              path="creditPolicy.ratioBase"
              setName="ratioBase"
              kind="CREDIT_POLICY"
              codes={vocabulary?.kind === 'outcome' ? ratioBaseCodesOf(vocabulary.body.sets) : null}
              vocabulary={vocabulary}
              labels={creditRatioBaseLabels}
              problems={problems}
              value={draft.ratioBase}
              locked={locked}
              onChange={(ratioBase) => patch({ ratioBase })}
            />
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Slot label="金额">
              <input
                className={inputClass}
                inputMode="decimal"
                disabled={locked}
                placeholder="例如 50000；0 是不给信用"
                value={amount}
                onChange={(e) => {
                  setText({ ...text, amount: e.target.value });
                  patch({ limitMinor: minorTextOf(e.target.value, currency).minor });
                }}
              />
            </Slot>
            <Slot label="按哪种货币填" as="div">
              <SearchableSelect
                ariaLabel="按哪种货币填"
                options={enabledCurrencyOptions(enabled ?? used, names)}
                emptyLabel="货币"
                value={currency}
                disabled={locked}
                onChange={setChosen}
              />
            </Slot>
          </div>
        )}
        {wrong ? <Wrong>{wrong}</Wrong> : <Problems lines={lines} />}
        {byRatio ? null : <Hint>{draft.limitMinor && !currency ? `原来记的是 ${draft.limitMinor}（最小货币单位），选了货币就换成金额。` : '规则里只存数额，不存货币；接单时按客户的结算币种比，要选那一种来填。'}</Hint>}
      </div>
    </>
  );
}
