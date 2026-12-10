# 小包托运（`parcel-shipment`）

代码在 `internal/parcelshipment`。可达性不适用不重校那一句对照 `fd27b6677`；其余对照 main `99fc0037d`（2026-11-12）。

**这份文件核到什么程度**：取值表、委托与接受判断任务的状态、答复码、入口四节是从代码里读出来的。「管什么」「词」「规则」「生命周期」的句子是从旧 `docs/domain/parcel-shipment/CONTEXT.md` 提炼的，每条只用搜索确认了代码里有对应的机制（类型、函数或码），没有逐条跑测试验证行为；旧文档写了而代码里没有的，单列在最后一节。

## 管什么，不管什么

管：委托及其提交版本、接受判断任务、接受或拒绝决定、撤回、委托接受基线、包裹身份、客户原始资料及其版本、面单交易、渠道交接清单、渠道择优决定、渠道择优取数登记、渠道并列裁决、面单继续尝试决定、外部标识关联、包裹取消、收寄后服务处置决定、包裹终局服务结果与委托完成汇总、预计承诺与正式承诺。

不管：

- 客户、合同、服务产品、接单规则包、授权规则、渠道产品与映射——`party-commercial`。本上下文只保存采用的依据，不临时发明规则或授权。
- 生产归属——试点准入控制。它不是委托接受或拒绝。
- 节点收寄、测量、装袋、集运单元——`node-operations`。
- 场外揽收、交接、实际承运商收寄、运输、交付——`transport-fulfillment`。
- 路由计划与计划履约段的外包伙伴择优——`network-routing`。
- 正式申报、监管结果、关务限制——`customs-compliance`。
- 全程追踪投影、异常案件——`visibility-exception`。本上下文不维护「运输中、清关中、派送中」这类主状态。
- 估价、冻结、信用暴露、费用与金额——`settlement-accounting`；价格评价——`parcel-pricing`。
- 凭据验证、通用授权策略。本上下文只消费传入的授权查询作用域。

## 词

| 词 | 意思 |
|---|---|
| 委托 | 客户要求为一个或多个包裹提供同一项服务的业务请求。不是提交批次（一次提交多份委托的处理归组）、集运单元或结算批次 |
| 委托提交版本 | 决定形成前对请求内容形成的不可覆盖版本；同一时刻只有一个待判断的当前版本 |
| 委托接受 | 运营企业明确同意承担该请求的决定。数据到达、导入、实物收寄都不等于接受 |
| 接受判断任务 | 针对当前提交版本的可续办判断工作。不是委托状态；任务未完成时委托仍为`已提交` |
| 控制项结果 | 接受前财务控制里一项控制（预付冻结或信用校验）的结论。成立即表示提供方账本上有占用 |
| 授权处置 | 财务控制不通过且策略交给授权角色时，对去向的决定：拒绝，或交客户补充。从不形成接受 |
| 委托撤回 | 客户在决定形成前终止整份待决请求，客户自己提或由运营照客户指令代录。不是运营企业拒绝 |
| 委托接受基线 | 接受时形成的不可覆盖快照：成员、依据、资料 |
| 客户原始资料 | 客户声明的寄收件、货物、申报与服务要求。不是节点实测、正式申报或计费资料 |
| 客户原始资料版本 | 接受后经补充/更正请求形成的不可覆盖来源版本 |
| 当前客户资料版本采用判断 | 某资料范围上当前可供下游消费的引用，派生而来，不可手工覆盖 |
| 地址要素、声明测量 | 寄件与收件各八格：联系人姓名、联系电话、街道地址、城市、省州、邮编、国家/地区码、地址性质；客户给的毛重、可选尺寸与单位。都原样保存，不校验、不换算、不算体积重；地址性质例外，只收 `COMMERCIAL` `RESIDENTIAL` |
| 货物明细 | 客户对一份委托装了什么的声明：内件性质、货物明细行、装箱分配 |
| 收件地点引用 | 对外交出的复合引用（租户、委托、收件资料范围、资料版本锚）。地址本体留在本上下文 |
| 来源请求身份 | 租户、客户账户、来源、来源请求键四段。只用于重放与冲突分类，不授予权限 |
| `PayloadDigest` | 规范化业务内容摘要。覆盖 `requestEffectiveAt` 的值与有无，不覆盖 `occurredAt`、`receivedAt`，也不由它们补齐 |
| 包裹 | 有独立身份、可被分别收寄、跟踪并形成服务结果的物理服务件。不是委托行、面单交易或号码 |
| 面单交易 | 向渠道服务方发起的一次渠道业务请求及其结果，可覆盖多个包裹；每个包裹的结果分别保存。结果都已明确叫定案 |
| 渠道择优决定 | 一次面单渠道择优的只追加记录：比的那件包裹、候选、规则、结论、逐候选结果。并列时的人工裁决另记一条挂在它上面，不改它 |
| 面单继续尝试决定 | 针对包裹的追加式决定（受控关闭或重开），控制今后能否发起新的面单尝试。关闭带权威业务截断边界，裁决并发的新尝试是否合法 |
| 外部标识关联 | 外部号码与被标识对象之间的版本化关系，只追加 |
| 终局服务结果 | 运营企业对某包裹的本次服务责任已形成最终业务结果 |
| 有效取消 | 已成立、且未被取消先后冲突决定认定依据不成立的包裹取消 |
| 取消先后冲突决定 | 取消已提交之后才到、发生却不晚于取消的边界事实，由运营主体作出的解开决定 |
| 收寄后服务处置决定 | 包裹越过取消边界后对去向的决定。不等于执行已发生，也不直接形成终局 |
| 待人工处理项 | 处置决定里系统不替对象所有者执行的请求项，由运营人员登记处理结果 |

## 取值表（代码里的封闭集）

| 轴 | 取值 |
|---|---|
| 生产归属 | `IDP_PARCEL` `OTHER` `UNRESOLVED` |
| 接受校验组 | `CUSTOMER_RELATIONSHIP` `LEGAL_ENTITY_AND_CONTRACT` `PRODUCT_AND_SERVICE` `MEMBER_BASELINE` `REQUIRED_DOCUMENT` `PRE_ACCEPTANCE_FINANCIAL_CONTROL` `NETWORK_REACHABILITY`；结论 `PASSED` `FAILED` `UNDETERMINED` |
| 提交条件 | `PLATFORM_SHIPMENT_DECLARED` `EVERY_PARCEL_HAS_PLATFORM_BOX_LABEL` `PACKING_DECLARED` `DELIVERY_COUNTRY_DECLARED` `DELIVERY_POSTAL_CODE_DECLARED` `DELIVERY_ADDRESS_DECLARED` `RECIPIENT_CONTACT_DECLARED` `EVERY_PARCEL_HAS_DECLARED_WEIGHT` `GOODS_LINES_DECLARED` |
| 控制项 | `PREPAID_FREEZE` `CREDIT_CHECK`；结论 `SATISFIED` `RESTRICTED`；共同通过条件 `ALL_CONTROLS_PASS`；失败处置 `REJECT` `AUTHORIZED_DISPOSITION` |
| 财务控制接受侧结论 | `HELD` `CREDIT_EXPOSED` `RESTRICTED` `NOT_APPLICABLE`；授权处置去向 `REJECT` `CUSTOMER_SUPPLEMENT` |
| 委托关联方向 | `REJECTED_CORRECTION` `ACCEPTED_RESHAPING` `WITHDRAWN_RESUBMISSION` |
| 资料修订阶段 | `ACCEPTED_NOT_YET_RECEIVED` `RECEIVED_OR_MEASURED` `LABELLED_OR_BAGGED` `CUSTOMS_DATA_FORMING_NOT_SUBMITTED` `CUSTOMS_SUBMITTED` `CASE_CLOSED_OR_SERVICE_COMPLETED` |
| 修订意图 | `SUPPLEMENT` `CORRECTION` `EXPLICIT_CLEAR`；资料采用判断 `ADOPTED` `AWAITING_REVIEW` |
| 地址要素 | `POSTAL_CODE` `COUNTRY_CODE` `REGION` `CITY` `ADDRESS_LINE` `CONTACT_NAME` `CONTACT_PHONE` `ADDRESS_NATURE` |
| 内件性质 | `GIFT` `DOCUMENTS` `COMMERCIAL_SAMPLE` `RETURNED_GOODS` `SALE_OF_GOODS` `OTHER`；申报格来源标记 `THIS_DECLARATION` `BOX_LIST` `COMMODITY_DECLARATION` |
| 外部标识类型 | `CUSTOMER_PARCEL_NUMBER` `CHANNEL_PARCEL_NUMBER` `PLATFORM_BOX_LABEL`（三种都标识包裹）；关联终态 `VOIDED` `REPLACED` |
| 面单交易状态 | `ESTABLISHED` `SUBMITTED_TO_CHANNEL` `RESULT_UNCERTAIN` `SUCCEEDED` `PARTIALLY_SUCCEEDED` `FAILED` |
| 面单交易关系与后续动作 | 关系 `RETRY` `REPLACEMENT`；动作 `CHANNEL_VOID` `CHANNEL_REFUND` `REPLACEMENT` |
| 渠道择优 | 规则 `COST_ONLY`；结论 `SELECTED` `TIED` `NONE_QUALIFIED`；逐候选 `SELECTED` `NOT_SELECTED` `EXCLUDED` `TIED`；客户渠道约束 `UNCONSTRAINED` `CONSTRAINED` |
| 继续尝试决定 | `CONTROLLED_CLOSURE` `REOPENING`；派生判断 `OPEN` `CONTROLLED_CLOSED` |
| 面单服务终局判断 | `FINAL_BY_FIRST_PICKUP` `FINAL_OUTCOME_BY_CLOSURE` `FINAL_FAILURE_BY_CLOSURE` `NOT_FINAL` `CANCELLATION_STANDS` |
| 收寄来源与取消边界 | 来源 `NODE_INTAKE` `OFFSITE_PICKUP`；边界 `NETWORK_INTAKE` `CARRIER_FIRST_EFFECTIVE_PICKUP`；取消先后冲突决定 `CANCELLATION_NOT_UPHELD` `BOUNDARY_FACT_REFERRED` |
| 处置去向 | `CONTINUE` `INTERCEPT` `REDIRECT` `RETURN` `TERMINATE_SERVICE`；来源 `CUSTOMER_REQUEST` `OPERATOR_INITIATED`；请求的对象所有者 `NETWORK_ROUTING` `NODE_OPERATIONS` `TRANSPORT_FULFILLMENT`；待人工处理项结果 `HANDLED` `UNABLE` |
| 终局来源结果 | `EFFECTIVE_DELIVERY` `RETURN_COMPLETED` `SERVICE_TERMINATED` `REGULATORY_DISPOSITION_EXECUTED` `LABEL_SERVICE_OUTCOME` `LABEL_SERVICE_FAILURE`；委托完成度 `NONE` `PARTIAL` `COMPLETE` |

## 委托状态与接受判断的等待

委托只有四个存下来的状态（`ShipmentRequestState`）：

| 状态 | 什么时候 | 之后 |
|---|---|---|
| `SUBMITTED` 已提交 | 取得生产归属并建立委托 | 可形成新提交版本；等接受、拒绝或撤回 |
| `ACCEPTED` 已接受 | 当前提交版本全部校验通过，规则要求的人工复核已完成 | 不回退。`已取消`、`已完成`由包裹结果派生，不另存状态 |
| `REJECTED` 已拒绝 | 规则确定接受条件不成立，或授权角色主动拒绝、授权处置选拒绝 | 终态；修正走关联新委托 |
| `WITHDRAWN` 已撤回 | 客户在决定形成前撤回整份请求 | 终态；再要服务走关联新委托 |

接受判断任务（`AcceptanceTaskState`）是 `RUNNING`、`COMPLETE`（决定已越过提交边界）或 `STOPPED`（委托已撤回）。任务在跑而停下时，按续办方分五条路（`ResumePath`），不得合并。技术或依赖未决不得伪装成业务拒绝；任一所需结果无法确定时委托保持`已提交`，不按默认放行。

| 续办路 | 等谁 | 什么时候 |
|---|---|---|
| `CUSTOMER_SUPPLEMENT` 等待受控补充 | 客户 | 客户可补的资料缺口；或授权处置选交客户补充 |
| `INTERNAL_RETRY` 等待内部续办 | 系统 | 依赖失败、并发冲突、权威一时答不出 |
| `MANUAL_REVIEW` 等待人工复核 | 授权复核角色 | 结果都已通过，规则要求人工复核。复核完成本身不形成决定 |
| `OPERATOR_REGISTRATION` 等待运营登记 | 运营企业的登记动作 | 适用参数没登记，或登了却答不出，重试永远产不出 |
| `AUTHORIZED_DISPOSITION` 等待授权处置 | 授权处置角色 | 财务控制不通过，且全部受限项的失败处置都是进入授权处置 |

常见答复码：提交 `SUBMITTED` `EXISTING_RESULT` `SOURCE_CONFLICT` `OWNERSHIP_UNRESOLVED` `OTHER_PRODUCTION_AUTHORITY` `ADMISSION_PAUSED` `LINK_INELIGIBLE` `PRIOR_REQUEST_NOT_FOUND` `NUMBERING_RULE_COLLISION` `INPUT_NOT_ACCEPTED`；撤回与决定竞争 `DECISION_ALREADY_FORMED`；包裹取消 `PARCEL_CANCELLED` `CANCELLATION_REFUSED` `CANCELLATION_UNDECIDED` `REQUEST_ENDED`（委托已终结） `REQUEST_AWAITING_DECISION`（委托待决定） `DISPOSITION_PENDING` `FINAL_OUTCOME_STANDS`；通用 `NOT_AUTHORIZED` `REQUEST_CONFLICT` `REQUEST_UNAVAILABLE`。

## 规则

**委托与提交**

- 委托只在本产品对完整拟受理范围取得生产归属之后建立；其他权威承接、归属未决、准入暂停都不建立委托。
- 来源请求身份四段整体比较。同身份同摘要是重放，答原结果；同身份不同内容是冲突。`occurredAt`、`receivedAt` 变了仍是重放。
- 提交时在同一事务里取单据号（类型 `SHIPMENT`）；重放答原号，新提交版本不换号。租户没登单据编号时区时照常提交、不带号；撞号这一次不建立委托。
- 查询只认传入的授权查询作用域。不存在、越界、不覆盖答统一不可见结果；可见但无动作授权答未获授权。运营决定里指名一份委托或一件包裹的各口（复核完成、主动拒绝、授权处置、释放拒收处理、受控关闭与重开、取消先后冲突决定、收寄后服务处置决定、待人工处理项结果、运单代录）同此：只办操作者的数据可见范围里看得见的客户账户，查不到与看不见同答不可见，没有这一种决定的授予答未获授权。操作者的清单读口里，释放未受理册、取消先后冲突册、收寄后处置请求与待人工处理项同样按客户可见范围收窄（只有包裹号的行按包裹所属的委托认客户）；面单这一族按件切：一笔面单交易、一张渠道交接清单可以带着几个客户的件，读口只列看得见的件，一件都看不见的不出现；经办的一步动到的件全看得见才办，指名整笔交易或整张清单即动到全部件；面单文件与清单文件盖着的件全看得见才给；渠道择优决定按它记下的那件包裹认客户，没记包裹的只有看得见全部客户的人读得到。只看得见一部分客户的人，交易或清单不在与看不见同答不可见。渠道端点与择优取数登记是租户这一层的配置，不按客户切。
- 运单代录：运营照客户的指令原件替客户提交委托、补充委托、撤回委托或取消包裹，凭「运单代录」一种运营决定的授予，原件必填，不问合同委派。进的是客户渠道同一只编排，边界与判重不变；请求方记成代录的操作者，代录人与原件另记留痕（`on_behalf_record`），只在这次建成了委托、立下了新版本、落下了决定或是它们的重放时记。代录补充只带客户这次补的格，没提到的照当前提交版本原样带进新版本，货物明细连同装箱分配、平台货件各自整段换，不增减包裹；基准版本不是当前版本时不落。代录只办代录人的数据可见范围里看得见的客户账户：委托属于看不见的客户时与查不到同答不可见，提交指名看不见的账户答客户账户不可见、不问册。代录提交的客户账户由代录人指名，须是此刻有效的客户账户，不是的当场拒、不建委托；来源固定为 `OPERATOR_ON_BEHALF`。决定在 [decisions.md「运单代录」](../decisions.md#运单代录)。

**接受、拒绝、撤回**

- 提交与接受是两个事件。全部硬规则与权威判断通过时自动接受；只有规则显式要求时才进人工复核。人工处理不得把缺的结果改成通过。
- 可达性为不适用的成员不送去重校。面单渠道服务不形成网络判断，拿空标识去重校会无休止内部重试。重校只留给形成过的三值判断。
- 一份当前提交版本只形成一个委托级决定，不支持成员级部分接受：任一成员确定性不满足，整份不接受。接受时至少有一个声明包裹，并固定委托接受基线、预计承诺与采用的依据；之后不得静默覆盖。接单规则包声明适用的校验组每组都要有结论才接受；声明了「成员基线」组就判通过——至少一个包裹、包裹不重号、补充不换成员，建立委托与形成新版本时已经挡住。
- 接受、拒绝、撤回竞争同一个决定边界，先提交的获胜，后到的只能读既有结果。
- 接受或拒绝决定无论经哪条路形成，都在同一事务里交出「接受决定已形成」信封。撤回不形成决定，不交这封信封。
- 已提交期间的纠错或补充形成同一委托的新提交版本并重新判断。成员重组或共享约束变化不是新版本：先撤回原委托，再提交带关联的新委托。

**接受前财务控制与占用**

- 本上下文只记逐项控制项结果与按共同通过条件形成的结论，不拥有冻结、信用暴露或金额。
- 接受确定不成立时（拒绝、撤回、授权处置、停进等待受控补充、版本被取代），已成立各项的占用按原业务关联请求释放；被取代版本的占用放掉之前新版本不判。已接受的委托绝不放。
- 释放的答复分三种：已收口、可重试未形成（续办）、确定未受理（不续办，记入释放未受理册交人处理）。册上的行由运营在结算侧释放或标记已处理，处理后接受链再驱一拍。

**客户原始资料**

- 接受后的补充或更正经受控请求形成新的资料版本，不覆盖接受基线与旧版本，不增删成员，也不自动解除限制或重开案件；下游各自消费新版本重新判断。
- 资料修订阶段多格同时成立取靠后的一格；所需事实不可知时请求停在未决，不默认为最早阶段。允许什么由接单规则包的资料修订允许声明说，本上下文不自带矩阵。基础版本过期且与当前版本在同一范围重叠时停在`待复核`，不按最后到达覆盖。
- 平台货件（如专线型 FBA 头程）是普通委托：一个平台货件一份委托、一箱一个包裹，差异由服务产品的接单规则承载，不设标志。场景见 [scenarios.md](../scenarios.md)。
- 货物明细按委托整组替换，至多 999 行。本上下文只核形状，不核单价乘数量、净重或价值；装箱分配要么不报，要么报全。
- 地址要素随提交版本进快照，每格可缺。哪几格必须报，由服务产品采用的接单规则包引用的提交条件说（随产品发布的有 FBA 头程与直发小包两份）；未满足不退单，停在等待受控补充。姓名、电话与街道只留在委托快照与资料版本上，由委托查阅交出；过界的地理投影只带国家/地区码与邮编，收件一侧另带地址性质。一版资料修订留下的是那一版自己的要素，不与前一版合并。收件地址性质可不报：渠道择优、路由比价、受理前估价与正式计价都把报了的那个词带进计价输入，没报不补默认，读它的价卡规则答待判断；提交、补充与修订三道门拒词表外的值。
- 收件地点引用按（租户，包裹）答：范围上无修订答接受基线锚，`已采用`答该版本锚，其余答收件地点未定。引用一经交出含义不变。

**包裹取消、收寄与终局**

- 包裹取消与终局形成只对`已接受`的委托开放；`已撤回`、`已拒绝`答「委托已终结」，`已提交`答「委托待决定」。
- 网络服务包裹只能在有效网络收寄形成前取消；面单渠道服务包裹只能在实际承运商首次有效收寄前取消。越界后不得回退为已取消，只能走收寄后服务处置。
- 取消与边界事实的先后按两者的业务时间比，消息到达顺序不参与。取消已提交之后到达、发生不晚于取消的边界事实是取消先后冲突：不形成责任起点或非取消终局，也不自动改写取消。包裹已有有效取消时，之后到达的履约结果不采用为终局。
- 冲突只由持授予的运营主体的一份决定解开，去向封闭为两种；一份冲突至多一个决定。谁持有授予是租户取值。
- 有效网络收寄来自节点收寄或场外揽收，由本上下文统一解释并形成包裹级正式承诺，每个包裹独立判断；正式承诺引用而不覆盖预计承诺。
- 载运对象在来源发生那一刻是节点作业册上的集运单元时，不采用为收寄，也不判终局。是不是单元只由那本册说，不按串形猜。

**收寄后服务处置**

- 处置按包裹形成明确决定，去向封闭五种。客户消息、异常信号、拒收都不能自动生成退运或服务终止。
- 决定只向对象所有者提出范围化请求。系统有执行器的由所有者承接；其余同笔落成待人工处理项，每项至多登记一份结果，不改不删。

**面单交易与继续尝试**

- 面单交易由操作员经办，交易标识由调用方给，同一标识再建即已应用。没有渠道连接器时走手工路——照合同指名渠道依据建立、在渠道门户或邮件里办完再标成已提交、照回执录入结果。建立时的依据与录入的结果各记录入人与原件（结果必须有原件，建立可以没有），面单交易读面把这两条带在那一笔上；择优建立是同一组口里的另一形，择优停在未配置就答 `CHANNEL_SELECTION_STOPPED`。授予五种：经办（建立、提交、结果不确定、后续动作、发往渠道、查渠道结果、在渠道上作废）`LABEL_TRANSACTION_OPERATION`，录入渠道结果与上传面单文件 `LABEL_CHANNEL_RESULT_ENTRY`，登记渠道端点 `LABEL_CHANNEL_ENDPOINT_REGISTRATION`，登记渠道择优取数 `CHANNEL_SELECTION_SOURCING_REGISTRATION`，裁决渠道并列 `LABEL_CHANNEL_TIE_RULING`。
- 渠道账号登了渠道端点的交易可以「发往渠道」：先把`已提交渠道`单独落库，再调那家连接器，按渠道的处置记——受理或拒绝记结果并收下面单文件；请求确证没到渠道也记成失败（重发是另建一笔指回它的重试交易）；发起之前逐件核覆盖的包裹，在别的交易上已有一张受理而没作废、没被替代的面单，或那一笔的渠道结果还没定，就不发、点名是哪一笔（`替代`关系指回的那一笔不算）；说不清只标`结果不确定`、绝不重发，已经交出的面单文件照收、面单号写进答复。调用发出之后调用方断开不影响结果落库。`结果不确定`经渠道的查询口收口，渠道没有查询口就如实说、交人照回执录入。没登端点、登的连接器产品里没有、端点登了而凭据变量在运行环境里没有值或固定取值没登全，都答未配置并列出缺的；委托资料缺面单要的格，答缺哪几格。这两种都不动交易、不调渠道。在渠道上作废一次一件：渠道受理才记`渠道作废`，渠道受理了而这条没记下答 `VOIDED_AT_CHANNEL_NOT_RECORDED`、走后续动作口补记；渠道没有作废口的，在门户作废后走后续动作口。
- 渠道端点按渠道账号登记，只增修订、取最新一条：哪家连接器、地址（只收 https，回环上的 http 给本机沙箱用）、凭据的环境变量名（形如 `IDP_PARCEL_LABEL_<租户段>__<名字>`，只能指名本租户的，值不进库；见 [decisions.md「面单渠道」](../decisions.md#面单渠道)）、超时（必给，没有默认）、这家渠道要的固定取值。面单内容全取自委托资料：寄收件两方读地址要素，必填联系人姓名、街道地址、城市、邮编、国家/地区码（公司、街道第二行与邮箱不在地址要素里，面单上没有）；逐件读声明测量，必填重量；一笔交易覆盖的各件必须属同一份委托（一次请求只有一组寄收件），不是就按缺格点名那一件。范围上有已采用的修订时只读那一版自己带的格，不回退基线——更正地址要把整段重报。随产品的连接器只有 USPS：国内面单，一件一次调用，面单随下单交回，没有查询口。
- 交易结果与逐包裹结果分别保存，互不覆盖。渠道结果不确定不等于失败；交易级失败不推导包裹失败，面单成功也不自动构成包裹终局。
- 渠道交回的面单文件按件记在交易上：名目与格式按渠道叫法，粒度只有逐件、一批两格，摘要必带（`sha256:` 前缀）、定位符可缺。本体落在本产品自己的库里（`label_document_body`，按租户与摘要唯一），与记录同一笔；记录只在`已提交渠道`之后收。操作员从渠道门户下载后上传的，本体上记录入人与原件（原件必填）；连接器交来的两格为空。本体按摘要下载，响应带媒体类型，浏览器能直接打印。
- 面单服务终局跨该包裹全部相关交易判断：实际承运商首次有效收寄即终局；否则须受控关闭已生效且未重开、全部交易已定案、没有有效或待确认的面单结果。受控关闭与重开由授权的运营角色明确形成，系统不自动形成，决定只追加。关闭只拒绝截断边界之后的新尝试，不动既有交易。建立（手工、择优、裁决三口同此）逐件核：关闭生效、当前有效终局在场或已有有效取消的包裹不纳入新交易，答 `PARCEL_CONTINUED_ATTEMPT_CLOSED` 并点名那几件。当前存在有效终局时不得重开。原关闭因货主指令形成的，重开要同一货主账户新的授权证据。
- 渠道交接清单把一批买到的面单汇成一张交给渠道服务方，换回清单号与清单文件（USPS 叫 SCAN form），交货的人带着它让承运方一次认下整批。清单标识由调用方给，同一标识再建即已建立。进得了清单的面单：那笔交易在、属清单指名的渠道账号、那一件有受理的面单号、没被渠道作废也没被换单替代、各笔的渠道服务方是同一个、没列在另一张没被拒绝的清单上；哪一条没过点名那一张。交接日期（交接地点的当地日历日）、交接地点邮编与发件地址逐张填，没有默认；内容建立后不改，要改另建。两条路落同一格：连接器路先把`已发往渠道`单独落库再调渠道，受理记清单号与文件，拒绝与请求确证没到渠道记`已拒绝`并带原因，说不清只标`结果不确定`、不重发；手工路在渠道门户办完后照回执录入，必带原件，录入人与原件同记。没登端点、凭据没有值、渠道没有清单口都拦在改状态之前。`已拒绝`的清单放出它列的面单。清单不是交接事实：承运方收没收仍由 `transport-fulfillment` 的实际承运商首次有效收寄判断。授予不另立：建立与发往渠道凭 `LABEL_TRANSACTION_OPERATION`，录入结果凭 `LABEL_CHANNEL_RESULT_ENTRY`。
- 一次择优形成一条渠道择优决定，重跑形成新记录。只按成本比，不拷金额；候选成本币种不齐时不形成记录。择优要的租户取值登在渠道择优取数登记上，按商业范围一份、只增修订、只记引用：客户渠道约束（无约束，或限定哪几个渠道）、各候选的采购价卡所在的计价范围，以及每个渠道产品走哪条账号使用授权、按哪份供应商协议、用哪张采购价卡，每一格都没有默认。协议与价卡的版本可以不登：不登即随协议换版、随价卡调价，择优那一刻认在用的那一版，协议那一刻一版都不在用或两版同时在用都停下并点名，价卡两版同时选得中不挑；登了即锁定那一版（管理台要人显式填），它收尾了就用不上，所以协议与价卡收尾的预览列出锁定着它的候选，取数列表也标出所锁的那一版已不在用。范围没登，择优停在约束未配置；候选没登或它的价卡那一刻选不中，那个候选带着待判断参选；登记上没有被授权人：登记指着的授权与协议用时照旧核有效与对得上，另核授权授给、协议由这一票的责任法人签（法人取接受时固定的闭包按哪个法人解析的那一个，授权比它在法人册上钉着的参与方；闭包或法人读不出也停下），选中候选出价的那张价卡是那一版协议约定的，渠道产品在册且择优那一刻有效，协议的供应商就是这个渠道产品的服务方；哪条不过，译依据停下并点名，不建立交易，答复带停在哪一格的停因码。计价输入取这一件在委托上申报的重量、尺寸与两端邮编，分区由价卡绑的分区目录按邮编读出（没绑目录的卡评不出），申报不够、尺寸报了却译不成或目录读数读不回都停下，不拿默认值顶。最低价并列时不建立交易；持并列裁决授予的人点名并列中的一条并给依据，择优重比一遍，并列仍在且点名的在其中才按它译依据、建立交易，裁决记下所裁的决定、候选、依据与人；没有并列或点名的不在并列之中，各答各的、不建立。决定记下比的是哪件包裹（一笔交易覆盖多件时是第一件）。并列的决定还等不等人裁不存，由登记册现算：这条之后建成了覆盖这件包裹的面单交易即`已建立`（裁决建立的、重比选出的、手工指名渠道建立的都算）；否则同一对象、同一件包裹有了更新的决定即`被取代`；两样都没有才`等人裁`；没记包裹的旧决定`判不出`，仍留在等人裁的清单上。查阅面把并列的决定连它上面的裁决与去向一并带出，可只列还等人裁的。择优与建立是两笔事务：裁决落了而依据译不出时，裁决留着、交易没有建立，那条决定仍等人裁。

**外部标识**

- 关联只在被标识对象成为正式对象时形成：客户包裹件号与平台箱标号随委托接受，渠道包裹件号随面单交易包裹结果受理。
- 按号码核对包裹身份逐字比对。命中多件如实交回多个候选，不挑；逐候选答范围相容与歧义信号。另有按包裹读的一问：渠道给这件包裹签发过的包裹件号，连同已作废、已被替代的一起交回，`transport-fulfillment` 据此登记外部承运凭证。
- 委托由`已提交`转为`已拒绝`或`已撤回`时，按它声明的每个号向节点作业交一次声明撤除。包裹取消或终局不改变关联的适用状态。

## 生命周期

- **委托**：已提交 →（新提交版本，可多次）→ 已接受、已拒绝或已撤回，三者单向、互不转换。已接受之后只按包裹结果派生完成度，不能人工设置；全部成员都是取消终局时派生为已取消。委托查阅对已接受的委托带这份完成度（已有结果、其中取消与有效交付各几件），没接受的不带；单份另带哪几件已取消（有有效取消、没有当前终局，连同取消时刻）与这份委托上的代录留痕。
- **客户原始资料版本**：收到请求先保全 → 受理后形成版本 → 派生采用判断 → 下游各自重新判断。
- **包裹**：接受时进入成员基线 → 取消边界前可取消 → 有效网络收寄形成正式承诺 → 越界后只能处置 → 终局服务结果。
- **面单交易**：建立 → 已提交渠道 →（结果不确定）→ 成功、部分成功或失败；之后可追加渠道作废、渠道退款、替代。 **面单继续尝试**：开放 ⇄ 受控关闭；有效终局存在时禁止重开。 **外部标识关联**：适用 → 已作废或已被替代，两者都是终态。 **渠道交接清单**：`ESTABLISHED` → `SUBMITTED_TO_CHANNEL` →（`RESULT_UNCERTAIN`）→ `ACCEPTED` 或 `REJECTED`；手工录入可从已建立直接定局；定局只落一次。

## 入口

在线口（路径在 `cmd/parcel-api` 的 `endpoints_*.go`，处理器在 `adapters/http`）：

| 做什么 | 路径 |
|---|---|
| 客户：提交、补充、撤回、资料修订、包裹取消 | `/v1/shipment-requests` 及其下的 `/supplements` `/withdrawals` `/source-data-amendments` `/parcel-cancellations` |
| 运营：复核、拒绝、授权处置 | `/shipment-requests/manual-review-completions` `/shipment-requests/rejections` `/shipment-requests/authorized-dispositions` |
| 运营：代录提交、补充、撤回、取消 | `/shipment-requests-on-behalf` `/shipment-request-supplements-on-behalf` `/shipment-request-withdrawals-on-behalf` `/shipment-request-parcel-cancellations-on-behalf` |
| 运营：受控关闭与重开 | `/shipment-requests/continued-attempt-closures` `/shipment-requests/continued-attempt-reopenings` |
| 运营：取消先后冲突、释放未受理册 | `/cancellation-order-conflicts` `/cancellation-order-conflict-decisions` `/control-release-refusals` `/control-release-refusal-handlings` |
| 运营：收寄后处置 | `/post-intake-disposition-decisions` `/post-intake-disposition-requests` `/post-intake-disposition-chains` `/post-intake-disposition-manual-items` `/post-intake-disposition-manual-item-results` |
| 运营：经办面单交易 | `/label-transactions/establishments` `/label-transactions/selected-establishments` `/label-transactions/channel-submissions` `/label-transactions/result-uncertainties` `/label-transactions/channel-results` `/label-transactions/follow-up-actions` `/label-transactions/label-documents`（上传面单文件，授予同录入渠道结果）；连接器一路 `/label-transactions/channel-dispatches`（发往渠道） `/label-transactions/channel-settlements`（查渠道结果） `/label-transactions/channel-voids`（在渠道上作废） `/label-channel-endpoint-registrations`；择优 `/channel-selection-sourcing-registrations`（登记取数） `/label-transactions/tie-rulings`（裁决并列）；渠道交接清单 `/label-manifests/establishments` `/label-manifests/channel-dispatches`（发往渠道） `/label-manifests/channel-results`（照回执录入，可带清单文件） |
| 运营：只读 | `/shipment-request-views` `/acceptance-review-queue` `/authorized-disposition-queue` `/label-transactions` `/channel-selection-decisions` `/label-documents`（按摘要下载面单文件本体） `/label-channel-endpoints`（各渠道账号的当前渠道端点） `/channel-selection-sourcings`（各商业范围的当前择优取数登记） `/label-manifests`（渠道交接清单，清单文件按摘要经 `/label-documents` 下载） |

后台（`cmd/parcel-dispatch`，按节拍消费信封，不监听端口）：推进接受链，采用节点收寄与场外揽收，形成包裹终局，判面单服务终局，承接收寄后处置，续办取消。

## 旧文档写了、代码里还没有的

- **包裹身份谱系**（真实拆分、合并形成新包裹身份）：领域里没有模型，代码注释自己写明「谱系今天在领域里还没有模型」；当前有效包裹恒等于接受基线成员。
- **当前资料版本采用判断的`待补充`、`冲突`、`未决`三格**：`SourceDataAdoptionOutcome` 只有 `ADOPTED` 与 `AWAITING_REVIEW`。修订意图「来源更正与撤销关系」同样没有，`AmendmentIntent` 只有三格。
- **标识委托或面单交易的外部标识关联**（客户参考号、平台货件号、平台参考号、渠道订单号或主号）：`ExternalIdentifierKind` 只有三种包裹级类型。平台货件声明随委托保存，但不形成关联。
- **来源「仓配出库」的其余出向信封**：提交来源字面是 `WAREHOUSE_OUTBOUND`。接受决定、待受控补充、资料版本与包裹取消都已交给仓配。开关关着时资料版本没有订阅者；包裹取消不论开关都另交给结算放掉占用份额。
- **保价要求**、**代收货款要求进接受基线**：搜 `保价`、`Insur`、`代收货款`、`CashOnDelivery`，没有对应类型。
- **补充期限届满复核形成确定性拒绝**：搜 `Deadline`、`届满`、`补充期限`，只有一处注释提到。
- **客户指定渠道产品时锁定该次选择**：搜 `锁定`、`Specified`、`Pin`，择优代码里没有。 **面单服务正式承诺**：`FormalCommitment` 只在有效网络收寄上形成，没有面单渠道受理这一路。
- **重开前硬限制须由来源责任方解除**：重开编排注释写明这一格的「解除」今天没有来源可读。
- **批量关闭、重开、取消的归组**：端点一次只受理一件包裹，批量由调用方逐件分发；提交批次有模型（`SubmissionBatchCandidate`）。委托的「草稿」也不是存下来的状态，`ShipmentRequestState` 从已提交开始。
