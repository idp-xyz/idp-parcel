import { useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { serverNow } from '../../query/server-clock';
import { formatInstant } from '../moment';
import { FormFrame } from '../network/network-fields';
import { MomentField } from '../shipment-request/label-fields';
import { Line, Note, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { endOf, placeOf, windowAt, windowIssues, windowJob, windowText, type PreAdviceWindow } from './pre-advice-window';

/** 定预报多早多晚算数。改一次记一条，以前收的货照当时定的算。 */
export function PreAdviceWindowForm({ windows, ...sheet }: SheetForm & { windows: readonly PreAdviceWindow[] }) {
  const [draft, setDraft] = useState({ lead: '', grace: '', from: '', basis: '' });
  const write = useShipmentWrite({ unsaved: Object.values(draft).some(Boolean), domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const set = (change: Partial<typeof draft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...change }));
  };
  const now = serverNow().getTime();
  const issues = windowIssues(draft, windows, now);
  const shown = write.tried ? issues : {};
  const standing = windowAt(windows, now);
  const until = draft.from && !issues.from ? placeOf(windows, draft.from).until : undefined;
  const hint = until ? `只管到 ${formatInstant(until)}，那以后照已经定过的。` : '空着就从现在起，只管以后收的货。已经收了、正等着认的，要往前填到收它以前。';
  return (
    <FormFrame
      icon={CalendarClock}
      title="预报多早多晚算数"
      intro={standing ? `现在是${windowText(standing)}` : '公司还没定'}
      write={{ ...write, busy: write.busy, doing: '正在记…' }}
      submit="定下来"
      onSubmit={() => void write.write(Object.keys(issues).length > 0, [windowJob(draft, windows)])}
      onClose={sheet.onClose}
    >
      <p className="type-body text-idpxyz-text">客户报了哪天送哪几件，货真到的时候和报的时间差多少以内，还照那份预报认是谁的。超出去的要另有送货单，或者照跟踪号认。</p>
      <Line label="可以早到几个小时" value={draft.lead} placeholder="如：24" issue={shown.lead} onChange={(lead) => set({ lead })} />
      <Line label="可以晚到几个小时" value={draft.grace} placeholder="如：12" issue={shown.grace} onChange={(grace) => set({ grace })} />
      <MomentField label="从什么时候起算" value={draft.from} issue={shown.from} hint={hint} onChange={(from) => set({ from })} />
      <Line label="凭什么定的" value={draft.basis} placeholder="如：和客户说好的送货约定" issue={shown.basis} onChange={(basis) => set({ basis })} />
      {windows.length ? (
        <Note good>
          <span className="block">以前定过的：</span>
          <ul aria-label="以前定过的" className="mt-1 space-y-1">
            {windows.map((window) => (
              <li key={window.effectiveFrom}>
                {windowText(window)}
                <span className="block type-caption leading-5 text-idpxyz-breadcrumb">
                  {formatInstant(window.effectiveFrom)} 起{endOf(window) ? `，到 ${formatInstant(endOf(window)!)}` : ''} · {window.basis}
                </span>
              </li>
            ))}
          </ul>
        </Note>
      ) : null}
    </FormFrame>
  );
}
