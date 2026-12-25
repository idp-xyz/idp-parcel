import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CatalogueFacets, type CataloguePage } from '../catalogue-query';

// 运输页用的三本读册：一件货派送到哪一步、一张交接单、运完没算出成本的。下一步与整张单的状况都由读口判好交回，页面只译词。

export interface DeliveryTaskFact {
  task: string;
  state: string;
  place: string;
  windowFrom: string;
  windowTo: string;
  conditions: string;
  openedAt: string;
  openedBy: string;
}
export interface DeliveryAttemptFact {
  attempt: string;
  task: string;
  executedBy: string;
  place: string;
  plannedFrom: string;
  plannedTo: string;
  arrivedAt: string;
  evidence: string;
  /** DELIVERED、NO_ONE_TO_RECEIVE、WRONG_ADDRESS、REFUSED；对不上、等人定的是 PENDING_CONFIRMATION。 */
  outcome: string;
  basis?: string;
  source: string;
  occurredAt: string;
  confirmedAt?: string;
  confirmedBy?: string;
  manualEntry?: { enteredBy: string; original: string; enteredAt: string };
}
export interface DeliveryFact {
  object: string;
  attempt: string;
  version: string;
  place: string;
  method: string;
  recipient: string;
  proof: string;
  occurredAt: string;
  recordedAt: string;
  gateReading?: string;
  manualEntry?: { enteredBy: string; original: string; enteredAt: string };
  revocation?: { revokedAt: string; reason: string; originalDocument: string; revokedBy: string; recordedAt: string };
}
export type DeliveryStep = 'OPEN_TASK' | 'RECORD_RESULT' | 'CONFIRM_RESULT' | 'SIGN' | 'REDELIVER' | 'NONE';
/** 一件进过派送的货，此刻到哪一步。 */
export interface DeliveryStandingRecord {
  object: string;
  nextStep: DeliveryStep;
  waitingSince: string;
  updatedAt: string;
  attempts: number;
  /** 最近一次进的派送段与认出来的承运商；照派送单手工建的任务可以没有。 */
  segment?: string;
  carrier?: string;
  /** 交接单上写的接收方；还没认出承运商时照它说。 */
  handedTo?: string;
  left?: { kind: string; at: string };
  pending?: { segment: string; missing: string[]; firstAnsweredAt: string; lastAskedAt: string };
  task?: DeliveryTaskFact;
  attempt?: DeliveryAttemptFact;
  delivery?: DeliveryFact;
}

/** 一张交接单：一个交接范围一行，几件交了、几件没交，双方是谁。 */
export interface HandoverSheetRecord {
  scope: string;
  standing: string;
  judgedAt: string;
  objects: number;
  handedOver: number;
  refused: number;
  pending: number;
  releasedBy: string[];
  receivedBy: string[];
  releasingNodes: string[];
  receivingNodes: string[];
  onwardNodes: string[];
  serviceActions: string[];
  segments: string[];
  enteredBy: string[];
  originals: string[];
}

/** 一件运完了、照委托没算出供应商成本的货。 */
export interface UncostedRecord {
  segment: string;
  object: string;
  commission: string;
  commissionDocumentNumber?: string;
  commissionDocumentNumberAbsence?: string;
  commissionRevision?: number;
  reason: string;
  agreementObject?: string;
  agreementVersion?: string;
  defect?: string;
  endedAt: string;
  firstAnsweredAt: string;
  lastAnsweredAt: string;
}

export interface DeliveryStandingsBody {
  outcome: 'DELIVERY_STANDINGS_LISTED';
  goods: DeliveryStandingRecord[];
  page: CataloguePage;
  facets?: CatalogueFacets;
}
export interface HandoverSheetsBody {
  outcome: 'HANDOVER_SHEETS_LISTED';
  sheets: HandoverSheetRecord[];
  page: CataloguePage;
  facets?: CatalogueFacets;
}
export interface UncostedBody {
  outcome: 'ACTUAL_FULFILLMENT_UNFORMED_LISTED';
  unformed: UncostedRecord[];
  page: CataloguePage;
}

const listed =
  <Body>(registry: string) =>
  (conditions: CatalogueConditions, after: string | null = null): Promise<ApiResult<Body>> =>
    exchangeMasterData<Body>(catalogueRequestPath('/transport-fulfillment-records', { ...conditions, selectors: { registry } }, after));
export const listDeliveryStandings = listed<DeliveryStandingsBody>('delivery-standing');
export const listHandoverSheets = listed<HandoverSheetsBody>('handover-sheet');
export const listUncosted = listed<UncostedBody>('actual-fulfillment-unformed');
