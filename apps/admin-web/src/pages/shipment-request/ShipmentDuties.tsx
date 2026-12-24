import type { ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { mayMakeDecision, postIntakeDispositionDecision } from '../operator-grants';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { useHeldGrants } from '../use-operator-grants';
import type { ShipmentRequestDetail } from './api';
import type { NowView } from './detail-now';
import { chainEntryLineOf, completionLineOf, completionOptionsOf, directionLabel, finishes, itemResultLineOf, manualItemKeyOf, parcelStopLineOf } from './post-intake-disposition';
import { recordedJudgmentsBlock } from './recorded-judgments';
import { parcelNoOf } from './ref-no';
import { ResumeNoteText } from './resume-note';
import { shortInstant } from './shipment-journey';
import { dutyActions, dutyKey, dutyParcel, dutySince, dutyText, dutyTitle, dutyTrace, dutyWaitsFor, mayTake, waitedText, type Duty, type DutyAction, type DutyNames, type ShipmentForm } from './shipment-tasks';
import { useDutyNames } from './use-duty-names';
import type { DispositionStory, ShipmentDuties } from './use-shipment-duties';

// 详情顶上「这一票要办的」：一件事一张卡，写清停在哪、等了多久，按钮就在卡上。不归我办的写等谁。

function Card({ title, settled, children, actions, below }: { title: ReactNode; /** 不用谁动手的，框照平常的颜色。 */ settled?: boolean; children?: ReactNode; actions?: ReactNode; /** 占满整张卡宽的一段。 */ below?: ReactNode }) {
  return (
    <div
      role="group"
      aria-label={typeof title === 'string' ? title : undefined}
      className={`flex flex-wrap items-start gap-x-4 gap-y-2 rounded border px-3 py-2.5 ${settled ? 'border-idpxyz-border' : 'border-[color:var(--ds-status-warning-border)] bg-[color:var(--ds-status-warning-bg-subtle)]'}`}
    >
      <div className="min-w-0 flex-[1_1_240px] space-y-0.5">
        <p className="font-semibold text-idpxyz-textBright">{title}</p>
        {children}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
      {below ? <div className="basis-full space-y-1.5">{below}</div> : null}
    </div>
  );
}
const Said = ({ children }: { children: ReactNode }) => <p className="break-words type-caption leading-5 text-idpxyz-text">{children}</p>;

/** 定过去向的一件还能做什么：退到了、终止了登办完，情况变了改去向。 */
const settling = (parcelId: string, ends: boolean, ended = false): DutyAction[] => [
  ...(ends ? [{ label: ended ? '更正办完' : '登记办完', title: ended ? '登错了的，换成对的再登一次' : '货真的退到了、终止了，登上凭据和时间', main: !ended, form: { kind: 'complete', parcelId } as const }] : []),
  ...(ended ? [] : [{ label: '改去向', title: '照最新的情况另定一个去向', form: { kind: 'redirect', parcelId } as const }]),
];

function Take({ action, onForm }: { action: DutyAction; onForm: (form: ShipmentForm) => void }) {
  const { form, hash, label, title, main } = action;
  if (hash)
    return (
      <a href={hash} title={title} className="rounded border border-idpxyz-border bg-idpxyz-editor px-2.5 py-1 type-caption text-idpxyz-text hover:border-idpxyz-accent">
        {label}
      </a>
    );
  return form ? (
    <Button type="button" size="sm" variant={main ? 'default' : 'outline'} className={main ? primaryActionClass : 'text-idpxyz-text'} title={title} onClick={() => onForm(form)}>
      {label}
    </Button>
  ) : null;
}

export function ShipmentDutyCards({ view, found, pending, onForm }: { view: ShipmentRequestDetail; found: ShipmentDuties | null; pending: NowView | null; onForm: (form: ShipmentForm) => void }) {
  const names = useDutyNames();
  const operators = useOperatorNames();
  const held = useHeldGrants();
  const may = (decision: string) => mayMakeDecision(held, decision);
  const now = Date.now();
  const several = view.declaredParcels.length > 1;
  const duties = found?.duties ?? [];
  const stops = duties.filter((duty): duty is Extract<Duty, { kind: 'stop' }> => duty.kind === 'stop');
  const items = duties.filter((duty): duty is Extract<Duty, { kind: 'items' }> => duty.kind === 'items');
  const accepting = duties.find((duty) => ['review', 'restricted', 'stalled', 'supplement', 'registration'].includes(duty.kind));
  const chains = found?.chains ?? [];
  const chained = new Set(chains.map((chain) => chain.parcelId));
  const waited = (duty: Duty) => {
    const text = waitedText(dutySince(duty), now);
    return text ? `，等了${text.startsWith('不到') ? '' : ' '}${text}` : '';
  };
  const buttons = (duty: Duty) =>
    dutyActions(duty)
      .filter((action) => mayTake(duty, action, may))
      .map((action) => <Take key={action.label} action={action} onForm={onForm} />);
  const card = (duty: Duty, said: ReactNode, more?: ReactNode, extra?: DutyAction) => {
    const own = buttons(duty);
    const actions = own.length || !extra ? own : [<Take key={extra.label} action={extra} onForm={onForm} />];
    const parcel = dutyParcel(duty);
    const trace = dutyTrace(duty, operators);
    const wait = actions.length ? '' : dutyWaitsFor(duty);
    return (
      <Card key={`${duty.kind}|${dutyKey(duty)}`} title={`${several && parcel ? `包裹 ${parcelNoOf(parcel)}：` : ''}${dutyTitle(duty)}${waited(duty)}`} actions={actions.length ? actions : null}>
        <Said>{said}</Said>
        {trace ? <Said>{trace}</Said> : null}
        {wait ? <Said>{wait}</Said> : null}
        {more}
      </Card>
    );
  };
  // 缺哪几样、谁来补，运单上写得比队列细：照运单上那一句说。说得出该登一张什么样的价卡时，那一句与去处一起给。
  const resume = accepting?.kind === 'registration' ? pending?.resume : undefined;
  const guide = resume?.link ? { text: resume.text, link: resume.link } : undefined;
  const acceptance = !accepting ? null : accepting.kind === 'supplement' || accepting.kind === 'registration' ? (
    card(accepting, pending?.sentence ?? dutyText(accepting, names), guide ? <Said>{guide.text}</Said> : accepting.kind === 'supplement' && accepting.disposed ? <Said>钱到账以后系统不会自己重判：点「补充资料」，请它重新判断。</Said> : null, guide && { label: guide.link.label, title: guide.text, main: true, hash: guide.link.href })
  ) : (
    card(
      accepting,
      dutyText(accepting, names),
      accepting.kind === 'review' && accepting.judgments ? (
        <details className="type-caption text-idpxyz-text">
          <summary className="cursor-pointer leading-5">系统已经判了什么</summary>
          <div className="pt-1">{recordedJudgmentsBlock(accepting.judgments)}</div>
        </details>
      ) : null,
    )
  );
  // 没读到这一票要办的事时，运单上自己写着的那几句照样说。
  const known = new Set(stops.map((duty) => duty.row.parcelId));
  const loose = view.declaredParcels.flatMap((parcel) => {
    const line = known.has(parcel.parcelId) || chained.has(parcel.parcelId) ? null : parcelStopLineOf(parcel, shortInstant);
    return line && found !== null ? [{ parcelId: parcel.parcelId, line, direction: parcel.disposition?.direction }] : [];
  });
  const asking = loose.filter((each) => !each.direction);
  const aimed = loose.filter((each) => each.direction);

  return (
    <>
      {acceptance ??
        (pending ? (
          <Card title={pending.sentence}>
            {pending.resume ? (
              <Said>
                <ResumeNoteText note={pending.resume} />
              </Said>
            ) : null}
          </Card>
        ) : null)}
      {stops.length === 1 ? card(stops[0], dutyText(stops[0], names)) : null}
      {stops.length > 1 ? (
        <Card
          title={`${stops.length} 件客户要停，等着定去向${waited(stops[0])}`}
          actions={may(postIntakeDispositionDecision) ? <Take action={{ label: '定去向', title: '几件一起定，也可以只勾其中几件', main: true, form: { kind: 'direction', rows: stops.map((duty) => duty.row) } }} onForm={onForm} /> : null}
        >
          {stops.map((duty) => (
            <Said key={dutyKey(duty)}>
              包裹 {parcelNoOf(duty.row.parcelId)}：{dutyText(duty, names)}
            </Said>
          ))}
          {may(postIntakeDispositionDecision) ? null : <Said>{dutyWaitsFor(stops[0])}</Said>}
        </Card>
      ) : null}
      {duties.filter((duty) => duty.kind === 'conflict').map((duty) => card(duty, dutyText(duty, names)))}
      {chains.map((chain) => (
        <ChainCard key={chain.parcelId} chain={chain} several={several} items={items.filter((duty) => duty.row.parcelId === chain.parcelId)} may={may} names={names} operators={operators} onForm={onForm} buttons={buttons} />
      ))}
      {items.filter((duty) => !chained.has(duty.row.parcelId)).map((duty) => card(duty, dutyText(duty, names)))}
      {asking.length ? (
        <Card title={asking.length === 1 ? `${several ? `包裹 ${parcelNoOf(asking[0].parcelId)}：` : ''}${asking[0].line}` : `${asking.length} 件客户要停`}>
          {asking.length > 1
            ? asking.map(({ parcelId, line }) => (
                <Said key={parcelId}>
                  包裹 {parcelNoOf(parcelId)}：{line}
                </Said>
              ))
            : null}
        </Card>
      ) : null}
      {aimed.length ? (
        <Card
          settled
          title={chains.length ? `另有 ${aimed.length} 件也定过去向` : `${aimed.length} 件定过去向`}
          below={
            <details className="type-caption text-idpxyz-text" open={aimed.length <= 5}>
              <summary className="cursor-pointer leading-5">逐件看，登办完或改去向</summary>
              <ul className="space-y-1.5 pt-1">
                {aimed.map(({ parcelId, line, direction }) => (
                  <li key={parcelId} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="min-w-0 flex-[1_1_200px] break-words leading-5">
                      包裹 {parcelNoOf(parcelId)}：{line}
                    </span>
                    {may(postIntakeDispositionDecision) ? settling(parcelId, finishes(direction!)).map((action) => <Take key={action.label} action={{ ...action, main: false }} onForm={onForm} />) : null}
                  </li>
                ))}
              </ul>
            </details>
          }
        />
      ) : null}
      {duties.filter((duty) => duty.kind === 'goods' || duty.kind === 'release').map((duty) => card(duty, dutyText(duty, names)))}
      {found?.unread.length ? (
        <p role="status" className="type-caption leading-5 text-idpxyz-text">
          {found.unread.join('、')}，这次没有读到，刷新再看。
        </p>
      ) : null}
    </>
  );
}

/** 定过去向的一件：现在是什么去向、还有哪些要人去办、办完了没有。 */
function ChainCard({
  chain: { parcelId, decisions, completions = [], results },
  several,
  items,
  may,
  names,
  operators,
  onForm,
  buttons,
}: {
  chain: DispositionStory;
  several: boolean;
  items: readonly Extract<Duty, { kind: 'items' }>[];
  may: (decision: string) => boolean;
  names: DutyNames;
  operators: ReturnType<typeof useOperatorNames>;
  onForm: (form: ShipmentForm) => void;
  buttons: (duty: Duty) => ReactNode[];
}) {
  const current = decisions[decisions.length - 1];
  const last = completions[completions.length - 1];
  const ends = completionOptionsOf(decisions).length > 0;
  const actions = may(postIntakeDispositionDecision) ? settling(parcelId, ends, !!last) : [];
  // 现在这个去向底下有一样办不了，又还没收尾：要改去向，或者另想办法，不能当没事了。
  const now = results.filter((item) => item.decisionVersion === current.version);
  const unable = last ? [] : now.filter((item) => item.result?.outcome === 'UNABLE');
  const handled = results.filter((item) => !unable.includes(item));
  const line = (item: (typeof results)[number]) => itemResultLineOf(item, operators, names.place);
  return (
    <Card
      settled={!items.length && !unable.length && (!ends || !!last)}
      title={`${several ? `包裹 ${parcelNoOf(parcelId)}：` : ''}已定${directionLabel(current.direction)}${current.destination ? ` → ${current.destination}` : ''}`}
      actions={actions.length ? actions.map((action) => <Take key={action.label} action={action} onForm={onForm} />) : null}
      below={items.length ? items.map((duty) => {
        const take = buttons(duty);
        return (
          <div key={dutyKey(duty)} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0 flex-[1_1_200px] break-words type-caption leading-5 text-idpxyz-text">
              要人去办 · {dutyText(duty, names)}
              {take.length ? '' : `（${dutyWaitsFor(duty)}）`}
            </span>
            {take}
          </div>
        );
      }) : null}
    >
      <Said>{chainEntryLineOf(current, operators)}</Said>
      {last ? <Said>{completionLineOf(last, operators)}</Said> : null}
      {unable.map((item) => (
        <Said key={manualItemKeyOf(item)}>{line(item)}</Said>
      ))}
      {handled.length ? (
        <details className="type-caption text-idpxyz-text">
          <summary className="cursor-pointer leading-5">登过结果的 {handled.length} 项</summary>
          <ul className="space-y-0.5">
            {handled.map((item) => (
              <li key={manualItemKeyOf(item)} className="break-words leading-5">
                {line(item)}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {decisions.length > 1 || completions.length > 1 ? (
        <details className="type-caption text-idpxyz-text">
          <summary className="cursor-pointer leading-5">之前的</summary>
          <ol className="space-y-0.5">
            {decisions
              .slice(0, -1)
              .reverse()
              .map((entry) => (
                <li key={entry.version} className="break-words leading-5">
                  {chainEntryLineOf(entry, operators)}
                </li>
              ))}
            {completions
              .slice(0, -1)
              .reverse()
              .map((entry) => (
                <li key={`${entry.registeredAt}#${entry.evidence}`} className="break-words leading-5">
                  {completionLineOf(entry, operators)}
                </li>
              ))}
          </ol>
        </details>
      ) : null}
    </Card>
  );
}
