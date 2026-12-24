// 本目录的对外出口,供装配侧接导航用。
export { ShipmentRequestPage } from './ShipmentRequestPage';
export { SubmitShipmentRequestPage } from './SubmitShipmentRequestPage';
// FBA 货件下单:同一个提交口,按平台货件的场景排表单(ADR-0374 决定三,票 declared-goods-lines/05)。
export { FbaShipmentPage } from './FbaShipmentPage';
// 运单:列表、要办的各队、详情与要登的表单都在这一页;收藏进来的一票由它转成整页。
export { ShipmentRequestListPage } from './ShipmentRequestListPage';
// 面单交易查阅面(行粒度交易×包裹,已接线:GET /label-transactions)。行形状是查询契约的
// 镜像,与其余查阅面同住 api.ts,从下方 api 类型块一并导出。
export { LabelTransactionsPage } from './LabelTransactionsPage';
export { configureShipmentRequestApi } from './api';
export type {
  ApiResult,
  DeclaredParcelDraft,
  ProductionOwnershipView,
  ShipmentRequestDraft,
  SubmitOutcome,
  SubmitResponseBody,
  WithdrawalDraft,
  WithdrawalOutcome,
  WithdrawalResponseBody,
  CancellationDraft,
  CancellationOutcome,
  CancellationResponseBody,
  ShipmentRequestSummary,
  ShipmentRequestDetail,
  DeclaredParcelRecord,
  ParcelDimensions,
  AcceptanceTaskRecord,
  DecisionRecord,
  ViewsListResponseBody,
  ViewDetailResponseBody,
  LabelTransactionRow,
  LabelTransactionsListResponseBody,
  ControlReleaseRefusalRow,
  ControlReleaseRefusalListResponseBody,
  ControlReleaseRefusalHandlingResponseBody,
} from './api';
