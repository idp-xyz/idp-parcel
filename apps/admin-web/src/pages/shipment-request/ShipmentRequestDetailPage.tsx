import { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { StateSlot, type TemplateViewState } from '../../templates';
import { useWithdrawMissingObject } from '../my-work/use-missing-object';
import { ShipmentStandingPill } from './ShipmentStandingPill';
import { objectNouns } from '../../vocabulary/objects';
import { problemNote } from './presentation';
import {
  findShipmentRequestView,
  findShipmentRequestViewsByDocumentNumber,
  REQUEST_NOT_VISIBLE_CODE,
  type ApiResult,
  type ShipmentRequestDetail,
  type ViewDetailResponseBody,
} from './api';
import { parcelJourneyOf } from './parcel-journey';
import { useShipmentJourney } from './use-shipment-journey';
import { shipmentDetailSourceOf, type ShipmentRef } from './shipment-ref';
import { customerDisplayOf } from './shipment-request-list';
import { useCustomerNames } from './use-customer-names';
import { shipmentRequestIdsOfDisplay } from './ref-no';
import { documentTypeWords } from '../../vocabulary/document-numbering';
import { ShipmentNo } from './refs';
import { ShipmentDetailBody } from './shipment-detail-body';
import { detailOnBehalfActionOf } from './on-behalf';
import { OnBehalfPanel, type OnBehalfTarget } from './OnBehalfPanel';
import { mayOfferSupplement } from './on-behalf-supplement';
import { OnBehalfSupplementPanel } from './OnBehalfSupplementPanel';
import { shipmentRecordOnBehalfDecision } from '../operator-grants';
import { useMayMakeDecision } from '../use-operator-grants';
import { currentDisplayTimeZone, zoneLabel } from '../moment';
import { refHash } from '../party/ref-links';
import { countryLabel } from '../refdata-names';
import { useRefdataNames } from '../use-refdata-names';
import { useServiceProductName } from './use-service-product-name';
import { selectedLabelHash } from './selected-label-link';

// 运单详情（领域：委托查阅），对 GET /shipment-request-views?shipmentRequestId=… 真实端点取数。地址第二段是屏上那个号——有运单号
// 是运单号、老运单是去前缀的委托标识，壳层的标签、状态栏与最近打开照地址写字；打开时按运单号与这个号可能对应的委托标识一起
// 认出是哪一份（shipment-ref.ts 的 shipmentDetailSourceOf）。
//
// 右栏与收藏进来的整页是同一份正文：标题是运单号和状态，下面两行是客户与客户单号、服务产品与件数，再往下是现在、寄收、
// 这一程、关务、包裹、钱。编号与完整时刻收在技术详情；正文里的短时刻按哪个时区，在标题区说一次。
//
// 「统一不可见结果」（CONTEXT.md）：单份查阅的 404 SHIPMENT_REQUEST_NOT_VISIBLE 是终局业务答案，不存在、越权与其他租户对象同一
// 语义——本页对它只说「找不到」，不按取数失败原因分辨呈现「不存在」与「无权查看」，也不提供重试。

/** 打开详情读到的东西：详情答案，或地址里那个号对上了不止一张运单。 */
type DetailLoad = { kind: 'detail'; answer: ApiResult<ViewDetailResponseBody> } | { kind: 'ambiguous'; candidates: ShipmentRef[] };

async function loadShipmentDetail(shipmentRef: string): Promise<DetailLoad> {
  const [byNumber, byIds] = await Promise.all([
    findShipmentRequestViewsByDocumentNumber(shipmentRef),
    Promise.all(shipmentRequestIdsOfDisplay(shipmentRef).map((id) => findShipmentRequestView(id))),
  ]);
  const source = shipmentDetailSourceOf(shipmentRef, byNumber, byIds);
  if (source.kind === 'byId') return { kind: 'detail', answer: await findShipmentRequestView(source.shipmentRequestId) };
  return source;
}

// 取数答案 → 页面态。不可见走空态（终局答案、无重试）；其余错误格与列表页同款。
function viewStateOf(loaded: DetailLoad | null, shipmentRef: string, retry: () => void): TemplateViewState {
  if (loaded === null) return { kind: 'loading', shape: 'detail' };
  if (loaded.kind === 'ambiguous') {
    return {
      kind: 'error',
      title: '对上了不止一张运单',
      description:
        `「${shipmentRef}」对上了不止一张运单（例如一张的${documentTypeWords.SHIPMENT.numberName}与另一张的委托标识写出来相同），没法替你选。` +
        '下面技术详情列出了这几张的完整委托标识（SHR- 开头）：把地址栏最后一段换成其中一个即可打开那一张。',
      technical: loaded.candidates.map((candidate) => ({
        label: candidate.documentNumber ? `委托标识（${documentTypeWords.SHIPMENT.numberName} ${candidate.documentNumber}）` : '委托标识',
        value: candidate.shipmentRequestId,
      })),
    };
  }
  const answer = loaded.answer;
  switch (answer.kind) {
    case 'outcome':
      return { kind: 'ready' };
    case 'unconfigured':
      return {
        kind: 'unconfigured',
        title: '接入渠道未配置',
        description: '运单查询的接入渠道还没配置好，这不是故障：重试不会改变结果，需要先完成渠道配置。',
      };
    case 'loginRequired':
    case 'notGranted':
      return { kind: answer.kind };
    case 'callerProblem':
      if (answer.code === REQUEST_NOT_VISIBLE_CODE) {
        return {
          kind: 'empty',
          title: '找不到这张运单',
          description: '在你能看到的范围内找不到这张运单。请从运单列表重新打开；不存在与无权查看在这里是同一个答案。',
        };
      }
      return {
        kind: 'error',
        title: '这次查询没有被接受',
        description: problemNote(answer.code),
        technical: [
          { label: 'HTTP 状态', value: String(answer.status) },
          { label: '问题码', value: answer.code },
        ],
      };
    case 'noAnswer':
      return {
        kind: 'error',
        title: '这次没有取到运单',
        description: problemNote(answer.code),
        onRetry: retry,
        technical: [
          { label: 'HTTP 状态', value: String(answer.status) },
          { label: '问题码', value: answer.code },
        ],
      };
    case 'transport':
      return {
        kind: 'error',
        title: '连不上服务',
        description: '请求没有到达后端；请确认网络与服务在运行后重试。',
        onRetry: retry,
        technical: [{ label: '传输层', value: answer.message }],
      };
  }
}

/** 读到运单之后的正文。在途事实在这里读一次，正文各节共用同一份。 */
function ReadyBody({ view }: { view: ShipmentRequestDetail }) {
  const journey = useShipmentJourney(view);
  const now = new Date();
  const perParcel = view.declaredParcels.map((parcel) => parcelJourneyOf(parcel.parcelId, journey, now, parcel.cancelledAt));
  return <ShipmentDetailBody view={view} journey={journey} perParcel={perParcel} now={now} />;
}

export function ShipmentRequestDetailPage({
  shipmentRef,
  onBack,
  panel,
}: {
  /** 地址里带的号：有运单号是运单号，老运单是委托标识。本页自取数，号只定位对象，不单独证明查询权限。 */
  shipmentRef: string;
  onBack?: () => void;
  /**
   * 摆在运单列表右栏时给。栏里就是这份详情，不再另开一页。
   * 不把运单号写进地址第二段：壳层把两段地址开成另一张标签，那是原来的「打开详情」。
   */
  panel?: { onClose: () => void };
}) {
  const [loaded, setLoaded] = useState<DetailLoad | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  // 正在办的代录动作。记的是打开那一刻的对象：办完重读运单时这一条照旧摆着，结果不随正文重挂被卸掉。
  const [acting, setActing] = useState<OnBehalfTarget | null>(null);
  // 正在办的代录补充。记的是打开那一刻读到的运单：它的当前提交版本是这次补充的基准，重读之后也不跟着换。
  const [supplementing, setSupplementing] = useState<ShipmentRequestDetail | null>(null);
  const mayRecordOnBehalf = useMayMakeDecision(shipmentRecordOnBehalfDecision);
  const names = useCustomerNames();

  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    void loadShipmentDetail(shipmentRef).then((result) => {
      if (!cancelled) setLoaded(result);
    });
    return () => {
      cancelled = true;
    };
  }, [shipmentRef, reloadToken]);

  const view = loaded?.kind === 'detail' && loaded.answer.kind === 'outcome' ? loaded.answer.body.request : undefined;
  const state = viewStateOf(loaded, shipmentRef, () => setReloadToken((token) => token + 1));
  useWithdrawMissingObject(state.kind === 'empty');
  const customer = view ? customerDisplayOf(view, names) : undefined;
  const productName = useServiceProductName(view?.requestedServiceProduct);
  const refdata = useRefdataNames();
  // 只有一件时带上它申报的重量；几件的重量单位可以不同，不替客户加总。
  const only = view?.declaredParcels.length === 1 ? view.declaredParcels[0] : undefined;
  const onlyWeight = only?.declaredWeightValue ? `${only.declaredWeightValue} ${only.declaredWeightUnit ?? ''}`.trim() : '';
  const fromCountry = view?.origin?.countryCode;
  const toCountry = view?.destination?.countryCode;
  const lane = fromCountry && toCountry ? `${countryLabel(fromCountry, refdata)} → ${countryLabel(toCountry, refdata)}` : '';
  // 代录动作摆不摆只是呈现：撤不撤得了、哪一件取消得了照旧由服务端裁决（dox/decisions.md「运单代录」）。
  const onBehalfAction = view && mayRecordOnBehalf ? detailOnBehalfActionOf(view) : null;
  const offerSupplement = view !== undefined && mayRecordOnBehalf && mayOfferSupplement(view);
  const idle = acting === null && supplementing === null;
  // 已受理、还有没取消的件时给「出面单」：去面单交易页按映射择优，各格由那一页预填（见 selectedLabelHash）。出不出得成由服务端答。
  const labelParcels = view?.state === 'ACCEPTED' ? view.declaredParcels.filter((parcel) => !parcel.cancelledAt).map((parcel) => parcel.parcelId) : [];

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-editor">
      <header className="flex shrink-0 items-start justify-between gap-2 border-b border-idpxyz-border px-4 py-3">
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="type-section font-semibold text-idpxyz-textBright">{objectNouns.shipment}</span>
            {view ? (
              <ShipmentNo shipmentRequestId={view.shipmentRequestId} documentNumber={view.documentNumber} />
            ) : (
              <span className="font-mono type-body text-idpxyz-accent">{shipmentRef}</span>
            )}
            {view ? <ShipmentStandingPill row={view} /> : null}
          </div>
          {customer ? (
            <p className="mt-1 type-caption text-idpxyz-textMuted">
              <span className={customer.isCode ? 'font-mono' : ''}>{customer.text}</span>
              {' · '}
              {objectNouns.customerReference} <span className="font-mono">{view?.sourceRequestKey}</span>
            </p>
          ) : null}
          {view ? (
            <p className="mt-0.5 type-caption text-idpxyz-textMuted">
              {view.requestedServiceProduct ? (
                <a
                  href={refHash('service-product', view.requestedServiceProduct)}
                  title={view.requestedServiceProduct}
                  className="text-idpxyz-accent hover:underline focus-visible:underline"
                >
                  {productName ?? <span className="font-mono">{view.requestedServiceProduct}</span>}
                </a>
              ) : (
                '没申报服务产品'
              )}
              {' · '}
              {view.declaredParcelCount} 件{onlyWeight ? ` · ${onlyWeight}` : ''}
              {lane ? ` · ${lane}` : ''}
              {' · '}时刻按 {zoneLabel(currentDisplayTimeZone(), new Date())}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {view && labelParcels.length > 0 && idle ? (
            <a
              href={selectedLabelHash({ liveParcelIds: labelParcels, commercialScope: view.commercialScope, product: view.requestedServiceProduct })}
              className="rounded border border-idpxyz-border bg-idpxyz-editor px-2.5 py-1 type-caption text-idpxyz-text hover:border-idpxyz-accent"
            >
              出面单
            </a>
          ) : null}
          {view && offerSupplement && idle ? (
            <Button variant="secondary" size="sm" onClick={() => setSupplementing(view)}>
              补充资料
            </Button>
          ) : null}
          {view && onBehalfAction && idle ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                setActing({
                  action: onBehalfAction,
                  ref: { shipmentRequestId: view.shipmentRequestId, documentNumber: view.documentNumber },
                  // 已经取消或收寄后已申请停运的件不再摆出来勾：再提一次只会答已有结果。
                  parcels: view.declaredParcels.filter((parcel) => !parcel.cancelledAt && !parcel.stopRequestedAt).map((parcel) => parcel.parcelId),
                })
              }
            >
              {onBehalfAction === 'withdraw' ? '撤回运单' : '取消运单'}
            </Button>
          ) : null}
          {/* 这一页在标签里留着不卸，货走了一程屏上还是打开时的样子：给一个重读的钮，运单与在途事实一起重取。 */}
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setReloadToken((token) => token + 1)}
            disabled={loaded === null}
            aria-label="刷新"
            title="刷新：重新读这张运单与它的在途记录"
          >
            <RefreshCw className={`h-4 w-4 ${loaded === null ? 'animate-spin' : ''}`} aria-hidden="true" />
          </Button>
          {panel ? (
            <Button variant="ghost" size="icon" onClick={panel.onClose} aria-label="关闭详情" title="关闭（Esc）">
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          ) : onBack ? (
            <button
              type="button"
              onClick={onBack}
              className="shrink-0 rounded border border-idpxyz-border px-3 py-1.5 type-body text-idpxyz-textMuted hover:bg-idpxyz-hover"
            >
              返回列表
            </button>
          ) : null}
        </div>
      </header>
      {acting ? (
        <OnBehalfPanel
          key={`${acting.action}:${acting.ref.shipmentRequestId}`}
          target={acting}
          onClose={() => setActing(null)}
          onDone={() => setReloadToken((token) => token + 1)}
        />
      ) : null}
      {supplementing ? (
        <OnBehalfSupplementPanel
          key={`${supplementing.shipmentRequestId}:${supplementing.submissionVersionId}`}
          view={supplementing}
          onClose={() => setSupplementing(null)}
          onDone={() => setReloadToken((token) => token + 1)}
        />
      ) : null}
      {state.kind === 'ready' && view ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <ReadyBody key={`${view.shipmentRequestId}:${reloadToken}`} view={view} />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto">
          <StateSlot state={state.kind === 'ready' ? { kind: 'loading', shape: 'detail' } : state} />
        </div>
      )}
    </div>
  );
}
