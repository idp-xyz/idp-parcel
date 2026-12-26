import { CalendarCheck, FilePlus2, PencilLine, Percent, Split } from 'lucide-react';
import { Choice, FormFrame } from '../network/network-fields';
import { inputClass } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { feeItemLabel } from '../settlement/fee-item-names';
import { first } from '../settlement/registration-reading';
import { PickOne, useTouched } from '../shipment-request/sheet-parts';
import { Line, Note, Results, Sent, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { attributionJob, confirmationJob, itemJob, rateJob, rateKey, splitFormJob, splitRuleJob } from './fee-items-run';
import { attributions, bpsOf, codeIssue, codeStart, confirmations, endings, nameIssue, nameOf, normalizeCode, percentOf, rateText, ruleStart, splitForms, wordOf, type Attribution, type Confirmation, type Ending, type FeeItem, type SplitForm, type SplitRule } from './fee-items-words';

// 费用项目页的几张表单：登一项、改名、定几时算数与归在哪天、没签收的收几成、几件货一起的怎么分。`row` 都是打开那一刻的那一行：登的
// 中途册会重读，缺哪几样、原来是多少都照打开时的，没等到答复再按一次才是接着办同一件事。

const choicesOf = <Code extends string>(codes: readonly Code[]) => codes.map((value) => ({ value, label: wordOf(value) }));
const later = { value: 'later' as const, label: '以后再定' };
const useFeeWrite = (sheet: SheetForm, unsaved: boolean) => useShipmentWrite({ unsaved, unit: '样', domain: 'settlement', onDirty: sheet.onDirty, onDone: sheet.onDone });

const confirmationHints: Readonly<Record<Confirmation, string>> = { EFFECTIVE_DELIVERY_FINALIZED: '货签收了，这笔费用才算数；没签收就结束的，照定好的几成收', WAREHOUSE_WORK_OCCURRED: '仓里那项作业做完，这笔费用就算数，不等签收' };
const attributionHints: Readonly<Record<Attribution, string>> = { SOURCE_OCCURRED: '照收寄、作业发生的那天归进账期', CHARGE_CONFIRMED: '照费用算数的那天归进账期' };
const splitHints: Readonly<Record<SplitForm, string>> = { BY_WEIGHT: '照各件给客户计费用的重量分；有一件没有重量，就先不分', BY_PIECE: '每件分一样多', BY_REVENUE: '照各件直接收客户的费用分；有一件没有费用，就先不分', NOT_APPLICABLE: '不往各件上摊：摊得到这笔钱的货都不出毛利' };

// ── 登一项 ──

export function AddForm({ rows, ...sheet }: SheetForm & { rows: readonly FeeItem[] }) {
  const { draft, touched, put } = useTouched<{ code: string; name: string; confirmation: Confirmation | 'later'; attribution: Attribution | 'later' }>(() => ({ code: codeStart(rows), name: '', confirmation: 'later', attribution: 'later' }));
  const write = useFeeWrite(sheet, touched.current);
  // 登上的、没等到答复的，随后就可能在册上了：接着办的时候不能说它登重了，也不能再换成别的。
  const sent = { item: write.sent('item'), confirmation: write.sent('confirmation'), attribution: write.sent('attribution') };
  const code = normalizeCode(draft.code);
  const issues = sent.item ? { code: undefined, name: undefined } : { code: codeIssue(code, rows), name: nameIssue(draft.name, rows) };
  const shown = write.tried ? issues : { code: undefined, name: undefined };
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const send = () =>
    void write.write(!!issues.code || !!issues.name, [
      first(itemJob(code, draft.name)),
      ...(draft.confirmation === 'later' ? [] : [confirmationJob(code, draft.confirmation)]),
      ...(draft.attribution === 'later' ? [] : [attributionJob(code, draft.attribution)]),
    ]);
  return (
    <FormFrame icon={FilePlus2} title="登一项费用" intro="费用代码归进来以后，对账和毛利都照这一项汇总" write={write} submit="登记" onSubmit={send} onClose={sheet.onClose}>
      {sent.item ? (
        <Sent label="名称与编码" value={`${draft.name.trim()}（${code}）`} by={sent.item} />
      ) : (
        <>
          <Line label="名称" value={draft.name} issue={shown.name} placeholder="如 运费" hint="各页都显示它，以后可以改" onChange={(name) => edit({ name })} />
          <Line label="编码" value={draft.code} issue={shown.code} placeholder="如 FEE-FREIGHT" hint="照财务系统里的口径编，登了不能改" onChange={(typed) => edit({ code: typed })} onLeave={() => code !== draft.code && put({ code })} />
        </>
      )}
      {sent.confirmation ? (
        <Sent label="几时算数" value={wordOf(draft.confirmation)} by={sent.confirmation} />
      ) : (
        <Slot label="几时算数" as="div">
          <Choice label="几时算数" options={[...choicesOf(confirmations), later]} value={draft.confirmation} onChange={(confirmation) => edit({ confirmation })} />
          <Hint>{draft.confirmation === 'later' ? '收客户的费用要定；只记成本的不用' : confirmationHints[draft.confirmation]}</Hint>
        </Slot>
      )}
      {sent.attribution ? (
        <Sent label="归在哪天" value={wordOf(draft.attribution)} by={sent.attribution} />
      ) : (
        <Slot label="归在哪天" as="div">
          <Choice label="归在哪天" options={[...choicesOf(attributions), later]} value={draft.attribution} onChange={(attribution) => edit({ attribution })} />
          <Hint>{draft.attribution === 'later' ? '收客户的费用要定，不然进不了对账单' : attributionHints[draft.attribution]}</Hint>
        </Slot>
      )}
      {draft.confirmation !== 'later' || draft.attribution !== 'later' ? <Note>几时算数、归在哪天定了就不能改，拿不准的先选「以后再定」。</Note> : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

export function RenameForm({ row, rows, ...sheet }: SheetForm & { row: FeeItem; rows: readonly FeeItem[] }) {
  const { draft, touched, put } = useTouched(() => ({ name: row.name ?? '' }));
  const write = useFeeWrite(sheet, touched.current);
  const issue = nameIssue(draft.name, rows, row.feeItem) ?? (draft.name.trim() === row.name ? '和现在的名称一样' : undefined);
  const word = row.name ? '改名' : '起名';
  return (
    <FormFrame icon={PencilLine} title={word} intro={row.name ? `${row.name}（${row.feeItem}）` : row.feeItem} write={write} submit={word} onSubmit={() => void write.write(!!issue, [itemJob(row.feeItem, draft.name, row.revision)])} onClose={sheet.onClose}>
      <Line label="名称" value={draft.name} issue={write.tried ? issue : undefined} placeholder="如 运费" hint="归进来的费用代码和定好的规矩都不用动" onChange={(name) => (write.edited(), put({ name }))} />
    </FormFrame>
  );
}

// ── 几时算数、归在哪天 ──

export function TermsForm({ row, ...sheet }: SheetForm & { row: FeeItem }) {
  const { draft, touched, put } = useTouched<{ confirmation: Confirmation | ''; attribution: Attribution | '' }>(() => ({ confirmation: '', attribution: '' }));
  const lacks = [!row.confirmation, !row.attribution] as const;
  const write = useFeeWrite(sheet, touched.current);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const { confirmation, attribution } = draft;
  const sent = { confirmation: write.sent('confirmation'), attribution: write.sent('attribution') };
  const jobs = [...(confirmation ? [confirmationJob(row.feeItem, confirmation)] : []), ...(attribution ? [attributionJob(row.feeItem, attribution)] : [])];
  return (
    <FormFrame icon={CalendarCheck} title={lacks[0] && lacks[1] ? '定几时算数、归在哪天' : lacks[0] ? '定几时算数' : '定归在哪天'} intro={nameOf(row)} write={write} submit="定下来" onSubmit={() => void write.write(!jobs.length, jobs)} onClose={sheet.onClose}>
      {sent.confirmation ? (
        <Sent label="几时算数" value={wordOf(confirmation)} by={sent.confirmation} />
      ) : lacks[0] ? (
        <Slot label="几时算数" as="div">
          <Choice label="几时算数" options={choicesOf(confirmations)} value={confirmation} wrong={write.tried && !jobs.length} onChange={(next) => edit({ confirmation: next })} />
          {confirmation ? <Hint>{confirmationHints[confirmation]}</Hint> : null}
        </Slot>
      ) : null}
      {sent.attribution ? (
        <Sent label="归在哪天" value={wordOf(attribution)} by={sent.attribution} />
      ) : lacks[1] ? (
        <Slot label="归在哪天" as="div">
          <Choice label="归在哪天" options={choicesOf(attributions)} value={attribution} wrong={write.tried && !jobs.length} onChange={(next) => edit({ attribution: next })} />
          {attribution ? <Hint>{attributionHints[attribution]}</Hint> : null}
        </Slot>
      ) : null}
      {write.tried && !jobs.length ? <Note>{lacks[0] && lacks[1] ? '至少选一样。' : '选一样。'}</Note> : null}
      <Note>{`定了就不能改。${lacks[0] ? '货已经签收、停着等它的费用，定好以后到「客户费用」里确认。' : ''}`}</Note>
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 没签收的收几成 ──

export function RatesForm({ row, ...sheet }: SheetForm & { row: FeeItem }) {
  const { draft, touched, put } = useTouched<{ to: Readonly<Record<Ending, string>>; basis: string }>(() => ({ to: Object.fromEntries(endings.map((ending) => [ending, row.rates[ending] ? percentOf(row.rates[ending][0].bps) : ''])) as Record<Ending, string>, basis: '' }));
  const write = useFeeWrite(sheet, touched.current);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const lines = endings.map((ending) => {
    const text = draft.to[ending].trim();
    const now = row.rates[ending]?.[0].bps;
    const bps = bpsOf(text);
    // 这张表单已经送过的那一种，册上或许不再是打开时那个数了：改回去也要再登一版。
    const sent = !!write.sent(rateKey(ending));
    return { ending, bps, now, issue: !text ? (now === undefined && !sent ? undefined : '定过的不能空着，不收写 0') : bps === undefined ? '写百分数，如 50；最多 1000' : undefined, changed: bps !== undefined && (sent || bps !== now) };
  });
  const changed = lines.filter((each) => each.changed);
  const wrong = !changed.length || lines.some(({ issue }) => issue) || !draft.basis.trim();
  const over = changed.filter(({ bps = 0 }) => bps > 10_000);
  return (
    <FormFrame icon={Percent} title="没签收的收几成" intro={nameOf(row)} write={write} submit={changed.length ? `定 ${changed.length} 种` : '定下来'} onSubmit={() => void write.write(wrong, changed.map(({ ending, bps = 0 }) => rateJob(row.feeItem, ending, bps, draft.basis)))} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">货没签收就结束了，按原费用收百分之几：不收写 0，全收写 100。</p>
      <ul aria-label="各种结局收几成" className="space-y-2.5">
        {lines.map(({ ending, issue, bps, now }) => (
          <li key={ending} className="grid grid-cols-[minmax(0,1fr)_9rem] items-start gap-x-3 type-body text-idpxyz-text">
            <span className="pt-1.5">
              {wordOf(ending)}
              {now !== undefined && bps !== undefined && bps !== now ? <span className="ml-2 text-idpxyz-breadcrumb">{`原来 ${rateText(now)}`}</span> : null}
            </span>
            <span className="flex items-center gap-1.5">
              <input aria-label={`${wordOf(ending)}收百分之几`} inputMode="decimal" className={`${inputClass} text-right tabular-nums`} placeholder="没定" value={draft.to[ending]} data-wrong={write.tried && issue ? '' : undefined} onChange={(event) => edit({ to: { ...draft.to, [ending]: event.target.value } })} />
              %
            </span>
            {write.tried && issue ? <span className="col-span-2 text-right text-idpxyz-danger">{issue}</span> : null}
          </li>
        ))}
      </ul>
      {over.length ? <Note>{`${over.map(({ ending }) => wordOf(ending)).join('、')}的比原费用还多：超过 100% 是在原费用上另加。`}</Note> : null}
      <Line label="依据" value={draft.basis} issue={write.tried && !draft.basis.trim() ? '写上依据' : undefined} placeholder="如 合同条款、价目说明的编号" onChange={(basis) => edit({ basis })} />
      {write.tried && !changed.length ? <Note>还没有改动。</Note> : null}
      <Hint>以后可以再改，改了只管之后结束的货。停着等它的费用，定好以后到「客户费用」里确认。</Hint>
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 几件货一起的怎么分 ──

const names = (items: readonly string[]) => items.map((item) => feeItemLabel(item)).join('、');

export function SplitForm({ row, rules, ...sheet }: SheetForm & { row: FeeItem; rules: readonly SplitRule[] }) {
  const { draft, touched, put } = useTouched<{ form: SplitForm | ''; pick: string; code: string }>(() => ({ form: '', pick: '', code: ruleStart(row.feeItem, rules.map(({ rule }) => rule)) }));
  const write = useFeeWrite(sheet, touched.current);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const { form } = draft;
  // 规则登了、还没写怎么分的，只差后面那一半。
  const fixed = row.split && !row.split.form ? row.split.rule : '';
  const code = fixed || draft.code.trim();
  const same = form ? rules.filter((each) => each.form === form && each.rule !== code) : [];
  const fresh = !!fixed || !same.length || draft.pick === 'new';
  const sent = write.sent('form') ?? write.sent('rule');
  const held = rules.find(({ rule }) => rule === code);
  const taken = sent || fixed ? undefined : held;
  const others = names(held?.items.filter((item) => item !== row.feeItem) ?? []);
  const issues = { form: form ? undefined : '选一种', pick: !fresh && !draft.pick ? '选一条' : undefined, code: !fresh ? undefined : !code ? '写上编号' : taken ? (taken.form ? `${code} 已经登过了，是${wordOf(taken.form)}分的` : `${code} 已经有${names(taken.items)}照着，只差怎么分；换一个编号`) : undefined };
  const send = () => {
    if (!form) return void write.write(true, []);
    const rule = fresh ? code : draft.pick;
    void write.write(Object.values(issues).some(Boolean), [...(fresh ? [first(splitFormJob(rule, form))] : []), ...(fixed ? [] : [splitRuleJob(row.feeItem, rule)])]);
  };
  return (
    <FormFrame icon={Split} title="几件货一起的怎么分" intro={nameOf(row)} write={write} submit="定下来" onSubmit={send} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">一车拉几票、一批报关几件，这样几件货一起的金额，照什么分到各件上。</p>
      {sent && form ? (
        <Sent label="怎么分" value={`${wordOf(form)}，规则 ${fresh ? code : draft.pick}`} by={sent} />
      ) : (
        <>
          <Slot label="怎么分" must as="div" issue={write.tried ? issues.form : undefined}>
            <Choice label="怎么分" options={choicesOf(splitForms)} value={form} wrong={write.tried && !!issues.form} onChange={(next) => edit({ form: next, pick: '' })} />
            {form ? <Hint>{splitHints[form]}</Hint> : null}
          </Slot>
          {same.length && !fixed ? <PickOne label="照哪条规则" empty="选一条" options={[...same.map(({ rule, items }) => ({ value: rule, label: `${rule}${items.length ? `（${names(items)}也照它）` : ''}` })), { value: 'new', label: '另编一条' }]} value={draft.pick} issue={write.tried ? issues.pick : undefined} onChange={(pick) => edit({ pick })} /> : null}
          {form && fresh && !fixed ? <Line label="规则编号" value={draft.code} issue={write.tried ? issues.code : undefined} hint="给这条规则起个编号，核算结果上写着照哪一条分的" onChange={(next) => edit({ code: next })} /> : null}
        </>
      )}
      {fixed ? <Hint>{`规则 ${fixed} 早先登过，只差怎么分。${others ? `${others}也照它，会一起定下来。` : ''}`}</Hint> : null}
      <Note>{form === 'NOT_APPLICABLE' ? '定了就不能改，摊得到这笔钱的货以后都出不了毛利。拿不准就先不定：不定也出不了毛利，但以后还能选别的分法。' : '定了就不能改。算过毛利的货，定好以后系统照它重算。'}</Note>
      <Results results={write.results} />
    </FormFrame>
  );
}
