// 「产品与渠道」右栏里看的几样：一个产品版本、还没发布的产品、一个渠道、一笔账号授权、一条产品渠道设置。树、对照与列表点开的是
// 同一份；要办的事都交给工作台（ChannelActs），这里不开表单。
import { useState, type ReactNode } from 'react';
import { FileClock } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { StatusPill } from '../../components/StatusPill';
import { useAnswer } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { listChannelAccountUseRevisions, listChannelProductRevisions, listProductChannelMappingRevisions, type ChannelAccountUseRecord, type ChannelProductRecord, type ProductChannelMappingRecord, type ServiceProductRecord } from './api';
import {
  besideWords,
  channelPill,
  linkPill,
  linkWhy,
  partyShort,
  productPill,
  productWork,
  scopeWords,
  settable,
  accountPill,
  versionKey,
  type ChannelCover,
  type ChannelLine,
  type ChannelLink,
  type ProductDraft,
  type ProductLine,
  type UseLine,
} from './channel-cover';
import { channelAccountUseHistoryOf, channelAccountUseStandingLabel, channelProductHistoryOf, channelProductStandingLabel, mappingHistoryOf, mappingStandingLabel } from './channel-product-rows';
import type { ChannelStep, ChannelStepKey } from './channel-readiness';
import { DeliveryConditionsCell } from './DeliveryConditionsCell';
import { DetailRow, statusWordBadge } from './detail-primitives';
import { dayText, untilText } from './party-network';
import { linkClass, Sheet } from './party-workspace-parts';
import { partyAnswersDomain } from './party-writes';
import { labelOf, serviceFormLabels, updateOrdinalLabel } from './presentation';
import type { ProductStart } from './product-form';
import { draftPill } from './publication-draft-flow';
import { RefLink } from './RefLink';
import type { NameDirectory } from './ref-links';
import { serviceProductDeliveryAbsentNote, serviceProductFollowOn } from './service-product-readiness';
import { predecessorFormOf } from './service-product-succession';
import { supplierWorkspaceHash } from './supplier-agreements-address';
import type { ClosureTarget } from './version-closure';
import { VersionDetailPanel, type DetailColumn } from './VersionDetailPanel';
import { versionHistoryOf } from './version-history';
import { versionInUse } from './version-in-use';
import { labelHash } from '../shipment-request/label-address';
import { versionObjectHash } from './version-object-address';
import { periodWords, versionPeriodText, versionStanding } from './version-period';
import type { NextStep } from './WorkspaceTree';

/** 树、对照、列表、右栏与菜单共用的一组动作。`…Next` 答接下来该办的一件：没有要办的、或这个人办不了的是 null。 */
export interface ChannelActs {
  mayWrite: boolean;
  productNext: (line: ProductLine) => NextStep | null;
  draftNext: (line: ProductLine, draft: ProductDraft) => NextStep | null;
  linkNext: (line: ProductLine, link: ChannelLink) => NextStep | null;
  /** 渠道差的那几样，各怎么补。 */
  stepNext: (channel: ChannelLine) => ReadonlyMap<ChannelStepKey, NextStep>;
  accountNext: (use: UseLine) => NextStep | null;
  show: (what: 'product' | 'channel' | 'use', id: string) => void;
  openProduct: (start: ProductStart) => void;
  fix: (line: ProductLine) => void;
  /** 改一个产品版本能走的渠道；`only` 是只改册上那一条设置。 */
  setChannels: (line: ProductLine, only?: string) => void;
  setProducts: (channel: ChannelLine) => void;
  editChannel: (channel: ChannelProductRecord) => void;
  grant: (channel: ChannelLine) => void;
  deactivate: (channel: ChannelProductRecord) => void;
  amend: (use: ChannelAccountUseRecord) => void;
  revoke: (use: ChannelAccountUseRecord) => void;
  /** 收得了尾的才有。 */
  closureOf: (record: ServiceProductRecord) => ClosureTarget | null;
  close: (target: ClosureTarget) => void;
}
interface PanelProps {
  cover: ChannelCover;
  directory: NameDirectory;
  acts: ChannelActs;
  onClose: () => void;
}

const muted = (text: string) => <span className="text-idpxyz-breadcrumb">{text}</span>;
const Next = ({ next }: { next: NextStep | null | undefined }) =>
  next ? (
    <button type="button" className="bp-next shrink-0" title={next.title} onClick={next.run}>
      {next.label}
    </button>
  ) : null;
const Act = ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
  <Button variant="outline" size="sm" className="type-body" onClick={onClick}>
    {children}
  </Button>
);
const Named = ({ children, title, onClick }: { children: ReactNode; title?: string; onClick: () => void }) => (
  <button type="button" className="max-w-full truncate text-left type-value text-idpxyz-accent hover:underline" title={title} onClick={onClick}>
    {children}
  </button>
);
const Heading = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <div className="mb-2 mt-4 flex min-h-7 items-center gap-2">
    <h3 className="min-w-0 flex-1 type-section font-semibold text-idpxyz-textBright">{children}</h3>
    {action}
  </div>
);
/** 先说现在怎样、为什么，办得了的那一件挨着。 */
const Standing = ({ pill, why, next }: { pill: { label: string; tone: 'good' | 'warn' | 'info' | 'bad' | 'muted' }; why: string; next?: NextStep | null }) => (
  <p className="flex items-start gap-2 type-value leading-5 text-idpxyz-text">
    <StatusPill label={pill.label} tone={pill.tone} />
    <span className="min-w-0 flex-1">{why}</span>
    <Next next={next} />
  </p>
);

export const ScopeCell = ({ cover, scope }: { cover: Pick<ChannelCover, 'scopes'>; scope: string }) => {
  const name = scopeWords(cover, scope);
  return (
    <span title={scope}>
      {name}
      {name === scope ? null : <span className="block font-mono type-caption text-idpxyz-breadcrumb">{scope}</span>}
    </span>
  );
};
/** 一格渠道：名称在上、编号在下；停用或没到时候的点明——设置里列着它，比价时它却不参加。 */
function ChannelCell({ cover, id }: { cover: ChannelCover; id: string }) {
  const record = cover.byChannel.get(id)?.record;
  const standing = record ? channelProductStandingLabel(record, new Date(cover.now)) : '查不到';
  return (
    <span className="block">
      {record?.name ?? id}
      {standing === '在用' ? null : <span className="ml-1.5 type-caption text-idpxyz-danger">{standing}</span>}
      {record ? <span className="block font-mono type-caption text-idpxyz-breadcrumb">{id}</span> : null}
    </span>
  );
}
const PartyCell = ({ id, directory }: { id: string | undefined; directory: NameDirectory }) => (id ? <RefLink kind="party" id={id} directory={directory} /> : muted('—'));

/** 一条登记的变更记录，和右栏此刻看着的那一笔；打开时看最新的。换一条由外面换 `key` 重来。 */
function useRevisions<Row extends { revision: number }>(kind: string, id: string, load: () => Promise<ApiResult<{ revisions: Row[] }>>, latest: Row) {
  const [revision, setRevision] = useState<number | null>(null);
  const { answer } = useAnswer([partyAnswersDomain, kind, id, 'revisions'], load);
  const chain = answer?.kind === 'outcome' ? answer.body.revisions : null;
  const row = (revision === null ? undefined : chain?.find((r) => r.revision === revision)) ?? latest;
  return {
    chain,
    row,
    past: row.revision !== latest.revision,
    panel: {
      row,
      currentVersion: (r: Row) => String(r.revision),
      onSelectVersion: (version: string) => setRevision(Number(version)),
      emptyHistoryNote: answer === null ? '正在读取变更记录…' : '没能读到变更记录，稍后重新打开再看。',
    },
  };
}
const ordinal = (what: string, revision: number, past: boolean) => `${what} · ${updateOrdinalLabel(revision)}${past ? '，不是现在用的' : ''}`;

// ── 产品 ────────────────────────────────────────────────────

/** 同一个产品在办的几份审批稿：到哪一步了，接着办哪一样。 */
function Drafts({ line, drafts, acts }: { line: ProductLine; drafts: readonly ProductDraft[]; acts: ChannelActs }) {
  return (
    <ul className="rounded-lg border border-idpxyz-border">
      {drafts.map((d) => {
        const pill = draftPill(d);
        return (
          <li key={d.version} className="sw-list-item !px-3">
            <span className="min-w-0 flex-1">
              <span className="block type-value text-idpxyz-textBright">{d.version}</span>
              <span className="block type-caption leading-4 text-idpxyz-breadcrumb">{[`${dayText(d.startsAt)} 起，${untilText(d.endsAt)}`, d.returnReason && `退回：${d.returnReason}`].filter(Boolean).join(' · ')}</span>
            </span>
            <StatusPill label={pill.label} tone={pill.tone} />
            {acts.mayWrite && d.status === 'PENDING_APPROVAL' && d.readable ? (
              <button type="button" className="bp-next shrink-0" title="改了再提交，还是这一版" onClick={() => acts.openProduct({ kind: 'revise', key: line.key, version: d.version })}>
                改稿
              </button>
            ) : null}
            <Next next={acts.draftNext(line, d)} />
          </li>
        );
      })}
    </ul>
  );
}

function Links({ cover, line, acts }: { cover: ChannelCover; line: ProductLine; acts: ChannelActs }) {
  const setting = acts.mayWrite && settable(line) && productWork(line, cover.now)?.kind !== 'channels';
  return (
    <>
      <Heading action={setting ? <Act onClick={() => acts.setChannels(line)}>设渠道</Act> : null}>能走的渠道</Heading>
      {line.links.length ? (
        <ul className="rounded-lg border border-idpxyz-border">
          {line.links.map((link) => {
            const { channel } = link;
            return (
              <li key={link.key} className="sw-list-item !px-3">
                <span className="min-w-0 flex-1">
                  {channel.record ? <Named onClick={() => acts.show('channel', channel.id)}>{channel.name}</Named> : <span className="block truncate font-mono type-value">{channel.id}</span>}
                  <span className="block type-caption leading-4 text-idpxyz-breadcrumb">{[channel.providerId && partyShort(cover.book, channel.providerId), linkWhy(link)].filter(Boolean).join(' · ')}</span>
                </span>
                <StatusPill label={linkPill(link).label} tone={linkPill(link).tone} />
                <Next next={acts.linkNext(line, link)} />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="type-body text-idpxyz-breadcrumb">{line.state === 'unread' ? '产品渠道设置这会儿读不到。' : line.state === 'own' ? '自己的网络从头送到尾，不用设；末端要交给渠道送的，也可以设。' : '一个都还没有。'}</p>
      )}
    </>
  );
}

/** 这一版的几格，右栏与整页看的是同一份。`called` 是这一版自己没登名称时照哪个叫；`fix` 是去补名称和形态，办不了的人没有。 */
export function productColumns({ pool, record, called, scope, fix }: { pool: readonly ServiceProductRecord[]; record: ServiceProductRecord; called: string; scope: ReactNode; fix?: () => void }): DetailColumn<ServiceProductRecord>[] {
  const before = predecessorFormOf(record, pool);
  const named = !!record.displayName;
  const mend = (
    <button type="button" className={linkClass + ' ml-2'} onClick={fix}>
      {record.form ? '补名称' : named ? '登形态' : '补名称和形态'}
    </button>
  );
  return [
    {
      id: 'form',
      header: '服务形态',
      render: (row) =>
        row.form ? (
          labelOf(serviceFormLabels, row.form)
        ) : (
          <>
            {muted('还没登，接单时选不了它')}
            {before ? <span className="block type-caption text-idpxyz-breadcrumb">{`${before.version} 登的是${labelOf(serviceFormLabels, before.form)}`}</span> : null}
            {named && fix ? mend : null}
          </>
        ),
    },
    ...(named
      ? []
      : [
          {
            id: 'name',
            header: '名称',
            render: () => (
              <>
                {muted(called === record.objectId ? '还没登，别处只看得到编号' : `这一版还没登，照前一版叫「${called}」`)}
                {fix ? mend : null}
              </>
            ),
          },
        ]),
    { id: 'code', header: '产品编号', render: (row) => <span className="font-mono">{row.objectId}</span> },
    { id: 'scope', header: '业务范围', render: () => scope },
    { id: 'effective', header: '有效期', render: (row) => versionPeriodText(row.effectiveStartsAt, row.effectiveEndsAt, row) },
    { id: 'delivery', header: '交付条件', render: (row) => <DeliveryConditionsCell conditions={row.deliveryConditions} absentNote={serviceProductDeliveryAbsentNote} /> },
    {
      id: 'follow-on',
      header: '引用这一版',
      render: () => (
        <>
          <a className={linkClass} href={serviceProductFollowOn.hash}>
            {serviceProductFollowOn.label}
          </a>
          <span className="block type-caption text-idpxyz-breadcrumb">{serviceProductFollowOn.note}</span>
        </>
      ),
    },
    { id: 'published', header: '发布时间', render: (row) => formatInstant(row.publishedAt) },
  ];
}

export function ProductPanel({ cover, line, acts, onClose }: Omit<PanelProps, 'directory'> & { line: ProductLine }) {
  const { record } = line;
  if (!record) return <DraftPanel {...{ cover, line, acts, onClose }} />;
  const pool = cover.products.flatMap((p) => p.record ?? []);
  const live = line.stage !== 'past';
  const target = acts.mayWrite ? acts.closureOf(record) : null;
  const drafts = line.draft ? [line.draft, ...line.rivals] : [];
  const columns = productColumns({ pool, record, called: line.name, scope: <ScopeCell cover={cover} scope={record.scope} />, fix: acts.mayWrite && live ? () => acts.fix(line) : undefined });
  return (
    <VersionDetailPanel<ServiceProductRecord>
      row={record}
      columns={columns}
      title={() => ({ objectId: line.name, version: record.version })}
      subtitle={(row) => `服务产品 · ${row.form ? labelOf(serviceFormLabels, row.form) : '服务形态还没登'}`}
      lead={
        <section className="mb-3">
          <Standing pill={productPill(line)} why={line.why} next={live ? acts.productNext(line) : null} />
          {line.ending ? <p className="mt-1.5 type-body text-[color:var(--ds-status-warning-fg)]">{line.ending}，到期以后接不了新单</p> : null}
          {drafts.length ? (
            <>
              <Heading>{besideWords(line)}</Heading>
              <Drafts {...{ line, drafts, acts }} />
            </>
          ) : null}
          {live ? <Links {...{ cover, line, acts }} /> : null}
        </section>
      }
      technical={(row) => [
        { label: '产品编号', value: row.objectId },
        { label: '版本号', value: row.version },
        { label: '业务范围编号', value: row.scope },
        { label: '服务形态码', value: row.form ?? '' },
      ]}
      status={versionStanding}
      history={(row) => versionHistoryOf(pool, row)}
      currentVersion={(row) => row.version}
      onSelectVersion={(version) => acts.show('product', versionKey({ objectId: record.objectId, version }))}
      readOnly={!acts.mayWrite}
      onOpenObjectPage={() => {
        window.location.hash = versionObjectHash('service-products', record.objectId, record.version);
      }}
      actions={() => (
        <>
          <Act onClick={() => acts.openProduct({ kind: 'next', key: line.key })}>出新版</Act>
          {target ? <Act onClick={() => acts.close(target)}>收尾…</Act> : null}
        </>
      )}
      onClose={onClose}
    />
  );
}

/** 一版都还没发布的产品：只有审批稿，册上还查不到它。 */
function DraftPanel({ cover, line, acts, onClose }: Omit<PanelProps, 'directory'> & { line: ProductLine }) {
  const draft = line.draft!;
  const text = (value: string, absent: string) => (value ? value : muted(draft.readable ? absent : '这份稿的内容没读到'));
  return (
    <Sheet icon={FileClock} title={line.name} intro={`${line.objectId} ${line.version}，还没发布`} onClose={onClose}>
      <div className="pb-5">
        <Standing pill={productPill(line)} why={line.why} />
        <Heading>审批到哪了</Heading>
        <Drafts {...{ line, acts }} drafts={[draft, ...line.rivals]} />
        <Heading>稿里写的</Heading>
        <dl>
          <DetailRow label="名称">{text(draft.name, '没有写，发布以后再登')}</DetailRow>
          <DetailRow label="服务形态">{text(draft.form && labelOf(serviceFormLabels, draft.form), '没有写，发布以后再登')}</DetailRow>
          <DetailRow label="业务范围">
            <ScopeCell cover={cover} scope={draft.scope} />
          </DetailRow>
          <DetailRow label="有效期">{periodWords(draft.startsAt, draft.endsAt)}</DetailRow>
          {draft.references.length ? <DetailRow label="关联的对象">{draft.references.map((r) => `${r.kind} ${r.objectId}`).join('、')}</DetailRow> : null}
          <DetailRow label="交付条件">
            <DeliveryConditionsCell conditions={draft.deliveryConditions && { ...draft.deliveryConditions, declaredAt: '' }} absentNote={serviceProductDeliveryAbsentNote} />
          </DetailRow>
        </dl>
      </div>
    </Sheet>
  );
}

// ── 渠道 ────────────────────────────────────────────────────

const stepTone = { ready: 'good', missing: 'warn', unread: 'muted' } as const;
const stepWord = { ready: '有了', missing: '还差', unread: '没读到' } as const;
const stepLink = (step: ChannelStep, channel: ChannelLine) => {
  if (step.state !== 'ready') return null;
  if (step.key === 'agreement') return { label: '看协议', hash: supplierWorkspaceHash(channel.providerId) };
  return step.key === 'sourcing' ? { label: '看怎么选', hash: labelHash({ show: 'channels', keyword: channel.id }) } : null;
};

/** 出面单要的四样逐条摆：有没有、是什么，缺的那一样给一个去补的地方。 */
function Readiness({ cover, channel, acts }: { cover: ChannelCover; channel: ChannelLine; acts: ChannelActs }) {
  const nexts = acts.stepNext(channel);
  const products = channel.products.filter((p) => p.stage !== 'past');
  // 一笔有效的都没有时，到期的那几笔也列：续一下就行。
  const lapsed = channel.steps.some((s) => s.key === 'authorization' && s.state === 'missing');
  const uses = channel.uses.filter((u) => ['now', 'later'].includes(u.stage) || (lapsed && u.stage === 'past'));
  const about = (step: ChannelStep): ReactNode => {
    if (step.key === 'mapping' && products.length)
      return products.map((p) => (
        <Named key={p.key} onClick={() => acts.show('product', p.key)}>
          {p.name} {p.version}
        </Named>
      ));
    if (step.key === 'authorization' && uses.length)
      return uses.map((u) => {
        const pill = accountPill(u);
        return (
          <span key={u.id} className="flex w-full items-center gap-2">
            <span className="min-w-0 flex-1">
              <Named onClick={() => acts.show('use', u.id)}>{u.record.account}</Named>
              <span className="block type-caption leading-4 text-idpxyz-breadcrumb">
                给 {partyShort(cover.book, u.record.grantee)} 用，{untilText(Number.isFinite(u.endsAt) ? new Date(u.endsAt).toISOString() : undefined)}
              </span>
              <span className="block type-caption leading-4 text-idpxyz-breadcrumb">{scopeWords(cover, u.record.scope)}</span>
            </span>
            {pill.label === '有效' ? null : <StatusPill label={pill.label} tone={pill.tone} />}
            {nexts.get('authorization')?.label === '续账号' ? null : <Next next={acts.accountNext(u)} />}
          </span>
        );
      });
    return <span className="type-body leading-5 text-idpxyz-text">{step.text}</span>;
  };
  return (
    <ul className="mt-3 rounded-lg border border-idpxyz-border">
      {channel.steps.map((step) => {
        const link = stepLink(step, channel);
        const more = acts.mayWrite && step.state === 'ready' && channel.stage !== 'past';
        return (
          <li key={step.key} className="border-b border-idpxyz-border px-3 py-2.5 last:border-b-0">
            <span className="flex min-h-6 items-center gap-2">
              <StatusPill label={stepWord[step.state]} tone={stepTone[step.state]} />
              <span className="min-w-0 flex-1 type-value font-medium text-idpxyz-textBright">{step.label}</span>
              {link ? (
                <a className={linkClass + ' px-[7px]'} href={link.hash}>
                  {link.label}
                </a>
              ) : null}
              {more && step.key === 'mapping' ? <Next next={{ label: '设产品', title: '哪些产品能走它', run: () => acts.setProducts(channel) }} /> : null}
              {more && step.key === 'authorization' ? <Next next={{ label: '再登一个', title: '再登一个能在这个渠道上用的账号', run: () => acts.grant(channel) }} /> : null}
              <Next next={nexts.get(step.key)} />
            </span>
            <span className="mt-1 flex flex-col items-start gap-1">{about(step)}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function channelColumns(cover: ChannelCover, directory: NameDirectory): DetailColumn<ChannelProductRecord>[] {
  return [
    { id: 'standing', header: '状态', render: (row) => statusWordBadge(channelProductStandingLabel(row, new Date(cover.now))) },
    { id: 'provider', header: '渠道服务方', render: (row) => <PartyCell id={row.providerPartyId} directory={directory} /> },
    { id: 'carrier', header: '标称承运商', render: (row) => <PartyCell id={row.carrierPartyId} directory={directory} /> },
    { id: 'effective', header: '有效期', render: (row) => periodWords(row.effectiveStartsAt, row.effectiveEndsAt) },
  ];
}
export function ChannelPanel({ cover, directory, channel, acts, onClose }: PanelProps & { channel: ChannelLine }) {
  const latest = channel.record!;
  const { chain, past, panel } = useRevisions('channel-product', channel.id, () => listChannelProductRevisions(channel.id), latest);
  return (
    <VersionDetailPanel<ChannelProductRecord>
      {...panel}
      columns={channelColumns(cover, directory)}
      title={(row) => ({ objectId: row.name, version: row.channelProductId })}
      subtitle={(row) => ordinal('渠道产品', row.revision, past)}
      // 看旧的一笔时不说能不能出单：那一段说的是现在，套在旧内容上会读错。
      lead={
        past ? undefined : (
          <section className="mb-3">
            <Standing pill={channelPill(channel)} why={channel.why || '四样都齐了，下单比价会选它'} />
            <Readiness {...{ cover, channel, acts }} />
          </section>
        )
      }
      technical={(row) => [
        { label: '渠道产品编号', value: row.channelProductId },
        { label: '修订号', value: String(row.revision) },
        { label: '来源单据', value: row.basis },
        { label: '登记时间', value: formatInstant(row.registeredAt) },
      ]}
      history={() => (chain ? channelProductHistoryOf(chain, directory) : [])}
      readOnly={!acts.mayWrite}
      actions={() => (
        <>
          <Act onClick={() => acts.editChannel(latest)}>修改</Act>
          {latest.effectiveEndsAt ? null : <Act onClick={() => acts.deactivate(latest)}>停用…</Act>}
        </>
      )}
      onClose={onClose}
    />
  );
}

// ── 账号授权 ────────────────────────────────────────────────

export function accountColumns(cover: ChannelCover, directory: NameDirectory): DetailColumn<ChannelAccountUseRecord>[] {
  const now = new Date(cover.now);
  return [
    { id: 'channel', header: '渠道', render: (row) => <ChannelCell cover={cover} id={row.channel} /> },
    { id: 'account', header: '账号', render: (row) => <span className="font-mono">{row.account}</span> },
    {
      id: 'standing',
      header: '状态',
      render: (row) => (
        <span className="flex flex-col items-start gap-1">
          {statusWordBadge(channelAccountUseStandingLabel(row, now))}
          {row.revokedAt ? (
            <span className="type-caption text-idpxyz-breadcrumb">
              {formatInstant(row.revokedAt)} {Date.parse(row.revokedAt) > cover.now ? '起撤销' : '撤销'}
            </span>
          ) : null}
        </span>
      ),
    },
    { id: 'grantee', header: '我们哪家公司用', render: (row) => <PartyCell id={row.grantee} directory={directory} /> },
    { id: 'grantor', header: '账号由谁提供', render: (row) => <PartyCell id={row.grantor} directory={directory} /> },
    { id: 'scope', header: '业务范围', render: (row) => <ScopeCell cover={cover} scope={row.scope} /> },
    { id: 'effective', header: '有效期', render: (row) => periodWords(row.effectiveStartsAt, row.effectiveEndsAt) },
  ];
}
export function AccountPanel({ cover, directory, use, acts, onClose }: PanelProps & { use: UseLine }) {
  const latest = use.record;
  const channel = cover.byChannel.get(latest.channel);
  const { chain, past, panel } = useRevisions('channel-account-use', use.id, () => listChannelAccountUseRevisions(use.id), latest);
  const [, ...columns] = accountColumns(cover, directory);
  return (
    <VersionDetailPanel<ChannelAccountUseRecord>
      {...panel}
      columns={[
        { id: 'channel', header: '渠道', render: (row) => (channel?.record ? <Named onClick={() => acts.show('channel', channel.id)}>{channel.name}</Named> : row.channel) },
        ...columns,
        { id: 'published', header: '对方给出授权', render: (row) => formatInstant(row.publishedAt) },
        ...(latest.revokedAt ? [{ id: 'revocation', header: '撤销依据', render: (row: ChannelAccountUseRecord) => row.revocationBasis ?? muted('没有撤销') }] : []),
      ]}
      title={(row) => ({ objectId: row.account, version: row.authorizationId })}
      subtitle={(row) => ordinal('账号使用授权', row.revision, past)}
      technical={(row) => [
        { label: '授权编号', value: row.authorizationId },
        { label: '修订号', value: String(row.revision) },
        { label: '登记时间', value: formatInstant(row.registeredAt) },
      ]}
      history={() => (chain ? channelAccountUseHistoryOf(chain) : [])}
      // 撤销过的没有下一笔：服务端不收，按钮也不摆。
      readOnly={!acts.mayWrite || latest.status === 'REVOKED'}
      actions={() => (
        <>
          <Act onClick={() => acts.amend(latest)}>改有效期</Act>
          <Act onClick={() => acts.revoke(latest)}>撤销…</Act>
        </>
      )}
      onClose={onClose}
    />
  );
}

// ── 产品渠道设置 ────────────────────────────────────────────

/** 一条设置的几格，产品那一格由摆它的地方自己给。 */
export function mappingColumns(cover: ChannelCover): DetailColumn<ProductChannelMappingRecord>[] {
  // 产品版本让位以后，它的设置跟着用不上了，哪怕设置自己没有结束时间：照已结束说，并点明是随哪一版结束的。
  const over = (row: ProductChannelMappingRecord) => {
    const version = cover.byProduct.get(versionKey({ objectId: row.productObjectId, version: row.productVersionLabel }))?.record;
    return version !== undefined && !versionInUse(version, new Date(cover.now));
  };
  return [
    {
      id: 'standing',
      header: '状态',
      render: (row) => (
        <span className="flex flex-col items-start gap-1">
          {statusWordBadge(over(row) ? '已结束' : mappingStandingLabel(row, new Date(cover.now)))}
          {over(row) ? <span className="type-caption text-idpxyz-breadcrumb">产品 {row.productVersionLabel} 已停用</span> : null}
        </span>
      ),
    },
    {
      id: 'channels',
      header: '可走的渠道',
      // 空数组是登记的人明说「没有可走的渠道」，如实写出来而不是留白。
      render: (row) =>
        row.channels.length ? (
          <span className="flex flex-col gap-1">
            {row.channels.map((id) => (
              <ChannelCell key={id} cover={cover} id={id} />
            ))}
          </span>
        ) : (
          muted('没有可走的渠道')
        ),
    },
    { id: 'effective', header: '有效期', render: (row) => periodWords(row.effectiveStartsAt, row.effectiveEndsAt) },
    { id: 'registered-at', header: '登记时间', render: (row) => formatInstant(row.registeredAt) },
  ];
}
export function MappingPanel({ cover, directory, mapping, acts, onClose }: PanelProps & { mapping: ProductChannelMappingRecord }) {
  const line = cover.byProduct.get(versionKey({ objectId: mapping.productObjectId, version: mapping.productVersionLabel }));
  const { chain, past, panel } = useRevisions('product-channel-mapping', mapping.mappingId, () => listProductChannelMappingRevisions(mapping.mappingId), mapping);
  return (
    <VersionDetailPanel<ProductChannelMappingRecord>
      {...panel}
      columns={[
        { id: 'product', header: '服务产品', render: (row) => (line ? <Named onClick={() => acts.show('product', line.key)}>{`${line.name} ${line.version}`}</Named> : `${row.productObjectId} ${row.productVersionLabel}`) },
        ...mappingColumns(cover),
      ]}
      title={(row) => ({ objectId: directory.serviceProducts.get(row.productObjectId) ?? row.productObjectId, version: row.productVersionLabel })}
      subtitle={(row) => ordinal('产品渠道设置', row.revision, past)}
      technical={(row) => [
        { label: '设置编号', value: row.mappingId },
        { label: '修订号', value: String(row.revision) },
        { label: '产品编号', value: row.productObjectId },
        { label: '来源单据', value: row.basis },
      ]}
      history={() => (chain ? mappingHistoryOf(chain, (id) => cover.byChannel.get(id)?.name ?? id) : [])}
      readOnly={!acts.mayWrite || !line || !settable(line)}
      actions={() => <Act onClick={() => acts.setChannels(line!, mapping.mappingId)}>修改</Act>}
      onClose={onClose}
    />
  );
}
