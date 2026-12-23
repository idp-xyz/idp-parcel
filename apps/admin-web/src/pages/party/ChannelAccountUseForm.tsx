// 「登账号」：在哪个渠道、用哪个账号、账号由谁提供、我们哪家公司用、管哪片业务、到什么时候。账号缺省认渠道服务方开给我们的；客户自带
// 或关联公司名下的另选单位。我们这一方只从公司主体里选。授权编号由系统起。
import { useRef, useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { useMasterRules } from '../document-numbering/use-master-rules';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { lastDay, wallEnd, wallStart } from './agreement-period';
import { registerCommercial, type BusinessPartyRecord, type GroupLegalEntityRecord } from './api';
import {
  channelAccountUseDirty,
  channelAccountUseGaps,
  channelAccountUsePayload,
  emptyChannelAccountUseDraft,
  holderOn,
  liveUsesLike,
  newAuthorizationId,
  ourCompanyOptions,
  type AmendmentDraft,
  type ChannelAccountUseDraft,
} from './channel-account-use-form';
import { partyShort, type ChannelCover } from './channel-cover';
import { channelProductOfferedAt, channelProductOptionsOf, channelStartProblem, startNotBeforeChannel } from './channel-product-form';
import { PartyPick } from './ChannelProductForm';
import { DayPair } from './DayPair';
import { businessPartyPickerOptions } from './party-registration-fields';
import { inputClass, outline, Sheet } from './party-workspace-parts';
import { registrationIssue, ruleIn } from './publication-run';
import { SearchableSelect } from './PublicationFormFields';
import { Footer, Hint, Slot, Wrong } from './PublicationRun';
import { ScopePicker } from './ScopePicker';
import { registrationGroup } from './unsaved-guard';
import { useSheetForm } from './WorkspaceFrame';

export interface AccountStart {
  channel?: string;
  /** 从往来单位过来时知道的：用谁的账号、给我们哪家公司用。 */
  holder?: string;
  company?: string;
}

/** 对方同意没有要人亲口答；答了同意，日子先替人填上。 */
export function Agreed({ draft, words, disabled, issues = {}, onChange }: { draft: Pick<AmendmentDraft, 'agreed' | 'publishedAt' | 'effectiveStartsAt'>; words: string; disabled?: boolean; issues?: { agreed?: string; publishedAt?: string }; onChange: (change: Pick<AmendmentDraft, 'agreed' | 'publishedAt'>) => void }) {
  const today = () => {
    const now = wallTimeOf(new Date(), currentDisplayTimeZone());
    return draft.effectiveStartsAt && draft.effectiveStartsAt < now ? draft.effectiveStartsAt : now;
  };
  const wrong = issues.agreed ?? (draft.agreed ? issues.publishedAt : undefined);
  return (
    <div data-wrong={wrong ? '' : undefined}>
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 type-value text-idpxyz-text">
        <label className="flex items-center gap-2">
          <input type="checkbox" className="h-3.5 w-3.5 shrink-0" checked={draft.agreed} disabled={disabled} onChange={(e) => onChange({ agreed: e.target.checked, publishedAt: e.target.checked ? draft.publishedAt || today() : draft.publishedAt })} />
          {words}
        </label>
        {draft.agreed ? (
          <label className="flex items-center gap-2 type-body">
            <input type="date" max="9999-12-30" aria-label="对方哪天同意的" className={inputClass + ' !w-36'} value={draft.publishedAt.slice(0, 10)} disabled={disabled} onChange={(e) => onChange({ agreed: true, publishedAt: wallStart(e.target.value, draft.publishedAt) })} />
            同意的
          </label>
        ) : null}
      </div>
      {wrong ? <Wrong>{wrong}</Wrong> : null}
    </div>
  );
}

export function ChannelAccountUseForm({
  cover,
  parties,
  entities,
  start,
  onChannel,
  onDirty,
  onClose,
  onDone,
}: {
  cover: ChannelCover;
  /** 往来单位与公司主体两册；没读到是 null。 */
  parties: readonly BusinessPartyRecord[] | null;
  entities: readonly GroupLegalEntityRecord[] | null;
  start: AccountStart;
  /** 一个渠道都还没有，先去登一个。 */
  onChannel: () => void;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  onDone: (authorizationId: string, said: string, next: string) => void;
}) {
  const zone = currentDisplayTimeZone();
  const { channels, uses } = cover.records;
  const recordOf = (id: string) => channels?.find((c) => c.channelProductId === id);
  /** 走它的产品都在同一片业务上，授权多半也是那一片。 */
  const scopeFor = (id: string) => {
    const scopes = new Set(cover.byChannel.get(id)?.products.map((p) => p.scope));
    return scopes.size === 1 ? [...scopes][0] : '';
  };
  const [opened] = useState<ChannelAccountUseDraft>(() => {
    const { holder = '', company = '' } = start;
    // 只知道用谁的账号：那家只有一个渠道在用，就是它。
    const own = holder ? (channels ?? []).filter((c) => c.providerPartyId === holder && channelProductOfferedAt(c, new Date())) : [];
    const channel = start.channel ?? (own.length === 1 ? own[0].channelProductId : '');
    return {
      ...emptyChannelAccountUseDraft(),
      channel,
      scope: scopeFor(channel),
      ...(holder ? { holder: holderOn({ holder: 'other', otherHolder: holder }, recordOf(channel)?.providerPartyId ?? ''), otherHolder: holder } : {}),
      // 只有一家公司的不必每次点一下。
      grantee: company || (entities?.length === 1 ? entities[0].partyId : ''),
      effectiveStartsAt: startNotBeforeChannel(wallTimeOf(new Date(), zone), recordOf(channel), zone),
    };
  });
  const [draft, setDraft] = useState(opened);
  const [tried, setTried] = useState(false);
  const [alarm, setAlarm] = useState('');
  const [busy, setBusy] = useState(false);
  const rules = useMasterRules(true);
  /** 上一回没等到答复的那一笔：没改过就照原样再送，服务端认得出是同一笔，不会登出两笔来。 */
  const unsure = useRef<{ draft: ChannelAccountUseDraft; id: string } | null>(null);
  const { form, live, point, finish } = useSheetForm(registrationGroup('channel-account-use'), { unsaved: busy || channelAccountUseDirty(draft, opened), running: busy, onDirty });
  const patch = (change: Partial<ChannelAccountUseDraft>) => {
    setAlarm('');
    setDraft({ ...draft, ...change });
  };

  const intro = '用哪个账号在这个渠道上下单、出面单';
  if (!channels?.length || !uses)
    return (
      <Sheet icon={KeyRound} title="登账号" intro={intro} onClose={onClose}>
        <p className="type-body text-idpxyz-text">{channels?.length ? '已有的授权这会儿读不到，刷新以后再登。' : '账号要登在一个渠道上，还没有登过渠道。先登一个，它那一行上接着就能登账号。'}</p>
        {channels?.length ? null : (
          <Button type="button" variant="outline" className={outline + ' mt-3'} onClick={onChannel}>
            登记渠道
          </Button>
        )}
      </Sheet>
    );
  const channel = recordOf(draft.channel);
  const provider = channel?.providerPartyId ?? '';
  const issues: Record<string, string> = Object.fromEntries(channelAccountUseGaps(draft, zone).map((gap) => [gap.path, gap.text]));
  const misfit = channel && channelStartProblem(channel, draft.effectiveStartsAt, zone);
  if (misfit) issues.effectiveStartsAt = misfit;
  const issue = (key: string) => (tried || (key === 'effectiveStartsAt' && misfit) ? issues[key] : undefined);
  const now = new Date();
  const alike = liveUsesLike(draft, uses, now);
  const names = new Map((parties ?? []).map((p) => [p.partyId, p.partyName]));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    setAlarm('');
    if (Object.keys(issues).length) return point();
    const authorizationId = unsure.current?.draft === draft ? unsure.current.id : newAuthorizationId(draft.channel, uses);
    setBusy(true);
    const answer = await registerCommercial('channel-account-use', channelAccountUsePayload(draft, { provider, authorizationId }, zone));
    const wrong = registrationIssue(answer, '登记', '刚有同事登了一笔，再点一次');
    unsure.current = answer.kind === 'outcome' ? null : { draft, id: authorizationId };
    if (!live.current) return;
    setBusy(false);
    if (wrong) return setAlarm(wrong);
    finish();
    onDone(authorizationId, `登了账号 ${draft.account.trim()}`, `「${channel?.name ?? draft.channel}」有账号可用了；改有效期、撤销都在这一笔上办`);
  };
  /** 挑的正是渠道开始那天：那天零点渠道还没开始，跟着它的时刻。 */
  const startOn = (day: string) => {
    const at = wallStart(day, opened.effectiveStartsAt);
    const follows = startNotBeforeChannel(at, channel, zone);
    return at && follows.slice(0, 10) === day ? follows : at;
  };

  return (
    <Sheet icon={KeyRound} title="登账号" intro={intro} onClose={onClose}>
      <form ref={form} className="space-y-4" noValidate onSubmit={(e) => void save(e)}>
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <Slot label="渠道" must issue={issue('channel')} as="div">
            <div data-wrong={issue('channel') ? '' : undefined}>
              <SearchableSelect
                ariaLabel="渠道"
                options={channelProductOptionsOf(channels, names, now)}
                value={draft.channel}
                disabled={busy}
                unknownNote="渠道产品册里没有这个编号"
                onChange={(id) => patch({ channel: id, holder: holderOn(draft, recordOf(id)?.providerPartyId ?? ''), scope: scopeFor(id) || draft.scope, effectiveStartsAt: startNotBeforeChannel(draft.effectiveStartsAt, recordOf(id), zone) })}
              />
            </div>
          </Slot>
          <Slot label="账号" must issue={issue('account')}>
            <input className={inputClass + ' font-mono'} placeholder="下单用的业务账号，不是登录密码" value={draft.account} data-wrong={issue('account') ? '' : undefined} onChange={(e) => patch({ account: e.target.value })} />
          </Slot>
          <fieldset className="min-w-0 space-y-1.5" data-wrong={issue('otherHolder') ? '' : undefined}>
            <legend className="mb-1 type-body text-idpxyz-text">
              账号由谁提供<span className="ml-0.5 text-idpxyz-danger">*</span>
            </legend>
            <label className="flex items-center gap-2 type-value text-idpxyz-text">
              <input type="radio" name="account-holder" checked={draft.holder === 'provider'} onChange={() => patch({ holder: 'provider', otherHolder: '' })} />
              {provider ? `${partyShort(cover.book, provider)} 开给我们的` : '渠道服务方开给我们的'}
            </label>
            <label className="flex items-center gap-2 type-value text-idpxyz-text">
              <input type="radio" name="account-holder" checked={draft.holder === 'other'} onChange={() => patch({ holder: 'other' })} />
              借别的单位的，如客户自带、关联公司名下的
            </label>
            {draft.holder === 'other' ? (
              <div className="pl-6">
                <PartyPick label="提供账号的单位" options={parties && businessPartyPickerOptions({ parties: [...parties] })} value={draft.otherHolder} disabled={busy} onChange={(id) => patch({ otherHolder: id })} />
                {issue('otherHolder') ? <Wrong>{issue('otherHolder')}</Wrong> : null}
              </div>
            ) : null}
          </fieldset>
          <Slot label="我们哪家公司用" must issue={issue('grantee')} as="div">
            <div data-wrong={issue('grantee') ? '' : undefined}>
              {entities ? (
                <SearchableSelect ariaLabel="我们哪家公司用" options={ourCompanyOptions({ entities: [...entities] })} value={draft.grantee} disabled={busy} unknownNote="公司主体里没有这一家" onChange={(id) => patch({ grantee: id })} />
              ) : (
                <p className="type-body text-idpxyz-danger">公司主体这会儿读不到，刷新以后再登。</p>
              )}
            </div>
            <Hint>要和这些运单的公司主体是同一家，不然出面单会停下。</Hint>
          </Slot>
          <div data-wrong={issue('scope') ? '' : undefined}>
            <ScopePicker
              automatic={rules.answer !== null && ruleIn(rules.answer, 'COMMERCIAL_SCOPE') !== null}
              label="业务范围"
              must
              path="scope"
              problems={issue('scope') ? { scope: [issue('scope')!] } : {}}
              value={draft.scope}
              locked={busy}
              onChange={(scope) => patch({ scope })}
            />
          </div>
          {alike.length ? (
            <p className="rounded border border-idpxyz-border bg-idpxyz-inputBg px-3 py-2 type-body leading-5 text-idpxyz-text">
              这个渠道在这片业务上已经有有效的授权：账号 {alike.map((use) => use.account).join('、')}。只想延长，点开那一笔改有效期；换一个账号才在这里另登。
            </p>
          ) : null}
          <DayPair
            from={draft.effectiveStartsAt.slice(0, 10)}
            to={draft.effectiveEndsAt && lastDay(draft.effectiveEndsAt)}
            issues={{ from: issue('effectiveStartsAt'), to: issue('effectiveEndsAt') }}
            hints={{ to: '没有约定截止就空着' }}
            onFrom={(day) => patch({ effectiveStartsAt: startOn(day) })}
            onTo={(day) => patch({ effectiveEndsAt: wallEnd(day) })}
          />
          <Agreed draft={draft} words="对方已经同意我们用这个账号" issues={{ agreed: issue('agreed'), publishedAt: issue('publishedAt') }} onChange={patch} />
        </fieldset>
        <Footer>
          {alarm ? (
            <span role="alert" className="min-w-0 flex-1 type-body text-idpxyz-danger">
              {alarm}
            </span>
          ) : null}
          <Button type="button" variant="outline" className={outline} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="default" className={primaryActionClass + ' type-body'} disabled={busy}>
            {busy ? '正在保存…' : alarm ? '再试一次' : '登记'}
          </Button>
        </Footer>
      </form>
    </Sheet>
  );
}
