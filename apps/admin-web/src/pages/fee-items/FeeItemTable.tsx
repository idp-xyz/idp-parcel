import type { WorkbenchColumn } from '../../templates';
import { chargeCodeLabel, chargeCodeWithCode } from '../../vocabulary/status';
import type { ApiResult } from '../catalogue-api';
import { bookOf, type BookProps } from '../operations/book';
import { Act, Quiet, TwoLines } from '../operations/node-ops-parts';
import { ReadAgain } from '../shipment-request/label-fields';
import { feeItemsPage } from './fee-items-address';
import { endings, gapText, nameOf, ratesText, splitText, usedText, wordOf, type FeeItem } from './fee-items-words';

// 费用项目的一张表：归了哪些费用代码、用在哪头、几样规矩各定了什么。点一行开右栏。

const { Book } = bookOf({ page: feeItemsPage, prefix: 'fee-items', endpoint: 'GET /settlement-parameters' });
export const feeItemsHint = '搜名称、编码、费用代码…';

const Unset = ({ gap }: { gap: boolean }) => (gap ? <span className="text-idpxyz-danger">没定</span> : <Quiet>没定</Quiet>);

export function FeeItemTable({ rows, read, reading, missed, fixing, hands, onAct, onAll, onClear, onAdd, ...table }: BookProps & {
  rows: readonly FeeItem[];
  read: { answer: ApiResult<unknown> | null; retry: () => void };
  /** 费用代码在用的情况还在读。 */
  reading: boolean;
  /** 哪几样没读到，各自再读一次。 */
  missed: readonly { what: string; retry: () => void }[];
  fixing: boolean;
  hands: boolean;
  /** 只能看的人不给。 */
  onAct?: (kind: 'terms' | 'rename', row: FeeItem) => void;
  onAll: () => void;
  onClear: () => void;
  onAdd: () => void;
}) {
  const columns: WorkbenchColumn<FeeItem>[] = [
    { key: 'item', header: '费用项目', render: (row) => <TwoLines first={<span className="text-idpxyz-textBright">{nameOf(row)}</span>} second={row.name ? <span className="font-mono">{row.feeItem}</span> : '还没起名'} /> },
    {
      key: 'codes',
      header: '归入的费用代码',
      minListWidth: 420,
      render: ({ codes }) => {
        if (!codes.length) return <Quiet>还没有</Quiet>;
        const used = codes.filter(({ inUse }) => inUse).length;
        const unknown = codes.some(({ inUse }) => inUse === undefined);
        return <TwoLines title={codes.map(({ code }) => chargeCodeWithCode(code)).join('、')} first={`${codes.slice(0, 2).map(({ code }) => chargeCodeLabel(code)).join('、')}${codes.length > 2 ? ` 等 ${codes.length} 个` : ''}`} second={unknown ? undefined : used ? `${used} 个在用` : '都没在用'} />;
      },
    },
    { key: 'used', header: '用在哪头', minListWidth: 900, render: (row) => (row.sells === undefined ? <Quiet>{reading ? '正在读…' : '不知道'}</Quiet> : usedText(row) || <Quiet>还没用上</Quiet>) },
    { key: 'confirmation', header: '几时算数', minListWidth: 560, render: ({ confirmation, gaps }) => (confirmation ? wordOf(confirmation) : <Unset gap={gaps.includes('confirmation')} />) },
    { key: 'attribution', header: '归在哪天', minListWidth: 660, render: ({ attribution, gaps }) => (attribution ? wordOf(attribution) : <Unset gap={gaps.includes('attribution')} />) },
    {
      key: 'rates',
      header: '没签收的收几成',
      minListWidth: 1040,
      render: (row) => {
        const known = endings.filter((ending) => row.rates[ending]).length;
        return known ? <TwoLines first={ratesText(row)} second={known < endings.length ? `还有 ${endings.length - known} 种没定` : undefined} /> : <Unset gap={false} />;
      },
    },
    { key: 'split', header: '几件一起的怎么分', minListWidth: 1140, render: (row) => (row.split ? splitText(row) || <Quiet title={row.split.rule}>规则还没写怎么分</Quiet> : <Unset gap={false} />) },
    ...(onAct && rows.some((row) => row.gaps.length || !row.name)
      ? [{ key: 'next', header: '怎么办', minListWidth: 480, render: (row: FeeItem) => (row.gaps.length ? <Act label="去补" title={`${gapText(row.gaps)}，它的客户费用会停住`} run={() => onAct('terms', row)} /> : row.name ? null : <Act label="起名" title="各页现在只能显示编码" run={() => onAct('rename', row)} />) }]
      : []),
  ];
  return (
    <Book
      {...table}
      page={{ name: 'items', conditions: {}, answer: read.answer, retry: read.retry, rows: [...rows] }}
      hint={feeItemsHint}
      keyOf={({ feeItem }) => feeItem}
      columns={columns}
      queue
      extra={missed.map(({ what, retry }) => <ReadAgain key={what} what={what} retry={retry} />)}
      narrowed={false}
      onClear={onClear}
      noMatch={fixing ? '这一队里没有匹配的' : '没有匹配的费用项目'}
      empty={
        fixing
          ? { title: '没有要补的', text: '在收客户费用的项目，几时算数、归在哪天都定了。', action: { label: '看全部费用项目', onClick: onAll } }
          : { title: '还没有费用项目', text: hands ? '先登几项归类，如运费、附加费、报关费，再到「费用代码」里把代码归进来。' : '费用项目由财务登在这里，登了才能把费用代码归进来。', ...(hands ? { action: { label: '登一项', onClick: onAdd } } : {}) }
      }
      menuOf={(row) => ({ copies: [{ label: '编码', value: row.feeItem }, ...(row.name ? [{ label: '名称', value: row.name }] : [])], steps: [] })}
    />
  );
}
