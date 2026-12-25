import type { ReactNode } from 'react';
import { Receipt, Truck } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { hashWithQueryValue } from '../../templates/address-query';
import { labelFor } from '../../vocabulary/status';
import { Frame, Part } from '../customs/CustomsSheets';
import { actOf } from '../exceptions/exception-acts';
import { parcelNote } from '../exceptions/exception-words';
import { actionsOf, Small, Waits } from '../exceptions/parts';
import { formatInstant } from '../moment';
import { GoodsList } from '../operations/SegmentSheet';
import { SheetWaiting } from '../operations/SheetWaiting';
import { Facts, Head } from '../operations/TransportSheets';
import type { TransportNames } from '../operations/use-transport-names';
import { linkClass } from '../party/party-workspace-parts';
import type { CustomerChargeRecord } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { feeItemLabel, pricedWeightLabel, pricedWeightText, weightBasisText } from '../settlement/ops-refs';
import { technicalRows } from '../settlement/ops-ui';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { chargeAlso, chargeTurn, type ChargeAct, type Hands } from './charges-acts';
import { chargesHash, chargesPage } from './charges-address';
import { loadCharge, loadCost } from './charges-books';
import { adjustmentAmount, adjustmentWhy, awaitedText, chargeName, costNote, costPill, endingOf, netOf, originText, parcelsOf, partyOf, progressNote, progressPill } from './charges-words';

// 一笔客户费用、一版预期成本的右栏：收的是哪件货、向谁收、怎么算出来的、确认了没有、调整过几次、进了哪张单。

interface SheetProps {
  id: string;
  names: TransportNames;
  onClose: () => void;
}
const waitingOn = { page: chargesPage, endpoint: 'GET /settlement-charges' } as const;
const minute = (at: string) => formatInstant(at, { precision: 'minute' });
const Go = ({ href, mono, children }: { href: string; mono?: boolean; children: ReactNode }) => (
  <a className={`${linkClass}${mono ? ' break-all font-mono' : ''}`} href={href}>
    {children}
  </a>
);
const statementHash = (statement: string) => hashWithQueryValue('#/reconciliation', 'q', statement);
const evaluationHash = (evaluation: string) => hashWithQueryValue('#/pricing-evaluation', 'q', evaluation);
const Statement = ({ number }: { number: string }) => (
  <Go href={statementHash(number)} mono>
    {number}
  </Go>
);

/** 确认：等什么事、到了没有、几时确认的。 */
function Confirmation({ row }: { row: CustomerChargeRecord }) {
  const ending = endingOf(row);
  const awaited = awaitedText(row.requiredBasisKind);
  return (
    <Part title="确认">
      <Facts
        rows={[
          ['要等的事', awaited || '这个费用项目还没登要等什么'],
          ['确认时间', row.confirmedAt ? minute(row.confirmedAt) : row.superseded ? '' : '还没有确认'],
          ['归在哪天', row.attributionDate],
        ]}
      />
      {row.confirmationBases.length ? (
        <ul aria-label="已经到的" className="space-y-1.5">
          {row.confirmationBases.map((basis) => (
            <li key={basis.basisKind}>
              <span className="text-idpxyz-textBright">{ending === basis.basisKind ? labelFor(basis.basisKind) : awaitedText(basis.basisKind)}</span>
              <Small>{`${minute(basis.recordedAt)} 到的`}</Small>
            </li>
          ))}
        </ul>
      ) : null}
      {row.progress === 'RATE_MISSING' ? <p>货没有签收就结束了。先在「结算参数」登「未签收收费比例」：这种结局按原费用收几成；登好以后回到这里确认。</p> : null}
    </Part>
  );
}
function Adjustments({ row }: { row: CustomerChargeRecord }) {
  if (!row.adjustments.length) return null;
  return (
    <Part title="调整">
      <ul aria-label="调整" className="space-y-2.5">
        {row.adjustments.map((each) => (
          <li key={each.adjustment}>
            <span className="flex items-start justify-between gap-3">
              <span className="font-mono text-idpxyz-textBright">{adjustmentAmount(each, row.settlementCurrency)}</span>
              {each.billedOn ? <Statement number={each.billedOn} /> : <StatusPill label="还没出账" tone="muted" />}
            </span>
            <Small>{`${adjustmentWhy(each)}${each.formedAt ? `。${minute(each.formedAt)} 登的` : ''}`}</Small>
            {pricedWeightText(each) ? <Small>{[`${pricedWeightLabel} ${pricedWeightText(each)}`, weightBasisText(each, labelFor)].filter(Boolean).join('；')}</Small> : null}
            {each.evaluation ? (
              <Small>
                <Go href={evaluationHash(each.evaluation)}>看那次怎么算的</Go>
              </Small>
            ) : null}
          </li>
        ))}
      </ul>
      <p className="text-idpxyz-textBright">{`一共收 ${formatMoney(netOf(row).toString(), row.settlementCurrency)}`}</p>
    </Part>
  );
}

export function ChargeSheet({ id, names, hands, onAct, onClose }: SheetProps & { hands: Hands; onAct: (act: ChargeAct, row: CustomerChargeRecord) => void }) {
  const { answer, retry } = useAnswer(['settlement', 'charge', id], () => loadCharge(id));
  const row = answer?.kind === 'outcome' ? answer.body : null;
  const parcels = row ? parcelsOf(row) : [];
  const numberOf = useParcelNumbers(parcels);
  if (!row) return <SheetWaiting {...waitingOn} icon={Receipt} id="费用" answer={answer} retry={retry} gone="没有这笔费用，或者这个客户不在你能看到的范围里。" onClose={onClose} />;
  const turn = chargeTurn(row, hands);
  const party = partyOf(row);
  const company = row.responsibleEntity;
  return (
    <Frame icon={Receipt} title={chargeName(row)} intro={`${minute(row.formedAt)} 算出来的`} actions={actionsOf(turn, chargeAlso(row, hands).filter(({ act }) => act !== actOf(turn)), (act) => onAct(act, row))} onClose={onClose}>
      <Head pill={progressPill(row)}>{row.billedOn ? <Statement number={row.billedOn} /> : progressNote(row)}</Head>
      <Waits turn={turn} />
      {row.supersededBy ? (
        <p>
          <Go href={chargesHash({ open: row.supersededBy })}>看重新算过的那一笔</Go>
        </p>
      ) : null}
      <Part title="哪件货">{parcels.length ? <GoodsList objects={parcels} numberOf={numberOf} note={parcelNote(numberOf)} /> : <p>{originText(row)}</p>}</Part>
      <Part title="向谁收">
        <Facts
          rows={[
            ['客户', party ? (names.parties.get(party) ?? party) : '算出来的时候没有记下，确认不了'],
            ['我方公司', company ? names.who(company) : ''],
            ['记进账户', row.settlementAccount ? <span key="account" className="break-all font-mono">{row.settlementAccount}</span> : ''],
          ]}
        />
      </Part>
      <Part title="怎么算的">
        <Facts
          rows={[
            ['金额', formatMoney(row.settlementAmount, row.settlementCurrency)],
            ['原币', row.originalCurrency === row.settlementCurrency ? '' : formatMoney(row.originalAmount, row.originalCurrency)],
            [pricedWeightLabel, pricedWeightText(row)],
            ['重量与尺寸', weightBasisText(row, labelFor)],
          ]}
        />
        <p>
          <Go href={evaluationHash(row.evaluation)}>看计费记录</Go>
        </p>
      </Part>
      <Confirmation row={row} />
      <Adjustments row={row} />
      <TechnicalDetails
        rows={technicalRows([
          { label: '费用编号', value: row.charge },
          { label: '费用项目', value: row.feeItem },
          { label: '计费记录', value: row.evaluation },
          { label: '来源事实', value: row.sourceFact },
          { label: '确认依据', value: row.confirmationBasis },
          { label: '已到依据', value: row.confirmationBases.map(({ basisKind, basis }) => `${basisKind} ${basis}`).join('；') },
          { label: '收付方向', value: row.chargeDirection ? labelFor(row.chargeDirection) : undefined },
          { label: '合同依据', value: row.contractBasis },
          { label: '计费范围', value: row.primaryChargingScope },
          { label: '换算依据', value: row.conversionStep },
          { label: '替代它的', value: row.supersededBy },
          { label: '调整编号', value: row.adjustments.map(({ adjustment }) => adjustment).join('；') },
        ])}
      />
    </Frame>
  );
}

export function CostSheet({ id, names, onOpen, onClose }: SheetProps & { onOpen: (version: string) => void }) {
  const { answer, retry } = useAnswer(['settlement', 'expected-cost', id], () => loadCost(id));
  const found = answer?.kind === 'outcome' ? answer.body : null;
  const goods = found?.cost.occurrenceMembers ?? [];
  const numberOf = useParcelNumbers(goods);
  if (!found) return <SheetWaiting {...waitingOn} icon={Truck} id="预期成本" answer={answer} retry={retry} gone="没有这一版预期成本。" onClose={onClose} />;
  const { cost, versions } = found;
  return (
    <Frame icon={Truck} title={`${feeItemLabel(cost.feeItem)} ${formatMoney(cost.settlementAmount, cost.settlementCurrency)}`} intro="照供应商协议估的，只作预估，不进对账单" actions={[]} onClose={onClose}>
      <Head pill={costPill(cost)}>{costNote(cost)}</Head>
      <Part title="付给谁">
        <Facts
          rows={[
            ['供应商', cost.supplier ? (names.parties.get(cost.supplier) ?? cost.supplier) : '没记是哪一家'],
            ['协议', <span key="agreement" className="break-all font-mono">{cost.agreement}</span>],
          ]}
        />
      </Part>
      <Part title="哪件货">{goods.length ? <GoodsList objects={goods} numberOf={numberOf} note={parcelNote(numberOf)} /> : <p className="text-idpxyz-breadcrumb">没记是哪件。</p>}</Part>
      <Part title="为哪件事">
        <Facts
          rows={[
            ['发生原因', labelFor(cost.occurrenceReason)],
            [cost.occurrenceReason === 'CUSTOMS_CLEARANCE' ? '报关批次' : '哪一段', cost.occurrenceScope ? <span key="scope" className="break-all font-mono">{cost.occurrenceScope}</span> : ''],
            ['发生时间', minute(cost.occurredAt)],
          ]}
        />
      </Part>
      <Part title="怎么算的">
        <Facts
          rows={[
            ['金额', formatMoney(cost.settlementAmount, cost.settlementCurrency)],
            ['原币', cost.originalCurrency === cost.settlementCurrency ? '' : formatMoney(cost.originalAmount, cost.originalCurrency)],
          ]}
        />
        <p>
          <Go href={evaluationHash(cost.evaluation)}>看计费记录</Go>
        </p>
      </Part>
      {versions.length > 1 ? (
        <Part title={`改过几版（共 ${versions.length} 版）`}>
          <ul aria-label="各版" className="space-y-2">
            {versions.map((each) => (
              <li key={each.version} className="flex items-start justify-between gap-3">
                <span className="min-w-0">
                  <span className="font-mono text-idpxyz-textBright">{formatMoney(each.settlementAmount, each.settlementCurrency)}</span>
                  <Small>{[`${minute(each.recordedAt)} 算的`, costNote(each)].filter(Boolean).join('，')}</Small>
                </span>
                {each.version === cost.version ? (
                  <span className="shrink-0 text-idpxyz-breadcrumb">正看着</span>
                ) : (
                  <button type="button" className={linkClass + ' shrink-0'} onClick={() => onOpen(each.version)}>
                    看这一版
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      <TechnicalDetails
        rows={technicalRows([
          { label: '成本版本', value: cost.version },
          { label: '费用项目', value: cost.feeItem },
          { label: '收费发生项', value: `${cost.occurrence}（${cost.occurrenceVersion}）` },
          { label: '发生依据', value: cost.occurrenceBasis },
          { label: '价格表版本', value: cost.purchaseRuleVersion },
          { label: '计费记录', value: cost.evaluation },
          { label: '换算依据', value: cost.conversionStep },
          { label: '前一版', value: cost.priorVersion },
        ])}
      />
    </Frame>
  );
}
