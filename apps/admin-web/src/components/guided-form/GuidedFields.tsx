import { MasterCodeField } from '../../pages/document-numbering/MasterCodeField';
import { useId, type ReactNode } from 'react';
import { Button, Input, Textarea } from '@idpxyz/ui-primitives';
import { InstantInput } from './InstantInput';
import { emptyRowFor, fieldValueOf, guidedFieldShown, guidedValuesAfterChange, suggestedName, suggestionsOf, type GuidedFieldSpec, type GuidedFormValues, type GuidedSelectOption } from './guided-forms';

const selectClass =
  'w-full rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 py-1.5 type-value text-idpxyz-text focus:outline-none focus:border-idpxyz-accent';

/**
 * 运营决定签的逐格输入。不自己读名册：这些口点名的是已有单据标识，由列表行带出、从页面给这一格的建议值里挑，或手填。
 * 仓配动作的表单另有一份带名册下拉的输入（pages/warehouse 的 GuidedActionPanel），两份读同一套字段定义。
 */
export function GuidedFields({
  fields,
  values,
  errors,
  onChange,
  companion,
}: {
  fields: readonly GuidedFieldSpec[];
  values: GuidedFormValues;
  errors: Record<string, string>;
  onChange: (path: string, next: unknown) => void;
  /** 紧挨着某一格下面的东西（挑单据、核对这一格写着的值），按格名给；没有就不摆。 */
  companion?: (path: string, value: unknown, onChange: (next: unknown) => void) => ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {fields.map((field) =>
        // 带进来的格不画输入框（GuidedFieldSpec.carried）：由页面带入，或由表单旁边的挑选写进来。
        field.carried || !guidedFieldShown(field, values) ? null : field.kind === 'rows' ? (
          <RowsField
            key={field.path}
            field={field}
            rows={Array.isArray(values[field.path]) ? (values[field.path] as GuidedFormValues[]) : []}
            form={values}
            errors={errors}
            onChange={(next) => onChange(field.path, next)}
          />
        ) : (
          <div key={field.path} className={field.kind === 'string-list' || field.kind === 'json' ? 'md:col-span-2' : undefined}>
            <ScalarField
              field={field}
              value={fieldValueOf(field, values)}
              error={errors[field.path]}
              suggestions={suggestionsOf(field, values)}
              onChange={(next) => onChange(field.path, next)}
            />
            {companion?.(field.path, fieldValueOf(field, values), (next) => onChange(field.path, next))}
          </div>
        ),
      )}
    </div>
  );
}

function ScalarField({
  field,
  value,
  error,
  suggestions = [],
  onChange,
}: {
  field: GuidedFieldSpec;
  value: unknown;
  error?: string;
  suggestions?: readonly GuidedSelectOption[];
  onChange: (next: unknown) => void;
}) {
  // 标签用 htmlFor 指到输入框：只包住文字的 label 不给输入框起名字，读屏软件念不出这一格是什么，按标签找格的走查也找不到。
  // 一张表单里同名的格（多行候选各有一格「账号使用授权」）各拿自己的 id。
  const id = useId();
  if (field.kind === 'boolean') {
    return (
      <div className="flex flex-col gap-1">
        <label className="inline-flex items-center gap-2 type-body text-idpxyz-text cursor-pointer">
          <input
            type="checkbox"
            checked={value === true}
            onChange={(event) => onChange(event.target.checked)}
            className="h-4 w-4 rounded border-idpxyz-border"
          />
          <span>{field.label}</span>
        </label>
        {field.hint ? <span className="type-caption text-idpxyz-textMuted">{field.hint}</span> : null}
        {error ? <span className="type-caption text-idpxyz-danger">{error}</span> : null}
      </div>
    );
  }

  if (field.kind === 'choices') {
    const picked = Array.isArray(value) ? (value as string[]) : [];
    return (
      <div className="flex flex-col gap-1">
        <span className="type-body text-idpxyz-textMuted">
          {field.label}
          {field.required ? <span className="ml-0.5 text-idpxyz-danger">*</span> : null}
        </span>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {(field.options ?? []).map((option) => (
            <label key={option.value} className="inline-flex items-center gap-2 type-body text-idpxyz-text cursor-pointer">
              <input
                type="checkbox"
                checked={picked.includes(option.value)}
                onChange={(event) =>
                  onChange(event.target.checked ? [...picked, option.value] : picked.filter((item) => item !== option.value))
                }
                className="h-4 w-4 rounded border-idpxyz-border"
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
        {error ? <span className="type-caption text-idpxyz-danger">{error}</span> : field.hint ? <span className="type-caption text-idpxyz-textMuted">{field.hint}</span> : null}
      </div>
    );
  }

  const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  const pickedName = suggestedName(suggestions, text.trim());
  if (field.derive) {
    // 派生格只读：下拉示所选那一项的中文，空着时说它随什么带出（写在 placeholder 里）。
    const shown = field.kind === 'select' ? (field.options?.find((option) => option.value === text)?.label ?? text) : text;
    return (
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="type-body text-idpxyz-textMuted">
          <span>{field.label}</span>
        </label>
        <Input id={id} readOnly className="font-mono bg-idpxyz-editor" value={shown} placeholder={field.placeholder} />
        {error ? <span className="type-caption text-idpxyz-danger">{error}</span> : field.hint ? <span className="type-caption text-idpxyz-textMuted">{field.hint}</span> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="type-body text-idpxyz-textMuted">
        <span>{field.label}</span>
        {field.required ? <span className="ml-0.5 text-idpxyz-danger">*</span> : null}
      </label>
      {field.masterKind ? (
        <MasterCodeField id={id} kind={field.masterKind} label={field.label} value={text} onChange={onChange} />
      ) : field.kind === 'select' ? (
        <select id={id} className={selectClass} value={text} onChange={(event) => onChange(event.target.value)}>
          <option value="">请选择…</option>
          {(field.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : field.kind === 'datetime' ? (
        <InstantInput id={id} value={text} onChange={onChange} />
      ) : field.kind === 'date' ? (
        <Input id={id} type="date" className="font-mono" value={text} onChange={(event) => onChange(event.target.value)} />
      ) : field.kind === 'minute-of-day' ? (
        <Input id={id} type="time" step={60} className="font-mono" value={text} onChange={(event) => onChange(event.target.value)} />
      ) : field.kind === 'string-list' || field.kind === 'json' ? (
        <Textarea
          id={id}
          // 一行一项的格随写着的行数长高：粘进几十个号还只露两行，人看不见自己粘了什么。
          rows={field.kind === 'json' ? 3 : Math.min(12, Math.max(2, text.split('\n').length))}
          className="font-mono type-body"
          value={text}
          placeholder={field.placeholder ?? '一行一项，或用逗号分隔'}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <>
          <Input
            id={id}
            className={field.kind === 'integer' || field.kind === 'decimal' ? 'font-mono' : undefined}
            value={text}
            placeholder={field.placeholder}
            list={suggestions.length > 0 ? `${id}-suggestions` : undefined}
            onChange={(event) => onChange(event.target.value)}
          />
          {suggestions.length > 0 ? (
            <datalist id={`${id}-suggestions`}>
              {suggestions.map((option) => (
                <option key={option.value} value={option.value} label={option.label} />
              ))}
            </datalist>
          ) : null}
        </>
      )}
      {pickedName ? <span className="type-caption text-idpxyz-text">{pickedName}</span> : null}
      {error ? <span className="type-caption text-idpxyz-danger">{error}</span> : field.hint ? <span className="type-caption text-idpxyz-textMuted">{field.hint}</span> : null}
    </div>
  );
}

function RowsField({
  field,
  rows,
  form,
  errors,
  onChange,
}: {
  field: GuidedFieldSpec;
  rows: GuidedFormValues[];
  /** 整份表单的值：行里一格的候选与连带可能要看表单上别的格。 */
  form: GuidedFormValues;
  errors: Record<string, string>;
  onChange: (next: GuidedFormValues[]) => void;
}) {
  const rowFields = field.rowFields ?? [];
  const rowLabel = field.rowLabel ?? field.label;
  return (
    <div className="md:col-span-2 flex flex-col gap-2 rounded border border-idpxyz-border p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="type-body font-medium text-idpxyz-text">
          {field.label}
          {field.required ? <span className="ml-0.5 text-idpxyz-danger">*</span> : null}
        </div>
        <Button type="button" variant="outline" onClick={() => onChange([...rows, emptyRowFor(rowFields)])}>
          + 添加{rowLabel}
        </Button>
      </div>
      {field.hint ? <p className="type-caption text-idpxyz-textMuted">{field.hint}</p> : null}
      {errors[field.path] ? <p className="type-caption text-idpxyz-danger">{errors[field.path]}</p> : null}
      {rows.map((row, index) => (
        <div key={index} className="rounded border border-idpxyz-border p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="type-caption text-idpxyz-textMuted">
              {rowLabel} #{index + 1}
            </span>
            <Button type="button" variant="outline" onClick={() => onChange(rows.filter((_row, i) => i !== index))}>
              删除
            </Button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {rowFields.filter((sub) => guidedFieldShown(sub, row)).map((sub) => (
              <ScalarField
                key={sub.path}
                field={sub}
                value={fieldValueOf(sub, row)}
                error={errors[`${field.path}[${index}].${sub.path}`]}
                suggestions={suggestionsOf(sub, row, form)}
                onChange={(next) => onChange(rows.map((item, i) => (i === index ? guidedValuesAfterChange(rowFields, item, sub.path, next, form) : item)))}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
