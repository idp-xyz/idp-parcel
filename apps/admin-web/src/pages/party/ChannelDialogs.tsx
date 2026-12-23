// 「产品与渠道」上三个小动作的对话框：停用渠道、给账号授权改有效期、撤销账号授权。交进来的是册上此刻最新的一笔，同事中途改了它就跟着换。
import { useId, useState } from 'react';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { afterLastDay, lastDay, startOfDay, wallEnd, wallStart } from './agreement-period';
import type { ChannelAccountUseRecord, ChannelProductRecord } from './api';
import { amendmentDraftOf, amendmentPayload, amendmentProblem, revocationPayload, revocationProblem, type AmendmentDraft } from './channel-account-use-form';
import { channelProductDeactivation, futureStartCaution } from './channel-product-form';
import { accountUseInForce } from './channel-readiness';
import { Agreed } from './ChannelAccountUseForm';
import { DayPair } from './DayPair';
import { untilText } from './party-network';
import { inputClass } from './party-workspace-parts';
import { Slot } from './PublicationRun';
import { useRebase } from './rebase-draft';
import { RegisterActionDialog } from './RegisterActionDialog';

/** 从什么时候算：多半就是现在，也可以挑一天。`day` 是 null 就是现在，按点确认那一刻算。 */
function When({ now, before, after, day, locked, onChange }: { now: string; before: string; after: string; day: string | null; locked: boolean; onChange: (day: string | null) => void }) {
  const name = useId();
  return (
    <div className="space-y-1.5 type-value text-idpxyz-text" role="radiogroup" aria-label="从什么时候算">
      <label className="flex items-center gap-2">
        <input type="radio" name={name} checked={day === null} disabled={locked} onChange={() => onChange(null)} />
        {now}
      </label>
      <label className="flex items-center gap-2">
        <input type="radio" name={name} checked={day !== null} disabled={locked} onChange={() => onChange('')} />
        {before}
        <input type="date" max="9999-12-30" aria-label={before + '哪一天'} className={inputClass + ' !w-36'} value={day ?? ''} disabled={locked} onChange={(e) => onChange(e.target.value)} />
        {after}
      </label>
    </div>
  );
}
const Basis = ({ label, value, placeholder, locked, onChange }: { label: string; value: string; placeholder: string; locked: boolean; onChange: (value: string) => void }) => (
  <Slot label={label} must>
    <input className={inputClass} value={value} disabled={locked} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
  </Slot>
);

export function DeactivateDialog({ channel, impact, onClose }: { channel: ChannelProductRecord; impact: readonly string[]; onClose: () => void }) {
  const timeZone = currentDisplayTimeZone();
  const [day, setDay] = useState<string | null>(null);
  const [basis, setBasis] = useState('');
  return (
    <RegisterActionDialog
      title={`停用「${channel.name}」`}
      message="停用以后比价不再选它，也不能再给它设产品、登账号。已经出的面单不受影响；以后要恢复，改它的有效期就行。"
      impact={impact}
      confirmLabel="停用"
      cancelLabel="不停用"
      kind="channel-product"
      conflict="同事刚改过这个渠道，已经换成最新的内容，核对后再点一次「停用」"
      stamp={JSON.stringify([day, basis])}
      prepare={() =>
        channel.effectiveEndsAt
          ? { payload: null, problem: `它已经只用${untilText(channel.effectiveEndsAt)}了，不用再停；要改这一天，点「修改」` }
          : channelProductDeactivation(channel, { endsAt: day === null ? wallTimeOf(new Date(), timeZone) : afterLastDay(day), basis }, timeZone)
      }
      landedNote={day === null ? `停用了「${channel.name}」` : `「${channel.name}」用到 ${day}`}
      onClose={onClose}
    >
      {(locked) => (
        <>
          <When now="现在就停" before="用到" after="（含）" day={day} locked={locked} onChange={setDay} />
          <Basis label="来源单据" value={basis} locked={locked} placeholder="停用所凭的单据编号，如服务方的停运通知" onChange={setBasis} />
        </>
      )}
    </RegisterActionDialog>
  );
}

/** 撤销一笔授权：对方收回授权的依据与时刻。册上那一行不会消失，状态变成已撤销；撤销之后这一笔不能再续，重新同意了要另登。 */
export function RevokeDialog({ use, channelName, impact, onClose }: { use: ChannelAccountUseRecord; channelName: string; impact: readonly string[]; onClose: () => void }) {
  const timeZone = currentDisplayTimeZone();
  const [day, setDay] = useState<string | null>(null);
  const [basis, setBasis] = useState('');
  const draftOf = () => ({ basis, revokedAt: day === null ? wallTimeOf(new Date(), timeZone) : startOfDay(day) });
  return (
    <RegisterActionDialog
      title="撤销账号授权"
      message={`撤销账号 ${use.account} 在「${channelName}」上的授权。撤销后不能恢复，对方重新同意了要另登一笔；已经出的面单不受影响。`}
      impact={impact}
      confirmLabel="撤销"
      cancelLabel="不撤销"
      kind="channel-account-use-revocation"
      conflict="同事刚改过这笔授权，已经换成最新的，核对后再点一次「撤销」"
      stamp={JSON.stringify([day, basis])}
      prepare={() => {
        const draft = draftOf();
        return { payload: revocationPayload(use, draft, timeZone), problem: revocationProblem(use, draft, timeZone) };
      }}
      landedNote={`已撤销账号 ${use.account} 的授权`}
      onClose={onClose}
    >
      {(locked) => (
        <>
          <When now="现在就收回" before="从" after="起收回" day={day} locked={locked} onChange={setDay} />
          <Basis label="撤销依据" value={basis} locked={locked} placeholder="对方收回授权的单据编号" onChange={setBasis} />
        </>
      )}
    </RegisterActionDialog>
  );
}

/** 改有效期：续期或提前到期。别的格照册上原样，换账号、换渠道、换一方或换业务范围是另一笔授权。 */
export function AmendDialog({ use, channelName, onClose }: { use: ChannelAccountUseRecord; channelName: string; onClose: () => void }) {
  const timeZone = currentDisplayTimeZone();
  const [opened, setOpened] = useState<AmendmentDraft>(() => amendmentDraftOf(use, timeZone));
  const [draft, setDraft] = useState(opened);
  const rebase = useRebase({
    revision: use.revision,
    fresh: amendmentDraftOf(use, timeZone),
    opened,
    draft,
    apply: (fresh, mine) => {
      setOpened(fresh);
      setDraft(mine);
    },
  });
  const now = new Date();
  const caution = futureStartCaution(draft.effectiveStartsAt, timeZone, now, { inForce: accountUseInForce(use, now) }, '这个账号用不了，这个渠道不参加比价');
  return (
    <RegisterActionDialog
      title="改账号授权的有效期"
      message={`账号 ${use.account} 在「${channelName}」上的授权。只能改有效期；换账号、换渠道或换业务范围要另登一笔。`}
      confirmLabel="保存"
      tone="warning"
      kind="channel-account-use"
      conflict="同事刚改过这笔授权，没动的日期已经换成最新的，核对后再点一次「保存」"
      onConflict={rebase.moved}
      stamp={JSON.stringify(draft)}
      prepare={() => ({ payload: amendmentPayload(use, draft, timeZone), problem: amendmentProblem(use, draft, timeZone) })}
      landedNote={`已改账号 ${use.account} 的授权有效期`}
      onClose={onClose}
    >
      {(locked) => (
        <>
          <fieldset disabled={locked} className="min-w-0">
            <DayPair
              from={draft.effectiveStartsAt.slice(0, 10)}
              to={draft.effectiveEndsAt && lastDay(draft.effectiveEndsAt)}
              hints={{ to: '没有约定截止就空着' }}
              onFrom={(day) => setDraft({ ...draft, effectiveStartsAt: wallStart(day, opened.effectiveStartsAt) })}
              onTo={(day) => setDraft({ ...draft, effectiveEndsAt: wallEnd(day, opened.effectiveEndsAt) })}
            />
          </fieldset>
          {caution ? <p className="type-body text-[color:var(--ds-status-warning-fg)]">{caution}</p> : null}
          {/* 这次答应的日子，不会早于原来开始那天就答应。 */}
          <Agreed draft={{ ...draft, effectiveStartsAt: '' }} words="对方同意这样改" disabled={locked} onChange={(change) => setDraft({ ...draft, ...change })} />
        </>
      )}
    </RegisterActionDialog>
  );
}
