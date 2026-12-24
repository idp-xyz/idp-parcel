import '../party/supplier-workspace.css';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import type { ReactNode } from 'react';
import { Banknote, Building2, CircleHelp, Eye, FileText, List, Pencil, Plus, Undo2, Users } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { labelFor } from '../../vocabulary/status';
import { book, BookRegister, type BookRow } from '../customs/BookRegister';
import type { SheetAction } from '../customs/CustomsSheets';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { dayText } from '../party/party-network';
import type { SupplyMenuEntry } from '../party/SupplyMenu';
import type { WorkspaceView } from '../party/WorkspaceFrame';
import { Pair } from '../party/WorkspaceTree';
import { currencyMinorScale } from '../refdata-names';
import { useMayMakeDecision } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { RuleStage, useStage, type StageTree } from '../visibility/RuleStage';
import { listSettlementFundsApplications, type ExternalFundsFactListResponseBody, type ExternalFundsFactRecord } from './api';
import { applicationTitle, docState, docWords, fundsRows, kindWords, moneyKey, moneyState, moneyText, reaches, refunds, standing, sums, taskCount, targetTitle, type DocEntry, type FundsRow, type MoneyEntry, type MoneyTask, type PartyEntry, undoFirst } from './funds-book';
import { fundsApplicationDecision, fundsMappingDecision, fundsReversalDecision } from './funds-decisions';
import { accountsFor, aimsOf, moneyFor, roomOf } from './funds-draft';
import { ApplyForm, CorrectForm, FactForm, ReverseForm, type ApplyStart, type FactStart } from './FundsForms';
import { FundsJsonPanel } from './FundsJsonPanel';
import { DocSheet, factTechnical, inkOf, MoneySheet, moneyIcons, PartySheet } from './FundsSheets';
import { formatMoney, majorOfMinor } from './money';
import { recentCount, useFundsBook } from './use-funds-book';

type FundsView = 'parties' | 'list';
const views: readonly WorkspaceView<FundsView>[] = [
  { id: 'parties', label: '按往来单位', icon: Users, title: '一家的钱和没结的单摆在一起，对着核' },
  { id: 'list', label: '列表', icon: List, title: '登过的每一笔收付款，翻着页看' },
];
const quiet = 'text-idpxyz-breadcrumb';

/** 一笔收付款核到了哪里；整册那张列表上也这么写。 */
const mappedTo = (fact: ExternalFundsFactRecord) => (fact.mappings.length ? fact.mappings.map((mapping) => targetTitle(fact, mapping.targetKind, mapping.target)).join('；') : '还没核到哪里');
const lists = {
  funds: book<ExternalFundsFactListResponseBody>(
    '收付款',
    '流水号、付款人编号、哪个账户',
    [
      ['fact', '流水号'],
      ['kind', '种类'],
      ['amount', '金额'],
      ['applied', '已核'],
      ['left', '还没核'],
      ['mapped', '核到哪里'],
      ['payer', '付款人'],
      ['at', '发生时间'],
      ['source', '哪个账户'],
    ],
    listSettlementFundsApplications,
    (body, names) =>
      body.facts.map((fact) => ({
        key: `${fact.fact}:${fact.version}`,
        subject: moneyKey(fact.fact),
        cells: { fact: fact.fact, kind: labelFor(fact.kind), amount: formatMoney(fact.amount, fact.currency), applied: formatMoney(fact.appliedAmount, fact.currency), left: formatMoney(fact.unappliedAmount, fact.currency), mapped: mappedTo(fact), payer: fact.payer ? names.name(fact.payer) : '', at: formatInstant(fact.occurredAt, { timeZone: currentDisplayTimeZone(), precision: 'minute' }), source: fact.source },
        technical: factTechnical(fact, new Map()),
      })),
  ),
};

/** 右栏开着哪张表单，连同它带着什么；流水号里什么字都可能有，整份存成一串。 */
type Form = { kind: 'apply'; from: ApplyStart } | { kind: 'fact'; from: FactStart; /** 照哪张单登的，登完就拿它来核。 */ doc?: string } | { kind: 'correct'; money: string } | { kind: 'reverse'; money: string; application?: string };
const factOf = (key: string | null | undefined) => (key?.startsWith('money|') ? key.slice('money|'.length) : key?.startsWith('line|') ? key.slice('line|'.length, key.lastIndexOf('|')) : null);

/** 收付款核销：实际收到、付出的每一笔钱，核到对账单、应付、赔付、追偿上，或者先记到客户账上。 */
export function SettlementApplicationPage() {
  const { addToast } = useToast();
  const names = useRefdataNames();
  const operators = useOperatorNames();
  const may = { register: useMayMakeDecision('EXTERNAL_FUNDS_FACT_ADOPTION'), mapping: useMayMakeDecision(fundsMappingDecision), application: useMayMakeDecision(fundsApplicationDecision), reversal: useMayMakeDecision(fundsReversalDecision) };
  const stage = useStage<FundsView>('settlement-application', views);
  const form = stage.form ? (JSON.parse(stage.form.id) as Form) : null;
  const need = factOf(form ? (form.kind === 'apply' ? form.from.money : form.kind === 'fact' ? null : form.money) : stage.selected);
  const { data, book: funds, payers, settledTotal, unread, finding } = useFundsBook(need);
  // 新的筛选旧后端不认，整个请求被退回：说清楚，列表照样能看。
  const behind = data.blocked?.kind === 'callerProblem';
  const start = (next: Form) => stage.start(JSON.stringify(next));
  const task = stage.task as MoneyTask | '';
  const rows = funds && stage.view === 'parties' ? fundsRows(funds, { phrase: stage.phrase, task, ended: stage.ended }, stage.turned) : [];

  const mayApply = may.mapping && may.application;
  const appliable = (money: MoneyEntry) => (mayApply || (may.mapping && aimsOf(money).some((aim) => aim !== 'docs'))) && aimsOf(money).length > 0 && money.left > 0n;
  const apply = (from: ApplyStart) => start({ kind: 'apply', from });
  const usableFor = (doc: DocEntry) => (funds && mayApply ? moneyFor(doc, funds) : []);
  const major = (value: bigint, currency: string) => {
    const scale = currencyMinorScale(currency, names);
    return scale === undefined ? '' : majorOfMinor(value, scale);
  };
  /** 照这张单登一笔收付款：谁付给谁、多少都替人带上。 */
  const factFor = (doc: DocEntry): FactStart => {
    const receive = doc.kind === 'STATEMENT' || doc.kind === 'RECOVERY_ACKNOWLEDGEMENT';
    return { kind: receive ? 'RECEIPT_CONFIRMED' : 'PAYMENT_CONFIRMED', currency: doc.currency, amount: doc.left > 0n ? major(doc.left, doc.currency) : '', payer: receive ? doc.party : doc.entity };
  };
  const reverseOf = (money: MoneyEntry): Form | null => (may.reversal && standing(money.fact).length ? { kind: 'reverse', money: money.key, application: undoFirst(money.fact)?.application } : null);

  const amountCell = (value: bigint, currency: string, tone = '') => <span className={'block truncate text-right font-mono type-body tabular-nums ' + tone}>{moneyText(value, currency)}</span>;
  const partyWords = (party: PartyEntry) => {
    const receipts = sums(party.money.filter((each) => !each.settled && each.left > 0n && each.fact.kind === 'RECEIPT_CONFIRMED').map((each) => ({ left: each.left, currency: each.fact.currency })));
    const paid = sums(party.money.filter((each) => !each.settled && each.left > 0n && each.fact.kind !== 'RECEIPT_CONFIRMED').map((each) => ({ left: each.left, currency: each.fact.currency })));
    const due = sums(party.docs.filter((doc) => doc.left > 0n && (doc.kind === 'STATEMENT' || doc.kind === 'RECOVERY_ACKNOWLEDGEMENT')));
    const refund = refunds(party.docs);
    const owed = sums(party.docs.filter((doc) => doc.kind === 'PAYABLE' || doc.kind === 'CUSTOMER_COMPENSATION'));
    return [receipts && `到账没核 ${receipts}`, paid && `付出没核 ${paid}`, due && `还要收 ${due}`, refund && `要退 ${refund}`, owed && `还要付 ${owed}`].filter(Boolean).join('；') || '都核完了';
  };
  const tree: StageTree<FundsRow> = {
    label: '各往来单位的收付款和单',
    heading: '往来单位、收付款和没结的单',
    rows,
    columns: (width) => {
      // 右栏开着时先收「合计」：还差多少、现在怎么样更要紧。
      const room = width - 32 - 270 - 76;
      const state = Math.min(300, Math.max(150, room - 2 * 142 - 12));
      return [...(room >= 150 + 2 * 142 + 12 ? [{ key: 'total', header: '金额', width: 130, end: true }] : []), { key: 'left', header: '还没核、还差', width: 130, end: true }, { key: 'state', header: '现在', width: state }];
    },
    nameWidth: 270,
    endWidth: 76,
    look: (row) => {
      if (row.kind === 'party')
        return {
          kind: 'group',
          selectable: true,
          folds: true,
          name: (
            <span className="flex min-w-0 items-center gap-2">
              {row.party.party ? <Building2 aria-hidden className="h-4 w-4 shrink-0 text-idpxyz-breadcrumb" /> : <CircleHelp aria-hidden className="h-4 w-4 shrink-0 text-idpxyz-breadcrumb" />}
              <b className="block truncate font-semibold text-idpxyz-textBright" title={row.party.name}>
                {row.party.name}
              </b>
            </span>
          ),
          words: <span className={'block truncate type-body ' + quiet} title={partyWords(row.party)}>{partyWords(row.party)}</span>,
          next: null,
        };
      if (row.kind === 'money') {
        const { fact, left } = row.money;
        const Icon = moneyIcons[fact.kind] ?? Banknote;
        const state = moneyState(row.money);
        const undo = row.money.task === 'over' ? reverseOf(row.money) : null;
        return {
          kind: 'agreement',
          selectable: true,
          spaced: true,
          folds: row.open !== undefined,
          name: (
            <span className={'flex min-w-0 items-center gap-2' + (row.money.settled && left >= 0n ? ' opacity-70' : '')}>
              <Icon aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
              <Pair first={<span className="font-mono text-idpxyz-textBright">{fact.fact}</span>} second={[`${kindWords[fact.kind] ?? fact.kind} ${dayText(fact.occurredAt)}`, !row.party.party && fact.payer ? fact.payer : ''].filter(Boolean).join('，')} title={`${fact.fact}，${fact.source}`} />
            </span>
          ),
          cell: (column) =>
            column === 'total' ? amountCell(BigInt(fact.amount), fact.currency) : column === 'left' ? amountCell(left, fact.currency, left === 0n || row.money.settled ? quiet : 'text-idpxyz-textBright') : <span className={'block truncate type-body ' + inkOf(state)} title={state.text}>{state.text}</span>,
          next: undo ? { label: '撤销', title: left < 0n ? '撤掉核多的那一笔' : '撤掉核在作废的单上的那一笔', run: () => start(undo) } : appliable(row.money) ? { label: '核销', title: `核销 ${fact.fact}`, run: () => apply({ money: row.money.key }) } : null,
        };
      }
      if (row.kind === 'line') {
        const { line, money } = row;
        const { fact } = money;
        return {
          kind: 'part',
          selectable: false,
          name: <span className={'block truncate type-body ' + (line.kind === 'applied' ? 'text-idpxyz-text' : quiet)} title={line.kind === 'applied' ? applicationTitle(fact, line.application) : line.title}>{line.kind === 'applied' ? applicationTitle(fact, line.application) : line.title}</span>,
          cell: (column) => (column === 'left' ? (line.kind === 'applied' ? amountCell(BigInt(line.application.appliedAmount), fact.currency, quiet) : null) : column === 'state' ? <span className={'block truncate type-body ' + quiet}>{`${dayText(line.at)} ${line.kind === 'applied' ? '核的' : line.targetKind === 'ACCOUNT' ? '记到账上' : line.targetKind === 'COLLECTED_PRINCIPAL' ? '认的' : '认的，还没核'}`}</span> : null),
          next: line.kind === 'applied' && may.reversal ? { label: '撤销', title: `撤销核到${applicationTitle(fact, line.application)}的这一次`, run: () => start({ kind: 'reverse', money: money.key, application: line.application.application }) } : null,
        };
      }
      const { doc } = row;
      const state = docState(doc);
      const usable = usableFor(doc);
      return {
        kind: 'agreement',
        selectable: true,
        spaced: true,
        name: (
          <span className="flex min-w-0 items-center gap-2">
            <FileText aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
            <Pair first={<span className="text-idpxyz-textBright">{`${docWords[doc.kind]} ${doc.title}`}</span>} second={[doc.note, doc.kind === 'STATEMENT' ? doc.account : ''].filter(Boolean).join('，')} title={`${docWords[doc.kind]} ${doc.title}`} />
          </span>
        ),
        cell: (column) => (column === 'total' ? amountCell(doc.total, doc.currency) : column === 'left' ? amountCell(doc.left, doc.currency, 'text-idpxyz-textBright') : <span className={'block truncate type-body ' + inkOf(state)} title={state.text}>{state.text}</span>),
        next: usable.length && doc.left > 0n ? { label: '核销', title: `核销${docWords[doc.kind]} ${doc.title}`, run: () => apply({ doc: doc.key }) } : null,
      };
    },
    menuOf: (row) => {
      const open: SupplyMenuEntry = { icon: Eye, label: '打开', hint: 'Enter', run: () => stage.open(row.key) };
      if (row.kind === 'party') return [open, ...(may.register ? [{ icon: Plus, label: '登一笔到账', run: () => start({ kind: 'fact', from: { kind: 'RECEIPT_CONFIRMED', payer: row.party.party || undefined } }) }] : [])];
      if (row.kind === 'doc') return [open, ...(usableFor(row.doc).length ? [{ icon: Banknote, label: '核销', run: () => apply({ doc: row.doc.key }) }] : []), ...(may.register ? [{ icon: Plus, label: factFor(row.doc).kind === 'RECEIPT_CONFIRMED' ? '照它登一笔到账' : '照它登一笔付款', run: () => start({ kind: 'fact', from: factFor(row.doc), doc: row.doc.key }) }] : [])];
      const { money } = row;
      if (row.kind === 'line') return row.line.kind === 'applied' && may.reversal ? [{ icon: Undo2, label: '撤销这一次', run: () => start({ kind: 'reverse', money: money.key, application: (row.line as { application: { application: string } }).application.application }) }] : [{ icon: Eye, label: '看这笔钱', run: () => stage.open(money.key) }];
      const undo = reverseOf(money);
      return [open, ...(appliable(money) ? [{ icon: Banknote, label: '核销', run: () => apply({ money: money.key }) }] : []), ...(undo ? [{ icon: Undo2, label: '撤销核销', run: () => start(undo) }] : []), ...(may.register ? [{ icon: Pencil, label: '更正', run: () => start({ kind: 'correct', money: money.key }) }] : [])];
    },
    drag: mayApply
      ? {
          hint: '钱拖到单上，或者单拖到钱上；拖到一家的名字上，先记到它账上',
          lift: (row) => (row.kind === 'money' && appliable(row.money) ? `${row.money.fact.fact}　${moneyText(row.money.left, row.money.fact.currency)}` : row.kind === 'doc' && usableFor(row.doc).length ? `${docWords[row.doc.kind]} ${row.doc.title}　${moneyText(row.doc.left, row.doc.currency)}` : null),
          placeOf: (key) => (/^(money|doc|party)\|/.test(key) ? key : key.startsWith('line|') ? moneyKey(factOf(key) ?? '') : null),
          judge: (source, place) => {
            const money = funds?.money.get(source) ?? funds?.money.get(place);
            if (!funds || !money || !appliable(money)) return null;
            const doc = funds.docs.get(source) ?? funds.docs.get(place);
            if (doc) return doc.currency === money.fact.currency && reaches[money.fact.kind]?.includes(doc.kind) && roomOf(money.fact, doc) > 0n && aimsOf(money).includes('docs') ? { text: `用 ${money.fact.fact} 核${docWords[doc.kind]} ${doc.title}`, run: () => apply({ money: money.key, doc: doc.key }) } : null;
            const party = place.startsWith('party|') ? place.slice('party|'.length) : '';
            const account = party && party !== money.party && aimsOf(money).includes('account') ? accountsFor({ ...money, party }, funds.accounts).find((each) => each.party === party) : undefined;
            return account ? { text: `先记到${funds.nameOf(party)}账上`, run: () => apply({ money: money.key, account: account.account }) } : null;
          },
        }
      : undefined,
  };

  // ── 右栏 ──
  const done = (key: string, title: string, said?: string, warn?: string) => {
    stage.settle();
    addToast(warn ? { type: 'warning', title, message: said ? `${said}。${warn}` : warn, duration: 6000 } : { type: 'success', title, message: said });
    if (stage.view === 'parties') stage.setCurrent(key);
    stage.setSelected(key);
  };
  const common = { onDirty: stage.onDirty, onClose: () => stage.leave(() => undefined), onDone: done };
  const waiting = <p className={'px-5 py-8 type-body ' + quiet}>正在读…</p>;
  const formSheet = (): ReactNode => {
    if (!form || !funds) return waiting;
    if (form.kind === 'fact')
      return (
        <FactForm
          {...common}
          from={form.from}
          book={funds}
          payers={payers}
          sources={[...new Set([...funds.money.values()].sort((a, b) => Date.parse(b.fact.occurredAt) - Date.parse(a.fact.occurredAt)).map((each) => each.fact.source))]}
          // 登完多半接着就核；不核的关掉就是，钱已经登好了。
          onNext={(key) => mayApply && apply({ money: key, doc: form.doc })}
        />
      );
    if (form.kind === 'apply') return form.from.money && !funds.money.has(form.from.money) && (finding || data.refreshing) ? waiting : <ApplyForm {...common} from={form.from} book={funds} may={may} />;
    const money = funds.money.get(form.money);
    if (!money) return finding || data.refreshing ? waiting : <p className={'px-5 py-8 type-body ' + quiet}>没有找到这笔钱，刷新以后再试。</p>;
    return form.kind === 'correct' ? <CorrectForm {...common} money={money} book={funds} payers={payers} /> : <ReverseForm {...common} money={money} application={form.application} />;
  };
  const viewSheet = (): ReactNode => {
    const { selected } = stage;
    if (!selected || !funds) return null;
    const onClose = () => stage.open(null);
    const money = funds.money.get(moneyKey(factOf(selected) ?? ''));
    if (money) {
      const undo = money.task === 'over' ? reverseOf(money) : null;
      const actions: SheetAction[] = [...(may.register ? [{ label: '更正', run: () => start({ kind: 'correct', money: money.key }) }] : []), ...(undo ? [{ label: '撤销核销', main: true, run: () => start(undo) }] : appliable(money) ? [{ label: '核销', main: true, run: () => apply({ money: money.key }) }] : [])];
      return <MoneySheet {...{ money, operators, actions, onClose }} book={funds} onOpen={stage.open} onReverse={may.reversal ? (application) => start({ kind: 'reverse', money: money.key, application }) : undefined} />;
    }
    if (factOf(selected)) return finding ? waiting : null;
    const doc = funds.docs.get(selected);
    if (doc) {
      const usable = usableFor(doc);
      const actions: SheetAction[] = [...(may.register ? [{ label: factFor(doc).kind === 'RECEIPT_CONFIRMED' ? '登一笔到账' : '登一笔付款', run: () => start({ kind: 'fact', from: factFor(doc), doc: doc.key }) }] : []), ...(usable.length && doc.left > 0n ? [{ label: '核销', main: true, run: () => apply({ doc: doc.key }) }] : [])];
      return <DocSheet {...{ doc, actions, onClose }} book={funds} onOpen={stage.open} onUse={mayApply ? (each) => apply({ money: each.key, doc: doc.key }) : undefined} />;
    }
    const party = funds.parties.find((each) => each.key === selected);
    return party ? <PartySheet {...{ party, onClose }} book={funds} actions={may.register ? [{ label: '登一笔到账', run: () => start({ kind: 'fact', from: { kind: 'RECEIPT_CONFIRMED', payer: party.party || undefined } }) }] : []} onOpen={stage.open} /> : null;
  };
  const side = form ? formSheet() : viewSheet();

  const count = (each: MoneyTask) => (funds ? taskCount(funds, each) : 0);
  const tasks = [
    { task: 'new', text: `${count('new')} 笔还没核完`, why: '还没说付的是哪张单，或者还剩一截没核' },
    { task: 'fit', text: `${count('fit')} 笔预存能抵对账单`, why: '客户先付的钱还记在账上，又有没结的对账单' },
    { task: 'over', text: `${count('over')} 笔要撤掉重核`, why: '更正以后核出去的比实际的多，或者核的那张对账单作废了' },
  ].filter((each) => count(each.task as MoneyTask) > 0);
  const picked = funds?.money.get(moneyKey(factOf(stage.selected) ?? ''))?.fact;
  return (
    <RuleStage<FundsView, FundsRow>
      stage={stage}
      moduleId="settlement-application"
      title="收付款核销"
      hint="实际收到、付出的每一笔钱，核到对账单、应付、赔付和追偿上"
      search={stage.view === 'list' ? { title: '流水号、付款人编号、哪个账户都能搜', placeholder: '流水号、付款人编号或账户' } : { title: '往来单位、流水号、单号、金额都能搜', placeholder: '往来单位、流水号、单号或金额' }}
      endpoint="GET /settlement-funds-applications"
      data={behind ? { ...data, ready: true, blocked: null, failed: null } : { ...data, ready: data.ready && !!funds }}
      tasks={tasks}
      ended={{ count: settledTotal, title: settledTotal > recentCount ? `把核完的也列出来，只列最近 ${recentCount} 笔；更早的到「列表」找` : '把核完的也列出来', word: '核完的' }}
      note={unread.length ? <span className="text-[color:var(--ds-status-warning-fg)]">{`没有读到${unread.join('、')}，这几种单先没列`}</span> : null}
      edits={[]}
      mayWrite={may.register || may.mapping || may.application || may.reversal}
      actions={
        may.register && funds ? (
          <Button size="sm" variant="default" className={primaryActionClass} onClick={() => start({ kind: 'fact', from: {} })}>
            登记收付款
          </Button>
        ) : null
      }
      tree={stage.view === 'parties' && !behind ? tree : null}
      body={stage.view === 'parties' && behind ? <p className={'px-6 py-8 type-body ' + quiet}>后台还没升级到这一版，暂时算不出还差多少。登过的收付款先到「列表」看。</p> : undefined}
      list={
        stage.view === 'list'
          ? (frame, aside) => (
              <BookRegister
                books={lists}
                title="收付款核销"
                moduleId="settlement-application"
                viewKey="settlement-application.list"
                nameOf={(reference) => funds?.nameOf(reference) ?? reference}
                domain="settlement"
                id="funds"
                onBook={() => undefined}
                search={stage.phrase}
                onSearch={stage.setPhrase}
                aside={aside}
                frame={frame}
                editOf={() => undefined}
                opened={funds ? { subject: stage.selected, open: (row: BookRow | null) => stage.open(row?.subject ?? null) } : undefined}
              />
            )
          : undefined
      }
      blank={<p className={'px-6 py-8 type-body ' + quiet}>{settledTotal ? '都核完了。' : '还没有收付款，也没有要收、要付的单。银行到账、付款以后在右上角登记。'}</p>}
      side={
        side ? (
          <div key={stage.form ? `form ${stage.form.key}` : stage.selected} className="flex min-h-0 flex-1 flex-col">
            {side}
          </div>
        ) : null
      }
      sideLabel={form ? '登记' : '详情'}
      json={() => <FundsJsonPanel held={[...(funds?.money.values() ?? [])].map((each) => each.fact)} picked={picked} may={may} onDirty={stage.onDirty} onClose={() => stage.leave(() => (stage.setJson(false), data.refresh()))} />}
      keys={[
        ['核销', '把钱拖到单上'],
        ['核销、更正、撤销', '右键'],
      ]}
    />
  );
}
