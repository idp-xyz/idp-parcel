import type { ReactNode } from 'react';
import { guidedValuesOf, type GuidedFieldSpec, type GuidedFormDefinition, type GuidedFormValues } from '../../components/guided-form/guided-forms';
import { requirementLabel } from './admission-coverage-view';
import { Instant, RecordFields, type RecordField } from './record-parts';
import type { ProposalRecord } from './registration-api';
import { ScopeRef } from './ScopeNames';
import { formSections, rescopeItemLabels, resumptionForm, stageReviewForm, takeoverForm } from './registration-forms';

// 一条提议的内容：照提议人填表时的分组与各格的名字摆回去——确认人要在确认前看懂这一份会登记什么，一屏 JSON 做不到。
// 字段定义与分组就是表单用的那一份，表单多一格这里跟着多一格。认不出的命令、定义里没有的格照旧能在「原始内容」里看到。

const definitions: Record<string, GuidedFormDefinition> = {
  'stage-review': stageReviewForm,
  resume: resumptionForm([]),
  takeover: takeoverForm,
};

function shown(field: GuidedFieldSpec, value: unknown): ReactNode {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') return null;
  if (field.kind === 'datetime') return <Instant value={text} />;
  if (field.kind === 'select') return field.options?.find((option) => option.value === text)?.label ?? text;
  // 事实种类在报文里是编码，确认人要看的是它在页上的名字。
  if (field.path.endsWith('.factKind')) return requirementLabel({ factKind: text });
  return text;
}

function fieldsOf(specs: readonly GuidedFieldSpec[], values: GuidedFormValues): RecordField[] {
  return specs.flatMap((field) => {
    const value = shown(field, values[field.path]);
    return value === null ? [] : [{ label: field.label, value, mono: field.kind === 'text' }];
  });
}

export function ProposalContent({ proposal }: { proposal: ProposalRecord }) {
  const definition = definitions[proposal.command];
  const sections = formSections[proposal.command as keyof typeof formSections];
  const raw = (
    <details>
      <summary className="cursor-pointer select-none type-caption text-idpxyz-textMuted hover:text-idpxyz-text">原始内容</summary>
      <pre className="mt-1 max-h-72 overflow-auto rounded bg-idpxyz-editor p-2 font-mono type-caption text-idpxyz-text">{JSON.stringify(proposal.payload, null, 2)}</pre>
    </details>
  );
  if (proposal.command === 'admission-rescope') {
    const text = (key: string) => (typeof proposal.payload[key] === 'string' ? (proposal.payload[key] as string) : '');
    const labels = rescopeItemLabels(proposal.payload);
    return (
      <div className="space-y-3">
        <RecordFields
          columns={1}
          fields={[
            { label: '新的对象范围', value: text('toScope') ? <ScopeRef value={text('toScope')} stacked /> : '' },
            { label: '切换时刻', value: text('switchAt') ? <Instant value={text('switchAt')} /> : '' },
            { label: '改归依据', value: text('basis') },
          ]}
        />
        <section>
          <h4 className="mb-1.5 type-caption font-bold text-idpxyz-textBright">改归的写入 {labels.length} 项</h4>
          <ul className="flex flex-wrap gap-1.5">
            {labels.map((label) => (
              <li key={label} className="rounded border border-idpxyz-border bg-idpxyz-editor px-2 py-0.5 type-caption text-idpxyz-text">
                {label}
              </li>
            ))}
          </ul>
        </section>
        {raw}
      </div>
    );
  }
  if (definition === undefined || sections === undefined) return raw;
  const values = guidedValuesOf(definition.fields, proposal.payload);
  return (
    <div className="space-y-3">
      {sections.map((section) => {
        const specs = definition.fields.filter((field) => section.paths.includes(field.path));
        const scalars = fieldsOf(specs.filter((field) => field.kind !== 'rows'), values);
        const lists = specs
          .filter((field) => field.kind === 'rows')
          .map((field) => ({ field, rows: Array.isArray(values[field.path]) ? (values[field.path] as GuidedFormValues[]) : [] }))
          .filter((list) => list.rows.length > 0);
        if (scalars.length === 0 && lists.length === 0) return null;
        return (
          <section key={section.title}>
            <h4 className="mb-1.5 type-caption font-bold text-idpxyz-textBright">{section.title}</h4>
            {scalars.length > 0 ? <RecordFields fields={scalars} columns={1} /> : null}
            {lists.map(({ field, rows }) => (
              <div key={field.path} className="mt-2 space-y-2">
                {rows.map((row, index) => (
                  <div key={index} className="rounded-md bg-idpxyz-editor px-3 py-2.5">
                    <p className="mb-1.5 type-caption text-idpxyz-textMuted">
                      {field.rowLabel ?? field.label} {index + 1}
                    </p>
                    <RecordFields fields={fieldsOf(field.rowFields ?? [], row)} columns={1} />
                  </div>
                ))}
              </div>
            ))}
          </section>
        );
      })}
      {raw}
    </div>
  );
}
