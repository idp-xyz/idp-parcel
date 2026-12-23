// 单位详情「概要」「联系人」里的几块：走到哪一步、和我们哪家合作、代送授权、联系人就地改；外加我方公司右栏里的「要办的事」。
// 工作台的右栏与单位详情那张标签共用这一份：外面有工作台时动作交给它（useOuter），没有时用那一页自己的入口。
import './supplier-workspace.css';
import './party-workspace.css';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, FileCheck2, FileSignature, FileText, Handshake, IdCard, KeyRound, MoreHorizontal, Pencil, Plus, Truck, UserPlus, WalletCards, Waypoints, type LucideIcon } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { StatusPill } from '../../components/StatusPill';
import { primaryActionClass } from '../../components/primary-action';
import { RegistrationAnswerNote } from '../../components/registration';
import { moduleInfoById } from '../../navigation';
import { currentDisplayTimeZone, formatInstant, wallTimeOf } from '../moment';
import { businessPartyProfileOutcomeLabels, type BusinessPartyProfileRevisionListResponseBody, type BusinessPartyProfileRevisionRecord, type BusinessPartyRecord, type LegalEntityContactRecord, type PartyRelationshipRecord } from './api';
import type { ProfileEditSectionId } from './business-party-edit-origin';
import type { PanelRelatedTarget } from './business-party-panel-content';
import {
  businessPartyProfileComparisonOf,
  businessPartyProfileDraftBasedOn,
  businessPartyProfileLocalProblems,
  businessPartyProfilePayloadOf,
  businessPartyProfileUpdateBasisOf,
  suggestedBusinessPartyProfileRevision,
  firstBusinessPartyProfileBasis,
  waitingBusinessPartyProfile,
  type BusinessPartyProfileDraft,
} from './business-party-profile';
import { effectiveProfileOf } from './BusinessPartyProfileSection';
import { PanelCard, panelLinkClass } from './BusinessPartyPanelParts';
import type { ContactDraft } from './legal-entity-profile';
import { LegalEntityProfileFields } from './LegalEntityProfileFields';
import { useRegistrationForm } from './party-registration-fields';
import { problemNote } from './presentation';
import { useMayWriteRegistry } from '../use-operator-grants';
import type { AnswerQuery } from '../../query/answers';
import { Logo, outline, under } from './party-workspace-parts';
import {
  buysFromUs,
  companyOf,
  linkPill,
  linksOf,
  liveOf,
  missingOf,
  openAccountsOf,
  relationsOf,
  roleName,
  rolesOf,
  sellsToUs,
  spanText,
  stagePills,
  stepsOf,
  unitOf,
  waits,
  type Book,
  type Company,
  type Link,
  type Purpose,
  type Relation,
  type StepKey,
  type Task,
  type Unit,
} from './party-network';
import { useBook, useOuter } from './party-workspace-context';
import { goElsewhere, isAway, nextLabels, seeAgreements } from './party-next-steps';

const icons: Record<StepKey, LucideIcon> = { profile: IdCard, cooperation: Handshake, account: WalletCards, contract: FileSignature, basis: FileCheck2, agreement: FileText, authorised: KeyRound };
interface PanelHands {
  row: BusinessPartyRecord;
  onUpdateProfile: (section?: ProfileEditSectionId) => void;
  onRegisterRelationship: () => void;
  onConfirmRelationship?: (record: PartyRelationshipRecord) => void;
  onOpenRelated: (target: PanelRelatedTarget) => void;
  takesRevisions: boolean;
}

// ── 走到哪一步 ──────────────────────────────────────────────

export function StepsCard(props: PanelHands) {
  const book = useBook();
  return book ? <Steps {...props} book={book} /> : null;
}
function Steps({ book, row, onUpdateProfile, onRegisterRelationship, onConfirmRelationship, onOpenRelated, takesRevisions }: PanelHands & { book: Book }) {
  const outer = useOuter();
  const mayWrite = useMayWriteRegistry();
  const unit = unitOf(book, row.partyId);
  const steps = unit ? stepsOf(book, unit) : [];
  if (!unit || !steps.length) return null;
  const roles = rolesOf(book, unit.id);
  const [buys, sells] = [buysFromUs(roles), sellsToUs(roles)];
  const missing = missingOf(steps);
  const left = steps.filter((s) => s.state === 'missing' || s.state === 'later').length;
  const act = (task: Task) => {
    if (outer) return outer.next(unit.id, task, outer.focus);
    if (isAway(task)) return goElsewhere(book, unit.id, task);
    if (task === 'account') return onOpenRelated({ section: 'accounts', openAccountForm: true });
    const waiting = task === 'confirm' ? liveOf(book, unit.id).find((r) => waits(book, r)) : undefined;
    if (waiting) onConfirmRelationship?.(waiting.record);
    else onRegisterRelationship();
  };
  const issues = row.directory?.issues ?? [];
  const lacking: ProfileEditSectionId = issues.includes('EXPIRED') || issues.includes('SOON') ? 'invoicing' : row.contactCount ? 'names-addresses' : 'contacts';
  return (
    <div className="mb-3">
      <PanelCard icon={Waypoints} title={buys && !sells ? '从建档到接单' : sells && !buys ? '从建档到采购' : '走到哪一步'} extra={left ? `还差 ${left} 步` : steps.some((s) => s.state === 'unread') ? '有几步暂时读不到' : buys ? '开户办齐了' : '都办齐了'}>
        <div className="bp-chain-box">
          <ol className="sw-chain bp-chain">
            {steps.map((s) => {
              const Icon = icons[s.key];
              const first = s === missing[0];
              return (
                <li key={s.key} data-state={s.state}>
                  <span className="sw-chain-mark" aria-hidden>
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 pt-0.5">
                    <div className={'type-value font-medium ' + (s.state === 'later' ? 'text-idpxyz-breadcrumb' : 'text-idpxyz-textBright')}>
                      {s.label}
                      <span className="sr-only">{{ ready: '（已办）', missing: '（还差）', later: '（还没轮到）', unread: '（读不到）' }[s.state]}</span>
                    </div>
                    <div className="type-body leading-5 text-idpxyz-breadcrumb">
                      {s.text}
                      {s.warn ? <span className="ml-1.5 text-[color:var(--ds-status-warning-fg)]">{s.warn}</span> : null}
                    </div>
                  </div>
                  {!mayWrite && s.key !== 'agreement' ? null : s.state === 'missing' && s.task && nextLabels[s.task] && mayWrite ? (
                    <Button size="sm" variant={first ? 'default' : 'outline'} className={first ? primaryActionClass + ' type-body' : outline} onClick={() => act(s.task!)}>
                      {nextLabels[s.task]}
                    </Button>
                  ) : s.key === 'agreement' && s.state === 'ready' ? (
                    <Button size="sm" variant="outline" className={outline} onClick={() => seeAgreements(unit.id)}>
                      去看协议
                    </Button>
                  ) : s.warn && takesRevisions && !unit.ours ? (
                    <Button size="sm" variant="outline" className={outline} onClick={() => onUpdateProfile(lacking)}>
                      去更新
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </div>
      </PanelCard>
    </div>
  );
}

// ── 和我们哪家合作、代送授权 ────────────────────────────────

/** 我方公司自己的那一家照旧用调用方给的那张卡（`children`）：它和别家的关系在它自己的右栏里看。 */
export function CooperationCards({ children, ...props }: PanelHands & { pinned: boolean; children: ReactNode }) {
  const book = useBook();
  if (props.pinned) return <>{children}</>;
  return book ? <Cooperation {...props} book={book} /> : null;
}
const manyCompanies = 5;
function Cooperation({ book, row, onRegisterRelationship, onOpenRelated }: PanelHands & { book: Book }) {
  const outer = useOuter();
  const mayWrite = useMayWriteRegistry();
  const [ended, setEnded] = useState(false);
  const [every, setEvery] = useState(false);
  const unit = unitOf(book, row.partyId);
  if (!unit) return null;
  const all = relationsOf(book, unit.id);
  const over = all.filter((r) => r.stage === 'ENDED').length;
  const legacy = linksOf(book, unit.id).filter((l) => l.kind === 'legacy');
  const own = book.companies.filter((c) => all.some((r) => r.companyId === c.id));
  const others = unit.status === 'DEACTIVATED' ? [] : book.companies.filter((c) => !own.includes(c) && !c.closed);
  // 公司多的租户，没合作过的先收成一行。
  const listed = every || book.companies.length <= manyCompanies ? [...own, ...others] : own;
  const open = (id: string) => (outer ? outer.openRelation(id) : onOpenRelated({ section: 'relationships', relationshipId: id }));
  const may = mayWrite && unit.status !== 'DEACTIVATED';
  const start = (c: Company) => (outer ? outer.cooperate({ unitId: unit.id, companyId: c.id, role: rolesOf(book, unit.id).find((r) => !r.startsWith('~')) }) : onRegisterRelationship());
  return (
    <div className="bp-cooperation space-y-3">
      <PanelCard
        flush
        icon={Handshake}
        title="和我们哪家合作"
        action={
          all.length ? (
            <button type="button" className={panelLinkClass} title="关系图，以及每一段的起止、范围和来源单据" onClick={() => onOpenRelated({ section: 'relationships' })}>
              关系图与全部记录
            </button>
          ) : undefined
        }
      >
        <div className="px-3.5">
          {listed.length || legacy.length ? null : <p className="py-2.5 type-body leading-5 text-idpxyz-breadcrumb">没有登记过合作</p>}
          {listed.map((c) => {
            const mine = all.filter((r) => r.companyId === c.id && (ended || r.stage !== 'ENDED'));
            return (
              <div key={c.id} className="bp-with" data-focus={outer?.focus === c.id || undefined}>
                <Logo of={c} />
                <div className="min-w-0 flex-1">
                  <div className="flex min-h-7 items-center gap-2">
                    {outer ? (
                      <button type="button" className="min-w-0 truncate type-value leading-5 text-idpxyz-textBright hover:text-idpxyz-accent" title={c.name} onClick={() => outer.pickCompany(c.id)}>
                        {c.short}
                      </button>
                    ) : (
                      <span className="min-w-0 truncate type-value leading-5 text-idpxyz-textBright" title={c.name}>
                        {c.short}
                      </span>
                    )}
                    {mine.length ? null : <span className="type-body text-idpxyz-breadcrumb">{all.some((r) => r.companyId === c.id) ? '合作已结束' : '还没有合作'}</span>}
                    {may && !c.closed ? (
                      <button type="button" className={panelLinkClass + ' ml-auto'} onClick={() => (mine.length && outer ? outer.cooperate({ unitId: unit.id, companyId: c.id, role: '' }) : start(c))}>
                        {mine.length ? '再加一个角色' : '建立合作'}
                      </button>
                    ) : null}
                  </div>
                  {mine.map((r) => (
                    <Line key={r.id} record={r} onOpen={() => open(r.id)} onMenu={outer && mayWrite ? (x, y) => outer.relationMenu(r.id, x, y) : undefined} />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        {others.length && listed.length < own.length + others.length ? (
          <button type="button" className={panelLinkClass + ' block px-3.5 py-2'} onClick={() => setEvery(true)}>
            还没合作的 {others.length} 家公司
          </button>
        ) : null}
        {over ? (
          <button type="button" className={panelLinkClass + ' block border-t border-idpxyz-border px-3.5 py-2'} aria-pressed={ended} onClick={() => setEnded(!ended)}>
            {ended ? '收起' : '看看'}已结束的 {over} 段
          </button>
        ) : null}
        {legacy.length ? (
          <div className="border-t border-idpxyz-border px-3.5 py-2">
            <p className="type-body text-idpxyz-breadcrumb">历史外部关系，只能查看和终止</p>
            {legacy.map((l) => {
              const other = unitOf(book, l.holderId === unit.id ? l.otherId : l.holderId);
              return <Row key={l.id} first={`${l.holderId === unit.id ? '是 ' + other?.short + ' 的' : other?.short + ' 是它的'}${roleName(l.record.role)}`} second={spanText(l.record, l.stage)} pill={linkPill(l)} onOpen={() => open(l.id)} />;
            })}
          </div>
        ) : null}
      </PanelCard>
      <Deliveries book={book} unit={unit} mayWrite={may} open={open} />
    </div>
  );
}
function Row({ first, second, pill, mark, onOpen, onMenu }: { first: ReactNode; second: string; pill?: { label: string; tone: 'good' | 'warn' | 'info' | 'muted' }; mark?: ReactNode; onOpen: () => void; onMenu?: (x: number, y: number) => void }) {
  return (
    <div className="bp-relation-line">
      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" title="看这一段的完整记录" onClick={onOpen}>
        {mark}
        <span className="min-w-0 flex-1">
          <span className="block type-body leading-5 text-idpxyz-text">{first}</span>
          <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{second}</span>
        </span>
        {pill ? <StatusPill label={pill.label} tone={pill.tone} /> : null}
        {onMenu ? null : <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-idpxyz-breadcrumb" />}
      </button>
      {onMenu ? (
        <button type="button" className="sw-icon -mr-1.5" aria-haspopup="menu" aria-label="确认、修改或结束这一段" title="确认、修改或结束这一段" onClick={(e) => onMenu(...under(e.currentTarget))}>
          <MoreHorizontal aria-hidden className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}
const Line = ({ record: r, onOpen, onMenu }: { record: Relation; onOpen: () => void; onMenu?: (x: number, y: number) => void }) => (
  <Row first={`${roleName(r.role)} · ${r.record.scope}`} second={spanText(r.record, r.stage)} pill={r.stage === 'EFFECTIVE' ? undefined : stagePills[r.stage]} onOpen={onOpen} onMenu={onMenu} />
);

function Deliveries({ book, unit, mayWrite, open }: { book: Book; unit: Unit; mayWrite: boolean; open: (id: string) => void }) {
  const outer = useOuter();
  const box = useRef<HTMLDivElement>(null);
  const ask = outer?.ask;
  useEffect(() => {
    if (ask?.part === 'delivery') window.requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'center' }));
  }, [ask]);
  const account = openAccountsOf(book, unit.id)[0];
  const links = linksOf(book, unit.id).filter((l) => l.kind === 'delivery');
  const buys = buysFromUs(rolesOf(book, unit.id));
  if (!links.length && (!buys || unit.status === 'DEACTIVATED')) return null;
  const words = (l: Link) => {
    const other = unitOf(book, l.holderId === unit.id ? l.otherId : l.holderId);
    return { other, first: l.holderId === unit.id ? `替 ${other?.short} 送货` : `${other?.short} 替它送货`, second: [l.accountId, l.node ? '只送 ' + l.node : '不限网点', spanText(l.record, l.stage)].filter(Boolean).join(' · ') };
  };
  return (
    <div ref={box}>
      <PanelCard
        flush
        icon={Truck}
        title="代送授权"
        extra={links.length ? `${links.length} 条` : undefined}
        action={
          mayWrite && outer && (account || !buys) ? (
            <button type="button" className={panelLinkClass} onClick={() => outer.deliver(unit.id)}>
              登记授权
            </button>
          ) : undefined
        }
      >
        <div className="px-3.5 py-1.5">
          {links.map((l) => {
            const { other, first, second } = words(l);
            return <Row key={l.id} mark={<Logo of={other} />} first={first} second={second} pill={l.stage === 'EFFECTIVE' ? undefined : linkPill(l)} onOpen={() => open(l.id)} onMenu={outer && mayWrite ? (x, y) => outer.relationMenu(l.id, x, y) : undefined} />;
          })}
          {links.length ? null : <p className="py-1.5 type-body leading-5 text-idpxyz-breadcrumb">{account ? '它的货只能自己送到网点。登记以后，别的单位可以替它送。' : '开了客户账户才能登记，写明谁可以替它把货送到网点。'}</p>}
        </div>
      </PanelCard>
    </div>
  );
}

// ── 联系人：就地改 ──────────────────────────────────────────

const contactsOnly = ['contacts'] as const;
const blank = (purpose?: Purpose): ContactDraft => ({ name: '', email: '', phone: '', department: '', position: '', purposes: purpose ? [purpose] : [], primaryFor: [], socialAccounts: [] });

/** 正在就地改的这一位，连同打开那一刻的资料：改到一半列表重读，填的内容、名单次序与版本号都不跟着变。 */
interface ContactEdit {
  index: number;
  add?: Purpose;
  base: BusinessPartyProfileRevisionRecord | null;
  /** 存下去是第几版。同事中途登了新的一版，这个号就用过了，登记册不收，不会拿旧内容盖掉对方改的。 */
  revision: number;
}
/** 「联系人」签的正文：一人一张卡，点卡上的笔就在原地改这一位，存下去是资料的新一版。换一家单位要重新挂（调用方按单位给 key）。 */
export function ContactEditing({
  partyId,
  profiles,
  mayEdit,
  empty,
  card,
}: {
  partyId: string;
  profiles: AnswerQuery<BusinessPartyProfileRevisionListResponseBody>;
  mayEdit: boolean;
  empty: ReactNode;
  card: (contact: LegalEntityContactRecord, action: ReactNode, found: boolean) => ReactNode;
}) {
  const outer = useOuter();
  const ask = outer?.ask;
  const { record, body } = effectiveProfileOf(profiles, partyId);
  const [editing, setEditing] = useState<ContactEdit | null>(null);
  const contacts = (editing ? editing.base : record)?.contacts ?? [];
  // 后面排着一版还没生效时不就地改：存下去是版本号更大的一版，会把排着的那一版整个顶掉。那种情形走「更新资料」，那里说得清要一起带上什么。
  const waiting = body && waitingBusinessPartyProfile(body);
  const may = mayEdit && body !== null && !waiting;
  const open = (index: number, add?: Purpose) => body && setEditing({ index, add, base: record, revision: suggestedBusinessPartyProfileRevision(body.revisions) });
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ask) return;
    if (ask.add && may) open(contacts.length, ask.add);
    if (ask.add || ask.contact !== undefined) window.requestAnimationFrame(() => box.current?.querySelector('[data-asked]')?.scrollIntoView({ block: 'center' }));
  }, [ask]);
  const editor = editing ? <ContactEditor key={editing.index} partyId={partyId} edit={editing} onClose={() => setEditing(null)} /> : null;
  return (
    <div ref={box}>
      <div className="mb-3 flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <p className="type-body leading-5 text-idpxyz-breadcrumb">
          {contacts.length ? `${contacts.length} 位联系人，电话、邮箱与账号点一下就复制` : ''}
          {contacts.length && mayEdit && waiting ? `。第 ${waiting.revision} 版资料定在 ${formatInstant(waiting.effectiveFrom, { precision: 'day' })} 起生效，现在要改联系人请用「更新资料」` : ''}
        </p>
        {may && !editing ? (
          <Button size="sm" variant="outline" className={'h-7 shrink-0 ' + outline} onClick={() => open(contacts.length)}>
            <UserPlus aria-hidden className="mr-1 h-3.5 w-3.5" />
            加一位
          </Button>
        ) : null}
      </div>
      {editing?.index === contacts.length ? (
        <div data-asked className="mb-3">
          {editor}
        </div>
      ) : contacts.length ? null : (
        empty
      )}
      {contacts.length ? (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))] items-start gap-3" aria-label="联系人清单">
          {contacts.map((c, i) =>
            editing?.index === i ? (
              <li key={i} className="col-span-full" data-asked>
                {editor}
              </li>
            ) : (
              <Fragment key={i}>
                {card(
                  c,
                  may && !editing ? (
                    <button type="button" className="sw-icon self-start" aria-label={'修改 ' + c.name} title="就在这里改" onClick={() => open(i)}>
                      <Pencil aria-hidden className="h-3.5 w-3.5" />
                    </button>
                  ) : null,
                  ask?.contact === i,
                )}
              </Fragment>
            ),
          )}
        </ul>
      ) : null}
    </div>
  );
}

function ContactEditor({ partyId, edit: { base, revision, index, add }, onClose }: { partyId: string; edit: ContactEdit; onClose: () => void }) {
  const outer = useOuter();
  const { addToast } = useToast();
  const [first] = useState((): BusinessPartyProfileDraft => {
    const draft = businessPartyProfileDraftBasedOn(partyId, base);
    return { ...draft, effectiveFrom: wallTimeOf(new Date(), currentDisplayTimeZone()), contacts: draft.contacts[index] ? draft.contacts : [...draft.contacts, blank(add)] };
  });
  const [removing, setRemoving] = useState(false);
  const form = useRegistrationForm<BusinessPartyProfileDraft>({
    kind: 'business-party-profile',
    empty: () => first,
    suggestion: () => revision,
    localProblems: businessPartyProfileLocalProblems,
    payloadOf: (draft, zone) => businessPartyProfilePayloadOf({ ...draft, basis: base ? businessPartyProfileUpdateBasisOf(businessPartyProfileComparisonOf(base, draft, zone)) : firstBusinessPartyProfileBasis }, zone),
    landedOutcome: 'REGISTERED',
    onLanded: (sent) => {
      // 移除以后这个位置上是下一位，不能照它报名字。
      const name = removing ? undefined : sent?.contacts[index]?.name;
      const was = base?.contacts[index]?.name;
      addToast({ type: 'success', title: name ? (was ? `${name} 的资料改好了` : `加好了 ${name}`) : `${was} 已移除`, message: `资料成为第 ${revision} 版，原来那一版留在「资料版本」里` });
      onClose();
    },
  });
  const { draft, patch, locked, unsaved, timeZone } = form;
  const onDirty = outer?.onDirty;
  useEffect(() => {
    onDirty?.(unsaved);
  }, [onDirty, unsaved]);
  useEffect(() => () => onDirty?.(false), [onDirty]);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.querySelector<HTMLElement>(first.contacts[index].name ? 'input[aria-label$="电话"]' : 'input[aria-label$="姓名 *"]')?.focus({ preventScroll: true });
  }, []);
  const one = draft.contacts[index];
  // 编辑器只认得它手里这一位；校验落在第几位上，也换成头一位给它看。
  const here = `profiles[0].contacts[${index}]`;
  const problems = Object.fromEntries(Object.entries(form.problems).map(([path, lines]) => [path.startsWith(here) ? 'profiles[0].contacts[0]' + path.slice(here.length) : path, lines]));
  const nameless = !one?.name.trim();
  /** 一种用途只有一位主要的：这一位勾上，别人的就去掉。 */
  const change = (next: ContactDraft | undefined) =>
    patch({
      contacts: draft.contacts.flatMap((c, i) => (i === index ? (next ? [next] : []) : [{ ...c, primaryFor: (c.primaryFor ?? []).filter((p) => !next?.primaryFor?.includes(p)) }])),
    });
  const changes = base ? businessPartyProfileComparisonOf(base, form.effectiveDraft, timeZone).fields.filter((f) => f.kind !== 'unchanged') : [];
  return (
    <div
      ref={root}
      data-edit="contact"
      className="bp-edit"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type === 'text' && unsaved && !nameless && form.canSend && !e.nativeEvent.isComposing) {
          e.preventDefault();
          form.send();
        }
      }}
    >
      {one && !removing ? (
        <LegalEntityProfileFields
          draft={{ ...draft, contacts: [one] }}
          patch={(next) => {
            if (next.contacts?.length) change(next.contacts[0]);
            else if (first.contacts[index].name) setRemoving(true);
            else onClose();
          }}
          problems={problems}
          locked={locked}
          onLeave={(href) => {
            window.location.hash = href;
          }}
          groups={contactsOnly}
          hideTitleOf={contactsOnly}
          initialOpenRow={0}
        />
      ) : (
        <p className="type-value leading-6 text-idpxyz-text">保存后，{first.contacts[index].name} 不再列在这家单位的联系人里。以前的资料版本里还查得到。</p>
      )}
      {changes.length && !removing ? (
        <ul className="mt-2.5 space-y-0.5 rounded bg-idpxyz-editor px-2.5 py-1.5 type-body leading-5 text-idpxyz-text" aria-label="改了什么">
          {changes.map((c) => (
            <li key={c.id} className="break-words">
              {[c.subject, c.detail, c.field].filter(Boolean).join(' ')}：{c.before ? <span className="text-idpxyz-breadcrumb line-through">{c.before}</span> : <span className="text-idpxyz-breadcrumb">空</span>} → {c.after || '空'}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
        <span className="min-w-0 flex-1 type-body text-idpxyz-breadcrumb">
          <RegistrationAnswerNote state={form.state} owner={moduleInfoById['business-parties'].owner} outcomeLabels={businessPartyProfileOutcomeLabels} problemNote={problemNote} />
        </span>
        <Button size="sm" variant="outline" className={outline} disabled={locked} onClick={() => (removing ? setRemoving(false) : onClose())}>
          {removing ? '不移除' : '取消'}
        </Button>
        <Button
          size="sm"
          variant="default"
          className={primaryActionClass + ' type-body'}
          disabled={locked || (removing ? false : !unsaved || nameless || !form.canSend)}
          onClick={() => {
            if (!removing) return form.send();
            const without = { ...form.effectiveDraft, contacts: form.effectiveDraft.contacts.filter((_, i) => i !== index) };
            form.sendVia((_, submit) => submit(businessPartyProfilePayloadOf({ ...without, basis: base ? businessPartyProfileUpdateBasisOf(businessPartyProfileComparisonOf(base, without, timeZone)) : firstBusinessPartyProfileBasis }, timeZone), without));
          }}
        >
          {locked ? '保存中…' : removing ? '移除这一位' : '保存'}
        </Button>
      </div>
    </div>
  );
}

// ── 我方公司：和它合作的单位还有哪些事 ──────────────────────

export function CompanyWork({ companyId }: { companyId: string }) {
  const outer = useOuter();
  const book = useBook();
  const mayWrite = useMayWriteRegistry();
  if (!outer || !book) return null;
  const company = companyOf(book, companyId);
  const units = book.units.filter((u) => liveOf(book, u.id, companyId).length);
  const waiting = units.flatMap((unit) => {
    const [step] = missingOf(stepsOf(book, unit));
    const confirm = liveOf(book, unit.id, companyId).some((r) => waits(book, r));
    return step || confirm ? [{ unit, text: confirm ? '合作还没确认' : step.gap, task: confirm ? ('confirm' as const) : step.task }] : [];
  });
  return (
    <section className="border-b border-idpxyz-border px-6 py-3">
      <div className="flex items-center gap-2">
        <h3 className="type-section text-idpxyz-textBright">要办的事</h3>
        <span className="type-body text-idpxyz-breadcrumb">
          {units.length ? `${units.length} 家单位和它合作` + (waiting.length ? `，${waiting.length} 家还有事` : '，都办齐了') : '还没有单位和它合作'}
        </span>
        {mayWrite && !company?.closed ? (
          <button type="button" className={panelLinkClass + ' ml-auto'} onClick={() => outer.cooperate({ companyId })}>
            <Plus aria-hidden className="mr-1 inline h-3.5 w-3.5" />
            建立合作
          </button>
        ) : null}
      </div>
      {waiting.length ? (
        <div className="mt-1 max-h-72 overflow-y-auto">
          {waiting.map(({ unit, text, task }) => (
            <div key={unit.id} className="sw-list-row">
              <button type="button" className="sw-list-item" onClick={() => outer.pickUnit(unit.id)}>
                <Logo of={unit} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate type-value text-idpxyz-textBright">{unit.short}</span>
                  <span className="block truncate type-caption text-idpxyz-breadcrumb">{text}</span>
                </span>
              </button>
              {mayWrite && task && nextLabels[task] ? (
                <Button size="sm" variant="ghost" className="shrink-0 type-body text-idpxyz-accent" onClick={() => outer.next(unit.id, task, companyId)}>
                  {nextLabels[task]}
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
