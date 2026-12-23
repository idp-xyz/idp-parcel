// 服务产品那张表单的纯逻辑：新增、出新版、改审批稿、发布批过的稿。填好什么、哪几样没填对、送上去的载荷、发布以后还要接着办的几步。
// 提交、批准、发布在 publication-run.ts，摆在 ProductForm.tsx；node:test 直接跑。
import { registerCommercial, registerDisplayName } from './api';
import type { ChannelCover, ChannelLine, ProductDraft, ProductLine } from './channel-cover';
import { deliveryConditionDeclared, deliveryConditionDraftFromRecord, deliveryConditionPayloadOf, emptyDeliveryConditionDraft, type DeliveryConditionDraft } from './delivery-condition-section';
import { dayText } from './party-network';
import { newMappingId, type ProductChannelMappingSnapshot } from './product-channel-coverage';
import type { CommercialPublicationPayload, VocabularySetRecord } from './publication-draft-api';
import { registrationIssue, unanswered, yieldStep, type AfterStep } from './publication-run';
import { predecessorFormOf } from './service-product-succession';
import { heldBy } from './set-channels';

/** 关联别的对象的一行：类别是开放词汇，人自己写，收不收由服务端说。 */
export interface ReferenceRow {
  kind: string;
  objectId: string;
}
export interface ProductFormDraft {
  name: string;
  form: string;
  scope: string;
  startsAt: string;
  /** 空串是长期有效。 */
  endsAt: string;
  /** 自己填的编号；空着由系统取号。 */
  code: string;
  references: ReferenceRow[];
  conditions: DeliveryConditionDraft;
  /** 凭什么改：旧版让位、渠道带过来，都留它作凭据。 */
  reference: string;
  /** 上一版能走的渠道照样给新版设上。 */
  carry: boolean;
}
export type ProductStart =
  | { kind: 'new' }
  | { kind: 'next'; key: string }
  /** revise 改还没批的那份审批稿，publish 把批过的那份发布出去。同一个产品有几份稿时 `version` 说是哪一份。 */
  | { kind: 'revise' | 'publish'; key: string; version?: string };
/** 打开时认下的：给哪个产品办、手上是哪份审批稿。填着的时候列表会重读，这几样不跟着变。 */
export interface ProductOpening {
  draft: ProductFormDraft;
  /** 出新版照着的那一版；新增的没有。 */
  from?: ProductLine;
  pending?: ProductDraft;
  objectId: string;
}

const second = (at: number) => new Date(Math.floor(at / 1000) * 1000).toISOString().replace('.000Z', 'Z');

/**
 * 上一版能走、这会儿还用得上的渠道；停用了的另说，不带过去。一个版本只有一条设置算数，它要等里面的渠道都开始了才能开始：还没开始的
 * 混进来，已经在用的几个也得跟着等，旧版一让位中间就断了。所以有在用的就只带在用的，没开始的放在 `waiting` 里说。
 */
export function carriedChannels(cover: ChannelCover, objectId: string, except = ''): { version: string; channels: ChannelLine[]; waiting: ChannelLine[]; stopped: ChannelLine[] } | null {
  for (const line of cover.products) {
    if (line.objectId !== objectId || !line.record || line.version === except) continue;
    const held = heldBy(line, cover).channels.flatMap((id) => cover.byChannel.get(id) ?? []);
    if (!held.length) continue;
    const [now, later] = [held.filter((c) => c.stage === 'now'), held.filter((c) => c.stage === 'later')];
    return { version: line.version, channels: now.length ? now : later, waiting: now.length ? later : [], stopped: held.filter((c) => c.stage === 'past') };
  }
  return null;
}

export function openProduct(cover: ChannelCover, start: ProductStart, now: number): ProductOpening | null {
  const blank: ProductFormDraft = { name: '', form: '', scope: '', startsAt: second(now), endsAt: '', code: '', references: [], conditions: emptyDeliveryConditionDraft(), reference: '', carry: false };
  if (start.kind === 'new') {
    // 只用过一个业务范围的，新产品多半还在那里卖。
    const scopes = new Set(cover.products.map((p) => p.scope));
    return { draft: { ...blank, scope: scopes.size === 1 ? [...scopes][0] : '' }, objectId: '' };
  }
  const line = cover.byProduct.get(start.key);
  if (!line) return null;
  const { objectId } = line;
  if (start.kind === 'next') {
    const { record } = line;
    if (!record) return null;
    const pool = cover.products.flatMap((p) => p.record ?? []);
    return {
      objectId,
      from: line,
      draft: {
        ...blank,
        name: line.name === objectId ? '' : line.name,
        form: record.form || predecessorFormOf(record, pool)?.form || '',
        scope: line.scope,
        conditions: deliveryConditionDraftFromRecord(record.deliveryConditions),
        carry: !!carriedChannels(cover, objectId)?.channels.length,
      },
    };
  }
  const pending = [line.draft, ...line.rivals].find((d) => d && (!start.version || d.version === start.version));
  if (!pending) return null;
  // 稿上没写名称与形态的（换人录的、旧的服务端存的），照上一版填好，发布时一并登上。
  const before = cover.products.find((p) => p.objectId === objectId && p.record);
  return {
    objectId,
    pending,
    from: before,
    draft: {
      ...blank,
      name: pending.name || (line.name === objectId ? '' : line.name),
      form: pending.form || before?.form || '',
      scope: pending.scope,
      startsAt: pending.startsAt,
      endsAt: pending.endsAt ?? '',
      references: pending.references.map((r) => ({ ...r })),
      conditions: pending.deliveryConditions ? deliveryConditionDraftFromRecord({ ...pending.deliveryConditions, declaredAt: '' }) : emptyDeliveryConditionDraft(),
      carry: !!carriedChannels(cover, objectId, pending.version)?.channels.length,
    },
  };
}

/** 新版开始以后要让位的几版：同一个业务范围里还算数、不比它晚开始的。 */
export const yieldsTo = (cover: ChannelCover, objectId: string, draft: Pick<ProductFormDraft, 'scope' | 'startsAt'>): ProductLine[] =>
  objectId ? cover.products.filter((p) => p.objectId === objectId && p.record && p.stage !== 'past' && p.scope === draft.scope && p.startsAt <= Date.parse(draft.startsAt)) : [];

export type ProductProblems = Record<string, string>;
/** 上次提交时已经取到的编号接着用；人换成自己填的，就照填的。 */
export const productNumberOf = (opening: Pick<ProductOpening, 'objectId'>, code: string, prior?: { objectId: string; fresh: string }) => opening.objectId || code.trim() || (prior?.fresh === 'assigned' ? prior.objectId : '');
export const conditionsRoot = 'serviceProduct.deliveryConditions';
export const isBlankReference = (row: ReferenceRow) => !row.kind.trim() && !row.objectId.trim();
export const referencePath = (row: ReferenceRow) => `references.${row.kind}`;
interface ProductRules {
  /** 编号册上没有规则，只能自己填。 */
  needsCode: boolean;
  /** 自己就能发布：旧版让位与渠道带过来跟着就办，凭据要当场写。 */
  closes: boolean;
}
export function productProblems(cover: ChannelCover, { from, pending, objectId }: Omit<ProductOpening, 'draft'>, draft: ProductFormDraft, { needsCode, closes }: ProductRules): ProductProblems {
  const problems: ProductProblems = {};
  if (!draft.name.trim()) problems.name = '写一个给人看的名称';
  if (!draft.form) problems.form = '选一种';
  if (!draft.scope.trim()) problems.scope = '选业务范围';
  if (!draft.startsAt) problems.startsAt = '写从哪天起';
  const newer = objectId ? cover.products.find((p) => p.objectId === objectId && p.record && p.version !== pending?.version && p.stage !== 'past' && p.scope === draft.scope && p.startsAt > Date.parse(draft.startsAt)) : undefined;
  if (newer) problems.startsAt = `${newer.version} 是 ${dayText(new Date(newer.startsAt).toISOString())} 开始的，新的不能比它早`;
  if (draft.endsAt && draft.startsAt && Date.parse(draft.endsAt) <= Date.parse(draft.startsAt)) problems.endsAt = '最后一天要在开始那天以后';
  if (!from && !pending && needsCode && !draft.code.trim()) problems.code = '给它起一个编号';
  const kinds = new Set<string>();
  for (const row of draft.references.filter((r) => !isBlankReference(r))) {
    if (kinds.has(row.kind)) problems[referencePath(row)] = '同一类对象只能关联一个，去掉多出来的';
    kinds.add(row.kind);
  }
  if (closes && !draft.reference.trim() && (yieldsTo(cover, objectId, draft).length || carries(cover, objectId, draft, pending?.version))) problems.reference = '写明凭什么改';
  return problems;
}
const carries = (cover: ChannelCover, objectId: string, draft: ProductFormDraft, except?: string) => draft.carry && !!objectId && !!carriedChannels(cover, objectId, except)?.channels.length;

/** 服务端点名的路径落到表单的哪一格；交付条件与关联对象照路径摆，别的认不出就原样交回。 */
const fieldOf: Record<string, string> = { 'serviceProduct.name': 'name', 'serviceProduct.form': 'form', effectiveStartsAt: 'startsAt', effectiveEndsAt: 'endsAt', objectId: 'code', version: 'code' };
export const problemFieldOf = (path: string) => fieldOf[path] ?? path;
/** 表单上有地方说的那几格；别处的问题写在提交按钮旁边。 */
export const shownField = (key: string) => ['name', 'form', 'scope', 'startsAt', 'endsAt', 'code', 'reference'].includes(key) || key.startsWith('references.') || key.startsWith(conditionsRoot);

/** 服务端收得下的服务形态；`null` 是它还不认名称与形态两格，要等发布以后各登一次。 */
export function formCodesOf(sets: readonly VocabularySetRecord[]): readonly string[] | null {
  const set = sets.find((s) => s.name === 'form');
  return set?.codes.length ? set.codes : null;
}

export function productPayloadOf(draft: ProductFormDraft, objectId: string, version: string, withBody: boolean): CommercialPublicationPayload {
  const references = Object.fromEntries(draft.references.filter((r) => !isBlankReference(r)).map((r) => [r.kind.trim(), r.objectId.trim()]));
  const conditions = deliveryConditionDeclared(draft.conditions, 'product') ? { deliveryConditions: deliveryConditionPayloadOf(draft.conditions, 'product') } : {};
  const body = { ...(withBody ? { name: draft.name.trim(), form: draft.form } : {}), ...conditions };
  return {
    kind: 'SERVICE_PRODUCT',
    objectId,
    version,
    scope: draft.scope,
    effectiveStartsAt: draft.startsAt,
    ...(draft.endsAt ? { effectiveEndsAt: draft.endsAt } : {}),
    // 键是不是集合内的词由服务端答，这里照人写的送。
    ...(Object.keys(references).length ? { references: references as CommercialPublicationPayload['references'] } : {}),
    ...(Object.keys(body).length ? { serviceProduct: body } : {}),
  };
}

export function nameStep(name: string): AfterStep {
  return {
    doing: '正在登名称…',
    left: '名称还没登',
    run: async ({ objectId, version }) => {
      const answer = await registerDisplayName(objectId, version, name.trim());
      if (answer.kind !== 'outcome') return '名称还没登：' + unanswered(answer, '登名称');
      if (['SAVED', 'ALREADY_REGISTERED'].includes(answer.body.outcome)) return '';
      return answer.body.outcome === 'CONTENT_CONFLICT' ? '这一版已经登过另一个名称，改不了；要换叫法再出一版' : '册上找不到这一版，名称没登上，刷新后再试';
    },
  };
}
export function formStep(form: string, scope: string): AfterStep {
  return {
    doing: '正在登服务形态…',
    left: '服务形态还没登',
    run: async ({ objectId, version }) => {
      const issue = registrationIssue(await registerCommercial('service-product-form', { scope, forms: [{ productId: objectId, version, form }] }), '登服务形态', '这一版已经登过另一种，改不了；要换再出一版');
      return issue && '服务形态还没登：' + issue;
    },
  };
}
/** 上一版能走的渠道给新版设上。起点照新版的，渠道开始得更晚的跟着它。 */
function carryStep(cover: ChannelCover, carried: { version: string; channels: readonly ChannelLine[] }, of: { scope: string; startsAt: string; reference: string }): AfterStep {
  const starts = new Date(Math.max(Date.parse(of.startsAt), ...carried.channels.map((c) => c.startsAt))).toISOString();
  return {
    doing: '正在把渠道带过来…',
    left: `${carried.version} 的渠道还没带过来`,
    run: async ({ objectId, version }) => {
      const snapshot: ProductChannelMappingSnapshot = {
        scope: of.scope,
        mappings: [
          { mappingId: newMappingId({ productId: objectId, version }, cover.records.mappings ?? []), revision: 1, productId: objectId, productVersion: version, channels: carried.channels.map((c) => c.id), basis: of.reference.trim(), effectiveStartsAt: starts },
        ],
      };
      const issue = registrationIssue(await registerCommercial('product-channel-mapping', snapshot), '设渠道', '这一版刚被别人设过渠道，关掉以后看一眼');
      return issue && '渠道还没带过来：' + issue;
    },
  };
}

/** 名称与形态哪一样已经在稿里：发布时一并登上，不用再登一遍。正文读不出来的不知道写了没有，当它写了，没写的发布以后列表会说。 */
export const bodyCarries = (pending: ProductDraft): BodyCarries => (pending.readable ? { name: !!pending.name, form: !!pending.form } : { name: true, form: true });
export interface BodyCarries {
  name: boolean;
  form: boolean;
}
/** 发布以后挨着办的几步。渠道没带过来就不让旧版让位：那样产品会一个渠道都没有。 */
export function productSteps(cover: ChannelCover, { objectId, pending }: Omit<ProductOpening, 'draft'>, draft: ProductFormDraft, withBody: BodyCarries): AfterStep[] {
  const carried = draft.carry && objectId ? carriedChannels(cover, objectId, pending?.version) : null;
  return [
    ...(withBody.name ? [] : [nameStep(draft.name)]),
    ...(withBody.form ? [] : [formStep(draft.form, draft.scope)]),
    ...(carried?.channels.length ? [carryStep(cover, carried, draft)] : []),
    ...yieldsTo(cover, objectId, draft).map((old) => yieldStep({ version: old.version, scope: old.scope, startsAt: old.record!.effectiveStartsAt }, { kind: 'SERVICE_PRODUCT', startsAt: draft.startsAt, reference: draft.reference })),
  ];
}
