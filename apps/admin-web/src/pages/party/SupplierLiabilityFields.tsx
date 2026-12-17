import { Button, Input } from '@idpxyz/ui-primitives';
import { useClaimTerms } from '../visibility/use-claim-terms';
import { claimKindWord, lossClaimKind } from './claim-deadline-terms';
import type { ClaimCompensationDraft } from './claim-compensation-form';
import { emptyClaimCompensationDraft } from './claim-compensation-form';
import { ClaimCompensationRow, supplierCompensationWords } from './ClaimCompensationRow';
import { ClaimKindField, useClaimKinds, type ClaimKinds } from './ClaimKindField';
import { fieldProblemText } from './field-problem-text';
import { calendarOptions } from './natural-days-options';
import { fetchPublicationVocabulary } from './publication-draft-api';
import { Field, ProblemText, SearchableSelect, VocabularySelect, useLoaded } from './PublicationFormFields';
import { serviceRuleCodesOf } from './customer-service-rule-form';
import {
  claimLimitPath,
  nextSupplierClaimLimit,
  supplierClaimLimitPayloadOf,
  supplierCompensationPath,
  supplierLiabilityPath,
  type SupplierClaimLimitDraft,
  type SupplierLiabilityDraft,
} from './supplier-liability-form';
import { limitLeavingLossUncovered, supplierClaimLimitExample, supplierClaimReceiptLabels, supplierClaimStartLabels } from './supplier-liability-terms';

const book = 'SUPPLIER_AGREEMENT';
const loadVocabulary = () => fetchPublicationVocabulary(book);

interface Props {
  liability: SupplierLiabilityDraft;
  problems: Record<string, string[]>;
  locked: boolean;
  onChange: (next: SupplierLiabilityDraft) => void;
}

/**
 * 出了事怎么赔：最晚哪天要向这家供应商提索赔、它按什么赔、赔多少。两张表都可以空着——很多协议压根没写，追偿时由经办的人填期限、
 * 核定金额并写明依据；写了的，系统照它算截止日与应追偿金额。
 */
export function SupplierLiabilityFields({ liability, problems, locked, onChange }: Props) {
  const vocabulary = useLoaded(loadVocabulary);
  const sets = vocabulary?.kind === 'outcome' ? vocabulary.body.sets : null;
  const codesOf = (name: string) => (sets ? serviceRuleCodesOf(sets, name) : null);
  const terms = useClaimTerms();
  const claimKinds = useClaimKinds(terms.terms, terms.unread);
  const { claimLimits, compensations } = liability;
  const patchLimit = (index: number, change: Partial<SupplierClaimLimitDraft>) =>
    onChange({ ...liability, claimLimits: claimLimits.map((row, at) => (at === index ? { ...row, ...change } : row)) });
  const patchCompensation = (index: number, change: Partial<ClaimCompensationDraft>) =>
    onChange({ ...liability, compensations: compensations.map((row, at) => (at === index ? { ...row, ...change } : row)) });
  const uncovered = limitLeavingLossUncovered(claimLimits);
  const addLossLimit = (after: number) => {
    const row = { ...claimLimits[after], claimKind: lossClaimKind, startsFrom: '' };
    onChange({ ...liability, claimLimits: [...claimLimits.slice(0, after + 1), row, ...claimLimits.slice(after + 1)] });
  };
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h3 className="type-value font-medium text-idpxyz-text">出了事怎么赔</h3>
        <p className="mt-1 type-caption text-idpxyz-textMuted">
          货丢了、坏了、晚了，照这里向它追偿：系统算出最晚哪天要提、该赔多少。协议没写的可以空着，到时由经办的人填。
        </p>
      </div>

      <div className="flex items-center justify-between">
        <h4 className="type-body font-medium text-idpxyz-text">最晚哪天要向它提出索赔（{claimLimits.length} 行）</h4>
        <Button
          variant="outline"
          disabled={locked}
          onClick={() => onChange({ ...liability, claimLimits: [...claimLimits, nextSupplierClaimLimit(claimLimits)] })}
        >
          加一行期限
        </Button>
      </div>
      {claimLimits.map((row, index) => (
        <ClaimLimitRow
          key={index}
          index={index}
          row={row}
          problems={problems}
          locked={locked}
          claimKinds={claimKinds}
          startCodes={codesOf('startsFrom')}
          receiptCodes={codesOf('countsWhen')}
          vocabulary={vocabulary}
          onAddLossRow={uncovered === index && row.claimKind !== lossClaimKind ? () => addLossLimit(index) : undefined}
          lossNeverStarts={uncovered === index && row.claimKind === lossClaimKind}
          onChange={(change) => patchLimit(index, change)}
          onRemove={() => onChange({ ...liability, claimLimits: claimLimits.filter((_, at) => at !== index) })}
        />
      ))}

      <div className="flex items-center justify-between">
        <h4 className="type-body font-medium text-idpxyz-text">它赔多少（{compensations.length} 行）</h4>
        <Button
          variant="outline"
          disabled={locked}
          onClick={() =>
            onChange({
              ...liability,
              compensations: [...compensations, { ...emptyClaimCompensationDraft(), currency: compensations[compensations.length - 1]?.currency ?? '' }],
            })
          }
        >
          加一行赔付
        </Button>
      </div>
      {compensations.map((row, index) => (
        <ClaimCompensationRow
          key={index}
          index={index}
          path={supplierCompensationPath(index)}
          book={book}
          words={supplierCompensationWords}
          row={row}
          problems={problems}
          locked={locked}
          basisCodes={codesOf('basis')}
          vocabulary={vocabulary}
          kindField={
            <ClaimKindField
              label="索赔类型"
              path={`${supplierCompensationPath(index)}.claimKind`}
              emptyOption="全部类型"
              claimKinds={claimKinds}
              value={row.claimKind}
              problems={problems}
              locked={locked}
              onChange={(claimKind) => patchCompensation(index, { claimKind })}
            />
          }
          onChange={(change) => patchCompensation(index, change)}
          onRemove={() => onChange({ ...liability, compensations: compensations.filter((_, at) => at !== index) })}
        />
      ))}
      {claimLimits.length + compensations.length > 0 ? (
        <p className="type-caption text-idpxyz-textMuted">两张表里，每一种索赔类型各一行，另可有一行管全部类型；单列的先用。</p>
      ) : null}
      <RowProblems lines={problems[supplierLiabilityPath]} />
    </section>
  );
}

function RowProblems({ lines = [] }: { lines?: string[] }) {
  return lines.map((line) => (
    <span key={line} className="block type-caption text-idpxyz-danger">
      <ProblemText problem={fieldProblemText(line)} />
    </span>
  ));
}

type Vocabulary = Parameters<typeof VocabularySelect>[0]['vocabulary'];

function ClaimLimitRow({
  index,
  row,
  problems,
  locked,
  claimKinds,
  startCodes,
  receiptCodes,
  vocabulary,
  lossNeverStarts,
  onAddLossRow,
  onChange,
  onRemove,
}: {
  index: number;
  row: SupplierClaimLimitDraft;
  problems: Record<string, string[]>;
  locked: boolean;
  claimKinds: ClaimKinds;
  startCodes: string[] | null;
  receiptCodes: string[] | null;
  vocabulary: Vocabulary;
  lossNeverStarts: boolean;
  onAddLossRow?: () => void;
  onChange: (change: Partial<SupplierClaimLimitDraft>) => void;
  onRemove: () => void;
}) {
  const path = claimLimitPath(index);
  const example = supplierClaimLimitExample(supplierClaimLimitPayloadOf(row), new Date());
  const days = (label: string, key: 'claimDays' | 'noticeDays', placeholder: string) => (
    <Field label={label} path={`${path}.${key}`} problems={problems}>
      <Input
        value={row[key]}
        disabled={locked}
        inputMode="numeric"
        className="type-value"
        placeholder={placeholder}
        onChange={(event) => onChange({ [key]: event.target.value })}
      />
    </Field>
  );
  return (
    <div className="rounded border border-idpxyz-border p-3 flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="type-body text-idpxyz-textMuted">期限第 {index + 1} 行</span>
        <Button variant="outline" disabled={locked} onClick={onRemove}>
          删这一行
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <ClaimKindField
          label="索赔类型"
          path={`${path}.claimKind`}
          emptyOption="全部类型"
          claimKinds={claimKinds}
          value={row.claimKind}
          problems={problems}
          locked={locked}
          onChange={(claimKind) => onChange({ claimKind })}
        />
        <VocabularySelect
          label="从哪天数起 *"
          path={`${path}.startsFrom`}
          setName="startsFrom"
          kind={book}
          codes={startCodes}
          vocabulary={vocabulary}
          labels={supplierClaimStartLabels}
          problems={problems}
          value={row.startsFrom}
          locked={locked}
          onChange={(startsFrom) => onChange({ startsFrom })}
        />
        {days('几天内要提出索赔 *', 'claimDays', '例如 30；周末与节假日都算')}
        {days('几天内要先通知它', 'noticeDays', '没写要先通知就留空')}
        <VocabularySelect
          label="做到哪一步算提出 *"
          path={`${path}.countsWhen`}
          setName="countsWhen"
          kind={book}
          codes={receiptCodes}
          vocabulary={vocabulary}
          labels={supplierClaimReceiptLabels}
          problems={problems}
          value={row.countsWhen}
          locked={locked}
          onChange={(countsWhen) => onChange({ countsWhen })}
        />
        <Field label="按哪个时区数天 *" path={`${path}.calendar`} problems={problems}>
          <SearchableSelect
            options={calendarOptions()}
            value={row.calendar}
            disabled={locked}
            unknownLabel={`${row.calendar}（系统算不出，请重选）`}
            onChange={(calendar) => onChange({ calendar })}
          />
        </Field>
      </div>
      {example ? <p className="type-body text-idpxyz-text">{example}</p> : null}
      {lossNeverStarts ? (
        <p className="type-body text-idpxyz-danger">丢失的包裹不会有签收，从签收数起就算不出截止日。请改成从它承运或办理的那天数起。</p>
      ) : null}
      {onAddLossRow ? (
        <div className="flex flex-wrap items-center gap-2 type-body text-idpxyz-text">
          <span>丢失的包裹不会有签收，这一行对它算不出截止日。</span>
          {locked ? null : (
            <Button variant="outline" size="sm" type="button" onClick={onAddLossRow}>
              给{claimKindWord(lossClaimKind)}单列一行
            </Button>
          )}
        </div>
      ) : null}
      <RowProblems lines={problems[path]} />
    </div>
  );
}
