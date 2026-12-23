// 「对客显示与通知」的右栏：一家客户查件看得到什么；出了哪种异常要不要告诉他。
import { useRef, useState } from 'react';
import { BellRing, Eye } from 'lucide-react';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { Frame, Part, type SheetProps } from '../customs/CustomsSheets';
import { Choice } from '../network/network-fields';
import { linkClass } from '../party/party-workspace-parts';
import { SearchableSelect, type PickerOption } from '../party/PublicationFormFields';
import { Hint } from '../party/PublicationRun';
import { technicalRows } from '../settlement/ops-ui';
import {
  allSignals,
  cellStates,
  cellText,
  cellWords,
  contentsOf,
  dimensions,
  dimensionWords,
  messagesOf,
  modeOf,
  modes,
  modeWords,
  sameTold,
  toldAs,
  toldCell,
  toldKey,
  toldText,
  unset,
  withCell,
  type CustomerEntry,
  type Mode,
  type Shown,
  type Told,
} from './disclosure-rules';
import type { Held } from './rule-draft';
import { Was, WordInput } from './RuleForm';
import { confidences, confidenceWords, signalWords } from './tracking-rules';

const introOf = ({ live, gone }: CustomerEntry) => (gone ? gone : live ? '有合同在用' : '没有在用的合同');
const contentHint = '写文案的编号，照它去取要给客户看的那段话';

/** 照别家的来。选一次搬一次，不留着选中。 */
function LikeAnother({ others, onPick }: { others: readonly PickerOption[]; onPick: (account: string) => void }) {
  const [times, setTimes] = useState(0);
  if (!others.length) return null;
  return (
    <span className="block" data-shortcut>
      <SearchableSelect
        key={times}
        ariaLabel="照另一家客户的来"
        emptyLabel="照另一家客户的来"
        options={[...others]}
        value=""
        onChange={(account) => {
          if (!account) return;
          onPick(account);
          setTimes((n) => n + 1);
        }}
      />
    </span>
  );
}

export function ShownSheet({ customer, shown, held, others, focus, onChange, onLike, ...rest }: SheetProps & { customer: CustomerEntry; shown: Held<Shown>; held: Held<Shown>; others: readonly PickerOption[]; focus?: string; onChange: ((next: Shown) => void) | null; onLike: (account: string) => void }) {
  const now = shown.get(customer.account);
  const before = held.get(customer.account);
  const cells = now ?? unset;
  return (
    <Frame icon={Eye} title={customer.title} intro={introOf(customer)} {...rest}>
      {now ? null : <p className={customer.live ? 'text-[color:var(--ds-status-warning-fg)]' : 'text-idpxyz-breadcrumb'}>还没定。他查件时四样都写「待确认」。</p>}
      {onChange ? <LikeAnother others={others} onPick={onLike} /> : null}
      {dimensions.map((dimension) => {
        const cell = cells[dimension];
        const was = (before ?? unset)[dimension];
        return (
          <Part key={dimension} title={dimensionWords[dimension]}>
            {onChange ? (
              <span className="block space-y-2">
                <Choice label={dimensionWords[dimension]} options={cellStates.map((state) => ({ value: state as string, label: cellWords[state] }))} value={now ? cell.state : ''} onChange={(state) => onChange(withCell(shown, customer.account, dimension, state))} />
                {cell.state === 'SHOWN' ? (
                  <>
                    <WordInput
                      id={`content-${dimension}`}
                      label="用哪份文案"
                      missing="显示给客户的要写明用哪份文案"
                      placeholder="如 状态说明-V1"
                      value={cell.content ?? ''}
                      known={contentsOf(shown, dimension)}
                      autoFocus={focus === dimension}
                      onChange={(content) => onChange({ ...cells, [dimension]: { state: 'SHOWN', ...(content ? { content } : {}) } })}
                    />
                    <Hint>{contentHint}</Hint>
                  </>
                ) : null}
              </span>
            ) : (
              <p>{now ? cellText(cell) : '没定'}</p>
            )}
            {dimension === 'eta' && cell.state === 'SHOWN' ? <Hint>哪些预计时间准到能给客户看，这套系统里还没有地方定，所以客户眼下看到的仍是「待确认」</Hint> : null}
            {cellText(cell) === cellText(was) ? null : <Was>原来：{before ? cellText(was) : '没定'}，登记以后才算数</Was>}
          </Part>
        );
      })}
      <TechnicalDetails rows={technicalRows([{ label: '客户账户', value: customer.account }])} />
    </Frame>
  );
}

export function ToldSheet({ customer, told, held, others, focus, onChange, onLike, ...rest }: SheetProps & { customer: CustomerEntry; told: Held<Told>; held: Held<Told>; others: readonly PickerOption[]; focus?: string; onChange: ((changes: readonly (readonly [string, Told | null])[]) => void) | null; onLike: (account: string) => void }) {
  const [apart, setApart] = useState<ReadonlySet<string>>(new Set());
  // 四种把握定得不一样的（连文案也算）一直分开摆：改到恰好一样就并成一格，正在写的那一格会没了。
  const uneven = useRef(new Set<string>());
  const { account } = customer;
  const any = [...told.keys()].some((key) => key.startsWith(toldKey(account, '', '').slice(0, account.length + 1)));
  return (
    <Frame icon={BellRing} title={customer.title} intro={introOf(customer)} {...rest}>
      {any ? null : <p className={customer.live ? 'text-[color:var(--ds-status-warning-fg)]' : 'text-idpxyz-breadcrumb'}>还没定。出了异常不能告诉他。</p>}
      <Hint>出了异常，由人在「异常案件」里判断要不要告诉他，再通知。「确认后告诉」的，判断以后还要再有人确认一次</Hint>
      {onChange ? <LikeAnother others={others} onPick={onLike} /> : null}
      {allSignals(told).map((signal) => {
        const cell = toldCell(told, account, signal);
        if (new Set(cell.lines).size > 1) uneven.current.add(signal);
        const split = uneven.current.has(signal) || apart.has(signal);
        const keys = confidences.map((confidence) => toldKey(account, signal, confidence));
        const now = told.get(keys[0]);
        const edited = keys.filter((key) => {
          const [one, other] = [told.get(key), held.get(key)];
          return one && other ? !sameTold(one, other) : one !== other;
        });
        const set = (which: readonly string[], mode: Mode) => onChange?.(which.map((key) => [key, toldAs(told, key, mode)]));
        const write = (which: readonly string[], content: string) =>
          onChange?.(
            which.map((key) => {
              const { disclosable, autoRelease } = told.get(key)!;
              return [key, { disclosable, autoRelease, ...(content ? { content } : {}) }];
            }),
          );
        const editor = (label: string, which: readonly string[], value: Told | undefined, id: string) => (
          <span className="block space-y-2">
            <Choice label={label} options={modes.map((mode) => ({ value: mode as string, label: modeWords[mode] }))} value={value ? modeOf(value) : ''} onChange={(mode) => set(which, mode as Mode)} />
            {value?.disclosable ? (
              <>
                <WordInput id={id} label="用哪份文案" missing="告诉客户的要写明用哪份文案" placeholder="如 派送失败通知-V1" value={value.content ?? ''} known={messagesOf(told, signal)} autoFocus={focus === signal} onChange={(content) => write(which, content)} />
                <Hint>{contentHint}</Hint>
              </>
            ) : null}
          </span>
        );
        return (
          <Part key={signal} title={signalWords(signal)}>
            {!onChange ? (
              split ? (
                <ul className="m-0 list-none space-y-1 p-0">
                  {confidences.map((confidence, i) => (
                    <li key={confidence}>
                      {confidenceWords(confidence)}：{toldText(told.get(keys[i]))}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{toldText(now)}</p>
              )
            ) : split ? (
              <ul className="m-0 list-none space-y-3 p-0">
                {confidences.map((confidence, i) => (
                  <li key={confidence} className="space-y-1.5">
                    <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{confidenceWords(confidence)}</span>
                    {editor(`${signalWords(signal)}，${confidenceWords(confidence)}`, [keys[i]], told.get(keys[i]), `told-${signal}-${confidence}`)}
                  </li>
                ))}
              </ul>
            ) : (
              <>
                {editor(signalWords(signal), keys, now, `told-${signal}`)}
                <button type="button" className={linkClass + ' type-caption leading-5'} onClick={() => setApart((before) => new Set([...before, signal]))}>
                  按把握大小分开定
                </button>
              </>
            )}
            {edited.length ? <Was>原来：{cellWas(held, account, signal)}，登记以后才算数</Was> : null}
          </Part>
        );
      })}
      <TechnicalDetails rows={technicalRows([{ label: '客户账户', value: account }])} />
    </Frame>
  );
}
const cellWas = (held: Held<Told>, account: string, signal: string) => {
  const { mode, lines } = toldCell(held, account, signal);
  return mode === 'mixed' ? confidences.map((confidence, i) => `${confidenceWords(confidence)}${lines[i]}`).join('，') : new Set(lines).size > 1 ? lines.join('，') : lines[0];
};
