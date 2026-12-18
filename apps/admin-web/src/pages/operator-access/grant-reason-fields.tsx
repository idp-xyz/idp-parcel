import { Input } from '@idpxyz/ui-primitives';
import { selectClass } from '../party/PublicationFormFields';
import { grantReasons, type GrantReasonDraft } from './grant-checklist';

export function GrantReasonFields({
  value,
  onChange,
  disabled,
}: {
  value: GrantReasonDraft;
  onChange: (value: GrantReasonDraft) => void;
  disabled: boolean;
}) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
      <label className="flex min-w-0 flex-col gap-1 type-body">
        <span className="text-idpxyz-textMuted">授权原因</span>
        <select
          className={`${selectClass} !h-7 !py-0`}
          required
          disabled={disabled}
          value={value.reason}
          onChange={(event) => onChange({ ...value, reason: event.target.value })}
        >
          <option value="" disabled>请选择授权原因</option>
          {grantReasons.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
        </select>
      </label>
      <label className="flex min-w-0 flex-col gap-1 type-body">
        <span className="text-idpxyz-textMuted">补充说明（选填）</span>
        <Input
          value={value.note}
          onChange={(event) => onChange({ ...value, note: event.target.value })}
          placeholder="可填写审批单号或具体原因"
          disabled={disabled}
          className="type-body"
        />
      </label>
    </div>
  );
}
