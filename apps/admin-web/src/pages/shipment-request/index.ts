// 本目录的对外出口,供装配侧接导航用。
export { ShipmentRequestPage } from './ShipmentRequestPage';
// 运单:列表、要办的各队、详情与要登的表单都在这一页;收藏进来的一票由它转成整页。
export { ShipmentRequestListPage } from './ShipmentRequestListPage';
// 面单:出面单、交接清单、渠道怎么选都在这一页。
export { LabelsPage } from './LabelsPage';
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
