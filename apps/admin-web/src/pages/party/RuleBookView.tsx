import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { BadgeDollarSign, HandCoins, Headset, PackageCheck, ShieldCheck, UserCheck, type LucideIcon } from 'lucide-react';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { startOfDay } from './agreement-period';
import { commercialPolicyConditions, listCommercialPolicyPage, type CommercialPolicyKind } from './api';
import { acceptanceRulePackageDraftFromRecord, emptyAcceptanceRulePackageDraft } from './acceptance-rule-package-form';
import { authorizationRuleDraftFromRecord, emptyAuthorizationRuleDraft } from './authorization-rule-form';
import { AuthorizationFields } from './AuthorizationFields';
import { ControlFields } from './ControlFields';
import { creditPolicyDraftFromRecord, emptyCreditPolicyDraft } from './credit-policy-form';
import { customerServiceRuleDraftFromRecord, emptyServiceRuleDraft } from './customer-service-rule-form';
import { CreditFields } from './CreditFields';
import { policyKnownVersions } from './known-versions';
import { dayText } from './party-network';
import { linkClass } from './party-workspace-parts';
import { rowsOf, type PolicySource } from './policy-rows';
import { PolicyRegisters } from './PolicyRegisters';
import { emptyControlPolicyDraft, preAcceptanceFinancialControlPolicyDraftFromRecord } from './pre-acceptance-financial-control-policy-form';
import { policyKindLabels } from './presentation';
import { emptyPricePolicyDraft, pricePolicyDraftFromRecord } from './price-policy-form';
import { PriceFields } from './PriceFields';
import { readPublicationDraft, type CommercialObjectKindName, type PublicationDraftRecord } from './publication-draft-api';
import { pendingPublicationsHash } from './publication-draft-flow';
import { doneWords } from './publication-run';
import type { NameDirectory } from './ref-links';
import { authorizationBook, controlBook, creditBook, openedFrom, packageBook, priceBook, serviceBook } from './rule-books';
import { authorizationDraftOf, controlDraftOf, creditDraftOf, packageDraftOf, priceDraftOf, serviceDraftOf } from './rule-drafts';
import { payloadOfDraft, type RuleBook, type RuleShell, shellOf, unreadDraft } from './rule-form';
import { RulePackageFields } from './RulePackageFields';
import { RulePublishSheet, RuleSheet, type RuleFieldsProps, type RuleJob } from './RuleSheet';
import { ServiceRuleFields } from './ServiceRuleFields';
import { partyAnswersDomain } from './party-writes';
import { useKept } from './use-party-network';
import { versionScopeOf } from './version-period';
import { everyOpenDraft, readWholeRegister } from './whole-register';
import { useLeaveGuard, useSidePane, WorkspaceBody } from './WorkspaceFrame';

type Sheeted = 'CREDIT_POLICY' | 'PRICE_POLICY' | 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY' | 'AUTHORIZATION_RULE' | 'CUSTOMER_SERVICE_RULE' | 'ACCEPTANCE_RULE_PACKAGE';
/** 有右栏表单的几册；键是册名，值是发布类别。 */
export const sheetKinds: Record<Sheeted, CommercialObjectKindName> = {
  CREDIT_POLICY: 'CREDIT_POLICY',
  PRICE_POLICY: 'PRICE_RULE',
  PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY: 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY',
  AUTHORIZATION_RULE: 'AUTHORIZATION_RULE',
  CUSTOMER_SERVICE_RULE: 'CUSTOMER_SERVICE_RULE',
  ACCEPTANCE_RULE_PACKAGE: 'ACCEPTANCE_RULE_PACKAGE',
};
export type SheetKind = keyof typeof sheetKinds;
export const hasSheet = (kind: CommercialPolicyKind): kind is SheetKind => kind in sheetKinds;

/** 右栏开着的是哪一样。出新版时 `record` 是上一版当时交的那份稿，全文在上面；没有（不是从这里发布的）就照册上那一行带。 */
type Opening = { on: 'new' } | { on: 'amend'; source: PolicySource; record?: PublicationDraftRecord } | { on: 'revise'; record: PublicationDraftRecord } | { on: 'publish'; record: PublicationDraftRecord };
type Compose = Opening & { token: number };

type SheetProps = Pick<Parameters<typeof RuleSheet>[0], 'word' | 'known' | 'unread' | 'names' | 'onDirty' | 'onClose' | 'onDone'> & { sources: readonly PolicySource[] };
/** 正文里记着的范围和业务范围一样，就空着跟业务范围走；不一样的留着。 */
const follows = (own: string, scope: string) => (own === scope ? '' : own);
function sheetOf<D extends RuleShell>(of: {
  book: RuleBook<D>;
  icon: LucideIcon;
  blank: () => D;
  /** 照册上那一行带；册对不上时是 null。 */
  row: (source: PolicySource) => D | null;
  draft: (payload: ReturnType<typeof payloadOfDraft>, zone: string) => D | null;
  loosen?: (draft: D) => D;
  /** 只能照册上那一行带时，带不全的说清是哪几样。 */
  short?: string;
  Fields: ComponentType<RuleFieldsProps<D>>;
}) {
  const { book, icon, blank, row, draft, loosen = (d: D) => d, short, Fields } = of;
  return function open(compose: Exclude<Compose, { on: 'publish' }>, { sources, ...props }: SheetProps): ReactNode {
    const zone = currentDisplayTimeZone();
    const today = startOfDay(wallTimeOf(new Date(), zone).slice(0, 10));
    const stored = compose.on !== 'new' && compose.record?.readable ? draft(payloadOfDraft(compose.record), zone) : null;
    let opened = blank();
    let from: string | undefined;
    if (compose.on === 'revise') opened = stored ?? { ...opened, ...shellOf(compose.record, zone) };
    else if (compose.on === 'amend') {
      const { record } = compose.source;
      opened = openedFrom(stored ?? row(compose.source) ?? opened, { scope: versionScopeOf(record) ?? '', today });
      from = 'version' in record ? record.version : undefined;
    } else opened = openedFrom(opened, { scope: '', today });
    const others = sources.flatMap((source) => {
      const kept = row(source);
      const { record } = source;
      return kept && 'objectId' in record && 'version' in record ? [{ version: { ...record, scope: versionScopeOf(record) }, draft: { ...kept, scope: versionScopeOf(record) ?? kept.scope } }] : [];
    });
    return (
      <RuleSheet key={compose.token} others={others} {...props} {...{ book, icon, from }} opened={loosen(opened)} revising={compose.on === 'revise' ? compose.record.version : undefined} caution={stored ? undefined : compose.on === 'amend' ? short : compose.on === 'revise' ? unreadDraft : undefined}>
        {(form) => <Fields {...form} />}
      </RuleSheet>
    );
  };
}
const sheets: Record<Sheeted, ReturnType<typeof sheetOf>> = {
  CREDIT_POLICY: sheetOf({ book: creditBook, icon: HandCoins, blank: emptyCreditPolicyDraft, row: (s) => (s.kind === 'CREDIT_POLICY' ? creditPolicyDraftFromRecord(s.record) : null), draft: creditDraftOf, Fields: CreditFields }),
  PRICE_POLICY: sheetOf({
    book: priceBook,
    icon: BadgeDollarSign,
    blank: emptyPricePolicyDraft,
    row: (s) => (s.kind === 'PRICE_POLICY' ? pricePolicyDraftFromRecord(s.record) : null),
    draft: priceDraftOf,
    loosen: (d) => ({ ...d, policyScope: follows(d.policyScope, d.scope) }),
    Fields: PriceFields,
  }),
  PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY: sheetOf({
    book: controlBook,
    icon: ShieldCheck,
    blank: emptyControlPolicyDraft,
    row: (s) => (s.kind === 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY' ? preAcceptanceFinancialControlPolicyDraftFromRecord(s.record) : null),
    draft: controlDraftOf,
    Fields: ControlFields,
  }),
  AUTHORIZATION_RULE: sheetOf({
    book: authorizationBook,
    icon: UserCheck,
    blank: () => ({ ...emptyAuthorizationRuleDraft(), body: 'grant' as const }),
    row: (s) => (s.kind === 'AUTHORIZATION_RULE' ? authorizationRuleDraftFromRecord(s.record) : null),
    draft: authorizationDraftOf,
    loosen: (d) => ({ ...d, grant: { ...d.grant, scope: follows(d.grant.scope, d.scope) } }),
    Fields: AuthorizationFields,
  }),
  CUSTOMER_SERVICE_RULE: sheetOf({
    book: serviceBook,
    icon: Headset,
    blank: emptyServiceRuleDraft,
    row: (s) => (s.kind === 'CUSTOMER_SERVICE_RULE' ? customerServiceRuleDraftFromRecord(s.record) : null),
    draft: serviceDraftOf,
    loosen: (d) => ({ ...d, ruleScope: follows(d.ruleScope, d.scope) }),
    Fields: ServiceRuleFields,
  }),
  ACCEPTANCE_RULE_PACKAGE: sheetOf({
    book: packageBook,
    icon: PackageCheck,
    blank: emptyAcceptanceRulePackageDraft,
    row: (s) => (s.kind === 'ACCEPTANCE_RULE_PACKAGE' ? acceptanceRulePackageDraftFromRecord(s.record) : null),
    draft: packageDraftOf,
    loosen: (d) => ({ ...d, body: { ...d.body, scope: follows(d.body.scope, d.scope) } }),
    short: '上一版里「接单时查哪几样」「各项判断按哪个时点算」「面单多久失效」「接单后资料还能不能改」这几段读不出来，写过的要重新补上，不补就没有了。',
    Fields: RulePackageFields,
  }),
};

/** 让位给谁、和谁撞上要看全这一册，不能只看列表翻到的那一页；一页一份答复原样留着。 */
const everyVersion = (kind: CommercialPolicyKind) => readWholeRegister((after) => listCommercialPolicyPage(commercialPolicyConditions(kind, { pageSize: 200 }), after), (body) => [body]);

/**
 * 一本规则册：左边是各版的列表，右边是选中那一版的详情或正在填的表单。没发布的稿摆在列表上面，批过的就地发布。
 */
export function RuleBookView({
  kind,
  active,
  mayWrite,
  directory,
  asked,
  search,
  onSearch,
}: {
  kind: SheetKind;
  /** 眼前是不是这一本；表单没提交就换了册的，留着不丢。 */
  active: boolean;
  mayWrite: boolean;
  directory: NameDirectory;
  /** 从别处带着「新增」进来：每变一次就打开一次空表单。 */
  asked: number;
  search: string;
  onSearch: (search: string) => void;
}) {
  const { addToast } = useToast();
  const [compose, setCompose] = useState<Compose | null>(null);
  const [reload, setReload] = useState(0);
  const token = useRef(0);
  const { leave, settle, onDirty, dialog } = useLeaveGuard(() => setCompose(null));
  const open = (next: Opening) => leave(() => setCompose({ ...next, token: ++token.current }));
  const seen = useRef(0);
  useEffect(() => {
    if (asked === seen.current) return;
    seen.current = asked;
    if (asked && mayWrite) open({ on: 'new' });
  }, [asked, mayWrite]);
  const pane = useSidePane('rule-book.split.layout', { open: compose !== null, min: 460 });

  const versions = useKept(() => everyVersion(kind), { key: [partyAnswersDomain, 'every-policy-version', kind] });
  const known = useMemo(() => versions.body?.flatMap(policyKnownVersions) ?? null, [versions.body]);
  const sources = useMemo(() => (versions.body ?? []).flatMap((body) => rowsOf(body).flatMap((row) => row.source ?? [])), [versions.body]);
  const drafts = useKept(everyOpenDraft);
  const word = policyKindLabels[kind];
  const asking = search.trim();
  // 带着编号过来的，把那一份排到头一个，不折进「另外几份」。
  const waiting = (drafts.body ?? []).filter((d) => d.kind === sheetKinds[kind]).sort((a, b) => Number(b.objectId === asking) - Number(a.objectId === asking));

  const done = (job: RuleJob, closed?: { left: number }) => {
    setReload((n) => n + 1);
    const { said, next } = doneWords([job], { unit: '份', live: '新接的单就按它算' });
    addToast({ type: closed?.left ? 'warning' : 'success', title: `${word} ${job.objectId} ${job.version}：${said}`, message: closed?.left ? '还没办完，在列表上面接着办' : next });
    if (!closed) settle();
  };
  /** 批过的去发布，没批的接着改：两样都要先读到全文。 */
  const pickUp = async (row: PublicationDraftRecord, on: 'publish' | 'revise') => {
    const answer = await readPublicationDraft(row.kind, row.objectId, row.version);
    if (known === null) addToast({ type: 'error', title: '还没读到其他版本', message: '不知道该让哪一版让位，刷新以后再试' });
    else if (answer.kind === 'outcome' && (answer.body.draft?.readable || (answer.body.draft && on === 'revise'))) open({ on, record: answer.body.draft });
    else addToast({ type: 'error', title: '没有读到这份稿', message: '刷新以后再试' });
  };
  /** 上一版当时交的那份稿还在，全文照它带；读不到再照册上那一行。 */
  const amend = async (source: PolicySource) => {
    const { record } = source;
    if (!('objectId' in record)) return;
    const answer = await readPublicationDraft(sheetKinds[kind], record.objectId, record.version);
    open({ on: 'amend', source, record: answer.kind === 'outcome' ? answer.body.draft : undefined });
  };

  const base: SheetProps = { word, known, sources, unread: versions.answer !== null && versions.answer.kind !== 'outcome', names: directory, onDirty, onDone: done, onClose: () => leave(() => {}) };
  const side = !compose ? null : compose.on === 'publish' ? <RulePublishSheet key={compose.token} record={compose.record} {...{ word, onDirty }} known={known ?? []} names={directory} onDone={done} onClose={base.onClose} /> : sheets[kind](compose, base);

  return (
    <div className={active ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
      {waiting.length ? (
        <div role="group" aria-label="还没发布的" className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1 border-b border-idpxyz-border px-6 py-2 type-body text-idpxyz-text">
          {waiting.slice(0, 4).map((d) => {
            const ready = d.status === 'APPROVED';
            const early = Date.parse(d.effectiveStartsAt) > Date.now();
            return (
              <span key={d.objectId + d.version} className="inline-flex items-center gap-1.5">
                <span className="font-mono">
                  {d.objectId} {d.version}
                </span>
                {d.returnReason ? <span className="text-idpxyz-danger">被退回：{d.returnReason}</span> : ready ? (early ? `${dayText(d.effectiveStartsAt)} 才能发布` : '批过了') : '待审批'}
                {!ready && mayWrite ? (
                  <button type="button" className={linkClass} onClick={() => void pickUp(d, 'revise')}>
                    改
                  </button>
                ) : null}
                {ready && !early && mayWrite ? (
                  <button type="button" className={linkClass} onClick={() => void pickUp(d, 'publish')}>
                    发布
                  </button>
                ) : (
                  <a className={linkClass} href={pendingPublicationsHash(d.objectId)}>
                    查看
                  </a>
                )}
              </span>
            );
          })}
          {waiting.length > 4 ? (
            <a className={linkClass} href={pendingPublicationsHash('')}>
              另外 {waiting.length - 4} 份
            </a>
          ) : null}
        </div>
      ) : null}
      <WorkspaceBody pane={pane} label="表单" refreshing={false} side={side}>
        <PolicyRegisters key={kind} kind={kind} reloadKey={reload} directory={directory} search={search} onSearch={onSearch} aside={compose !== null} openLabel={`新增${word}`} newVersionLabel="出新版" onStartNewVersion={(source) => void amend(source)} onOpenPublish={() => open({ on: 'new' })} onRefresh={() => [versions, drafts].forEach(({ query }) => query.retry())} />
      </WorkspaceBody>
      {dialog}
    </div>
  );
}
