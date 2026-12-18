import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CataloguePage } from '../catalogue-query';

// 操作者册的读面与写面（ADR-0363；票 operator-access-administration/02）。形状以票 01 的契约为准：租户只取自信封，载荷不带
// tenantId；答复沿用 OperatorRegistrationOutcome 代数，RECORDED 答 201、其余 200。
//
// 读面已迁到 ADR-0144（票 catalogue-read-pagination-rollout/13）：翻页走游标，答复带 page；q 搜姓名、主体标识与绑定
// 依据（accessidentity 的 OperatorCataloguePages）。列表按游标取、不经取数层（ADR-0360），写口答到之后由页面重取当前这一页。

export interface GrantAction {
  kind: 'GRANT' | 'REVOKE' | 'CORRECT';
  issuer?: string;
  subject?: string;
  name?: string;
  batchId?: string;
  recordedAt: string;
  revision: number;
  basis: string;
}

export interface OperatorGrantRevocationRecord {
  recordedAt?: string;
  revokedAt: string;
  basis: string;
}

export interface OperatorGrantRecord {
  actions?: GrantAction[];
  grantId: string;
  capabilityFace: string;
  decisionKind?: string;
  workScope?: { kind: string; reference: string };
  dataVisibility?: { kind: string; reference: string };
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  basis: string;
  recordedAt: string;
  revocation?: OperatorGrantRevocationRecord;
}

export interface OperatorRecord {
  self?: boolean;
  issuer: string;
  subject: string;
  /** 登过的姓名；没登就没有这一格。 */
  name?: string;
  basis: string;
  recordedAt: string;
  grants: OperatorGrantRecord[];
}

export interface OperatorListResponseBody {
  outcome: 'OPERATORS_LISTED';
  /** 本进程信任的发行方：新增操作者时预填，不让人抄。 */
  issuer: string;
  /** 产品词表：可授能力面、决定种类、作业范围种类；页面据此摆选项，不抄第二份。 */
  faces: string[];
  decisionKinds: string[];
  workScopeKinds: string[];
  /** 数据可见范围的种类。页面据此摆选项。 */
  visibilityKinds: string[];
  operators: OperatorRecord[];
  page: CataloguePage;
}

export interface OperatorWriteResponseBody {
  outcome: string;
}

/** 游标缺即第一页；不带条件即缺省序（登记先后）的第一页。 */
export function listOperators(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<OperatorListResponseBody>> {
  return exchangeMasterData<OperatorListResponseBody>(catalogueRequestPath('/operators', conditions, after));
}

export interface OperatorRegistrationPayload {
  issuer: string;
  subject: string;
  basis: string;
}

export function registerOperator(payload: OperatorRegistrationPayload): Promise<ApiResult<OperatorWriteResponseBody>> {
  return postMasterData<OperatorWriteResponseBody>('/operator-registrations', payload);
}

export interface OperatorGrantPayload {
  batchId?: string;
  grantId: string;
  issuer: string;
  subject: string;
  capabilityFace: string;
  decisionKind?: string;
  workScope?: { kind: string; reference: string };
  dataVisibility?: { kind: string; reference: string };
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  basis: string;
}

export function registerOperatorGrant(payload: OperatorGrantPayload): Promise<ApiResult<OperatorWriteResponseBody>> {
  return postMasterData<OperatorWriteResponseBody>('/operator-grant-registrations', payload);
}

export interface OperatorGrantRevocationPayload {
  batchId?: string;
  grantId: string;
  revokedAt: string;
  basis: string;
}

export function revokeOperatorGrant(payload: OperatorGrantRevocationPayload): Promise<ApiResult<OperatorWriteResponseBody>> {
  return postMasterData<OperatorWriteResponseBody>('/operator-grant-revocations', payload);
}

export interface GrantCorrectionPayload {
  grantId: string;
  expectedRevision: number;
  basis: string;
  batchId: string;
}

export function correctGrantBasis(payload: GrantCorrectionPayload): Promise<ApiResult<OperatorWriteResponseBody>> {
  return postMasterData<OperatorWriteResponseBody>('/operator-grant-corrections', payload);
}

/** 登、改或删一位操作者的姓名：不带 name 是删掉。守口同上面三个写面，是操作者接入管理。 */
export interface OperatorNamePayload {
  issuer: string;
  subject: string;
  name?: string;
}

export function recordOperatorName(payload: OperatorNamePayload): Promise<ApiResult<OperatorWriteResponseBody>> {
  return postMasterData<OperatorWriteResponseBody>('/operator-names', payload);
}

export interface OperatorNameRecord {
  /** 操作者标识「发行方#sub」，与各册上记操作者的是同一个串。 */
  operator: string;
  issuer: string;
  subject: string;
  name: string;
}

export interface OperatorNameListResponseBody {
  outcome: 'OPERATOR_NAMES_LISTED';
  names: OperatorNameRecord[];
}

/** 本租户登了姓名的操作者。守口是主数据与运营查阅读：看得到拣货人这些格的人就读得到。 */
export function listOperatorNames(): Promise<ApiResult<OperatorNameListResponseBody>> {
  return exchangeMasterData<OperatorNameListResponseBody>('/operator-name-list');
}

export interface WorkScopeNameRecord {
  kind: string;
  reference: string;
  name: string;
}

export interface WorkScopeNameListResponseBody {
  outcome: 'WORK_SCOPE_NAMES_LISTED';
  names: WorkScopeNameRecord[];
}

/** 本租户登了显示名的作业范围。没登的不在名单里。 */
export function listWorkScopeNames(): Promise<ApiResult<WorkScopeNameListResponseBody>> {
  return exchangeMasterData<WorkScopeNameListResponseBody>('/work-scope-name-list');
}
