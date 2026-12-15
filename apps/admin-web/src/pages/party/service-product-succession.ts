// 服务产品换版时形态与渠道接不接得上（F35）。
//
// 服务形态登在版本上，发新版本不会把上一版的形态带过去，产品渠道设置也按版本号登。新版发布后形态未登记、旧版又被收尾，
// 截止点之后这个产品就既不能按网络服务、也不能按面单渠道被选中；服务端不判这件事，收尾也是唯一能让旧版退场的路。所以这里
// 只做两件事：收尾对话框里对着后继比一遍、说清后果（提醒，不拦）；一版没登形态时，把同一产品上一版登过的形态摆出来，供登记
// 照它预填——那是租户自己先前的取值，不是产品默认值。
// 纯函数，node:test 直接跑。

import type { ProductChannelMappingRecord, ServiceProductRecord } from './api';
import { formatInstant } from '../moment';
import { serviceFormLabels } from './presentation';
import { serviceProductFormAbsent, serviceProductFormAbsentNote } from './service-product-readiness';
import { serviceProductFormHash } from './service-products-address';

type ProductVersionRow = Pick<ServiceProductRecord, 'objectId' | 'version' | 'scope' | 'effectiveStartsAt' | 'form' | 'displayName'>;

/** 同一产品上一版登过的形态。 */
export interface PredecessorForm {
  version: string;
  form: string;
}

const versionOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function formLabel(form: string): string {
  return serviceFormLabels[form] ?? form;
}

/** 同一产品上一版的名称。 */
export interface PredecessorName {
  version: string;
  name: string;
}

/** 这一版前面（同一产品、同一范围、起点更早，同起点版号更小）满足 holds 的最近一版。 */
function latestPredecessor(
  row: ProductVersionRow,
  pool: readonly ProductVersionRow[],
  holds: (candidate: ProductVersionRow) => boolean,
): ProductVersionRow | undefined {
  const start = Date.parse(row.effectiveStartsAt);
  const earlier = pool.filter((candidate) => {
    if (candidate.objectId !== row.objectId || candidate.scope !== row.scope || candidate.version === row.version) return false;
    if (!holds(candidate)) return false;
    const at = Date.parse(candidate.effectiveStartsAt);
    return at < start || (at === start && versionOrder.compare(candidate.version, row.version) < 0);
  });
  return earlier.sort(
    (a, b) => Date.parse(b.effectiveStartsAt) - Date.parse(a.effectiveStartsAt) || versionOrder.compare(b.version, a.version),
  )[0];
}

/** 上一版里登了形态的那一版；这一版自己登了就不找。 */
export function predecessorFormOf(row: ProductVersionRow, pool: readonly ProductVersionRow[]): PredecessorForm | null {
  if (!serviceProductFormAbsent(row.form)) return null;
  const latest = latestPredecessor(row, pool, (candidate) => !serviceProductFormAbsent(candidate.form));
  return latest ? { version: latest.version, form: latest.form ?? '' } : null;
}

/** 上一版里登了名称的那一版；这一版自己有名称就不找。名称也登在版本上，发新版本不带过去。 */
export function predecessorNameOf(row: ProductVersionRow, pool: readonly ProductVersionRow[]): PredecessorName | null {
  if (row.displayName) return null;
  const latest = latestPredecessor(row, pool, (candidate) => Boolean(candidate.displayName));
  return latest ? { version: latest.version, name: latest.displayName ?? '' } : null;
}

/** 形态未登记那一格的说明：上一版登过就点名它，没有就照旧说后果。 */
export function serviceProductFormAbsentText(predecessor: PredecessorForm | null): string {
  if (predecessor === null) return serviceProductFormAbsentNote;
  return `上一版 ${predecessor.version} 是${formLabel(predecessor.form)}；这一版还没登，还不能按网络服务或面单渠道被选中。`;
}

/** 去登记这一版形态的地址，上一版登过就照它预填。 */
export function serviceProductFormHashFor(
  hash: string,
  row: Pick<ServiceProductRecord, 'objectId' | 'version' | 'scope'>,
  predecessor: PredecessorForm | null,
): string {
  return serviceProductFormHash(hash, {
    productId: row.objectId,
    version: row.version,
    scope: row.scope,
    ...(predecessor ? { prefill: { form: predecessor.form, from: predecessor.version } } : {}),
  });
}

/** 收尾对话框里的一条提醒：后果一句，外加一个去补的入口。 */
export interface SuccessionWarning {
  key: 'form' | 'channels' | 'channels-unread';
  text: string;
  action?: { label: string; hash: string };
}

/** 产品渠道设置那一签。 */
export const productChannelMappingsHash = '#/channel-product-catalog?tab=mappings';

function latestRevisions(mappings: readonly ProductChannelMappingRecord[]): ProductChannelMappingRecord[] {
  const latest = new Map<string, ProductChannelMappingRecord>();
  for (const mapping of mappings) {
    const held = latest.get(mapping.mappingId);
    if (held === undefined || mapping.revision > held.revision) latest.set(mapping.mappingId, mapping);
  }
  return [...latest.values()];
}

function covers(mapping: ProductChannelMappingRecord, at: number): boolean {
  const start = Date.parse(mapping.effectiveStartsAt);
  const end = mapping.effectiveEndsAt === undefined ? Number.POSITIVE_INFINITY : Date.parse(mapping.effectiveEndsAt);
  return !Number.isNaN(start) && start <= at && at < end;
}

export interface SuccessionInput {
  old: ProductVersionRow;
  successor: ProductVersionRow;
  /** 截止：旧版停在后继的生效时点；退役：旧版从提交那一刻起整版不再参选。 */
  mode: 'cut' | 'retirement';
  /** 产品渠道设置的读面；没读到给 null，渠道这一项如实说没核。 */
  mappings: readonly ProductChannelMappingRecord[] | null;
  now: Date;
}

/**
 * 旧版让位给后继之后，产品还能不能照旧被选中。两件：旧版登了形态而后继没登或登了别的；旧版此刻有生效的产品渠道设置而
 * 后继在接手那一刻没有。只提醒、不拦：服务端不判这件事。
 */
export function successionWarnings({ old, successor, mode, mappings, now }: SuccessionInput): SuccessionWarning[] {
  const handover = Math.max(Date.parse(successor.effectiveStartsAt), now.getTime());
  const when = mode === 'cut' ? `截止点 ${formatInstant(successor.effectiveStartsAt)} 之后` : '退役之后';
  const warnings: SuccessionWarning[] = [];
  if (!serviceProductFormAbsent(old.form)) {
    const oldForm = old.form ?? '';
    if (serviceProductFormAbsent(successor.form)) {
      warnings.push({
        key: 'form',
        text: `${successor.version} 还没登服务形态（${old.version} 是${formLabel(oldForm)}）：${when}，这个产品不能再按${formLabel(oldForm)}被选中。`,
        action: {
          label: `给 ${successor.version} 登记服务形态`,
          hash: serviceProductFormHashFor('#/service-products', successor, { version: old.version, form: oldForm }),
        },
      });
    } else if (successor.form !== oldForm) {
      warnings.push({
        key: 'form',
        text:
          `${successor.version} 登的是${formLabel(successor.form ?? '')}，${old.version} 是${formLabel(oldForm)}：${when}，这个产品不能再按` +
          `${formLabel(oldForm)}被选中。形态登了不能换，要照旧卖得另发一版登${formLabel(oldForm)}。`,
      });
    }
  }
  if (mappings === null) {
    warnings.push({ key: 'channels-unread', text: '没能读到产品渠道设置，渠道接不接得上这一项没有核对。' });
    return warnings;
  }
  const revisions = latestRevisions(mappings.filter((mapping) => mapping.productObjectId === old.objectId));
  const oldLive = revisions.filter((mapping) => mapping.productVersionLabel === old.version && covers(mapping, now.getTime()));
  const successorCovered = revisions.some(
    (mapping) => mapping.productVersionLabel === successor.version && mapping.channels.length > 0 && covers(mapping, handover),
  );
  if (oldLive.length > 0 && !successorCovered) {
    warnings.push({
      key: 'channels',
      text:
        `${old.version} 此刻有 ${oldLive.length} 份生效的产品渠道设置，${successor.version} 在 ${formatInstant(new Date(handover).toISOString())} ` +
        `接手时一份都没有：${when}，这个产品选不出渠道，面单出不来。`,
      action: { label: '去渠道产品 › 产品渠道设置', hash: productChannelMappingsHash },
    });
  }
  return warnings;
}
