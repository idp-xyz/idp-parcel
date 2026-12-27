import type { ReactNode } from 'react';
import { Building2, CirclePause, Truck, UserRound } from 'lucide-react';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { codeTaskHash } from '../charge-codes/charge-codes-address';
import { casesHash } from '../customs/cases-address';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { zoneWords } from '../document-numbering/rows';
import { feeItemHash } from '../fee-items/fee-items-address';
import { formatInstant } from '../moment';
import { Quiet } from '../operations/node-ops-parts';
import { segmentHash } from '../operations/segment-records';
import { Facts } from '../operations/TransportSheets';
import { chargeReasonLabels } from '../party/charge-conditions';
import { linkClass } from '../party/party-workspace-parts';
import { refHash, refPageHash } from '../party/ref-links';
import { supplierWorkspaceHash } from '../party/supplier-agreements-address';
import { zoneTablesHash } from '../pricing/price-card-address';
import { feeItemWithCode } from '../settlement/fee-item-names';
import { formatMoney } from '../settlement/money';
import { Note } from '../shipment-request/shipment-fields';
import { waitedText } from '../shipment-request/shipment-tasks';
import { clockText } from './settlement-parameters-draft';
import { companyText, stallSide, stallTitle, type Names } from './ParameterTables';
import { billingMomentOf, customerGapWords, customsStall, cycleText, momentsText, stallCause, supplierGapWords, type Bases, type CompanyRow, type Conversions, type CustomerRow, type Stall, type StallFix, type SupplierRow } from './settlement-parameters-words';

// 右栏：一户、一家供应商、全公司的一样现在怎么定的，还缺什么；一笔停着的计费缺什么、去哪里补。

export const Go = ({ href, children }: { href: string; children: ReactNode }) => (
  <a className={`${linkClass} !whitespace-normal`} href={href}>
    {children}
  </a>
);
const none = <Quiet>没定</Quiet>;
interface SheetBase {
  names: Names;
  actions: readonly SheetAction[];
  onClose: () => void;
}

// ── 客户 ──

export function CustomerSheet({ row, names, actions, onStalls, onClose }: SheetBase & { row: CustomerRow; /** 看这一户停着的几笔。 */ onStalls: () => void }) {
  const { account, customer, entity, currency, policy, payer, basis, contracts, moment, whole, estimate, cutoff, cycle, reweigh, free, controlled, idle, unsure, gaps, stalled } = row;
  return (
    <Frame icon={UserRound} title={names.party(customer)} intro={account ? <span className="font-mono">{account}</span> : '还没开户'} actions={actions} onClose={onClose}>
      {gaps.length ? <Note>{gaps.map((gap) => `${customerGapWords[gap].short}：${customerGapWords[gap].why}。`).join('')}</Note> : null}
      {idle ? <Note good={!!account}>{account ? '没有在用的合同照这一户结，新的货不会再记到它上面。' : '合同或结算政策已经到期，早先接的货还停着等它开户。'}</Note> : null}
      {gaps.includes('moment') && whole ? <Note>定过的是整票的；停着的这几笔是逐件算的，还要定逐件的。</Note> : null}
      {stalled ? (
        <Note>
          {`有 ${stalled} 笔费用停在这一户上。`}
          <button type="button" className={`${linkClass} ml-1`} onClick={onStalls}>
            去看缺什么
          </button>
        </Note>
      ) : null}
      <Part title="和谁结">
        <Facts
          rows={[
            ['本公司', <Go href={refHash('legal-entity', entity)}>{names.entity(entity)}</Go>],
            ['币种', currency],
            ['付款方', payer ? names.party(payer) : ''],
            ['合同', contracts.length ? <span className="space-x-2">{[...new Set(contracts.map(({ objectId }) => objectId))].map((id) => <Go key={id} href={refHash('contract', id)}>{id}</Go>)}</span> : ''],
            ['结算政策', policy],
            ['开户依据', basis && !contracts.some(({ objectId }) => objectId === basis) ? basis : ''],
          ]}
        />
      </Part>
      <Part title="费用几时算、怎么算">
        <Facts
          rows={[
            ['几时计费', moment || whole ? momentsText(row, 'label') : free ? '不用定，合同写明不收销售价' : none],
            ['价格范围', moment?.scope ?? whole?.scope ?? estimate?.scope ?? ''],
            ['下单前估价', estimate ? '照销售价格表逐件试算，加起来占额度' : controlled ? none : unsure ? '没定，合同没有读到，说不准要不要' : '不用估，合同不要求先占额度'],
            ['实测和申报不一样', reweigh === undefined ? '不自动调，差额停着等人定' : `按实测补收或退还，依据 ${reweigh}`],
          ]}
        />
      </Part>
      <Part title="对账单">
        <Facts
          rows={[
            ['多久一张', cycle ? cycleText(cycle) : none],
            ['从哪天起', cycle ? `${cycle.since} 之后` : ''],
            ['几点截单', cutoff ? `每天 ${clockText(cutoff.minute)}，${zoneWords(cutoff.zone)}` : none],
          ]}
        />
      </Part>
    </Frame>
  );
}

// ── 供应商 ──

export function SupplierSheet({ row, names, actions, onClose }: SheetBase & { row: SupplierRow }) {
  const { supplier, entity, agreements, payables, auditor, auditorVoid, approver, ceilings, idle, gaps } = row;
  return (
    <Frame icon={Truck} title={names.party(supplier)} intro={<span className="font-mono">{supplier}</span>} actions={actions} onClose={onClose}>
      {gaps.length ? <Note>{gaps.map((gap) => (gap === 'auditor' && auditorVoid ? '早先登的审核人不是一位操作者，谁都审不了这家的账单，要重定。' : `${supplierGapWords[gap].short}：${supplierGapWords[gap].why}。`)).join('')}</Note> : null}
      {idle ? <Note good>没有在用的协议，新的成本不会再出；手上还有账单没审的，审核人和应付账户照样要定。</Note> : null}
      <Part title="和谁结">
        <Facts
          rows={[
            ['本公司', <Go href={refHash('legal-entity', entity)}>{names.entity(entity)}</Go>],
            ['协议', agreements.length ? <Go href={supplierWorkspaceHash(agreements[0].objectId)}>{[...new Set(agreements.map(({ objectId }) => objectId))].join('、')}</Go> : ''],
          ]}
        />
      </Part>
      <Part title="应付记到哪">
        {payables.length ? <Facts rows={payables.map(({ currency, account }) => [currency, <span className="font-mono">{account}</span>] as const)} /> : <p className="text-idpxyz-breadcrumb">还没有应付账户。</p>}
      </Part>
      <Part title="账单谁审">
        <Facts
          rows={[
            ['审核人', auditor ? names.auditor(auditor) : none],
            ...[...ceilings].map(([currency, minor]) => [`${currency} 升级`, /^0+$/.test(minor) ? '每一行都要升级' : `一行超过 ${formatMoney(minor, currency)} 要升级`] as const),
            ...(ceilings.size || approver ? [['升级以后', approver ? `由${names.auditor(approver)}再批` : '没定谁再批，超过的那几行谁都通过不了'] as const] : []),
          ]}
        />
      </Part>
    </Frame>
  );
}

// ── 全公司 ──

export function CompanySheet({ row, bases, conversions, names, actions, onClose }: SheetBase & { row: CompanyRow; bases: Bases | undefined; conversions: Conversions }) {
  const text = companyText(row, bases, conversions);
  const idle = row.kind === 'trigger' ? '现在没有协议按这种情形收费，不用定。' : '结算账户上只用着一种币，还不用折。价格表有别的币种的，先定好也行。';
  return (
    <Frame icon={Building2} title={row.title} intro="全公司定一次" actions={actions} onClose={onClose}>
      <p>{`${row.why}。`}</p>
      {row.kind === 'conversion' && conversions.reporting ? (
        <Part title="现在怎么定的">
          <Facts
            rows={[
              ['本位币', conversions.reporting],
              ...[...conversions.series].map(([currency, series]) => [currency, <Go href="#/reference-series">{series}</Go>] as const),
              ...conversions.missing.map((currency) => [currency, <span className="text-idpxyz-danger">没定用哪条汇率</span>] as const),
            ]}
          />
        </Part>
      ) : row.kind === 'trigger' && row.feeItem ? (
        <Part title="现在怎么定的">
          <Facts rows={[['成本记哪项', <Go href={feeItemHash(row.feeItem)}>{feeItemWithCode(row.feeItem)}</Go>]]} />
        </Part>
      ) : (
        <Part title="现在怎么定的">
          <p>{text || (row.state === 'spare' ? idle : row.state === 'unknown' ? '还没定。供应商协议没有读到，说不准用不用得到。' : row.kind === 'confirm' || row.kind === 'cut' ? '还没放行。' : '还没定。')}</p>
        </Part>
      )}
      {row.kind === 'conversion' && row.state === 'missing' && !conversions.reporting ? <p>{`结算账户上用着 ${conversions.used.join('、')}，还没定折成哪一种。`}</p> : null}
      {row.suppliers.length ? (
        <Part title="用在哪几家的协议上">
          <p>{row.suppliers.map(names.party).join('、')}</p>
        </Part>
      ) : null}
      {row.registeredAt ? <p className="type-caption text-idpxyz-breadcrumb">{`${formatInstant(row.registeredAt, { precision: 'minute' })} 定的`}</p> : null}
    </Frame>
  );
}

// ── 停着的计费 ──

/** 缺的在别的页补的，去哪里；`short` 写在列表那一行的按钮上。 */
export const elsewhere: Partial<Record<StallFix, { label: string; short: string; href: string }>> = {
  codes: { label: '去给费用代码归类', short: '去归类', href: codeTaskHash('sort') },
  card: { label: '去看价格表', short: '看价格表', href: refPageHash('price-card') },
  zones: { label: '去看分区表', short: '看分区表', href: zoneTablesHash },
  series: { label: '去看汇率与燃油费率', short: '看汇率', href: '#/reference-series' },
  record: { label: '去看计费记录', short: '看计费记录', href: '#/pricing-evaluation' },
  charge: { label: '去看客户费用', short: '看客户费用', href: '#/charges-billing' },
};
export function StallSheet({ row, shipment, names, now, actions, onClose }: SheetBase & { row: Stall; /** 这件货在哪张运单上；没认出来是空的。 */ shipment: string; now: number }) {
  const { short, text, fix, auto } = stallCause(row.cause);
  const place = elsewhere[fix];
  const clears = customsStall(row);
  return (
    <Frame icon={CirclePause} title={stallTitle(row, names)} intro={stallSide(row, names)} actions={actions} onClose={onClose}>
      <Part title={short}>
        <p>{text}</p>
        {place ? (
          <p>
            <Go href={place.href}>{place.label}</Go>
          </p>
        ) : null}
        {row.buy && fix !== 'trigger' ? <p className="text-idpxyz-breadcrumb">这一笔照当时那一版供应商协议算。协议写明了价格表哪一版的，价格表出了新版也不会换过去：要到这一段上作废成本，照新协议重算。</p> : null}
        {!auto && fix !== 'none' ? <p className="text-idpxyz-breadcrumb">这种系统不会自己再算，补好以后点「续办」。</p> : null}
      </Part>
      <Part title="是哪一笔">
        <Facts
          rows={[
            ['停了多久', `${waitedText(row.stoppedAt, now)}，${formatInstant(row.stoppedAt, { precision: 'minute' })} 停的`],
            ['运单', shipment ? <Go href={shipmentDetailHash(shipment)}>{names.parcel(row.parcel)}</Go> : row.parcel ? names.parcel(row.parcel) : ''],
            ['件数', row.buy && row.parcels > 1 ? `${row.parcels} 件` : ''],
            ['账户', row.account],
            ['供应商', row.supplier ? names.party(row.supplier) : ''],
            ['哪种情形', row.buy ? (chargeReasonLabels[row.moment] ?? row.moment) : ''],
            [clears ? '清关单' : '运输段', row.scope ? <Go href={clears ? casesHash({ keyword: row.scope }) : segmentHash(row.scope)}>{row.scope}</Go> : ''],
            ['协议', row.agreement ? <Go href={supplierWorkspaceHash(row.agreement.split('/')[0])}>{row.agreement}</Go> : ''],
            ['几时计费', row.buy ? '' : (billingMomentOf(row.moment)?.short ?? row.moment)],
          ]}
        />
      </Part>
    </Frame>
  );
}
