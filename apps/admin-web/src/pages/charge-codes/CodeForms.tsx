import { BookOpenCheck, FilePlus2, FolderInput, PencilLine } from 'lucide-react';
import { chargeCodeLibrary } from '../../vocabulary/charge-code-library';
import { FormFrame } from '../network/network-fields';
import { linkClass } from '../party/party-workspace-parts';
import { Hint } from '../party/PublicationRun';
import type { LedgerAccountRow, LedgerSide } from '../settlement/ledger-accounts';
import { ledgerSideLabels } from '../settlement/ledger-accounts';
import { first } from '../settlement/registration-reading';
import { Known, PickOne, useTouched } from '../shipment-request/sheet-parts';
import type { Settled } from '../shipment-request/shipment-draft';
import { Line, Note, Results, Sent, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { accountJob, codeJob, jobKeys, sortJob } from './charge-codes-run';
import { accountChanges, accountChoices, accountText, capCode, codeIssue, discountAlone, fullNameOf, nameFor, nameIssue, normalizeCode, sides, type Code } from './charge-codes-words';

// 费用代码页的几张表单：登一个、改名、归类、选科目。`row`、`rows` 都是打开那一刻的那几行：登的中途册会重读，要归哪几个、原来选着什么
// 都照打开时的，没等到答复再按一次才是接着办同一件事。

export interface ItemChoice {
  value: string;
  label: string;
}
/** 归类与选科目要用的几样候选。 */
export interface Choices {
  items: readonly ItemChoice[];
  bases: readonly string[];
  accounts: readonly LedgerAccountRow[];
}
const useCodeWrite = (sheet: SheetForm, unsaved: boolean, domain: 'pricing' | 'settlement') => useShipmentWrite({ unsaved, unit: '样', domain, onDirty: sheet.onDirty, onDone: sheet.onDone });
const libraryNames = new Map(chargeCodeLibrary.flatMap(({ entries }) => entries).map(({ code, name }) => [code, name]));
const basisHint = '财务制度或审批单的编号，以后对得上是照什么归的';

/** `sent` 答这一头送过没有：登上的、说不准登没登上的，不再给改。 */
function AccountPicks({ to, accounts, empty, now, sent, onChange }: { to: Readonly<Record<LedgerSide, string>>; accounts: readonly LedgerAccountRow[]; empty: string; /** 现在选着什么，写在格子下面。 */ now?: (side: LedgerSide) => string | undefined; sent: (side: LedgerSide) => Settled | undefined; onChange: (to: Readonly<Record<LedgerSide, string>>) => void }) {
  return (
    <>
      {sides.map((side) => {
        const options = accountChoices(accounts, side);
        const by = sent(side);
        if (by) return <Sent key={side} label={ledgerSideLabels[side]} value={options.find(({ value }) => value === to[side])?.label ?? to[side]} by={by} />;
        return options.length ? (
          <PickOne key={side} label={ledgerSideLabels[side]} must={false} empty={empty} options={options} value={to[side]} hint={now?.(side)} onChange={(account) => onChange({ ...to, [side]: account })} />
        ) : (
          <Note key={side}>
            {`册上没有能作${ledgerSideLabels[side]}的末级科目，先到`}
            <a className={`${linkClass} mx-1`} href="#/ledger-accounts">
              会计科目
            </a>
            里登。
          </Note>
        );
      })}
    </>
  );
}
const NoItems = () => (
  <Note>
    还没有费用项目，归不了类。先到
    <a className={`${linkClass} mx-1`} href="#/fee-items">
      费用项目
    </a>
    里登几项。
  </Note>
);
const Alone = () => <Note>这一项里只有折扣、最高收费这类减钱的，没有被减的那笔费用：算出来是负数，费用会停住。减钱的要和它减的那笔费用归在同一项。</Note>;

// ── 登一个 ──

/** 归类与科目没读到的（`choices` 是 null），先只登代码。 */
export function AddForm({ rows, choices, ...sheet }: SheetForm & { rows: readonly Code[]; choices: Choices | null }) {
  const { draft, touched, put } = useTouched(() => ({ code: '', name: '', item: '', basis: '', to: { INCOME: '', COST: '' } as Readonly<Record<LedgerSide, string>> }));
  const write = useCodeWrite(sheet, touched.current, 'pricing');
  // 登上的、没等到答复的，随后就可能在册上了：接着办的时候不能说它登重了，也不能再换成别的。
  const code = normalizeCode(draft.code);
  const sent = write.sent(jobKeys.code(code));
  const sorted = write.sent(jobKeys.sort(code));
  const issues = { code: sent ? undefined : codeIssue(code, rows), name: sent ? undefined : nameIssue(draft.name, rows), basis: draft.item && !draft.basis.trim() ? '写上依据' : undefined };
  const shown: Partial<typeof issues> = write.tried ? issues : {};
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const self = { code, name: draft.name.trim() };
  const itemName = (item: string) => choices?.items.find(({ value }) => value === item)?.label ?? item;
  const send = () =>
    void write.write(Object.values(issues).some(Boolean), [
      first(codeJob(self.code, self.name)),
      ...(draft.item ? [sortJob({ code: self.code, name: '归类' }, draft.item, itemName(draft.item), draft.basis)] : []),
      ...accountChanges([{ ...self, revision: 0, builtIn: false, accounts: {}, sells: 0, buys: 0, plans: 0, kind: '', gaps: [] }], draft.to).map(accountJob),
    ]);
  const held = new Set(rows.map((row) => row.code));
  return (
    <FormFrame icon={FilePlus2} title="登一个费用代码" intro="价格表、仓储方案和结算都只从登过的里面选" write={write} submit="登记" onSubmit={send} onClose={sheet.onClose}>
      {sent ? (
        <Sent label="代码与名称" value={`${self.name}（${self.code}）`} by={sent} />
      ) : (
        <>
          <Known label="代码" value={draft.code} known={[...libraryNames.keys()].filter((each) => !held.has(each))} nameOf={(each) => libraryNames.get(each) ?? each} issue={shown.code} placeholder="如 PEAK_SEASON_SURCHARGE" hint="登了不能改也不能删；参考库里有的照着选" onChange={(typed) => edit({ code: typed, name: nameFor(normalizeCode(typed), { code, name: draft.name }) })} onLeave={() => code !== draft.code && put({ code })} />
          <Line label="名称" value={draft.name} issue={shown.name} placeholder="如 旺季附加费" hint="账单和报价上显示它，以后可以改" onChange={(name) => edit({ name })} />
        </>
      )}
      {!choices ? (
        <Hint>归类和科目还没读到，先登代码也行，以后再归类、选科目。</Hint>
      ) : (
        <>
          {sorted ? <Sent label="归在哪项费用" value={`${itemName(draft.item)}，依据 ${draft.basis.trim()}`} by={sorted} /> : choices.items.length ? <PickOne label="归在哪项费用" must={false} empty="以后再归" options={choices.items} value={draft.item} hint={draft.item ? '归了就不能改，拿不准的先空着' : '用到价格表上以前要归好，不然它的费用会停住'} onChange={(item) => edit({ item })} /> : <NoItems />}
          {draft.item && !sorted ? <Known label="依据" value={draft.basis} known={choices.bases} issue={shown.basis} hint={basisHint} onChange={(basis) => edit({ basis })} /> : null}
          {draft.item && discountAlone([code], draft.item, rows) ? <Alone /> : null}
          {choices.accounts.length ? <AccountPicks to={draft.to} accounts={choices.accounts} empty="以后再选" sent={(side) => write.sent(jobKeys.account(code, side))} onChange={(to) => edit({ to })} /> : null}
        </>
      )}
      <Results results={write.results} />
    </FormFrame>
  );
}

export function RenameForm({ row, rows, ...sheet }: SheetForm & { row: Code; rows: readonly Code[] }) {
  const { draft, touched, put } = useTouched(() => ({ name: row.name ?? '' }));
  const write = useCodeWrite(sheet, touched.current, 'pricing');
  const issue = nameIssue(draft.name, rows, row.code) ?? (draft.name.trim() === row.name ? '和现在的名称一样' : undefined);
  const word = row.name ? '改名' : '起名';
  return (
    <FormFrame icon={PencilLine} title={word} intro={fullNameOf(row)} write={write} submit={word} onSubmit={() => void write.write(!!issue, [codeJob(row.code, draft.name, row.revision)])} onClose={sheet.onClose}>
      <Line label="名称" value={draft.name} issue={write.tried ? issue : undefined} placeholder={libraryNames.get(row.code) ? `如 ${libraryNames.get(row.code)}` : undefined} hint="发布过的价格表不变，以后改出新版时用新名称" onChange={(name) => (write.edited(), put({ name }))} />
    </FormFrame>
  );
}

const Names = ({ label, rows }: { label: string; rows: readonly Code[] }) => (
  <ul aria-label={label} className="max-h-56 space-y-1 overflow-y-auto type-body text-idpxyz-text">
    {rows.map((row) => (
      <li key={row.code} className="break-words">
        {fullNameOf(row)}
      </li>
    ))}
  </ul>
);

// ── 归类 ──

export function SortForm({ rows, held, choices, ...sheet }: SheetForm & { /** 点了名的几个，归过的不动。 */ rows: readonly Code[]; /** 册上全部的，看这一项里还有谁。 */ held: readonly Code[]; choices: Choices }) {
  const { draft, touched, put } = useTouched(() => ({ item: '', basis: '' }));
  const write = useCodeWrite(sheet, touched.current, 'settlement');
  const open = rows.filter(({ item }) => !item);
  const done = rows.length - open.length;
  const itemName = choices.items.find(({ value }) => value === draft.item)?.label ?? draft.item;
  const issues = { item: draft.item ? undefined : '选一项', basis: draft.basis.trim() ? undefined : '写上依据' };
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const can = open.length > 0 && choices.items.length > 0;
  const capped = open.some(({ code }) => code === capCode);
  // 有一个送出去了，剩下的也照它归：一次归类只有一项、一个依据。
  const sent = open.flatMap(({ code }) => write.sent(jobKeys.sort(code)) ?? [])[0];
  return (
    <FormFrame icon={FolderInput} title="归进费用项目" intro={rows.length === 1 ? fullNameOf(rows[0]) : `${open.length} 个费用代码`} write={write} submit={!can ? null : open.length > 1 ? `归 ${open.length} 个` : '归进去'} onSubmit={() => void write.write(Object.values(issues).some(Boolean), open.map((row) => sortJob({ code: row.code, name: fullNameOf(row) }, draft.item, itemName, draft.basis)))} onClose={sheet.onClose}>
      {done ? <Note good={!open.length}>{open.length ? `另外 ${done} 个早先归过，归了不能改，这次不动它们。` : '这几个都归过了，归了不能改。'}</Note> : null}
      {open.length > 1 ? <Names label="要归的" rows={open} /> : null}
      {!open.length ? null : !choices.items.length ? (
        <NoItems />
      ) : (
        <>
          {sent ? <Sent label="归在哪项费用" value={`${itemName}，依据 ${draft.basis.trim()}`} by={sent} /> : null}
          {sent ? null : <PickOne label="归在哪项费用" empty="选一项" options={choices.items} value={draft.item} issue={write.tried ? issues.item : undefined} hint={capped ? '最高收费减的是整单总价，归在每单都收的那一项，多半是运费' : undefined} onChange={(item) => edit({ item })} />}
          {sent ? null : <Known label="依据" value={draft.basis} known={choices.bases} issue={write.tried ? issues.basis : undefined} placeholder="如 财务制度编号" hint={basisHint} onChange={(basis) => edit({ basis })} />}
          {draft.item && discountAlone(open.map(({ code }) => code), draft.item, held) ? <Alone /> : null}
          <Note>归了就不能改。停着等它的费用，归好以后系统接着算。</Note>
        </>
      )}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 选科目 ──

export function AccountsForm({ rows, accounts, ...sheet }: SheetForm & { rows: readonly Code[]; accounts: readonly LedgerAccountRow[] }) {
  const one = rows.length === 1 ? rows[0] : null;
  const { draft, touched, put } = useTouched<{ to: Readonly<Record<LedgerSide, string>> }>(() => {
    const now = (side: LedgerSide) => (one?.accounts[side] && !one.accounts[side]?.bad ? (one.accounts[side]?.account ?? '') : '');
    return { to: { INCOME: now('INCOME'), COST: now('COST') } };
  });
  const write = useCodeWrite(sheet, touched.current, 'settlement');
  const changes = accountChanges(rows, draft.to);
  /** 会被改掉的那几个：人勾了一片，里头可能有早先选好的。 */
  const moved = changes.filter(({ seen }) => seen > 0).length;
  const now = (side: LedgerSide) => {
    const on = one?.accounts[side];
    if (one) return on?.bad ? `现在是 ${accountText(on)}，${on.bad}` : on && draft.to[side] !== on.account ? `现在是 ${accountText(on)}` : undefined;
    const held = rows.filter((row) => row.accounts[side]).length;
    return held ? `${held} 个已经选过` : undefined;
  };
  const can = sides.some((side) => accountChoices(accounts, side).length);
  return (
    <FormFrame icon={BookOpenCheck} title="选会计科目" intro={one ? fullNameOf(one) : `${rows.length} 个费用代码`} write={write} submit={!can ? null : one || !changes.length ? '选好了' : `改 ${changes.length} 处`} onSubmit={() => void write.write(!changes.length, changes.map(accountJob))} onClose={sheet.onClose}>
      {one ? null : <Names label="要选科目的" rows={rows} />}
      <AccountPicks to={draft.to} accounts={accounts} empty={one ? '没选' : '不动'} now={now} sent={(side) => rows.flatMap(({ code }) => write.sent(jobKeys.account(code, side)) ?? [])[0]} onChange={(to) => (write.edited(), put({ to }))} />
      {write.tried && !changes.length ? <Note>还没有改动。</Note> : null}
      {!one && moved ? <Note>{`有 ${moved} 处早先选的是别的科目，会一起改过来。`}</Note> : null}
      {can ? <Hint>收客户的记收入，付供应商的记成本；代收代付的两头选同一个往来科目。改了以后，还没出的和以后的凭证照新的记，出过的不动。</Hint> : null}
      <Results results={write.results} />
    </FormFrame>
  );
}
