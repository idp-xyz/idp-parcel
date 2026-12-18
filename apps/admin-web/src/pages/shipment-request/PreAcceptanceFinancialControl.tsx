import { useEffect, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { StatusPill } from '../../components/StatusPill';
import { OperatorRefusalNote, SectionError, TechnicalDetails } from '../../components/states';
import { formatInstant } from '../moment';
import { currencyMinorScale } from '../refdata-names';
import { useRefdataNames } from '../use-refdata-names';
import { RefLink } from '../party/RefLink';
import { refHash } from '../party/ref-links';
import { formatMinorAmount } from '../settlement/money';
import type { PreAcceptanceEstimateRecord } from '../settlement/api';
import type { ShipmentRequestDetail } from './api';
import { holdPhraseOf } from './detail-now';
import { financialControlConclusionOf } from './financial-control';
import { foldedRowsOf } from './goods-view';
import { lastAttemptOf } from './last-attempt';
import { decimalMoney, majorUnitMoney } from './major-unit-money';
import { useServiceProductName } from './use-service-product-name';
import { useChargeCodeCatalogue } from '../pricing/use-charge-code-catalogue';
import { estimateBlockStateOf, normalisedEstimateOf, type EstimateBlockState, type EstimateSectionView, type ParcelEstimateView } from './pre-acceptance-estimate';
import { ParcelNo } from './refs';
import { ResumeNoteText } from './resume-note';
import { usePreAcceptanceEstimates } from './use-pre-acceptance-estimates';

// 运单详情「费用」里受理前的那一半（ADR-0379 决定四）。结论来自委托详情，估价与占用来自结算。主数字按币种目录的小数位
// 写成主单位；最小币单位留在这一块的技术详情。目录小数位还没读到时不换算。已经形成的客户费用不在这里，由详情正文另摆。

export function PreAcceptanceFinancialControl({
  view,
  onHold,
}: {
  view: ShipmentRequestDetail;
  /** 当前版本占用写成的那一句，给详情的「现在」。没有占用时交 null。调用方要给稳定的函数。 */
  onHold?: (phrase: string | null) => void;
}) {
  const { answer, retry } = usePreAcceptanceEstimates(view.shipmentRequestId);
  const names = useRefdataNames();
  // 估价各行按计价「费用代码」目录上的名称显示，目录读回时重绘。
  useChargeCodeCatalogue();
  const estimate = estimateBlockStateOf(
    answer,
    { currentVersion: view.submissionVersionId, controlOutcome: view.financialControl?.outcome },
    lastAttemptOf(view.acceptanceTask),
  );
  const rawEstimates = answer?.kind === 'outcome' ? (answer.body.estimates ?? []).map(normalisedEstimateOf) : [];
  const phrase = holdPhrase(estimate, rawEstimates, (currency) => currencyMinorScale(currency, names));
  useEffect(() => {
    onHold?.(phrase);
  }, [phrase, onHold]);
  return (
    <div className="flex flex-col gap-3 type-body">
      <ConclusionPart view={view} suppressed={phrase !== null} />
      <EstimatePart state={estimate} rawEstimates={rawEstimates} retry={retry} />
    </div>
  );
}

function holdPhrase(
  state: EstimateBlockState,
  rawEstimates: readonly PreAcceptanceEstimateRecord[],
  scaleOf: (currency: string) => number | undefined,
): string | null {
  if (state.kind !== 'formed') return null;
  const section = state.sections.find((item) => item.isCurrent);
  if (!section) return null;
  const raw = rawEstimates.find((item) => item.submissionVersion === section.submissionVersion);
  return holdPhraseOf(
    section.occupations.map((occupation, index) => {
      const source = raw?.occupations[index];
      return {
        kind: occupation.kind,
        status: occupation.status,
        amount: shownAmount(occupation.amount, source?.amount, source?.currency, scaleOf),
        ...(occupation.shareReleased
          ? { shareReleased: shownAmount(occupation.shareReleased, source?.shareReleasedAmount, source?.currency, scaleOf) }
          : {}),
      };
    }),
  );
}

function shownAmount(fallback: string, minor: string | undefined, currency: string | undefined, scaleOf: (currency: string) => number | undefined): string {
  if (minor === undefined || currency === undefined) return fallback;
  const scale = scaleOf(currency);
  return scale === undefined ? fallback : majorUnitMoney(minor, currency, scale);
}

function ConclusionPart({ view, suppressed }: { view: ShipmentRequestDetail; suppressed: boolean }) {
  if (suppressed) return null;
  const conclusion = financialControlConclusionOf(view.financialControl);
  if (conclusion === null) return <p>受理前财务控制还没判。</p>;
  if (conclusion.verdict === '通过') return null;
  return (
    <div className="flex flex-col gap-1">
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill label={conclusion.verdict} tone={conclusion.tone} />
        {conclusion.detail ? <span>{conclusion.detail}</span> : null}
      </p>
      {conclusion.items.length > 0 && (
        <ul className="flex flex-col gap-0.5">
          {conclusion.items.map((item) => (
            <li key={item.key}>{item.text}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function EstimatePart({
  state,
  rawEstimates,
  retry,
}: {
  state: EstimateBlockState;
  rawEstimates: readonly PreAcceptanceEstimateRecord[];
  retry: () => void;
}) {
  switch (state.kind) {
    case 'loading':
      return (
        <p role="status" className="text-idpxyz-textMuted">
          正在读估价…
        </p>
      );
    case 'unconfigured':
      return <p className="text-idpxyz-textMuted">{state.text}</p>;
    case 'refused':
      return <OperatorRefusalNote kind={state.refusal} what={state.what} />;
    case 'problem':
      return (
        <div className="text-idpxyz-textMuted">
          <p>{state.text}</p>
          <TechnicalDetails rows={state.technical} />
        </div>
      );
    case 'unreachable':
      return <SectionError title={state.title} description={state.description} technical={state.technical} onRetry={retry} />;
    case 'none':
      return (
        <div className="flex flex-col gap-1">
          <p>{state.note}</p>
          {state.resume ? (
            <p>
              <ResumeNoteText note={state.resume} />
            </p>
          ) : null}
        </div>
      );
    case 'formed':
      return <FormedEstimates state={state} rawEstimates={rawEstimates} />;
  }
}

function FormedEstimates({
  state,
  rawEstimates,
}: {
  state: Extract<EstimateBlockState, { kind: 'formed' }>;
  rawEstimates: readonly PreAcceptanceEstimateRecord[];
}) {
  const current = state.sections.filter((section) => section.isCurrent);
  const earlier = state.sections.filter((section) => !section.isCurrent);
  return (
    <div className="flex flex-col gap-3">
      {state.gapNote ? <p>{state.gapNote}</p> : null}
      {state.resume ? (
        <p>
          <ResumeNoteText note={state.resume} />
        </p>
      ) : null}
      {current.map((section) => (
        <EstimateSection key={section.submissionVersion} section={section} raw={rawOf(rawEstimates, section)} />
      ))}
      {earlier.length > 0 && (
        <details>
          <summary className="cursor-pointer text-idpxyz-textMuted">此前的估价</summary>
          <div className="mt-2 flex flex-col gap-3">
            {earlier.map((section) => (
              <EstimateSection key={section.submissionVersion} section={section} raw={rawOf(rawEstimates, section)} />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

function rawOf(rawEstimates: readonly PreAcceptanceEstimateRecord[], section: EstimateSectionView): PreAcceptanceEstimateRecord | undefined {
  return rawEstimates.find((item) => item.submissionVersion === section.submissionVersion);
}

function EstimateSection({ section, raw }: { section: EstimateSectionView; raw: PreAcceptanceEstimateRecord | undefined }) {
  const names = useRefdataNames();
  const productName = useServiceProductName(section.serviceProduct);
  const scale = raw ? currencyMinorScale(raw.currency, names) : undefined;
  const total = raw ? majorUnitMoney(raw.totalAmount, raw.currency, scale) : section.total;
  const scaleMissing = raw !== undefined && scale === undefined;
  const technical = [
    ...section.technical,
    ...(raw && scale !== undefined ? [{ label: '估价合计（最小币单位）', value: formatMinorAmount(raw.totalAmount, raw.currency) }] : []),
  ];
  const holdCoversTotal = section.occupations.length > 0;
  return (
    <div className="flex flex-col gap-2">
      {holdCoversTotal ? null : <p className="font-mono text-idpxyz-textBright">{total}</p>}
      {scaleMissing ? <p className="text-idpxyz-textMuted">这一币种的小数位还没读到，金额先按最小币单位显示。</p> : null}
      <p className="text-idpxyz-textMuted">
        试算于 <span className="font-mono">{formatInstant(section.trialAt)}</span>
      </p>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>
          价卡 <RefLink kind="price-card" id={section.priceCard.plan} text={section.priceCard.text} />
        </span>
        <span>
          产品{' '}
          {section.serviceProduct && productName ? (
            <a
              href={refHash('service-product', section.serviceProduct)}
              title={section.serviceProduct}
              className="text-idpxyz-accent hover:underline focus-visible:underline"
            >
              {productName}
            </a>
          ) : section.serviceProduct ? (
            <RefLink kind="service-product" id={section.serviceProduct} />
          ) : (
            '没申报或未记'
          )}
        </span>
      </p>
      {section.detailNote ? <p className="text-idpxyz-textMuted">{section.detailNote}</p> : null}
      <ParcelMoney parcels={section.parcels} raw={raw} />
      {section.occupationNote ? <p>{section.occupationNote}</p> : null}
      {section.occupations.map((occupation, index) => {
        const source = raw?.occupations[index];
        const amount = source ? majorUnitMoney(source.amount, source.currency, currencyMinorScale(source.currency)) : occupation.amount;
        const shareReleased =
          occupation.shareReleased && source?.shareReleasedAmount
            ? majorUnitMoney(source.shareReleasedAmount, source.currency, currencyMinorScale(source.currency))
            : occupation.shareReleased;
        return (
          <div key={occupation.id}>
            <p>
              {occupation.status}
              {section.occupations.length > 1 ? (
                <>
                  {' · '}
                  <span className="font-mono">{amount}</span>
                </>
              ) : null}
            </p>
            {shareReleased ? (
              <p>
                包裹取消已释放 <span className="font-mono">{shareReleased}</span>
              </p>
            ) : null}
            <p className="type-caption text-idpxyz-textMuted">
              {occupation.times.map((time) => `${time.label} ${formatInstant(time.at)}`).join('；')}
            </p>
          </div>
        );
      })}
      <TechnicalDetails rows={technical} title="估价的技术详情" />
    </div>
  );
}

function ParcelMoney({ parcels, raw }: { parcels: ParcelEstimateView[]; raw: PreAcceptanceEstimateRecord | undefined }) {
  const [expanded, setExpanded] = useState(false);
  const { shown, hidden } = foldedRowsOf(parcels, expanded);
  if (parcels.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {shown.map((parcel) => {
        const source = raw?.parcels.find((item) => item.parcel === parcel.parcel);
        const subtotal = source ? majorUnitMoney(source.totalAmount, source.currency, currencyMinorScale(source.currency)) : parcel.subtotal;
        return (
          <div key={parcel.parcel}>
            {parcels.length > 1 ? <ParcelNo parcelId={parcel.parcel} /> : null}
            {parcel.weight !== '未记' ? <p className="text-idpxyz-textMuted">计价重量 {parcel.weight}</p> : null}
            {parcel.charges === null ? (
              <p className="text-idpxyz-textMuted">费用行未记</p>
            ) : (
              parcel.charges.map((line, index) => {
                // 费用行是试算当时记下的主单位金额：按目录小数位补齐尾零，与上面的冻结金额同一种写法。
                const recorded = source?.chargeLines?.[index];
                const amount = recorded ? decimalMoney(recorded.amount, recorded.currency, currencyMinorScale(recorded.currency)) : line.amount;
                return (
                  <p key={`${line.code}-${index}`}>
                    {line.label}
                    {line.effect === '加项' ? '' : `（${line.effect}）`} {amount}
                  </p>
                );
              })
            )}
            {parcels.length > 1 ? <p className="font-mono text-idpxyz-textMuted">小计 {subtotal}</p> : null}
          </div>
        );
      })}
      {hidden > 0 && (
        <Button variant="ghost" size="sm" onClick={() => setExpanded(true)}>
          展开其余 {hidden} 件
        </Button>
      )}
      {expanded && foldedRowsOf(parcels, false).hidden > 0 && (
        <Button variant="ghost" size="sm" onClick={() => setExpanded(false)}>
          收起
        </Button>
      )}
    </div>
  );
}
