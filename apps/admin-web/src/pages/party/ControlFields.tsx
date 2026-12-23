import { ArrowUp, Plus, X } from 'lucide-react';
import { emptyControlItemDraft, controlPolicyCodesOf, type ControlItemDraft, type ControlPolicyDraft } from './pre-acceptance-financial-control-policy-form';
import { linkClass } from './party-workspace-parts';
import { controlFailureDispositionLabels, controlKindLabels, jointPassConditionLabels } from './presentation';
import { fetchPublicationVocabulary } from './publication-draft-api';
import { Problems, useLoaded, VocabularySelect } from './PublicationFormFields';
import { ChargeScopeInput, ResponsiblePartyInput } from './ReferenceSuggestions';
import type { RuleFieldsProps } from './RuleSheet';

const kind = 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY';
const root = 'preAcceptanceFinancialControlPolicy';
const loadVocabulary = () => fetchPublicationVocabulary(kind);

/** 控制一项一块，从上往下做；谁先谁后就是摆的先后，不用填顺序号。 */
export function ControlFields({ draft, patch, problems, locked }: RuleFieldsProps<ControlPolicyDraft>) {
  const vocabulary = useLoaded(loadVocabulary);
  const codes = (name: string) => (vocabulary?.kind === 'outcome' ? controlPolicyCodesOf(vocabulary.body.sets, name) : null);
  const { controls } = draft;
  const put = (at: number, change: Partial<ControlItemDraft>) => patch({ controls: controls.map((row, i) => (i === at ? { ...row, ...change } : row)) });
  const lift = (at: number) => patch({ controls: controls.map((row, i) => (i === at - 1 ? controls[at] : i === at ? controls[at - 1] : row)) });
  const select = (path: string, label: string, setName: string, labels: Record<string, string>, value: string, onChange: (value: string) => void) => (
    <VocabularySelect {...{ label, path, setName, kind, vocabulary, labels, problems, value, locked, onChange }} codes={codes(setName)} />
  );
  return (
    <>
      <section className="space-y-3">
        <h3 className="type-value font-medium text-idpxyz-text">接单前依次做</h3>
        {controls.map((row, i) => {
          const path = `${root}.controls[${i}]`;
          return (
            <div key={i} role="group" aria-label={`第 ${i + 1} 项控制`} data-wrong={problems[path]?.length ? '' : undefined} className="rounded-lg border border-idpxyz-border p-3">
              <div className="mb-2 flex items-center gap-1 type-body text-idpxyz-breadcrumb">
                <span className="mr-auto">第 {i + 1} 项</span>
                {i ? (
                  <button type="button" className="sw-icon !h-6 !w-6" disabled={locked} aria-label={`第 ${i + 1} 项往前挪`} title="往前挪" onClick={() => lift(i)}>
                    <ArrowUp aria-hidden className="h-3.5 w-3.5" />
                  </button>
                ) : null}
                {controls.length > 1 ? (
                  <button type="button" className="sw-icon !h-6 !w-6" disabled={locked} aria-label={`去掉第 ${i + 1} 项`} title="去掉" onClick={() => patch({ controls: controls.filter((_, at) => at !== i) })}>
                    <X aria-hidden className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              <div className="grid grid-cols-2 gap-3">
                {select(`${path}.control`, '做什么 *', 'control', controlKindLabels, row.control, (control) => put(i, { control }))}
                {select(`${path}.onFailure`, '不通过怎么办 *', 'onFailure', controlFailureDispositionLabels, row.onFailure, (onFailure) => put(i, { onFailure }))}
                <ChargeScopeInput label="管哪项费用 *" path={`${path}.chargeScope`} problems={problems} value={row.chargeScope} locked={locked} onChange={(chargeScope) => put(i, { chargeScope })} />
                <ResponsiblePartyInput label="没通过由谁负责 *" path={`${path}.responsibility`} problems={problems} value={row.responsibility} locked={locked} hint="选公司或单位，也可以写条款、岗位" onChange={(responsibility) => put(i, { responsibility })} />
              </div>
              <Problems lines={problems[path]} />
            </div>
          );
        })}
        <Problems lines={problems[`${root}.controls`]} />
        <button type="button" className={linkClass} disabled={locked} onClick={() => patch({ controls: [...controls, emptyControlItemDraft()] })}>
          <Plus aria-hidden className="h-3.5 w-3.5" />
          再加一项
        </button>
      </section>
      {select(`${root}.jointPassCondition`, '怎样算通过 *', 'jointPassCondition', jointPassConditionLabels, draft.jointPassCondition, (jointPassCondition) => patch({ jointPassCondition }))}
      <p className="type-body text-idpxyz-breadcrumb">用在哪份合同上，由合同指定。某项费用不做控制，也在合同里写明，这里不用填。</p>
    </>
  );
}
