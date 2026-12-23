// 本目录 fetch 出口:价卡目录与计价参考序列查阅(ADR-0077、票 master-data-wiring/02)。
// 形状以 internal/parcelpricing/adapters/http 传输层为准,此处只做镜像不虚构。
//
// 响应判读按 ADR-0022:HTTP 状态码只回答「服务端有没有形成答案」,业务判别一律在
// 响应体的 `outcome`。五格判别与全程追踪页同款,传输实现收敛在共享 catalogue-api
// (装配侧只在 bootstrap 配置那一处前缀),本文件只保留本上下文的类型与查询函数。
//
// 评价、价卡、参考序列、参考序列覆盖与价卡草稿五个列表读口按 ADR-0144 翻页:游标、排序、筛选维与 `q` 经
// catalogueRequestPath 拼进查询串,答复多一格 page;不带参数即裸路径。每册收哪些键以 internal/parcelpricing/ports 的
// catalogue_pages.go 为准——集外的键答 400,这里不自造。挂起评价计数与价卡内容查阅不是目录读,不翻页,照旧。

import { exchangeMasterData, exchangeMasterDataFile, postMasterData, postMasterDataForm } from '../catalogue-api';
import type { ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CataloguePage } from '../catalogue-query';
import type { RegistrationResponseBody } from '../../components/registration';

export type { ApiResult } from '../catalogue-api';

// ---- 登记写面（ADR-0085，票 admin-write-faces/01 切片 01b；价卡形状改按 ADR-0101）----
//
// 参考序列登记口仍挂字面量 `UnconfiguredIntake{}`，今天提交答 403
// `ACCESS_CHANNEL_NOT_CONFIGURED`。价卡的 JSON 快照口同样仍挂它，今天同答 403。
//
// **价卡这一册的运营面形状由产品定**（ADR-0101 决定一），不再等 `PAR-INT-01` 给「渠道原始
// 载荷 → 登记快照」的翻译。主路径是导入模板：表单恰一个 `file` 格，预览与存草稿各打一
// 口、两次送同一份字节，租户与录入者在操作者信封里，载荷不带身份。JSON 快照与受控 CLI
// `parcel-pricing-register -kind price-card -file` 同一份形状，退为高级口，不在运营配置员
// 的主路径上。发行方未设时导入两口也答 403，页面照实呈现，不拿演示数据顶替。

// 登记端点的封闭响应形状（`outcome` 取应用结果枚举原名，与登记 CLI 同源）随表单区一起
// 抽到 components/registration；本上下文的两个登记口不带拒绝理由，只用到 `outcome` 一格。

/**
 * 两类登记的答案代数（`application.RegisterPriceCardOutcome` /
 * `RegisterReferenceSeriesOutcome` 的原名），逐格中文。
 *
 * 治理答案不是失败：`CONTENT_CONFLICT` 与 `CANONICALIZATION_DIFFERS` 都是登记册给出的
 * 业务结论，原行不被顶替，续办属治理裁决——页面照实呈现，不折成「提交失败」。
 */
export const registrationOutcomeLabels: Record<string, string> = {
  RECORDED: '已登记',
  ALREADY_REGISTERED: '这一版早已登记过、内容相同，这次没有重复登记',
  CONTENT_CONFLICT: '这个版本号已经登记过不同的内容；要改内容，请换一个新版本号',
  CANONICALIZATION_DIFFERS: '这个版本号已按另一种格式登记过，两份没法比较；请换一个新版本号',
  NOT_ACCEPTED: '内容有误，没有登记；按提示改好后再提交',
  UNDECIDED: '这次没处理完，登没登上还不确定；稍后刷新列表确认',
  // ADR-0352：不是卡有错，是部署还没放开较新的计价结构；续办在运维，不在改卡。
  NEWER_CANONICALIZATION_NOT_ENABLED:
    '这张价卡用了较新的计价结构，当前环境尚未允许登记。请先确认所有服务都已升级到新版本，再请运维开启开关后重试。',
  DIRECTION_AUTHORIZATION_NOT_PUBLISHED: '这张价卡引用的价格方向授权不在册，或还没发布，没有登记',
  DIRECTION_AUTHORIZATION_EXPIRED_OR_CLOSED: '这张价卡引用的价格方向授权已到期或已收尾，没有登记',
  DIRECTION_AUTHORIZATION_DIRECTION_MISMATCH: '这张价卡引用的授权方向和价卡方向不一致，没有登记',
  // 价卡与金额参考序列共用这一格：启用范围管住新登记，续办是去启用币种，不是改内容。
  CURRENCY_NOT_ENABLED: '币种本公司还没有启用，或已经停用，没有登记；先到「基础数据 › 币种」启用它，再提交',
  // 代码只在「费用代码」目录一处定义：续办是去目录登记那个码，不是改卡的别处。
  CHARGE_CODE_NOT_CATALOGUED: '价卡上有费用代码不在「费用代码」目录里，没有登记；先到「账务 › 费用代码」登记它，再提交',
};

export function registerPriceCard(
  snapshot: unknown,
): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>('/pricing-price-card-registrations', snapshot);
}

// ---- 价卡收尾（ADR-0234）：后继截止与退役 ----
// 两个在线口共用同一份载荷：哪一定价方案的哪一版、让位给同一方案的哪一版、凭什么。截止点取后继此刻的选用起点、
// 退役时刻取登记时刻，都由服务端定；载荷里没有这两格，出现即按未知键拒。

export const priceCardSuccessorCutPath = '/pricing-price-card-successor-cuts';
export const priceCardRetirementPath = '/pricing-price-card-retirements';

export interface PriceCardClosurePayload {
  planId: string;
  version: string;
  successorVersion: string;
  reference: string;
}

/** 收尾答复在登记族的 outcome 之外回显落下（或重放认出）的那一次收尾：截止交回截止点与后继，退役交回后继与退役时刻；未受理时这几格缺席、原因随 cause 过线。 */
export interface PriceCardClosureAnswerBody {
  outcome: string;
  cause?: string;
  selectionEndsAt?: string;
  successorVersion?: string;
  retiredAt?: string;
}

export function cutPriceCardSuccessor(payload: PriceCardClosurePayload): Promise<ApiResult<PriceCardClosureAnswerBody>> {
  return postMasterData<PriceCardClosureAnswerBody>(priceCardSuccessorCutPath, payload);
}

export function retirePriceCardVersion(payload: PriceCardClosurePayload): Promise<ApiResult<PriceCardClosureAnswerBody>> {
  return postMasterData<PriceCardClosureAnswerBody>(priceCardRetirementPath, payload);
}

// ---- 价卡导入（ADR-0101 决定三、四；票 price-card-import/02、03、05）----
//
// 形状镜像 internal/parcelpricing/adapters/http 的预览答复与草稿录入答复，此处只镜像不虚构。
// 预览口始终 200 加 outcome；录入口只有本次写下了那一行（首录、修订）才带 draft 并取 201。

export const priceCardPreviewPath = '/pricing-price-card-previews';
export const priceCardDraftPath = '/pricing-price-card-drafts';

/** 空白模板。文件名带模板版本，与 `pricecardtemplate.TemplateFileName` 同一份；旧版模板的文件仍可上传。 */
export const priceCardTemplateHref = '/templates/price-card-import-template-PPT-4.xlsx';
export const priceCardTemplateFileName = 'price-card-import-template-PPT-4.xlsx';

/** 表单字段名与 `DecodePriceCardUpload` 认的那一格相同：多一格服务端就拒。 */
export const priceCardUploadField = 'file';

export interface PriceCardProblem {
  sheet: string;
  row: number;
  column: string;
  code: string;
  message: string;
}

export interface PriceCardPlanReference {
  id: string;
  version: string;
}

/** 与这张卡同时适用的一版在册价卡。无上界时终点缺席。resolution 取 SUCCESSOR_CUT / RETIRE_PREDECESSOR / GOVERNANCE_DECISION。 */
export interface PriceCardOverlap {
  plan: PriceCardPlanReference;
  selectionStart: string;
  selectionEnd?: string;
  overlapStart: string;
  overlapEnd?: string;
  samePlan: boolean;
  resolution: string;
}

export interface PriceCardImportContent {
  canonicalization: string;
  contentDigest: string;
  scope: string;
  direction: string;
  purpose: string;
  /** 适用服务产品（ADR-0382）：与价卡目录行同名同形，不声明即缺席。 */
  serviceProducts?: string[];
  aggregation: string;
  baseChargeCode: string;
  startsAt: string;
  endsAt?: string;
  rateTable: {
    id: string;
    version: string;
    family: string;
    currency: string;
    weightUnit: string;
    rows: number;
  };
  weightPolicy: { id: string; version: string; method: string };
  fixedCharges: number;
  surcharges: number;
  directionAuthorization: PriceCardPlanReference;
}

export interface PriceCardImportReading {
  outcome: string;
  templateVersion?: string;
  sourceFile?: { name: string; sha256: string };
  plan?: PriceCardPlanReference;
  content?: PriceCardImportContent;
  problems?: PriceCardProblem[];
  /** 已校验时，与这张卡适用期有交的在册版本。没有则缺席。不改变 outcome。 */
  overlaps?: PriceCardOverlap[];
  /** 只在答 CHARGE_CODE_NOT_CATALOGUED 时在场：卡上「费用代码」目录里没有的那几个码。 */
  uncataloguedChargeCodes?: string[];
}

export interface PriceCardDraftRow {
  plan: PriceCardPlanReference;
  status: string;
  sourceFile: { name: string; sha256: string };
  /** 草稿来自页面表单时为 FORM；上传文件的草稿没有这一格。 */
  sourceOrigin?: string;
  submitter: string;
  submittedAt: string;
  approver?: string;
  approvedAt?: string;
  publishedAt?: string;
  /** 已撤下才有。撤下人是服务端从操作者信封记下的主体，不是页面自报。 */
  withdrawnBy?: string;
  withdrawnAt?: string;
  withdrawalReason?: string;
  content?: PriceCardImportContent;
  problems?: PriceCardProblem[];
}

export interface PriceCardDraftSubmissionBody {
  outcome: string;
  reading: PriceCardImportReading;
  draft?: PriceCardDraftRow;
}

export function priceCardUploadForm(file: Blob, fileName: string): FormData {
  const form = new FormData();
  form.append(priceCardUploadField, file, fileName);
  return form;
}

export function previewPriceCardImport(
  file: Blob,
  fileName: string,
): Promise<ApiResult<PriceCardImportReading>> {
  return postMasterDataForm<PriceCardImportReading>(
    priceCardPreviewPath,
    priceCardUploadForm(file, fileName),
  );
}

export function submitPriceCardDraft(
  file: Blob,
  fileName: string,
): Promise<ApiResult<PriceCardDraftSubmissionBody>> {
  return postMasterDataForm<PriceCardDraftSubmissionBody>(priceCardDraftPath, priceCardUploadForm(file, fileName));
}

// ---- 新建价卡（页面表单提交的结构化工作簿；ADR-0349 决定四、六）----
//
// 预览与草稿两口按 Content-Type 分流：application/json 的请求体就是下面的 PriceCardWorkbook，答复形状与上传文件一致。
// 模板规格口交出表与列的清单；编辑器的列标题、必填性与可选值都取自它，前端不抄一份。

export const priceCardTemplateSpecPath = '/pricing-price-card-template/spec';

export interface PriceCardSpecColumn {
  key: string;
  title: string;
  /** always 必填 / conditional 视情况 / optional 可缺。 */
  requirement: string;
  description: string;
  allowedValues?: string[];
  /** 平时是开放词汇、同一行另一格取某值时才封闭的列（如 conditions.category：来源为地址性质时只收商业 / 住宅）。 */
  allowedValuesWhen?: PriceCardSpecValuesWhen[];
  multiValued?: boolean;
}

export interface PriceCardSpecValuesWhen {
  /** 同一行里作条件的那一列的列键。 */
  column: string;
  equals: string;
  allowedValues: string[];
}

export interface PriceCardSpecSheet {
  name: string;
  title: string;
  purpose: string;
  /** FIELDS：card 表，「列」是字段；ROWS：明细表。 */
  layout: string;
  repeatable: boolean;
  since?: string;
  columns: PriceCardSpecColumn[];
}

export interface PriceCardTemplateSpec {
  templateVersion: string;
  acceptedTemplateVersions: string[];
  sheets: PriceCardSpecSheet[];
}

export function readPriceCardTemplateSpec(): Promise<ApiResult<PriceCardTemplateSpec>> {
  return exchangeMasterData<PriceCardTemplateSpec>(priceCardTemplateSpecPath);
}

/**
 * 表单提交的结构化工作簿：表名与列键逐字等于模板；一格是文本或 null。
 * 不发数字：JSON 数字是调用方写下的字面量、不经浮点判，金额与阈值一律按字符串发，字面量就是想要的值（ADR-0349 风险点 10）。
 */
export type PriceCardWorkbookCell = string | null;
export interface PriceCardWorkbook {
  templateVersion: string;
  sheets: Record<string, Record<string, PriceCardWorkbookCell>[]>;
}

export function previewPriceCardWorkbook(workbook: PriceCardWorkbook): Promise<ApiResult<PriceCardImportReading>> {
  return postMasterData<PriceCardImportReading>(priceCardPreviewPath, workbook);
}

export function submitPriceCardWorkbookDraft(
  workbook: PriceCardWorkbook,
): Promise<ApiResult<PriceCardDraftSubmissionBody>> {
  return postMasterData<PriceCardDraftSubmissionBody>(priceCardDraftPath, workbook);
}

// ---- 价卡草稿签（ADR-0101 决定五；票 price-card-import/03、04、06）----
//
// 形状镜像 internal/parcelpricing/adapters/http 的草稿查阅读口与批准、发布两口，此处只镜像不虚构。三口与导入两口同挂
// 操作者渠道。批准与发布的载荷只有草稿引用（方案标识与版本）：租户与批准者在操作者信封里，载荷带身份格服务端即拒。
// 批准口每一格都取 200，只有`已批准`带回推进后的那一行；发布口登记新落一版取 201，`registration` 只在真交给了登记
// 用例时在场，取登记答案代数原名（与 `registrationOutcomeLabels` 同一张表）。

export const priceCardDraftViewsPath = '/pricing-price-card-draft-views';
export const priceCardDraftApprovalPath = '/pricing-price-card-draft-approvals';
export const priceCardDraftPublicationPath = '/pricing-price-card-draft-publications';
export const priceCardDraftWithdrawalPath = '/pricing-price-card-draft-withdrawals';

export interface PriceCardDraftListResponseBody {
  outcome: string;
  drafts: PriceCardDraftRow[];
  page: CataloguePage;
}

export interface PriceCardDraftProgressBody {
  outcome: string;
  registration?: string;
  draft?: PriceCardDraftRow;
  /** 批准或发布成功时，与这张卡同时适用的在册版本。不改变 outcome，也不拦这一步。 */
  overlaps?: PriceCardOverlap[];
}

export interface PriceCardDraftReferencePayload {
  planId: string;
  planVersion: string;
  publicationBasis?: string;
}

/** 撤下载荷只有草稿引用和原因。撤下人在操作者信封里，这里不放。 */
export interface PriceCardDraftWithdrawalPayload extends PriceCardDraftReferencePayload {
  reason: string;
}

/** 价卡草稿查阅,收哪些键见 ports.PriceCardDraftPages(status 可重复给,维内为或)。 */
export function listPriceCardDrafts(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<PriceCardDraftListResponseBody>> {
  return exchangeMasterData<PriceCardDraftListResponseBody>(catalogueRequestPath(priceCardDraftViewsPath, conditions, after));
}

export function approvePriceCardDraft(
  payload: PriceCardDraftReferencePayload,
): Promise<ApiResult<PriceCardDraftProgressBody>> {
  return postMasterData<PriceCardDraftProgressBody>(priceCardDraftApprovalPath, payload);
}

export function publishPriceCardDraft(
  payload: PriceCardDraftReferencePayload,
): Promise<ApiResult<PriceCardDraftProgressBody>> {
  return postMasterData<PriceCardDraftProgressBody>(priceCardDraftPublicationPath, payload);
}

export function withdrawPriceCardDraft(
  payload: PriceCardDraftWithdrawalPayload,
): Promise<ApiResult<PriceCardDraftProgressBody>> {
  return postMasterData<PriceCardDraftProgressBody>(priceCardDraftWithdrawalPath, payload);
}

export function registerReferenceSeries(
  snapshot: unknown,
): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>('/pricing-reference-series-registrations', snapshot);
}

// ---- 序列版本复核（ADR-0099 决定二；票 pricing-reference-series-operations/04 切片 04b）----
//
// **这一族的载荷形状是产品定的，不是发明的。** [ADR-0101](docs/adr/0101-…) 决定一把「翻译属渠道接入契约」
// 的适用场景收窄为**客户渠道载荷**，并明定运营操作者面的载荷形状由产品定义、属机制半边，
// 各登记签按「登记频次 × 操作者角色 × 载荷结构」逐册裁形。复核是低频、结构极简（两格）
// 的治理动作，因此取逐字段表单——不是 JSON 快照口。

/**
 * 复核请求体。**只有内容，没有身份。**
 *
 * 复核责任方**不在这里**，也不该在这里：租户的参考复核职责规则比的就是复核责任方与他在
 * 信封里持有的授予（ADR-0262 决定一），从浏览器送一个上去就是自报身份。传输层
 * `ReferenceSeriesReviewIntake` 的注释原话是「从请求内容里铸一个出来就等于把那道门拆了」；
 * 身份与授予的正当出处是 ADR-0100 的 `OperatorEnvelope`，由接入渠道给。渠道未配置时本请求
 * 答 403——那是诚实答案。
 *
 * 复核时刻同理不在这里。复核就是复核责任方此刻作出的确认，时刻取服务端时钟；页面替人挑
 * 一个时刻，等于让「什么时候确认的」变成前端说了算的事实。受控批量口补录历史复核时才显式
 * 带它（`parcel-pricing-register -kind reference-series-review`）。
 */
export interface SeriesReviewRequest {
  seriesId: string;
  seriesVersion: string;
  /** 封闭两格，取 `domain.SeriesReviewDecision` 原词。 */
  decision: 'APPROVED' | 'RETURNED';
  basis: string;
}

/**
 * 复核答案代数（`application.ReviewReferenceSeriesOutcome` 原名），逐格中文。
 *
 * **其中的治理答案不是调用方错误**，而它们的续办动作各不相同：`需换人复核`要换个人来、
 * `未配置`要租户先登参考复核职责规则、`复核者不合格`要换一个持有规则所要授予的人、`版本不在册`
 * 要先去登记、`冲突`要另追加一条。折成一句「提交失败」会让操作者以为改字段重试就成。
 *
 * 与 `registrationOutcomeLabels` 分表而不合并：两套代数有重名格。`CONFLICT` 在登记那栏说的
 * 是同版本号异内容、改内容要发新版本；在这栏说的是同键复核结论或依据不同、改主意要另追加
 * 一条。合表会让其中一种顶着另一种的中文显示出来。
 */
export const seriesReviewOutcomeLabels: Record<string, string> = {
  RECORDED: '复核已记下；结论是通过的，这一版从现在起参与计价',
  ALREADY_RECORDED: '同样的复核早已记过，这次没有重复记',
  CONFLICT: '这一版已有一条结论或理由不同的复核；改主意请另记一条，原记录不改',
  VERSION_UNKNOWN: '找不到要复核的这一版；先去登记它',
  SUPERSEDED: '没有记下：之后登记的版本已经通过复核，再通过这一版会让计价退回旧数值。数值不对的话，请在最新那一版上做更正',
  NEEDS_ANOTHER_REVIEWER: '贵公司规定登记人不能自己复核；请换一位同事来复核',
  NOT_CONFIGURED: '贵公司还没设置谁可以复核汇率与费率，暂时不能复核。请权限管理员在「设置 › 审批规则 › 计价基础数据」登记。',
  REVIEWER_NOT_QUALIFIED: '你没有复核这类数值的权限；请让有权限的同事来复核，或请管理员调整复核规则',
  NOT_ACCEPTED: '结论或理由没填好，没有记下；选好结论、写明理由后再提交',
  UNDECIDED: '这次没处理完，记没记上还不确定；稍后刷新列表确认，再决定要不要重提',
};

export function reviewReferenceSeries(
  request: SeriesReviewRequest,
): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>('/pricing-reference-series-reviews', request);
}

export interface PriceCardRecord {
  planId: string;
  planVersion: string;
  direction: string;
  purpose: string;
  scope: string;
  /** 适用服务产品的对象标识，不带版本（ADR-0382 决定一）。缺席即没声明：售价卡接其余产品，别的方向本就不能声明。 */
  serviceProducts?: string[];
  rateTableId: string;
  rateTableVersion: string;
  effectiveFrom: string;
  effectiveTo?: string;
  canonicalization: string;
  contentDigest: string;
  sourceFileName: string;
  sourceFileSha256: string;
  authorizationId: string;
  authorizationVersion: string;
  publicationApprover: string;
  registeredAt: string;
  /** 收尾三格（ADR-0234）：缺席即没有那一种收尾；发布时的适用期两格照旧，不被它们覆盖。 */
  selectionEndsAt?: string;
  retiredAt?: string;
  successorVersion?: string;
}

export interface PriceCardListResponseBody {
  outcome: 'PRICE_CARDS_LISTED';
  cards: PriceCardRecord[];
  page: CataloguePage;
}

/**
 * 一期取值（目录行与预览差异两处同一形状）。`endsAt` 缺席即无上界（只许末期），`evidenceRef`
 * 缺席即该期只有断言强度——两处都是缺键表达「没有」，不是空串。
 */
export interface SeriesPeriodRecord {
  startsAt: string;
  endsAt?: string;
  value: string;
  evidenceRef?: string;
}

/**
 * 目录行。票 pricing-reference-series-operations/08 加的两组：
 *
 * - 复核事实：两计数总在场（无复核是 0 条不是缺键），`lastReviewedAt` 与 `lastReviewDecision`
 *   成对在场或成对缺席。**这里没有「在用」**——在用是相对评价形成时刻派生的结论，目录页没有
 *   那个时刻，它归覆盖读口。
 * - `periods`：该版全部期次，供「更正此版本」预填——不给就得让人重敲一遍，那正好制造更正要
 *   防的那类错误。
 *
 * `referenceDigest` 是登记时声明的**版本引用指纹**（ADR-0108：可选、不进摘要、自身引用今天一律
 * 留空），与 `contentDigest`（PRS 内容摘要）是两回事。更正版本的回指要带的是**前版的 `contentDigest`**
 * 作指纹——那才是操作者手上有来源的东西。页面上**不把 `referenceDigest` 显示为「摘要」**，「内容
 * 摘要」一词只指 `contentDigest`。
 */
export interface ReferenceSeriesRecord {
  seriesId: string;
  seriesVersion: string;
  kind: string;
  sourceIdentifier: string;
  registrant: string;
  quoteBasisId?: string;
  quoteBasisVersion?: string;
  effectiveFrom: string;
  effectiveTo?: string;
  evidenceGrade: string;
  priorVersion?: string;
  correctionBasis?: string;
  canonicalization: string;
  contentDigest: string;
  referenceDigest: string;
  registeredAt: string;
  reviewCount: number;
  approvedReviewCount: number;
  lastReviewedAt?: string;
  lastReviewDecision?: string;
  /** 最近一次复核的人和理由；没升级的服务端不给。 */
  lastReviewer?: string;
  lastReviewBasis?: string;
  /** 只对按期公布的金额在场：每期取值都是这个币种的金额。 */
  currency?: string;
  /** 同一条序列在这一版之后登记过的最新一版；缺席即这一版就是最新的。 */
  laterVersion?: string;
  /** 之后登记、并且通过了复核的最新一版。有它时这一版不必再复核：此刻通过它，旧数值会顶掉在用的。 */
  laterApprovedVersion?: string;
  periods: SeriesPeriodRecord[];
}

// ---- 逐字段登记表单与登记前预览（票 pricing-reference-series-operations/08；ADR-0101 决定一、四）----
//
// **这一族的载荷形状是产品定的**（决定一：运营操作者面的载荷由产品定义、属机制半边），镜像
// `internal/parcelpricing/adapters/http` 的 `ReferenceSeriesRegistrationPayload`，此处只镜像不虚构。
// 本族的载荷由产品定，不走价卡旧口径里那句「等渠道契约」。JSON 快照口退为受控批量口的在线镜像
// （「高级」签），运营配置员的主路径是这里的逐字段表单。
//
// **载荷里只有内容，没有身份。** 租户与登记责任方由接入渠道的操作者信封（ADR-0100）给，表单不收
// 也不送；送一个上去服务端按未知键拒。今天渠道未配置，预览与登记都必然答 403——那是诚实答案。
//
// **前端不算摘要、不裁证据等级、不铸任何引用令牌**（票 04 红线、MCP-3 裁决四条之四）：三样都由
// 服务端答，页面只呈现。预览与登记收**同一份**载荷、走同一段解码，预览页上的内容摘要与登记册
// 记下的逐字节相等（决定四）。

/**
 * 更正回指：`priorFingerprint` 带目录透出的前版 `contentDigest` 作指纹（ADR-0108 Decision 五），
 * 缺则回指只带三元——服务端不再铸任何令牌顶替。
 */
export interface SeriesCorrectionPayload {
  priorVersion: string;
  priorFingerprint?: string;
  basis: string;
}

/** 口径引用：一版商业价格政策。`digest` 今天不送——PC 读口尚不透出 content_digest，服务端铸令牌。 */
export interface SeriesQuoteBasisPayload {
  policyId: string;
  policyVersion: string;
  digest?: string;
}

export interface SeriesPeriodPayload {
  startsAt: string;
  endsAt?: string;
  value: string;
  evidenceRef?: string;
}

export interface SeriesRegistrationPayload {
  seriesId: string;
  seriesVersion: string;
  kind: string;
  sourceIdentifier: string;
  quoteBasis?: SeriesQuoteBasisPayload;
  /** 只对按期公布金额的序列（PUBLISHED_AMOUNT，ADR-0110）在场：每期取值都是这个币种的金额。 */
  currency?: string;
  periods: SeriesPeriodPayload[];
  correction?: SeriesCorrectionPayload;
}

/**
 * 表单路径的登记：与「高级」JSON 口打同一个端点，送的是产品定义的载荷而不是领域折装快照。
 * 两种形状在同一端点上**要由真 Intake 分辨**（快照带 `canonicalization`/`contentDigest` 键，
 * 载荷没有）——那是接真 Intake 时的一条要求，今天挂的是字面量 `UnconfiguredIntake{}`，两条路
 * 都在同一堵墙前答 403，分辨逻辑尚无代码；服务端解码器（`ReferenceSeriesRegistrationPayload`）
 * 与登记命令的翻译已在，接上即用。
 */
export function registerReferenceSeriesPayload(
  payload: SeriesRegistrationPayload,
): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>('/pricing-reference-series-registrations', payload);
}

/**
 * 口径候选：`GET /commercial-policies?kind=PRICE_POLICY` 的价格政策行，**只取本表单要的几格**。
 * party 页的 `PricePolicyRecord` 止于 `registeredAt`、没有口径节（票 04 那条 MCP-4 取证），
 * 这里另立一个窄类型而不去改那份——它归 party 页所有；两个类型都只是同一 Go 行体的镜像。
 *
 * `caliberDeclared` 可为假（0010 早于 0022，只有正文没口径的行合法）；`caliber.fx` 缺席即该
 * 政策不涉外币。汇率序列的口径必须选**声明了 fx 口径**的版本，选单把这两类分开就是为了这个。
 */
export interface QuoteBasisCandidate {
  objectId: string;
  version: string;
  direction: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  caliberDeclared: boolean;
  caliber?: {
    fx?: { quoteType: string; asOfSemantics: string; asOfPolicyVersion: string };
  };
}

export interface QuoteBasisCandidateListResponseBody {
  outcome: string;
  kind: string;
  policies: QuoteBasisCandidate[];
}

export function listQuoteBasisCandidates() {
  return exchangeMasterData<QuoteBasisCandidateListResponseBody>(
    '/commercial-policies?kind=PRICE_POLICY',
  );
}

export interface ReferenceSeriesListResponseBody {
  outcome: 'REFERENCE_SERIES_LISTED';
  series: ReferenceSeriesRecord[];
  page: CataloguePage;
}

/** 价卡目录,收哪些键见 ports.PriceCardPages。价格政策与供应商协议两张表单的选单不带参数调它,取第一页。 */
export function listPriceCards(conditions: CatalogueConditions = {}, after: string | null = null) {
  return exchangeMasterData<PriceCardListResponseBody>(catalogueRequestPath('/pricing-price-cards', conditions, after));
}

export interface SellPriceScopeBody {
  outcome: 'SELL_PRICE_SCOPE_IN_FORCE' | 'SELL_PRICE_SCOPE_NOT_CONFIGURED';
  scope: string;
  cards: number;
}

/** 一个范围名此刻有几张在用的 SELL·客户费用卡。合同详情用来标来源，不翻价卡目录。 */
export function readSellPriceScope(scope: string) {
  return exchangeMasterData<SellPriceScopeBody>(`/pricing-sell-price-scope?scope=${encodeURIComponent(scope)}`);
}

export const priceCardWorkbookPath = '/pricing-price-cards/workbook';

/** 工作簿读口的业务结论。WORKBOOK 时 workbook 是可再提交的结构化工作簿；其余各格不带它。 */
export interface PriceCardWorkbookReading {
  outcome: 'WORKBOOK' | 'NOT_REPRESENTABLE' | 'NOT_FOUND' | 'DRAFT_WITHOUT_CONTENT' | 'CANONICALIZATION_UNSUPPORTED';
  planId: string;
  planVersion: string;
  origin?: 'REGISTERED' | 'DRAFT';
  templateVersion?: string;
  canonicalization?: string;
  contentDigest?: string;
  where?: string;
  conclusion?: string;
  workbook?: PriceCardWorkbook;
}

export function priceCardWorkbookQuery(planId: string, planVersion: string, carrier: 'workbook' | 'spreadsheet' = 'workbook') {
  const params = new URLSearchParams({ id: planId, version: planVersion });
  if (carrier === 'spreadsheet') params.set('carrier', 'spreadsheet');
  return `${priceCardWorkbookPath}?${params.toString()}`;
}

/** 按方案标识与版本把已登记价卡（或带内容的草稿）读回成结构化工作簿。 */
export function readPriceCardWorkbook(planId: string, planVersion: string) {
  return exchangeMasterData<PriceCardWorkbookReading>(priceCardWorkbookQuery(planId, planVersion));
}

/**
 * 「这个定价方案下一版叫什么」的答复。版本号由系统排、不由人起：新建价卡与改出新版的表单不摆可填的版本一格，照
 * `nextVersion` 送。排法只在服务端一处，表单不自己数——目录是分页读的，只看一页会把已有的号再排一次。
 */
export interface PriceCardVersionNumberingBody {
  outcome: 'PRICE_CARD_VERSION_NUMBERING_READ';
  planId: string;
  nextVersion: string;
  /** 下一版上已有一份没批准的草稿：照这个号再存一次是替换它。 */
  replacesPendingDraft: boolean;
  /** 已占住的号：登记过的各版，加上已批准与已撤下的草稿。 */
  takenVersions: string[];
}

export function readPriceCardVersionNumbering(planId: string) {
  return exchangeMasterData<PriceCardVersionNumberingBody>(
    `/pricing-price-cards/version-numbering?${new URLSearchParams({ id: planId }).toString()}`,
  );
}

/** 同一读口的电子表格下载。表达不了时服务端仍答 JSON 业务结论，不交残缺文件。 */
export function downloadPriceCardSpreadsheet(planId: string, planVersion: string) {
  return exchangeMasterDataFile(priceCardWorkbookQuery(planId, planVersion, 'spreadsheet'));
}

/**
 * 价卡内容查阅（GET /pricing-price-cards/content?id=&version=）：一版已登记价卡的规范化文档与登记元数据。
 * `document` 是服务端原样交出的 JSON，形状随规范化版本变，所以这里不给它类型——翻成人话的解析在
 * price-card-content.ts，看不懂的结构在那里降级。
 *
 * 业务成格按 ADR-0022 在 `outcome`：查无与「册上有、本构建读不了」都是 200 的业务答案，不是错误。
 */
export interface PriceCardContentFoundBody {
  outcome: 'PRICE_CARD_CONTENT_FOUND';
  planId: string;
  planVersion: string;
  canonicalization: string;
  contentDigest: string;
  publicationApprover: string;
  registeredAt: string;
  document: unknown;
  publicationBasis?: string;
}

export interface PriceCardContentMissingBody {
  outcome: 'NOT_FOUND' | 'CANONICALIZATION_UNSUPPORTED';
  planId: string;
  planVersion: string;
}

export type PriceCardContentBody = PriceCardContentFoundBody | PriceCardContentMissingBody;

export function priceCardContentPath(planId: string, planVersion: string): string {
  return `/pricing-price-cards/content?id=${encodeURIComponent(planId)}&version=${encodeURIComponent(planVersion)}`;
}

export function readPriceCardContent(planId: string, planVersion: string) {
  return exchangeMasterData<PriceCardContentBody>(priceCardContentPath(planId, planVersion));
}

/** 参考序列,收哪些键见 ports.ReferenceSeriesPages。价卡编辑器的序列候选不带参数调它,取第一页。 */
export function listReferenceSeries(conditions: CatalogueConditions = {}, after: string | null = null) {
  return exchangeMasterData<ReferenceSeriesListResponseBody>(
    catalogueRequestPath('/pricing-reference-series', conditions, after),
  );
}

// ---- 覆盖地平线（票 pricing-reference-series-operations/05 第 1、3 项）----
//
// 一条序列一行，不是一版一行——一版一行的问法归上面那个 `/pricing-reference-series`。

/**
 * 在用那一版的引用与适用期。**它是子对象而不是平铺的几个可缺席键，那是后端刻意防的一处
 * 折叠**：若把止点平铺上去，「这条序列没有在用版本」与「有在用版本但它没有上界」都表现为
 * 止点缺席，而前者是「今天没得用」、后者是「用着且不会到期」，续办动作相反。
 *
 * `openEnded` 为真时 `effectiveTo` 缺席，那是**没有终点**不是终点未知。
 */
export interface ReferenceSeriesInForce {
  version: string;
  effectiveFrom: string;
  effectiveTo?: string;
  openEnded: boolean;
}

/** 一条序列的公布周期：来源多久公布一次、晚几天才算漏登、按哪个时区的日历数。只用来提醒，不影响计价。 */
export interface SeriesPublicationSchedule {
  cadence: string;
  graceDays: number;
  timeZone: string;
}

/**
 * 一条序列的覆盖摘要。
 *
 * `inForceResolved` 与 `inForce` 成对，判据同 party-commercial 的 `caliberDeclared`：布尔让
 * 调用方分得开「服务端说没有」与「这个键没序列化出来」。
 *
 * **两个未复核计数不合并**：`unreviewedVersionCount` 是一条复核都还没有的（等复核人），
 * `returnedVersionCount` 是复核过但至今没通过的（等登记方更正）。续办动作不同的东西合成
 * 一个数字，看的人就不知道该去找谁。
 *
 * **没有「剩余多少天」这一格，那是后端有意不给的**：无上界时那个数既不是 0 也不是无穷，
 * 是「没有终点」；算差值要挑时区与舍入口径，属呈现面。页面拿 `asOf` 与 `effectiveTo` 自己算。
 */
export interface ReferenceSeriesCoverageRecord {
  seriesId: string;
  kind: string;
  registeredVersionCount: number;
  inForceResolved: boolean;
  inForce?: ReferenceSeriesInForce;
  lastReviewedAt?: string;
  lastReviewDecision?: string;
  unreviewedVersionCount: number;
  returnedVersionCount: number;
  /** 等复核的版本里最早一版的登记时刻。 */
  waitingReviewSince?: string;
  /** 在用版本此刻够不够用，取 domain.SeriesValueStanding 原词；没升级的服务端不给这一组。 */
  standing?: string;
  currency?: string;
  /** 管着此刻的那一期、它前面一期、已登好还没开始的下一期。 */
  currentPeriod?: SeriesPeriodRecord;
  previousPeriod?: SeriesPeriodRecord;
  upcomingPeriod?: SeriesPeriodRecord;
  /** 按公布周期（或末期的止点）该有新一期的时刻；`lapsedAt` 在场即这一刻连同宽限已经过了。 */
  nextDueAt?: string;
  lapsedAt?: string;
  schedule?: SeriesPublicationSchedule;
  /** 该有人来登新一期、或把退回的那一版更正重登；已有版本在等复核时为假。 */
  needsRegistration?: boolean;
  needsRegistrationSince?: string;
}

/**
 * 顶层的 `asOf` **不是装饰，页面必须显示它**。「在用」是只对某一刻成立的结论，不回显那一刻，
 * 页面上就会出现一个看起来永久的权威答案。同一条判据下，目录页的状态列被裁为不含「在用」
 * ——那一页没有正当的时刻源；本端点有，代价就是把它说出来。
 */
export interface ReferenceSeriesCoverageListResponseBody {
  outcome: 'REFERENCE_SERIES_COVERAGE_LISTED';
  /** 每一页各按自己那一问的时刻解「在用」，翻到下一页时这一格可能变。 */
  asOf: string;
  series: ReferenceSeriesCoverageRecord[];
  /** page 与 total 数的是序列（标识 + 种类），不是版本。 */
  page: CataloguePage;
}

export interface SeriesPublicationScheduleRequest extends SeriesPublicationSchedule {
  seriesId: string;
  kind: string;
}

export interface SeriesPublicationScheduleBody {
  outcome: string;
  /** 只在未受理时在场：哪一格没填对。 */
  field?: string;
}

export function registerSeriesPublicationSchedule(request: SeriesPublicationScheduleRequest) {
  return postMasterData<SeriesPublicationScheduleBody>('/pricing-reference-series-schedule-registrations', request);
}

/** 参考序列覆盖,收哪些键见 ports.ReferenceSeriesCoveragePages。 */
export function listReferenceSeriesCoverage(conditions: CatalogueConditions = {}, after: string | null = null) {
  return exchangeMasterData<ReferenceSeriesCoverageListResponseBody>(
    catalogueRequestPath('/pricing-reference-series-coverage', conditions, after),
  );
}

/**
 * 被挂起评价联动（GET /pricing-pending-series-evaluations；ADR-0105 Decision 五；票 05 第 2 项）：
 * 因序列未解析而待判断的评价数，按序列种类分组。
 *
 * **它数的是问题项子表有行的评价**：子表随 ADR-0105 才落地且不回填，此前落册的待判断评价不在
 * 这个数里——页面文案要把这一点说出来，不把它包装成「全部挂起评价」。
 *
 * `asOf` 与覆盖端点同一时刻源；两次请求各回各的时刻，并排时以各自的 asOf 为准。
 */
export interface PendingSeriesEvaluationCount {
  /** 序列种类原词：FUEL_RATE / EXCHANGE_RATE / PUBLISHED_AMOUNT。 */
  kind: string;
  evaluationCount: number;
}

export interface PendingSeriesEvaluationsResponseBody {
  outcome: 'PENDING_SERIES_EVALUATIONS_COUNTED';
  asOf: string;
  /** 空数组是正常业务答案：租户内没有因序列未解析而待判断的评价。 */
  counts: PendingSeriesEvaluationCount[];
}

export function countPendingSeriesEvaluations() {
  return exchangeMasterData<PendingSeriesEvaluationsResponseBody>(
    '/pricing-pending-series-evaluations',
  );
}

/** 一次计价算的是哪件货、哪边的价、按哪张价卡、收多少。合计只在算成时有。 */
export interface EvaluationFacts {
  subject?: { kind: string; id: string };
  direction: string;
  plan: EstimatePlanReference;
  scope: string;
  basisAt: string;
  weight: { value: string; unit: string };
  /** 重量按哪一种事实给的：申报的还是实测的；没声明来源的缺席。 */
  weightSource?: string;
  total?: EstimateMoney;
  issues: { code: string; message: string }[];
}

/** 计费记录册上的一行(GET /pricing-evaluations)。 */
export interface PricingEvaluationRecord {
  evaluationId: string;
  /** 封闭五格原词:COMPLETED/PENDING/CONFLICT/FAILED/UNRATABLE。 */
  status: string;
  semanticDigest: string;
  planContentDigest: string;
  canonicalization: string;
  recordedAt: string;
  /** 缺席即册上有这一行、内容却装载不出来(旧服务端也不交)。 */
  facts?: EvaluationFacts;
  /** 没算成的这一笔,后来算成的是哪一笔。 */
  laterCompletion?: string;
}

/** 一笔计费的全部内容：在头几样之外,每笔费用、怎么算的,和当时冻结下来的计价输入。 */
export interface PricingEvaluationContent extends EvaluationFacts, EstimateEvaluationRecord {
  serviceProduct?: string;
  /** 进位以后、据以查表的重量。 */
  pricedWeight?: { value: string; unit: string };
  replayOf?: string;
  input: {
    /** 由长到短。 */
    sides?: string[];
    lengthUnit?: string;
    /** 合在一起算的几件。 */
    pieces?: string[];
    postalRoute?: { origin: string; destination: string };
    /** 一袋几件邮编不同时各自的路线；与 postalRoute 至多有一样。 */
    memberRoutes?: { origin: string; destination: string }[];
    zone?: string;
    remoteTier?: string;
    /** 照邮编查出分区、偏远档位的那一版对照表；直接给了分区的没有。 */
    zoneTable?: EstimatePlanReference;
    remoteTable?: EstimatePlanReference;
    addressNature?: string;
    settlementCurrency?: string;
  };
}

export interface PricingEvaluationListResponseBody {
  outcome: 'EVALUATIONS_LISTED';
  evaluations: PricingEvaluationRecord[];
  page: CataloguePage;
}

/** 评价登记册,收哪些键见 ports.EvaluationPages。 */
export function listPricingEvaluations(conditions: CatalogueConditions = {}, after: string | null = null) {
  return exchangeMasterData<PricingEvaluationListResponseBody>(catalogueRequestPath('/pricing-evaluations', conditions, after));
}

/** 一笔计费的全部内容；本租户册上没有这个编号答 NOT_FOUND。 */
export function readPricingEvaluation(evaluationId: string) {
  return exchangeMasterData<{ outcome: 'EVALUATION_FOUND' | 'NOT_FOUND'; evaluation?: PricingEvaluationContent }>(`/pricing-evaluations/${encodeURIComponent(evaluationId)}`);
}

// ---- 运营试算（UC-PP-001，ADR-0152；票 operator-workspace-gaps/06）----
//
// 端点在装配表里挂字面量 `UnconfiguredIntake{}`：真 Intake 随操作者渠道与回放同批换（operator-channel/06），**今天提交必然答 403
// ACCESS_CHANNEL_NOT_CONFIGURED**，那是诚实答案不是接线缺陷。载荷与响应形状逐字镜像传输层 `estimate_evaluations.go`，不发明字段；
// 载荷里没有租户——租户从操作者信封来，传输层按未知键拒。

export interface EstimatePayload {
  /** 按范围找卡时带；指名价卡时缺席（范围与方向取卡上的）。 */
  scope?: string;
  direction?: string;
  /** 指名一版已登记的价卡，只算这一张。 */
  plan?: { id: string; version: string };
  basisAt?: string;
  weight: { value: string; unit: string };
  dimensions?: { length: string; width: string; height: string; unit: string };
  zone?: string;
  postalRoute?: { origin: string; destination: string };
  settlementCurrency?: string;
  /** 收件地址性质，封闭词；键名不叫 addressType——引擎里「地址类型」那一格承载偏远档位（ADR-0347 决定四）。 */
  addressNature?: string;
  /** 按哪个服务产品选卡（对象标识，不带版本）；缺席即只看不声明产品的卡（ADR-0382 决定二、三）。 */
  serviceProduct?: string;
}

export interface EstimateMoney {
  amount: string;
  currency: string;
}

/** 一份试算评价的全部结论。合计只在评价完成时出现，其余各态缺席而不是零（CONTEXT：不得以零金额表达不可计价）。 */
export interface EstimateEvaluationRecord {
  evaluationId: string;
  status: string;
  evidence: string;
  direction: string;
  purpose: string;
  semanticDigest: string;
  total?: EstimateMoney;
  /** 金额总是正数；effect 是 DEDUCT 的从合计里扣。旧服务端不交 effect。 */
  chargeLines: { code: string; description: string; amount: EstimateMoney; effect?: string }[];
  issues: { code: string; message: string }[];
  explanation: string[];
  manifest: { kind: string; id: string; version: string }[];
}

export interface EstimatePlanReference {
  id: string;
  version: string;
}

/** 逐卡一格：`EVALUATED` 带评价，`INPUT_INCOMPLETE` 带缺项码。 */
export interface EstimateCandidateRecord {
  plan: EstimatePlanReference;
  answer: string;
  missing?: string[];
  evaluation?: EstimateEvaluationRecord;
}

/** `outcome` 只说编排；卡与卡之间不排序、不标首选（择优归网络与路由）。 */
export interface EstimateResponseBody {
  outcome: string;
  reason?: string;
  candidates: EstimateCandidateRecord[];
  conflict: EstimatePlanReference[];
}

export function formEstimate(payload: EstimatePayload): Promise<ApiResult<EstimateResponseBody>> {
  return postMasterData<EstimateResponseBody>('/pricing-estimates', payload);
}
