import { useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneBanner } from '../../components/status-tone';
import { formatInstant, wallTimeOf } from '../moment';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { timeZoneRegistrationAnswerOf, registrantWords, timeZoneHistoryOf, numberingZoneStateOf, ruleRowsOf } from './rows';
import { registerNumberingTimeZone, type DocumentNumberingReadBody } from './api';
import { usePlan, PlanFields, ChangeDialog, ZonePicker, WithdrawDialog, link, type Changed } from './ChangeFields';
import { zoneAt, pendingVersions } from './planning';

export const versionLabel = { IN_FORCE: '生效中', NOT_YET_EFFECTIVE: '待生效', SUPERSEDED: '已替代', WITHDRAWN: '已撤回' };

export function TimeZoneDialog({
  body,
  mayWrite,
  close,
  changed,
}: {
  body: DocumentNumberingReadBody;
  mayWrite: boolean;
  close: () => void;
  changed: Changed;
}) {
  const current = numberingZoneStateOf(body);
  const entries = timeZoneHistoryOf(body.numberingTimeZoneVersions, body.at);
  const names = useOperatorNames();
  const first = !entries.length;
  const [zone, select] = useState('');
  const [editing, edit] = useState(first && mayWrite);
  const [busy, setBusy] = useState(false);
  const [problem, report] = useState('');
  const [withdraw, setWithdraw] = useState('');
  const plan = usePlan(body, first);
  const [oldRevision] = useState(body.revision);
  const stale = body.revision !== oldRevision;
  const active = zoneAt(body, plan.instant);
  const missing = ruleRowsOf(body).filter((r) => r.dateZone.withoutNumber);
  const same = !!zone && zone === active;
  const submit = async () => {
    setBusy(true);
    const answer = await registerNumberingTimeZone({ timeZone: zone, effectiveFrom: plan.instant, change: plan.change });
    setBusy(false);
    const result = timeZoneRegistrationAnswerOf(answer);
    if (result.landed) changed(plan.instant ? '已安排编号时区变更' : '编号时区已设置为 ' + zone);
    else report(result.words);
  };
  const at = new Date(plan.instant ?? body.at);
  return (
    <>
      <ChangeDialog
        title={editing ? (first ? '设置编号时区' : '修改编号时区') : '编号时区'}
        close={close}
        busy={busy}
        dirty={editing && (!!zone || plan.dirty)}
        footer={
          mayWrite ? (
            editing ? (
              <Button size="sm" className={primaryActionClass} disabled={busy || stale || same || !zone || !plan.valid} onClick={submit}>
                {first ? '确认设置' : '确认修改'}
              </Button>
            ) : (
              <Button size="sm" className={primaryActionClass} onClick={() => edit(true)}>
                修改编号时区
              </Button>
            )
          ) : undefined
        }
      >
        <div className="space-y-4 overflow-y-auto p-5">
          {current.configured && (
            <p>
              当前编号时区　<strong>{current.currentZone}</strong>
            </p>
          )}
          {editing && (
            <>
              <ZonePicker
                zone={zone}
                select={(value) => {
                  select(value);
                  report('');
                }}
              />
              <PlanFields plan={plan} body={body} />
              {same && <p role="alert">所选时区与该时刻的有效时区相同。</p>}
              {zone && (
                <p className="rounded bg-idpxyz-editor p-3">
                  按所选时区，{plan.instant ? '生效时' : '当前'}当地时间为 {wallTimeOf(at, zone).replace('T', ' ')}
                  。日期和流水重置使用当地日历。
                </p>
              )}
            </>
          )}
          {missing.length > 0 && (
            <div className={'space-y-1 rounded border p-3 ' + statusToneBanner.warning}>
              <p>
                {missing.length} 类单据当前不带号，包括{missing.map((r) => r.type.name).join('、')}。
              </p>
              <p>设置生效后新开立的单据才会出号，此前开立的单据不补号。</p>
            </div>
          )}
          <p className="text-idpxyz-breadcrumb">
            网点、仓库和结算账户优先使用自身业务时区。未设置时才采用公司编号时区。已生成的编号保持不变。
          </p>
          {pendingVersions(body.numberingTimeZoneVersions, body.at).map((v) => (
            <p key={v.effectiveFrom}>
              已安排 {formatInstant(v.effectiveFrom)} 改用 {v.timeZone}
            </p>
          ))}
          {!!entries.length && (
            <section className="space-y-2">
              <h3 className="font-semibold">变更历史</h3>
              {entries.map((item) => {
                const v = body.numberingTimeZoneVersions.find((entry) => entry.effectiveFrom === item.effectiveFrom)!;
                return (
                  <div key={item.key} className="space-y-1 border-t border-idpxyz-border pt-2 break-words">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong>{item.timeZone}</strong>
                      <span>{versionLabel[item.standing]}</span>
                      {mayWrite && !editing && item.standing === 'NOT_YET_EFFECTIVE' && (
                        <button className={link} onClick={() => setWithdraw(item.effectiveFrom)}>
                          撤回计划
                        </button>
                      )}
                    </div>
                    <p>生效时间　{formatInstant(item.effectiveFrom)}</p>
                    <p>
                      {registrantWords(item.registeredBy, names)} · {formatInstant(item.registeredAt)} · {v.reason || '未记录变更原因'}
                    </p>
                    {v.withdrawal && (
                      <p>
                        撤回　{registrantWords(v.withdrawal.by, names)} · {formatInstant(v.withdrawal.at)} · {v.withdrawal.reason}
                      </p>
                    )}
                  </div>
                );
              })}
            </section>
          )}
        </div>
        {(stale || problem) && (
          <p role="alert" className="px-5 py-2 text-idpxyz-danger">
            {stale ? '规则已变化，请关闭并重新打开核对。' : problem}
          </p>
        )}
      </ChangeDialog>
      {withdraw && (
        <WithdrawDialog
          body={body}
          at={withdraw}
          label={'编号时区 ' + entries.find((v) => v.effectiveFrom === withdraw)?.timeZone}
          close={() => setWithdraw('')}
          changed={changed}
        />
      )}
    </>
  );
}
