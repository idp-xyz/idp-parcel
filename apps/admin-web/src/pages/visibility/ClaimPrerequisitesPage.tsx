import '../party/supplier-workspace.css';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import { useMemo, useRef, type ReactNode } from 'react';
import { ClipboardCheck, Eye, FileText, List, Tags, UserRoundCheck, UsersRound } from 'lucide-react';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useTabViewState } from '../../templates/workspace-view-state';
import { BookRegister } from '../customs/BookRegister';
import { claimKindWord, standardClaimKinds } from '../party/claim-deadline-terms';
import type { SupplyMenuEntry } from '../party/SupplyMenu';
import type { WorkspaceView } from '../party/WorkspaceFrame';
import { useMayWriteRegistry } from '../use-operator-grants';
import { registerVisibilityCatalogue } from './catalogue-api';
import { visibilityAnswersDomain } from './claim-api';
import { claimRows, clientKey, contractKey, contractsOf, peopleOf, revisable, sameList, scopesOf, toggled, unscoped, usualScope, type ClaimRow, type ContractEntry } from './claim-rules';
import { claimTermNames } from './claim-terms';
import { ContractSheet, PeopleSheet } from './ClaimSheets';
import { ClaimTermsPanel } from './ClaimTermsPanel';
import { customersOf } from './disclosure-rules';
import { mergeList, nextVersion, runRules, type RuleProgress, type RuleStep } from './rule-draft';
import { claimLists } from './rule-lists';
import { RuleForm } from './RuleForm';
import { ClaimJsonPanel } from './RuleJsonPanel';
import { CellButton, RuleStage, useStage, type StageTree } from './RuleStage';
import { useClaimTerms } from './use-claim-terms';
import { readRules } from './read-rules';
import { useClaimBooks } from './use-rule-books';
import { useRuleEdits } from './use-rule-edits';

type ClaimView = 'scopes' | 'terms' | 'list';
const views: readonly WorkspaceView<ClaimView>[] = [
  { id: 'scopes', label: '按客户', icon: UsersRound, title: '每份合同能索赔哪几种，每家客户谁能替他提' },
  { id: 'terms', label: '类型与材料', icon: Tags, title: '索赔类型、索赔材料叫什么，自己的往里加' },
  { id: 'list', label: '列表', icon: List, title: '登过的每一条，一册一册翻' },
];
const quiet = 'text-idpxyz-breadcrumb';
/** 合同编号常有二十几个字母，窄了就认不出是哪一份。 */
const nameWidth = 290;
const warn = 'text-[color:var(--ds-status-warning-fg)]';
type Names = readonly string[];
const stale = '刚有人改过这一份。你的改动已经接到新的上面，看一遍再登';
const refused = { REPLACED_VERSION_STALE: stale, VERSION_NOT_OVERWRITABLE: stale };
const peopleText = (people: Names | undefined) => (!people ? '没登名单' : people.join('、') || '谁来提都不受理');

/** 索赔范围与申请人：每份客户合同能索赔哪几种，每家客户谁能替他提。点一格就改，改完一起登。 */
export function ClaimPrerequisitesPage() {
  const { addToast } = useToast();
  const mayWrite = useMayWriteRegistry();
  const { data, now, books, accounts, contracts } = useClaimBooks();
  const { terms, retry: rereadTerms } = useClaimTerms();
  const stage = useStage<ClaimView>('claim-rules', views);
  const { view, start } = stage;
  const [listId, setListId] = useTabViewState<'CLAIM_ELIGIBILITY' | 'CLAIM_AUTHORIZATION'>('claim-rules.register.book', 'CLAIM_ELIGIBILITY');
  const progress = useRef<RuleProgress>(new Map());

  const entries = useMemo(() => contractsOf(contracts, books?.scopes ?? [], now), [contracts, books, now]);
  const scopesHeld = useMemo(() => scopesOf(books?.scopes ?? [], entries), [books, entries]);
  const peopleHeld = useMemo(() => peopleOf(books?.people ?? []), [books]);
  const scoping = useRuleEdits<Names>('claim-rules.scope.edits', books && { held: scopesHeld }, sameList, mergeList);
  const peopling = useRuleEdits<Names>('claim-rules.people.edits', books && { held: peopleHeld }, sameList, mergeList);
  const { held: scopes, now: scopesNow, edits: scopeEdits, changes: scopeChanges } = scoping;
  const { held: people, now: peopleNow, edits: peopleEdits, changes: peopleChanges } = peopling;
  const customers = useMemo(() => customersOf(accounts, contracts, [...people.keys(), ...entries.flatMap((entry) => (entry.account ? [entry.account] : []))], now), [accounts, contracts, people, entries, now]);
  const usual = useMemo(() => usualScope(scopes), [scopes]);
  const kindNames = useMemo(() => claimTermNames(terms), [terms]);
  const kindOf = (kind: string) => claimKindWord(kind, kindNames);
  const kinds = useMemo(() => [...new Set([...standardClaimKinds, ...terms.filter((term) => term.kind === 'CLAIM_KIND').map((term) => term.ref), ...[...scopesNow.values()].flat()])], [terms, scopesNow]);
  const nameOf = (account: string) => customers.find((c) => c.account === account)?.title ?? account;
  const scopeAt = (contract: string) => books?.scopes.find((record) => record.contract === contract);
  const peopleAt = (account: string) => books?.people.find((record) => record.customer === account);
  /** 登记口认合同加客户账户；没写客户的合同登不上，旧后端登过的改不了。 */
  const scopeOpen = (entry: ContractEntry) => mayWrite && !!entry.account && revisable(scopeAt(entry.contract));
  const peopleOpen = (account: string) => mayWrite && !!account && revisable(peopleAt(account));
  const scopeText = (contract: string) => scopesNow.get(contract)?.map(kindOf).join('、') ?? '没定';

  // ── 改 ──
  const setScopes = (changes: readonly (readonly [string, Names | null])[]) => scoping.put(changes);
  const setPeople = (account: string, next: Names) => peopling.put([[account, next]]);
  const toggle = (contract: string, kind: string) => {
    const next = toggled(scopesNow.get(contract), kind);
    if (next.length) return setScopes([[contract, next]]);
    if (!scopes.has(contract)) return setScopes([[contract, null]]);
    addToast({ type: 'info', title: '至少留一种', message: '登过的合同不能一种都不留。' });
  };
  const liveOf = (account: string) => entries.filter((entry) => entry.account === account && !entry.over && scopeOpen(entry));

  // ── 左边 ──
  const editedContracts = useMemo<ReadonlySet<string>>(() => new Set(scopeEdits.keys()), [scopeEdits]);
  const rows = useMemo(
    () => (books && view === 'scopes' ? claimRows(customers, entries, scopes, editedContracts, { customer: (account) => peopleText(peopleNow.get(account)), contract: (entry) => scopeText(entry.contract) }, { phrase: stage.phrase, task: stage.task === 'scope', ended: stage.ended }, stage.turned) : []),
    [books, view, customers, entries, scopes, editedContracts, peopleNow, scopesNow, kindNames, stage.phrase, stage.task, stage.ended, stage.turned],
  );
  const shownKinds = (width: number) => {
    const fit = Math.max(1, Math.floor((width - 32 - nameWidth - 72) / 104));
    return kinds.length <= fit ? kinds : kinds.slice(0, Math.max(1, fit - 1));
  };
  const cell = (entry: ContractEntry, kind: string) => {
    const covered = scopesNow.get(entry.contract);
    const before = scopes.get(entry.contract);
    const open = scopeOpen(entry);
    if (kind === 'more') {
      const rest = covered?.filter((each) => !shown.current.includes(each)) ?? [];
      const hidden = kinds.filter((each) => !shown.current.includes(each));
      return (
        <CellButton
          label={`${entry.contract}，其他`}
          text={rest.length ? rest.map(kindOf).join('、') : '—'}
          tone={rest.length ? '' : quiet}
          edited={!sameList(rest, before?.filter((each) => !shown.current.includes(each)) ?? [])}
          title={rest.map(kindOf).join('、')}
          onClick={open ? (at) => stage.menuAt(at, '其他索赔类型', hidden.map((each): SupplyMenuEntry => ({ icon: ClipboardCheck, label: covered?.includes(each) ? `去掉「${kindOf(each)}」` : kindOf(each), run: () => toggle(entry.contract, each) }))) : undefined}
        />
      );
    }
    const has = covered?.includes(kind) ?? false;
    return (
      <CellButton
        label={`${entry.contract}，${kindOf(kind)}`}
        text={!covered ? '没定' : has ? '可索赔' : '不受理'}
        tone={has ? '' : quiet}
        edited={has !== (before?.includes(kind) ?? false) || (!!covered && !before)}
        title={!entry.account ? '合同没写是哪家客户的，先到「客户与合同」补上' : open ? (has ? '点一下，改成不受理' : '点一下，改成可索赔') : undefined}
        onClick={open ? () => (stage.setCurrent(contractKey(entry.contract)), toggle(entry.contract, kind)) : undefined}
      />
    );
  };
  /** 宽度够摆哪几种；「其他」那一格照它算。 */
  const shown = useRef<readonly string[]>([]);
  const tree: StageTree<ClaimRow> | null =
    view !== 'scopes'
      ? null
      : {
          label: '各客户能索赔什么',
          heading: '客户与合同',
          rows,
          columns: (width) => {
            shown.current = shownKinds(width);
            const count = shown.current.length + (shown.current.length < kinds.length ? 1 : 0);
            const each = Math.max(92, Math.min(150, Math.floor((width - 32 - nameWidth - 72) / count) - 12));
            return [...shown.current.map((kind) => ({ key: kind, header: kindOf(kind), width: each })), ...(shown.current.length < kinds.length ? [{ key: 'more', header: '其他', width: each }] : [])];
          },
          nameWidth,
          endWidth: 72,
          look: (row) => {
            if (row.kind === 'customer') {
              const { account, name, gone } = row.customer;
              const list = peopleNow.get(account);
              const edited = peopleEdits.has(account);
              return {
                kind: 'group',
                selectable: !!account,
                spaced: true,
                folds: row.open !== undefined,
                name: (
                  <span className={'block min-w-0' + (gone ? ' opacity-70' : '')}>
                    <b className="block truncate font-semibold text-idpxyz-textBright">{name}</b>
                    {account && account !== name ? <span className={'block truncate type-caption leading-4 ' + quiet}>{account}</span> : null}
                  </span>
                ),
                words: account ? (
                  <span className="block truncate type-body text-idpxyz-text">
                    <span className={quiet}>{gone ? gone + '；' : ''}谁能替他提：</span>
                    <span className={edited ? 'font-semibold text-[color:var(--ds-status-info-fg)]' : list ? '' : quiet}>{list ? peopleText(list) : '没登名单，来了由人核实'}</span>
                    {row.contracts ? null : <span className={quiet}>；没有{stage.ended ? '' : '在用的'}合同</span>}
                  </span>
                ) : null,
                next: null,
              };
            }
            const { entry } = row;
            return {
              kind: 'agreement',
              selectable: true,
              name: (
                <span className={'block min-w-0' + (entry.over ? ' opacity-70' : '')}>
                  <span className="flex min-w-0 items-center gap-2">
                    <FileText aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
                    <span className="block truncate text-idpxyz-textBright">{entry.contract}</span>
                  </span>
                  {row.wanting || entry.over || entry.early ? <span className={'block truncate pl-[22px] type-caption leading-4 ' + (row.wanting ? warn : quiet)}>{row.wanting ? '在用，还没定能索赔什么' : entry.over ? '合同已结束' : '合同还没到日子'}</span> : null}
                </span>
              ),
              cell: (kind) => cell(entry, kind),
              next: mayWrite && row.wanting ? { label: '去定', title: '定这份合同能索赔什么', run: () => (stage.setCurrent(row.key), stage.open(row.key)) } : null,
            };
          },
          menuOf: (row) => {
            const open: SupplyMenuEntry = { icon: Eye, label: '打开', hint: 'Enter', run: () => stage.open(row.key) };
            if (row.kind === 'customer') {
              const loose = liveOf(row.customer.account).filter((entry) => !scopesNow.has(entry.contract));
              return [
                ...(row.customer.account ? [{ ...open, icon: UserRoundCheck, label: '谁能替他提' }] : []),
                ...(loose.length && usual.length ? [{ icon: ClipboardCheck, label: `没定的 ${loose.length} 份合同都照常用的`, hint: usual.map(kindOf).join('、'), run: () => setScopes(loose.map((entry) => [entry.contract, usual])) }] : []),
              ];
            }
            const { entry } = row;
            if (!scopeOpen(entry)) return [open];
            const covered = scopesNow.get(entry.contract);
            return [
              open,
              'separator',
              ...(!covered && usual.length ? [{ icon: ClipboardCheck, label: '照常用的', hint: usual.map(kindOf).join('、'), run: () => setScopes([[entry.contract, usual]]) }] : []),
              ...kinds.map((kind): SupplyMenuEntry => ({ icon: ClipboardCheck, label: covered?.includes(kind) ? `「${kindOf(kind)}」不受理` : `「${kindOf(kind)}」可索赔`, run: () => toggle(entry.contract, kind) })),
            ];
          },
          drag: mayWrite
            ? {
                hint: '放到另一份合同上，那一份就照它的来；放到客户上，他在用的几份都照它',
                lift: (row) => (row.kind === 'contract' && scopesNow.has(row.entry.contract) ? row.entry.contract : null),
                placeOf: (key) => key,
                judge: (source, target) => {
                  const from = source.slice(contractKey('').length);
                  const like = scopesNow.get(from);
                  if (!like) return null;
                  const row = rows.find((each) => each.key === target);
                  if (!row) return null;
                  const all = (row.kind === 'contract' ? (scopeOpen(row.entry) ? [row.entry] : []) : liveOf(row.customer.account)).filter((entry) => entry.contract !== from);
                  if (!all.length) return null;
                  return { text: row.kind === 'contract' ? `「${row.entry.contract}」照「${from}」的来` : `「${row.customer.title}」的 ${all.length} 份合同照「${from}」的来`, run: () => (setScopes(all.map((entry) => [entry.contract, like])), stage.setCurrent(target)) };
                },
              }
            : undefined,
        };

  // ── 登 ──
  const count = scopeChanges.length + peopleChanges.length;
  const steps = (approvedBy: string): RuleStep[] => [
    ...scopeChanges.map(({ key: contract, after = [] }): RuleStep => {
      const record = scopeAt(contract);
      const version = nextVersion(record?.version, [...(record ? [record.version] : []), ...(record?.earlier ?? []).map((each) => each.version)]);
      const customer = entries.find((entry) => entry.contract === contract)?.account ?? record?.customer ?? '';
      return {
        what: `合同 ${contract} 能索赔什么`,
        key: `scope ${contract} ${version} ${[...after].sort().join(' ')}`,
        refused,
        post: () => registerVisibilityCatalogue('CLAIM_ELIGIBILITY', { version, approvedBy, contract, customer, coveredKinds: after, ...(record ? { replaces: record.version } : {}) }),
        landed: async () => {
          const read = await readRules('CLAIM_ELIGIBILITY');
          if (read.kind !== 'outcome') return null;
          const there = read.body.find((each) => each.contract === contract);
          return !!there && there.version === version && there.approvedBy === approvedBy && sameList(there.coveredKinds, after);
        },
      };
    }),
    ...peopleChanges.map(({ key: customer, after = [] }): RuleStep => {
      const record = peopleAt(customer);
      const version = nextVersion(record?.version, [...(record ? [record.version] : []), ...(record?.earlier ?? []).map((each) => each.version)]);
      return {
        what: `谁能替${nameOf(customer)}提索赔`,
        key: `people ${customer} ${version} ${[...after].sort().join(' ')}`,
        refused,
        post: () => registerVisibilityCatalogue('CLAIM_AUTHORIZATION', { version, approvedBy, customer, applicants: after, ...(record ? { replaces: record.version } : {}) }),
        landed: async () => {
          const read = await readRules('CLAIM_AUTHORIZATION');
          if (read.kind !== 'outcome') return null;
          const there = read.body.find((each) => each.customer === customer);
          return !!there && there.version === version && there.approvedBy === approvedBy && sameList(there.applicants, after);
        },
      };
    }),
  ];
  const form = (): ReactNode => (
    <RuleForm
      title="登记索赔范围与申请人"
      intro="登上马上算；已经审过的索赔不受影响"
      lines={[
        ...scopeChanges.map((change) => ({
          key: `scope ${change.key}`,
          label: `${change.key}（${nameOf(entries.find((entry) => entry.contract === change.key)?.account ?? '')}）能索赔什么`,
          before: change.before ? change.before.map(kindOf).join('、') : '没定',
          after: (change.after ?? []).map(kindOf).join('、'),
          clash: scoping.clashes.has(change.key),
          drop: () => scoping.drop([change.key]),
        })),
        ...peopleChanges.map((change) => ({ key: `people ${change.key}`, label: `谁能替${nameOf(change.key)}提索赔`, before: peopleText(change.before), after: peopleText(change.after), clash: peopling.clashes.has(change.key), drop: () => peopling.drop([change.key]) })),
      ]}
      go={({ approvedBy, going }) => scoping.sending(() => peopling.sending(async () => ({ issue: await runRules(steps(approvedBy), progress.current, going) })))}
      onDirty={stage.onDirty}
      onClose={() => stage.leave(() => undefined)}
      onDone={() => {
        stage.settle();
        addToast({ type: 'success', title: '索赔范围与申请人登好了' });
        data.refresh();
      }}
    />
  );

  // ── 右栏 ──
  const close = () => stage.open(null);
  const sheet = (): ReactNode => {
    const { selected } = stage;
    if (!books || !selected || view !== 'scopes') return null;
    if (selected.startsWith(clientKey(''))) {
      const customer = customers.find((each) => clientKey(each.account) === selected);
      if (!customer) return null;
      const { account } = customer;
      return <PeopleSheet customer={customer} people={peopleNow.get(account)} before={peopleEdits.has(account) ? peopleText(people.get(account)) : null} record={peopleAt(account)} onChange={peopleOpen(account) ? (next) => setPeople(account, next) : null} actions={[]} onClose={close} />;
    }
    const entry = entries.find((each) => contractKey(each.contract) === selected);
    if (!entry) return null;
    return (
      <ContractSheet
        entry={entry}
        customer={entry.account ? nameOf(entry.account) : '合同没写是哪家客户的'}
        kinds={kinds}
        covered={scopesNow.get(entry.contract)}
        before={scopeEdits.has(entry.contract) ? (scopes.get(entry.contract)?.map(kindOf).join('、') ?? '没定') : null}
        record={scopeAt(entry.contract)}
        usual={usual}
        others={entries.filter((each) => each.contract !== entry.contract && scopesNow.has(each.contract)).map((each) => ({ value: each.contract, label: `${each.contract}（${scopeText(each.contract)}）` }))}
        nameOf={kindOf}
        onToggle={scopeOpen(entry) ? (kind) => toggle(entry.contract, kind) : null}
        onSet={(from) => {
          const next = typeof from === 'string' ? scopesNow.get(from) : from;
          if (next) setScopes([[entry.contract, next]]);
        }}
        actions={[]}
        onClose={close}
      />
    );
  };
  const inner = stage.form ? form() : sheet();
  const side = inner ? (
    <div key={stage.form ? `form ${stage.form.key}` : stage.selected} className="flex min-h-0 flex-1 flex-col">
      {inner}
    </div>
  ) : null;

  // ── 摆出来 ──
  const wanting = unscoped(entries, scopes).length;
  return (
    <RuleStage<ClaimView, ClaimRow>
      stage={stage}
      moduleId="claim-prerequisites"
      title="索赔范围与申请人"
      hint="每份客户合同能索赔哪几种，每家客户谁能替他提"
      search={view === 'terms' ? null : { title: view === 'list' ? '在这本册里找' : '客户、合同、索赔类型、名单上的人都能搜', placeholder: view === 'list' ? claimLists[listId].keyword : '客户、合同或人' }}
      data={{ ...data, ready: data.ready && !!books, refresh: () => (data.refresh(), rereadTerms()) }}
      tasks={wanting ? [{ task: 'scope', text: `${wanting} 份合同还没定能索赔什么`, why: '合同在用，客户来索赔时登不了，也审不了' }] : []}
      ended={{ count: entries.filter((entry) => entry.over && !editedContracts.has(entry.contract)).length + customers.filter((c) => c.gone && !entries.some((entry) => entry.account === c.account)).length, title: '已结束的合同和不再往来的客户' }}
      note={books && (contracts === null || accounts === null) ? <span className={warn}>{contracts === null ? '没有读到客户合同，只列得出登过的' : '没有读到客户账户，客户先写账户编号'}</span> : null}
      edits={count ? [{ id: 'claim', count, busy: scoping.busy || peopling.busy, onRegister: () => start('claim'), onDrop: () => (scoping.drop(), peopling.drop()) }] : []}
      mayWrite={mayWrite}
      tree={tree}
      blank={<p className={'px-6 py-8 type-body ' + quiet}>{contracts === null ? '没有读到客户合同，也还没定过哪份合同。' : '还没有客户账户和合同。先到「客户与合同」开账户、签合同。'}</p>}
      body={view === 'terms' ? <ClaimTermsPanel /> : undefined}
      list={(frame, aside) => (
        <BookRegister key={listId} books={claimLists} domain={visibilityAnswersDomain} title="索赔范围与申请人" moduleId="claim-prerequisites" viewKey="claim-rules" id={listId} onBook={setListId} search={stage.phrase} onSearch={stage.setPhrase} nameOf={(reference) => (customers.some((c) => c.account === reference) ? nameOf(reference) : kindOf(reference))} aside={aside} frame={frame} editOf={() => undefined} />
      )}
      side={side}
      sideLabel={stage.form ? '登记' : '详情'}
      json={() => <ClaimJsonPanel back="返回索赔范围与申请人" moduleId="claim-prerequisites" onDirty={stage.onDirty} onClose={() => stage.leave(() => (stage.setJson(false), data.refresh()))} />}
      keys={[['改一格', '点一下'], ['照另一份合同的来', '把那一份拖过来'], ['照常用的来', '右键']]}
    />
  );
}
