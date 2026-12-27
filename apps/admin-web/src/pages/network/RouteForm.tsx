import { useMemo, useState } from 'react';
import { Route as RouteIcon } from 'lucide-react';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useCustomerNames } from '../shipment-request/use-customer-names';
import { parcelNoOf } from '../shipment-request/ref-no';
import { Line, Note, Pick, Results, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { ReadAgain, useOnce } from '../shipment-request/label-fields';
import { formatMoney } from '../settlement/money';
import { useRefdataNames } from '../use-refdata-names';
import type { ApiResult } from '../catalogue-api';
import { listInitialRouteTies, listParcelRouteStandings, listRerouteSuggestions } from './api';
import { FormFrame } from './network-fields';
import { choiceOfSuggestion, choiceOfTie, routeJob, togetherWith, type RouteChoice, type RouteChoiceKind } from './route-draft';
import type { RouteNames } from './route-standing';
import { versionedCodeText } from './route-selection';

// 路线规划页的表单：几条一样便宜定走哪条，和原来的路走不了改走哪条；一直没有路、复核比出几条一样便宜的，走改路那一口，话照头一次定的说。两件事一种填法：选一条、勾上一起定的几件、写一句为什么。

const texts: Readonly<Record<RouteChoiceKind, { title: string; what: string; submit: string; hint: string; gone: string }>> = {
  choose: { title: '几条一样便宜，定一条', what: '走哪条', submit: '就走这条', hint: '如：这条少转一次', gone: '这一件现在不用人定了：刚有同事定过，或者系统重新比出了一条。' },
  reroute: { title: '原来的路走不了，换一条', what: '改走哪条', submit: '改走这条', hint: '如：原来那条停运三天，这条晚到一天', gone: '这一件现在不用改路了：刚有同事改过，或者货往前走了以后系统重新比过。' },
};

/** 等着定的整队里头一批，加上打开的这一件：它可能排在这一批以外。 */
async function choicesOf(kind: RouteChoiceKind, parcel: string): Promise<ApiResult<RouteChoice[]>> {
  const pending = { filters: { state: ['PENDING'] }, pageSize: 200 } as const;
  if (kind === 'choose') {
    const [mine, all] = await Promise.all([listInitialRouteTies({ ...pending, q: parcel }), listInitialRouteTies({ ...pending, sort: 'settledAt' })]);
    if (mine.kind !== 'outcome') return mine;
    if (all.kind !== 'outcome') return all;
    return { ...mine, body: unique([...mine.body.ties, ...all.body.ties].map(choiceOfTie), parcel) };
  }
  const [mine, all] = await Promise.all([listRerouteSuggestions({ ...pending, q: parcel }), listRerouteSuggestions({ ...pending, sort: 'recordedAt' })]);
  if (mine.kind !== 'outcome') return mine;
  if (all.kind !== 'outcome') return all;
  return { ...mine, body: unique([...mine.body.suggestions, ...all.body.suggestions].map(choiceOfSuggestion), parcel) };
}
const unique = (choices: readonly RouteChoice[], first: string) => {
  const by = new Map<string, RouteChoice>();
  for (const choice of choices) if (!by.has(choice.parcel)) by.set(choice.parcel, choice);
  return [...by.values()].sort((a, b) => Number(b.parcel === first) - Number(a.parcel === first));
};

export function RouteForm({ kind, parcel, names, ...sheet }: { kind: RouteChoiceKind; parcel: string; names: RouteNames } & SheetForm) {
  const read = useOnce(() => choicesOf(kind, parcel));
  const [candidate, setCandidate] = useState('');
  const [basis, setBasis] = useState('');
  const [chosen, setChosen] = useState<string[] | null>(null);
  const write = useShipmentWrite({ unsaved: !!candidate || !!basis || chosen !== null, domain: 'network', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const customers = useCustomerNames();
  const refdata = useRefdataNames();
  const mine = read.body?.find((each) => each.parcel === parcel);
  const text = texts[mine?.first ? 'choose' : kind];
  const peers = useMemo(() => (mine && read.body ? togetherWith(mine, read.body) : []), [mine, read.body]);
  const numberOf = useParcelNumbers(peers.map((each) => each.parcel));
  const { documentNumber, unread, note } = numberOf(parcel);
  // 取消了的不给定：定了系统会照着备运输。有没有取消还没读到时，只默认勾打开的这一件，别的由人自己勾。
  const cancelled = (each: RouteChoice) => numberOf(each.parcel).cancelled;
  const open = peers.filter((each) => !cancelled(each));
  // 缺省连同一票的一起定；别的票要人自己勾。
  const parcels = open.map((each) => each.parcel).filter((each, index) => (chosen ? chosen.includes(each) : each === parcel || (!unread && open[index].shipment === mine?.shipment)));
  const only = mine?.candidates.length === 1 ? mine.candidates[0] : '';
  const line = candidate || only;
  const standing = (id: string) => listParcelRouteStandings({ filters: { parcel: [id] } });
  const jobs = line ? open.filter((each) => parcels.includes(each.parcel)).map((each) => routeJob(kind, each, line, basis, { names, standing, label: parcelNoOf })) : [];
  const reading = !read.body && !read.failed;
  const gone = !!read.body && !mine?.candidates.length;
  const nothing = peers.length > 0 && !open.length;
  const settled = jobs.length > 0 && jobs.every((job) => write.results.some((result) => result.key === job.key && (result.done || result.over)));
  return (
    <FormFrame
      icon={RouteIcon}
      title={text.title}
      intro={[documentNumber ?? parcelNoOf(parcel), parcels.length > 1 ? `${parcels.length} 件` : ''].filter(Boolean).join(' · ')}
      write={{ ...write, busy: write.busy, doing: write.doing || '正在定…' }}
      submit={reading || read.failed || gone || nothing || settled ? null : text.submit}
      onSubmit={() => void write.write(!line || !basis.trim() || !parcels.length, jobs)}
      onClose={sheet.onClose}
    >
      {read.failed ? <ReadAgain what="有哪几条能走" retry={read.retry} /> : null}
      {reading ? <p className="type-body text-idpxyz-breadcrumb">正在读……</p> : null}
      {gone ? <Note>{text.gone}</Note> : null}
      {nothing && !gone ? <Note>{peers.length > 1 ? '这几件都取消了' : '这一件取消了'}，不用再定走哪条。</Note> : null}
      <Results results={write.results} />
      {mine && !gone && !nothing ? (
        <>
          <Pick
            label={text.what}
            options={mine.candidates.map((each) => ({ value: each, first: names.line(each), second: [versionedCodeText(each), mine.cost ? formatMoney(mine.cost.amount, mine.cost.currency, mine.cost.currency, refdata) : ''].filter(Boolean).join(' · ') }))}
            chosen={line ? [line] : []}
            issue={write.tried && !line ? '选一条' : undefined}
            onChange={([next]) => setCandidate(next)}
          />
          {peers.length > 1 ? (
            <Pick
              label="能选的是同样这几条，一起定"
              many
              options={peers.map((each) => {
                const { documentNumber: number } = numberOf(each.parcel);
                return { value: each.parcel, first: <span className="font-mono">{parcelNoOf(each.parcel)}</span>, second: [number ?? '', customers.get(each.customer) ?? '', cancelled(each) ? '取消了，不用定' : ''].filter(Boolean).join(' · '), disabled: cancelled(each), numbers: [parcelNoOf(each.parcel), number ?? ''].filter(Boolean) };
              })}
              chosen={parcels}
              issue={write.tried && !parcels.length ? '至少勾一件' : undefined}
              onChange={setChosen}
            />
          ) : null}
          {unread && note ? <Note>运单没有读到，看不出哪几件取消了。先到运单里核对，再定。</Note> : null}
          <Line label="为什么走这条" value={basis} placeholder={text.hint} issue={write.tried && !basis.trim() ? '写一句为什么' : undefined} hint="记在这件货的路线经过里，以后查得到是谁、凭什么定的。" onChange={setBasis} />
        </>
      ) : null}
    </FormFrame>
  );
}
