import { useState, type ReactNode } from 'react';
import {
  BadgeDollarSign,
  BookUser,
  Building2,
  ClipboardList,
  FileSignature,
  FileClock,
  FileText,
  Handshake,
  History,
  KeyRound,
  ListChecks,
  ReceiptText,
  Split,
  Truck,
  Waypoints,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { RecordDetailHeader } from '../../templates/RecordDetail';
import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';
import { useTabScroll } from '../../templates/workspace-view-state';
import { DetailReadoutCard as Card, DetailReadoutField as Field, DetailReadoutGrid as Grid } from '../../components/DetailReadout';
import { StatusPill } from '../../components/StatusPill';
import { statusToneText } from '../../components/status-tone';
import { priceCardStatus, priceCardStatusLabel } from '../pricing/price-card-content';
import { quotedPriceCardHash } from '../pricing/price-card-address';
import { AgreementActions } from './AgreementSections';
import { renewalIssue } from './agreement-options';
import { endLabel, periodText, startLabel } from './agreement-period';
import { chargeEvents, chargeUnit, planBrief, pricingMode } from './agreement-terms';
import { agreementDetailHash } from './agreement-detail-view';
import { businessPartyObjectHash } from './business-parties-address';
import { accountUseInForce } from './channel-readiness';
import { channelAskHash } from './channel-workspace-address';
import { Fact, RefText } from './detail-primitives';
import { objectHash as legalEntityHash } from './group-legal-entities-address';
import { PartyServiceIcon, PartyServiceTag } from './party-role-visuals';
import { labelOf, partyRoleLabels, partyServiceCategoryHints, partyServiceCategoryLabels } from './presentation';
import { useLoaded } from './PublicationFormFields';
import { AgreementPill, ReadyBar, UnitMark } from './SupplierTree';
import { segmentOf, segmentPlace, segmentStanding, type SegmentCandidate } from './supplier-coverage';
import {
  companyById,
  cooperationBetween,
  daysLeft,
  draftIssue,
  mayCooperate,
  purchasingRoles,
  readinessOf,
  serviceName,
  unitName,
  type CooperationState,
  type SupplyAction,
  type SupplyAgreement,
  type SupplyNetwork,
} from './supplier-network';
import { supplierLiabilityLines } from './supplier-liability-terms';
import type { SupplySelection } from './supplier-tree';
import type { SupplierNetworkData } from './use-supplier-network';
import { everyChannelAccountUse } from './whole-register';

export interface SideProps {
  data: SupplierNetworkData;
  network: SupplyNetwork;
  mayWrite: boolean;
  onSelect: (selection: SupplySelection) => void;
  onClose: () => void;
  onAction: (action: SupplyAction) => void;
  onCooperate: (parties: { supplierId?: string; companyId?: string }) => void;
  onDraft: (parties: { supplierId?: string; companyId?: string; service?: string }) => void;
  onNewSupplier: () => void;
  /** 刚为眼前这一格办好合作的供应商。 */
  brought?: string;
  onStart: (action: 'copy' | 'renew' | 'amend', a: SupplyAgreement) => void;
  /** 打开协议详情或审批稿，看完回这里。 */
  onOpenAgreement: (hash: string) => void;
}

/** 选中的那一样在册上还在不在；不在就没有右栏可开。 */
export function sideExists(network: SupplyNetwork, s: SupplySelection): boolean {
  if (s.kind === 'agreement') return network.agreements.some((a) => a.key === s.id);
  if (s.kind === 'company') return network.companies.some((c) => c.entityId === s.id);
  if (s.kind === 'supplier') return network.units.has(s.id);
  if (s.kind === 'segment') return network.companies.some((c) => c.entityId === segmentPlace(s.id).companyId) || network.agreements.some((a) => a.companyId === segmentPlace(s.id).companyId);
  return network.agreements.some((a) => a.plans.includes(s.id));
}

export function SupplierWorkspaceSide({ selection, ...props }: SideProps & { selection: SupplySelection }) {
  if (selection.kind === 'agreement') {
    const agreement = props.network.agreements.find((a) => a.key === selection.id);
    return agreement ? <AgreementSide {...props} a={agreement} /> : null;
  }
  if (selection.kind === 'supplier') return <SupplierSide {...props} supplierId={selection.id} />;
  if (selection.kind === 'company') return <CompanySide {...props} companyId={selection.id} />;
  if (selection.kind === 'segment') return <SegmentSide {...props} {...segmentPlace(selection.id)} />;
  return <PlanSide {...props} plan={selection.id} />;
}

function Body({ id, children }: { id: string; children: ReactNode }) {
  const scroll = useTabScroll('supplier-workspace.side.' + id, true);
  return (
    <div {...scroll} className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
      <div className="space-y-3">{children}</div>
    </div>
  );
}
/** 右栏窄，按钮和名称挤一行时协议名只剩几个字：名称占满一行，动作放到资料下面。 */
function Head({ mark, title, status, meta, actions, children, onOpen, onClose }: { mark: ReactNode; title: string; status?: ReactNode; meta: ReactNode; actions?: ReactNode; children?: ReactNode; onOpen?: () => void; onClose: () => void }) {
  return (
    <RecordDetailHeader
      mark={mark}
      title={
        <span className="line-clamp-2 whitespace-normal" title={title}>
          {title}
        </span>
      }
      status={status}
      meta={meta}
      onOpen={onOpen}
      onClose={onClose}
    >
      {children}
      {actions ? <div className="flex flex-wrap items-center gap-1.5 pt-1">{actions}</div> : null}
    </RecordDetailHeader>
  );
}
const outline = 'type-body text-idpxyz-breadcrumb';
const fewLimit = 8;
const linkClass = 'inline-flex items-center gap-1 whitespace-nowrap type-body text-idpxyz-accent hover:underline';

function Item({ mark, first, second, end, onClick }: { mark?: ReactNode; first: ReactNode; second?: ReactNode; end?: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className="sw-list-item" onClick={onClick}>
      {mark}
      <span className="min-w-0 flex-1">
        <span className="block truncate type-value text-idpxyz-textBright">{first}</span>
        {second ? <span className="block truncate type-caption text-idpxyz-breadcrumb">{second}</span> : null}
      </span>
      {end}
    </button>
  );
}
/** 先列前几条，多的点一下再列：几十份协议铺开，下面的卡片就翻不到了。 */
function Few<T>({ items, unit, children }: { items: readonly T[]; unit: string; children: (item: T) => ReactNode }) {
  const [every, setEvery] = useState(false);
  const shown = every || items.length <= fewLimit + 1 ? items : items.slice(0, fewLimit);
  return (
    <>
      {shown.map(children)}
      {items.length > shown.length ? (
        <button type="button" className={linkClass + ' mt-2'} onClick={() => setEvery(true)}>
          显示其余 {items.length - shown.length} {unit}
        </button>
      ) : null}
    </>
  );
}
const cooperationPill: Record<CooperationState, { label: string; tone: 'good' | 'warn' | 'info' | 'muted' }> = {
  EFFECTIVE: { label: '合作中', tone: 'good' },
  SCHEDULED: { label: '还没开始', tone: 'info' },
  CANDIDATE: { label: '待确认', tone: 'warn' },
  ENDED: { label: '已结束', tone: 'muted' },
  NONE: { label: '没有合作', tone: 'muted' },
};

// ── 协议 ────────────────────────────────────────────────────

function Step({ icon: Icon, state, title, action, children }: { icon: LucideIcon; state: 'ready' | 'missing' | 'unread'; title: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <li data-state={state}>
      <span className="sw-chain-mark" aria-hidden>
        <Icon className="h-3.5 w-3.5" />
      </span>
      <div className="min-w-0 pt-0.5">
        <div className="type-value font-medium text-idpxyz-textBright">
          {title}
          <span className="sr-only">{state === 'ready' ? '（已齐）' : state === 'missing' ? '（还差）' : '（没核对）'}</span>
        </div>
        <div className="type-body leading-5 text-idpxyz-breadcrumb">{children}</div>
      </div>
      {action}
    </li>
  );
}

function AgreementSide({ data, network, a, mayWrite, onSelect, onClose, onAction, onStart, onOpenAgreement }: SideProps & { a: SupplyAgreement }) {
  const r = a.record;
  const company = companyById(network, a.companyId);
  const supplier = network.units.get(a.supplierId);
  const step = (key: string) => a.steps.find((s) => s.key === key);
  const cooperation = cooperationBetween(network, a.supplierId, a.companyId);
  const pendingIds = new Set(data.drafts.map((d) => d.objectId));
  const issue = a.draft ? '' : renewalIssue(r, data.agreements, pendingIds, data.now);
  const latest = !data.agreements.some((o) => o.objectId === r.objectId && o.version !== r.version && Date.parse(o.publishedAt) > Date.parse(r.publishedAt));
  const open = (section: 'summary' | 'files' | 'pricing') => onOpenAgreement(agreementDetailHash(r, section, a.draft ? 'supplier-workspace' : undefined));
  const parties = { supplierId: a.supplierId, companyId: a.companyId };
  const button = (text: string, run: () => void) => (
    <Button size="sm" variant="outline" className={outline} onClick={run}>
      {text}
    </Button>
  );
  const evidence = step('evidence')!;
  const pricing = step('pricing')!;
  const channel = step('channel');
  const liability = supplierLiabilityLines(r.liability, data.references);
  const ready = readinessOf(a.steps);
  return (
    <>
      <Head
        mark={
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-idpxyz-border bg-idpxyz-editor text-idpxyz-accent">
            <FileText aria-hidden size={16} />
          </span>
        }
        title={a.name}
        status={<AgreementPill a={a} />}
        actions={
          a.draft ? (
            <Button size="sm" variant="outline" className={outline} onClick={() => open('summary')}>
              查看审批稿
            </Button>
          ) : (
            <AgreementActions record={r} refresh={data.refresh} issue={issue} hasPending={pendingIds.has(r.objectId)} latest={latest} mayWrite={mayWrite && r.contentRegistered} onStart={(action) => onStart(action, a)} />
          )
        }
        meta={
          <>
            <Fact inline label="编号">
              <RefText value={r.objectId} name="协议编号" />
            </Fact>
            <Fact inline label="版本">
              {r.version}
            </Fact>
            {r.profile?.contractNumber ? (
              <Fact inline label="外部合同号">
                <RefText value={r.profile.contractNumber} name="外部合同号" />
              </Fact>
            ) : null}
          </>
        }
        onOpen={() => open('summary')}
        onClose={onClose}
      >
        {a.stray ? (
          <p className="flex items-start gap-2 type-body leading-5 text-idpxyz-text">
            <FileClock aria-hidden className={'mt-0.5 h-3.5 w-3.5 shrink-0 ' + statusToneText.warning} />
            <span>
              这一版已经发布，同一版的审批稿还没办结，办结前不能续签或变更。
              <button type="button" className={linkClass} onClick={() => onOpenAgreement(agreementDetailHash(r, 'summary', 'supplier-workspace'))}>
                查看审批稿
              </button>
            </span>
          </p>
        ) : null}
      </Head>
      <Body id="agreement">
        <Card icon={Waypoints} title="从签约到付款" extra={ready.text}>
          <ol className="sw-chain">
            <Step
              icon={Building2}
              state={company ? 'ready' : 'missing'}
              title={
                <button type="button" className="text-left hover:text-idpxyz-accent" disabled={!company} onClick={() => onSelect({ kind: 'company', id: a.companyId })}>
                  {company?.short ?? '没有登记签约主体'}
                </button>
              }
            >
              签约主体
            </Step>
            <Step
              icon={Handshake}
              state={step('cooperation')!.state}
              title={
                <button type="button" className="text-left hover:text-idpxyz-accent" disabled={!supplier} onClick={() => onSelect({ kind: 'supplier', id: a.supplierId })}>
                  {unitName(network, a.supplierId) || '没有登记供应商'}
                </button>
              }
              action={
                !mayWrite || !supplier || !company || company.closed
                  ? null
                  : cooperation.state === 'CANDIDATE'
                    ? button('去确认', () => onAction({ kind: 'confirm', ...parties }))
                    : cooperation.state === 'NONE' || cooperation.state === 'ENDED'
                      ? button('建立合作', () => onAction({ kind: 'cooperate', ...parties }))
                      : null
              }
            >
              {(cooperation.relationship ? labelOf(partyRoleLabels, cooperation.relationship.role) + '，' : '') + step('cooperation')!.text}
            </Step>
            <Step
              icon={FileSignature}
              state={step('agreement')!.state === 'ready' && evidence.state === 'missing' ? 'missing' : step('agreement')!.state}
              title={(a.draft ? '' : '协议') + step('agreement')!.text.replace(/^协议/, a.draft ? '协议' : '')}
              action={a.draft ? button('查看审批稿', () => open('summary')) : mayWrite && evidence.state === 'missing' && !a.ended ? button('登记凭证', () => open('files')) : null}
            >
              <span className="block">
                {periodText(a.startsAt, a.endsAt)}
                {a.due ? `，还剩 ${daysLeft(a, data.now)} 天` : ''}
              </span>
              <span className="block">{evidence.text}</span>
            </Step>
            <Step
              icon={BadgeDollarSign}
              state={pricing.state}
              title={pricing.text}
              action={
                pricing.state !== 'missing' ? null : a.plans.length ? (
                  pricing.gap === '没约定计费' ? null : (
                    <a className={linkClass} href={quotedPriceCardHash(a.plans[0].split('@')[0], true)}>
                      去价格表
                    </a>
                  )
                ) : null
              }
            >
              {a.plans.length
                ? a.plans.map((plan, i) => (
                    <button key={plan} type="button" className="block max-w-full truncate font-mono hover:text-idpxyz-accent" title={a.planNotes?.[i] || undefined} onClick={() => onSelect({ kind: 'plan', id: plan })}>
                      {plan}
                    </button>
                  ))
                : '没有价格表算不出成本。发一版新条款把它选上'}
            </Step>
            {channel ? (
              <Step
                icon={Split}
                state={channel.state}
                title={channel.text}
                action={
                  channel.state === 'missing' && mayWrite ? (
                    <a className={linkClass} href={channelAskHash({ open: 'channel', provider: a.supplierId })}>
                      去登记
                    </a>
                  ) : null
                }
              >
                登记后，我们的服务产品才能选用这家的渠道
              </Step>
            ) : null}
            <Step
              icon={ReceiptText}
              state="unread"
              title="账单与应付"
              action={
                <a className={linkClass} href={hashWithQueryValue('#/supplier-bills', ADDRESS_KEYWORD_PARAM, a.supplierId)}>
                  看账单
                </a>
              }
            >
              供应商的账单按上面的价格表核对
            </Step>
          </ol>
        </Card>
        <Card icon={ListChecks} title="什么时候计费">
          {a.draft ? (
            <p className="type-body text-idpxyz-breadcrumb">计费约定在审批稿里核对。</p>
          ) : r.chargeConditions?.length ? (
            <dl>
              {r.chargeConditions.map((c) => (
                <div key={c.reason} className="flex justify-between gap-3 py-1 type-body">
                  <dt className="min-w-0 text-idpxyz-text">{chargeEvents[c.reason] ?? c.reason}</dt>
                  <dd className={c.charged ? 'whitespace-nowrap font-medium text-idpxyz-textBright' : 'whitespace-nowrap text-idpxyz-breadcrumb'}>{chargeUnit(c)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="type-body text-idpxyz-breadcrumb">
              {a.services.length === 1 && a.services[0] === 'WAREHOUSING' ? '仓储费用按仓储清单核对。' : '还没有约定。没写明的情形，发生了也不会形成供应商成本。'}
            </p>
          )}
        </Card>
        <Card icon={ClipboardList} title="其他条款">
          <Grid>
            <Field label="采购服务" value={a.services.map((c) => labelOf(partyServiceCategoryLabels, c)).join('、')} />
            <Field label="业务范围" value={network.scopes.get(r.agreementScope ?? r.scope) ?? r.agreementScope ?? r.scope} />
            <Field label="价格方式" value={planBrief(a.plans)} />
            <Field label="到期提醒" value={!a.endsAt ? undefined : r.profile?.reminderDays === 0 ? '已关闭' : `提前 ${r.profile?.reminderDays ?? 30} 天`} />
            <Field
              wide
              label="责任与索赔"
              value={
                a.draft ? (
                  '在审批稿里核对'
                ) : liability.length ? (
                  <ul className="space-y-1">
                    {liability.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                ) : (
                  '未约定'
                )
              }
            />
          </Grid>
        </Card>
      </Body>
    </>
  );
}

function AgreementItems({ network, agreements, withSupplier = false, onSelect }: { network: SupplyNetwork; agreements: readonly SupplyAgreement[]; withSupplier?: boolean; onSelect: SideProps['onSelect'] }) {
  return (
    <Few items={agreements} unit="份">
      {(a) => (
        <Item
          key={a.key}
          first={a.name}
          second={[withSupplier ? unitName(network, a.supplierId) : '', companyById(network, a.companyId)?.short, a.record.objectId, a.endsAt ? '至 ' + endLabel(a.endsAt) : '长期有效'].filter(Boolean).join(' · ')}
          end={<AgreementPill a={a} />}
          onClick={() => onSelect({ kind: 'agreement', id: a.key })}
        />
      )}
    </Few>
  );
}

// ── 供应商 ──────────────────────────────────────────────────

/** 只登了「账号归谁」还不能用它的账号出面单，要另登使用授权。只有登过持有方的供应商才问这一册。 */
function AccountUseNote({ supplierId, now, mayWrite }: { supplierId: string; now: number; mayWrite: boolean }) {
  const uses = useLoaded(everyChannelAccountUse);
  if (uses?.kind !== 'outcome') return null;
  if (uses.body.some((u) => u.grantor === supplierId && accountUseInForce(u, new Date(now)))) return null;
  return (
    <p className="mt-2 flex items-start gap-2 type-body leading-5 text-idpxyz-text">
      <KeyRound aria-hidden className={'mt-0.5 h-3.5 w-3.5 shrink-0 ' + statusToneText.warning} />
      <span>
        已登记渠道账号归这家所有，还没有在用的使用授权。用它的账号出面单前，先
        {mayWrite ? (
          <a className="text-idpxyz-accent hover:underline" href={channelAskHash({ open: 'account', holder: supplierId, company: '', from: 'supplier-workspace' })}>
            登记授权
          </a>
        ) : (
          '登记授权'
        )}
        。
      </span>
    </p>
  );
}

function SupplierSide({ data, network, supplierId, mayWrite, onSelect, onClose, onAction, onCooperate, onDraft }: SideProps & { supplierId: string }) {
  const unit = network.units.get(supplierId);
  const party = unit?.party;
  const agreements = network.agreements.filter((a) => a.supplierId === supplierId).sort((a, b) => Number(a.ended) - Number(b.ended));
  const others = (data.relations ?? []).filter((r) => r.holderId === supplierId && r.status === 'EFFECTIVE' && !purchasingRoles.includes(r.role));
  const contact = party?.leadContact;
  const noDraft = draftIssue(network, { supplierId });
  const free = network.companies.some((c) => mayCooperate(network, supplierId, c));
  return (
    <>
      <Head
        mark={<UnitMark network={network} partyId={supplierId} />}
        title={unit?.name ?? supplierId}
        actions={
          mayWrite ? (
            <>
              <Button size="sm" variant="outline" className={outline} disabled={!!noDraft} title={noDraft || undefined} onClick={() => onDraft({ supplierId })}>
                起草协议
              </Button>
              {free ? (
                <Button size="sm" variant="outline" className={outline} onClick={() => onCooperate({ supplierId })}>
                  建立合作
                </Button>
              ) : null}
            </>
          ) : null
        }
        meta={
          <>
            <Fact inline label="编号">
              <RefText value={supplierId} name="单位编号" />
            </Fact>
            {unit && unit.short !== unit.name ? (
              <Fact inline label="简称">
                {unit.short}
              </Fact>
            ) : null}
            {party?.directory?.city ? (
              <Fact inline label="城市">
                {party.directory.city}
              </Fact>
            ) : null}
          </>
        }
        onOpen={() => {
          window.location.hash = businessPartyObjectHash(supplierId);
        }}
        onClose={onClose}
      >
        {party?.serviceCategories?.length ? (
          <div className="flex flex-wrap gap-1.5">
            {party.serviceCategories.map((code) => (
              <PartyServiceTag key={code} code={code} />
            ))}
          </div>
        ) : null}
      </Head>
      <Body id="supplier">
        <Card icon={Handshake} title="和我们哪家合作">
          {network.companies
            .filter((c) => c.partyId !== supplierId && !(c.closed && cooperationBetween(network, supplierId, c.entityId).state === 'NONE'))
            .map((c) => {
              const cooperation = cooperationBetween(network, supplierId, c.entityId);
              const { relationship, state } = cooperation;
              const action: SupplyAction | null =
                state === 'CANDIDATE' && !c.closed ? { kind: 'confirm', supplierId, companyId: c.entityId } : mayCooperate(network, supplierId, c) ? { kind: 'cooperate', supplierId, companyId: c.entityId } : null;
              return (
                <div key={c.entityId} className="sw-list-row">
                  <Item
                    mark={<UnitMark network={network} partyId={c.partyId} ours />}
                    first={c.short}
                    second={relationship ? `${labelOf(partyRoleLabels, relationship.role)} · ${startLabel(relationship.effectiveStartsAt).slice(0, 10)} 起` : '还没有合作关系'}
                    end={state === 'NONE' ? null : <StatusPill {...cooperationPill[state]} />}
                    onClick={() => onSelect({ kind: 'company', id: c.entityId })}
                  />
                  {mayWrite && action ? (
                    <Button size="sm" variant="ghost" className="shrink-0 type-body text-idpxyz-accent" onClick={() => onAction(action)}>
                      {state === 'CANDIDATE' ? '去确认' : '建立合作'}
                    </Button>
                  ) : null}
                </div>
              );
            })}
          {others.length ? (
            <p className="mt-2 type-body text-idpxyz-breadcrumb">
              另登记为{[...new Set(others.map((r) => labelOf(partyRoleLabels, r.role)))].join('、')}
            </p>
          ) : null}
          {others.some((r) => r.role === 'ACCOUNT_HOLDER') ? <AccountUseNote supplierId={supplierId} now={data.now} mayWrite={mayWrite} /> : null}
        </Card>
        <Card icon={FileText} title="采购协议" extra={agreements.length ? agreements.length + ' 份' : undefined}>
          {agreements.length ? <AgreementItems network={network} agreements={agreements} onSelect={onSelect} /> : <p className="type-body text-idpxyz-breadcrumb">还没有协议</p>}
        </Card>
        {contact ? (
          <Card icon={BookUser} title="主要联系人" extra={(party?.contactCount ?? 0) > 1 ? `共 ${party!.contactCount} 位` : undefined}>
            <Grid>
              <Field label="姓名" value={contact.name} />
              <Field label="电话" mono value={contact.phone ? <RefText value={contact.phone} name="电话" /> : undefined} />
              <Field label="邮箱" mono value={contact.email ? <RefText value={contact.email} name="邮箱" /> : undefined} />
            </Grid>
          </Card>
        ) : null}
      </Body>
    </>
  );
}

// ── 签约主体 ────────────────────────────────────────────────

function CompanySide({ network, companyId, mayWrite, onSelect, onClose, onCooperate, onDraft }: SideProps & { companyId: string }) {
  const company = companyById(network, companyId);
  if (!company) return null;
  const cooperations = [...network.cooperations.values()].filter((c) => c.companyId === companyId && c.state !== 'NONE');
  const own = network.agreements.filter((a) => a.companyId === companyId && !a.ended);
  const urgent = own.filter((a) => a.due || a.lapsed || a.draft);
  const noDraft = draftIssue(network, { companyId });
  return (
    <>
      <Head
        mark={<UnitMark network={network} partyId={company.partyId} ours />}
        title={company.name}
        actions={
          mayWrite && !company.closed ? (
            <>
              <Button size="sm" variant="outline" className={outline} disabled={!!noDraft} title={noDraft || undefined} onClick={() => onDraft({ companyId })}>
                起草协议
              </Button>
              <Button size="sm" variant="outline" className={outline} onClick={() => onCooperate({ companyId })}>
                建立合作
              </Button>
            </>
          ) : null
        }
        status={company.closed ? <StatusPill label={company.closed} tone="muted" /> : undefined}
        meta={
          <>
            <Fact inline label="主体编号">
              <RefText value={companyId} name="主体编号" />
            </Fact>
            {company.short !== company.name ? (
              <Fact inline label="简称">
                {company.short}
              </Fact>
            ) : null}
          </>
        }
        onOpen={() => {
          window.location.hash = legalEntityHash(companyId);
        }}
        onClose={onClose}
      />
      <Body id="company">
        <Card icon={Truck} title="供应商" extra={cooperations.length ? cooperations.length + ' 家' : undefined}>
          {cooperations.map((c) => {
            const agreements = own.filter((a) => a.supplierId === c.supplierId);
            return (
              <Item
                key={c.supplierId}
                mark={<UnitMark network={network} partyId={c.supplierId} />}
                first={unitName(network, c.supplierId)}
                second={agreements.length ? agreements.length + ' 份协议' : '没有在用的协议'}
                end={<StatusPill {...cooperationPill[c.state]} />}
                onClick={() => onSelect({ kind: 'supplier', id: c.supplierId })}
              />
            );
          })}
          {cooperations.length ? null : <p className="type-body text-idpxyz-breadcrumb">还没有供应商。建立合作后，就可以为它起草协议。</p>}
        </Card>
        {urgent.length ? (
          <Card icon={FileText} title="要跟进的协议" extra={urgent.length + ' 份'}>
            <AgreementItems network={network} agreements={urgent} withSupplier onSelect={onSelect} />
          </Card>
        ) : null}
      </Body>
    </>
  );
}

// ── 服务覆盖里的一格 ────────────────────────────────────────

const cooperationWords: Record<CooperationState, string> = { EFFECTIVE: '合作中', SCHEDULED: '合作还没开始', CANDIDATE: '合作待确认', ENDED: '合作已结束', NONE: '未合作' };

/** 一家主体的一个环节：签了谁、签到哪天；没签约或想再找一家时，有谁可承接、差哪一步。 */
function SegmentSide({ network, companyId, service, brought, mayWrite, onSelect, onClose, onAction, onDraft, onNewSupplier }: SideProps & { companyId: string; service: string }) {
  const company = companyById(network, companyId);
  const { agreements, past, candidates, through } = segmentOf(network, companyId, service, brought);
  const buyer = company?.short ?? (companyId || '没有登记签约主体');
  const mayAct = mayWrite && !!company && !company.closed;
  const noDraft = draftIssue(network, { companyId });
  const name = serviceName(service);
  /** 离签约还差哪一步，就给哪一步的按钮；别家主体正用着的照那份起草，条款不必重填。 */
  const step = ({ supplierId, cooperation, elsewhere }: SegmentCandidate): { label: string; action: SupplyAction } => {
    const parties = { supplierId, companyId, service };
    if (cooperation.state === 'CANDIDATE') return { label: '去确认', action: { kind: 'confirm', ...parties } };
    if (cooperation.state !== 'EFFECTIVE' && cooperation.state !== 'SCHEDULED') return { label: '建立合作', action: { kind: 'cooperate', ...parties } };
    return elsewhere ? { label: `照 ${elsewhere.record.objectId} 起草`, action: { kind: 'copy', key: elsewhere.key, companyId } } : { label: '起草协议', action: { kind: 'draft', ...parties } };
  };
  return (
    <>
      <Head
        mark={
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-idpxyz-border bg-idpxyz-editor text-idpxyz-accent">
            <PartyServiceIcon code={service} className="h-4 w-4" />
          </span>
        }
        title={`${buyer} 的${service ? name : '协议（未写明服务）'}`}
        status={<StatusPill {...segmentStanding(agreements)} />}
        meta={<span className="type-body text-idpxyz-breadcrumb">{(partyServiceCategoryHints as Record<string, string>)[service] ?? '这些协议的条款里没有写买的是哪项服务'}</span>}
        actions={
          mayAct ? (
            <Button size="sm" variant="outline" className={outline} disabled={!!noDraft} title={noDraft || undefined} onClick={() => onDraft({ companyId, service: service || undefined })}>
              起草协议
            </Button>
          ) : null
        }
        onClose={onClose}
      />
      <Body id="segment">
        <Card icon={FileText} title="协议" extra={agreements.length ? agreements.length + ' 份' : undefined}>
          <Few items={agreements} unit="份">
            {(a) => (
              <Item
                key={a.key}
                mark={<UnitMark network={network} partyId={a.supplierId} />}
                first={unitName(network, a.supplierId) || a.name}
                second={`${a.record.objectId} · ${a.endsAt ? '至 ' + endLabel(a.endsAt) : '长期有效'} · ${a.name}`}
                end={<AgreementPill a={a} />}
                onClick={() => onSelect({ kind: 'agreement', id: a.key })}
              />
            )}
          </Few>
          {agreements.length ? null : <p className="type-body text-idpxyz-breadcrumb">{buyer} 还没有{service ? name : ''}协议。</p>}
          {through.length ? (
            <p className="mt-2 type-body leading-5 text-idpxyz-text">
              {through
                .slice(0, 3)
                .map((t) => `${unitName(network, t.supplierId)}（${t.services.map(serviceName).join('、')}）`)
                .join('、')}
              {through.length > 3 ? ` 等 ${through.length} 家` : ''}
              已有协议在用，整票交给{through.length > 1 ? '其中一家' : '它'}时不必另找供应商。
            </p>
          ) : null}
        </Card>
        {service ? (
          <Card icon={Truck} title="可承接的供应商" extra={candidates.length ? candidates.length + ' 家' : undefined}>
            <Few items={candidates} unit="家">
              {(c) => {
                const { label, action } = step(c);
                const user = c.elsewhere ? companyById(network, c.elsewhere.companyId)?.short : undefined;
                return (
                  <div key={c.supplierId} className="sw-list-row">
                    <Item
                      mark={<UnitMark network={network} partyId={c.supplierId} />}
                      first={unitName(network, c.supplierId)}
                      second={[cooperationWords[c.cooperation.state], user ? `${user} 在用 ${c.elsewhere!.record.objectId}` : c.unlisted ? '没登记过这项服务' : ''].filter(Boolean).join(' · ')}
                      onClick={() => onSelect({ kind: 'supplier', id: c.supplierId })}
                    />
                    {mayAct ? (
                      <Button size="sm" variant="ghost" className="shrink-0 type-body text-idpxyz-accent" onClick={() => onAction(action)}>
                        {label}
                      </Button>
                    ) : null}
                  </div>
                );
              }}
            </Few>
            {candidates.length ? null : <p className="type-body text-idpxyz-breadcrumb">{agreements.length ? '没有别的供应商登记过这项服务。' : '还没有供应商登记过这项服务。'}</p>}
            <p className="mt-2 type-body leading-5 text-idpxyz-breadcrumb">
              名单取自往来单位登记的服务类型。
              {mayAct ? (
                <>
                  没列出的也可以起草；要引入新的，先
                  <button type="button" className="text-idpxyz-accent hover:underline" onClick={onNewSupplier}>
                    新增供应商
                  </button>
                  。
                </>
              ) : null}
            </p>
          </Card>
        ) : null}
        {past.length ? (
          <Card icon={History} title="历史协议" extra={past.length + ' 份'}>
            <AgreementItems network={network} agreements={past} withSupplier onSelect={onSelect} />
          </Card>
        ) : null}
      </Body>
    </>
  );
}

// ── 价格表 ──────────────────────────────────────────────────

function PlanSide({ data, network, plan, onSelect, onClose }: SideProps & { plan: string }) {
  const [planId, version] = plan.split('@');
  const users = network.agreements.filter((a) => a.plans.includes(plan));
  const cards = data.cards?.filter((c) => c.planId === planId && (!version || c.planVersion === version)) ?? null;
  const notes = [...new Set(users.flatMap((a) => (a.planNotes ? [a.planNotes[a.plans.indexOf(plan)]] : [])))].filter(Boolean);
  const status = cards === null ? { label: '没核对', tone: 'muted' as const } : !cards.length ? { label: '还没有这张价格表', tone: 'warn' as const } : notes.length ? { label: '要核对', tone: 'warn' as const } : { label: '已发布', tone: 'good' as const };
  return (
    <>
      <Head
        mark={
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-idpxyz-border bg-idpxyz-editor text-idpxyz-accent">
            <BadgeDollarSign aria-hidden size={16} />
          </span>
        }
        title={planId}
        status={<StatusPill {...status} />}
        meta={
          <Fact inline label="价格方式">
            {pricingMode(plan)}
            {version ? '，锁定 ' + version : '，跟随最新发布的一版'}
          </Fact>
        }
        onOpen={() => {
          window.location.hash = quotedPriceCardHash(planId, true);
        }}
        onClose={onClose}
      />
      <Body id="plan">
        <Card icon={BadgeDollarSign} title="已发布的版本">
          {cards === null ? (
            <p className="type-body text-idpxyz-breadcrumb">没能读到价格表，这个账号可能没有查看价格的权限。</p>
          ) : cards.length ? (
            <dl>
              {cards.map((card) => {
                const state = priceCardStatusLabel(priceCardStatus(card, new Date(data.now)));
                return (
                  <div key={card.planVersion + card.scope} className="flex items-center justify-between gap-3 py-1 type-body">
                    <dt className="min-w-0 truncate">
                      <span className="font-mono">{card.planVersion}</span> · {network.scopes.get(card.scope) ?? card.scope} · {startLabel(card.effectiveFrom).slice(0, 10)} 起
                    </dt>
                    <dd>
                      <StatusPill {...state} />
                    </dd>
                  </div>
                );
              })}
            </dl>
          ) : (
            <p className="type-body text-idpxyz-breadcrumb">
              还没有。发布时方向选采购，编号和业务范围跟协议写的一致，成本才算得出来。
              <a className={linkClass} href={quotedPriceCardHash(planId, true)}>
                去价格表
              </a>
            </p>
          )}
          {cards?.length && notes.length ? <p className="mt-2 type-body text-idpxyz-text">{notes.join('；')}</p> : null}
        </Card>
        <Card icon={FileText} title="引用它的协议" extra={users.length + ' 份'}>
          {users.map((a) => (
            <Item
              key={a.key}
              first={a.name}
              second={`${unitName(network, a.supplierId)} · ${companyById(network, a.companyId)?.short ?? a.companyId} · ${a.record.objectId}`}
              end={<span className="w-20 shrink-0"><ReadyBar steps={a.steps} /></span>}
              onClick={() => onSelect({ kind: 'agreement', id: a.key })}
            />
          ))}
        </Card>
      </Body>
    </>
  );
}
