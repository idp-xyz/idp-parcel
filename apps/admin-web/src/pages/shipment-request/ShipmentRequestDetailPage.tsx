import { RefreshCw, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { invalidateAnswers } from '../../query/answers';
import { StateSlot, type TemplateViewState } from '../../templates';
import { documentTypeWords } from '../../vocabulary/document-numbering';
import { objectNouns } from '../../vocabulary/objects';
import { currentDisplayTimeZone, zoneLabel } from '../moment';
import { useWithdrawMissingObject } from '../my-work/use-missing-object';
import { shipmentRecordOnBehalfDecision } from '../operator-grants';
import { refHash } from '../party/ref-links';
import { useLeaveGuard, useSidePane, WorkspaceBody } from '../party/WorkspaceFrame';
import { countryLabel } from '../refdata-names';
import { useMayMakeDecision } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { REQUEST_NOT_VISIBLE_CODE, type ApiResult, type ShipmentRequestDetail } from './api';
import { nowViewOf } from './detail-now';
import { detailOnBehalfActionOf } from './on-behalf';
import { mayOfferSupplement } from './on-behalf-supplement';
import { parcelJourneyOf } from './parcel-journey';
import { problemNote } from './presentation';
import { shipmentDisplayNoOf } from './ref-no';
import { ShipmentNo } from './refs';
import { labelHash } from './label-address';
import { labelOperation } from './label-book';
import { ShipmentDutyCards } from './ShipmentDuties';
import { ShipmentFormSheet } from './ShipmentForms';
import { ShipmentStandingPill } from './ShipmentStandingPill';
import { ShipmentDetailBody } from './shipment-detail-body';
import { customerDisplayOf } from './shipment-request-list';
import type { ShipmentForm } from './shipment-tasks';
import { useCustomerNames } from './use-customer-names';
import { useServiceProductName } from './use-service-product-name';
import { useShipmentDetail, type DetailBody } from './use-shipment-detail';
import { useShipmentDone } from './use-shipment-done';
import { useShipmentDuties } from './use-shipment-duties';
import { useShipmentJourney } from './use-shipment-journey';

// 运单详情（领域：委托查阅），对 GET /shipment-request-views?shipmentRequestId=… 真实端点取数。地址第二段是屏上那个号——有运单号
// 是运单号、老运单是去前缀的委托标识，壳层的标签、状态栏与最近打开照地址写字；打开时按运单号与这个号可能对应的委托标识一起
// 认出是哪一份（shipment-ref.ts 的 shipmentDetailSourceOf）。
//
// 右栏与收藏进来的整页是同一份正文：标题是运单号和状态，下面两行是客户与客户单号、服务产品与件数，再往下是现在、寄收、
// 这一程、关务、包裹、钱。编号与完整时刻收在技术详情；正文里的短时刻按哪个时区，在标题区说一次。
//
// 「统一不可见结果」（CONTEXT.md）：单份查阅的 404 SHIPMENT_REQUEST_NOT_VISIBLE 是终局业务答案，不存在、越权与其他租户对象同一
// 语义——本页对它只说「找不到」，不按取数失败原因分辨呈现「不存在」与「无权查看」，也不提供重试。

// 取数答案 → 页面态。不可见走空态（终局答案、无重试）；其余错误格与列表页同款。
function viewStateOf(answer: ApiResult<DetailBody> | null, shipmentRef: string, retry: () => void): TemplateViewState {
  if (answer === null) return { kind: 'loading', shape: 'detail' };
  if (answer.kind === 'outcome' && answer.body.ambiguous) {
    return {
      kind: 'error',
      title: '对上了不止一张运单',
      description:
        `「${shipmentRef}」对上了不止一张运单（例如一张的${documentTypeWords.SHIPMENT.numberName}与另一张的委托标识写出来相同），没法替你选。` +
        '下面技术详情列出了这几张的完整委托标识（SHR- 开头）：把地址栏最后一段换成其中一个即可打开那一张。',
      technical: answer.body.ambiguous.map((candidate) => ({
        label: candidate.documentNumber ? `委托标识（${documentTypeWords.SHIPMENT.numberName} ${candidate.documentNumber}）` : '委托标识',
        value: candidate.shipmentRequestId,
      })),
    };
  }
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
        title: '这一票没有读到',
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
        description: '没有连上服务，检查网络后再试一次。',
        onRetry: retry,
        technical: [{ label: '传输层', value: answer.message }],
      };
  }
}

/** 读到运单之后的正文。在途事实在这里读一次，正文各节共用同一份。 */
function ReadyBody({ view, round, onForm }: { view: ShipmentRequestDetail; round: number; onForm: (form: ShipmentForm) => void }) {
  const journey = useShipmentJourney(view, round);
  const found = useShipmentDuties(view);
  const now = new Date();
  const perParcel = view.declaredParcels.map((parcel) => parcelJourneyOf(parcel.parcelId, journey, now, parcel.cancelledAt));
  return (
    <ShipmentDetailBody
      view={view}
      journey={journey}
      perParcel={perParcel}
      now={now}
      round={round}
      duties={<ShipmentDutyCards view={view} found={found} pending={nowViewOf(view.state, view.acceptanceTask)} onForm={onForm} />}
    />
  );
}

/** 一票的详情。要登一笔时把表单交给外面摆：列表里换掉右栏，整页时开在右边。 */
export function ShipmentDetail({ shipmentRef, onForm, onClose, onBack }: { /** 有运单号是运单号，老运单是委托标识；只定位对象，不单独证明查询权限。 */ shipmentRef: string; onForm: (form: ShipmentForm) => void; onClose?: () => void; onBack?: () => void }) {
  const { answer, view, fetching, retry, round } = useShipmentDetail(shipmentRef);
  const mayRecordOnBehalf = useMayMakeDecision(shipmentRecordOnBehalfDecision);
  const mayLabel = useMayMakeDecision(labelOperation);
  const names = useCustomerNames();
  const state = viewStateOf(answer, shipmentRef, retry);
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
  const onBehalf = view && mayRecordOnBehalf ? detailOnBehalfActionOf(view) : null;
  // 停在等客户补资料的，下面那张卡上已经有这一枚。
  const supplement = view && mayRecordOnBehalf && mayOfferSupplement(view) && view.acceptanceTask.lastAttemptResumePath !== 'CUSTOMER_SUPPLEMENT';
  // 已受理、还有没取消的件时给「出面单」：带着这一票去面单页，还要出哪几件、走哪几家由那一页带出来。
  const labelled = view?.state === 'ACCEPTED' && view.declaredParcels.some((parcel) => !parcel.cancelledAt);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-editor">
      <header className="flex shrink-0 items-start justify-between gap-2 border-b border-idpxyz-border px-4 py-3">
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="type-section font-semibold text-idpxyz-textBright">{objectNouns.shipment}</span>
            {view ? <ShipmentNo shipmentRequestId={view.shipmentRequestId} documentNumber={view.documentNumber} /> : <span className="font-mono type-body text-idpxyz-accent">{shipmentRef}</span>}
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
                <a href={refHash('service-product', view.requestedServiceProduct)} title={view.requestedServiceProduct} className="text-idpxyz-accent hover:underline focus-visible:underline">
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
          {view && labelled ? (
            <a
              href={mayLabel ? labelHash({ shipment: view.shipmentRequestId }) : labelHash({ keyword: shipmentDisplayNoOf(view) })}
              className="rounded border border-idpxyz-border bg-idpxyz-editor px-2.5 py-1 type-caption text-idpxyz-text hover:border-idpxyz-accent"
            >
              {mayLabel ? '出面单' : '看面单'}
            </a>
          ) : null}
          {view && supplement ? (
            <Button variant="outline" size="sm" className="whitespace-nowrap text-idpxyz-text" onClick={() => onForm({ kind: 'supplement', shipmentRequestId: view.shipmentRequestId })}>
              补充资料
            </Button>
          ) : null}
          {view && onBehalf ? (
            <Button variant="outline" size="sm" className="whitespace-nowrap text-idpxyz-text" onClick={() => onForm({ kind: onBehalf, shipmentRequestId: view.shipmentRequestId })}>
              {onBehalf === 'withdraw' ? '撤回运单' : '取消运单'}
            </Button>
          ) : null}
          {/* 这一页在标签里留着不卸，货走了一程屏上还是打开时的样子：给一个重读的钮，运单与在途事实一起重取。 */}
          <Button variant="ghost" size="icon" disabled={fetching} aria-label="刷新" title="刷新：重新读这张运单与它的在途记录" onClick={() => invalidateAnswers(['shipment-request'])}>
            <RefreshCw className={`h-4 w-4 ${fetching ? 'animate-spin' : ''}`} aria-hidden="true" />
          </Button>
          {onClose ? (
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭详情" title="关闭（Esc）">
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          ) : onBack ? (
            <button type="button" onClick={onBack} className="shrink-0 rounded border border-idpxyz-border px-3 py-1.5 type-body text-idpxyz-textMuted hover:bg-idpxyz-hover">
              返回列表
            </button>
          ) : null}
        </div>
      </header>
      {view ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <ReadyBody key={view.shipmentRequestId} view={view} round={round} onForm={onForm} />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto">
          <StateSlot state={state.kind === 'ready' ? { kind: 'loading', shape: 'detail' } : state} />
        </div>
      )}
    </div>
  );
}

/** 收藏进来的整页：左边是这一票，要登一笔时表单开在右边。 */
export function ShipmentRequestDetailPage({ shipmentRef, onBack }: { shipmentRef: string; onBack: () => void }) {
  const [form, setForm] = useState<{ form: ShipmentForm; key: number } | null>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const serial = useRef(0);
  const done = useShipmentDone();
  const pane = useSidePane('ShipmentRequestDetailPage.split.layout', { open: !!form, min: 440 });
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
      <WorkspaceBody
        pane={pane}
        label="登记"
        refreshing={false}
        side={
          form ? (
            <ShipmentFormSheet
              key={form.key}
              form={form.form}
              onDirty={guard.onDirty}
              onClose={() => guard.leave(() => undefined)}
              onDone={(said) => {
                guard.settle();
                done(form.form, said);
              }}
            />
          ) : null
        }
      >
        <ShipmentDetail shipmentRef={shipmentRef} onBack={() => guard.leave(onBack)} onForm={(next) => guard.leave(() => setForm({ form: next, key: (serial.current += 1) }))} />
      </WorkspaceBody>
      {guard.dialog}
    </div>
  );
}
