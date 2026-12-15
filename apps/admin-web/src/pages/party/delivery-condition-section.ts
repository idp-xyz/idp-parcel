// 交付条件一节的纯逻辑（票 admin-write-faces/25；ADR-0133 决定四）：草稿形状、「这一节声明了没有」、草稿 → 载荷、认领与渲染
// 的 JSON 路径。产品版本表单与客户合同表单各挂一节、共用这一份——同一节在两张表单里各抄一份，就是 awf/13 / 18 评审点过的
// 那种私有副本。全部是纯函数，node:test 钉着；组件 DeliveryConditionFields.tsx 只负责摆。
//
// **本文件不算摘要、不裁任何门、不判领域规则**（伞票 07 硬句）。三格都是开放引用（PAR-NET-09 / PAR-COM-05 / 06 实例半边）：
// 随产品发布的几种列作候选，租户也可以写自己的说法。方式在草稿里是一段多行文本、一行一项，勾选与自己写的都落在这一段上；
// 合同层的 tightens 两格从服务产品册里选——壳上 `references.SERVICE_PRODUCT` 只有对象没有版本号，不从它推（pc-gaps/11 判断题 2）。
// 零方式、同方式两行、层与 tightens 的配对、「只能收紧」一律送上去由服务端答；本文件没有 localProblems。
//
// **一节可缺**（照 acceptance-rule-package-form 的 sectionDeclared）：一格都没填即整节缺席——这一版没有交付条件，不声明；
// 填了任一格整节原样送，空格照送由服务端逐格点名。不预开、不预选：候选列出来是给人挑，哪一种都不是默认。

import type { DeliveryConditionRecord, ServiceProductRecord } from './api';
import type { DeliveryConditionPayload } from './publication-draft-api';

/** 哪一册的正文格挂这一节：层由册定，合同层多 tightens 两格。 */
export type DeliveryConditionLayer = 'product' | 'contract';

export interface DeliveryConditionDraft {
  /** 允许的交付方式，一行一项；空行不算项。 */
  methodsText: string;
  recipientScopeRule: string;
  proofOfDeliveryRule: string;
  /** 所收紧的服务产品版本，只在合同层用；产品层表单不摆这两格。 */
  tightensObjectId: string;
  tightensVersion: string;
}

export function emptyDeliveryConditionDraft(): DeliveryConditionDraft {
  return { methodsText: '', recipientScopeRule: '', proofOfDeliveryRule: '', tightensObjectId: '', tightensVersion: '' };
}

/**
 * 「基于此版本发新版本」的预填（票 party-commercial-uiux/14）：把目录行上的交付条件还原成这一节的草稿，合同与产品表单共用
 * 这一个还原。键缺席即这一版没有交付条件，还原成空草稿——这一节本来就可缺，空草稿组载荷时整节不进。方式集合还原成一行一项
 * 的文本（组载荷时按行切回，见 methodLinesOf；方式是开放引用，不含换行）；两条规则引用与合同层所收紧的服务产品版本两格照抄。
 * 声明时刻是登记册记下的，草稿里没有这一格。tightens 只在合同层在场，产品层的记录不带它；万一带了，也只躺在草稿里，
 * 产品层不渲染、不送。
 */
export function deliveryConditionDraftFromRecord(record: DeliveryConditionRecord | undefined): DeliveryConditionDraft {
  if (record === undefined) return emptyDeliveryConditionDraft();
  return {
    methodsText: record.methods.join('\n'),
    recipientScopeRule: record.recipientScopeRule,
    proofOfDeliveryRule: record.proofOfDeliveryRule,
    tightensObjectId: record.tightens?.objectId ?? '',
    tightensVersion: record.tightens?.version ?? '',
  };
}

/** 多行文本 → 一项一串：按行切、去首尾空白、空行不是项。读一种输入格式，不裁门——重复的项与整张空由服务端答。 */
export function methodLinesOf(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/**
 * 多行文本拆成两半：在候选里的是勾上的，其余是自己写的。自己写的那半逐行原样留着（空行、行尾空白都在），人正在打字时
 * 不会被整理掉。
 */
export function splitMethods(text: string, offered: readonly string[]): { picked: string[]; ownText: string } {
  const lines = text === '' ? [] : text.split(/\r?\n/);
  const isOffered = (line: string) => offered.includes(line.trim());
  return { picked: lines.filter(isOffered).map((line) => line.trim()), ownText: lines.filter((line) => !isOffered(line)).join('\n') };
}

function joinMethods(picked: readonly string[], ownText: string): string {
  return ownText === '' ? picked.join('\n') : [...picked, ownText].join('\n');
}

/** 勾上或去掉一种候选；勾上的按候选的次序排，自己写的排在后面。 */
export function withMethodPicked(text: string, offered: readonly string[], method: string, on: boolean): string {
  const { picked, ownText } = splitMethods(text, offered);
  return joinMethods(offered.filter((candidate) => (candidate === method ? on : picked.includes(candidate))), ownText);
}

/** 改自己写的那半，勾上的不动。 */
export function withOwnMethods(text: string, offered: readonly string[], ownText: string): string {
  return joinMethods(splitMethods(text, offered).picked, ownText);
}

/**
 * 合同层能勾的方式：所收紧那一版产品声明的那几种。合同只能在产品之内收紧，摆别的出来勾了也发布不了。还没选产品版本、或
 * 那一版不在读回的册里答 null；选了而那一版没有交付条件答空表——没有可收紧的东西，两者要说的话不同。
 */
export function tightenableMethodsOf(
  products: readonly Pick<ServiceProductRecord, 'objectId' | 'version' | 'deliveryConditions'>[],
  draft: Pick<DeliveryConditionDraft, 'tightensObjectId' | 'tightensVersion'>,
): string[] | null {
  const target = products.find((product) => product.objectId === draft.tightensObjectId && product.version === draft.tightensVersion);
  return target ? [...(target.deliveryConditions?.methods ?? [])] : null;
}

/**
 * 这一节声明了没有：产品层看三格，合同层再看 tightens 两格。一格都没填就是「这一版不声明交付条件」，整节不进载荷；
 * 填了任一格整节都进——空格由服务端点名，表单不替操作者判「这算不算填了」。
 */
export function deliveryConditionDeclared(draft: DeliveryConditionDraft, layer: DeliveryConditionLayer): boolean {
  const fields = [draft.methodsText, draft.recipientScopeRule, draft.proofOfDeliveryRule];
  if (layer === 'contract') fields.push(draft.tightensObjectId, draft.tightensVersion);
  return fields.some((value) => value.trim() !== '');
}

/**
 * 草稿 → 载荷一节（调用方已按 deliveryConditionDeclared 决定要不要带）。合同层 tightens 两格**永远送**：空着也送，让服务端
 * 点名 `tightens.objectId` / `tightens.version`；不送才是缺键，那一格的问题就会落成一句不指格的「未受理」。产品层不带 tightens
 * 键——产品层带了它是类别错误，由服务端答。
 */
export function deliveryConditionPayloadOf(draft: DeliveryConditionDraft, layer: DeliveryConditionLayer): DeliveryConditionPayload {
  const payload: DeliveryConditionPayload = {
    methods: methodLinesOf(draft.methodsText),
    recipientScopeRule: draft.recipientScopeRule.trim(),
    proofOfDeliveryRule: draft.proofOfDeliveryRule.trim(),
  };
  if (layer === 'contract') {
    payload.tightens = { objectId: draft.tightensObjectId.trim(), version: draft.tightensVersion.trim() };
  }
  return payload;
}

/**
 * 这一节认领的 JSON 路径（服务端逐格问题按它点名）：节根、方式每一项（methods[i]）、两条规则引用；合同层再加 tightens 根与两格。
 * 方式只认领到项，不认领 `methods` 这一键本身：服务端对整张集合（零项、重复）的话是预览上的未受理成因，不落在键上。
 */
export function deliveryConditionFieldPaths(root: string, draft: DeliveryConditionDraft, layer: DeliveryConditionLayer): string[] {
  const paths = [root, `${root}.recipientScopeRule`, `${root}.proofOfDeliveryRule`];
  methodLinesOf(draft.methodsText).forEach((_, index) => paths.push(`${root}.methods[${index}]`));
  if (layer === 'contract') paths.push(`${root}.tightens`, `${root}.tightens.objectId`, `${root}.tightens.version`);
  return paths;
}

/**
 * 组件里显 Problems 的路径表（票 22 判据 3），按 DeliveryConditionFields 的 JSX 逐处抄、按 JSX 顺序排：节根一处 Problems；
 * 合同层 tightens 两格各一 Field、根由对象标识那格代显（alsoPaths）；方式文本框下按项号汇显 methods[i]（文本框那个 Field
 * 自己的 path 是占位的 methods[i]，不算一条路径）；两条规则引用各一 Field。它与上面的认领表**各写各的**，由
 * publication-form-rendered-paths.test.ts 比对——写成一行别名会让那份比对对本节恒真（票 admin-write-faces/26 ②）；改 JSX
 * 里的 path 要同步改这里。
 */
export function deliveryConditionRenderedPaths(root: string, draft: DeliveryConditionDraft, layer: DeliveryConditionLayer): string[] {
  const paths = [root];
  if (layer === 'contract') paths.push(`${root}.tightens.objectId`, `${root}.tightens`, `${root}.tightens.version`);
  methodLinesOf(draft.methodsText).forEach((_, index) => paths.push(`${root}.methods[${index}]`));
  paths.push(`${root}.recipientScopeRule`, `${root}.proofOfDeliveryRule`);
  return paths;
}
