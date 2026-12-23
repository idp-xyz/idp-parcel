// 「审批与发布」：一份稿此刻轮到谁、办哪一步，改了上一版哪几样，要改内容去哪一页。纯逻辑，node:test 直接跑。
import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';
import { operatorKeyOf } from '../my-work/work-queues';
import { agreementStartHash } from './agreement-detail-view';
import type { CommercialPolicyKind } from './api';
import { channelAskHash, channelViewHash } from './channel-workspace-address';
import { policiesHash } from './commercial-policies-address';
import { readCommercialVersionNumbering } from './commercial-version-api';
import { dayText, untilText } from './party-network';
import { publicationBodySummary } from './publication-body-summary';
import { readPublicationDraft, type CommercialObjectKindName, type CommercialPublicationPayload, type PublicationDraftRecord } from './publication-draft-api';
import { publicationKindLabels, type PublicationFact } from './publication-summary';
import { nameWithId, type NameDirectory } from './ref-links';
import { payloadOfDraft } from './rule-form';

/** 一份稿停在哪一步。前四种要人动手，后三种只是等着。 */
export type DraftStage = 'approve' | 'publish' | 'revise' | 'unreadable' | 'others' | 'day' | 'release';
export const stageLabels: Record<DraftStage, string> = {
  approve: '等你批准',
  publish: '批过了，可以发布',
  revise: '退回了，要修改',
  unreadable: '内容读不出',
  others: '等同事批准',
  day: '没到开始的日子',
  release: '批过了，等同事发布',
};
const stageOrder: readonly DraftStage[] = ['approve', 'publish', 'revise', 'unreadable', 'others', 'day', 'release'];

export interface Standing {
  /** 登录的是谁；认不出是 null，那时不猜哪份是自己交的。 */
  me: string | null;
  mayApprove: boolean;
  mayWrite: boolean;
  /** 审批规则要求提交和批准是两个人。 */
  distinct: boolean;
  now: number;
}
type Staged = Pick<PublicationDraftRecord, 'status' | 'readable' | 'returnReason' | 'submitter' | 'effectiveStartsAt'>;

/** 自己交上去的，规则又要换人批：这一份轮不到自己。 */
export const ownBarred = (d: Pick<PublicationDraftRecord, 'submitter'>, { me, distinct }: Pick<Standing, 'me' | 'distinct'>) => distinct && me !== null && operatorKeyOf(d.submitter) === me;

export function stageOf(d: Staged, standing: Standing): DraftStage {
  if (!d.readable) return 'unreadable';
  if (d.status !== 'APPROVED') return d.returnReason ? 'revise' : standing.mayApprove && !ownBarred(d, standing) ? 'approve' : 'others';
  if (Date.parse(d.effectiveStartsAt) > standing.now) return 'day';
  return standing.mayWrite ? 'publish' : 'release';
}

export const draftKeyOf = (d: Pick<PublicationDraftRecord, 'kind' | 'objectId' | 'version'>) => `${d.kind}|${d.objectId}|${d.version}`;
export const draftCode = (d: Pick<PublicationDraftRecord, 'objectId' | 'version'>) => `${d.objectId} ${d.version}`;

export interface QueueSection {
  stage: DraftStage;
  drafts: PublicationDraftRecord[];
}
/** 检索认编号、版本、类别、协议名称、供应商、业务范围和提交人；空格隔开的几个词要同时满足。 */
export function queueSections(drafts: readonly PublicationDraftRecord[], standing: Standing, { phrase, names, person }: { phrase: string; names: NameDirectory; person: (reference: string) => string }): QueueSection[] {
  const words = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const textOf = (d: PublicationDraftRecord) =>
    [d.objectId, d.version, publicationKindLabels[d.kind] ?? d.kind, d.supplierSummary?.profile?.name, names.parties.get(d.supplierSummary?.supplier ?? ''), names.scopes.get(d.scope), d.scope, person(d.submitter), d.submitter].filter(Boolean).join(' ').toLowerCase();
  const found = new Map<DraftStage, PublicationDraftRecord[]>();
  for (const d of drafts) {
    const text = words.length ? textOf(d) : '';
    if (!words.every((w) => text.includes(w))) continue;
    const stage = stageOf(d, standing);
    found.set(stage, [...(found.get(stage) ?? []), d]);
  }
  // 等得久的在前。
  return stageOrder.flatMap((stage) => {
    const own = found.get(stage);
    return own ? [{ stage, drafts: own.sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt)) }] : [];
  });
}

interface Place {
  key: string;
  level: number;
  position: number;
  siblings: number;
  last: boolean;
  guides: readonly boolean[];
  open?: boolean;
  stage: DraftStage;
}
export type QueueRow = Place & ({ kind: 'stage'; count: number } | { kind: 'draft'; draft: PublicationDraftRecord });
export const stageKey = (stage: DraftStage) => 'stage:' + stage;
export function queueRows(sections: readonly QueueSection[], closed: ReadonlySet<string>): QueueRow[] {
  return sections.flatMap(({ stage, drafts }, i): QueueRow[] => {
    const key = stageKey(stage);
    const open = !closed.has(key);
    const head: QueueRow = { kind: 'stage', key, stage, count: drafts.length, level: 0, position: i + 1, siblings: sections.length, last: i === sections.length - 1, guides: [], open };
    return open ? [head, ...drafts.map((draft, k): QueueRow => ({ kind: 'draft', key: draftKeyOf(draft), stage, draft, level: 1, position: k + 1, siblings: drafts.length, last: k === drafts.length - 1, guides: [] }))] : [head];
  });
}

/** 接着批哪一份：原来排在它后面的那一份，后面没有了就从头再来。`at` 是眼前这份原来排第几。 */
export function nextWaiting(waiting: readonly PublicationDraftRecord[], current: string | null, at: number): PublicationDraftRecord | undefined {
  const rest = waiting.filter((d) => draftKeyOf(d) !== current);
  return rest[at] ?? rest[0];
}

// ── 批的是什么 ──────────────────────────────────────────────

export interface ReviewFact extends PublicationFact {
  /** 和上一版不同的说明；一样的没有。 */
  change?: string;
}
/** 给批的人核对的几行：管哪片业务、从哪天到哪天，和正文要点。正文没有写到的指名引用另列，批的是连它在内的整份。 */
export function reviewFacts(payload: CommercialPublicationPayload, zone: string, names: NameDirectory): PublicationFact[] {
  const body = publicationBodySummary(payload, zone, names);
  const said = body.map((f) => f.value).join('\n');
  const [scope, period, ...references] = shellFacts(payload, names);
  return [scope, period, ...body, ...references.filter((f) => !said.includes(f.value))];
}
/** 正文读不出来时只有这几行是知道的；没读出来的不列，免得看成没填。 */
export function shellFacts(payload: CommercialPublicationPayload, names: NameDirectory): PublicationFact[] {
  return [
    { label: '业务范围', value: nameWithId(names.scopes, payload.scope) },
    { label: '有效期', value: `${dayText(payload.effectiveStartsAt)} 起，${untilText(payload.effectiveEndsAt)}` },
    ...Object.entries(payload.references ?? {}).map(([kind, id]) => ({ label: `引用的${publicationKindLabels[kind as CommercialObjectKindName] ?? kind}`, value: id })),
  ];
}

const parts = (text: string) => text.split('；');
function changeOf(before: string, after: string): string {
  const [old, now] = [parts(before), parts(after)];
  if (old.length < 2 && now.length < 2) return '原来：' + before;
  // 一格里写着好几条的，只说动了哪几条。
  const gone = old.filter((p) => !now.includes(p));
  const added = now.filter((p) => !old.includes(p));
  return [gone.length ? '去掉了：' + gone.join('；') : '', added.length ? '加上了：' + added.join('；') : ''].filter(Boolean).join('。') || '几条的先后变了';
}
/** 逐行和上一版对：变了的写明原来怎样，上一版有、这一版没有的也列出来。 */
export function factsAgainst(now: readonly PublicationFact[], before: readonly PublicationFact[]): ReviewFact[] {
  const old = new Map(before.map((f) => [f.label, f.value]));
  const labels = new Set(now.map((f) => f.label));
  return [
    ...now.map((f): ReviewFact => {
      const was = old.get(f.label);
      return was === f.value ? f : { ...f, change: was === undefined ? '上一版没有这一项' : changeOf(was, f.value) };
    }),
    ...before.filter((f) => !labels.has(f.label)).map((f): ReviewFact => ({ label: f.label, value: '没有了', change: '原来：' + f.value })),
  ];
}

const versionOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export type Previous = { on: 'first' } | { on: 'unpublished' } | { on: 'version'; version: string; payload: CommercialPublicationPayload } | { on: 'unread'; version?: string };
/**
 * 上一版发布过的内容：最近发布的那一版，不按版本号猜——版本号可以自己起名，批过的稿也可能等到排在它后面的先发布了才轮到。
 * 没读到和没有上一版是两回事，分开说。
 */
export async function readPrevious({ kind, objectId, version, publishedAt }: Pick<PublicationDraftRecord, 'kind' | 'objectId' | 'version' | 'publishedAt'>): Promise<Previous> {
  const numbering = await readCommercialVersionNumbering(kind, objectId);
  if (numbering.kind !== 'outcome') return { on: 'unread' };
  const others = (numbering.body.takenVersions ?? []).filter((v) => v !== version).sort(versionOrder.compare);
  if (!others.length) return { on: 'first' };
  const answers = await Promise.all(others.map((v) => readPublicationDraft(kind, objectId, v)));
  const bodies = answers.flatMap((a) => (a.kind === 'outcome' ? [a.body] : []));
  if (bodies.length < others.length) return { on: 'unread' };
  const drafts = bodies.flatMap((b) => b.draft ?? []);
  // 批过、没发布的从来没算过数，不拿它比；这一份自己也发布了的，只看在它以前发布的。
  const at = (d: PublicationDraftRecord) => Date.parse(d.publishedAt ?? '') || 0;
  const published = drafts.filter((d) => d.status === 'PUBLISHED' && (!publishedAt || at(d) < Date.parse(publishedAt)));
  const last = published.reduce<PublicationDraftRecord | undefined>((a, b) => (a && at(a) > at(b) ? a : b), undefined);
  // 不是经审批稿发布的版本没有稿可读，也不知道它哪天发布的：排在后面的就当它才是上一版。
  const missing = others.filter((v) => !drafts.some((d) => d.version === v)).pop();
  if (missing && (!last || versionOrder.compare(missing, last.version) > 0)) return { on: 'unread', version: missing };
  if (!last) return { on: 'unpublished' };
  return last.readable ? { on: 'version', version: last.version, payload: payloadOfDraft(last) } : { on: 'unread', version: last.version };
}

// ── 去哪一页办 ──────────────────────────────────────────────

/** 发布类别在商业规则里叫哪一本册；不在那一页的是 null。 */
export function registerOfKind(kind: CommercialObjectKindName): CommercialPolicyKind | null {
  if (kind === 'SERVICE_PRODUCT' || kind === 'CUSTOMER_CONTRACT' || kind === 'SUPPLIER_AGREEMENT') return null;
  return kind === 'PRICE_RULE' ? 'PRICE_POLICY' : kind;
}
/** 要改内容、要重新交，去原来填它的那一页。 */
export function draftHomeHash({ kind, objectId, version }: Pick<PublicationDraftRecord, 'kind' | 'objectId' | 'version'>): string {
  if (kind === 'SUPPLIER_AGREEMENT') return agreementStartHash('revise', { objectId, version });
  if (kind === 'SERVICE_PRODUCT') return channelViewHash('products', { keyword: objectId });
  const register = registerOfKind(kind);
  return hashWithQueryValue(register ? policiesHash('#/commercial-policies', { tab: 'registers', register }) : '#/party-contracts', ADDRESS_KEYWORD_PARAM, objectId);
}
/** 产品发布时旧版的渠道要一起带过来，那一步在「产品与渠道」里办。 */
export const productPublishHash = ({ objectId, version }: Pick<PublicationDraftRecord, 'objectId' | 'version'>) => channelAskHash({ open: 'publish', key: `${objectId}@${version}` });
