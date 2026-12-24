import type { AcceptanceTaskRecord, DeclaredParcelRecord } from './api';
import { lastAttemptOf, type ResumeNote } from './last-attempt';
import { packingSummaryOf } from './goods-view';
import { supplementGapLinesOf } from './supplement-gaps';

// 运单详情右栏第一句（「现在」）与一件货怎么写成一行。纯函数，node:test 直接钉。
// 已受理的冻结金额不在这里算：金额来自结算，页面读到再接上。已拒绝、已撤回标题上的状态胶囊已经是结论。

export interface NowView {
  sentence: string;
  resume?: ResumeNote;
}

/** 待受理时的那一句。已受理、已拒绝、已撤回答 null，由标题或金额那一句说。 */
export function nowViewOf(state: string, task: AcceptanceTaskRecord): NowView | null {
  if (state === 'ACCEPTED' || state === 'REJECTED' || state === 'WITHDRAWN') return null;
  const gaps = supplementGapLinesOf(task.supplementGaps);
  const missing = gaps.map((line) => (line.parcelId ? `${line.parcelId} 缺${line.missing}` : line.missing)).join('、');
  if (task.disposition) return { sentence: `付款检查没过，定了让客户补：${task.disposition.reason}` };
  const attempt = lastAttemptOf(task);
  // 停因只有「等客户补资料」这几个字时，缺的各项在补充缺口上：并成一句，看的人不必再去别处找缺什么。
  // 受理前估价那一路的停因自己已经逐条列了缺项，照它的原句说。
  if (attempt && task.lastAttemptReason === 'CUSTOMER_SUPPLEMENT_PENDING' && gaps.length > 0) {
    return { sentence: `等客户补${missing}` };
  }
  if (attempt) return attempt.resume ? { sentence: attempt.text, resume: attempt.resume } : { sentence: attempt.text };
  if (gaps.length === 0) return null;
  return { sentence: `等客户补${missing}` };
}

export interface HoldOccupation {
  kind: string;
  status: string;
  amount: string;
  /** 包裹取消放掉的份额；没放过缺席。 */
  shareReleased?: string;
}

/** 当前版本占用写成「现在」那一句。没有占用答 null。 */
export function holdPhraseOf(occupations: readonly HoldOccupation[]): string | null {
  if (occupations.length === 0) return null;
  return occupations
    .map((item) => {
      // 取消了几件、余下的还占着：只报占用金额会让人以为那一整笔都还冻着。
      if (item.shareReleased && item.kind === '资金冻结' && item.status === '资金冻结中，部分已释放') {
        return `冻结 ${item.amount}，其中包裹取消已释放 ${item.shareReleased}`;
      }
      if (item.shareReleased && item.kind === '信用占用' && item.status === '信用占用中，部分已释放') {
        return `占用信用 ${item.amount}，其中包裹取消已释放 ${item.shareReleased}`;
      }
      if (item.kind === '资金冻结' && item.status === '资金冻结中') return `冻结 ${item.amount}`;
      if (item.kind === '资金冻结' && item.status === '已释放') return `已释放 ${item.amount}`;
      if (item.kind === '信用占用' && item.status === '信用占用中') return `占用信用 ${item.amount}`;
      if (item.kind === '信用占用' && item.status === '已释放') return `信用已释放 ${item.amount}`;
      return `${item.kind} ${item.status} ${item.amount}`;
    })
    .join('，');
}

/** 一件货的事实写成一行。重量没填也占一截，免得这行只剩尺寸时让人以为重量是 0。 */
export function parcelFactLine(
  parcel: Pick<
    DeclaredParcelRecord,
    'declaredWeightValue' | 'declaredWeightUnit' | 'dimensions' | 'customerParcelNumber' | 'trackingNumbers' | 'packing'
  >,
): string {
  const parts = [
    parcel.declaredWeightValue ? `${parcel.declaredWeightValue} ${parcel.declaredWeightUnit ?? ''}`.trim() : '重量未填',
  ];
  if (parcel.dimensions) {
    const dimensions = parcel.dimensions;
    parts.push(`${dimensions.length} × ${dimensions.width} × ${dimensions.height} ${dimensions.unit}`);
  }
  if (parcel.customerParcelNumber) parts.push(`客户件号 ${parcel.customerParcelNumber}`);
  if (parcel.trackingNumbers && parcel.trackingNumbers.length > 0) parts.push(`跟踪号 ${parcel.trackingNumbers.join('、')}`);
  const packing = packingSummaryOf(parcel.packing);
  if (packing) parts.push(packing);
  return parts.join(' · ');
}
