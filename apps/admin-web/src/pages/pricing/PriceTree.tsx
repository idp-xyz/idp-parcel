// 「价格表」左边那一棵：给客户的价按范围分，供应商的价按供应商分，底下是价卡和它的各版。
import { BadgeDollarSign, FileQuestion, Handshake, MapPin, PackageMinus, Truck, type LucideIcon } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { dayText, untilText } from '../party/party-network';
import { Two } from '../party/party-workspace-parts';
import { Pair, Quiet, toneText, WorkspaceTree, type LineLook, type NextStep, type TreeColumn, type TreeStage } from '../party/WorkspaceTree';
import type { PlanGroup, PlanLine, Side } from './price-book';
import { clashText } from './price-card-closure';
import { priceCardStatus, priceCardStatusLabel } from './price-card-content';
import { priceCardDraftStatusLabels } from './price-card-import';
import { priceCardPeriodEnd } from './price-card-list';
import type { PriceRow } from './price-rows';
import { servedProductsText } from './service-products';

type Tone = 'good' | 'info' | 'warn' | 'bad' | 'muted';
export const sideNames: Record<Side, string> = { SELL: '给客户的价', BUY: '供应商的价', INTERNAL: '内部结算价', '': '内容还没填对的' };
const sideIcons: Record<Side, LucideIcon> = { SELL: Handshake, BUY: Truck, INTERNAL: BadgeDollarSign, '': FileQuestion };

/** 协议或合同等着的那一张：录了没发布的看不到时，只说得出还没发布。 */
export const missingWord = (seesDrafts: boolean) => (seesDrafts ? '还没登' : '还没发布');

/** 一张价卡此刻差哪一步，和为什么。 */
function planPill(line: PlanLine, now: number, person: (reference: string) => string, seesDrafts: boolean): { label: string; tone: Tone; why: string } {
  const at = (status: string) => line.drafts.find((d) => d.status === status);
  switch (line.state) {
    case 'missing':
      return { label: missingWord(seesDrafts), tone: 'warn', why: line.planId ? '协议等着它算成本' : '合同写了从这个范围取价' };
    case 'problem': {
      const draft = at('DRAFT')!;
      const left = line.endsAt === Infinity ? '' : `，现在的到 ${untilText(new Date(line.endsAt).toISOString()).replace(/^到 /, '')}`;
      return { label: '草稿没填对', tone: 'warn', why: `${draft.plan.version} 有 ${draft.problems?.length ?? 0} 处要改${line.record ? left : ''}` };
    }
    case 'approve': {
      const draft = at('VALIDATED')!;
      return { label: '等批准', tone: 'info', why: `${draft.plan.version}，${person(draft.submitter)} 录入` };
    }
    case 'publish': {
      const draft = at('APPROVED')!;
      return { label: '待发布', tone: 'info', why: `${draft.plan.version}${draft.approver ? `，${person(draft.approver)} 批准` : ''}` };
    }
    case 'broken':
      return { label: '协议用不上', tone: 'bad', why: line.users.find((u) => u.trouble)!.trouble };
    case 'yield':
      return { label: '旧版没让位', tone: 'warn', why: clashText(line.clash!, new Date(now)) };
    case 'ending': {
      if (line.endsAt <= now) return { label: '已经到期', tone: 'bad', why: '合同还从这个范围取价，没有新版接上' };
      const days = Math.max(1, Math.ceil((line.endsAt - now) / 86400000));
      return { label: `${days} 天后到期`, tone: 'warn', why: '还没有新版接上' };
    }
    case 'using':
      return { label: '在用', tone: 'good', why: line.record!.planVersion };
    case 'later':
      return { label: '还没开始', tone: 'info', why: `${line.record!.planVersion}，${dayText(line.record!.effectiveFrom)} 起` };
    default:
      return line.record ? { label: '不用了', tone: 'muted', why: `${line.record.planVersion} ${priceCardStatusLabel(priceCardStatus(line.record, new Date(now))).label}` } : { label: '撤下了', tone: 'muted', why: '' };
  }
}

const columnsAt = (width: number): (TreeColumn & { key: 'use' | 'period' | 'state' })[] => [
  ...(width >= 760 ? [{ key: 'use' as const, header: '谁在用', width: width >= 1080 ? 210 : 176 }] : []),
  ...(width >= 920 ? [{ key: 'period' as const, header: '有效期', width: 148 }] : []),
  { key: 'state', header: '到哪一步', width: width >= 1040 ? 250 : width >= 560 ? 200 : 150 },
];

const Tile = ({ icon: Icon }: { icon: LucideIcon }) => (
  <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-idpxyz-hover text-idpxyz-breadcrumb">
    <Icon className="h-3.5 w-3.5" />
  </span>
);

export function PriceTree({
  rows,
  count,
  width,
  now,
  groupName,
  person,
  known,
  nextOf,
  liftOf,
  drag,
  ...rest
}: TreeStage & {
  rows: readonly PriceRow[];
  count: number;
  width: number;
  now: number;
  groupName: (group: PlanGroup) => string;
  person: (reference: string) => string;
  /** 协议、合同两本读到了没有：没读到就不说「没有人用」。 */
  known: { agreements: boolean; contracts: boolean; drafts: boolean };
  current: string | null;
  selected: string | null;
  nextOf: (row: PriceRow) => NextStep | null;
  /** 照着它能录另一张的，拿得起来。 */
  liftOf: (row: PriceRow) => LineLook['lift'];
  drag: { view: { over: string | null } | null; verdictAt: (place: string) => { tone: string } | null };
  onPick: (row: PriceRow) => void;
  onToggle: (row: PriceRow) => void;
  onMenu: (row: PriceRow, x: number, y: number) => void;
}) {
  const columns = columnsAt(width);
  const look = (row: PriceRow): LineLook => {
    const next = nextOf(row);
    if (row.kind === 'side')
      return {
        kind: 'group',
        selectable: false,
        name: (
          <span className="flex min-w-0 items-center gap-2">
            <Tile icon={sideIcons[row.side]} />
            <b className="truncate font-semibold text-idpxyz-textBright">{sideNames[row.side]}</b>
            <span className="shrink-0 type-body text-idpxyz-breadcrumb">{row.count} 张</span>
          </span>
        ),
        words: null,
        next,
      };
    if (row.kind === 'group') {
      const { group } = row;
      const buyers = group.contracts.length;
      const words =
        group.kind === 'idle' ? '没有在用的协议约定它们，不会按它们算成本' : group.kind === 'unclear' ? '导入时没通过检查，还看不出给谁用' : row.side === 'SELL' && known.contracts ? (buyers ? `${buyers} 份合同按这里取价` : '还没有合同按这里取价') : '';
      return {
        kind: 'supplier',
        selectable: false,
        name: (
          <span className="flex min-w-0 items-center gap-2" title={groupName(group)}>
            {group.kind === 'idle' ? <PackageMinus aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" /> : row.side !== 'BUY' && group.ids[0] ? <MapPin aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" /> : null}
            <span className="truncate font-medium text-idpxyz-textBright">{groupName(group)}</span>
          </span>
        ),
        words: words ? <Quiet>{words}</Quiet> : null,
        next,
      };
    }
    if (row.kind === 'plan') {
      const { line } = row;
      const pill = planPill(line, now, person, known.drafts);
      const verdict = drag.view ? drag.verdictAt(line.key) : null;
      return {
        kind: 'agreement',
        selectable: true,
        folds: true,
        marks: { 'data-place': line.key },
        lift: liftOf(row),
        drop: verdict ? verdict.tone + (drag.view?.over === line.key ? ' over' : '') : undefined,
        name: line.planId ? <Two first={line.planId} second={line.record ? `现在 ${line.record.planVersion}${line.versions.length > 1 ? ` · 共 ${line.versions.length} 版` : ''}` : line.drafts.length ? `草稿 ${line.drafts[0].plan.version}` : line.users.length ? '协议里写着的编号' : `撤下的 ${line.withdrawn[0]?.plan.version ?? ''}`} title={line.planId} /> : <Two first="还没有售价卡" second="录入时再定编号" />,
        cell: (column) =>
          column === 'use' ? (
            <Users line={line} known={known.agreements} />
          ) : column === 'period' ? (
            line.record ? <Pair first={untilText(priceCardPeriodEnd(line.record)?.at)} second={`${dayText(line.record.effectiveFrom)} 起`} /> : <Quiet>—</Quiet>
          ) : (
            <State {...pill} />
          ),
        next,
      };
    }
    if (row.kind === 'draft') {
      const { draft } = row;
      const label = priceCardDraftStatusLabels[draft.status] ?? draft.status;
      return {
        kind: 'draft',
        selectable: true,
        marks: { 'data-past': draft.status === 'WITHDRAWN' ? '' : undefined },
        name: <Two first={draft.plan.version} second={draft.sourceOrigin === 'FORM' ? '页面录入' : draft.sourceFile.name} />,
        cell: (column) =>
          column === 'state' ? <State label={label} tone={draft.status === 'WITHDRAWN' ? 'muted' : draft.status === 'DRAFT' ? 'warn' : 'info'} why={draft.withdrawalReason ?? `${person(draft.submitter)} 录入`} /> : column === 'period' && draft.content ? <Pair first={untilText(draft.content.endsAt)} second={`${dayText(draft.content.startsAt)} 起`} /> : null,
        next,
      };
    }
    const status = priceCardStatusLabel(priceCardStatus(row.card, new Date(now)));
    return {
      kind: 'version',
      selectable: true,
      lift: liftOf(row),
      marks: { 'data-past': status.tone === 'muted' ? '' : undefined },
      name: <Two first={row.card.planVersion} second={`${dayText(row.card.registeredAt)} 发布`} />,
      cell: (column) => (column === 'state' ? <State label={status.label} tone={status.tone} why="" /> : column === 'period' ? <Pair first={untilText(priceCardPeriodEnd(row.card)?.at)} second={`${dayText(row.card.effectiveFrom)} 起`} /> : null),
      next,
    };
  };
  return (
    <WorkspaceTree
      {...rest}
      label="价卡"
      nameWidth={240}
      endWidth={108}
      heading={
        <>
          价卡
          {count ? <span className="whitespace-nowrap text-idpxyz-text">{count} 张</span> : null}
        </>
      }
      {...{ rows, columns, look }}
    />
  );
}

const State = ({ label, tone, why }: { label: string; tone: Tone; why: string }) => (
  <span className="flex min-w-0 flex-col items-start gap-0.5" title={why || undefined}>
    <StatusPill label={label} tone={tone} />
    {why ? <span className="block max-w-full truncate type-caption leading-4 text-idpxyz-breadcrumb">{why}</span> : null}
  </span>
);

function Users({ line, known }: { line: PlanLine; known: boolean }) {
  if (line.side !== 'BUY') {
    const products = line.record ? servedProductsText(line.record.direction, line.record.serviceProducts) : null;
    return products ? <Quiet>{products}</Quiet> : <Quiet>—</Quiet>;
  }
  const [first, ...others] = [...line.users].sort((a, b) => Number(!!b.trouble) - Number(!!a.trouble));
  if (!first) return known ? <Quiet>没有协议用它</Quiet> : <Quiet>没有读到协议</Quiet>;
  const code = first.agreement.objectId;
  return (
    <Pair
      first={first.agreement.profile?.name || code}
      second={<span className={first.trouble ? toneText.bad : ''}>{[first.trouble || (first.pin ? `锁定 ${first.pin}` : '跟着价卡调价'), others.length ? `另有 ${others.length} 份` : ''].filter(Boolean).join(' · ')}</span>}
      title={line.users.map((u) => `${u.agreement.objectId} ${u.agreement.version} ${u.trouble || (u.pin ? `锁定 ${u.pin}` : '跟着价卡调价')}`).join('\n')}
    />
  );
}
