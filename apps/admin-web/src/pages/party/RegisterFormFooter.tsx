import { Button } from '@idpxyz/ui-primitives';
import { RegistrationAnswerNote, type RegistrationPanelState } from '../../components/registration';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { problemNote } from './presentation';

/** 渠道产品页三张登记表单共用的底部：还差几处、保存钮、登记册没收下时的答复。收下了表单由页面收走，不在这里报。 */
export function RegisterFormFooter({
  gapCount,
  state,
  outcomeLabels,
  onSubmit,
  timeZone,
  note,
}: {
  gapCount: number;
  state: RegistrationPanelState;
  outcomeLabels: Record<string, string>;
  onSubmit: () => void;
  timeZone: string;
  note: string;
}) {
  const busy = state.kind === 'submitting';
  return (
    <>
      {gapCount > 0 ? <p className="type-body text-idpxyz-danger">还有 {gapCount} 处要改，见上面标红的格。</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="default" className={primaryActionClass} disabled={busy} onClick={onSubmit}>
          {busy ? '保存中…' : '保存'}
        </Button>
        <RegistrationAnswerNote
          state={state}
          owner={moduleInfoById['channel-product-catalog'].owner}
          outcomeLabels={outcomeLabels}
          problemNote={problemNote}
        />
      </div>
      <p className="type-caption text-idpxyz-breadcrumb">
        时间按本地时刻（{timeZone}）填。{note}
      </p>
    </>
  );
}
