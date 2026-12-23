// 「登记渠道」与「修改」同一张表单：本公司在哪家渠道服务方那里买的哪一项服务。产品设置与账号授权只收册上、在它们开始那一刻有效的
// 渠道，比价只选此刻有效的，所以要先在这里登。
import { useState, type FormEvent } from 'react';
import { PencilLine, Truck } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { CodeIssue, useMasterCode } from '../document-numbering/MasterCodeField';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { lastDay, wallEnd, wallStart } from './agreement-period';
import { registerCommercial, type BusinessPartyRecord, type ChannelProductRecord } from './api';
import type { ChannelCover } from './channel-cover';
import {
  channelProductDirty,
  channelProductDraftFromRecord,
  channelProductGaps,
  channelProductOfferedAt,
  channelProductPayload,
  emptyChannelProductDraft,
  futureStartCaution,
  type ChannelProductDraft,
} from './channel-product-form';
import { DayPair } from './DayPair';
import { businessPartyPickerOptions, supplierPickerOptions } from './party-registration-fields';
import { inputClass, linkClass, outline, Sheet } from './party-workspace-parts';
import { registrationIssue } from './publication-run';
import { SearchableSelect, type PickerOption } from './PublicationFormFields';
import { Footer, Hint, Slot } from './PublicationRun';
import { useRebase } from './rebase-draft';
import { registrationGroup } from './unsaved-guard';
import { useSheetForm } from './WorkspaceFrame';

/** 单位的选单；往来单位册读不到时退回手填编号：在不在册、停没停用由服务端判，读不到不等于没有。 */
export const PartyPick = ({ label, options, value, disabled, onChange }: { label: string; options: PickerOption[] | null; value: string; disabled?: boolean; onChange: (id: string) => void }) =>
  options ? (
    <SearchableSelect ariaLabel={label} options={options} value={value} disabled={disabled} unknownNote="往来单位册里没有这个编号" onChange={onChange} />
  ) : (
    <input aria-label={label} className={inputClass + ' font-mono'} placeholder="往来单位读不到，先手填编号" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
  );

export function ChannelProductForm({
  cover,
  parties,
  record,
  provider: asked = '',
  onDirty,
  onClose,
  onDone,
}: {
  cover: ChannelCover;
  /** 往来单位册；没读到是 null。 */
  parties: readonly BusinessPartyRecord[] | null;
  /** 改的是哪一条；编号不能换。没有就是新登。 */
  record?: ChannelProductRecord;
  /** 从哪家服务方那里点进来的：新登时先选好它。 */
  provider?: string;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  onDone: (channelId: string, said: string, next: string) => void;
}) {
  const zone = currentDisplayTimeZone();
  const [opened, setOpened] = useState<ChannelProductDraft>(() => (record ? channelProductDraftFromRecord(record, zone) : { ...emptyChannelProductDraft(), revision: '1', provider: asked, effectiveStartsAt: wallTimeOf(new Date(), zone) }));
  const [draft, setDraft] = useState(opened);
  const [ownCode, setOwnCode] = useState(false);
  const [tried, setTried] = useState(false);
  const [alarm, setAlarm] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const code = useMasterCode(record ? null : 'CHANNEL_PRODUCT');
  const { form, live, point, finish } = useSheetForm(registrationGroup('channel-product'), { unsaved: busy || channelProductDirty(draft, opened), running: busy, onDirty });
  const latest = record && (cover.byChannel.get(record.channelProductId)?.record ?? record);
  const rebase = useRebase({
    revision: latest?.revision ?? 0,
    fresh: latest ? channelProductDraftFromRecord(latest, zone) : opened,
    opened,
    draft,
    apply: (fresh, mine) => {
      setOpened(fresh);
      setDraft(mine);
      setAlarm('');
      setNote('同事刚改过它。没动的格已经换成最新的，你改的还在，核对后再保存。');
    },
  });
  const patch = (change: Partial<ChannelProductDraft>) => {
    setAlarm('');
    setDraft({ ...draft, ...change });
  };

  const typed = draft.channelProductId.trim();
  const taken = record ? undefined : cover.byChannel.get(typed);
  const sending = { ...draft, channelProductId: typed || code.preview };
  const issues: Record<string, string> = Object.fromEntries(channelProductGaps(sending, zone).map((gap) => [gap.path, gap.text]));
  // 登记册按同一个编号接着往下记：不拦的话，想新登一个渠道，会无声地把别的渠道改掉。
  if (taken) issues.channelProductId = `这个编号已经给了「${taken.name}」，换一个；要改那一条，点开它再点「修改」`;
  const issue = (key: string) => (tried || (key === 'channelProductId' && taken) ? issues[key] : undefined);
  const now = new Date();
  const caution = futureStartCaution(draft.effectiveStartsAt, zone, now, { inForce: !!latest && channelProductOfferedAt(latest, now) }, '这个渠道不参加比价');
  const provider = cover.providers.find((p) => p.id === draft.provider);
  const agreed = (cover.records.agreements ?? []).some((a) => a.supplier === draft.provider);
  const lacks = draft.provider && cover.records.agreements ? (provider ? provider.agreement.state === 'none' && provider.agreement.text : !agreed && '还没签协议') : '';

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    setAlarm('');
    if (Object.keys(issues).length) return point();
    setNote('');
    setBusy(true);
    const id = record?.channelProductId ?? (typed || (await code.take()));
    if (!live.current) return;
    if (!id) return setBusy(false);
    const answer = await registerCommercial('channel-product', channelProductPayload({ ...sending, channelProductId: id }, zone));
    const conflict = record ? '同事刚改过它，等最新的读回来再保存' : typed ? `编号 ${id} 已经用过，换一个` : `编号 ${id} 已经用过，再点一次会换一个`;
    const wrong = registrationIssue(answer, record ? '保存' : '登记', conflict);
    if (!live.current) return;
    setBusy(false);
    if (wrong) {
      setAlarm(wrong);
      if (record && wrong === conflict) rebase.moved();
      if (!record && !typed && wrong.includes(id)) code.releaseIntent();
      return;
    }
    finish();
    const name = draft.name.trim();
    if (record) onDone(id, `「${name}」改好了`, '改之前的内容留在变更记录里');
    else onDone(id, `登记了渠道「${name}」`, '接着登账号、设哪些产品能走它，齐了才出得了单');
  };

  return (
    <Sheet icon={record ? PencilLine : Truck} title={record ? '改渠道' : '登记渠道'} intro={latest ? `${latest.name} · ${latest.channelProductId}` : '在哪家服务方那里买的哪一项服务'} onClose={onClose}>
      <form ref={form} className="space-y-4" noValidate onSubmit={(e) => void save(e)}>
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <Slot label="名称" must issue={issue('name')}>
            <input className={inputClass} placeholder="看得出是哪项服务，如 USPS Ground Advantage" value={draft.name} data-wrong={issue('name') ? '' : undefined} onChange={(e) => patch({ name: e.target.value })} />
          </Slot>
          <Slot label="渠道服务方" must issue={issue('provider')} as="div">
            <div data-wrong={issue('provider') ? '' : undefined}>
              <PartyPick label="渠道服务方" options={parties && supplierPickerOptions({ parties: [...parties] })} value={draft.provider} disabled={busy} onChange={(id) => patch({ provider: id })} />
            </div>
            <Hint>{lacks ? <span className="text-[color:var(--ds-status-warning-fg)]">{lacks}，签了协议，比价才算得出成本。</span> : '卖这项服务、开面单、给我们开账单的那一方；经渠道商买的就选渠道商。'}</Hint>
          </Slot>
          <Slot label="标称承运商" as="div">
            <PartyPick label="标称承运商" options={parties && businessPartyPickerOptions({ parties: [...parties] })} value={draft.carrier} disabled={busy} onChange={(id) => patch({ carrier: id })} />
            <Hint>最后送货的那家，只供查看和筛选；和服务方是同一家就空着。</Hint>
          </Slot>
          <DayPair
            from={draft.effectiveStartsAt.slice(0, 10)}
            to={draft.effectiveEndsAt && lastDay(draft.effectiveEndsAt)}
            issues={{ from: issue('effectiveStartsAt'), to: issue('effectiveEndsAt') }}
            hints={record?.effectiveEndsAt ? { to: '清空就恢复长期有效' } : undefined}
            onFrom={(day) => patch({ effectiveStartsAt: wallStart(day, opened.effectiveStartsAt) })}
            onTo={(day) => patch({ effectiveEndsAt: wallEnd(day, opened.effectiveEndsAt) })}
          />
          {caution ? <p className="type-body text-[color:var(--ds-status-warning-fg)]">{caution}</p> : null}
          <Slot label="来源单据" must issue={issue('basis')}>
            <input className={inputClass} placeholder={record ? '这次改动所凭的单据编号' : '开通它所凭的单据编号，如开户确认单'} value={draft.basis} data-wrong={issue('basis') ? '' : undefined} onChange={(e) => patch({ basis: e.target.value })} />
          </Slot>
          {record ? null : code.unruled || ownCode || typed ? (
            <Slot label="编号" must={code.unruled} issue={issue('channelProductId')}>
              <input
                className={inputClass + ' font-mono'}
                placeholder={code.preview ? `空着自动排，${code.preview}` : '给它起一个编号'}
                value={draft.channelProductId}
                data-wrong={issue('channelProductId') ? '' : undefined}
                onChange={(e) => patch({ channelProductId: e.target.value })}
              />
              <Hint>面单、比价和价格都按编号认它，登了不能换。</Hint>
            </Slot>
          ) : code.preview ? (
            <p className="flex items-center gap-2 type-body text-idpxyz-breadcrumb">
              <span>
                编号 <span className="font-mono">{code.preview}</span>，登记时自动排
              </span>
              {code.rule?.allowManual ? (
                <button type="button" className={linkClass} onClick={() => setOwnCode(true)}>
                  自己填
                </button>
              ) : null}
            </p>
          ) : null}
          <CodeIssue code={code} />
        </fieldset>
        {note ? (
          <p role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">
            {note}
          </p>
        ) : null}
        <Footer>
          {alarm ? (
            <span role="alert" className="min-w-0 flex-1 type-body text-idpxyz-danger">
              {alarm}
            </span>
          ) : null}
          <Button type="button" variant="outline" className={outline} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="default" className={primaryActionClass + ' type-body'} disabled={busy || code.pending}>
            {busy ? '正在保存…' : alarm ? '再试一次' : record ? '保存' : '登记'}
          </Button>
        </Footer>
      </form>
    </Sheet>
  );
}
