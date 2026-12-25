import { Fragment, useState, type ReactNode } from 'react';
import { LineChart, Split } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { labelFor } from '../../vocabulary/status';
import { Frame, Part } from '../customs/CustomsSheets';
import { goodsName, parcelNote } from '../exceptions/exception-words';
import { Small } from '../exceptions/parts';
import { formatInstant } from '../moment';
import { GoodsList, GoodsName } from '../operations/SegmentSheet';
import { SheetWaiting } from '../operations/SheetWaiting';
import { Facts, Head } from '../operations/TransportSheets';
import type { TransportNames } from '../operations/use-transport-names';
import { linkClass } from '../party/party-workspace-parts';
import type { DirectOperatingDispositionRecord, OperatingResultRecord } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { technicalRows } from '../settlement/ops-ui';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { operatingPage } from './operating-address';
import { loadAllocation, loadParcel, type ParcelInHand } from './operating-books';
import { allocationPill, allocationText, basisGroups, basisTitle, conversionText, fixOf, hasLeft, isLoss, missingClauses, placeOf, sideText, signedAmount, silentBases, sourceName, standingOf } from './operating-words';

// 一件货的毛利怎么来的、算不出来的去哪里补；一笔几件货一起的成本分给了谁。

interface SheetProps {
  id: string;
  names: TransportNames;
  onClose: () => void;
}
const waitingOn = { page: operatingPage, endpoint: 'GET /settlement-operating-results' } as const;
const minute = (at: string) => formatInstant(at, { precision: 'minute' });
const Go = ({ href, mono, children }: { href: string; mono?: boolean; children: ReactNode }) => (
  <a className={`${linkClass} !whitespace-normal${mono ? ' break-all font-mono' : ''}`} href={href}>
    {children}
  </a>
);

/** 一个口径的毛利：先说赚了多少，再逐项列收进来的和付出去的。各项照册列，页面不求和。 */
function Result({ record, names }: { record: OperatingResultRecord; names: TransportNames }) {
  const loss = isLoss(record.margin);
  return (
    <>
      <p className="flex flex-wrap items-center gap-2">
        <span className={`font-mono type-title tabular-nums ${loss ? 'text-[color:var(--ds-status-danger-fg)]' : 'text-idpxyz-textBright'}`}>{formatMoney(record.margin, record.currency)}</span>
        {loss ? <StatusPill label="亏本" tone="bad" /> : null}
      </p>
      <ul aria-label="怎么来的" className="space-y-2.5">
        {record.components.map((each) => {
          const place = placeOf(each);
          const named = sourceName(each, names.who);
          const role = labelFor(each.role);
          return (
            <li key={`${each.role}/${each.source}/${each.effect}/${each.amount}`}>
              <span className="flex items-start justify-between gap-3 text-idpxyz-textBright">
                <span className="min-w-0 break-words">{named || role}</span>
                <span className="whitespace-nowrap font-mono tabular-nums">{signedAmount(each, record.currency)}</span>
              </span>
              {named || place ? (
                <Small>
                  {named ? role : null}
                  {named && place ? '，' : null}
                  {place ? (
                    <>
                      {place.lead}{' '}
                      <Go href={place.href} mono>
                        {place.label}
                      </Go>
                    </>
                  ) : null}
                </Small>
              ) : null}
              {each.allocation ? <Small>{allocationText(each.allocation)}</Small> : null}
              {each.conversion ? <Small>{conversionText(each.conversion)}</Small> : null}
            </li>
          );
        })}
      </ul>
      <Small>{`截至 ${minute(record.asOf)}`}</Small>
    </>
  );
}
/** 一个口径算不出来：缺的是哪几样，点名的打得开，能去补的给去处。 */
function Missing({ record, row }: { record: DirectOperatingDispositionRecord; row: ParcelInHand }) {
  return (
    <>
      <ul aria-label="缺什么" className="space-y-2">
        {missingClauses(record, row).map(({ lead, refs, rest, going }, index) => (
          <li key={index} className="break-words">
            {lead}
            {refs.map(({ label, href }, at) => (
              <Fragment key={`${label}/${at}`}>
                {at ? '、' : null}
                {href ? (
                  <Go href={href} mono>
                    {label}
                  </Go>
                ) : (
                  <span className="break-all font-mono">{label}</span>
                )}
              </Fragment>
            ))}
            {rest}
            {going ? (
              <>
                {' '}
                <Go href={going.href}>{going.label}</Go>
              </>
            ) : null}
          </li>
        ))}
      </ul>
      <Small>{`${minute(record.recordedAt)} 算到这里`}</Small>
    </>
  );
}

export function ParcelSheet({ id, names, onClose }: SheetProps) {
  const { answer, retry } = useAnswer(['settlement', 'operating-parcel', id], () => loadParcel(id));
  const row = answer?.kind === 'outcome' ? answer.body : null;
  const numberOf = useParcelNumbers([id]);
  if (!row) return <SheetWaiting {...waitingOn} icon={LineChart} id="这件货" answer={answer} retry={retry} gone="这件货还没有算过毛利，或者它的客户不在你能看到的范围里。" onClose={onClose} />;
  const { pill, note } = standingOf(row);
  const fix = fixOf(row);
  const { customerAccountId, cancelled } = numberOf(id);
  return (
    <Frame
      icon={LineChart}
      title={goodsName(id, numberOf)}
      intro={customerAccountId ? names.customer(customerAccountId) : '客户费用减去为这件货付给供应商的'}
      actions={fix ? [{ label: fix.label, title: note, main: true, run: () => void (window.location.hash = fix.href) }] : []}
      onClose={onClose}
    >
      <Head pill={pill}>{note}</Head>
      {basisGroups(row).map((group) => (
        <Part key={group.bases.join('+')} title={basisTitle(group.bases)}>
          {group.kind === 'result' ? <Result record={group.record} names={names} /> : <Missing record={group.record} row={row} />}
        </Part>
      ))}
      {silentBases(row).map((basis) => (
        <Part key={basis} title={basisTitle([basis])}>
          <p>收的和付的都还没有数，有了一笔就开始算。</p>
        </Part>
      ))}
      <Part title="哪件货">
        <GoodsList objects={[id]} numberOf={numberOf} note={parcelNote(numberOf)} aside={() => (cancelled ? <StatusPill label="已取消" tone="muted" /> : null)} />
        <p className="text-idpxyz-breadcrumb">只算直接收付：不含本公司自己收寄、分拣这些作业的成本。</p>
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '分析范围', value: row.scope },
          ...row.results.flatMap(({ basis, period, version, corrects, recordedAt, components }) => [
            { label: `${labelFor(basis)}账期`, value: period },
            { label: `${labelFor(basis)}计算版本`, value: version },
            { label: `${labelFor(basis)}纠错自`, value: corrects },
            { label: `${labelFor(basis)}登记时间`, value: formatInstant(recordedAt) },
            ...components.map(({ role, source }) => ({ label: `${labelFor(basis)}，${labelFor(role)}`, value: source })),
          ]),
          ...row.dispositions.flatMap(({ basis, disposition, reason }) => [
            { label: `${labelFor(basis)}答案`, value: labelFor(disposition) },
            { label: `${labelFor(basis)}原因`, value: reason },
          ]),
        ])}
      />
    </Frame>
  );
}

/** 一次分得多的先摆头一批。 */
const shownAtFirst = 50;
export function AllocationSheet({ id, names, onClose }: SheetProps) {
  const { answer, retry } = useAnswer(['settlement', 'operating-allocation', id], () => loadAllocation(id));
  const row = answer?.kind === 'outcome' ? answer.body : null;
  const [all, setAll] = useState(false);
  const portions = row?.portions ?? [];
  const shown = all ? portions : portions.slice(0, shownAtFirst);
  const numberOf = useParcelNumbers(shown.map(({ target }) => target));
  if (!row) return <SheetWaiting {...waitingOn} icon={Split} id="这次分摊" answer={answer} retry={retry} gone="没有这次分摊，或者分到的货不全在你能看到的范围里。" onClose={onClose} />;
  const place = placeOf(row);
  return (
    <Frame icon={Split} title={sourceName(row, names.who) || '一笔共享的钱'} intro="几件货一起的钱，照规则分到每一件；只影响毛利，不改该收谁、该付谁多少" actions={[]} onClose={onClose}>
      <Head pill={allocationPill(row)}>{portions.length ? `分给 ${portions.length} 件` : ''}</Head>
      <Part title="哪笔钱">
        <Facts
          rows={[
            ['是哪种钱', sideText(row)],
            ['一共', formatMoney(row.sourceAmount, row.currency)],
            [place?.lead ?? '', place ? <Go key="place" href={place.href} mono>{place.label}</Go> : ''],
            ['照哪条规则', <span key="rule" className="break-all font-mono">{row.rule}</span>],
            ['分摊时间', minute(row.allocatedAt)],
          ]}
        />
      </Part>
      <Part title="分给了谁">
        {portions.length ? (
          <ul aria-label="分给了谁" className="space-y-2">
            {shown.map(({ target, amount }) => (
              <li key={target} className="flex items-start justify-between gap-3">
                <span className="min-w-0">
                  <GoodsName object={target} numberOf={numberOf} />
                  {numberOf(target).documentNumber ? <Small>{parcelNote(numberOf)(target)}</Small> : null}
                </span>
                <span className="whitespace-nowrap font-mono tabular-nums text-idpxyz-textBright">{formatMoney(amount, row.currency)}</span>
              </li>
            ))}
            {portions.length > shown.length ? (
              <li>
                <button type="button" className={linkClass} onClick={() => setAll(true)}>
                  还有 {portions.length - shown.length} 件
                </button>
              </li>
            ) : null}
          </ul>
        ) : (
          <p>一件都没分到：没有合适的货，或者没有可以照着分的重量与收入。</p>
        )}
        {hasLeft(row) ? <p className="text-idpxyz-textBright">{`没分出去 ${formatMoney(row.unallocatedAmount, row.currency)}`}</p> : null}
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '分摊编号', value: row.allocation },
          { label: '来源金额', value: row.source },
          { label: '费用项目', value: row.feeItem },
          { label: '供应商', value: row.supplier },
          { label: '版本', value: row.version },
          { label: '纠错自', value: row.corrects },
          { label: '登记时间', value: formatInstant(row.recordedAt) },
        ])}
      />
    </Frame>
  );
}
