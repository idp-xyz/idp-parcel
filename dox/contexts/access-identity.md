# 接入与身份（`accessidentity`）

代码在 `internal/accessidentity`，受控登记口在 `cmd/parcel-access-register`。对照 main `1bdbc1b7b`（2026-11-12）写成。

**这份文件核到什么程度**：旧文档里没有这个包的专属上下文文档，全文是从代码与 Go 注释读出来的。取值表、答复、入口照常量与路径字面量抄；「规则」一节每条都在代码里找到了对应的类型或函数，但没有跑测试验证行为。包注释自己写明：它是共享技术能力，不是限界上下文，不拥有业务领域语言，所以没有 `domain` 子包。

## 管什么，不管什么

管：谁在调用、代表哪个租户、此刻有没有这一格权。具体是六本册（操作者册、作业设备册、集成客户端册、推送源册、客户渠道册、准入范围对照册）、令牌校验、以及把一次出示铸成信封。

不管：

- 业务规则与业务数据。各业务上下文只消费已铸好的信封，自己不验凭据；信封里的租户、客户账户、来源是字符串，业务含义由消费方的领域类型承载。
- 凭据本体。库里只存发行方、`sub` 与受控引用；令牌只在核验那一刻存在。
- 人的资料。操作者只另登姓名这一格（见「词」的操作者姓名）；联系方式、证件号不登。
- 「谁在写生产」的权威。那是 `pilotgovernance` 的生产权威区间；本包的对照册只做坐标换算。
- 某次订舱属于谁、取消授权规则这类要读业务对象才答得出的核对——在各业务上下文的编排里。
- 某个租户有哪些操作者、给谁授了什么。那是册上的行，属租户取值；本包只定册的列。

## 词

| 词 | 意思 |
|---|---|
| 来源信封 | 铸造出来的四要素：租户、客户账户、来源、来源请求键（`SourceEnvelope`）。包外造不出，拿到即表示经过铸造 |
| 铸造 | 校验一次出示、查册、核授予之后产出信封的那一步 |
| 四族 | 操作者族、集成客户端族、首方客户族、租户既有渠道的适配。前三族已立；最后一族只有接口 |
| 操作者主体 | 发行方加 `sub`，两件合起来才是身份 |
| 绑定 | 一个主体绑定唯一租户的那一行。集成客户端另绑一个来源身份，首方客户端另绑一个客户账户 |
| 操作者姓名 | 给人认的名字，登在操作者主体上，最长 60 字。只用来显示：授权与「是不是同一个人」始终按主体判，重名不拦。没登的地方示 `sub` |
| 授予 | 按能力单位显式登记的一笔权，带登记标识、生效区间与依据 |
| 撤销 | 对一笔授予另登的一行：自撤销时刻起（含）不再生效 |
| 能力面 | 操作者授予的单位：能在哪一族端点上做什么 |
| 决定种类 | 「运营决定」能力面下的细分，授予按种类登 |
| 作业范围 | 「作业事实登记」授予与设备登记的单位：一个节点、一个场外作业范围或一个仓。可以另登一个显示名，只用来给人看；身份仍是种类加引用。没登名称的地方示引用 |
| 数据可见范围 | 「数据可见范围」授予的单位：看得见哪些客户账户、哪些仓；它不是端点门，只把范围放进信封，查阅读与运营决定的信封都带，用不用由消费的口定 |
| 作业设备 | 一线作业端登事实所用、登在册上的设备 |
| 外部事实类型 | 集成客户端授予的单位：外部系统能交哪一类事实 |
| 客户面能力 | 首方客户端授予的单位：一口一词 |
| 来源身份 | 集成客户端代表的外部方（某报关服务商、某承运商、某银行） |
| 推送源 | 只能推送、不出示令牌的外部源，绑在一个集成客户端主体上 |
| 准入范围 | 一笔生产写此刻落不落在治理登记的生产权威区间内 |
| 准入范围对照 | 某租户在（能力、事实类型）上的生产写落在治理登记册的哪个对象范围 |
| 接入请求标识 | 首方客户系统在载荷里给的 `accessRequestId`，来源请求键由它推导 |
| 受控引用 | 指向受限存储里凭据或密钥出处的不透明串，本包不解读 |

## 取值表（代码里的封闭集）

| 轴 | 取值 |
|---|---|
| 能力面 `CapabilityFace` | `REGISTRY_CONFIGURATION_WRITE`（登记册配置写） `MASTER_DATA_AND_OPERATIONS_READ`（主数据与运营查阅读） `OPERATION_DECISION`（运营决定） `WORK_FACT_REGISTRATION`（作业事实登记） `OPERATOR_ACCESS_ADMINISTRATION`（操作者接入管理） `DATA_VISIBILITY`（数据可见范围） `COMMERCIAL_APPROVAL`（商业发布审批） `PRICE_CARD_APPROVAL`（价卡发布审批） `PRICING_REFERENCE_REVIEW`（计价基础数据复核） |
| 预留、此刻不可授 | `GOVERNANCE_REGISTRATION`（治理登记） |
| 作业范围种类 | `NODE` `OFFSITE` `WAREHOUSE` |
| 数据可见范围种类 `DataVisibilityKind` | `CUSTOMER_ACCOUNT` `WAREHOUSE`；引用是该租户的客户账户标识或仓编码，`*` 是这一类全部 |
| 外部事实类型 | `CUSTOMS_EXTERNAL_RESULT` `REGULATORY_CREDENTIAL` `CARRIER_TRACKING` `CARRIER_FIRST_EFFECTIVE_PICKUP_EVIDENCE` `EXTERNAL_FUNDS_FACT` `CARRIER_BOOKING_ANSWER` `EXTERNAL_REGULATORY_MANIFEST` |
| 客户面能力 | `SHIPMENT_REQUEST_SUBMISSION` `SHIPMENT_REQUEST_WITHDRAWAL` `PARCEL_CANCELLATION` `SOURCE_DATA_AMENDMENT` `SHIPMENT_REQUEST_SUPPLEMENT` `CLAIM_SUBMISSION` `DELIVERY_PRE_ADVICE_SUBMISSION` `DELIVERY_PRE_ADVICE_WITHDRAWAL` `DELIVERY_HANDOVER_CONFIRMATION` `CUSTOMER_TRACKING_VIEW_QUERY` `CUSTOMER_SHIPMENT_TRACKING_QUERY` `GOODS_MAINTENANCE` `INBOUND_PRE_ADVICE_SUBMISSION` `INBOUND_PRE_ADVICE_ARRIVAL_NOTICE` `INBOUND_PRE_ADVICE_WITHDRAWAL` `RECEIPT_DISCREPANCY_CONCLUSION` `WAREHOUSE_READ` `PROCESSING_INSTRUCTION_SUBMISSION` `PROCESSING_INSTRUCTION_WITHDRAWAL` `RELABEL_INSTRUCTION_SUBMISSION` `RELABEL_INSTRUCTION_WITHDRAWAL` `OUTBOUND_REQUEST_SUBMISSION` `OUTBOUND_CANCELLATION` `RETURN_PRE_ADVICE_SUBMISSION` `RETURN_DISPOSITION` |
| 铸造侧判准入的作业事实 `WorkFactKind` | `DELIVERY_HANDOVER_NOTE_OPENING` `DELIVERY_HANDOVER_NOTE_ASSIGNMENT` `DELIVERY_HANDOVER_NOTE_CLOSURE` `NODE_COLLABORATION_EXECUTION` `RECEIPT_CONFIRMATION` `WAREHOUSE_MEASUREMENT` `UNCLAIMED_ARRIVAL` `INTERNAL_MOVE` `FORM_CONVERSION` `CONDITION_CONVERSION` `SHORTAGE` `PROCESSING_EXECUTION` `RELABEL_EXECUTION` `UNBOXING` `COUNT_ENTRY` `PICK` `OUTBOUND_CHECK` `PACK` `OUTBOUND_CONFIRMATION` `PICKUP_HANDOVER` `RETURN_RECEIPT` |
| 准入要求的能力词 | `OPERATION_DECISION` `WORK_FACT_REGISTRATION` `EXTERNAL_FACT` `CUSTOMER_COMMAND`；仓配各写口另取该口自己的字面量，见「准入范围」 |
| 推送签名形态 | `HMAC_SHA256` `ED25519` |
| 设备查阅状态 | `REGISTERED` `DEACTIVATED` |
| 信封来源（固定） | `ADMIN_CONSOLE`（操作者信封） `FRONTLINE_CLIENT`（作业事实信封） |

决定种类 `DecisionKind`（另有 `REGULATORY_RESTRICTION_ESTABLISHMENT` `REGULATORY_RESTRICTION_RELEASE` `EXCEPTION_CASE_TAKE_UP` `EXCEPTION_CASE_CLOSURE` `EXCEPTION_CASE_MERGE` `SIGNAL_EPISODE_END` `EXCEPTION_SIGNAL_RECORD` `CLAIM_RECORD_ON_BEHALF` `CLAIM_ELIGIBILITY_SCREENING` `CLAIM_ELIGIBILITY_RULING` `CLAIM_LIABILITY_CONCLUSION` `CLAIM_LIABILITY_REVIEW` `CLAIM_COMPENSATION` `RECOVERY_HANDLING` `RECOVERY_AMOUNT` `RECOVERY_CLOSURE` `SHIPMENT_REQUEST_RECORD_ON_BEHALF` `EVIDENCE_SUBMISSION` `EVIDENCE_APPRAISAL` `EVIDENCE_DISCLOSURE_PREPARATION` `CUSTOMER_DISCLOSURE_DECISION` `CUSTOMER_DISCLOSURE_AUTHORIZATION` `CUSTOMER_EXCEPTION_NOTIFICATION` `CHARGE_ADJUSTMENT_REGISTRATION` `STATEMENT_VOID` `LATE_CHARGE_INCLUSION` `ADJUSTMENT_INCLUSION` `CUSTOMS_EXTERNAL_RESULT_ENTRY` `CUSTOMS_INTERFACE_RESULT_CORRECTION` `EXTERNAL_TRACKING_ENTRY` `CUSTOMS_MANUAL_LODGEMENT` `BOOKING_ANSWER_ENTRY` `EXTERNAL_MANIFEST_ENTRY` `ETA_ENTRY` `MANUAL_MEASUREMENT_ENTRY` `MANUAL_RECEPTION_ENTRY` `MANUAL_CONSOLIDATION_ENTRY` `MANUAL_TRANSPORT_FACT_ENTRY` `SUPPLIER_COST_ADJUSTMENT_REGISTRATION` `CHANNEL_SELECTION_SOURCING_REGISTRATION` `LABEL_CHANNEL_TIE_RULING` `FUNDS_MAPPING` `FUNDS_APPLICATION` `FUNDS_APPLICATION_REVERSAL` `VOUCHER_PREPARATION` `VOUCHER_POSTING_CONFIRMATION` `ENVELOPE_REDELIVERY` `GOVERNANCE_ADMISSION_OPENING` `GOVERNANCE_SUSPENSION` `GOVERNANCE_PROPOSAL` `GOVERNANCE_CONFIRMATION` `GOVERNANCE_PROPOSAL_WITHDRAWAL`）：`MANUAL_REVIEW_COMPLETION` `ACTIVE_REJECTION` `AUTHORIZED_DISPOSITION` `CONTROLLED_CLOSURE` `CONTROLLED_REOPENING` `SEGMENT_CLOSURE` `DISPATCH_TASK_REGISTRATION` `LOAD_ASSIGNMENT` `PARTICIPATION_TERMINATION` `EFFECTIVE_TIME_JUDGMENT` `CARRIER_FIRST_EFFECTIVE_PICKUP_JUDGMENT` `PENDING_IDENTITY_RECHECK` `IDENTITY_CONFLICT_DISPOSITION` `TRANSPORT_COMMISSION_SUBMISSION` `BOOKING_REQUEST_SUBMISSION` `TRANSPORT_CHARGE_OCCURRENCE_REGISTRATION` `CAPACITY_RESERVATION` `CAPACITY_RELEASE` `FULFILLMENT_SEGMENT_COMMISSION_ADOPTION` `TRANSPORT_COMMISSION_CANCELLATION` `BOOKING_REQUEST_CANCELLATION` `DELIVERY_HANDOVER_CONFIRMATION` `CUSTOMS_CASE_ESTABLISHMENT` `CUSTOMS_SUBMISSION_AUTHORIZATION` `CUSTOMS_DECLARATION_SUBMISSION` `DELIVERY_DISPATCH_REASK` `EXTERNAL_FUNDS_FACT_ADOPTION` `REGULATORY_CREDENTIAL_REGISTRATION` `TRANSPORT_COMMISSION_AGREEMENT_REVISION` `FULFILLMENT_SEGMENT_COMMISSION_ADOPTION_WITHDRAWAL` `TRANSPORT_CHARGE_OCCURRENCE_INVALIDATION` `AUTHORIZED_REROUTE` `CONTROL_RELEASE_REFUSAL_HANDLING` `CANCELLATION_ORDER_CONFLICT_RESOLUTION` `PICKUP_ATTEMPT_RESULT_CONFIRMATION` `DELIVERY_ATTEMPT_RESULT_CONFIRMATION` `POST_INTAKE_SERVICE_DISPOSITION` `REGULATORY_DISPOSITION_ACCEPTANCE` `ALTERNATE_JOURNEY_START` `INTERNAL_RESTRICTION_ESTABLISHMENT` `INTERNAL_RESTRICTION_DECISION` `CUSTOMS_CASE_CLOSURE` `RELEASE_GATE_VERIFICATION` `NODE_COLLABORATION_ACCEPTANCE` `CHARGE_CONFIRMATION` `STATEMENT_PUBLICATION` `SUPPLIER_BILL_RECEPTION` `SUPPLIER_BILL_AUDIT` `SUPPLIER_BILL_DISPUTE_DECISION` `POST_INTAKE_MANUAL_ITEM_HANDLING` `STATEMENT_DISPUTE_REGISTRATION` `STATEMENT_DISPUTE_RESOLUTION` `GOODS_RECORD_ON_BEHALF` `INBOUND_PRE_ADVICE_RECORD_ON_BEHALF` `INBOUND_PRE_ADVICE_CLOSE` `RECEIPT_DISCREPANCY_RECORD_ON_BEHALF` `UNCLAIMED_ARRIVAL_CLAIM` `UNCLAIMED_ARRIVAL_DISPOSITION` `CONDITION_RESTORE` `PROCESSING_INSTRUCTION` `RELABEL_INSTRUCTION` `STOCK_FREEZE` `STOCK_COUNT` `STOCK_ADJUSTMENT_APPROVAL` `STOCK_ADJUSTMENT_SUBMISSION` `OUTBOUND_REQUEST_RECORD_ON_BEHALF` `WAVE_RELEASE` `OUTBOUND_CONFIRMATION_CORRECTION` `RETURN_RECORD_ON_BEHALF` `STOCK_IMPORT_SUBMISSION` `LABEL_TRANSACTION_OPERATION` `LABEL_CHANNEL_RESULT_ENTRY` `LABEL_CHANNEL_ENDPOINT_REGISTRATION` `FULFILLMENT_SEGMENT_SELF_PERFORMANCE_DECLARATION` `FULFILLMENT_SEGMENT_SELF_PERFORMANCE_WITHDRAWAL`。每种的含义在 `operation_decision.go` 的常量注释里；一口一种，持一种不因此取得另一种。

## 答复

**铸造不成的各格**（每格对一种恢复动作，不得合并）

| 错误 | 什么时候 | 谁去处理 |
|---|---|---|
| `ErrAccessChannelNotConfigured` | 这一族的发行方部署参数没设；既有渠道一族是册上没有那一行 | 配部署参数或渠道的人 |
| `ErrCredentialRejected` | 令牌缺失、过期、校验不过；或册上要求证书绑定而令牌没绑 | 持凭据的人 |
| `ErrCredentialVerifierUnavailable` | 取不回发行方公钥集 | 运维 |
| `ErrOperatorNotGranted` `ErrIntegrationClientNotGranted` `ErrCustomerClientNotGranted` | 不在册、不绑所请求的租户、或此刻没有这一格的生效授予。几种情形同答，不说哪一半不对 | 管授予的人 |
| `ErrDeviceNotInUse` | 设备不在本租户册上、已停用、或登在别的作业范围上 | 管设备的人 |
| `ErrOutsideAdmissionScope` | 这笔生产写不在准入范围内 | 阶段治理去登区间或对照 |
| `ErrRequestKeyNotDerived` | 接入请求标识缺席，或提交的标识以保留命令前缀开头 | 接入方补齐请求 |
| `ErrPushSignatureRejected` `ErrPushTimestampOutsideWindow` `ErrPushReplayed` | 推送签名不成立；签名成立但越窗；同一份签名原文已收过 | 推送方 |
| `Err…RegistryUnavailable` `ErrAdmissionScopeUnavailable` `ErrPushSigningKeyUnavailable` `ErrPushReplayLedgerUnavailable` | 册、准入范围、密钥或重放账读不动 | 运维 |

在线口上的问题码：`ACCESS_CHANNEL_NOT_CONFIGURED` `OPERATOR_CREDENTIAL_REJECTED` `OPERATOR_NOT_GRANTED` `IDENTITY_DEPENDENCY_UNAVAILABLE` `MALFORMED_REQUEST` `METHOD_NOT_ALLOWED` `NO_ANSWER_FORMED` `INTAKE_FAILED`。

**登记口的答复**（各本册共用前三格）

| 答复 | 什么时候 |
|---|---|
| `RECORDED` | 新登一行 |
| `ALREADY_REGISTERED` | 同键同内容重放，答原结果 |
| `CONTENT_CONFLICT` | 同键异内容，册上那一行原样不动 |
| `SUBJECT_BOUND_TO_ANOTHER_TENANT` `CLIENT_BOUND_TO_ANOTHER_TENANT` `PUSH_SOURCE_BOUND_TO_ANOTHER_TENANT` | 主体已绑在别的租户上。不说是哪个租户 |
| `OPERATOR_NOT_REGISTERED` `CLIENT_NOT_REGISTERED` `GRANT_NOT_REGISTERED` `DEVICE_NOT_REGISTERED` `PUSH_SOURCE_NOT_REGISTERED` `SIGNING_KEY_NOT_REGISTERED` `MAPPING_NOT_REGISTERED` | 本租户册上没有被指名的那一行 |
| `MAPPING_OVERLAPS` | 待登的对照与同键已有的一行生效期重叠 |
| `INVALID_GRANT_PERIOD` | 在线新增的权限已到期，或新增、更正为临时授权但没有结束时间 |
| `REVOCATION_WOULD_LOCK_OUT_CALLER` | 在线撤销口上，撤的是调用者自己此刻生效的操作者接入管理授予 |

## 规则

**身份只来自册**

- 租户、客户账户、来源身份只取自册上的绑定。请求里指名的租户只用来比对，不一致即答未授予；集成客户端与首方客户端的请求不带租户。
- 信封的字段不导出、包外没有构造函数；零值不可用，消费方先问 `Minted`。
- 各族信封分型：`OperatorEnvelope`、`WorkFactEnvelope`、`IntegrationClientEnvelope`、`SourceEnvelope` 互不通用；客户命令的信封再按命令分型（提交、撤回、取消、修订、补充、索赔、送站预报提交与撤回、送站交接确认、入库预报提交、入库预报告知、入库预报撤回、收货差异结论）。递错口编译不过。
- 凭据与密钥类型的 `String`、`GoString`、`LogValue` 一律只交出替身，印不出本体。

**绑定与授予**

- 一个主体绑定唯一租户。绑定没有生效区间，也不可撤销或改指；停用一个人或一个客户端，撤它名下的授予。
- 每一行登记都要带依据；起点、撤销时刻不代填，没有「从现在起」的缺省。
- 授予带自己的登记标识。撤了再授是两笔授予，不覆盖前一笔。
- 管理台在线授予、撤销和更正原因时，经办人取自认证结果，与变更同事务记入授权历史。旧记录缺经办人或批次就留空。批次只关联逐项结果，确认失败可按原请求重试。
- 原因更正按租户和授权编号逐版追加。明细显示最近的原因，原始依据、效力及区间保持不变。更正须给出当前版本；同一批次同一操作人重试同一内容答已登记，版本或内容冲突拒绝覆盖。
- 管理员在审批规则页分别配置商业发布、价卡和计价基础数据的人工审批。只看本租户，人员检查按录入人逐一排除本人，计入有效期及撤销。缺人可先登记，保存规则不授予权限。
- 变更按版本追加。三类可在一个事务提交，同一经办人重放同一请求不重复写。放开自行审批或移除已有附加条件，必须由另一位权限管理员复核，可驳回。待复核或预约中的版本可撤回。
- 在线审批以信封核权的服务端时刻选取已获准、已生效的最新版本。审批事务与同租户的版本变更互斥，避免使用正在撤回的版本。逾期复核从通过时生效，旧版继续约束此前的审批。保留每次经办人、原因与时间，历史缺失信息不补造。
- 临时授权须有结束时间，在线新增权限的结束时间须晚于登记时刻。受控导入可补登历史事实，原记录仍可重放。
- 生效区间含起点、不含终点；终点缺席即不设终点。「是否生效」由区间与撤销对时点导出，不存成状态。
- 「运营决定」的授予必须带决定种类，「作业事实登记」的授予必须带作业范围；整格问 `HoldsAt` 对这两格一律答否，要按种类问 `HoldsDecisionAt`、按范围问 `HoldsWorkFactAt`。
- 「数据可见范围」的授予必须带种类与引用（`NewDataVisibilityGrant`）。没授不是全部：某一类一笔都没授，这一类什么都看不见；要全部就显式授引用 `*`。同一类里既有 `*` 又有点名时全部覆盖点名。铸造时按生效中的这几笔折成信封上的客户可见范围与仓可见范围（`CustomerVisibility`、`WarehouseVisibility`），委托查阅、账务里客户一侧的各册与各口、路由、运输、清关、节点作业与异常的各册、仓册各按自己那一类切；行上记着客户账户的按它认，记着包裹、箱件或合包的按里面每件包裹的归属认，牵涉几家的全看得见才看得见，认不出是哪家的只有看得见全部客户的人看得见，看不见与查无同答，总数与积压数同裁；网络、班次、口岸、规则这类配置与资源不涉客户，不切（`customerscope`）；它不进能力面持有集，端点门仍是主数据与运营查阅读。
- 预留的治理登记一格登不进册（`ErrCapabilityFaceReserved`），与认不得的格（`ErrCapabilityFaceUnknown`）分开答。
- 操作者接入管理与登记册配置写分格：能登业务数据的人不因此能给人授权，反之亦然。
- 在线撤销不许把调用者自己锁在操作者接入管理面之外（`LocksOutCallerIfRevoked`）；只挡调用者自己这一条，不数全租户还剩几个管理员。

**铸造的顺序**

- 操作者（`MintOperator`）：校验令牌 → 查操作者册 → 按租户与能力面核授予 → 判准入范围（这一口要判时）。
- 作业事实（`MintWorkFact`）：校验令牌 → 按作业范围核授予 → 查设备册 → 判准入范围。信封记操作者主体与设备两件，缺一不铸。设备在不在用按铸造那一刻判，不按事实自报的发生时间。
- 集成客户端（`MintIntegrationClient`）：校验令牌 → 查册 → 核证书绑定要求 → 按事实类型核授予 → 判准入范围。
- 首方客户（`CustomerClientMinter`）：顺序同集成客户端；认证过了才读请求载荷、推导来源请求键。
- 靠后的检查不向没过前一道的人泄露信息：没有授予的人看不出设备登没登、租户登没登区间。
- 管理台信封的授予集不含作业事实登记；查阅口与登记写面不带准入要求。

**来源请求键（首方客户族）**

- 委托提交的键是接入请求标识本身。撤回、取消、修订、补充、索赔的键是命令前缀加标识（`withdrawal:` `parcel-cancellation:` `source-data-amendment:` `supplement:` `claim:`）。仓配货主写口的键同样是前缀加标识：`goods:` `inbound-pre-advice:` `inbound-arrival-notice:` `inbound-withdrawal:` `receipt-discrepancy:`。送站预报两口的键仍是去两端空白的裸标识。
- 保留前缀是上面这些前缀的并集。委托提交、送站预报两口，以及仓配各货主写口，都拒以其中任一前缀开头的标识。仓配写口是先拒、再加自己的前缀。

**准入范围**

- 铸造器的准入范围不许缺席。权威串没配时用 `UnconfiguredAdmissionScope`，对一切生产写答不在准入范围；首个租户登记区间之前任何生产写都被拦是设计。
- 配了之后经 `adapters/pilotgovernance` 的桥：先取对照换出对象范围，再问治理的生产权威区间。对照没登即答不在准入范围。
- 对照的键是（租户、能力、事实类型），任一时刻至多一行生效。同键重叠在登记时拒；读到两行同时生效答 `ErrConflictingAdmissionScopeMappings`，不任选。
- 对照收的词只有一份清单（`AdmissionRequirementCatalogue`），登记校验与准入现状共用。委托提交不在铸造侧判准入，它的词单独认下，供小包托运的生产归属目录读对照。运营决定词下仓配那几种也收（历来逐种登在这个词下），但仓配认证方问的是字面量那一对，那几对记为没人问。重新投递与五种治理登记决定认证时不判准入（治理登记开的正是准入），也记为没人问。
- 准入现状对清单上有人问的每一对答此刻卡在哪：已放行、缺生产权威区间、没登对照、对照冲突；判法与准入范围同一份，两本册各读一次。读不动答 `NO_ANSWER_FORMED`，不折成「都没放行」；权威串没配时答 `configured: false`、不逐对列。
- 客户查阅两口（追踪视图、按运单号查询）不判准入范围。仓配查阅 `WAREHOUSE_READ` 也不判。
- 仓配的客户写口与没有作业事实的运营决定口，能力词与事实类型词都取该口自己的字面量，不用 `CUSTOMER_COMMAND`，也不用 `OPERATION_DECISION`。今天会提的是 `GOODS_RECORD_ON_BEHALF`、`GOODS_MAINTENANCE`、`INBOUND_PRE_ADVICE_RECORD_ON_BEHALF`、`INBOUND_PRE_ADVICE_CLOSE`、`RECEIPT_DISCREPANCY_RECORD_ON_BEHALF`、`UNCLAIMED_ARRIVAL_CLAIM`、`UNCLAIMED_ARRIVAL_DISPOSITION`、`STOCK_IMPORT_SUBMISSION`、`CONDITION_RESTORE`、`PROCESSING_INSTRUCTION`、`RELABEL_INSTRUCTION`、`STOCK_FREEZE`、`STOCK_COUNT`、`INBOUND_PRE_ADVICE_SUBMISSION`、`INBOUND_PRE_ADVICE_ARRIVAL_NOTICE`、`INBOUND_PRE_ADVICE_WITHDRAWAL`、`RECEIPT_DISCREPANCY_CONCLUSION`。两格必须同是该口字面量。
- 仓配收货确认、仓测登记、待认领到货登记与库内作业四口仍用作业事实登记面的能力词 `WORK_FACT_REGISTRATION`，事实类型分别是 `RECEIPT_CONFIRMATION`、`WAREHOUSE_MEASUREMENT`、`UNCLAIMED_ARRIVAL`、`INTERNAL_MOVE`、`FORM_CONVERSION`、`CONDITION_CONVERSION`、`SHORTAGE`、`PROCESSING_EXECUTION`、`RELABEL_EXECUTION`、`UNBOXING`、`COUNT_ENTRY`、`PICK`、`OUTBOUND_CHECK`、`PACK`。作业范围种类是 `WAREHOUSE`。

**令牌与部署参数**

- 三族各有一组发行方、JWKS 地址、受众，全部必填、不给默认。三件都未设即整族答未配置；只设一部分或不成形，进程拒绝启动。
- 首方客户族的受众与另两族任一相同，进程拒绝启动。
- 集成客户端与首方客户端可逐个要求证书绑定令牌（租户取值）；要求了而令牌没绑，答令牌不过。

**签名推送**

- 顺序：认推送源 → 验签名 → 判窗口 → 查所绑客户端、核授予、判准入 → 记重放账。前面任何一步拒了都不入账。
- 窗口与时钟偏差是租户对这个推送源的取值，产品不给缺省。密钥只存受控引用；轮换是登新钥再给旧钥登停用。
- 重放按签名原文的摘要判，不按推送标识：带新时间戳重签的重试不算重放，交各命令口按载荷判。

## 生命周期

- **添加成员**（2026-12-18）。管理员填写姓名、登录邮箱、授权原因和权限。邀请有效七天，只保存邮箱及链接的摘要，关闭时清掉姓名、摘要和待授清单。接受时核对本人、公司、有效期和邀请人的管理权，绑定、姓名、授予与关闭同事务写入。已有绑定不覆盖。未接目录时须用登录系统已核验的同一邮箱确认。
- **统一登录目录**。部署设置 `IDP_PARCEL_GATEKEEPER_` 前缀的 `API`（HTTPS）、`CA`、`CERT`、`KEY`（双向 TLS 文件路径）、`MEMBERS_KEY`（组织成员只读）、`TENANT`（公司）、`ORGANIZATION`（组织），管理台设 `VITE_GATEKEEPER_PUBLIC_URL` 为登录站点源，Hydra 部署设 `PARCEL_OIDC_PROVIDER=hydra` 走 `/oauth2` 下的端点。仅适用于信任该站点、主体等于用户 ID 且签发管理台受众 JWT 的部署。已有账号按邮箱核对后直接添加，新账号由本人在登录站点激活，管理员自行交付一次性链接。
- **绑定**（操作者、集成客户端、首方客户端、推送源）：登记后不变。
- **授予**：已登记 → 区间内生效 →（区间到期，或另登一笔撤销）不再生效。记录只增不改。
- **操作者姓名**：可登、可改、可删，库里只留此刻这一个，不留改过的历史；行上记是谁登的（在线口记调用者，离线批记批头的 `recordedBy`），同一个姓名再登一遍不动那一行。只能给本租户册上的主体登，别的租户的主体与不存在的主体同答 `OPERATOR_NOT_FOUND`。为什么姓名进库见 [decisions.md「接入与身份」](../decisions.md#接入与身份)。
- **作业设备**：已登记 → 停用（另登一行，带时刻与依据）。
- **推送签名密钥**：已登记 → 区间内生效 → 停用。
- **准入范围对照**：已登记 → 结束（另登一行）。换试点范围版本时先在切换时刻结束旧行，再自同一时刻登新行；「试点治理」页的改归范围把这两步连同新范围上的区间关在一笔里。
- **信封**：每次请求铸一次，不落库。

## 入口

在线口（`cmd/parcel-api`，路径在 `adapters/http`）：

| 做什么 | 路径 | 守口的能力面 |
|---|---|---|
| 列、建、撤销邀请及直接添加已有账号 | `/operator-member-invitations` | 操作者接入管理 |
| 核对和接受本人邀请 | `/operator-member-acceptances` | 已验证登录身份与邀请邮箱，允许尚未入册 |
| 查本租户操作者册（行上带姓名，`q` 找主体、绑定依据与姓名）、产品词表与信任的发行方 | `/operators` | 操作者接入管理 |
| 登、改、删操作者姓名（不带 `name` 是删） | `/operator-names` | 操作者接入管理 |
| 列本租户登了姓名的操作者（标识写成「发行方#sub」） | `/operator-name-list` | 主数据与运营查阅读 |
| 审批规则、人员区间、版本与经办记录 | `/operator-approval-policies` `/operator-approval-policy-changes` | 操作者接入管理 |
| 登操作者、登授予、撤授予、更正授权原因；登作业设备、停用作业设备 | `/operator-registrations` `/operator-grant-registrations` `/operator-grant-revocations` `/operator-grant-corrections` `/work-device-registrations` `/work-device-deactivations` | 操作者接入管理 |
| 仅查本会话操作者绑定的租户，供管理台顶栏显示公司编码 | `/operator-binding` | 主数据与运营查阅读、操作者接入管理、商业发布审批、价卡发布审批、计价基础数据复核中任一项生效 |
| 查本人的授予、端点表上各写口要哪一格（运营决定到种类）与本人的客户可见范围，管理台据此收起明确做不了的写入口、原处说谁能用，替客户录单只列看得见的客户 | `/operator-grants` | 主数据与运营查阅读 |
| 查作业设备册 | `/work-devices` | 主数据与运营查阅读 |
| 本租户每一对有人问的准入要求此刻放没放行，没放行的卡在哪（试点治理页「现状」） | `/admission-coverage` | 主数据与运营查阅读 |

其余各上下文的在线口经各自 `adapters/accessidentity` 下的认证件调用本包的铸造器；`parcel-api` 进程里每族一只铸造器，共用一只准入范围。

部署参数：`IDP_PARCEL_OPERATOR_OIDC_*`、`IDP_PARCEL_INTEGRATION_CLIENT_OIDC_*`、`IDP_PARCEL_CUSTOMER_API_OIDC_*`（各含 `ISSUER` `JWKS_URL` `AUDIENCE`），以及 `IDP_PARCEL_GOVERNANCE_SELF_AUTHORITY`（本产品在治理登记册里的权威串）。

离线口 `cmd/parcel-access-register`（受控批量登记，批文每一格来自输入文件，不内置默认；退出码 0 全部落定、1 技术失败、2 有冲突或被拒）：`operator-register` `operator-grant` `operator-revoke` `operator-name` `integration-client-register` `integration-client-grant` `integration-client-revoke` `device-register` `device-deactivate` `admission-scope-mapping-register` `admission-scope-mapping-end` `push-source-register` `push-signing-key-register` `push-signing-key-retire` `customer-client-register` `customer-client-grant` `customer-client-revoke`。

集成客户端、首方客户端、推送源只有离线登记口，没有在线登记口。准入范围对照的登记与换范围在线上经「试点治理」页的开通与改归范围办（口在试点治理那边）；单独结束一行仍只有离线口。作业设备既有离线口也有在线登记与停用口。

## 有代码、但没有生产入口的

- **签名推送的铸造**：`SignedPushMinter`、`ParseStandardWebhook`、`PushSigningKeyResolver`（只有 `UnconfiguredPushSigningKeyResolver`，没有接受限存储的实现）在 `cmd/` 下没有任何装配。推送源与签名密钥登得进册（离线口），重放账在 `adapters/postgres` 有实现，但没有一个在线口收推送。
- **租户既有渠道的适配**：`Minter`（`NewMinter`、`MintSubmission`、`MintWithdrawal`）、`ChannelRegistry`、`CredentialVerifier` 只有接口与铸造逻辑，没有生产实现，也没有装配。这一族的登记表与凭据形态等租户的渠道证据，判重口径（`RequestKeyDerivation`）不带默认。
