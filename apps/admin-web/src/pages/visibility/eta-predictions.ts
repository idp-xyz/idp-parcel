// 预计到达（ETA 预测）的读口。这里只说登记了什么预测；它对客户可不可见是可见性判断的事，页面不由这里的字段推。

import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CataloguePage } from '../catalogue-query';
import type { ManualEntryRecord } from '../../vocabulary/provenance';

/** 一条预测线（包裹、里程碑、来源）的当前版。priorVersion 首版缺席；manualEntry 只在这一版是人工录入的时在场。 */
export interface ETAPredictionRecord {
  parcel: string;
  milestone: string;
  source: string;
  version: string;
  inputs: string;
  model: string;
  rangeFrom: string;
  rangeTo: string;
  confidence: string;
  predictedAt: string;
  priorVersion?: string;
  manualEntry?: ManualEntryRecord;
}

export interface ETAPredictionListResponseBody {
  outcome: 'ETA_PREDICTIONS_LISTED';
  predictions: ETAPredictionRecord[];
  page: CataloguePage;
}

export const etaPredictionsEndpoint = '/eta-prediction-records';

/** 收哪些键见 ports.ETAPredictionPages。 */
export function listETAPredictions(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<ETAPredictionListResponseBody>> {
  return exchangeMasterData<ETAPredictionListResponseBody>(catalogueRequestPath(etaPredictionsEndpoint, conditions, after));
}

/** 预测口径两格（与录入口 source 的两个词同一份词表）：两种各算各的，不互相覆盖。 */
export const etaSourceLabels: Record<string, string> = {
  CARRIER_PROVIDED: '承运商说的',
  OPERATOR_DERIVED: '我们自己估的',
};
