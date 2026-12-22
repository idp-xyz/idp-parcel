import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { Field } from './PublicationFormFields';
import { afterLastDay, annualEnd, lastDay, midnight, startOfDay } from './agreement-period';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import type { SupplierAgreementDraft } from './supplier-agreement-form';
import { FieldLabel } from '../../components/FieldHelp';

export function AgreementPeriodFields({
  draft,
  patch,
  problems,
  locked,
}: {
  draft: SupplierAgreementDraft;
  patch: (change: Partial<SupplierAgreementDraft>) => void;
  problems: Record<string, string[]>;
  locked: boolean;
}) {
  const { effectiveStartsAt: start, effectiveEndsAt: end } = draft;
  const [time, setTime] = useState(!!((start && !midnight(start)) || (end && !midnight(end))));
  const zone = currentDisplayTimeZone();
  const today = wallTimeOf(new Date(), zone);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <FieldLabel label="有效期" help={'按 ' + zone + ' 计算。按日签约时，截止日期当天仍有效。精确到时刻时，截止时刻起不再适用。'} />
        <Button size="sm" variant="outline" disabled={locked || !annualEnd(start)} onClick={() => patch({ effectiveEndsAt: annualEnd(start) })}>
          一年
        </Button>
        <Button
          size="sm"
          variant={end ? 'outline' : 'default'}
          aria-pressed={!end}
          disabled={locked}
          onClick={() => patch({ effectiveEndsAt: '' })}
        >
          长期有效
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={locked}
          onClick={() => {
            setTime(true);
            patch({ effectiveStartsAt: today });
          }}
        >
          从现在起
        </Button>
        <label className="ml-auto flex items-center gap-1 type-body">
          <input
            type="checkbox"
            checked={time}
            disabled={locked}
            onChange={(e) => {
              if (!e.target.checked) {
                if (
                  [start, end].some((v) => v && !midnight(v)) &&
                  !window.confirm('改为按日生效将覆盖原时刻。起始日和截止日均按整日计算，确认切换？')
                )
                  return;
                patch({ effectiveStartsAt: startOfDay(start.slice(0, 10)), effectiveEndsAt: afterLastDay(lastDay(end)) });
              }
              setTime(e.target.checked);
            }}
          />
          精确到时刻
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label={time ? '生效时刻 *' : '生效日期 *'}
          path="effectiveStartsAt"
          alsoPaths={['supplierAgreement.effectiveStartsAt']}
          problems={problems}
        >
          <Input
            type={time ? 'datetime-local' : 'date'}
            step={time ? 'any' : 1}
            disabled={locked}
            value={time ? start : start.slice(0, 10)}
            onChange={(e) => patch({ effectiveStartsAt: time ? e.target.value : startOfDay(e.target.value) })}
          />
        </Field>
        <Field
          label={time ? '截止时刻（不含）' : '有效至（含）'}
          path="effectiveEndsAt"
          alsoPaths={['supplierAgreement.effectiveEndsAt']}
          problems={problems}
        >
          <Input
            type={time ? 'datetime-local' : 'date'}
            step={time ? 'any' : 1}
            disabled={locked}
            value={time ? end : lastDay(end)}
            max={time ? undefined : '9999-12-30'}
            onChange={(e) => patch({ effectiveEndsAt: time ? e.target.value : afterLastDay(e.target.value) })}
          />
        </Field>
      </div>
      {time ? <span className="type-caption text-idpxyz-textMuted">时区 · {zone}，截止时刻起失效</span> : null}
    </div>
  );
}
