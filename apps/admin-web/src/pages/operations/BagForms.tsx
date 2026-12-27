import { useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { Check, PackageOpen, PackagePlus, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { generateReadableId } from '../../components/guided-form/guided-forms';
import { FormFrame } from '../network/network-fields';
import { inputClass } from '../party/party-workspace-parts';
import { Hint, Slot, Wrong } from '../party/PublicationRun';
import { MomentField, momentIssue } from '../shipment-request/label-fields';
import { parcelNoOf } from '../shipment-request/ref-no';
import type { ShipmentJob } from '../shipment-request/shipment-draft';
import { Line, Note, Pick, Results, Sent, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { bagKey, bagStepLabels, closeBagJob, openBagJob, packJob, packLineIssues, sealJob, slipIssues, takeOutJob, unsealJob, type BagSlip, type LastBag, type PackLine } from './bag-draft';
import { headOf, markOf } from './handling-units';
import { marksOf } from './node-ops-draft';
import { unitName } from './node-ops-parts';
import { findPackGoods, packReaders, type PackGoods } from './pack-goods';
import type { ConsolidationUnitRecord } from './records-api';
import { useUnitsByTag } from './use-node-ops-names';

// 集包几张表单：开袋连着装货、接着装、取出来、封袋、拆封、关掉。照装袋单登，一件货一笔。

interface BagForm extends Omit<SheetForm, 'onDone'> {
  last: LastBag;
  onLast: (last: LastBag) => void;
  /** 办好了：说一句，交回是哪个袋子。 */
  onDone: (said: string, bag: string) => void;
}

/** 谁动的手、照哪张单、什么时候：每张表单都有的三格。 */
function useSlip(last: LastBag, bag: string) {
  const [slip, setSlip] = useState<BagSlip>(() => ({ performedBy: last.performedBy, slip: bag && last.bag === bag ? last.slip : '', at: '' }));
  const [first] = useState(slip);
  return { slip, setSlip, wrong: Object.keys(slipIssues(slip)).length > 0 || !!momentIssue(slip.at, Date.now()), touched: slip.slip !== first.slip || !!slip.at };
}
function SlipFields({ who, when, slip, tried, onChange }: { who: string; when: string; slip: BagSlip; tried: boolean; onChange: (change: Partial<BagSlip>) => void }) {
  const issues = tried ? slipIssues(slip) : {};
  return (
    <>
      <Line label={who} value={slip.performedBy} placeholder="动手的那个人" issue={issues.performedBy} onChange={(performedBy) => onChange({ performedBy })} />
      <Line label="装袋单号" value={slip.slip} placeholder="装袋单或者交接记录上的编号" issue={issues.slip} hint="以后对不上时，照它翻纸质单子。" onChange={(value) => onChange({ slip: value })} />
      <MomentField label={when} value={slip.at} issue={tried ? momentIssue(slip.at, Date.now()) : undefined} onChange={(at) => onChange({ at })} />
    </>
  );
}

/** 开一个新袋子，顺手把货装进去；`bag` 给了就是往那一袋里接着装。 */
export function PackForm({ bag, last, onLast, onDone, ...sheet }: BagForm & { bag?: ConsolidationUnitRecord }) {
  const base = useRef(generateReadableId('').slice(1));
  const serial = useRef(1);
  const newLine = (mark = ''): PackLine => ({ id: `${base.current}-${serial.current++}`, mark });
  const [lines, setLines] = useState<PackLine[]>(() => [newLine()]);
  const [tag, setTag] = useState('');
  const [asset, setAsset] = useState('');
  const { slip, setSlip, wrong: slipWrong, touched } = useSlip(last, bag?.unitId ?? '');
  // 每个号认成了哪一件：扫一个认一个，没读到的登的时候再认。
  const [known, setKnown] = useState<ReadonlyMap<string, PackGoods>>(new Map());
  const [looking, setLooking] = useState(false);
  const [unread, setUnread] = useState(false);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const sent = useRef(new Map<string, ShipmentJob>());
  const filled = lines.filter((line) => line.mark.trim());
  const into = (bag?.unitId ?? tag).trim();
  const write = useShipmentWrite({
    unsaved: filled.length > 0 || !!tag || !!asset || touched,
    domain: 'operations',
    onDirty: sheet.onDirty,
    onDone: (said) => {
      onLast({ bag: into, performedBy: slip.performedBy.trim(), slip: slip.slip.trim() });
      onDone(bag || !filled.length ? said : `袋子 ${into} 开好了，装了 ${filled.length} 件。`, into);
    },
  });
  const opened = write.sent(bagKey(`${base.current}-open`));
  const landed = new Set(write.results.filter(({ done }) => done).map(({ key }) => key));
  const isLanded = (line: PackLine) => landed.has(bagKey(line.id));
  const issues = packLineIssues(lines, known, isLanded);

  /** 认这几个号；`again` 时上次说不能装的也重新认，人可能刚去收了货。没读到答 null。 */
  const look = async (marks: readonly string[], again = false): Promise<ReadonlyMap<string, PackGoods> | null> => {
    const wanted = [...new Set(marks.map((mark) => mark.trim()).filter(Boolean))].filter((mark) => {
      const before = known.get(mark);
      return !before || (again && before.kind === 'wrong');
    });
    if (!wanted.length) return known;
    const found = await findPackGoods(wanted, into, packReaders);
    if (!found) return null;
    setKnown((now) => new Map([...now, ...found]));
    return new Map([...known, ...found]);
  };
  // 登上了的那几件，再按时原样跳过：共用的几格后来改了，不能拿新的内容把它们再送一遍。
  const once = (key: string, job: ShipmentJob): ShipmentJob => {
    const before = sent.current.get(key);
    if (before && write.sent(key)?.done) return before;
    sent.current.set(key, job);
    return job;
  };
  const submit = async () => {
    setUnread(false);
    setLooking(true);
    const now = await look(filled.filter((line) => !isLanded(line)).map((line) => line.mark), true);
    setLooking(false);
    if (!now) return setUnread(true);
    const wrong = slipWrong || !into || (!!bag && !filled.length) || packLineIssues(lines, now, isLanded).size > 0;
    const goods = filled.flatMap((line) => {
      const found = now.get(line.mark.trim());
      return found?.kind === 'goods' ? [once(bagKey(line.id), packJob(line, into, found.member, slip, found.nested))] : [];
    });
    await write.write(wrong, [...(bag ? [] : [once(bagKey(`${base.current}-open`), openBagJob(`${base.current}-open`, into, asset, slip))]), ...goods]);
  };

  const focus = (line: PackLine) => setTimeout(() => inputs.current.get(line.id)?.focus());
  const add = () => {
    const line = newLine();
    setLines((now) => [...now, line]);
    focus(line);
  };
  const next = (id: string) => {
    const at = lines.findIndex((line) => line.id === id);
    if (!lines[at].mark.trim()) return;
    if (lines[at + 1]) focus(lines[at + 1]);
    else add();
  };
  const paste = (event: ClipboardEvent<HTMLInputElement>, id: string) => {
    const marks = marksOf(event.clipboardData.getData('text'));
    if (marks.length < 2) return;
    event.preventDefault();
    write.edited();
    const have = new Set(lines.filter((line) => line.id !== id).map((line) => line.mark.trim()));
    const added = marks.filter((mark) => !have.has(mark)).map((mark) => newLine(mark));
    const at = lines.findIndex((line) => line.id === id);
    setLines([...lines.slice(0, at), ...(lines[at].mark.trim() ? [lines[at]] : []), ...added, ...lines.slice(at + 1)]);
    void look(marks);
  };
  const remove = (id: string) => {
    write.edited();
    setLines((now) => (now.length === 1 ? [newLine()] : now.filter((line) => line.id !== id)));
  };
  const wrongTag = write.tried && !into ? '填袋子上挂的牌号' : undefined;

  return (
    <FormFrame
      icon={bag ? PackagePlus : PackageOpen}
      title={bag ? bagStepLabels.pack : '开袋'}
      intro={bag ? `袋子 ${bag.unitId} · 里面 ${bag.memberCount} 件` : filled.length ? `装 ${filled.length} 件` : '开一个新袋子，把要一起走的货装进去'}
      write={{ ...write, busy: write.busy || looking, doing: looking ? '正在认货…' : write.doing || '正在登…' }}
      submit={bag ? (filled.length > 1 ? `装进这 ${filled.length} 件` : '装进去') : filled.length ? `开袋，装 ${filled.length} 件` : '只开袋'}
      onSubmit={() => void submit()}
      onClose={sheet.onClose}
    >
      <Results results={write.results} />
      {bag ? null : opened ? (
        <Sent label="袋牌号" value={into} by={opened} />
      ) : (
        <>
          <Slot label="袋牌号" must issue={wrongTag}>
            <input autoFocus className={inputClass + ' font-mono'} placeholder="扫袋牌，或者照牌子录" value={tag} data-wrong={wrongTag ? '' : undefined} onChange={(event) => (write.edited(), setTag(event.target.value))} />
            <Hint>一个牌号只用一次。运输交接时，写它就是交了整袋。</Hint>
          </Slot>
          <Slot label="用的哪个笼车或周转袋">
            <input className={inputClass + ' font-mono'} placeholder="不是反复用的可以空着" value={asset} onChange={(event) => (write.edited(), setAsset(event.target.value))} />
          </Slot>
        </>
      )}
      <Slot label="装进去的货" must={!!bag} as="div" issue={write.tried && bag && !filled.length ? '扫要装进去的货' : undefined}>
        <ul className="space-y-2">
          {lines.map((line, index) => {
            const goods = known.get(line.mark.trim());
            const issue = issues.get(line.id);
            const note = goods?.kind === 'goods' && !issue ? goods : undefined;
            return (
              <li key={line.id}>
                <span className="flex items-center gap-2">
                  <input
                    ref={(element) => void (element ? inputs.current.set(line.id, element) : inputs.current.delete(line.id))}
                    aria-label={`第 ${index + 1} 件货上的号`}
                    autoFocus={!!bag && index === 0}
                    className={inputClass + ' font-mono'}
                    placeholder={index ? '' : '扫货上的条码，或者内部标签'}
                    value={line.mark}
                    readOnly={isLanded(line)}
                    data-wrong={issue || (write.tried && bag && !filled.length) ? '' : undefined}
                    onChange={(event) => {
                      write.edited();
                      setLines((now) => now.map((each) => (each.id === line.id ? { ...each, mark: event.target.value } : each)));
                    }}
                    onBlur={() => void look([line.mark])}
                    onPaste={(event) => paste(event, line.id)}
                    onKeyDown={(event: KeyboardEvent) => {
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                      event.preventDefault();
                      next(line.id);
                    }}
                  />
                  {isLanded(line) ? (
                    <span title="这一件装进去了" className="shrink-0 p-1">
                      <Check role="img" aria-label={`第 ${index + 1} 件装进去了`} className="h-3.5 w-3.5" style={{ color: 'var(--ds-status-success-fg)' }} />
                    </span>
                  ) : lines.length > 1 || line.mark ? (
                    <button type="button" aria-label={`去掉第 ${index + 1} 件`} className="shrink-0 rounded p-1 text-idpxyz-breadcrumb hover:bg-idpxyz-hover" onClick={() => remove(line.id)}>
                      <X aria-hidden className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </span>
                {issue ? <Wrong>{issue}</Wrong> : null}
                {note?.note ? <span className={`mt-1 block type-body ${note.warn ? 'text-[color:var(--ds-status-warning-fg)]' : 'text-idpxyz-breadcrumb'}`}>{note.note}</span> : null}
              </li>
            );
          })}
        </ul>
        <span className="mt-2 block">
          <Button type="button" size="sm" variant="outline" className="text-idpxyz-text" onClick={add}>
            再加一件
          </Button>
        </span>
        <Hint>一件一行，扫完自动到下一行；也可以一次贴一串号。小袋子装进大袋子或者笼车，扫小袋子的牌号。</Hint>
      </Slot>
      {unread ? <Note>没有读到这些号是哪几件货，什么都还没登。再按一次。</Note> : null}
      <SlipFields who="谁装的" when="什么时候装的" slip={slip} tried={write.tried} onChange={(change) => (write.edited(), setSlip((now) => ({ ...now, ...change })))} />
    </FormFrame>
  );
}

/** 从袋子里取几件出来：里面有哪几件勾哪几件，也可以贴一串号。 */
export function TakeOutForm({ bag, inside, last, onLast, onDone, ...sheet }: BagForm & { bag: ConsolidationUnitRecord; inside: readonly string[] }) {
  const base = useRef(generateReadableId('').slice(1));
  const [chosen, setChosen] = useState<string[]>([]);
  const { slip, setSlip, wrong, touched } = useSlip(last, bag.unitId);
  const units = useUnitsByTag(inside);
  const numberOf = useParcelNumbers([...units.values()].flatMap((unit) => unit.parcel ?? []));
  const nameOf = (tag: string) => {
    const unit = units.get(tag);
    return unit ? unitName(unit, numberOf) : tag;
  };
  const write = useShipmentWrite({
    unsaved: chosen.length > 0 || touched,
    domain: 'operations',
    onDirty: sheet.onDirty,
    onDone: (said) => {
      onLast({ bag: bag.unitId, performedBy: slip.performedBy.trim(), slip: slip.slip.trim() });
      onDone(said, bag.unitId);
    },
  });
  return (
    <FormFrame
      icon={PackageOpen}
      title={bagStepLabels.takeOut}
      intro={`袋子 ${bag.unitId} · 里面 ${inside.length} 件`}
      write={{ ...write, busy: write.busy, doing: write.doing || '正在登…' }}
      submit={chosen.length > 1 ? `取出这 ${chosen.length} 件` : '取出来'}
      onSubmit={() => void write.write(wrong || !chosen.length, inside.filter((tag) => chosen.includes(tag)).map((tag) => takeOutJob(`${base.current}-out-${tag}`, bag.unitId, tag, nameOf(tag), slip)))}
      onClose={sheet.onClose}
    >
      <Results results={write.results} />
      <Pick
        label="取哪几件"
        many
        options={inside.map((tag) => {
          const unit = units.get(tag);
          const mark = unit ? markOf(headOf(unit)) : '';
          return { value: tag, first: nameOf(tag), second: unit ? `标签 ${tag}` : undefined, numbers: [tag, mark, ...(unit?.parcel ? [parcelNoOf(unit.parcel), numberOf(unit.parcel).documentNumber ?? ''] : [])].filter(Boolean) };
        })}
        chosen={chosen}
        issue={write.tried && !chosen.length ? '至少勾一件' : undefined}
        onChange={(next) => (write.edited(), setChosen(next))}
      />
      <SlipFields who="谁取的" when="什么时候取的" slip={slip} tried={write.tried} onChange={(change) => (write.edited(), setSlip((now) => ({ ...now, ...change })))} />
    </FormFrame>
  );
}

const words = {
  seal: { who: '谁封的', when: '什么时候封的', cell: '封条号', placeholder: '扫封条，或者照封条录', empty: '填封条上的号' },
  unseal: { who: '谁拆的', when: '什么时候拆的', cell: '为什么拆', placeholder: '如：到了分拨中心，要拆开分拣', empty: '写一句为什么拆' },
  close: { who: '谁关的', when: '什么时候关的', cell: '里面的货去了哪', placeholder: '如：整袋交给目的地仓，由他们拆', empty: '里面还有货，写一句去了哪' },
} as const;

/** 封袋、拆封、关掉：各只有一格不同。 */
export function BagStepForm({ step, bag, last, onLast, onDone, ...sheet }: BagForm & { step: keyof typeof words; bag: ConsolidationUnitRecord }) {
  const [id] = useState(() => generateReadableId('').slice(1));
  const [cell, setCell] = useState('');
  const { slip, setSlip, wrong, touched } = useSlip(last, bag.unitId);
  const said = words[step];
  const write = useShipmentWrite({
    unsaved: !!cell || touched,
    domain: 'operations',
    onDirty: sheet.onDirty,
    onDone: (text) => {
      onLast({ bag: bag.unitId, performedBy: slip.performedBy.trim(), slip: slip.slip.trim() });
      onDone(text, bag.unitId);
    },
  });
  // 空袋子关掉不用说货去了哪。
  const asked = step !== 'close' || bag.memberCount > 0;
  const reused = step === 'seal' && !!cell.trim() && cell.trim() === bag.latestSeal;
  const issue = !asked ? undefined : !cell.trim() ? said.empty : reused ? '这一条上次封过了，拆开以后要换新封条' : undefined;
  const job = step === 'seal' ? sealJob(id, bag.unitId, cell, slip) : step === 'unseal' ? unsealJob(id, bag.unitId, cell, slip) : closeBagJob(id, bag.unitId, asked ? cell : '', slip);
  return (
    <FormFrame
      icon={PackageOpen}
      title={bagStepLabels[step]}
      intro={`袋子 ${bag.unitId} · 里面 ${bag.memberCount} 件`}
      write={{ ...write, busy: write.busy, doing: '正在登…' }}
      submit={bagStepLabels[step]}
      onSubmit={() => void write.write(wrong || !!issue, [job])}
      onClose={sheet.onClose}
    >
      {step === 'close' ? <p className="type-body text-idpxyz-text">关掉以后不能再往里装，这个牌号也不能再用。{asked ? '里面的货还没有取出来的，说清去了哪。' : ''}</p> : null}
      {step === 'unseal' && bag.latestSeal ? (
        <p className="type-body text-idpxyz-text">
          现在的封条是 <span className="font-mono">{bag.latestSeal}</span>，先核对没有被动过。
        </p>
      ) : null}
      {asked ? <Line label={said.cell} value={cell} placeholder={said.placeholder} issue={write.tried || reused ? issue : undefined} onChange={(value) => (write.edited(), setCell(value))} /> : null}
      <SlipFields who={said.who} when={said.when} slip={slip} tried={write.tried} onChange={(change) => (write.edited(), setSlip((now) => ({ ...now, ...change })))} />
    </FormFrame>
  );
}
