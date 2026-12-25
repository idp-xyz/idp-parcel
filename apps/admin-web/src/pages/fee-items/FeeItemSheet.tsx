import type { ReactNode } from 'react';
import { ListTree } from 'lucide-react';
import { hashWithQueryValue } from '../../templates/address-query';
import { chargeCodeWithCode } from '../../vocabulary/status';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { formatInstant } from '../moment';
import { Quiet } from '../operations/node-ops-parts';
import { Facts } from '../operations/TransportSheets';
import { linkClass } from '../party/party-workspace-parts';
import { FEE_ITEM_FILTER_PARAM } from '../settlement/charge-codes';
import { Note } from '../shipment-request/shipment-fields';
import { endings, gapText, nameOf, rateText, wordOf, type FeeItem } from './fee-items-words';

// 右栏：一个费用项目归了哪些代码，客户费用照什么规矩算数，几件货一起的怎么分。

const codesHash = (feeItem: string) => hashWithQueryValue('#/charge-codes', FEE_ITEM_FILTER_PARAM, feeItem);

/** 一样读到没有：还在读，和问了没答上来，说法不一样。 */
export type Known = 'read' | 'reading' | 'missed';

export function FeeItemSheet({ row, usage, owing, actions, onClose }: { row: FeeItem; /** 费用代码在用的情况。 */ usage: Known; /** 先前算出来的客户费用还在不在等它。 */ owing: Known; actions: readonly SheetAction[]; onClose: () => void }) {
  const { feeItem, name, codes, sells, buys, owed, confirmation, attribution, rates, split, triggers, registeredAt, gaps } = row;
  const unset: ReactNode = <Quiet>没定</Quiet>;
  return (
    <Frame icon={ListTree} title={nameOf(row)} intro={name ? <span className="font-mono">{feeItem}</span> : '还没起名，各页显示编码'} actions={actions} onClose={onClose}>
      {gaps.length ? <Note>{`${gapText(gaps)}。${owed ? '现在的价格表不照它收了，先前算出来的费用还在等' : '它在收客户的费用'}：${gaps.includes('confirmation') ? '算不了数，' : ''}进不了对账单。`}</Note> : null}
      <Part title={codes.length ? `归入的费用代码 ${codes.length} 个` : '归入的费用代码'}>
        {codes.length ? (
          <ul aria-label="归入的费用代码" className="space-y-1.5">
            {codes.map(({ code, inUse }) => (
              <li key={code} className="flex items-start justify-between gap-3">
                <span className="min-w-0 break-words text-idpxyz-textBright">{chargeCodeWithCode(code)}</span>
                {inUse === undefined ? null : <span className="shrink-0 text-idpxyz-breadcrumb">{inUse ? '在用' : '没在用'}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-idpxyz-breadcrumb">还没有费用代码归进来。</p>
        )}
        <a className={linkClass} href={codesHash(codes.length ? feeItem : '')}>
          {codes.length ? '去看这几个费用代码' : '去费用代码里归'}
        </a>
        {usage === 'missed' ? <p className="text-idpxyz-breadcrumb">费用代码在哪些价格表上用着，这次没有读到，缺不缺规矩还不知道。</p> : usage === 'reading' ? <p className="text-idpxyz-breadcrumb">正在读这些代码在哪些价格表上用着…</p> : null}
      </Part>
      <Part title="收客户的费用">
        {sells === false && !owed ? <p className="text-idpxyz-breadcrumb">{`现在没有在用的价格表照它收客户的钱${confirmation && attribution ? '。' : owing === 'read' ? '，也没有先前的费用在等它，下面没定的不挡事。' : owing === 'reading' ? '；正在看有没有先前的费用在等它…' : '；先前算出来的费用还有没有在等它，这次没有读到。'}`}</p> : null}
        <Facts
          rows={[
            ['几时算数', confirmation ? wordOf(confirmation) : unset],
            ['归在哪天', attribution ? wordOf(attribution) : unset],
          ]}
        />
      </Part>
      <Part title="没签收就结束的，按原费用收几成">
        <Facts
          rows={endings.map((ending) => {
            const [now, ...before] = rates[ending] ?? [];
            return [
              wordOf(ending),
              now ? (
                <span className="block">
                  {rateText(now.bps)}
                  <span className="block type-caption text-idpxyz-breadcrumb">{`${[now.basis ? `依据 ${now.basis}` : '', now.recordedAt ? `${formatInstant(now.recordedAt, { precision: 'minute' })} 起` : '', before.length ? `原来 ${rateText(before[0].bps)}` : ''].filter(Boolean).join('，')}`}</span>
                </span>
              ) : (
                unset
              ),
            ] as const;
          })}
        />
        {(sells || owed) && confirmation && endings.some((ending) => !rates[ending]) ? <p className="text-idpxyz-breadcrumb">{confirmation === 'EFFECTIVE_DELIVERY_FINALIZED' ? '没定的，遇上那样结束的货，这笔费用会停着等定。' : '没定的，货那样结束了也照全额收。'}</p> : null}
      </Part>
      <Part title="几件货一起的金额">
        <Facts
          rows={[
            ['怎么分到各件', split ? (split.form ? wordOf(split.form) : <Quiet>{`规则 ${split.rule} 还没写怎么分`}</Quiet>) : unset],
            ['照哪条规则', split?.form ? <span className="font-mono">{split.rule}</span> : ''],
            ['哪些事的成本记到它', triggers.map(wordOf).join('、')],
          ]}
        />
        {split?.form === 'NOT_APPLICABLE' ? <p className="text-idpxyz-breadcrumb">不往各件上摊，摊得到这笔钱的货都不出毛利。</p> : null}
        {!split?.form ? <p className="text-idpxyz-breadcrumb">{`一车拉几票、一批报关几件这样的${buys ? '成本' : '金额'}，没定怎么分就到不了各件，毛利要等它。`}</p> : null}
      </Part>
      {registeredAt ? <p className="type-caption text-idpxyz-breadcrumb">{`最近登记 ${formatInstant(registeredAt, { precision: 'minute' })}`}</p> : null}
    </Frame>
  );
}
