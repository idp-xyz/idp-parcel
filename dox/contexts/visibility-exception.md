# 全程追踪与异常（`visibility-exception`）

代码在 `internal/visibilityexception`。对照 main `99fc0037d`（2026-11-12）写成。

**这份文件核到什么程度**：取值表、结果表、入口三节是从代码里读出来的。「规则」一节的句子是从旧 `docs/domain/visibility-exception/CONTEXT.md` 提炼的，每条只确认了代码里有对应的机制（类型、函数或结果码），没有逐条跑测试验证行为。本上下文有一批机制只在领域层和应用层，生产装配没有调用方；这些规则仍留在「规则」里，但在末节逐项点名。旧文档写了而代码里没有的，也单列在末节。

## 管什么，不管什么

管：全程追踪投影与标准追踪里程碑，客户全程追踪视图，ETA 与 ETA 客户可见性判断，可见性缺口，异常信号、发作期、分诊与异常案件，处置请求，客户可见异常与客户异常通知，证据项，客户索赔项，追偿事项。

不管：

- 源事实本身（收寄、交接、移动、交付、关务结果、路由、终局）——各源上下文。本上下文只引用，不使任何源事实失效，不解除任何限制。
- 货主客户账户、合同、客户服务规则版本——`party-commercial`。
- 委托、包裹身份与谱系、客户归属、客户服务终局——`parcel-shipment`。
- 改路、重作业、重新履约、重新申报是否成立——处置请求的目标上下文。本上下文只提请求。
- 赔付与追偿的金额、到账、核销——`settlement-accounting`。
- 消息渠道的技术投递、认证与授权。

## 词

| 词 | 意思 |
|---|---|
| 全程追踪投影 | 对各源上下文已接受事实编排出的只读旅程视图，按包裹成版本，可重新派生 |
| 来源事实替代关系 | 源上下文随更正给出的「新版本取代旧版本」。本上下文只登记，不自己推断 |
| 标准追踪里程碑 | 事实按版本化映射归入的统一语义；归不进就保持未归类 |
| 入账不派生 | 记下这份事实已消费，但不形成投影条目，也不重投 |
| 客户全程追踪视图 | 面向已授权货主客户账户的查询视图，按账户隔离 |
| 运营追踪查阅 | 租户内运营人员对投影及留存版本的只读查阅，不构成客户披露 |
| 客户归属 | 某包裹此刻可确定的货主客户账户，由 `parcel-shipment` 给出 |
| 预计到达时间（ETA） | 对包裹某个目标里程碑的版本化时间预测。不是客户承诺、路由计划或实际时间 |
| ETA 客户可见性判断 | 对一份候选 ETA 能否给某客户看的版本化判断。不是 ETA 本身 |
| 可见性缺口 | 预期的观察过了窗口仍未取得。只说明数据没到，不说明延误或遗失 |
| 异常信号 | 按规则或事实识别出的风险或偏差。不是案件、责任结论或限制 |
| 信号发作期 | 同一对象、信号类型、因果条件下一段连续影响期 |
| 异常案件 | 围绕同一因果链和处置范围需要持续处置的业务案件 |
| 处置请求 | 案件向源上下文提出的结构化请求。已发送、已接受、已取消、已执行各是一回事 |
| 客户可见异常 | 按披露规则从内部信号形成的、按客户账户隔离的披露决定 |
| 客户异常通知 | 针对明确客户和内容快照的通知，生成到客户确认逐步分开记录 |
| 证据项 | 可追溯的材料及其评价。被提交不等于内容被认定 |
| 客户索赔项 | 一个账户针对一个包裹或服务范围的独立补救请求，逐项审核 |
| 追偿事项 | 对供应商、承运商或保险方的独立主张，不等客户索赔 |

## 取值表（代码里的封闭集）

| 轴 | 取值 |
|---|---|
| 源上下文 | `PARCEL_SHIPMENT` `NETWORK_ROUTING` `NODE_OPERATIONS` `TRANSPORT_FULFILLMENT` `CUSTOMS_COMPLIANCE` |
| 冲突裁决依据 | `BUSINESS_TIME` `CAUSAL_ORDER` `AUTHORITY_SCOPE`（后两格占位，还没有产生函数） |
| 视图维度 | 里程碑、ETA、终局、追踪说明四维，每维 `SHOWN` `PENDING_CONFIRMATION` `NOT_DISCLOSED` |
| ETA 来源 | `OPERATOR_DERIVED` `CARRIER_PROVIDED` |
| ETA 对客表达 | `POINT_VALUE` `TIME_RANGE` |
| ETA 可见性结论 | `CUSTOMER_VISIBLE_ETA` `ETA_NOT_VISIBLE` `ETA_VISIBILITY_PENDING` |
| ETA 可见性理由 | `QUALITY_MET_GATE` `QUALITY_BELOW_GATE` `RULE_NOT_CONFIGURED` `RULE_CONFLICT` |
| 分诊结论；信号怎么归到案件；信号停在哪一步 | `ATTACH_TO_EXISTING` `AUTO_ESTABLISH` `MANUAL_REVIEW` `NO_CASE`；`AUTO_ESTABLISHED` `ESTABLISHED` `ATTACHED`；`REVIEW` `ATTACH` `ON_CASE` `WATCH` `OVER` |
| 案件主状态 | `AWAITING_RESPONSE` `IN_PROGRESS` `CLOSED` |
| 源上下文对处置请求的判断 | `ACCEPTED` `PARTIALLY_ACCEPTED` `REFUSED` `SUPPLEMENT_REQUIRED` |
| 取消答复 | `CANCELLATION_ACCEPTED` `PARTIALLY_CANCELLED` `NO_LONGER_CANCELLABLE` `CANCELLATION_REFUSED` |
| 披露结论；信号对客户走到哪一步 | `DISCLOSE` `NOT_YET_DISCLOSABLE` `AWAITING_AUTHORIZATION`；`NOT_JUDGED` `AWAITING_AUTHORIZATION` `TO_SEND` `SEND_FAILED` `SENT` `CONFIRMED` `WITHHELD` |
| 通知节点 | `GENERATED` `SUBMITTED_TO_CHANNEL` `CHANNEL_ACCEPTED` `DELIVERED` `FAILED` `CUSTOMER_CONFIRMED` |
| 证据评价 | `RECEIVED` `CREDITED` `DISCREDITED` |
| 索赔资格审核；走到哪一步 | `ELIGIBLE` `INELIGIBLE` `AWAITING_SUPPLEMENT`；`AWAITING_SCREEN` `AWAITING_SUPPLEMENT` `SUPPLEMENT_OVERDUE` `AWAITING_CONCLUSION` `AWAITING_COMPENSATION` `CONCLUDED` `INELIGIBLE` `WITHDRAWN` |
| 索赔裁定；租户目录 | `WITHIN_DEADLINE` `AFTER_DEADLINE` `NOT_DUPLICATE` `DUPLICATE` `MATERIALS_SUFFICIENT` `MATERIALS_NOT_SUPPLIED` `APPLICANT_VERIFIED`；`CLAIM_KIND` `CLAIM_MATERIAL` |
| 索赔责任结论 | `FULLY_ESTABLISHED` `PARTIALLY_ESTABLISHED` `NOT_ESTABLISHED` `UNDETERMINABLE` |
| 追偿动作种类；动作节点；对方答复 | `PRELIMINARY_NOTICE` `FORMAL_ASSERTION`；`SUBMITTED` `DELIVERED` `ACKNOWLEDGED` `SUBMISSION_FAILED` `DELIVERY_FAILED`；`MORE_INFORMATION` `UNDER_REVIEW` `ACCEPTED` `PARTIALLY_ACCEPTED` `REJECTED` |
| 追偿走到哪一步；期限来源；做到哪步算赶上 | `AMOUNT_PENDING` `TO_CLAIM` `AWAITING_ANSWER` `MATERIALS_WANTED` `AWAITING_PAYMENT` `RECOVERED` `REFUSED` `ENDED`；`AGREEMENT` `ENTERED` `EXTENDED`；`SENT` `DELIVERED` `ACKNOWLEDGED` |
| 单据类型；无号原因 | `EXCEPTION_CASE` `CLAIM`；`ISSUED_BEFORE_NUMBERING` `NUMBERING_TIME_ZONE_NOT_CONFIGURED` |
| 目录种类 | `MILESTONE_MAPPING` `TRIAGE_RULE` `NOTIFICATION_POLICY` `CLAIM_ELIGIBILITY` `CLAIM_AUTHORIZATION` `DISCLOSURE_POLICY` `EXCEPTION_DISCLOSURE_RULE` `CONFLICT_SIGNAL_RULE` |

事实类型词（各适配器产出的全部）：`node-intake`；`offsite-pickup`；`handover-handed-over` `handover-refused` `handover-pending-confirmation`；`movement-departure` `movement-in-transit` `movement-arrival`；`effective-delivery` `effective-delivery-revoked`；`exception-journey-alternate` `exception-journey-return`；`external-carrier-tracking`；`customs-case-established`；`declaration-submission-formed`；`external-result-regulatory-receipt` `external-result-business-acceptance` `external-result-process-decision` `external-result-assessed-duty` `external-result-disposition-decision` `external-result-release-full` `external-result-release-partial` `external-result-release-conditional`；`final-outcome-adopted` `final-outcome-not-adopted` `final-outcome-revoked`（两个 `-revoked` 取代被撤销或失效的那一版，妥投与终局随之退出投影）；`initial-route-formed` `initial-route-no-current-route`。词一经租户映射引用就是租户可见的配置键。

## 各编排的结果

每个编排除下表外都还有 `EXISTING_RESULT`（重放答原结果）、`UNDECIDED`（依赖读不动，带原因码，等重投）和 `NOT_ACCEPTED`（输入立不住）。三者不得互相替代。规则册没登记时如实停在 `…_NOT_CONFIGURED` 一类的格上，不套默认。

| 编排 | 业务结果 |
|---|---|
| 派生投影 | `PROJECTION_DERIVED` `SOURCE_CONFLICT` |
| 冲突与出发门禁信号 | `SIGNAL_RAISED` `SIGNAL_RULE_NOT_CONFIGURED` `SIGNAL_DEFERRED` `CASE_NUMBERING_RULE_COLLISION` |
| 信号命中；人把信号立成案件、并进案件 | `EPISODE_OPENED` `HIT_RECORDED` `EPISODE_REOPENED` `CASE_NUMBERING_RULE_COLLISION`；`CASE_ESTABLISHED` `SIGNAL_ATTACHED` `SIGNAL_ALREADY_ON_CASE` `SIGNAL_NOT_FOUND` `CASE_NOT_FOUND` `CASE_ALREADY_CLOSED` `CASE_OF_ANOTHER_CUSTOMER` `CASE_NUMBERING_RULE_COLLISION` |
| 形成 ETA 与缺口 | `ETA_FORMED` `ETA_REFRESHED` `GAP_FORMED` `GAP_WINDOW_NOT_ELAPSED` |
| ETA 可见性判断 | `JUDGED` `REJUDGED` `NO_CANDIDATE_ETA` `OUTSIDE_RULE_TARGET` |
| 派生客户视图 | `PUBLISHED` |
| 客户查询（按包裹） | `CURRENT_VIEW` `NO_VISIBLE_RESULT` `VIEW_NOT_FOUND` |
| 客户查询（按委托单据号） | `PARCELS_LISTED` `AWAITING_ACCEPTANCE` `CLOSED_WITHOUT_SERVICE` `SHIPMENT_NOT_FOUND` |
| 运营追踪查阅 | `PROJECTIONS_LISTED` `CURRENT_PROJECTION` `PROJECTION_VERSION` `PROJECTION_NOT_FORMED` `VERSION_NOT_FOUND` |
| 处置请求 | `SENT` `SUPERSEDED` `JUDGMENT_RECORDED` `ACCEPTANCE_WINDOW_EXPIRED` `CANCELLATION_RECORDED` |
| 披露决定与通知 | `DECIDED` `AUTHORIZED` `NOT_AWAITING_AUTHORIZATION` `DISCLOSURE_CONDITION_NO_LONGER_MET`；`SUBMITTED` `SUBMISSION_FAILED` `EXISTING_RESULT` |
| 索赔 | `CLAIM_RECEIVED` `CLAIM_EXISTING_RESULT` `CLAIM_SCREENED` `CLAIM_AWAITING_SUPPLEMENT` `SCREEN_ALREADY_RECORDED` `RULING_RECORDED` `RULING_NOT_APPLICABLE` `SUPPLEMENT_EXTENDED` `CLAIM_CONCLUDED` `CONCLUSION_ALREADY_RECORDED` `CLAIM_REVIEWED` `CONCLUSION_UPHELD` `REVIEW_WINDOW_CLOSED` `CLAIM_WITHDRAWN` `CLAIM_ALREADY_WITHDRAWN` `CLAIM_CONCURRENTLY_CHANGED` `NUMBERING_RULE_COLLISION` |
| 追偿；证据 | `RECOVERY_RECORDED` `RECOVERY_ALREADY_OPEN` `RECOVERY_NOT_FOUND` `RECOVERY_CHANGED`；`EVIDENCE_SUBMITTED` `EVIDENCE_EXISTING_RESULT` `EVIDENCE_APPRAISED` `DISCLOSURE_PREPARED` |
| 目录登记 | `REGISTERED` `REFUSED`（`SCOPE_MISSING` `VERSION_MISSING` `APPROVAL_MISSING` `EFFECTIVE_RANGE_MISSING` `EFFECTIVE_RANGE_REVERSED` `ENTRIES_MISSING` `ENTRY_INCOMPLETE` `ENTRY_DUPLICATED` `VERSION_NOT_OVERWRITABLE` `VERSION_OVERLAPS_EXISTING` `REPLACED_VERSION_STALE`） |
| 索赔材料收讫；租户目录 | `REGISTERED` `ALREADY_REGISTERED` `REVOKED` `ALREADY_REVOKED` `REFUSED`；`TERM_REGISTERED` `TERM_RENAMED` `TERM_ALREADY_REGISTERED` `TERM_NAME_TAKEN` `TERM_NOT_FOUND` |

## 规则

**投影**

- 投影只消费源上下文已接受的事实；字段里只有引用与归类，不存第二套源事实，任何人不能直接编辑。
- 里程碑映射按源上下文与事实类型版本化登记，照哪一版归看动态发生的那一刻；归不进的保持未归类。
- 投影版本只增不改写；重新派生形成新版本并指回前版，原版本可按版本读回。
- 替代关系只在同一源上下文、同一事实引用的版本之间成立，前身只取源上下文给出的指名。「已被替代」是派生问答，不另存标记；被替代的事实留档，不参与派生。
- 冲突裁决不用来源排名，也不用最后消息覆盖；裁不出时保留各方并形成异常信号。
- 源上下文已判为同层冲突的那一份、没有可投追踪对象的事实，入账不派生。
- 移动事实的在控对象是集运单元时，投到事实发生那一刻的成员包裹上，逐层展开，同一件只投一次；单元本身不形成投影。交接、对象级场外揽收、有效交付与外部承运轨迹的对象是单元时，不投到成员上。
- 移动事实早于对象进段的，由后来让对象进段的控制事实补派生；成员日后才识别成功的，由节点收寄补派生。

**ETA 与缺口（部分无生产入口，见末节）**

- 每版 ETA 带预测对象、目标里程碑、预测时点、输入、模型版本、时间范围和可信度；信息不足就不形成。观察窗口届满才形成可见性缺口。
- 一条预测线由包裹、目标里程碑和来源确定；新版本只接替本线前一版。同一输入再到是重复到达，答原版本。
- 可见性判断只有三格。规则缺失或冲突落待判断，不按默认判可见；质量不达门槛落不可见。
- 一个账户在一件包裹上只有一条判断线，只认客户服务规则指名的那个目标里程碑。
- 两路来源都有当前版时，按运营企业派生在前、承运商提供在后，取第一个达门槛的；都不达标取排在最前的那一版。候选的来源或版本变了才形成新判断并指回原判断。

**信号、分诊与案件**

- 信号与案件是两个对象，都不产生业务限制，也不认定责任。同一发作期内重复命中只更新判断历史；结束后再命中开关联的新发作期并重新分诊。发作期由人结束：结束是一种单独授予的运营决定，指名包裹、信号类型与哪一期，必带解除依据；结束时刻取服务端落决定的那一刻，结束人记在发作期上。已结束的再结束不改先落的依据与结束人。结束只动发作期自己，不关闭关联的案件，不改分诊结论。信号也可由人登记：手工登记异常是又一种单独授予的运营决定，指名包裹、信号类型、可信度与所凭原件，必带经过；只收本上下文有追踪投影的包裹，规则版本记 `OPERATOR_RECORD`，因果条件取所凭原件，事实依据记原件、登记人与经过，之后与自动形成的信号走同一个分诊。同一份原件再登只记一次命中。
- 分诊按租户登记的版本化规则，取分诊那一刻在用的一版；规则没登记时不建案，登了而没写到这种信号、这种可信度的进人工复核。一条信号至多归到一件案件，来路有三种：规则当场立的，人立的，人并进已有案件的。人立案凭「接单」那种授予、并进案件凭「归并」那种，都指名包裹、信号类型与哪一期，必带缘故，定的人与时刻记在归案上；立的时候说好自己接着办的，立案时刻就是首次响应时刻，否则待响应等那个组接。规则判不立案的、已经结束的那一期也可以由人立案；可以并进同一个货主客户账户别的包裹的案件，别家的、认不出是哪家的不收（案件与证据按根包裹的账户给人看），几家的货是同一回事的各立一件再归并；已关闭的案件不再收。归好了不改。
- 案件主状态只有待响应、处理中、已关闭三格。接单、关闭、归并是三种分开授予的运营决定，时刻取服务端落决定的那一刻，接单人与关闭人记在案件上。接单只形成一次首次响应时间；待响应可不经接单直接关闭，关闭必带结论。重复案件只能并进一份仍在处置的主案件，以「已归并」关闭并指向它，两边的单据号都不动。两个人同时处置同一份案件，后落的不盖掉先落的；归并先把两份案件一起锁住再读，对向的两笔归并不会把两份都关掉。
- 建案时在同一事务内取单据号；归并不改两边的号。租户没登记单据编号时区时照常建案，记无号原因。撞号到跳号上限时这一次建案不落，记进重驱队列，按时原样再交分诊。

**处置请求（无生产入口，见末节）**

- 请求固定目标上下文、动作、范围、原因、证据和时限，只能挂在活案件下。
- 发送、源上下文判断、取消答复分别记录；判断不证明动作已执行。
- 受理有效期届满后不再接受判断；替代形成新请求并指回旧请求，不撤销已发生的事实。

**客户视图与查询**

- 客户视图只基于当前有效投影、披露策略、ETA 可见性判断与客户服务终局形成，按货主客户账户隔离。
- ETA 一维以披露策略为上限：策略不准的不展示；准许时，判断可见才展示，不可见不展示，待判断或没有判断答待确认。某一维收住时只收那一维，不虚构内容。
- 视图换版标明替代关系，原版本保留；投影换版而各维内容不变时不出新版本。
- 客户归属确立晚于源事实时，在确立那一刻按当前投影形成视图，不等下一份源事实。
- 查询同时核对请求方身份、货主客户账户与目标对象；标识只用于定位，不证明权限。
- 包裹唯一归属请求方账户而视图未形成时答 `NO_VISIBLE_RESULT`；其余没有视图的情形对外同一答复 `VIEW_NOT_FOUND`。
- 按委托单据号查询时，已接受的委托才逐件列出当前有效包裹；号不存在与属他人账户对外同一答复。
- 运营查阅按操作者的客户可见范围收窄（怎么认在 `access-identity`），别家的投影同没形成过一样答；看得见的，「投影未形成」如实作答；查阅不构成客户披露。

**披露与通知**

- 披露决定按客户分别形成；案件存在不自动披露，条件不成立与授权不足分别答暂不披露和待授权。发起披露判断与确认发布是两种分开授予的运营决定：发起的人只指名包裹、信号类型与哪一期发作期（同一包裹同一类信号可因不同原因同时有几期，决定钉在指名的那一期上），结论由判断那一刻在用的一版披露规则给，客户由已接受的委托反查。同一条信号对同一个客户只有一份按规则形成的决定；待授权的决定由授权角色确认后另形成一份披露决定，原决定不改，每份待授权只被确认一次。确认时重取此刻的规则：内容取规则的快照，规则已改成不披露则不放行。发起人与确认人记在决定上。
- 通知保存内容快照、披露依据、时限与渠道；各节点分别记录，前一步不推出后一步；义务由哪个节点满足，按策略指名的节点判断。通知由操作员对一份已成立的披露决定发起，是与披露授权分开授予的运营决定，首发与失败后重发同一个口。随产品的渠道连接器只有一种：把通知以 JSON 推到租户登记的客户系统端点（只收 https，回环地址上的 http 给本机合成对端用），幂等键取披露身份，正文只带内容快照的引用；凭据只登变量名且必带 `IDP_PARCEL_NOTIFY_` 前缀。通知记录先于推送提交：推送那一步怎么断，记录都在、通知标识不变。通知策略跟着披露规则的版本走：按那一版的版本号登，一版只登一次，披露规则换了版要跟着再登一条，时限从决定形成那一刻算。通知策略、渠道端点或凭据变量未配置时答未决并说原因，什么也不记；发过而没成才记失败。同一份披露上的发送一次只走一笔，重发钉在通知生成时的渠道上。没有对接客户系统时走手工标记口（`/customer-exception-notification-manual-records`，同一种决定、同一只编排）：操作员在线下通知客户后记一笔，系统不推送、不要求登记渠道端点，必带通知方式与所凭原件，另记一条留痕；推送失败过的通知也可改记为已人工通知。

**证据、索赔与追偿**

- 证据的登记、评价、披露版本准备是三种分开授予的运营决定。本产品只记内容指纹，不存材料本体。登记只表示收到，收到时刻取服务端登记的那一刻，同一提供方的同一份材料是同一项。评价只能是采信或不采信、依据必备、只落一次，已评价的不改写。披露版本锚住原件指纹，脱敏指纹不得与原件相同，必带披露范围。登记人、评价人与评价时刻记在证据项上。登记时可以说明它是哪件案件的：引用记在案件那一侧，同一份材料可以被几件案件引用，已在册的再指名另一件只加这条引用。
- 索赔逐项受理，同一批次、同一项重放答原结果；内容不同的重放不接受。受理、资格审核、责任结论是三个判断。来路有两条：客户经接口提交，或客服凭客户原件代登记——客户由包裹反查，合同须是这个客户的，提出时刻填客户提出的那一刻，期限按它算、不按登记的时刻算；代登记的共用批次 `ON-BEHALF`，往下走同一条审核，不跳过任何一关。代登记与代撤回、审核与材料收讫、裁定与延期、责任结论、复核各是一种分开授予的运营决定，经办人取登录身份。每一步记一笔办理记录（谁、何时、凭什么），只增不改。
- 资格审核核五件事：谁提的、合同保不保、是否按期、有没有重复、材料齐不齐。系统算得出的由系统算，人不能改写；算不出的停在未决，由有权的人写理由裁定（按期与否、重复与否、材料够不够、申请人有没有权代提），裁定后当场重核一遍。可索赔范围一份合同一份、代提名单一个客户一份，登上就算；要改就登新的一版并指名换下哪一版，指名的不是现行那一版答 `REPLACED_VERSION_STALE`，换下的留着查。名单登了而申请人不在上面的不受理；有一件不通过的定为不予受理，之后不再改。裁定「不是重复」只管当时看到的那几项，后来又多出同类索赔的重新要人判断。读口把此刻核会得到什么先算给人看，与落库是同一段代码。
- 首次索赔期限与最低材料按目标包裹所属委托接受时固定的规则版本取；取不到就停在未登记。截止日由本上下文照规则算：有点名这种索赔类型的期限行用那一行，没有才用管全部类型的；起算时刻取那件事的事实（签收取最晚一份有效交付，我方收到取最早一份收寄，接单取委托的接受时刻）；起算当天不算，按规则的时区数满天数，到最后一天结束为止，正好在那一刻提交算按期。起算的事没有记录时答未决，既不当没超期放过，也不当超期拒；规则里是系统不认识的词同样答未决。算出的截止连同规则版本、起算与截止时刻记进审核依据。
- 资料不足进入限期补充，固定缺少的材料与截止时间，截止按资料补充期限从第一次要求补充起算，再次审核不往后推，规则没登或算不出时由审核方给；延期形成新期限版本，原期限保留。要的材料收齐就回到待核资格，不论期限过没过。期限届满不自动了结：有权的人在延长期限、按现有材料继续、不予受理三样里定一样，并写理由。
- 复核截止按结论复核期限从作出结论起算，规则没登或算不出时才用审核方给的那一个；复核在期限内形成新结论版本，原结论保留；过期答 `REVIEW_WINDOW_CLOSED`，原结论不变。复核后维持原结论的只记下这次复核，不出新版本。每换出一版结论交结算一次，按（批次、项、结论版本）认领；赔多少在那边核定，本上下文只收「赔付已核定」，记下对哪一版结论、合计多少。责任成立而这一版结论还没核定过的，以及先前赔过、复核后改为不成立还没撤掉的，停在待核定赔付。照哪一版规则算的截止记在办理记录上。已有责任结论的索赔撤不回，客户有异议走复核。
- 索赔类型与材料由随产品发布的几种加上租户自己登记的组成。租户只起名字，代码由系统生成，规则、可索赔范围与收讫引用的都是代码；同一类里不重名，可以改名，没有删除。
- 追偿事项按责任相对方分别建立，每一项指明责任依据，不等客户索赔、责任结论或赔付；索赔撤回、案件关闭也不动它，只记下它从哪一项来。向供应商追的，相对方取为这件包裹服务过的各家（收费发生项记着是谁、凭哪一版协议、归我方哪个法人），责任依据就是那一版；向保险方、实际承运商等别的责任方追的，法人与依据由人填。同一件包裹、同一种损失向同一个相对方还在追时不再立第二项，结束之后可以另立。预先通知与正式提出索赔是两种动作，各有自己的期限。期限照那一版协议里管这种损失的那一行算，起算当天不算；从签收起算而还没签收的，签收后再补；协议没写的由人填并写出处。延期要有对方的确认才成立，形成新的期限版本，原期限留着。期限过了只如实标出没赶上，不由系统认定追不了，也不拦后面的动作。每一次发出记怎么发的、提了什么，送到、对方确认收到、没送到各记一笔，没成的再发是新的一次。对方的答复必带来函编号；认可的要先核定过应追偿金额，部分认可的数由人照来函填；后一次定论盖过前一次，先前的留着；已经收到的钱之下不能改少。对方认可而没付清的不能结束。应追偿多少、认可算多少、收到多少归 `settlement-accounting`，本上下文只收回来的数，据它推出走到哪一步。办理与结束是两种分开授予的运营决定，办的人带着页面上看到的那一版来，对不上答 `RECOVERY_CHANGED`。

## 生命周期

- **投影**：源事实入账 → 派生新版本（或入账不派生）→ 后续事实、更正、补派生再出新版本。
- **ETA 可见性判断与客户视图**：ETA 新版本 → 判断或改判；投影派生、归属确立或判断换版 → 发布新视图版本，或沿用现版本。
- **发作期**：开启 → 重复命中 → 结束 → 再命中时开关联的新发作期。
- **案件**：待响应 → 处理中 → 已关闭（含已归并）。
- **处置请求**：已发送 → 源上下文判断（或受理有效期届满）→ 取消答复或被替代。
- **追偿事项**：待定金额 → 待提出 → 等对方答复 ↔ 要补材料 → 待收款 → 已收齐；拒赔的可以再提；不再追的由人结束，是终局。**索赔项**：已收到 → 资格审核（合格、不合格、限期补充；补充逾期再由人定去留）→ 责任结论 → 待核定赔付（责任成立的）→ 已有结论；期限内可复核；结论前可撤回。
- **通知**：从生成起逐节点记录，到客户确认为止。

## 入口

在线口（`cmd/parcel-api`，路径在 `adapters/http`）：

| 做什么 | 路径 |
|---|---|
| 客户查追踪 | `/v1/customer-tracking-view` `/v1/customer-shipment-tracking` |
| 客户提交索赔；代登记与代撤回；审核与材料收讫；裁定与延期；责任结论与复核 | `/v1/claims`；`/claim-manual-entries` `/claim-withdrawals`；`/claim-eligibility-screens` `/claim-material-receipt-registrations` `/claim-material-receipt-revocations`；`/claim-eligibility-rulings` `/claim-supplement-extensions`；`/claim-liability-conclusions` `/claim-liability-reviews` |
| 把信号立成案件、并进案件；案件决定、结束信号发作期、手工登记异常 | `/exception-case-establishments` `/exception-signal-attachments`；`/exception-case-take-ups` `/exception-case-closures` `/exception-case-merges` `/exception-signal-episode-ends` `/exception-signal-manual-entries` |
| 追偿：立项、期限、动作、答复；结束 | `/recovery-openings` `/recovery-deadlines` `/recovery-actions` `/recovery-responses`；`/recovery-closures` |
| 证据决定；披露与通知 | `/evidence-submissions` `/evidence-appraisals` `/evidence-disclosure-preparations`；`/customer-disclosure-decisions` `/customer-disclosure-authorizations` `/customer-exception-notifications` |
| 运营只读 | `/tracking-projections`（每件带旅程在哪一格与最近一次有动静的时刻，可按两样筛与排） `/eta-prediction-records` `/exception-triage-records` `/exception-case-records` `/exception-case-evidence` `/claims-recovery-records`（索赔按走到哪步、资格与责任结论、类型、客户、包裹筛，追偿按走到哪步、向谁追、损失类型、包裹筛，追偿可照最晚要提的日子排） `/recovery-matter` `/recovery-options` `/claim-handling` `/claim-entry-options` `/claim-terms` `/visibility-catalogues` |
| 目录登记 | `/visibility-catalogue-<种类>-registrations`，种类为 `milestone-mapping` `triage-rule` `notification-policy` `claim-eligibility` `claim-authorization` `disclosure-policy` `exception-disclosure-rule` `conflict-signal-rule` `departure-gate-signal-rule`；租户的索赔类型与材料 `/claim-term-registrations` |

事件消费（`cmd/parcel-dispatch`）：节点收寄，场外揽收，运输交接，移动事实，有效交付与它的撤销，异常旅程，外部承运轨迹，出发门禁补问，关务案件建立，申报提交，关务外部结果，初始路由，接受决定，终局与它的失效，赔付已核定，应追偿金额已核定与已收到多少，以及本上下文自己的投影派生与 ETA 预测两种事件。撞号重驱也在这个进程里。

离线口：`cmd/parcel-ve-register`，在数据库网络内手跑。上面的九种目录与索赔材料收讫及其撤销各有同名子命令，收同一份批文（在线口不收 `tenantId`）；只有这一路的是通知渠道的推送端点（`notification-channel`）。

## 旧文档写了、代码里还没有的

**有机制、生产装配没有调用方**（只被测试调用）：

- **形成 ETA 与可见性缺口**：ETA 的形成有了一个生产入口——手工录入口 `/eta-prediction-manual-entries`，操作员把承运商告知的或运营自己估的预计到达录进来（两种各成一条线，输入版本按内容派生、带 `ETAMANUAL/` 前缀，必带原件，每版另记留痕）；录进来的预测照样要经 ETA 可见性判断才对客展示，判断规则没登记时客户视图仍答待确认。预测来源的自动对接没有；可见性缺口的形成（`FormVisibilityGap`）仍没有装配。
- **处置请求**（`SendDispositionRequestHandler`）：没有装配。披露决定与客户异常通知已接上，但都只由操作员逐条发起：信号命中时不自动判，披露成立后不自动发；信号册与案件册的读口答得出每条信号对客户走到哪一步。通知只记到已提交渠道，渠道受理、送达、客户确认三个节点没有回执入口；通知决定的下游交接没有订阅者，未入队。
- **自动结束发作期**：发作期的结束只有人工这一个入口，没有按恢复事实自动结束的编排。案件关闭前「未完成的处置请求都已移交或完成取消核对」此刻没有可核的对象，因为处置请求没有生产入口。
- **生产里信号自动形成的来源只有两处**：替代链分叉裁不出，以及出发门禁阻断；派送失败、海关扣货、客户投诉这类靠手工登记。旧文档说的关务异常信号、ETA 与缺口信号没有接到信号编排上。

**代码里找不到机制**：
- **替代链分叉一律待确认**：目标规则是分叉不裁决——前身与各后继留在投影里标明分叉、不参与派生，那一条事实流保持信息待确认并立信号。代码现在的做法不同：`judgeForks` 用 `ResolveByBusinessTime` 给分叉排序，只有同刻的才立信号，各后继照常归类。已裁定代码暂不改：今天接进来的生产源造不出分叉。**接入任何可能造出分叉的来源之前，先把代码改成目标规则。**
- **追踪摘要与并行维度**：投影只有条目列表，搜 `Summary`、追踪摘要无类型。
- **严重度、处置优先级、异常响应策略、责任团队转交、响应周期**：搜 `Severity` `Priority` 响应策略，只有读口注释说明「存储上没有登记格」。
- **案件重开、拆出、影响范围版本**：`ExceptionCase` 没有重开方法，范围只是建案时的一个引用。
- **原因结论与分方向的责任结论**：搜根本原因、促成因素无结果；责任结论只有索赔项上的四格。
- **处置请求的实际执行结果**：请求上没有执行结果一格。**追偿的失权复核与对外递交**：期限过了没有单独的复核一步；通知、索赔与答复由人照往来原件记，没有向对方系统递交或接收答复的连接器。
- **客户归属转手或失效时的终止版本**：搜 `terminat`、终止版本、不再可见，非测试代码无结果。来源系统整体中断的来源级信号、规则存量重评也无对应类型。
- **`warehouse-outbound-confirmed` 事实类型**：仓配开关打开时，本产品网络已指名包裹的出库确认会进来。源上下文是 `WAREHOUSE_FULFILLMENT`。里程碑映射没登记就保持未归类，不编默认。
