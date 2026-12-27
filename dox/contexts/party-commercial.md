# 参与方与商业（`party-commercial`）

代码在 `internal/partycommercial`。签署证据那一句对照 `7f45dd2ef`；报价发出那一句对照 `0be72767a`；报价答复那一句对照 `f75a94597`；发布要不要以接受为前提那一句对照 `74ea37851`；生效三格那一句对照 `257dee853`；其余对照 main `99fc0037d`（2026-11-12）。

**这份文件核到什么程度**：取值表、解析结果、发布与登记结果、入口四节是从代码里读出来的。「规则」与「生命周期」两节的句子是从旧 `docs/domain/party-commercial/CONTEXT.md` 提炼的，每条只用 grep 确认了代码里有对应的机制（类型、函数、错误或结果码），没有逐条跑测试验证行为；旧文档写了而代码里没有的，单列在最后一节。

## 管什么，不管什么

管：参与方身份（业务参与方、责任法人、货主客户账户）及其资料，参与方关系，注册号类型目录，启用范围登记册；服务产品、客户合同、供应商商业协议、接单规则包、各类政策与规则的商业版本及其发布、收尾；渠道产品，产品—渠道映射，渠道账号使用授权；商业依据解析与商业授权裁定；报价的发出记录。

不管：

- 可执行价卡、评价与金额——`parcel-pricing`。本上下文有商业价格政策、定价方案绑定，以及报价的发出记录；发出记录不拥有价格内容。
- 客户委托、接受或拒绝决定、面单交易、具体渠道选择、关闭与重开的具体决定——`parcel-shipment`。它保存所引用的商业快照，不能改商业版本。
- 实际运输委托、履约事实、收费发生项的登记——`transport-fulfillment`。
- 费用、余额、冻结、对账、核销、结算账户——`settlement-accounting`。
- 追踪、异常案件、通知、索赔结论——`visibility-exception`。
- 关务判断与监管结果——`customs-compliance`。
- 法定发票开立与真实收付——财务、税务与银行系统。
- 渠道账号凭据与接入的技术实现。凭据不等于业务授权。

## 词

| 词 | 意思 |
|---|---|
| 运营集团租户 | 最高的配置与数据隔离边界。不是责任法人、客户账户或登录组织 |
| 责任法人 | 租户内对合同、服务、结算承担责任的法人。身份上带注册国家 / 地区与终身注册号 |
| 法人资料、参与方资料 | 责任法人或业务参与方在一个生效区间内开票、签约、通知所用的资料。按生效时点成修订。法人资料可登记常用名与英文名称，供识别与检索，法定名称与开票抬头各自独立。参与方资料可登记常用名、单位标志与其他语言名称，不登法定代表人。资料上的监管登记号不点名就按主体的注册国家 / 地区判，点名了发号国家 / 地区的按那一国的注册号类型目录判；公司自己的电话、邮箱与网址也在资料上，与具名联系人分开。地址可单列城市、省州与邮编；监管登记号可标有效期，到期只提醒、不拦登记；收款账户可带清算行号与中间行，一个币种至多一个默认账户。法人资料另有公司概况（法律形式、成立日期、注册资本、上级公司）与公司标志：注册资本的币种须启用着，上级公司须是在册、未停用的另一个责任法人，顺着上级往上不能绕回自己。参与方资料另登服务类型：我们向这家单位买的是哪一类服务，可多选，词取产品内置词表（`domain.PartyServiceCategoryWords`）；只登它单独卖给我们的，一家负责到底的只登全程服务。它是供应商目录上的分类，名录按它筛；不是参与方角色，也不决定某一段由谁承运——那由 `transport-fulfillment` 按实际履约段判 |
| 业务参与方 | 参与商业或履约关系的企业、组织或个人。身份稳定，角色随关系变。客户、供应商和普通单位共用往来单位的编码空间及手填策略，建档时按角色选前缀，角色变更不换码。责任法人、货主客户账户、服务产品与渠道产品各自取号，见[编号规则](../decisions.md#编号规则) |
| 货主客户账户 | 面向一个货主客户的业务隔离与商业关系边界。不是法人，不是登录用户 |
| 参与方关系 | 两个参与方在角色、范围、依据和有效期间内成立的时态关系。授权交付关系是其中一种：交付方可以替某个客户账户向节点送站 |
| 商业版本 | 一次受控发布形成的不可覆盖业务定义，带对象类别、适用范围、有效区间、来源与批准依据 |
| 待批准发布 | 操作者面录入的一版商业版本在发布前的载体。不是商业版本，任何解析读不到它 |
| 商业选择锚点 | 选出规则包之前用来解析的业务时点，由独立的版本化选择政策产生 |
| 商业依据解析 | 按租户、客户账户、责任法人候选、范围和锚点，答唯一适用的版本集合或明确的非成功结果。成功时带当前修订标识（`AuthorityViewRevision`）。接单时按哪个法人、哪个范围、要哪几类依据去问，登在客户账户的接单依据上（代码里叫解析键） |
| 服务产品 | 运营企业对货主销售的服务。形态有网络服务产品与面单渠道服务 |
| 渠道产品、产品—渠道映射 | 渠道产品是运营企业在一个渠道服务方那里买的一项服务：服务方卖它、开面单、开账单，经渠道商买的就是渠道商；可另记标称承运商，只供查看与筛选。映射是服务产品版本与渠道产品之间带有效期的候选关系，不代表已经选了哪一个 |
| 客户合同版本 | 责任法人与货主客户账户在一个适用期内接受的商务与服务条件 |
| 合同委派 | 合同版本声明：委派方把某一授权动作的实际决定权委派给持某一商业权限等级的运营角色 |
| 客户服务规则版本 | 追踪披露、异常响应、通知义务、索赔期限、最低材料、赔付等可复用的服务规则 |
| 供应商商业协议版本 | 责任法人与供应商接受的采购条件，约定一张或几张采购价卡。不是一次运输委托，不是账单 |
| 商业价格政策版本 | 销售、采购或内部方向的价格政策，旧简称「价格规则版本」，代码里是 `PRICE_RULE`。正文里的定价方案绑定说它授权哪份定价方案版本 |
| 结算政策 | 结算币种、预付或账期、付款条件等版本化约定。不拥有余额与对账单 |
| 接单规则包 | 一份新委托要采用哪些规则、何时人工复核、谁能主动拒绝、各判断时点怎么取的版本化依据 |
| 资料修订允许声明 | 规则包版本对「接受后客户原始资料能不能改」的声明：是否封闭，加若干格允许或不允许 |
| 面单服务终局规则 | 规则包版本对面单渠道服务终局边界的声明，可带一条面单有效期 |
| 接受前财务控制策略 | 接单前要执行哪些财务控制、按什么顺序、失败去哪。不拥有估价、冻结与信用结果 |
| 渠道账号使用授权 | 账号持有人允许运营企业在明确范围与期限内使用该账号 |
| 启用范围登记册 | 某租户启用或停用哪些国家 / 地区与币种。码取自产品内置目录 |

## 取值表（代码里的封闭集）

| 轴 | 取值 |
|---|---|
| 商业对象类别 | `SERVICE_PRODUCT` `CUSTOMER_CONTRACT` `SUPPLIER_AGREEMENT` `ACCEPTANCE_RULE_PACKAGE` `PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY` `PRICE_RULE` `SETTLEMENT_POLICY` `CREDIT_POLICY` `AUTHORIZATION_RULE` `CUSTOMER_SERVICE_RULE` |
| 商业版本状态 | `DRAFT` `PUBLISHED` `EFFECTIVE` `EXPIRED` `RETIRED` `SUPERSEDED` |
| 待批准发布状态 | `PENDING_APPROVAL` `APPROVED` `PUBLISHED` |
| 服务产品形态 | `NETWORK_SERVICE` `LABEL_CHANNEL_SERVICE` |
| 参与方身份状态 | `REGISTERED` `EFFECTIVE` `DEACTIVATED` |
| 参与方角色 | `CUSTOMER` `SUPPLIER` `CARRIER_AGENT` `RESELLER` `ACCOUNT_HOLDER` `AUTHORIZED_DELIVERING_PARTY` |
| 参与方类别（读出，不是字段） | 各角色，另加 `OUR_COMPANY` `NO_ROLE` |
| 关系状态 | `CANDIDATE` `EFFECTIVE` `EXPIRED` `REVOKED` `SUPERSEDED` |
| 注册号层 | `IDENTITY` `PROFILE` |
| 启用范围种类 / 状态 | `COUNTRY` `CURRENCY` / `ENABLED` `DISABLED` |
| 解析目的 | `ACCEPTANCE_CONTROL` `PRICING` |
| 价格方向 | `BUY` `SELL` `INTERNAL` |
| 绑定换算 | `NONE` `FROZEN_BUY_EVALUATION` |
| 税务处置 | `TAX_INCLUSIVE` `TAX_EXCLUSIVE` `TAX_NOT_APPLICABLE` |
| 结算方式 | `PREPAID` `TERMS` |
| 信用比例基数 | `POSTED_BALANCE` `PRIOR_PERIOD_CONFIRMED_CHARGES` |
| 接受前控制种类 | `PREPAID_FREEZE` `CREDIT_CHECK` |
| 控制失败处置 / 共同通过条件 | `REJECT` `AUTHORIZED_DISPOSITION` / `ALL_CONTROLS_PASS` |
| 授权动作 | `MANUAL_REVIEW` `ACTIVE_REJECTION` `AUTHORIZED_DISPOSITION` `SOURCE_DATA_AMENDMENT` `CONTROLLED_CLOSURE` `REOPENING` `WAREHOUSE_FULFILLMENT_AGENCY` |
| 资料修订阶段 | `ACCEPTED_NOT_YET_RECEIVED` `RECEIVED_OR_MEASURED` `LABELLED_OR_BAGGED` `CUSTOMS_DATA_FORMING_NOT_SUBMITTED` `CUSTOMS_SUBMITTED` `CASE_CLOSED_OR_SERVICE_COMPLETED` |
| 修订意图 / 允许性 | `SUPPLEMENT` `CORRECTION` `EXPLICIT_CLEAR` / `NOT_DECLARED` `ALLOWED` `DISALLOWED` |
| 可声明终局的责任结果 | `EFFECTIVE_DELIVERY` `RETURN_COMPLETED` `SERVICE_TERMINATED` `REGULATORY_DISPOSITION` `LABEL_SERVICE_COMPLETED` `LABEL_SERVICE_FAILED` `PARCEL_LOST` |
| 收费原因 / 数量形 | `BOOKING` `CANCELLATION` `FAILED_ATTEMPT` `ACTUAL_FULFILLMENT` / `PER_SEGMENT` `PER_PIECE` `PER_ATTEMPT` `PER_BOOKING` |
| 渠道账号授权状态 | `PUBLISHED` `REVOKED`；到期由有效期现算，不存 |

## 解析的七种结果

| 结果 | 什么时候 | 之后 |
|---|---|---|
| `UNIQUELY_RESOLVED` 唯一解析 | 每种必需依据恰一个候选 | 交回解析标识、采用版本与当前修订标识 |
| `NO_APPLICABLE_BASIS` 无适用依据 | 权威读到了，零个候选 | 等发布或登记；不是拒绝 |
| `APPLICABILITY_CONFLICT` 适用冲突 | 多个候选 | 由商业责任方收尾或裁决，系统不挑 |
| `RESOLUTION_PENDING` 解析未决 | 权威没读到，或指名引用、绑定方案确认不了 | 重试同一次调用 |
| `INPUT_NOT_ACCEPTED` 输入未受理 | 身份或标识立不住 | 改输入；在任何查询之前短路 |
| `STALE` 已失效 | 回指的解析与当前视图不再相容 | 回第一阶段重新解析 |
| `BASIS_NOT_RESOLVED` 依据未解析 | 回指的标识不指向调用方可用的解析 | 回第一阶段重新解析；不分「从未签发」与「属于别的客户账户」 |

未成功时的原因码：`CONTRACT_EXCLUDES_SERVICE_PRODUCT`（无适用依据的一种：这个客户此刻有合同，只是写明的可用产品里没有委托要的那个；别的依据同时冲突时也带着它）`SERVICE_PRODUCT_BASIS_REQUIRED`（合同写明了可用产品，接单依据没要服务产品）`ANCHOR_POLICY_NOT_CONFIGURED` `AUTHORITY_UNREADABLE` `CURRENT_RESOLUTION_CHANGED` `NAMED_REFERENCE_NOT_CONFIRMED` `BOUND_PLAN_NOT_CONFIRMED` `BOUND_PLAN_WITHDRAWN`。

其他结果码：

- 受控发布逐项：`PUBLISHED_EFFECTIVE` `PLANNED_EFFECTIVE` `REPLAYED` `CONTENT_CONFLICT` `PENDING` `NOT_ACCEPTED`。
- 各登记口：`REGISTERED` `ALREADY_REGISTERED` `CONTENT_CONFLICT` `NOT_ACCEPTED`，身份册另有 `DEACTIVATED` `NOT_FOUND` `ENDED`，渠道账号另有 `BUSINESS_UNAUTHORIZED`。
- 待批准发布：录入 `DRAFT_SUBMITTED` `DRAFT_REPLAYED` `DRAFT_REVISED` `CONTENT_FIXED`；批准 `DRAFT_APPROVED` `NOT_CONFIGURED` `NEEDS_ANOTHER_APPROVER` `APPROVER_NOT_QUALIFIED` `DRAFT_CHANGED` `DRAFT_NOT_READABLE`；发布 `DRAFT_PUBLISHED` `DRAFT_NOT_APPROVED` `DRAFT_AWAITS_EFFECTIVE_START` `PUBLICATION_NOT_LANDED`。
- 法人资料解析：`RESOLVED` `PROFILE_INCOMPLETE` `LEGAL_ENTITY_NOT_REGISTERED` `LEGAL_ENTITY_NOT_EFFECTIVE` `LEGAL_ENTITY_DEACTIVATED`。

## 规则

**身份与资料**

- 身份登记按修订版本化，不可覆盖。新增往来单位先核对身份资料再取号。可同时登记首版资料和按公司、角色选定的合作关系。默认待确认，登记已确认关系要明确填写批准依据与批准时间。各步独立登记，已成功的步骤在重试时保留。登记与停用都带显式依据；更正与停用都是新修订。参与方、责任法人、客户账户、参与方关系与两本资料册的每一笔都记下登记它的操作者（操作者渠道认证出的那一位，请求里不收自报的），登记人不进内容摘要，换一位操作者重放仍是重放；受控命令登记的行与这一格落地之前的行留空，读成未记录。停用只自其时点起不再支持新的商业决定，不删除身份；停用不连带——单位名下的客户账户与合作关系各自停用或结束，单位停了而账户没停，这个账户照常接单。
- 责任法人必须关联一个业务参与方，货主客户账户必须关联其客户参与方，且同租户。
- 责任法人登记必须带注册国家 / 地区与至少一个终身注册号。号的类型、格式与校验位算法取自注册号类型目录；目录里没有该国家 / 地区的类型就拒登，不套默认格式。校验位算法是产品内置的封闭集，类型登记时点名才核对（格式合而校验位不对的号拒登），不点名只看格式；已采用的参考表旧版不随新版变，改用新版是在那一类上再登一笔修订。
- 终身注册号不作变更。录错按更正登记并带身份更正依据；业务参与方第一次补登不用带。
- 租户内一个终身注册号只指一个在用身份，业务参与方与责任法人一并判；撞上即拒并点名持有方。
- 被责任法人钉着的业务参与方不登注册号，也不登参与方资料；我方公司的这些只登在责任法人一侧。
- 资料按生效时点成不可覆盖的修订，可以登未来生效的。注册地址的国家 / 地区须与身份上的一致。
- 开单时按开立时点解析当时有效的法人资料修订并固定引用。没有有效的开票资料答资料不全，不以默认值补齐。

**关系与授权**

- 普通合作在起点必须至少有一方是本租户生效的公司主体。按起点的公司身份区分直接合作、内部合作。历史外部关系保留查询和终止，不能再批准或续期。代送授权独立按客户账户办理。单位名录的角色、合作统计与关系图只计普通合作，客户账户仍可独立确定客户身份。关系须有双方、角色、范围、依据和有效区间。待确认的没生效过，不能撤销、登记到期或替代，只能更正与确认；有一方停用了的，页面不再催人确认。到期、撤销或替代只影响此后的新决定；约定的结束时间过了、还没登记到期的，状态仍是生效中，但不再计入在用的合作，可以续期或登记到期。授权交付方的适用范围是客户账户加可选的节点，进授权判断；其余角色的适用范围是登记的一句说明，不进任何判断。其余五个角色只是「它是我们的什么」这一句分类，起作用的在别的册上：客户向我们买服务，接单看客户账户；转售商买了再卖给它自己的客户，照客户办；供应商是我们向它买服务，承运商代理是替某家承运商卖运力或开账号的中间方，两者的成本与对账都看供应商协议；渠道账号持有方是承运商账号登在它名下的那一方，能不能用看渠道账号使用授权。
- 候选关系批准前各格都可更正。已生效之后，新一版修订须带批准，且不改持有方、相对方、角色、有效区间起点与授权交付方的适用范围；终点、依据与其余角色的适用范围可随新一版变，续期与按期结束走这条路。要换别的，结束这一段另登一段。已结束的关系不再收新修订，要恢复就登一段新关系。替代只换持有方，并在同一笔里登记接替关系。
- 渠道账号使用授权必须显式、可撤销，持有人没同意就不登；账号连不连得通不在登记时问，归渠道端点与真实调用，也不能顶替持有人同意。
- 人工复核、主动拒绝、授权处置、资料修订、受控关闭、重开、仓配代办是分开的授权动作，各按责任法人、等级、范围和有效期间授予，互不蕴含。仓配代办的等级常量是 `WAREHOUSE_FULFILLMENT_AGENT`，实际决定方是货主客户账户，合同委派不挂它。操作者办的人工复核、主动拒绝、授权处置（付款检查没过时定去向）、受控关闭与重开共用等级常量 `OPERATION_DECISION_HOLDER`，法人与范围取客户账户接单依据此刻在用的那一版，各登各的授予；哪个人能办由接入身份的运营决定授予管，本上下文不存。受控关闭与重开的实际决定方是责任法人名下持有该运营决定的那一类操作者，不是登录操作人。没授予答未配置。
- 运营角色代客户请求资料修订时，实际决定方由合同委派解出；没有委派即无权，登录操作人不能顶替。
- 同一请求同一刻被多条授予允许，或被委派方不同的多条委派命中，答适用冲突。
- 授予随所挂授权规则版本、委派随所挂合同版本的收尾离开新的裁定。某个范围没有现行授权规则，答未配置，不答拒绝。

**商业版本与发布**

- 发布后的正文不可覆盖，变化形成新版本。同键同内容重发返回原结果，同键不同内容是内容冲突，绝不覆盖。
- 内容摘要由本上下文按对象类别算出，只在同一规范化版本内可比。批文自报的摘要与算出的不等，那一项未受理。
- 批准是与录入分立的操作者动作，两者身份都来自操作者信封。未配置有效规则时拒绝批准。在线旧版沿用业务配置管理，新版须有商业发布审批，另按规则核对双人和数据查看。批准时取本租户生效版并留存版本号，规则变动不改已批准结果，发布仍须业务配置管理。
- 批准与发布都绑定调用方看到的那份载体：内容摘要或版本壳摘要变了就答已变更，不批不发。每一类稿都可按同一审批职责和两份摘要退回，须写原因。原编号和版本保留，修改重提后才可再批。供应商协议另有按次追加的操作记录，含提交、退回、批准、发布与提前终止。
- 新版发布不自动收尾旧版，两版重叠也不阻发布；重叠处解析答适用冲突，直到显式收尾。供应商协议可由业务配置管理员按版本和依据即时终止。终止时刻起不再支持新采购或新的版本收尾，整册解析按锚点排除。已登记的收尾可重放，历史委托和账单依据保留。
- 签署证据只挂在客户合同与供应商协议的版本旁，不进正文。没登记要求时发布不设这道门，读口答未配置。登记了这一类要有证据而这一版还没有，发布不入册，载体留在已批准。更正只追加，不改原条。协议资料可引用协议原件、补充协议和报价单，保存文件名、校验值与档案索引。原件留在受限档案库。资料引用不满足独立签署证据要求。
- 收尾两种：后继晚于旧版起点，旧版截止在后继起点；同起点重发，旧版退役。都要指名后继，且后继接得住旧版此后的那一段。收尾不改写既有快照，不改指既有委托。服务产品的名称与形态录在发布稿里，随发布登在那一版上，没录的事后补登，登了不改；产品渠道设置登在版本上，发新版本不带过去；收尾服务产品时后继没登同一种形态、或接手那一刻没有生效的渠道设置，管理台说清截止之后这个产品选不中，提醒不拦，服务端不判这件事。

**解析**

- 每种必需依据必须唯一适用。零个、多个、读不到分别是三种非成功结果，不任选、不默认通过。
- 解析分两阶段：先按独立的商业选择锚点选出客户、法人、产品、合同与规则包；再由选出的规则包为各下游判断声明时点策略。待选规则包不得决定自己的选择时点。
- 委托声明了服务产品身份时，候选按它收窄；没声明而同一范围有多个产品，仍是适用冲突，不补默认产品。

**产品、合同与规则**

- 服务产品、渠道产品、产品—渠道映射、客户合同、供应商协议是不同对象，各自版本化，互不自动修改。
- 渠道产品按修订登记，带名称、服务方与依据，可带标称承运商；服务方与承运商须是在册、没停用的业务参与方。停用是登一笔带结束时间的新修订。产品—渠道映射按修订登记，带依据并指向已发布的服务产品版本。渠道绑定可以显式登记为「未配置」，不提供任何候选。映射与渠道账号使用授权的新修订，所指的每个渠道产品都要在册，且这一笔的起点落在它的有效区间里，否则未受理；已在册的修订重放不经这道门。
- 合同版本必须关联货主客户账户。接单规则包分两层选：绑了这份合同的先用，没有才用不绑合同的本产品默认；绑别家合同的永远不选，同一层多于一份仍是适用冲突。合同可以不指名规则包；指名了，版本壳与正文要一致。合同可以写明可用产品（至少一个，不重复，不核在不在册），没写就是不限产品。接单按委托报的产品选合同，写明了却没有它的那份不进候选，所以同一账户两份合同各管各的产品不算冲突；委托没报产品时，拿解出的产品回头核采用的那份合同；接单依据没要服务产品的，没有产品可核，不放行。带可用产品的正文按规范化版本 `PCC-8` 算摘要。
- 合同按费用范围约定接受前财务控制：要么指名一份策略，要么显式不适用并留依据。接单用的策略是采用的合同为接单依据上那个结算费用范围指名的一份，不在同范围里另挑；指名的不在有效期内、或合同约定了别的费用范围却没写这一个，答没有适用依据，不回落，不读作允许通过。合同一行都没约定时才按范围选。整份合同声明不做、或写明这个费用范围不做的，不去选策略，同范围里有几份都不算冲突；凭什么不做由结算从合同上读。
- 合同版本可以带一份销售价格约定：一份有序的销售价格来源（每项指名一个计价范围，同一范围只出现一次，名字不带首尾空白），或显式不计销售价并留依据；两者恰一。来源的顺序是正文的一部分，换了顺序就是另一份内容。带这一层的合同正文按规范化版本 `PCC-3` 算摘要，不带的仍按 `PCC-1`、逐字节不变。本上下文不核这些范围在计价一侧有没有卡。约定按合同版本点读：没有这一层的版本答没有，不补默认；已固定的解析采用了哪一版合同，读到的就是那一版的约定，合同之后发新版不改它。
- 接受前财务控制策略由控制行组成，每行有种类、范围、判断顺序与失败处置；不是三选一枚举。
- 资料修订允许声明：没登的格，未封闭读作未声明，已封闭读作不允许。本上下文不内置任何一格。
- 交付条件挂在服务产品版本或客户合同版本上；交付方式、谁可以收件与交付证明的候选随产品发布（参考配置），租户也可以写自己的说法。合同层必须指名所收紧的产品版本，方式集合只能是产品层的子集。消费方按委托接受时固定的解析回指读它，不取当下有效的版本。这一票采用的版本没有声明，任务不形成；声明做在新版本上，下一票才读得到。
- 客户服务规则同范围有产品层与合同层时只采纳一版，合同层优先。合同层没写的行继承产品层那一版，底座在接受时一并固定。索赔期限每种一行，首次索赔期限可以再给某一种索赔类型单列一行，单列的先于管全部类型的：丢件没有签收，从签收起算对它永远算不出。新录入的期限，起算事件只收随产品发布的那几种，日历只收带时区的自然日（`NATURAL-DAYS:<IANA 时区>`）；早先发布的手写词照样读得回，但系统算不出截止日。截止日归 `visibility-exception` 算。赔付规则一种索赔类型一行，另可有管全部类型的一行，写按什么赔（`DECLARED_VALUE` 客户申报的货值、`PROVEN_VALUE` 凭据证明的货值、`NO_GOODS_VALUE` 不赔货值）、赔几成、免赔额、每件与每公斤的上限（同一币种）、运费退几成；一行是一整份约定，不逐格继承：先找点名这一类型的（合同层先于产品层），都没有才用管全部类型的。没写就是没登记，不等于不赔。赔多少归 `settlement-accounting` 算。
- 协议的签约主体及对应单位、供应商须登记并生效。供应商须向该主体持有有效供应商或承运代理关系，双方不能是同一单位。预览、录入、批准及新发布核对协议起点和实际适用时点，新采购按发生时点再核。在线发布的协议和版本使用同一范围与区间。供应商协议的收费发生条件每个原因至多一条：运输的四种（实际履约、失败尝试、订舱、取消）由 `transport-fulfillment` 判发生，报关（`CUSTOMS_CLEARANCE`，按件或按报关批次 `PER_DECLARATION` 计）由 `customs-compliance` 判；按报关批次计的数量形只给报关用。「声明不计费」与「没声明」是两回事。协议约定一张采购价卡，可另约定几张，同一方案只约定一次，报关计费只允许一张。尚无价卡的方案可先签约，须另配价卡才能计价。已有方案校验采购方向、范围、有效期、退役和锁定版本；只写方案标识的认该方案任一版（随价卡调价，管理台默认这样写），写成 `方案@版本` 的只认那一版（锁价合同，要人显式选；那一版收尾后这份协议之下选不到卡，所以价卡收尾的预览列出在用协议里锁定着它的那几份，协议列表也标出所锁的那一版已收尾）。另约定了价卡的正文按 `PCC-4` 算摘要，约定了责任条款的按 `PCC-5`，带协议资料的按 `PCC-6`。名称、外部合同号、采购服务、提前提醒天数和附件索引随协议版本纳入审批。续签沿用协议编号，复制另取编号。提醒在协议列表显示，设为零关闭。责任条款说出了事怎么向这家追，可以不写：期限一种损失一行，另可有管全部类型的一行，写从它承运那天（`SERVICE`）还是签收那天（`DELIVERY`）数起、先发书面通知几天内（可不写，不长于索赔那一格）、正式索赔几天内、按哪个时区的自然日、发出（`SENT`）送达（`DELIVERED`）还是对方确认收到（`ACKNOWLEDGED`）算赶上；赔多少与客户服务规则的赔付规则是同一种行。两张表可以只写一张，找法都是先点名这一类型的、再管全部的。条款随版本走，出事那次服务用哪一版就照哪一版：期限归 `visibility-exception` 算，金额归 `settlement-accounting` 算。协议正文与版本各有适用范围和有效区间：发布与在用看版本上的，委托运输能不能用它、算成本按哪个范围找价卡看正文里的。管理台只让填一次、两处写同一份，免得协议显示在用却用不上；受控批文仍可分开写。

**价格、结算、信用**

- 三个价格方向的政策分别表达。政策必须显式绑定方向与定价方案版本；方向与方案不一致时要声明换算，目前只有引用已冻结的采购评价一种。
- 计价目的的解析按绑定判：方案确认不了是解析未决，已退役也是，都不用默认价。
- 结算方式按责任法人、相对方、合同版本、费用范围、币种、有效期间六维唯一解析。同一范围同时命中预付与账期是冲突。相对方指业务参与方，不是货主客户账户。
- 信用政策按责任法人、等级、费用类型成版本；比例额度必须声明基数。
- 启用范围登记册只追加，修订连续，生效时点不早于前一修订；码只能取自产品内置目录，ISO 已撤销的币种不能新启用、能停用。立即生效取服务端登记时刻，也可显式指定生效时刻，两种方式互斥。没登记过的码是未配置，不折成启用或停用。启用范围管住新登记：下列登记里出现的国家 / 地区与币种，登记那一刻必须是本租户启用着的，未配置与已停用同样不收——参与方身份的注册国家 / 地区，法人资料与参与方资料上各地址的国家、监管登记号点名的发号国家、收款账户的币种和注册资本的币种，新登一类注册号类型的国家，结算政策的币种（录入载体与发布各判一次）；别的上下文的登记来问同一道门：`network-routing` 服务区域覆盖的国家，`parcel-pricing` 价卡的币种与金额参考序列的币种，`settlement-accounting` 结算账户、供应商应付账户与越权升级上限的币种，`warehouse-fulfillment` 仓的地址国家与商品申报资料上的原产国、申报币种（头一次登记与换取值时），`collection-remittance` 新开分户账的币种。判的是登记那一刻，不是被登记对象的生效时点。只拦将要落册的新登记与新修订：重放、读回与已在册的行不经它，在册的注册号类型照常收更正与停用。

## 生命周期

- **参与方身份**：已登记 → 已生效 → 已停用。未生效的登记也可以停用，那是撤下，不是删除。
- **法人资料、参与方资料**：修订生效后取代前一修订；所属身份停用后不再收新修订。**单位名录**按租户内的参与方标识关联公司主体。主体维护的单位只展示唯一可确定的公司身份和当前生效资料，多个生效主体并存时分开查看。外部单位取自身资料。检索覆盖名称、编码、注册号和生效资料中的联系人，主要联系人依次取日常联系、商务、其他用途的主要联系人，最后按登记顺序选取。合作关系按确认状态和生效区间分别统计，档案状态、业务角色、服务类型各自独立。
- **参与方关系**：候选 → 已生效 → 已到期、已撤销或已替代。
- **商业版本**：草稿 → 已发布 → 到生效边界即已生效 → 已到期或已退役。被截止只收窄可选区间，不是状态迁移。版本目录上的状态按读取时刻导出：选用区间的终点已过答已到期（被截止的页面上说「已截止」），库里的状态不改。`SUPERSEDED` 一格在集合里，换版目前走截止或同起点退役。
- **待批准发布**：待批准 → 已批准 → 已发布。待批准的可以按同一版本重新录入替换；已批准的内容已固定，要改就换版本号。版本号由系统排、不由人起：沿用这个对象已有的写法往下数（新对象从 v1 起），已发布的各版与已批准的载体占住号，待批准的不占——下一版排到它头上就是替换它；登记册里版本号仍是文本，带着号进来的照收。
- **渠道产品、产品—渠道映射、启用范围、注册号类型**：只增修订，旧修订保留。**渠道账号使用授权**：建立 → 撤销或自然到期；同一笔的下一次登记只能改有效期，换账号、双方、渠道或范围是另一笔授权；撤销后不再续，撤销时间不早于授权发出；同一笔重送答已在册，同一修订号上内容不同答内容冲突。**报价发出**：只增不改，没有状态列；给客户看的线路由发出的人写、可以空着，不从计价范围推导，计价范围的名称不印给客户；再导出不另插一行；系统不替人把文件发给客户，也不记送达。**报价答复**：只增不改，一条发出至多一条。**报价作废**：只增不改，一条发出至多一条，要写原因，不能恢复；只有还没答复的能作废（过期的也能），作废后不能再记答复，两边同时来只留先提交的那一个；作废的发出原样留着，再下载时封面写明已作废；封面的日子按下载的人给的时区写，没给就按协调世界时并标明。作废了的不再算报过价，发布价卡时不为它等接受。报价的状态（待答复、已接受、已拒绝、已作废、已过期、所引价格已撤下、未到有效期）在读的时候派生，不另存，列表与详情同一套判法，列表按它筛选与计数。生效进度三格是所引价格已在册、这一版此刻仍可选中、这位客户此刻适用的合同指名了这个范围；租户规则和这一条接受与这三格分开答。合同还没指名时不在这里发布新合同。

## 入口

在线口（处理器在 `adapters/http`，路径在 `cmd/parcel-api` 里接线）：

| 做什么 | 路径 |
|---|---|
| 身份登记与停用 | `/commercial-business-party-previews`（新建前预检，只核对编码与身份资料，不占号） `/commercial-business-party-registrations` `/commercial-legal-entity-registrations` `/commercial-customer-account-registrations` `/commercial-party-identity-deactivations`；客户账户的接单依据 `/commercial-resolution-key-registrations`（存在 `parcel-shipment`，按版本登：改是在最新一版上登新的一版，说从什么时候提交的委托起用，可以早于现在也可以晚于现在，旧版留着；别人先登过一版的答内容冲突；与 `register-resolution-key` 同一道校验） |
| 资料登记 | `/commercial-business-party-profile-registrations` `/commercial-legal-entity-profile-registrations` |
| 关系登记与结束 | `/commercial-party-relationship-registrations` `/commercial-party-relationship-expirations` `/commercial-party-relationship-revocations` `/commercial-party-relationship-supersessions` |
| 身份与关系读口 | `/commercial-business-parties`（及 `/{partyId}/revisions` `/{partyId}/profile-revisions`） `/commercial-group-legal-entities`（及 `/{legalEntityId}/revisions` `/profile-revisions` `/profile-resolution`） `/commercial-business-party-contacts`（通讯录：外部单位此刻生效资料上的全部联系人，跨单位一次读回，不带开票与收款；没有生效资料的与我方公司的单位不在列） `/commercial-customer-accounts` `/commercial-resolution-keys` `/commercial-acceptance-checks`（照每个账户的接单依据，用接单时同一套解析找一遍此刻的合同与规则，逐种答找到了哪一份、缺、还是同时有两份；要找服务产品的，对范围内在用的产品逐个核。`customerAccountId` 收窄到一个账户，没登接单依据的答空。只读，不留记录，接单仍以提交那一刻的解析为准） `/commercial-party-relationships` |
| 注册号类型目录 | `/commercial-registration-number-types` `/commercial-registration-number-type-registrations` `/commercial-registration-number-type-deactivations`；随产品发布的参考配置（可采用的候选）`/commercial-registration-number-type-references` |
| 启用范围 | `/reference-data/enablement` `/reference-data/enablement-registrations` `/reference-data/country-usage` `/reference-data/currency-usage`（按租户汇总国家或币种关联，资料与商品取最新登记，价卡、政策及金额序列统计版本，仓按仓范围、商品与代收分户账按客户范围收窄。汇率提示以实际换算关系和当前可选价卡绑定为准，不改变准入） |
| 产品与渠道 | `/commercial-service-products` `/commercial-service-product-form-registrations` `/commercial-channel-products`（及 `/{channelProductId}/revisions`） `/commercial-channel-product-registrations` `/commercial-product-channel-mappings`（及 `/{mappingId}/revisions`） `/commercial-product-channel-mapping-registrations` `/commercial-channel-account-uses` `/commercial-channel-account-use-registrations` `/commercial-channel-account-use-revocations` |
| 给人看的名册（范围叫法；发布稿里没录的服务产品名称在这里补登；同内容再登答已登记、换叫法不覆盖） | `/commercial-scope-names` `/commercial-scope-name-registrations` `/commercial-service-product-display-name-registrations`（两个登记口挂登记册配置写） |
| 待批准发布 | 引用格的候选（随产品发布的参考配置，产品模板不列）`/commercial-reference-configurations`；产品模板（给某一类服务产品起草接单规则包的起点：只带引哪一版提交条件、适用的校验组与时点语义，提交条件与「必要资料」组成对出现；带出后发布的仍是租户自己的那一版，登记依据不留模板）`/commercial-product-templates` `/commercial-publication-vocabularies` `/commercial-publication-previews` `/commercial-publication-drafts` `/commercial-open-publication-drafts` `/commercial-publication-draft-readbacks/{kind}/{objectId}/{version}` `/commercial-publication-draft-approvals` `/commercial-publication-draft-publications` |
| 受控发布与收尾 | `/commercial-publications` `/commercial-version-successor-cuts` `/commercial-version-retirements` `/commercial-supplier-agreement-terminations` |
| 签署证据 | `/commercial-signing-evidence-registrations` `/commercial-signing-evidence-requirement-registrations` `/commercial-signing-evidences/{kind}/{objectId}/{version}` |
| 报价发出 | `/commercial-quotation-send-registrations` `/commercial-quotation-reply-registrations` `/commercial-quotation-void-registrations` `/commercial-quotation-publication-requirement-registrations` `/commercial-quotation-sends` `/commercial-quotation-sends/{quotationId}` `/commercial-quotation-sends/{quotationId}/workbook` |
| 商业版本读口 | `/commercial-version-readbacks/{kind}/{objectId}/{version}` `/commercial-version-numbering/{kind}/{objectId}` `/commercial-customer-contracts` `/commercial-supplier-agreements` `/commercial-policies` |

离线口：`cmd/parcel-commercial`，运营在数据库网络内手跑，不监听端口，内容全部来自 `-input` 文件。子命令：`publish` `register-resolution-key` `register-reference-enablements` `register-parties` `deactivate-party-identity` `end-party-relationships` `register-products` `register-registration-number-types` `register-legal-entity-profiles` `register-version-closures` `register-approval-duty-rule` `register-quotation-send` `register-quotation-reply`。退出码 0 全部落定，1 技术失败，2 有未决或冲突要商业责任方看。 商业依据解析、授权裁定、交付条件读取由其他上下文在进程内调用，没有可以写下结果的 HTTP 口。

## 旧文档写了、代码里还没有的

- **保价条件**：旧文档写成服务产品与客户合同上的现行条件。搜 `Insur`、`保价`、`Deductible`、`免赔` 无一命中。
- **仓配代办的其余信封**：授权动作已经在封闭集里。接受决定、待受控补充、资料版本与包裹取消已由仓配履约入账。开关关着时后两封没有订阅者。
- **人工费用调整授权**：搜 `Adjustment`、`人工调整` 无一命中。信用政策正文只有信用额度。
- **客户服务规则合同层「只能收紧」**：继承是有的，没找到比较合同层与产品层孰严的校验，赔付规则也不比（在 `customer_service_rule.go` 与相关适配器里搜 `收紧`、`Widened`）。
- **指定渠道产品的锁定与显式渠道变更授权**：本上下文只有渠道约束的收窄（`CandidatesAllowedBy`），该类型明说不提供锁定；搜 `锁定`、`Lock` 没有别的机制。锁定结果按旧文档本就归拥有交易的上下文，这里没核。
- **监管、安全暂停与硬限制的单独记录**：搜 `Suspension`、`Restriction`、`暂停`、`硬限制` 无一命中。
- **结算政策「明确允许哪些合同版本归入同一结算账户」**：代码里一份政策只指名一个合同版本（六维之一），没有允许清单。旧文档里关于面单服务默认终局、关闭与重开时重新校验当前授权的句子，说的是 `parcel-shipment` 怎么用这些声明。本上下文只登声明，那些行为没在这里核。
