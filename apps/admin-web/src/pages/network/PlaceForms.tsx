// 登网点、登两个网点之间的运输。起用以后改哪一格都是接着登一版，没改的那一册不登。
import { useState } from 'react';
import { Route, Warehouse } from 'lucide-react';
import { inputClass } from '../party/party-workspace-parts';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { currentDisplayTimeZone } from '../moment';
import { connectionDraftOf, connectionIssues, connectionPlan, nodeDraftOf, nodeIssues, nodePlan, startIssue, versionsIn, type ConnectionDraft, type Landed, type NodeDraft, type Plan, type Start } from './network-draft';
import type { ConnectionEntry, NetworkBook, NodeEntry } from './network-book';
import { nodeName } from './network-book';
import { Choice, CodeField, codeMissing, FormFrame, momentText, nodeOptions, readWall, SpanField, startAt, StartField, useNetworkWrite, useZoneOptions, wrongMark, type Codes } from './network-fields';

export interface NetworkFormProps {
  book: NetworkBook;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  /** 登好了：`key` 是左边那一行，`said` 是说给人听的一句。 */
  onDone: (key: string, said: string) => void;
}
/** 接着哪一版改：已经排着下一版的，照那一版改。 */
export const basedOn = (versions: readonly { version: number; effectiveFrom?: string }[] | undefined, at: number) => {
  const latest = versions?.[0];
  return latest?.effectiveFrom && Date.parse(latest.effectiveFrom) > at ? `照排着的那一版（${momentText(latest.effectiveFrom)} 起用）改` : '';
};
export const startTrouble = (start: Start, plan: Plan, book: NetworkBook, landed: Landed) => startIssue(start, versionsIn(plan, book, landed), readWall, Date.now(), momentText);

export function NodeForm({ node, book, onDirty, onClose, onDone }: NetworkFormProps & { node?: NodeEntry }) {
  // 打开时照的那一版定下来：登到一半册子会重读，照谁改的不能跟着变。
  const [base] = useState(node);
  const [initial] = useState(() => nodeDraftOf(base, currentDisplayTimeZone()));
  const [draft, setDraft] = useState(initial);
  const [typed, setTyped] = useState('');
  const zones = useZoneOptions();
  const write = useNetworkWrite({
    unsaved: JSON.stringify(draft) !== JSON.stringify(initial) || !!typed,
    onDirty,
    onDone: (codes) => onDone('node:' + (base?.code ?? codes.node), base ? `「${draft.name.trim()}」改好了` : `登好了网点「${draft.name.trim()}」`),
  });
  const patch = (change: Partial<NodeDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...change }));
  };
  const plan = (codes: Codes) => nodePlan(draft, base, base?.code ?? codes.node ?? '', startAt(draft.start));
  const issues = nodeIssues(draft);
  const start = startTrouble(draft.start, plan(write.codes), book, write.landed);
  const shown = write.tried ? issues : {};
  const same = [...book.nodes.values()].find((n) => n.code !== base?.code && n.code !== write.codes.node && (n.now || n.next) && n.name === draft.name.trim());
  return (
    <FormFrame
      icon={Warehouse}
      title={base ? `改「${base.name}」` : '登网点'}
      intro={base ? basedOn(base.versions, book.at) || '改完接着登一版，旧的那一版留着' : '收货、分拣、转运或派送的地方'}
      write={write}
      submit={base ? '登记改动' : '登记网点'}
      onClose={onClose}
      onSubmit={() =>
        void write.write({
          check: () => Object.keys(issues).length + Number(!!start) + Number(!base && codeMissing(write, 'LOGISTICS_NODE', typed)),
          needs: base ? [] : [{ slot: 'node', kind: 'LOGISTICS_NODE', typed }],
          plan,
          start: draft.start,
        })
      }
    >
      <Slot label="名称" must issue={shown.name}>
        <input className={inputClass} placeholder="如 上海枢纽" value={draft.name} data-wrong={wrongMark(shown.name)} onChange={(e) => patch({ name: e.target.value })} />
        {same ? (
          <span role="status" className="mt-1 block type-body text-[color:var(--ds-status-warning-fg)]">
            已经有一个「{same.name}」（{same.code}），是同一处就去改那一个
          </span>
        ) : null}
      </Slot>
      <Slot label="当地时区" must as="div" issue={shown.zone}>
        <span className="block" data-wrong={wrongMark(shown.zone)}>
          <SearchableSelect ariaLabel="当地时区" options={zones} value={draft.zone} onChange={(zone) => patch({ zone })} />
        </span>
        {shown.zone ? null : <Hint>截单和出车都按当地时间</Hint>}
      </Slot>
      <SpanField label="货到了多久能发出" must value={draft.processing} issue={shown.processing} hint="分拣、装车一共要多久；不停留写 0" onChange={(processing) => patch({ processing })} />
      <Slot label="几点截单" issue={shown.cutoff}>
        <input className={inputClass + ' !w-28 font-mono'} placeholder="如 18:00" value={draft.cutoff} data-wrong={wrongMark(shown.cutoff)} onChange={(e) => patch({ cutoff: e.target.value })} />
        {shown.cutoff ? null : <Hint>过了这个点到的，算第二天的货；不写就是随到随处理</Hint>}
      </Slot>
      <Slot label="从这里派送给收件人吗" as="div">
        <Choice
          label="从这里派送给收件人吗"
          options={[
            { value: 'no', label: '不派送' },
            { value: 'yes', label: '派送' },
          ]}
          value={draft.delivers ? 'yes' : 'no'}
          onChange={(value) => patch({ delivers: value === 'yes' })}
        />
      </Slot>
      {draft.delivers ? (
        <div className="space-y-5 rounded-lg border border-idpxyz-border p-3">
          <SpanField label="派送要多久" must value={draft.delivery} issue={shown.delivery} hint="从出车到交给收件人" onChange={(delivery) => patch({ delivery })} />
          <Slot label="每天几点出车" issue={shown.departure}>
            <input className={inputClass + ' !w-28 font-mono'} placeholder="如 09:00" value={draft.departure} data-wrong={wrongMark(shown.departure)} onChange={(e) => patch({ departure: e.target.value })} />
            {shown.departure ? null : <Hint>不写就是处理好马上出车</Hint>}
          </Slot>
        </div>
      ) : null}
      <StartField value={draft.start} issue={write.tried ? start : ''} onChange={(value) => patch({ start: value })} />
      {base ? null : <CodeField kind="LOGISTICS_NODE" value={typed} write={write} onChange={setTyped} />}
    </FormFrame>
  );
}

export function ConnectionForm({ connection, pair, book, onDirty, onClose, onDone }: NetworkFormProps & { connection?: ConnectionEntry; pair?: { from?: string; to?: string } }) {
  const [base] = useState(connection);
  const [initial] = useState(() => connectionDraftOf(base, pair));
  const [draft, setDraft] = useState(initial);
  const [typed, setTyped] = useState('');
  const named = `${nodeName(book, draft.from)} → ${nodeName(book, draft.to)}`;
  const write = useNetworkWrite({
    unsaved: JSON.stringify(draft) !== JSON.stringify(initial) || !!typed,
    onDirty,
    onDone: (codes) => onDone('connection:' + (base?.code ?? codes.connection), base ? `${named} 改好了` : `登好了 ${named}`),
  });
  const patch = (change: Partial<ConnectionDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...change }));
  };
  const plan = (codes: Codes) => connectionPlan(draft, base, base?.code ?? codes.connection ?? '', book, startAt(draft.start));
  const issues = connectionIssues(draft);
  const start = startTrouble(draft.start, plan(write.codes), book, write.landed);
  const shown = write.tried ? issues : {};
  const nodes = nodeOptions(book);
  const already = base ? [] : (book.nodes.get(draft.from)?.out ?? []).filter((c) => c.to === draft.to);
  const ends = (['from', 'to'] as const).map((end) => {
    const label = end === 'from' ? '从哪个网点出发' : '到哪个网点';
    return base ? null : (
      <Slot key={end} label={label} must as="div" issue={shown[end]}>
        <span className="block" data-wrong={wrongMark(shown[end])}>
          <SearchableSelect ariaLabel={label} options={nodes.filter((n) => n.value !== draft[end === 'from' ? 'to' : 'from'])} value={draft[end]} onChange={(code) => patch({ [end]: code })} />
        </span>
      </Slot>
    );
  });
  return (
    <FormFrame
      icon={Route}
      title={base ? `改 ${named}` : '登运输'}
      intro={base ? basedOn(base.calendar?.versions, book.at) || '两头定了不能改，换网点就另登一条' : '货从一个网点运到下一个网点，去和回各登一条'}
      write={write}
      submit={base ? '登记改动' : '登记运输'}
      onClose={onClose}
      onSubmit={() =>
        void write.write({
          check: () => Object.keys(issues).length + Number(!!start) + Number(!base && codeMissing(write, 'NETWORK_CONNECTION', typed)),
          needs: base ? [] : [{ slot: 'connection', kind: 'NETWORK_CONNECTION', typed }],
          plan,
          start: draft.start,
        })
      }
    >
      {ends}
      {already.length ? (
        <p role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">
          这两个网点之间已经有 {already.map((c) => c.code).join('、')}。换了承运方式、要分开比价的才另登一条。
        </p>
      ) : null}
      <SpanField label="路上多久" must value={draft.transit} issue={shown.transit} hint="从发出到下一个网点收到，按平时的情况写" onChange={(transit) => patch({ transit })} />
      <StartField value={draft.start} issue={write.tried ? start : ''} onChange={(value) => patch({ start: value })} />
      {base ? null : <CodeField kind="NETWORK_CONNECTION" value={typed} write={write} onChange={setTyped} />}
    </FormFrame>
  );
}
