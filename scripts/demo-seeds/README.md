# 合成 S 主数据种子包（仅限隔离环境）

票 `.scratch/master-data-wiring/issues/08-synthetic-seed-pack.md` 的产物：一套 `SYN-` 前缀的
合成主数据种子，经各上下文的登记 CLI（逐个见下面「组成」表的「入库通道」一列）灌入本机演示库，让管理台主数据区的页面有数据可看。

**红线**：全部实例值是合成内容，证据层级只记 **S**——不影射任何真实企业、不进参数登记册、
不写生产默认值。本目录下任何脚本都**不得指向生产库**；`--reset` 与 `-reset` 是破坏性动作，
只属于隔离演示库。

公司主体完整资料演示由 `steps/800-company-subject-demo.sh` 追加：上海、香港、美国新泽西、深圳的模拟法人各有代表人 / 登记负责人、注册 / 办公 / 通信地址、模拟注册号和税号、开票抬头、商务 / 财务 / 运营 / 法务联系人。原演示法人 `SYN-LE-01` 追加资料修订，也配置多位联系人；身份及原资料修订保留。对应输入是 `data/commercial/register-company-demo-{types,parties,profiles}.json`，`register-company-demo-social-profiles.json` 再追加含 SYN- 社交账号的新资料修订，不回写旧版；`register-company-demo-cross-border-profiles.json`（票 company-subject-ux/05，ADR-0359）再追加一版：每家加监管登记号（海关注册编码、BR No.、EIN、纳税人识别号，类型来自 100 步经参考配置采用进目录的资料层类型，号全零或 00 前缀、不指向真实主体）、主抬头语言加另一语言的抬头、SYN- 收款账户（上海、香港各两个币种，SWIFT 与开户行都是合成值），同样不回写旧版。新模拟注册号类型明确以 `SYN-` 编号，不冒用真实证照；邮箱使用 `.invalid` 保留域，电话与地址均标为模拟。公司名称仅参考用户提供的示例，全部为演示主体。结算币种仍归结算政策，不写进法人资料；收款账户的币种只是账户自身的属性。

## 用法

```bash
IDP_PARCEL_POSTGRES_DSN='postgres://parcel:parcel@127.0.0.1:55432/postgres?sslmode=disable' \
  ./scripts/demo-seeds/seed.sh          # 首灌（库上没有 parcel schema 时自动迁移）
  ./scripts/demo-seeds/seed.sh --reset  # 复灌：DROP 全部 parcel schema → 重迁 → 重灌
```

干净库上全程零报错。计价登记对重复输入幂等（已登记/重放答 0）。网络目录的版本行撞
主键会答未决（3），自动改路事实同键再登答治理格（2）——对已灌过的库重跑请用 `--reset`。
责任法人 `SYN-LE-01` 的修订 1
自票 legal-entity-profile/02 起带身份层（注册国家 `CN` 与合成终身注册号，ADR-0145 决定一）；在那之前
灌过的库上这一笔是没有身份层的旧形状，重跑会答内容冲突（2），同样用 `--reset`。
里程碑映射 `SYN-VE-MAP-V1` 自票 demo-chain-gaps/11 起关务那一行只登全部放行（`external-result-release-full` → `CUSTOMS_CLEARED`，类型词表见 ADR-0197），自票 demo-chain-gaps/13 起交接那一行只登已交出（`handover-handed-over` → `IN_TRANSIT`），自票 demo-chain-gaps/33 起多一行出发（`movement-departure` → `DEPARTED`，类型词表见 ADR-0205 文末补记；移动与到达不映）；在那之前灌过的库上版本号已占，重跑答 `REFUSED VERSION_NOT_OVERWRITABLE`、退出码 2，`seed.sh` 随之中止，库里仍是旧行；同样用 `--reset`。
价格规则 `SYN-PRICE-RULE-CN-SG` v1 自票 docs-consistency/code/25 起口径不带体积系数（体积系数是售价卡的内容，ADR-0260 决定二），同一版本号换了内容、摘要随之变了；在那之前灌过的库上重跑，迁移照常施加，发布批那一项答 `CONTENT_CONFLICT`、退出码 2，`seed.sh` 随之中止，库里仍是带系数的旧行（价格政策目录把它列为历史体积系数、不参与计价）；同样用 `--reset`。
冲突信号规则 `SYN-VE-CONFLICT-V1` 自票 docs-consistency/code/09 起登 `SOURCE_FACT_CONFLICT`、可信度 `SOURCE_CONFIRMED`（原为 `CUSTOMS_HOLD` / `CARRIER_CONFIRMED`），分诊规则 `SYN-VE-TRIAGE-V1` 与异常披露规则 `SYN-VE-EXC-DISCLOSE-V1` 同号补了这一类的条目。版本号没换：冲突信号规则一租户一条、键只有租户，换哪个号都落不进已灌的库。在那之前灌过的库上三本册各答 `REFUSED VERSION_NOT_OVERWRITABLE`、退出码 2，库里仍是登在 `CUSTOMS_HOLD` 下的旧行；同样用 `--reset`。

## 加一条种子

`seed.sh` 只做前导：读参数、编译登记 CLI、施加迁移。灌入的命令都在 `steps/` 下，一节一个文件，`seed.sh` 按文件名的
C 字典序逐个 `source`。步骤文件里直接写 `"$BIN/<CLI>" … "$SEEDS/<上下文>/<文件>"`，首行照既有各步打一行
`echo "== 节标题 =="`，注释写在它说明的那条命令上方；文件不带 shebang、不设可执行位。

- **新种子优先新增步骤文件**，不改既有步骤文件，也不改 `seed.sh`。文件名是三位数前缀、连字符、上下文与内容的短名，
  形如既有的 `250-customs.sh`；没有三位数前缀的文件 `seed.sh` 拒跑。
- 不依赖既有任何一节的，取最后一个文件之后的号。**必须排在既有序列中间时取空档号**：排在依赖的那一节之后、
  被依赖的那一节之前。现有各节号按 50 递增，节与节之间的号都是空档。
- 两张并行的票取了同一个号不报错，按全名的 C 序先后跑。各自看不见对方的种子，本来就不该互相依赖；真有先后，后者另取更大的号。
- 只有新命令必须夹在某个既有文件内部两条命令之间时才动那个文件：在插入点切成两份，后一份取空档号，只搬不改。
  `compare-seed-calls.sh <基准 rev> [<对照 rev>]` 把各 CLI 换成只记「程序名 + 参数」的桩，比两版 `seed.sh` 的调用序列
  是否逐字节相同——这类只搬不改的重排用它证明，加种子的改动本来就会让它报不同。
- 新上一个登记 CLI 时才改 `seed.sh` 的编译清单。

## 操作者渠道：演示发行方与起 parcel-api

票 `operator-channel/17`。管理台的登录门与操作者族各口（端点表里挂 `operatorRegistries.*` 的登记写面与运营决定那几口）
认的是演示发行方 Dex 签的令牌，`parcel-api` 按 Dex 公布的公钥集自己核签名、`iss`、`aud` 与有效期（ADR-0100 决定二）。
四步，都在仓库根：

1. 起发行方：`docker compose -f scripts/demo-seeds/operator-channel/compose.yaml up -d --wait`。发现文档在
   `http://127.0.0.1:5556/dex/.well-known/openid-configuration`，公钥集在 `http://127.0.0.1:5556/dex/keys`。
2. 灌种子：见上面「用法」。操作者册登的就是 Dex 两个静态用户的主体。
3. 起 `parcel-api`，带操作者族的三件部署参数：

   ```bash
   IDP_PARCEL_POSTGRES_DSN='postgres://parcel:parcel@127.0.0.1:55432/postgres?sslmode=disable' \
   IDP_PARCEL_HTTP_ADDR=:19080 \
   IDP_PARCEL_OPERATOR_OIDC_ISSUER=http://127.0.0.1:5556/dex \
   IDP_PARCEL_OPERATOR_OIDC_JWKS_URL=http://127.0.0.1:5556/dex/keys \
   IDP_PARCEL_OPERATOR_OIDC_AUDIENCE=idp-parcel-admin-web \
   IDP_PARCEL_GOVERNANCE_SELF_AUTHORITY=SYN-AUTH/idp-parcel-pilot \
     go run ./cmd/parcel-api
   ```

   最后一件是本产品在治理登记册里的权威串（ADR-0180 决定三），运营决定与外部事实各口铸信封前拿它认区间：不设，
   这几口授予齐备也答 403 `OUTSIDE_ADMISSION_SCOPE`；设了，种子里演示租户的准入范围对照（`data/access/03`）与
   `data/governance/` 里能力为 `OPERATION_DECISION`、`EXTERNAL_FACT`、`CUSTOMER_COMMAND` 的权威区间才认得上。取值与隔离形态的权威串同串，
   隔离写开关开着而两值不等进程启动即拒。隔离写开关不放行任何命令面（提交口已换首方客户渠道，票 first-party-api/00），
   运营决定各口都只能经这一件认区间。管理台上提交运营决定的地方，如「运单」（复核、拒绝、付款检查没过时定去向）、
   「物流动态」（定承运商轨迹从何时起算），不设这一件时提交答的就是 `OUTSIDE_ADMISSION_SCOPE`；管理台上没有页面的运营决定口只能直接调 API。

   三件的取值只属这个演示部署，产品侧不给缺省值：三件都不设，操作者族整族答 403 `ACCESS_CHANNEL_NOT_CONFIGURED`；
   只设一部分，进程启动即拒。发行方地址与 Dex 发现文档里的 `issuer` 逐字相同——`parcel-api` 逐字比较 `iss`，多一个
   末尾斜杠就一律答 401。受众是管理台的客户端标识，Dex 把它写进访问令牌的 `aud`。`:19080` 是管理台开发代理的缺省
   目标（`apps/admin-web/vite.config.ts`）。「已知边界」里 `submit-one-shipment.sh` 那条要的隔离写开关与这三件
   互不替代，要一起设：那只脚本提交之后用操作者令牌把委托读回来。
4. 取证：`IDP_PARCEL_API_BASE=http://127.0.0.1:19080 scripts/demo-seeds/operator-channel/probe-operator-channel.sh`。
   对同一个登记写口打三枪、逐格断言：配置员答 200 `REFUSED` / `VERSION_NOT_OVERWRITABLE`（种子在 `SYN-TENANT-01`
   下登过同一条策略，答得出这一格说明令牌解析出的正是这个租户），查阅员答 403 `OPERATOR_NOT_GRANTED`，不带令牌答
   401 `OPERATOR_CREDENTIAL_REJECTED`。再打一个运营决定口（终止参与，票 operator-channel/19）：配置员越过准入范围
   到编排，答 200 `SEGMENT_NOT_FOUND`（段号取不存在的那一个），查阅员没有这种决定的授予答 403 `OPERATOR_NOT_GRANTED`。
   不往库里多落行，可以反复跑；证据层级只记 S。

两个合成操作者，口令都是合成值 `syn-demo-password`——只配回环上的演示发行方，不是任何环境的密钥：

| 登录邮箱 | 授予（自 2026-01-01 生效，不设终点） |
|---|---|
| `syn-operator-config-01@syn-tenant-01.example.invalid` | 登记册配置写、主数据与运营查阅读、操作者接入管理（ADR-0363 决定四：演示租户的首个管理授予，`SYN-GRANT-DEX-ACCESS-ADMIN-01`，此后的操作者与授予可在管理台登）、运营决定（装载分配、终止参与、关段、建派送任务、有效时间判断、承运商首次有效收寄判断；复核完成、主动拒绝、授权处置、受控关闭、受控重开——委托侧这几种越过 Intake 的前提见表后说明；待识别重核——节点作业复核页上的「重核」；身份冲突处置——同一页上的「处置」；运输委托提交；订舱提交；履约段采用运输委托、取消运输委托、取消订舱；送站交接确认——依授权交付关系确认送站交接单的绑定；关务建案、提交授权确认、申报提交执行；派送重问——按派送待形成册批量重问与对单个（段，对象）补拍；外部资金事实采用、监管凭证登记——管理台手工采用的两类外部事实；解除履约段采用、运输收费发生项失效；声明与解除本公司自营）；作业事实登记，按作业范围给：演示网络各节点（收寄），华东场外揽收与新加坡尾程派送两个场外范围（运输履约各口），每个范围配一台合成设备（`data/access/04`） |
| `syn-operator-viewer-01@syn-tenant-01.example.invalid` | 主数据与运营查阅读 |

委托侧各种运营决定的授予只开门。权威串设了之后，越过 Intake 还要指名的对象在演示租户下查得到：复核完成、主动拒绝、
授权处置按委托标识查，受控关闭与重开按包裹查它当前`已接受`的委托（ADR-0183 决定一）；查不到与看不见同答 404
`SHIPMENT_REQUEST_NOT_VISIBLE`，没有这一种决定的授予才答 403 `OPERATOR_NOT_GRANTED`。本包只灌主数据、不造委托，所以只灌种子时打这几口看到的是
`SHIPMENT_REQUEST_NOT_VISIBLE`；`submit-one-shipment.sh` 落下一笔`已提交`委托之后，按委托标识寻址的口查得到它，受控关闭与
重开要等那一笔成了`已接受`才查得到。查得到之后，复核完成、主动拒绝、授权处置、受控关闭与重开按步骤 120 登的授予获准（`data/commercial/publish-operator-decision-authority.json`）。

配置员另持运营决定「运输收费发生项登记」（ADR-0207；`data/access/02` 的授予、`03` 的对照与 `data/governance/25` 的
权威区间各一行）。种子不登任何发生项：发生项是对已发生履约事实的一次采购判断，要等干线段的参与结束之后经
`POST /transport-fulfillment-charge-occurrence-registrations` 登记，登法见下面「数据故事」第 8 步的补记。
段已采用委托的，参与结束之后由派发进程自动形成，不必登（票 demo-chain-gaps/67，ADR-0218）。

配置员另持运营决定「容量预占」与「容量释放」两种（ADR-0203；`data/access/02` 的授予、`03` 的对照与
`data/governance/28`、`29` 的权威区间各两行）。种子不登任何预占：预占是为一个业务范围占住一个池的一段容量，由配置员
经 `POST /transport-fulfillment-capacity-reservations` 声明，释放经 `POST /transport-fulfillment-capacity-releases`，
登法见下面「数据故事」第 8 步的补记。

配置员另持运营决定「派送重问」（ADR-0230 决定四、七；票 demo-chain-gaps/70）：授予、对照与权威区间不在 `02`、`03` 与 `400` 那一节里，
另起 `steps/455-access-delivery-dispatch-reask.sh` 一节，数据是 `data/access/09`、`10` 与 `data/governance/45`。种子不登任何重问间隔：
那是租户取值，演示租户也不替自己选一个，到期重问（`{"scope":"DUE"}`）如实答 `REASK_CADENCE_NOT_CONFIGURED`；按册重问全部
（`POST /transport-fulfillment-delivery-dispatch-reasks`，`{"scope":"ALL","limit":50}`）与补拍
（`POST /transport-fulfillment-delivery-dispatch-triggers`）不看它。待形成的那几件在 `GET /transport-fulfillment-records?registry=delivery-dispatch-pending`。

配置员另持运营决定「解除履约段采用」与「运输收费发生项失效」两种（ADR-0232 决定一、四；票 demo-chain-gaps/57）：授予、对照与权威区间
另起 `steps/457-access-fulfillment-corrections.sh` 一节，数据是 `data/access/13`、`14` 与 `data/governance/49`、`50`。种子不解除任何采用、
不让任何发生项失效。指错了委托时的更正次序：先 `POST /transport-fulfillment-charge-occurrence-invalidations`（`occurrence`、链头的
`version`、`basis`）让这一段上按那份委托形成的发生项失效，再 `POST /transport-fulfillment-segment-commission-adoption-withdrawals`
（`segment`、`commission`、采用回显的 `generation`）解除采用，然后采用对的那一份（`afterGeneration` 填被解除的那一代）：再采用的门铃补形成自动从失效版本长出替代版本；人工重登
也只会答已存在。

配置员另持运营决定「运段自营声明」与「运段自营声明解除」两种：授予、对照与权威区间另起 `steps/515-segment-self-performance.sh` 一节，数据是
`data/access/60`、`61` 与 `data/governance/85`、`86`。种子不声明任何一段自营。本公司自己跑的段在运输页定
（`POST /transport-fulfillment-segment-self-performance-declarations`，`segment`、`basis`，上一代解除过再填 `afterGeneration`），
与采用委托二选一；解除走 `POST /transport-fulfillment-segment-self-performance-withdrawals`（`segment`、`generation`）。

配置员另持运营决定「手工登记集包」：授予、对照与权威区间另起 `steps/516-manual-consolidation-entry.sh` 一节，数据是 `data/access/62`、`63` 与
`data/governance/87`。种子不开任何袋子；开袋、装货、取出、封袋、拆封、关掉都在「网点作业 → 集包」照装袋单登。

配置员另持运营决定「订舱提交」（ADR-0202 决定一、五；`data/access/02` 的授予、`03` 的对照与 `data/governance/30` 那份运营决定
区间各一行），承运答复口另认合成干线承运商的集成客户端（`data/access/05`、`06` 各一行，`03` 的对照与 `data/governance/31` 那份
外部事实区间各一行）。种子不登任何订舱或答复：订舱要先有干线委托，订在 `data/transport/04` 物化登记的
`SYN-SCHED-SZX-SIN-DAILY/2026-10-21` 那一班上，再由合成干线承运商用自己的令牌答复，走法见
`docs/design/synthetic-demo-journey-script.md` 的第 3 步。

配置员另持运营决定「履约段采用运输委托」「取消运输委托」「取消订舱」三种（ADR-0204；`data/access/02` 的授予、`03` 的对照与
`data/governance/32`、`33`、`34` 的权威区间各三行）。种子不登任何采用或取消：采用要先有干线委托与干线段——段由 SZX 那一次交给
干线承运方的交接立起来，再经 `POST /transport-fulfillment-segment-commission-adoptions` 声明（段、委托、服务方）；取消经
`POST /transport-fulfillment-transport-commission-cancellations` 与 `POST /transport-fulfillment-booking-request-cancellations`。
走法同样见演示文档第 3 步。

配置员另持运营决定「送站交接确认」（ADR-0212 决定三；票 ps-external-mark-relations/12；`data/access/02` 的授予、`03` 的对照与
`data/governance/37` 的权威区间各一行）。送站交接单的开立、归入、关闭是作业事实登记面上的作业事实，各在铸造侧判自己那一种的准入
范围：`03` 里三行对照（能力 `WORK_FACT_REGISTRATION`，事实类型 `DELIVERY_HANDOVER_NOTE_OPENING` / `…_ASSIGNMENT` / `…_CLOSURE`，
对象范围 `SYN-PILOT-SCOPE/work-facts@v1`），`data/governance/39`、`40`、`41` 是对应的权威区间；收寄口不判准入，不在其中。种子不登任何
交接单：交接单在节点当场开立，走法见演示文档「送站交接单」一段。运营决定确认时问的授权交付关系是 `data/commercial/register-authorized-delivery.json`
那一条（合成交付方 `SYN-PARTY-DELIVERER-01` 替 `SYN-ACCOUNT-01` 送站）。

配置员另持运营决定「关务建案」「提交授权确认」「申报提交执行」三种（ADR-0227；票 product-strategy-boundary/18；`data/access/02` 的授予、
`03` 的对照各三行，`data/governance/42`、`43`、`44` 的权威区间由 `steps/460-customs-declaration-faces.sh` 登）。同一步还给演示申报单元
`SYN-UNIT-CN-EXPORT-DEMO-01` 登一份就绪判断（`data/customs/31`），不登授权：授权要由持授权确认授予的人逐次确认。种子不建任何案件或提交：
委托被接受之后，`IDP_PARCEL_API_BASE=… scripts/demo-seeds/declare-one-parcel.sh <包裹号>` 用配置员令牌依次打 `POST /customs-cases`、
`/customs-submission-authorizations`、`/customs-declaration-submissions`，末行打出案件号、提交版本号与首次尝试的结果——恒为
`REGISTERED_PENDING_SEND`：提交执行口不发送任何东西。包裹号取 `submit-one-shipment.sh`
末行那一个，委托要已成`已接受`（dispatch 跑过一拍）；没接受答 `PARCEL_NOT_ACCEPTED`。三口的权力分开授予，查阅员持哪一种都没有，三口都答
403 `OPERATOR_NOT_GRANTED`。证据只记 `S`。

发送归 dispatch（ADR-0342）：`steps/461-customs-declaration-channel.sh` 把演示单元的发送目标 `SYN-CHANNEL-CN-EXPORT` 登到本机的合成报关服务商（`data/customs/33`，
`http://127.0.0.1:19180/declarations`）。先 `go run ./scripts/demo-seeds/declaration-broker` 起它，dispatch 收到提交版本已形成就经它发出去，
服务商同步答已收、给一个消息号；没起它，dispatch 记「确知没发出去」照常续办，起了之后下一拍发出；久到重投预算用完，这一封就放弃了，要重灌或人工重放。接着
`IDP_PARCEL_API_BASE=… scripts/demo-seeds/send-one-declaration.sh <提交版本号>` 用合成报关服务商那台集成客户端
（`syn-integration-customs-broker-01`）送一份异步技术回执到 `POST /customs/technical-receipts`，末行打出尝试此刻的技术判断
`ACKNOWLEDGED`。parcel-api 要带集成客户端族三件参数（下面「集成客户端渠道」）。

配置员另持运营决定「外部资金事实采用」「监管凭证登记」两种（ADR-0236；票 demo-chain-gaps/140；`data/access/02` 的授予、`03` 的对照各两行，
`data/governance/46`、`47` 的权威区间由 `steps/470-manual-external-facts.sh` 登）。管理台收付款核销页的「采用资金事实」签（首版与更正）与关务
案件页的凭证登记签走的就是这两种：发向 `POST /settlement-external-funds-fact-manual-registrations`、`/settlement-external-funds-fact-correction-manual-registrations`
与 `/customs-regulatory-credential-manual-registrations`，服务端把登录的配置员记成那一版的提交方，册上「采用人」「登记人」两栏显示它。路径不带
`manual` 的三口仍归集成客户端族（合成银行与合成报关服务商，`data/access/05`、`06`），两族并存。种子里的资金事实与凭证照旧经受控 CLI 登入，那几行
两栏答「未记」。查阅员两种都没有，三口都答 403 `OPERATOR_NOT_GRANTED`。证据只记 `S`。

配置员另持运营决定「委托协议换版」（ADR-0231 决定三；票 demo-chain-gaps/88）：授予、对照与权威区间另起 `steps/475-access-commission-agreement-revision.sh`
一节，数据是 `data/access/11`、`12` 与 `data/governance/48`。种子不换任何委托的版：委托所凭的那一版被收尾（`steps/110` 只收尾种子里没有委托指名的
`v1`、`v2`）或没声明条件时，由运营人员经 `POST /transport-fulfillment-transport-commission-agreement-revisions` 指名后继与起用时刻；换版之后派发进程
对采用了这份委托的各段补形成实际履约发生项。采用晚于参与结束的段同样由采用那一笔的门铃补。补不成的那几件（未配置、协议未生效或已终止、缺采购
上下文）在 `GET /transport-fulfillment-records?registry=actual-fulfillment-unformed`。查阅员没有这一种，换版口答 403 `OPERATOR_NOT_GRANTED`。证据只记 `S`。

配置员另持运营决定「授权改路」（ADR-0284 决定一；票 docs-consistency/code/29）：授予、对照与权威区间另起 `steps/477-access-authorized-reroute.sh`
一节，数据是 `data/access/15`、`16` 与 `data/governance/51`。谁持有这一种是租户取值，这里登的是演示租户的。种子不作任何改路决定：复核在原计划失效后
形成的改路建议列在 `GET /route-reroute-suggestions`（管理台路由计划页「改路建议」一册），运营人员择一合格候选经 `POST /route-reroute-decisions` 决定。
查阅员没有这一种，决定口答 403 `OPERATOR_NOT_GRANTED`。证据只记 `S`。

配置员另持运营决定「释放拒收处理」（ADR-0293 决定三；票 docs-consistency/code/95），与授权处置是两种授予：授予、对照与权威区间另起
`steps/480-access-control-release-refusal-handling.sh` 一节，数据是 `data/access/20`、`21` 与 `data/governance/58`。种子不记任何释放拒收、不作任何
处理：册上的行由撤回、拒绝、授权处置等路遇到结算确定不受理时自己落，列在 `GET /control-release-refusals`（管理台「运单」的「占着的钱没放」），运维经
`POST /control-release-refusal-handlings` 核对后在结算侧释放或标记已处理。查阅员没有这一种，处理口答 403 `OPERATOR_NOT_GRANTED`。证据只记 `S`。

配置员另持运营决定「揽收尝试结果认定」与「派送尝试结果认定」（ADR-0297 决定二；票 docs-consistency/code/90），各是一种授予，与建派送任务、终止参与、承运商
首次有效收寄判断都分开：授予、对照与权威区间另起 `steps/481-access-attempt-result-confirmation.sh` 一节，数据是 `data/access/22`、`23` 与
`data/governance/59`、`60`。种子不记任何待确认、不作任何认定：待确认由一线设备报来的尝试自己落，列在 `GET /transport-fulfillment-records?registry=pending-attempt-result`
（管理台运输履约查阅页的数据口），复核人经 `POST /transport-fulfillment-pickup-attempt-result-confirmations` 与 `POST /transport-fulfillment-delivery-attempt-result-confirmations`
认定；执行方在作业事实面的后补（`/transport-fulfillment/offsite-pickup-attempt-result-corrections`、`/transport-fulfillment/delivery-attempt-result-corrections`）
走作业事实登记授予与在用设备，不需要这一节。查阅员没有这两种，认定口答 403 `OPERATOR_NOT_GRANTED`。证据只记 `S`。

配置员另持运营决定「节点监管协作承接」（ADR-0338 决定一；票 launch-wiring/04），按种类单列，与监管运输处置承接、送站交接确认都分开：授予、对照与权威区间另起
`steps/484-access-node-collaboration.sh` 一节，数据是 `data/access/28`、`29` 与 `data/governance/65`、`66`。节点现场登记协作执行事实走作业事实登记面
（`POST /node-operations/collaboration-executions`），不需要另一种操作者授予，要的是在用设备、作业范围授予与这一节登的事实类型 `NODE_COLLABORATION_EXECUTION`
的准入对照。种子不作任何承接、不登记任何执行事实。证据只记 `S`。

配置员另持四种结算运营决定（ADR-0339 决定一、二，ADR-0340 决定一、二）：「费用确认」发向 `POST /settlement-charge-confirmations`，点名一笔客户费用补拍确认；「对账单发布」发向 `/settlement-statement-publications`，列一期费用、报合计发布一张客户对账单；「供应商账单接收」发向 `/settlement-supplier-bill-receptions`，照来件录一份供应商账单并逐行裁决匹配；「审核应付」发向 `/settlement-supplier-bill-audits`，对一行形成审核应付。四种分开授予，授予、准入对照与权威区间由步骤 `510` 登（`data/access/34`、`35`，`data/governance/69`–`72`）；客户对账单争议另有两种（ADR-0354）：「登记争议」发向 `/settlement-statement-disputes`，照客户来电或来信代登记一项争议，「处理争议」发向 `/settlement-statement-dispute-resolutions`，核实后处理成接受、部分接受、拒绝或待复核，两种也分开授予、也由步骤 `510` 登（`data/governance/75`、`76`）；供应商账单另有一种「争议决定」（ADR-0357 决定二）：同一个审核口上把一段挂成争议、对争议再审要它，通过与拒绝仍要「审核应付」，再审两种都要，也由步骤 `510` 登（`data/governance/77`）；查阅员答 `403 OPERATOR_NOT_GRANTED`。确认与截单两口先过结算时点门，演示租户两个时点都采用了；登了日截周期，dispatch 在每天上海 18:00 截单时刻之后，把刚关上的那一期自动截成一张单。

单要一枚令牌：`scripts/demo-seeds/operator-channel/operator-token.sh <邮箱>` 打印访问令牌，末尾加 `claims` 打印两枚
令牌的载荷。它与管理台走同一个公共客户端、同一条 authorization_code + PKCE 流，管理台不必在跑。

- Dex 的状态只在内存：容器重启后，此前签出的令牌与刷新令牌全部作废，签名钥也换新。`parcel-api` 见到陌生 `kid`
  才重取公钥集，且两次取至少隔一分钟，所以 Dex 刚重启时新令牌可能先答 401，过一分钟再试即好。
- Dex 的版本钉在 `compose.yaml`，不用更新那一版的理由写在镜像那行的注释里。这一版不强制 PKCE：请求不带
  `code_challenge` 也放行，带了才核 verifier；管理台每次都带 S256。
- Dex 启动日志开头那一行 `failed to get signing algorithm … no signing key found` 是签名钥还没生成的那一瞬，紧跟着
  就是 `keys rotated`，不是故障。

## 组成

| 目录 | 入库通道 | 内容 |
|---|---|---|
| `data/commercial/` | `cmd/parcel-commercial publish` | 发布批：两份服务产品（各带交付条件）、接受前财务控制策略正文、接单规则包（五类规则正文+受理内容+收寄资格+时点锚+终局规则+资料修订允许）、客户合同（正文+受理前控制+合同委派+收紧交付条件）、结算政策（预付，六维范围对齐解析键）、两份供应商协议正文、价格规则（价格政策正文+口径）、信用政策、客户服务规则、三份授权规则（方向两份仍是壳，取消授权带正文） |
| `data/commercial/resolution-key-*.json` | `cmd/parcel-commercial register-resolution-key` | 消费方（parcel-shipment）的解析键登记 2 行（`SYN-ACCOUNT-01`、`SYN-ACCOUNT-02` 各一）：七项必需依据（含客户服务规则、接受前财务控制策略与信用政策）加结算三维——它不是商业权威发布，只是与发布共用一个 CLI。不把 `PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY` 列进键，闭包就不采用合同上绑的 `SYN-FIN-CONTROL-01`，受理前财务控制答策略未配置。不把 `CREDIT_POLICY` 列进键，闭包就不采用 `SYN-CREDIT-01`，信用检查答依据未配置。列了就必须带商业权限等级与费用类型两维，与 `SYN-CREDIT-01` 正文同值 |
| `data/commercial/register-products.json` | `cmd/parcel-commercial register-products` | 渠道产品两笔（末端标准由末端承运方直供；代理海运由承运代理一号卖、标称走末端承运方）+ 服务形态两笔（EXPRESS/ECON 均网络服务）+ 产品—渠道映射两笔：EXPRESS 配这两个渠道，ECON 显式登记「未配置」（该产品尚无可用渠道候选） |
| `data/commercial/register-reference-enablements.json`（`steps/090-commercial-reference-enablements.sh`） | `cmd/parcel-commercial register-reference-enablements` | 启用范围：演示租户启用国家 / 地区 CN、DE、HK、SG、US 与币种 CNY、HKD、SGD、USD，都自 2026-01-01 起。启用范围管住新登记——注册号类型、法人、往来单位与两种资料、结算政策、服务区域覆盖、价卡与金额参考序列、结算账户等三本结算册、仓的地址、商品申报资料、代收分户账里出现的国家与币种，登记那一刻得是本租户启用着的——所以排在 100 之前，网络、计价、结算各节都在它后面。启用哪些是租户取值，产品不给默认；这里是各节用到的那几个，合成取值，证据只记 S |
| `data/commercial/register-registration-number-types.json` | `cmd/parcel-commercial register-registration-number-types` | 注册号类型目录（ADR-0145 决定一）：身份层由演示租户显式采用 CN（统一社会信用代码）、SG（UEN）两份参考配置（ADR-0147，批文 `adopt` 格，依据格随之写成 `REFCFG-1:…@1`），资料层 CN、SG 各登一类 `SYN-` 合成税务登记号，另有一类 SG 资料层旧类型登记后停用，让目录状态的「已停用」有实例可显；资料层另按 ADR-0359 的参考表采用 CN 第 2 版的纳税人识别号与海关注册编码、SG 第 2 版的 GST 登记号、HK 的 BR No.、US 的 EIN 与 DE 的 VAT / IOSS / EORI（依据格 `REFCFG-1:…@2` 或 `@1`），供 800 步的跨境资料修订引用。产品本身不带任何国家 / 地区的目录条目：参考配置不采用就不进任何租户的目录 |
| `data/commercial/register-parties.json` | `cmd/parcel-commercial register-parties` | 参与方身份：业务参与方（含合成干线承运方 `SYN-PARTY-CARRIER-TRUNK-01`、合成末端承运方 `SYN-PARTY-CARRIER-LM-01`，供两份供应商协议引用）、关系、责任法人、客户账户 |
| `data/commercial/register-authorized-delivery.json` | `cmd/parcel-commercial register-parties` | 授权交付关系（`PAR-NET-17`，ADR-0212 决定一）：合成交付方 `SYN-PARTY-DELIVERER-01` 一个，加一条它替 `SYN-ACCOUNT-01` 送站的授权交付方关系，范围写 `customerAccount=SYN-ACCOUNT-01`、不收到节点，带批准即生效。相对方是该账户所属的 `SYN-PARTY-SHIPPER-01`，所以排在参与方身份之后。合成取值，证据记 `S` |
| `data/commercial/register-legal-entity-profiles.json` | `cmd/parcel-commercial register-legal-entity-profiles` | 法人资料（ADR-0145 决定三）：`SYN-LE-01` 两笔修订——修订 1 不带开票资料（按它生效的时段解析答「资料不全」），修订 2 自 3 月起补上开票抬头；注册地址在 `CN`，与法人身份层的注册国家一致，税号取目录里 `CN` 的资料层合成类型。排在参与方身份之后：资料引用已登记的责任法人 |
| `data/commercial/close-trunk-agreement-reissues.json` | `cmd/parcel-commercial register-version-closures` | 同起点退役两笔（ADR-0233 决定三）：干线协议 `SYN-SUPPLIER-TRUNK-CN-SG-01` 的 `v1` 让位给 `v2`、`v2` 让位给 `v3`（三版同一区间，后两版是同起点重发）。退役时刻取登记时刻，重跑以重放回答；此后指名 `v1`、`v2` 的协议核对答已终止，演示动线指名的 `v3` 不受影响。票 88 落地前不要收尾仍被在途委托指名的协议版本（第 8 节末） |
| `data/commercial/publish-rule-package-reissue.json`、`data/commercial/close-rule-package-reissue.json` | `cmd/parcel-commercial publish` 与 `register-version-closures`（步骤 111） | 快递接单规则包 `SYN-RULEPKG-01` 同起点重发 `v2`：照 `v1` 原样、只去掉正文里绑的合同 `SYN-CONTRACT-01`，成了快递产品的默认规则包，再按 ADR-0233 决定三把 `v1` 让位给 `v2`。规则包先找合同层、绑别家合同的两层都不进，`v1` 绑着合同 01 时 `SYN-ACCOUNT-02`、`-21`、`-22`、`-23` 的委托答无适用依据、停在受理之前。合成取值，证据记 S |
| `data/commercial/publish-credit-policy-reissue.json`、`data/commercial/close-credit-policy-reissue.json` | `cmd/parcel-commercial publish` 与 `register-version-closures`（步骤 115） | 信用政策 `SYN-CREDIT-01` 同起点重发 `v2`，额度由 500000 调到 20000000（分），再按 ADR-0233 决定三把 `v1` 让位给 `v2`：一票三十来箱的 FBA 货件按演示售价卡两万多元，旧额度下信用检查答额度不足（票 declared-goods-lines/08）。`v2` 单放一份批而不并进首发那份，首发批的逐项回显被受控发布口的测试逐字钉着。合成取值，证据记 S |
| `data/commercial/publish-fba-product.json`、`data/commercial/close-fba-contract-reissue.json`、`data/commercial/register-products-fba.json` | `cmd/parcel-commercial publish`、`register-version-closures` 与 `register-products`（步骤 116） | FBA 头程（票 declared-goods-lines/12，ADR-0376）：服务产品 `SYN-PROD-CN-SG-FBA`（交付条件照快递产品）；它自己的接单规则包 `SYN-RULEPKG-FBA-01`——壳指名该产品，适用组在 `SYN-RULEPKG-01` 那几组之外加「必要资料」，`CROSS_FIELD_CONDITION` 一类引用 `REFCFG-1:parcel-shipment/submission-conditions/FBA-HEADHAUL@1`（决定一），其余类别同快递规则包；按产品的客户服务规则 `SYN-SERVICE-RULE-FBA-01`（解析键要它，指名快递产品的那条对 FBA 不适用）；客户合同 `SYN-CONTRACT-01` 同起点重发 `v2`、壳与正文都不再指名规则包（决定三，票 11），结算政策 `SYN-SETTLEMENT-PREPAID-01` 随之重发 `v2`——正文指名合同版本（ADR-0080）；两份 `v1` 按 ADR-0233 决定三让位给 `v2`；产品—渠道映射 `SYN-MAP-CN-SG-FBA-01` 的渠道引用同快递产品。FBA 产品的售价卡另由步骤 170 登（见 `price-card-cn-sg-fba.json` 那一行）。单放一份批的理由同步骤 115。合成取值，证据记 S |
| `data/commercial/publish-operator-decision-authority.json` | `cmd/parcel-commercial publish`（步骤 120） | 操作者决定的商业授权：授权规则 `SYN-AUTH-MANUAL-REVIEW-01`、`SYN-AUTH-ACTIVE-REJECTION-01`、`SYN-AUTH-CONTROLLED-CLOSURE-01`、`SYN-AUTH-REOPENING-01`、`SYN-AUTH-AUTHORIZED-DISPOSITION-01` 各带一条授予（动作 × 产品等级 `OPERATION_DECISION_HOLDER`，法人 `SYN-LE-01`、范围 `SYN-SCOPE-01`）。操作者办人工复核、主动拒绝、授权处置、受控关闭、重开时商业权威按它们裁定：范围内一条授权规则都没有答授权规则未配置，有规则而缺这一种动作答未获授权；放不放行是租户取值，这里是演示租户的合成取值 |
| `data/commercial/register-approval-duty-rule.json` | `cmd/parcel-commercial register-approval-duty-rule` | 商业发布审批职责规则（`PAR-COM-18`，ADR-0362）：演示租户一条合成取值——录入者与批准者可为同一主体、不要求等级；不登时管理台的批准一律答未配置 |
| `data/commercial/publish-buy-direction.json`（`steps/145-commercial-buy-direction.sh`） | `cmd/parcel-commercial publish` | 买入方向（步骤 145，排在计价登记 150 之前）：价格规则 `SYN-PRICE-RULE-CN-SG-BUY` v1 方向 `BUY`，方案引用已有的成本方案 `SYN-PLAN-CN-SG-COST-01`，不写金额、不写口径；授权规则 `SYN-AUTH-COST-DIR-01` v2 指名这份规则。首发批里的 v1 仍是壳，壳上指名服务产品，价卡入册前的方向核对读不出买入。v2 单放一份批，首发批的逐项回显不被这一笔改动。合成取值，证据记 S |
| `data/pricing/` | `cmd/parcel-pricing-register` | 两张价卡（SELL 首重续重 / BUY 重量段）+ 两条参考序列（燃油、汇率）+ 一条参考复核职责规则（演示租户要求复核者不同于登记者、不要求授予，是租户取值；人工复核按它判，没登时答未配置，所以在复核之前登，ADR-0262）+ 两份序列复核 + 一份分区参考目录与其复核（不复核不在用，ADR-0099 / ADR-0109）；售价卡绑燃油序列与这本分区目录，成本卡也绑这本分区目录（票 demo-chain-gaps/43，同样就地改 v1）；两张卡都声明金额取整（合计点 0.01 CNY 四舍五入），成本卡这一格是就地改 v1，不另发 v2（两版同时在用，在用解析答适用冲突）——由 `seedgen` 生成，勿手改 |
| `data/pricing/charge-codes/`（`steps/150-pricing.sh` 先登，再登价卡） | `cmd/parcel-pricing-register -kind charge-code` | 计价费用代码目录 7 项：演示各张价卡用到的码（`BASE_FREIGHT` 基础运费、`FUEL_SURCHARGE` 燃油附加费、`REMOTE_AREA_SURCHARGE` 偏远地区费、`REMOTE_AREA_EXTENDED_SURCHARGE` 偏远地区费（二档）、`OVERSIZE_SURCHARGE` 超尺寸费、`OVERWEIGHT_SURCHARGE` 超重费、`RESIDENTIAL_DELIVERY_SURCHARGE` 住宅派送费）。价卡的登记、预览与发布只收目录里有的码，所以排在价卡之前；内置的 `MINIMUM_CHARGE` `MAXIMUM_CHARGE` 不登。仓储计费方案用的三个码（`INBOUND_PIECE` `STORAGE_FREE` `STORAGE_PIECE`）由 `warehousewalk` 在登方案前登。名称是演示租户的合成取值，证据只记 `S` |
| `data/pricing/` 里的 `price-card-cn-sg-full.json`、`reference-catalogue-zone-cn-sg-full*`、`reference-catalogue-remote-tier-cn-sg*`、`reference-series-fuel-full*`（`steps/160-pricing-full-card.sh`） | `cmd/parcel-pricing-register` | 完整售价卡 `SYN-PLAN-CN-SG-FULL-01` v1，范围 `SYN-SCOPE-02`（SELL，CNY，每件计收）：与动线用的 `SYN-SCOPE-01` 不重叠，评价按范围选卡，所以演示动线的评价与客户费用金额不变，计价试算页范围填 `SYN-SCOPE-02` 才选到它。基础运费的首重续重价与体积重规则照 v1 抄，其上四项附加费：燃油（基础运费乘燃油序列 `SYN-SERIES-FUEL-FULL-01` 当期费率，卡上折扣系数 1）、偏远（按偏远档位，T1 收 12、T2 收 28 CNY，同一互斥组至多一档）、超尺寸（最长边超过 100 厘米或长加围超过 300 厘米，35 CNY）、超重（实重超过 20 千克，25 CNY；与超尺寸同组同级，两者并存取较高者，即 35），金额逐行取整再合计。绑两本目录：分区目录 `SYN-CAT-ZONE-CN-SG-FULL`（目的前缀 018、098、238、627、638，比 v1 绑的那本多出三个偏远前缀，否则偏远前缀落分区未解析）与偏远档位目录 `SYN-CAT-REMOTE-TIER-CN-SG`（Sentosa 098 与大士 638 为 T1，裕廊岛 627 为 T2；市区 018、238 登成 T0，T0 没有规则按它收费——绑了档位目录的卡，邮编在目录里查不到一律待判断，不当作不偏远，ADR-0109）。燃油序列另登一条：`SYN-SERIES-FUEL-01` 的取值 0.12 等不是百分点，引擎读作 0.12%，没有哪条规则用过它所以一直没被发现，这张卡的序列取值是 12、13.5、11（百分点）。偏远一档与二档各是一条规则、各一个费用代码（`REMOTE_AREA_SURCHARGE`、`REMOTE_AREA_EXTENDED_SURCHARGE`）：一张卡里同一费用代码只能出现一条附加费规则，而这张卡成形时附加费价表只按分区与计价重量查档、读不到偏远档位（引擎现已能按偏远档位查附加费价表，写法见完整价卡三）。超重读实重——这张卡落成之时评价器还不把体积重与计价重量填进判定特征，之后补上了（ADR-0347），按计价重量收超重费、另带住宅派送费的写法见 `SYN-PLAN-CN-SG-FULL-02`（下一行），这一张一字不动。**住宅派送费这张卡没有做**：落成之时计价输入快照不带地址性质，现已有输入与独立的特征槽（见 `SYN-PLAN-CN-SG-FULL-02`）。**最低收费这张卡没有做**：它成形时引擎没有对单票合计设下限的结构，现已有（见完整价卡三）。卡上的金额、门槛与系数都是演示租户的合成采用值，证据只记 `S`，不是产品默认；种子用 `seedgen` 重生成，既有各份逐字节不变 |
| `data/pricing/` 里的 `price-card-cn-sg-full-02.json`（`steps/161-pricing-full-card-address-nature.sh`） | `cmd/parcel-pricing-register` | 第二张完整售价卡 `SYN-PLAN-CN-SG-FULL-02` v1，范围 `SYN-SCOPE-03`：由 FULL-01 复制，基础运费、体积重、燃油、偏远、超尺寸、金额取整与两本目录、燃油序列的绑定逐项相同，改两处（都是引擎补上能力之后才写得出的，ADR-0347）：**超重费按计价重量**（`CHARGEABLE_WEIGHT`，包裹自身的、按 0.5 千克进位之后的重量，不含条件最低计价重量的抬高）超过 20 千克触发，而不是实重——实重 5 千克、尺寸折出 24 千克体积重的轻泡件收超重费；**多一条住宅派送费**（`RESIDENTIAL_DELIVERY_SURCHARGE`，收件地址性质为住宅加收 6 CNY，独立计收、不进任何互斥组）。地址性质与偏远档位是两个独立维度，同一票既是住宅又在偏远档位时两笔都收；试算页的「收件地址性质」下拉不选时，这张卡点名缺项（输入不全），不套默认住宅或商业。价表、重量策略与费率行另起标识（`…FULL-02`、`…FULL2-Z1/Z2`），目录与燃油序列绑 160 一节登记并复核的那几份，所以本节排在 160 之后。包裹受理一侧今天没有结构化的地址性质，这张卡的**正式评价**会如实待判断，演示动线不用它；证据只记 `S`，种子用 `seedgen` 重生成，既有各份逐字节不变 |
| `data/pricing/` 里的 `price-card-cn-sg-full-03.json`（`steps/165-pricing-full-card-minimum-and-tier.sh`） | `cmd/parcel-pricing-register` | 完整售价卡三 `SYN-PLAN-CN-SG-FULL-03` v1，范围 `SYN-SCOPE-04`（SELL，CNY，每件计收），演示两处新机制（ADR-0348）：**偏远一条规则一个费用代码 `REMOTE_AREA_SURCHARGE` 按档位查附加费价表**（T1 收 12、T2 收 28，T0 市区触发条件不成立不收；完整价卡一因价表读不到档位而只能一档一条规则、各占一个费用代码），以及**单票合计最低收费 120.99 CNY**（评价在各行收齐后、合计取整前施加：低于下限补一条 `MINIMUM_CHARGE` 补差行，金额是差额，各行相加仍等于合计；恰好等于下限不补，解释里如实记「等于下限」）。基础运费的首重续重价、体积重规则、燃油、超尺寸与超重照完整价卡一抄，绑 `steps/160` 已登记并复核的同一批分区目录、偏远档位目录与燃油序列，不另登。下限取完整价卡一「小件市区」一票（2 kg，基础运费 109 加燃油 11.99）的合计，好让「刚好等于下限」有一票真能造出来的包裹；基础价最低一档合计也有 61.05，造不出低于 30 的合计，所以不用 30。它落在金额取整进位单位 0.01 的整数倍上，这是卡声明金额取整时的必要条件。最高收费机制已随产品发布并有单元用例，演示卡不加。因带新结构，这张卡的规范化版本是 `PPC-6`；FBA 头程售价卡带适用服务产品，写 `PPC-7`（见 `price-card-cn-sg-fba.json` 那一行）；其余各份仍是 `PPC-5`；种子用 `seedgen` 重生成，既有各份逐字节不变。登记 `PPC-6` 的卡要部署开关 `IDP_PARCEL_PRICING_REGISTER_NEWER_CANONICALIZATION=true`（ADR-0352），开关只在登记较新规范化版本价卡的步骤上、只对那一次 CLI 调用设，登基础版的步骤不设。卡上的金额、门槛与系数都是演示租户的合成采用值，证据只记 `S`，不是产品默认 |
| `data/pricing/` 里的 `price-card-cn-sg-fba.json`（`steps/170-pricing-fba-card.sh`） | `cmd/parcel-pricing-register` | FBA 头程售价卡 `SYN-PLAN-CN-SG-FBA-01` v1（票 declared-goods-lines/17，ADR-0382），范围 `SYN-SCOPE-01`（SELL，客户费用，CNY），**适用服务产品 `SYN-PROD-CN-SG-FBA`**：与同范围那张不声明产品的 `SYN-PLAN-CN-SG-01` 并存，选卡指名优先——申报 FBA 产品的委托由它计价，其余产品照旧由那一张计价，两张不成适用冲突，结算账户照旧只采用这一个范围。价表与快递卡刻意不同：按公斤单价 Z1 24、Z2 21 CNY，不收首重；体积重按 6000 折、计费重整公斤进位；没有固定附加费规则，也不绑燃油序列。接受前估价与正式 SELL 评价都逐件评价，所以这张卡逐箱计价——头程整票汇总计费重的卖法今天写不进售价（ADR-0382 越权风险点 8）。绑 150 一节已登记并复核的分区目录 `SYN-CAT-ZONE-CN-SG`，金额取整同快递卡，费用代码沿用 `BASE_FREIGHT`（结算的费目映射按费用代码配，不另登）；方向授权照演示其余售价卡引 `SYN-AUTH-PRICE-DIR-01`：那份授权挂的价格规则 `SYN-PRICE-RULE-CN-SG` 正文指名的是 `SYN-PLAN-CN-SG-01` 与快递产品，计价只引授权、从不解析，所以这张卡的引用背后没有一份指名 FBA 卡的价格规则——引得进来不等于授权覆盖了它。带适用产品的卡写规范化版本 `PPC-7`，登记要部署开关（ADR-0352），这一步只对这一次 CLI 调用设它。单价与口径都是演示租户的合成采用值，证据只记 `S`；种子用 `seedgen` 重生成，既有各份逐字节不变 |
| `data/network/` | `cmd/parcel-network-register` | 稳定定义由演示租户显式采用参考配置 `network-routing/network-catalog/SYN-CN-SG@1`（ADR-0147，登记行 `adopt` 格，依据格随之写成 `REFCFG-1:…@1`）：4 节点、3 连接、1 线路（三段成本依据引 BUY 卡）、2 服务区（CN 收寄 / SG 交付覆盖）、7 份日历（4 节点的处理时长与截单、3 连接的衔接缓冲）、1 路由策略（成本单维）；上海枢纽修订 2 是采用后的租户修订，依据换成租户自己的。四个节点各登一个中文显示名称（上海枢纽、深圳口岸站、新加坡枢纽、新加坡末端站，ADR-0353）：名称是租户取值，参考配置不带，由采用行随行给出、修订 2 照登同一个；首版就带，所以存量演示库要 `seed.sh --reset` 重灌才有名称（在旧库上重跑撞同一版本号）。名称与编码都是合成的，证据只记 `S`。路由策略修订 2 同样是租户修订，补上参考配置装不下的冻结形态：剩余段数，剩余不超过一段即冻结（`23-route-strategy-cn-sg-v2.json`）。另直接登记 1 条台风停运调整与 1 行自动改路事实（判断键对齐 `SYN-ACCOUNT-01` 与 `SYN-RS-CN-SG-01`，不是一笔已受理委托的运行时产物），以及演示线路各段的段计价区域（`22-leg-pricing-zones-cn-sg-v1.json`，ADR-0189；每段登 `Z1`，是租户取值。成本卡自票 demo-chain-gaps/43 起绑了分区目录，区由包裹邮编路线经目录读出，这三行不再被读，只留作段计价区域登记那一路的演示行）。产品本身不带任何网络：参考配置不采用就不进任何租户的目录 |
| `data/network-last-mile/`（`steps/205-network-last-mile.sh`） | `cmd/parcel-network-register` | 只做尾程的演示网络：本地服务区 `SYN-AREA-SG-LOCAL` v1（覆盖 SG 邮编前缀 `73`，新加坡末端站同时是它的收寄与交付节点）、单节点线路 `SYN-LINE-SG-LM-01` v1（`sole_node` 指名末端站、不带连接，交付段成本依据挂段号 0、引 BUY 卡 `SYN-PLAN-CN-SG-COST-01/v1`）、交付段的段计价区域 `Z1`。复用 `data/network/` 已采用的末端站与它登了派送时长的日历修订 2，不另建节点。SG 本地一单（寄收件都在 `73` 前缀下）经生产装配得到候选 `SYN-LINE-SG-LM-01@1`：零段节点间段、一段交付段，终点引覆盖收件地的全部区域版本（本地区与采用的 SG 全境区并列），它是唯一合格候选；CN→SG 干线因始发不覆盖 SG 出局。成本待判断：BUY 卡绑的分区目录 `SYN-CAT-ZONE-CN-SG` 没有 `73→73` 的行，要出价是租户给目录补行（租户取值，本包不代填）。三份放在单独目录是因为 `cmd/parcel-dispatch` 的接线取证整目录登记 `data/network/` 并钉死 CN→SG 恰一条候选。前缀、编码与依据都是合成值，证据只记 `S` |
| `data/network-fba-line/`（`steps/206-network-fba-line.sh`） | `cmd/parcel-network-register` | 按产品圈的演示线路：直飞连接 `SYN-CONN-SHA-SIN` v1（上海枢纽 → 新加坡枢纽，Asia/Shanghai）、它的衔接缓冲 720 分钟、线路 `SYN-LINE-CN-SG-FBA-01` v1（两段：直飞连接接已采用的 `SYN-CONN-SIN-LM`；**适用范围只登服务产品 `SYN-PROD-CN-SG-FBA`**；两段的成本依据都引 BUY 卡 `SYN-PLAN-CN-SG-COST-01/v1`）与两段各 `Z1` 的段计价区域。不另登路由策略：没有指名 FBA 产品的策略，取服务目的通用的 `SYN-RS-CN-SG-01`。申报 FBA 产品的委托在它与采用的三段干线之间比价，同一张卡下两段合 17000 分、三段合 25500 分（2.5 千克、Z1 的那一件），选直飞线；别的产品的委托候选里没有它。复用已采用的三个节点与末端日历修订 2。放在单独目录的理由同 `data/network-last-mile/` 那一行。编码、缓冲与依据都是合成值，证据只记 `S`；存量演示库把 `steps/206-network-fba-line.sh` 与 `steps/760-transport-fba-line.sh` 两节的命令都补登一遍即可，不必重灌；只登前一节，FBA 的包裹会选上直飞线却没有班可接 |
| `data/transport-fba-line/`（`steps/760-transport-fba-line.sh`） | `cmd/parcel-transport-register schedule-template` | FBA 直飞线的周期安排 11 份。直飞 `SYN-SCHED-SHA-SIN-DIRECT-<HHMM>` 走 `SYN-CONN-SHA-SIN`，当地（Asia/Shanghai）00:30、06:30、12:30、18:30 出发，历时 330 分钟，各声明重量 5000 KG、件数 1000 PCS：这一段的窗口长 720 分钟，一班接得住起点落在它出发前 390 分钟里的窗口，四班相隔 360 分钟，整天铺满。穿梭 `SYN-SCHED-SIN-LM-SHUTTLE-<HHMM>` 走 `SYN-CONN-SIN-LM`，当地（Asia/Singapore）08:00、09:30、11:00、12:00、18:00、19:30、20:00 出发，历时 30 分钟、容量同 `data/transport/` 的穿梭：照今天的日历推，走直飞线的包裹从新加坡枢纽开出只落在当地 22:00 到次日 16:00（上海枢纽 18:00 截单、处理 240 分钟，加直飞缓冲 720 分钟与新加坡枢纽处理 360 分钟），其中 06:30–12:00 是 `data/transport/` 的穿梭接不住的，前四班补它；后三班补 16:30–20:00，今天没有包裹落到那一段，补上是为了整天不留空档——上海枢纽的截单或处理时长一改，落点就会移过去。`cmd/parcel-transport-register` 的用例逐分钟核这两条连接整天有班可接，班期与历时读登记行，缓冲读参考配置与 `data/network-fba-line/` 的登记行，留出空档即红；在 `data/network/` 里给连接另登一版缓冲它读不到，要重算。放在单独目录是因为 `data/transport/` 每一份的连接都要对得上参考配置。都是合成值，证据只记 `S` |
| `data/customs/` | `cmd/parcel-customs-register` | 十二册 42 份：就绪与授权（第三单元先就绪再撤销就绪；第二单元只撤授权；演示申报单元 `SYN-UNIT-CN-EXPORT-DEMO-01` 只登就绪，授权走 `/customs-submission-authorizations`，ADR-0227）、解释规则（含一次换版）、义务目录+两项（已了结/已承接）、门禁目录+判断（含一份只登目录的空清单格）、建案要求两向（要求/显式不要求）、口岸目录（SZX 含一次换版 + SIN）、申报路径两向（CN 出口 / SG 进口）、监管凭证两版（一版写明次数额度、一版来源未提供额度）、税费付款协作两格（核定税费 / 明确无需付款）、节点关务区域四份（上海枢纽、深圳口岸在 `SYN-ZONE-CN`，新加坡枢纽与末端在 `SYN-ZONE-SG`；ADR-0206，租户取值）。申报通道一份（演示单元的发送目标登到本机合成报关服务商，不带凭据；ADR-0342，租户取值）。税费付款核对不在包内，见已知边界 |
| `data/visibility/` | `cmd/parcel-ve-register` | 里程碑映射、分诊规则、通知策略（跟着异常披露规则那一版）、可索赔范围、代提名单两格（一格空名单）、披露策略两版（v2 起 `SYN-ACCOUNT-01` 的终局展示，票 demo-chain-gaps/97）、异常披露规则、冲突信号规则、索赔材料收讫两笔（照片留下、发票收讫后撤销）、出发门禁阻断信号规则（票 demo-chain-gaps/33） |
| `data/collection/` | `cmd/parcel-collection-register` | 一条 COD 指令走全程（渠道报收、银行短收——到账的证据引用是结算已采用且整条认作代收本金的外部资金事实 `SYN-COD-FUNDS-BANK-01`，由 `data/settlement/09`、`10` 先采用并认作、`steps/340-…` 先灌（ADR-0274、ADR-0330）、认可的协议抵扣落进已抵扣、余下的短款、清分进应付客户）+ SGD 分户账只开立；CNY 账两笔回汇批次（已归集 / 已交出汇付主张），SGD 账无批次 |
| `data/settlement/` | `cmd/parcel-settlement-register` 的 `settlement-account` / `external-funds-fact` / `funds-mapping` / `pre-acceptance-estimate-adoption` / `sell-billing-moment-adoption` / `fee-item` / `fee-item-mapping` / `buy-evaluation-trigger` / `charge-confirmation-condition` / `charge-attribution` / `statement-arrangement` / `settlement-moment` / `statement-cycle` / `supplier-payable-account` / `supplier-audit-authority` / `audit-escalation-ceiling` | 结算账户登记册（ADR-0158）1 行：货主 `SYN-PARTY-SHIPPER-01` 在法人 `SYN-LE-01` 下的 CNY 应收账户 `SYN-SETTLEMENT-ACCOUNT-01`，结算政策 `SYN-SETTLEMENT-PREPAID-01`，责任依据是该政策所引的客户合同 `SYN-CONTRACT-01`。五维照发布批里那份结算政策的正文配，受理前财务控制的作用域经它找到账户。另有一笔合成收款 `SYN-FUNDS-RECEIPT-01`（200.00 CNY）映射到该账户（ADR-0182），金额只盖这一件的试算合计，不是生产默认。受理前估价采用册（ADR-0179 决定五）1 行：这一户采用「逐件 SELL 试算合计」（`PER_PARCEL_SELL_TRIAL_SUM`），计价范围 `SYN-SCOPE-01`，与售价卡 `SYN-PLAN-CN-SG-01` 的范围同值，估价按它解析在用售价卡。SELL 计费时点采用册（ADR-0190 决定三）1 行：这一户在「有效网络收寄已采用」那一拍发起 SELL 评价，计价范围同上。费用项目目录 2 项（`31`、`32`）：`SYN-FEE-ITEM-FREIGHT-01` 叫「运费」、`SYN-FEE-ITEM-TRUNK-COST-01` 叫「干线运输成本」，映射与 BUY 触发只收目录里有的编码，所以排在它们之前。费用项目映射（决定五）2 行：基础运费与偏远附加都映到 `SYN-FEE-ITEM-FREIGHT-01`，是 SYN 简化。售价卡声明了金额取整（总额，0.01 CNY，四舍五入），结算由评价形成客户费用时要这一格。BUY 触发册（ADR-0164、ADR-0208）1 行：原因 `ACTUAL_FULFILLMENT` 采用「发生项形成」，费用项目 `SYN-FEE-ITEM-TRUNK-COST-01`；干线实际履约发生项一形成就发起 BUY 评价，主要范围取发生项上干线协议 `SYN-SUPPLIER-TRUNK-CN-SG-01/v1` 的商业范围 `SYN-SCOPE-01`。别的原因不登，形成了答未配置。另有一笔合成银行到账 `SYN-COD-FUNDS-BANK-01`（1400.00 CNY，`09`）整条认作代收本金（`10`，映射目标就是事实自己）：这笔钱是替客户保管的 COD 本金，不进任何客户应收作用域的入账余额，也不核销；代收与清分登记那条 COD 指令的银行到账时按它的引用读回（`steps/340-…` 先于 `steps/350-collection.sh`）。确认与对账（步骤 `510`，ADR-0336、0339、0340）：运费项目 `SYN-FEE-ITEM-FREIGHT-01` 按「有效交付已终局」确认、按确认日归属；`SYN-SETTLEMENT-ACCOUNT-01` 的对账安排是上海时区 18:00 截单、日截周期自 2026-10-27 起；确认与截单两个时点都采用。干线承运商 `SYN-PARTY-CARRIER-TRUNK-01` 在 `SYN-LE-01` 下的 CNY 应付账户 `SYN-SETTLEMENT-ACCOUNT-CARRIER-TRUNK-01`（演示简化：结算政策那一格引干线供应商协议 `SYN-SUPPLIER-TRUNK-CN-SG-01`、责任依据引它的当前版 `/v3`——演示租户没有单立供应商侧的结算政策，账户册只存引用、不解释）、审核人是配置员（审核授权登的是操作者：本地发行方加配置员的主体标识）与越权升级上限 1 万元。配置员另持费用确认、对账单发布、供应商账单接收、审核应付四种运营决定（`data/access/34`、`35`，`data/governance/69`–`72`） |
| `data/access/` | `cmd/parcel-access-register` 的 `operator-register` / `operator-grant` / `operator-name` / `admission-scope-mapping-register` / `device-register` / `integration-client-register` / `integration-client-grant` / `customer-client-register` / `customer-client-grant` | 操作者册（ADR-0100 决定二第三条）：合成操作者主体绑演示租户，各自持有哪些授予以上面「操作者渠道」一节的授予表为准，这里不另列；`51`、`52`（`steps/491`，配 `data/governance/81-*`）是面单交易经办与渠道结果录入两种运营决定的授予、准入对照与权威区间，管理台面单页「经办」签的六口靠它们；`53`（`steps/492`）是两位操作者的数据可见范围授予，客户账户与仓两类都是「全部」（引用 `*`）——没授不是全部，没有这几笔，配置员读委托答不可见、仓册列表为空，演示动线停在「等 dispatch 接受」；两位合成操作者各登一个姓名（`data/access/50`，写的是角色名「演示主管」「演示查阅员」，不是真人的名字）；主体是演示发行方 Dex 给 `operator-channel/dex.yaml` 里静态用户真签出的 `sub`，换发行方就按新发行方的标识另登一批。另有演示租户的准入范围对照（ADR-0180 决定一、二）：各（能力、事实类型）的生产写落在哪个治理对象范围，与 `data/governance/` 里本产品的权威区间配上，运营决定与外部事实各口才越得过准入范围。`04-devices.json` 是作业事实各口用的合成设备，每台绑一个作业范围，与配置员的作业事实登记授予一一对上。`05`、`06` 是集成客户端族：合成报关服务商、合成银行与合成干线承运商各一台（干线承运商的来源身份是 `SYN-PARTY-CARRIER-TRUNK-01`，只授承运订舱答复），主体是演示的集成客户端发行方签出的 `sub`，授予按事实类型给。`07`、`08` 是首方客户族：合成货主系统一台绑 `SYN-ACCOUNT-01`，主体是同一只发行方签出的 `sub`，授予按客户面能力给——委托提交，与送站预报的提交、撤回（票 ps-external-mark-relations/09），送站交接确认（票 ps-external-mark-relations/12），客户追踪视图查阅（票 demo-chain-gaps/96，查阅不判准入、`03` 不登它的对照）；预报两口与送站交接确认在铸造侧判准入，`03` 里登了它们的对照（能力 `CUSTOMER_COMMAND`，事实类型取能力词，对象范围 `SYN-PILOT-SCOPE/customer-commands@v1`），`data/governance/35`、`36`、`38` 是对应的权威区间。`03` 另有作业事实登记面交接单三种事实的对照（`data/governance/39`、`40`、`41`）。`38` 是同一台合成货主系统按运单号查询那一口的授予（`CUSTOMER_SHIPMENT_TRACKING_QUERY`，票 document-numbering/12；查询不判准入，不登对照） |
| `data/transport/` | `cmd/parcel-transport-register schedule-template` | 周期安排登记册（ADR-0201）：`01`–`03` 是演示网络每条连接各一份按日运行的周期安排——`SYN-SCHED-SHA-SZX-DAILY`（`SYN-CONN-SHA-SZX`，当地 22:00 出发、历时 600 分钟，Asia/Shanghai）、`SYN-SCHED-SZX-SIN-DAILY`（`SYN-CONN-SZX-SIN`，10:00、300 分钟，Asia/Shanghai）、`SYN-SCHED-SIN-LM-DAILY`（`SYN-CONN-SIN-LM`，07:00、90 分钟，Asia/Singapore），服务范围都是 `SYN-SCOPE-01`。方向的连接代码与起讫节点取演示网络参考配置，时区取该连接的业务时区；出发时刻与历时是合成分钟数，不是任何线路的真实班期。具体班次不预生成：准备评估时按日期物化，或经 `schedule` 命令 / `POST /transport-fulfillment-transport-schedule-registrations` 按运行日期显式登记 |
| `data/transport/04-materialized-schedule-szx-sin.json` | `cmd/parcel-transport-register schedule` | 逐维容量与容量池（ADR-0201 决定三，票 demo-chain-gaps/17）：上一行三份周期安排各声明重量（KG）与件数（PCS）两维硬上限——`SHA-SZX` 20000 / 4000、`SZX-SIN` 5000 / 1000、`SIN-LM` 1500 / 300，都是合成值，不是任何车辆或舱位的真实载量。这一份按固定合成日期 2026-10-21 显式物化登记干线一班 `SYN-SCHED-SZX-SIN-DAILY/2026-10-21`，随之建两池 `…/2026-10-21/WEIGHT` 与 `…/2026-10-21/PIECES`，`GET /transport-fulfillment-records?registry=capacity-pool` 列出它们。另一维的池经 `capacity-pool` 命令或 `POST /transport-fulfillment-capacity-pool-registrations` 登在已登记的班次上，池身份由（班次、维度）派生 |
| `data/node-operations/01-pre-advice-window-syn-tenant-01.json` | `cmd/parcel-node-operations-register -kind pre-advice-window` | 预报有效时窗册（ADR-0212 决定二末项，`PAR-NET-18`）1 行：演示租户 `SYN-TENANT-01` 提前 1440 分、宽限 720 分，2026-01-01 起不设终点，登记依据 `SYN-BASIS-PRE-ADVICE-WINDOW-01`。合成取值，不是任何租户的预报惯例；同一行也可经 `POST /node-operations-pre-advice-window-registrations` 登记。没有这一行，凭预报的交付范围核对态答未配置 |
| `data/document-numbering/01-numbering-time-zone-syn-tenant-01.json`（`steps/050-document-numbering-time-zone.sh`） | `cmd/parcel-document-numbering-register -kind time-zone` | 单据编号时区（ADR-0355 决定七）1 版：演示租户 `SYN-TENANT-01` 取 `Asia/Shanghai`，2026-01-01 起。租户取值、产品不给默认，这一版是合成取值，证据只记 `S`；同一版也可经 `POST /document-numbering/time-zone-registrations` 登记。不登任何租户模板，各类单据用产品默认模板。排在开立单据的各节之前：没有这一版，开立方没有业务时区的单据（委托、异常案件等）开立不带单据号 |
| `data/transport/05-schedule-template-sha-szx-express-1200.json`、`06-…-2000.json` | `cmd/parcel-transport-register schedule-template` | 上海→深圳快线（票 demo-chain-gaps/18）：`SYN-SCHED-SHA-SZX-EXPRESS-1200` 与 `-2000`，同走 `SYN-CONN-SHA-SZX`，当地 12:00、20:00 出发、历时 240 分钟，各声明重量 3000 KG、件数 600 PCS（合成值）。计划段窗口随提交时刻移动，首段窗口长十二小时；`01` 那一份按日运行的上海→深圳只接得住一小段提交时刻，加上快线后首段窗口不论落在哪一刻都含一班完整的出发与到达，演示提交因此总有一段 `运输机会已准备`。只调演示租户的班期，不改匹配规则（ADR-0201 决定六）。ADR-0201 的票 18 补记、演示脚本与 `seed.sh` 不复述这些取值，都指到这里 |
| `data/network/24-calendar-node-sin-lm-v2.json` | `cmd/parcel-network-register -kind service-calendar` | 新加坡末端日历修订 2（ADR-0217，票 demo-chain-gaps/64）：采用后的租户修订，处理时长照修订 1 重登 240 分钟，另登派送时长 240 分钟（合成值），2026-06-01 起无终点，登记时接续闭合修订 1。登了派送时长，计划在 `SYN-NODE-SIN-LM` 之后多一段交付段（种类 `DELIVERY`，终点 `SYN-AREA-SG@1`，窗口是离开末端的时刻加派送时长），`GET /route-plans?register=initial-route` 的末段即是它；末端交接声明这一段的引用，派送任务窗口就取它。没登时计划止于末端，与修订 1 相同。ADR-0217 决定六、演示脚本与 `seed.sh` 不复述这些取值，都指到这里 |
| `data/transport/07-schedule-template-szx-sin-express-0200.json` 至 `13-…-express-1800.json`，`14-schedule-template-sin-lm-shuttle-0030.json` 至 `23-…-shuttle-2300.json` | `cmd/parcel-transport-register schedule-template` | 深圳→新加坡快班与新加坡枢纽→末端穿梭（票 demo-chain-gaps/98）。快班 `SYN-SCHED-SZX-SIN-EXPRESS-<HHMM>` 走 `SYN-CONN-SZX-SIN`，当地（Asia/Shanghai）02:00、04:00、09:00、12:00、14:00、16:00、18:00 出发，历时 240 分钟，各声明重量 2000 KG、件数 400 PCS。穿梭 `SYN-SCHED-SIN-LM-SHUTTLE-<HHMM>` 走 `SYN-CONN-SIN-LM`，当地（Asia/Singapore）00:30、02:00、03:30、05:00、06:30、13:30、15:00、16:30、21:30、23:00 出发，历时 30 分钟，各声明重量 800 KG、件数 160 PCS。都是合成值。后两段的窗口由前一段到达、节点处理时长与截单、连接缓冲推出，长度就是那条连接的缓冲；照本票时演示网络的日历推，深圳口岸开出只落在当地 00:00–04:00 与 08:00–18:00，新加坡枢纽开出只落在当地 12:00–16:00 与 20:00–06:00。一班接得住的窗口起点，落在它出发前「缓冲减历时」那么长的一段里；上面的时刻让这些段首尾相接、铺满两处落点，删去任何一份都会让一段提交时刻重新答 `NO_CURRENT_OPPORTUNITY`。改了演示网络的日历或缓冲要重算；今天没有用例守这一格，守卫用例归票 demo-chain-gaps/110。`02`、`03` 两份按日一班原样保留。只调演示租户的班期，不改匹配规则（ADR-0201 决定六）；演示脚本与 `seed.sh` 不复述这些取值，都指到这里 |
| `operator-channel/` | — | 演示发行方：Dex 的容器描述（`compose.yaml`，不并进仓库根那份门禁库描述）与配置（`dex.yaml`：管理台公共客户端、两个合成静态用户），取令牌脚本 `operator-token.sh`，操作者渠道取证脚本 `probe-operator-channel.sh`；另有集成客户端族的发行方配置 `integration-dex.yaml` 与取令牌脚本 `integration-token.sh`，首方客户族的受众与合成客户端也登在 `integration-dex.yaml`，取令牌脚本 `customer-token.sh`；客户命令五口的实走脚本 `walk-customer-command-faces.sh` 在 `scripts/demo-seeds/` 下，与 `submit-one-shipment.sh` 并列。用法见上面「操作者渠道」「集成客户端渠道」「首方客户渠道」三节 |
| `migrate/` | — | 迁移助手（`migrate.Run` 的隔离环境入口；迁移计划刻意没有生产入口） |
| `usps-peer/` | — | 合成 USPS 对端：只听回环，照 USPS 面单连接器与轨迹源连接器用到的那几个口的公开形状答（令牌、付款授权、买面单、作废、SCAN form、轨迹），跟踪号由客户参考号派生，发过的号只记在内存里；面单与清单文件是写着「SYNTHETIC」的一页 PDF。`demo-run/up.sh` 起它，`demo-run/74-label-channel-connector.sh` 用它 |
| `declaration-broker/` | — | 合成报关服务商：只听回环，照产品随附 HTTP 连接器的线格式答已收，消息号由幂等键派生；`send-one-declaration.sh` 据此送异步技术回执 |
| `seedgen/` | — | 计价快照生成器：价卡、序列与参考目录的登记输入带规范化版本号与内容摘要自校，必须经真领域构造函数折装；PPC/PRS/PRC 规范化版本升级时重跑并提交新产物 |

## 集成客户端渠道：演示发行方

票 `product-strategy-boundary/31`。外部结果、监管凭证与外部资金事实各口认集成客户端族的令牌（ADR-0149 决定三），信任锚与操作者族分开：

1. 发行方是 `operator-channel/compose.yaml` 里的第二只 Dex（`integration-issuer`，配置 `integration-dex.yaml`），上面那条 `up -d --wait` 一并起，地址 `http://127.0.0.1:5558/dex`。它只签客户端凭据许可的令牌；版本与操作者族那只不同，理由写在 compose 注释里。
2. 起 `parcel-api` 时再加三件：`IDP_PARCEL_INTEGRATION_CLIENT_OIDC_ISSUER=http://127.0.0.1:5558/dex`、`IDP_PARCEL_INTEGRATION_CLIENT_OIDC_JWKS_URL=http://127.0.0.1:5558/dex/keys`、`IDP_PARCEL_INTEGRATION_CLIENT_OIDC_AUDIENCE=idp-parcel-integration`。日志出现「Integration client channel issuer configured」。
3. 取令牌：`scripts/demo-seeds/operator-channel/integration-token.sh syn-integration-customs-broker-01 syn-customs-broker-secret`（银行是 `syn-integration-bank-01` / `syn-bank-secret`）。客户端行的「要求证书绑定令牌」填的是 `false`：这只发行方签不出 `cnf`，这是演示租户对这两台客户端的取值，不是放宽核验。
4. 承运订舱答复口（`POST /transport-fulfillment/booking-answers`，ADR-0202 决定二）认合成干线承运商这一台：`integration-token.sh syn-integration-carrier-trunk-01 syn-carrier-trunk-secret`。它只能答干线委托下的订舱——答复方的来源身份要等于订舱所属委托的服务提供方，拿它答末端委托下的订舱答 200 `BOOKING_NOT_FOUND`，与订舱不在册同一格、同一副响应（ADR-0239）；凭什么挡回记在 `transport_fulfillment.booking_answer_bounce`，`basis` 一列分得清两种（`1` 订舱不在册，`2` 不是服务提供方）。证书绑定一格同上。这台客户端是后加进 `integration-dex.yaml` 的，发行方只在启动时读配置，`up -d` 也不因挂载文件的内容变了就重建容器：之前起过的 `integration-issuer` 要先 `docker compose -f scripts/demo-seeds/operator-channel/compose.yaml up -d --wait --force-recreate integration-issuer` 重建，否则取令牌答 `invalid_client`。它用内存存储，重建后签名钥换新，之前取的令牌作废，重取即可。
5. 共享的那只别的会话也在用时，不要 `--force-recreate` 它（那会让它们手里的令牌全部作废），另起一只私有的（票 demo-chain-gaps/98）。
   取令牌答 `invalid_client`，多半就是共享那只起得早于配置里后加的客户端；此前的实走都是这样绕开的。同一份 `integration-dex.yaml`、
   同一版镜像、只换宿主端口，`iss` 串仍是 `http://127.0.0.1:5558/dex`：

   ```bash
   docker run -d --name idp-parcel-demo-integration-issuer-<会话> -p 127.0.0.1:<端口>:5556 \
     -v "$PWD/scripts/demo-seeds/operator-channel/integration-dex.yaml:/etc/dex/dex.yaml:ro" \
     ghcr.io/dexidp/dex:v2.46.0 dex serve /etc/dex/dex.yaml
   ```

   取令牌的两个脚本各自指过去：`IDP_PARCEL_DEMO_INTEGRATION_ISSUER=http://127.0.0.1:<端口>/dex integration-token.sh …`，
   `IDP_PARCEL_DEMO_CUSTOMER_ISSUER=http://127.0.0.1:<端口>/dex customer-token.sh`（`submit-one-shipment.sh` 与 `submit-one-pre-advice.sh`
   调它，环境变量随之带过去）。起 `parcel-api` 时两族的 `…_OIDC_ISSUER` 照旧写 `http://127.0.0.1:5558/dex`（逐字比 `iss`），
   `IDP_PARCEL_INTEGRATION_CLIENT_OIDC_JWKS_URL` 与 `IDP_PARCEL_CUSTOMER_API_OIDC_JWKS_URL` 都改指 `http://127.0.0.1:<端口>/dex/keys`。
   走完 `docker rm -f` 那只私有的。

## 首方客户渠道：演示发行方

票 `first-party-api/00`。提交口（`POST /v1/shipment-requests`）认首方客户族的令牌（ADR-0139 决定二）：货主客户的系统以 OAuth 2.0
客户端凭据取令牌，`parcel-api` 自己验签名、`iss`、`aud` 与有效期，再查客户渠道册与授予。隔离写开关不放行提交口（ADR-0150 决定三）。

1. 发行方与集成客户端族是同一只（`integration-issuer`，`http://127.0.0.1:5558/dex`），受众另是一个：`idp-parcel-customer-api`，
   只给合成货主系统 `syn-customer-client-01` 取。各族落不落在同一个发行方实例上是部署决定，受众两两不同是硬条件——
   `parcel-api` 见首方受众与操作者族、集成客户端族任一件相同即启动拒。
2. 起 `parcel-api` 时再加三件：`IDP_PARCEL_CUSTOMER_API_OIDC_ISSUER=http://127.0.0.1:5558/dex`、
   `IDP_PARCEL_CUSTOMER_API_OIDC_JWKS_URL=http://127.0.0.1:5558/dex/keys`、`IDP_PARCEL_CUSTOMER_API_OIDC_AUDIENCE=idp-parcel-customer-api`。
   日志出现「First-party customer channel issuer configured」。三件都不设，提交口答 403 `ACCESS_CHANNEL_NOT_CONFIGURED`；
   只设一部分，进程启动即拒。
3. 取令牌：`scripts/demo-seeds/operator-channel/customer-token.sh`（缺省就是那台合成货主系统；末尾加 `claims` 打印载荷）。
   `submit-one-shipment.sh` 自己调它。客户端行（`data/access/07`）的「要求证书绑定令牌」填 `false`，理由同集成客户端那两台。
4. 答复按恢复动作分格（ADR-0139 决定四）：令牌不过或证书绑定对不上答 401 `CUSTOMER_CLIENT_CREDENTIAL_REJECTED`；不在册或
   没有提交授予答 403 `CUSTOMER_CLIENT_NOT_GRANTED`；发行方公钥集或册读不动答 503 `IDENTITY_DEPENDENCY_UNAVAILABLE`。
   操作者令牌与集成客户端令牌在提交口一律答 401。
5. 生产归属：PS 的生产归属目录读准入范围对照册（ADR-0308）。起进程设 `IDP_PARCEL_GOVERNANCE_SELF_AUTHORITY=SYN-AUTH/idp-parcel-pilot`、
   **不设**隔离写开关，演示租户提交即答 201 `SUBMITTED`：靠的是 `steps/478-access-shipment-request-submission.sh` 登的一行对照
   （`data/access/17`，能力 `CUSTOMER_COMMAND`、事实类型 `SHIPMENT_REQUEST_SUBMISSION`）与一段权威区间（`data/governance/52`）。
   权威串不设、或对照、区间少一样，答 `OWNERSHIP_UNRESOLVED`（不代拟）。隔离写开关（`IDP_PARCEL_ISOLATED_WRITE_TENANT`）仍在、
   留到 operator-channel/53 与读开关一起删，它给的合成坐标（`data/governance/07`）随之退场。
6. 送站预报（票 ps-external-mark-relations/09，ADR-0212 决定二）：`POST /v1/node-operations/delivery-pre-advices` 交预报，
   `POST /v1/node-operations/delivery-pre-advice-withdrawals` 撤回，同一台合成货主系统、同一枚首方令牌，各要自己那一格授予
   （`DELIVERY_PRE_ADVICE_SUBMISSION`、`DELIVERY_PRE_ADVICE_WITHDRAWAL`）。预报是生产写，准入范围在铸造侧判：起进程还要设
   `IDP_PARCEL_GOVERNANCE_SELF_AUTHORITY=SYN-AUTH/idp-parcel-pilot`（与操作者渠道那一节同一件），不设答 403
   `OUTSIDE_ADMISSION_SCOPE`；隔离开关与它无关。`scripts/demo-seeds/submit-one-pre-advice.sh [客户包裹件号 ...]` 取令牌、交一份，
   把签发的预报标识单独一行打到标准输出（`PRE_ADVICE_ID=$(…)` 取用），说明打到标准错误；不给号码就用按 UTC 时刻起的合成号，
   节点缺省 `SYN-NODE-SHA-HUB`、预计送达缺省此刻往后两小时。同一 UTC 秒内重跑撞同一接入请求标识：同内容答 200 `EXISTING_RESULT`，
   换了号码答 200 `SOURCE_CONFLICT`、脚本失败退出。撤回只撤这台客户端所绑账户的预报，撤别的账户的与撤一份不存在的同答 404
   `DELIVERY_PRE_ADVICE_NOT_VISIBLE`。预报这一步不判有效时窗：时窗（`data/node-operations/01`）在收寄判范围时才读。
   证据只记 `S`。
7. 送站带预报标识（票 ps-external-mark-relations/11，ADR-0212 决定四、七、十）：客户包裹件号的送站此后要有可验证交付范围才唯一
   识别，演示动线因此改成**送站前先交预报**。`scripts/demo-seeds/receive-one-delivery.sh <外部标识>` 用配置员令牌、上海枢纽那台合成
   设备打 `POST /node-operations/receptions`；设了 `IDP_PARCEL_PRE_ADVICE_ID` 就把它作 `deliveryScopeBasis` 带上，没设就不带依据。
   顺序：`submit-one-shipment.sh` 记下客户包裹参考 → `PRE_ADVICE_ID=$(scripts/demo-seeds/submit-one-pre-advice.sh <那个参考>)` → 委托
   接受之后 `IDP_PARCEL_PRE_ADVICE_ID=$PRE_ADVICE_ID scripts/demo-seeds/receive-one-delivery.sh <那个参考>` 答 201 `INTAKE_FORMED`、核对态
   `VERIFIED`；不带预报再送一件同号，答 200 `PENDING_IDENTIFICATION`、核对态 `UNVERIFIED` / `NO_BASIS`，不记冲突。预报的节点要是收寄
   设备的节点（两个脚本缺省都是 `SYN-NODE-SHA-HUB`），收寄时刻要落在〔预计送达 − 提前量，预计送达 + 宽限量〕里（种子时窗提前一天、
   宽限半天）。证据只记 `S`。
8. 送站交接单（票 ps-external-mark-relations/12，ADR-0212 决定三、六）：没带预报而落待识别的那一件，经交接单补证据。开立
   `POST /node-operations/delivery-handover-notes`、归入 `…/delivery-handover-assignments`、关闭 `…/delivery-handover-closures` 用配置员
   令牌与上海枢纽那台合成设备（作业事实三头）；运营决定确认 `…/delivery-handover-confirmations` 用配置员令牌，指名交付方参与方
   `SYN-PARTY-DELIVERER-01`；客户的确认或否认 `…/delivery-handover-conclusions` 用合成货主系统的首方令牌（授予
   `DELIVERY_HANDOVER_CONFIRMATION`），只对已关闭、声称了 `SYN-ACCOUNT-01` 的交接单。声称的客户账户全部确认的那一笔自投「交付范围
   成立」门铃，dispatch 投给重核消费者，名下的待识别追加一版 `INTAKE_FORMED`、核对态 `VERIFIED`。五口都要
   `IDP_PARCEL_GOVERNANCE_SELF_AUTHORITY`，不设答 403 `OUTSIDE_ADMISSION_SCOPE`。载荷与答复见演示文档「送站交接单」一段。证据只记 `S`。
9. 客户追踪视图（票 demo-chain-gaps/96，ADR-0139 决定四，UC-VE-008）：`GET /v1/customer-tracking-view?parcel=<包裹号>`，同一台合成货主系统、
   同一枚首方令牌，要 `CUSTOMER_TRACKING_VIEW_QUERY` 那一格授予。客户账户只取自客户渠道册上的绑定：查询串只认 `parcel` 一格，带别的
   （例如自报 `customerAccount`）答 400 `MALFORMED_REQUEST`。本账户的包裹视图已形成答 200 `CURRENT_VIEW`；别的账户的包裹与不存在的包裹同答 200
   `VIEW_NOT_FOUND`，字节相同。查阅不判准入范围，不设治理自授权也照答。包裹号是正式包裹号（`DPCL-…`），从首方提交答复的 `parcels`
   里取（ADR-0223），`submit-one-shipment.sh` 末行打出它；按客户自己的参考直接定位见票 demo-chain-gaps/119。视图在委托接受、初始路由投影形成
   之后由 dispatch 派生：委托接受之前查它答 `VIEW_NOT_FOUND`；接受之后、视图派生出来之前，本账户查它答 `NO_VISIBLE_RESULT`（稍后再查，
   ADR-0246），别的账户查它仍与不存在同答。证据只记 `S`。
   按运单号查（票 document-numbering/12，ADR-0356）：`GET /v1/customer-shipment-tracking?documentNumber=<运单号>`，同一台合成货主系统，
   授予是这一口自己的词 `CUSTOMER_SHIPMENT_TRACKING_QUERY`（`steps/488-access-customer-shipment-tracking.sh` 登 `data/access/38`；只持
   `CUSTOMER_TRACKING_VIEW_QUERY` 答 403）。运单号从首方提交答复的 `documentNumber` 取，`submit-one-shipment.sh` 末行带出它并在接受前断言
   `AWAITING_ACCEPTANCE`；`demo-run/chain.sh` 的 `ch_submit` 在委托接受后断言 `PARCELS_LISTED` 且件号对上。证据只记 `S`。
10. 客户命令五口（票 first-party-api/06 立底座，07–11 各换上领域 Intake，12 实走，ADR-0310）：补充 `SHIPMENT_REQUEST_SUPPLEMENT`
   （`POST /v1/shipment-requests/supplements`）、撤回 `SHIPMENT_REQUEST_WITHDRAWAL`（`…/withdrawals`）、资料修订 `SOURCE_DATA_AMENDMENT`
   （`…/source-data-amendments`）、取消包裹 `PARCEL_CANCELLATION`（`…/parcel-cancellations`）、索赔 `CLAIM_SUBMISSION`（`POST /v1/claims`），
   五口都已开。`steps/479-access-customer-command-faces.sh` 对同一台合成货主系统各登一笔授予（`data/access/18`）、各一行准入范围对照
   （`data/access/19`，能力 `CUSTOMER_COMMAND`）与各一段权威区间（`data/governance/53`–`57`），五口的生产写在铸造侧判准入，所以都要
   `IDP_PARCEL_GOVERNANCE_SELF_AUTHORITY`（第 5 条），不设答 403 `OUTSIDE_ADMISSION_SCOPE`。这三样是五口共有的底座；各口再靠哪份种子：
   - 补充、撤回：在提交口那套种子（见第 5 条）之上，只要上面的授予与准入，不另要种子。
   - 修订：授权由商业权威裁定（ADR-0311），靠发布批（`data/commercial/publish-batch.json`）里授权规则 `SYN-AUTH-SOURCE-AMEND-01` 声明的授予
     （`SOURCE_DATA_AMENDMENT` × `CUSTOMER_SELF_SERVICE`）、同一发布批里 `sourceDataAmendment` 的允许矩阵（四个资料组 `SENDER_PLACE`、
     `DELIVERY_PLACE`、`DECLARED_MEASUREMENT`、`SYN-GROUP-CONSIGNEE-ADDRESS` 各在`已接受未收寄`与`报关已提交`两阶段登了意图格），以及
     `data/commercial/resolution-key-syn-account-01.json` 登的账户解析键行；矩阵没登的格答 `AWAITING_REVIEW`。
   - 取消：靠发布批里带取消目录的授权规则 `SYN-AUTH-CANCEL-01`（目录里有 `CUSTOMER` 一行，ADR-0313）加同一账户解析键行；
     没有这版规则答 `CANCELLATION_UNDECIDED`、`AUTHORITY_UNCONFIGURED`。
   - 索赔：合同责任范围登在 `SYN-ACCOUNT-01` 名下（`data/visibility/04`，合同 `SYN-CONTRACT-01`、覆盖 `LOSS`、`DAMAGE`），申请人名单
     （`data/visibility/05`，`SYN-APPLICANT-01`、`SYN-APPLICANT-02`）；名单外的申请人形成不予受理而不是请求错误。

   `scripts/demo-seeds/walk-customer-command-faces.sh` 把五口各实走一遍（补充、撤回停在`已提交`的委托，修订、索赔、取消落在要`已接受`的另一份委托，
   外加两条 404 与一条 400 反例），用法与同一 UTC 秒重跑的行为见该脚本头注；委托的接受靠 `cmd/parcel-dispatch`，不起它脚本等到超时并说明该起什么。
   委托撤回之后迟到的接受链，会在控制作用域锁上把自己占下的资金冻结逐版放掉，不留孤儿冻结
   （`docs-consistency/code/102`，[ADR-0290](../../docs/adr/0290-an-acceptance-chain-round-that-finds-the-request-withdrawn-or-rejected-releases-the-occupation-it-formed.md)）；撤回口对外开放的这一前提已满足。证据只记 `S`。

## 数据故事（同一合成租户 SYN-TENANT-01，范围 SYN-SCOPE-01）

「建产品 → 配价 → 一单的一生」的主数据半边，跨上下文互引全部指名：

1. **建产品**（party-commercial）：服务产品 `SYN-PROD-CN-SG-EXPRESS`（中国→新加坡合成快递）
   携待路由许可，并声明当面与自提柜两种交付方式；接单规则包 `SYN-RULEPKG-01` 的适用性钉住（产品，
   法人 `SYN-LE-01`，范围）三维（首发 `v1` 还钉着合同 `SYN-CONTRACT-01`，步骤 111 重发 `v2` 去掉了这一维），并允许在已受理未收寄阶段更正收件地址；合同正文绑财务控制策略 `SYN-FIN-CONTROL-01`（预付冻结与信用检查都要过），
   把来源资料修订委派给客户账户，并把交付方式收紧到当面交付。第二个产品 `SYN-PROD-CN-SG-ECON`（合成经济线）只声明当面交付，用来撑渠道绑定的另一格：
   EXPRESS 的映射 `SYN-MAP-CN-SG-EXPRESS-01` 配 `SYN-CH-SG-POST-STD` 与 `SYN-CH-AGG-SEA-01`
   两个渠道标识引用，ECON 的映射 `SYN-MAP-CN-SG-ECON-01` 显式登记「未配置」——渠道接入后
   以新修订配置绑定，历史修订保留。
2. **配价**（parcel-pricing）：售价卡 `SYN-PLAN-CN-SG-01`（首重 0.5kg ¥55 续重 ¥18/0.5kg，
   Z1/Z2 两区，MAX 计费重体积系数 5000，不声明适用服务产品、接其余产品）方向授权引商业授权对象 `SYN-AUTH-PRICE-DIR-01`，
   方案结构绑燃油序列 `SYN-SERIES-FUEL-01` 与分区目录 `SYN-CAT-ZONE-CN-SG`；成本卡 `SYN-PLAN-CN-SG-COST-01`（BUY）引
   `SYN-AUTH-COST-DIR-01/v2`（步骤 145 发布，指名买入价格规则 `SYN-PRICE-RULE-CN-SG-BUY`；v1 壳读不出方向）、也绑这本分区目录，两份供应商协议（干线、末端）都采购这一份买入方案；汇率序列 `SYN-SERIES-FX-CNY-SGD` 的口径引价格规则
   `SYN-PRICE-RULE-CN-SG`（汇率不收裸值）。该价格规则同时带卖出方向的价格政策正文与口径，口径只声明未税与提交时点汇率；材积除数与金额取整只在卖出价卡上（ADR-0260）——快递卡的材积除数是 5000，FBA 卡是 6000——口径不再声明体积系数。信用政策挂在同一法人与预付费用上，客户服务规则挂在同一法人与产品 `SYN-PROD-CN-SG-EXPRESS` 上（不引预付费用）。 分区目录 `SYN-CAT-ZONE-CN-SG` 用合成 3 位前缀
   把 `018`/`238` 映到同名的 Z1/Z2，始发覆盖 `200` 与 `510`；这几张卡都绑这本目录，分区由
   委托申报的邮编路线经它解析，不收调用方给的分区——选路比价与按发生项形成的正式 BUY 评价读的是同一条路线。
   同一范围另有指名 `SYN-PROD-CN-SG-FBA` 的售价卡 `SYN-PLAN-CN-SG-FBA-01`（按公斤计价，也绑这本分区目录，不绑燃油序列；见数据表那一行），
   申报 FBA 产品的委托由它计价（ADR-0382）。
3. **一单会走的网**（network-routing）：演示租户采用随产品发布的演示网络
   `network-routing/network-catalog/SYN-CN-SG@1`——上海枢纽→深圳口岸→新加坡枢纽→新加坡末端四节点
   三连接成线路 `SYN-LINE-CN-SG-01`，线路与路由策略 `SYN-RS-CN-SG-01` 的适用范围都是服务目的
   `NETWORK_SERVICE`（与 `cmd/parcel-dispatch` 的 `IDP_PARCEL_ROUTE_SERVICE_PURPOSE` 同值），策略选首个
   内置排序形态成本单维；线路三段的成本依据都引成本卡 `SYN-PLAN-CN-SG-COST-01/v1`（与两份供应商协议
   同一张）。服务区域 `SYN-AREA-CN-EAST` 覆盖 CN、收寄节点上海枢纽，`SYN-AREA-SG` 覆盖 SG、交付节点
   新加坡末端。另有一条只登给 FBA 头程产品 `SYN-PROD-CN-SG-FBA` 的直飞线 `SYN-LINE-CN-SG-FBA-01`（上海枢纽直飞新加坡枢纽再到
   末端，租户取值，不随参考配置发）：申报 FBA 产品的委托在两条线路之间比价，别的产品只看得见干线。上海枢纽修订 2 与路由策略修订 2 是采用后的租户修订，展示版本轴与「改过的就是租户取值」；一次台风停运
   （SUSPENSION，已解除）展示临时调整与稳定定义分离。自动改路事实一行把四条件陈述折在策略
   `SYN-RS-CN-SG-01/v1` 上，判断键是合成的，库里没有对应的委托。
4. **过关的规则**（customs-compliance）：中国出口侧就绪+提交授权、放行结果解释规则 v1→v2
   换版、案件 `SYN-CASE-CN-SG-01` 的关闭义务（一项已了结、一项承接给 `SYN-BROKER-01`）、
   跨关区移动门禁（前置条件已满足）、演示申报单元 `SYN-UNIT-CN-EXPORT-DEMO-01` 范围上的四道受守护动作门禁目录与各自的「税费付款」规则行（动作准入按单元范围读，`customs/34`–`42`，演示租户 S 级采用，非产品默认）、建案要求两向（CN 出口要求建案、SG 进口显式不要求）；
   合规候选口岸 `SYN-PORT-SZX-01`（v1→v2 换版，两版都叫「深圳出境口岸」）与 `SYN-PORT-SIN-01`（「新加坡入境口岸」）——
   显示名称是合成的演示租户取值（ADR-0353），首版就带，在没名称的旧库上重跑答内容冲突，要 `--reset` 重灌；申报路径
   `SYN-PATH-CN-EXPORT-01`（经 SZX、EXPORT、舱单模式）与 `SYN-PATH-SG-IMPORT-01`
   （经 SIN、IMPORT、正式模式）——路径以标识引用口岸，两册对照属读侧（票 03 裁量）。
   第三申报单元 `SYN-UNIT-CN-EXPORT-03` 曾就绪、随后按 `SYN-CAUSE-READINESS-WITHDRAWN` 不再就绪。
   报关行 `SYN-BROKER-01` 持两版监管凭证，程序都是 `SYN-PROC-CN-EXPORT`：`SYN-CRED-CN-EXPORT-01`
   写明 12 次额度，`SYN-CRED-CN-EXPORT-02` 不写次数（来源未提供额度）。出口单元上的税费协作
   按核定 `SYN-DUTY-CN-SG-01` 形成，义务人是 `SYN-LE-01`、交接给 `SYN-BROKER-01`；进口单元
   `SYN-UNIT-SG-IMPORT-01` 另有一格明确无需付款（依据 `SYN-BASIS-NO-DUTY-SG-IMPORT`）。
   演示网络四个节点登了关务区域（上海枢纽、深圳口岸在 `SYN-ZONE-CN`，新加坡两个在 `SYN-ZONE-SG`）：动作准入判断
   据此判 SHA→SZX 同区、只适用装载出发，SZX→SIN 跨区、另加跨关务区域移动（ADR-0206）。演示包裹不在任何案件与
   单元里（逐件建案等 psb/18），所以同区那一步答不受门禁，跨区那一步答未决。
5. **对外怎么说、材料收到没有**（visibility-exception）：异常披露规则 `SYN-VE-EXC-DISCLOSE-V1`
   与分诊同一对信号——`SYN-ACCOUNT-01` 的 `CUSTOMS_HOLD`（承运确认）可披露、不自动发布；
   `SYN-ACCOUNT-02` 的 `ETA_GAP` 明确不披露。演示租户登的信号规则都不形成这两类，这一对只是参考去处。
   冲突信号规则一租户一条，登在 `SOURCE_FACT_CONFLICT`（`PAR-VIS-04` 里「事实冲突待确认」那一类，可信度 `SOURCE_CONFIRMED`）/
   `SYN-VE-CONFLICT-V1`：投影对已接受来源事实裁决不了（替代链分叉）时形成，来源不限关务，所以不登关务类类型。
   分诊明登人工复核（哪一支当前有效尚无从确认）；异常披露规则对两户都明登不披露——没有条目时披露决定停在未配置，
   那不是不披露。关务同层冲突（连同更正链尾的冲突）的「关务进展待确认」信号另走一条冲突关系与信号，不用这一格
   （ADR-0281 决定九）；今天关务同层冲突到 visibility-exception 入账不派生，不形成任何信号。
   索赔批次 `SYN-CLAIM-BATCH-CN-SG-01` 的同一事项收了照片与发票，
   发票次日撤销，照片留下。
   出发门禁阻断信号规则一租户一条：出发时关务判阻断的那一件形成 `DEPARTURE_GATE_BLOCKED`
   （`SYN-VE-DEPARTURE-GATE-V1`，可信度 `SOURCE_CONFIRMED`）信号；分诊规则没登这一类，信号进人工复核。
   演示动线上自营 SHA→SZX 的出发读数是不受门禁，所以这一行在动线上不会命中。
   客户视图四维的披露策略登了两版：`SYN-VE-DISCLOSE-V1`（2026-01-05 起）两户的终局都待确认；
   `SYN-VE-DISCLOSE-V2`（2026-03-01 起）把 `SYN-ACCOUNT-01` 的终局改成展示，`SYN-ACCOUNT-02` 照旧待确认。
   视图按投影派生时点选版本，所以动线上的包裹都落在 v2。策略准许展示终局，也要投影里已有 PS 采用的终局，
   这一维才展示：`SYN-ACCOUNT-01` 的包裹在途时终局仍是待确认，有效交付、PS 终局形成之后才转为展示（票 demo-chain-gaps/97）。
6. **代收怎么归集**（collection-remittance）：`SYN-ACCOUNT-01` / `SYN-LE-01` / CNY /
   `SYN-CH-SG-POST-STD` 这本账上，`SYN-BATCH-CNY-OPEN` 停在已归集，`SYN-BATCH-CNY-HANDED`
   已交出汇付主张。交出的是主张，不是付款，六个资金位置不因此改数。同客户的 SGD 账仍然没有批次。
7. **受理前控制占哪个账**（settlement-accounting 与规则包的时点格）：规则包 `SYN-RULEPKG-01` 的受理前财务控制
   一格与可达性一格一样，采用产品参考配置 `parcel-shipment/as-of-semantics/submission-receipt@1`，判断时点取该提交
   版本的系统接收时间。控制的作用域从商业解析回显的结算政策 `SYN-SETTLEMENT-PREPAID-01` 派生，按法人、相对方、
   应收、币种、结算政策五维在结算账户登记册上找到 `SYN-SETTLEMENT-ACCOUNT-01`。控制金额不在种子里，它由估价形成：
   种子只登这一户采用的形态「逐件 SELL 试算合计」与计价范围 `SYN-SCOPE-01`（ADR-0179 决定五），结算按委托当前提交
   版本逐件申报的测量与邮编路线，用该范围里在用的售价卡逐件试算、合计成控制金额。

8. **货怎么运**（transport-fulfillment，演示租户的租户取值，证据只记 `S`）：三条连接各有一份按日运行的周期安排
   （上表 `data/transport/`），具体班次由（周期安排代码、运行日期）派生，例如 `SYN-SCHED-SZX-SIN-DAILY/2026-10-21`。
   各段由谁履约（自营还是外包、外包采用哪份协议）是演示租户的声明，不从有没有协议或委托推出来；声明只写在
   `docs/design/synthetic-demo-journey-script.md`「第 3 步 · 一单会走的网」的 2026-10-19 补记里，这里不复述。
   每份周期安排还声明了重量与件数两维的硬上限，按日期登记一班时随班次各建一池；种子只登了干线 2026-10-21 那一班，
   它的两池在 `capacity-pool` 查阅册上（票 demo-chain-gaps/17）。
   干线（`SZX-GATE→SIN-HUB`，外包给 `SYN-PARTY-CARRIER-TRUNK-01`、采用 `SYN-SUPPLIER-TRUNK-CN-SG-01`——今天是 `v3`，`v1`、`v2`
   已在种子步 110 退役，见本节末 2026-10-21 一段；下面这段断言期的登法写的是当时的 `v1`，只作历史读）的参与在
   SIN-HUB 以下一次交接结束之后，配置员登一项 `ACTUAL_FULFILLMENT` 运输收费发生项（ADR-0207）：事实给那个干线段与
   包裹，服务方与协议版本由登记方给出、经 party-commercial 核对，旅程按演示约定写 `SYN-JRN-<包裹号>`，数量 1、单位
   `SEGMENT`，并断言协议 v1 的发生条件已满足——协议正文还不声明发生条件，这一格由人判断并留痕。登成之后结算按上表
   BUY 触发册那一行发起 BUY 评价（ADR-0208）。数量、单位与断言是演示租户的取值，证据只记 `S`。断言人不在载荷里，取
   登记令牌的操作者，随发生项回显。同一干线段上有几件包裹、协议按段计费时，等它们的参与都结束后作为一项的成员一并
   登记；逐件各登「数量 1、单位 `SEGMENT`」会把同一段算成几份段费，成员交集保护按成员判、拦不住这一种（ADR-0207
   越权风险点 4）。
   干线那一班的重量池 `SYN-SCHED-SZX-SIN-DAILY/2026-10-21/WEIGHT`（5000 KG）上，配置员可以声明一份预占（ADR-0203）：
   预占引用自起（如 `SYN-RES-SZX-SIN-01`），数量与单位按池的单位写（`KG`，写成别的单位答 `UNIT_MISMATCH`，不换算），
   来源写 `{"kind": "OPERATOR_DECLARATION", "reference": "SYN-DEMAND-DECL-01/v1"}`，判断时点与有效期由声明方给。新预占
   答 201 `CAPACITY_RESERVED`，原样重交答 200 已有；超出余量答 200 `CAPACITY_EXCEEDED` 并带余量，没有任何审批能越过。
   需求量与来源是演示租户的声明值，证据只记 `S`。
   装载分配要带预占（ADR-0203 决定一、二，票 demo-chain-gaps/21）：班次挂了池，分配就要对每个池各带一行、引用那个池上
   一份当前有效的预占；干线 2026-10-21 那一班挂重量与件数两池，所以先在两池上各预占一份再分配。载荷怎么写、各格怎么答
   只写在 `docs/design/synthetic-demo-journey-script.md`「第 3 步 · 一单会走的网」的票 21 补记里，这里不复述。
   种子不登任何分配；分配量与来源是演示租户的声明值，证据只记 `S`。

   提交一单、初始路由形成之后，运输履约逐段形成准备结果（ADR-0201 决定六至八，票 demo-chain-gaps/18）：`GET
   /transport-fulfillment-records?registry=transport-preparation` 列出这一件的三段，各带结论、段窗口、按申报取的需求量
   （重量、外廓乘出的体积、一件）与候选依据。首段总有一班快线或按日那一班落在窗口里、两池都够，答
   `OPPORTUNITY_PREPARED`，选中的班次多半只是评估时按日期物化出来的（候选 `version` 为 0）——要订舱或装载分配先显式登记
   那一班。后两段的窗口按演示网络的处理时长与衔接缓冲算，与按日那两份的班期大多错开，答 `NO_CURRENT_OPPORTUNITY`；
   这是如实答案。准备不预占、不建班次、不发信封。

   2026-10-19 起（票 demo-chain-gaps/29，ADR-0209）上段断言期的登法作废：干线协议以 `v2` 重发（发布批里紧跟 `v1`
   的那一项，摘要 `PCC-2`），正文声明收费发生条件——实际履约按件计、失败尝试不计费，订舱与取消不声明；`v1` 原样在册、
   不带条件。演示的段采用与发生项登记都指名 `v2`。登记载荷只给事实、旅程、服务方与协议版本，不再带断言、数量与单位
   （带了答 400）；数量与单位由协议的数量形定，一件包裹是 1 件 `PIECE`，依据记 `AGREEMENT_DECLARED`，登记者取登记令牌
   的操作者。指名 `v1` 登记答 200 `NOT_CONFIGURED` 并带回 `…/v1`。BUY 触发册那一行的主要范围取发生项上那一版协议
   （`v2`）的商业范围，与 `v1` 同为 `SYN-SCOPE-01`。按件计时同一段的几件包裹可以各登一项；协议若改按段计，一段只能登
   一项，第二项答 `SCOPE_ALREADY_CHARGED`。

   2026-10-19 起（票 demo-chain-gaps/28，ADR-0207 文末补记）干线协议再发 `v3`（发布批里紧跟 `v2` 的那一项，批准
   `SYN-APPROVAL-2026-021`），`v2` 原样在册；演示的委托、段采用与发生项登记自此指名 `v3`。`v3` 声明了什么、订舱费与
   取消费怎么登、各格怎么答，只写在[演示动线](../../docs/design/synthetic-demo-journey-script.md)「第 3 步」的票 28
   补记里，这里不复述。

   2026-10-21 起（票 demo-chain-gaps/50，[ADR-0233](../../docs/adr/0233-an-older-commercial-version-is-closed-for-a-named-successor-by-a-cut-or-a-same-start-retirement.md)）
   种子步 110 把干线协议同起点重发的 `v1` 让位给 `v2`、`v2` 让位给 `v3`（同起点退役）。此后委托提交与发生项登记指名
   `v1` 或 `v2` 答 200 `AGREEMENT_TERMINATED`，上面几段里指名 `v1`、`v2` 的走法只作历史读；演示一律指名 `v3`。
   **运营约束**：票 demo-chain-gaps/88 落地之前，不要截止或退役仍被在途运输委托指名的供应商协议版本——那份委托此后
   结束的参与登发生项会答已终止或未生效，自动形成那一路把它当已了结、不重投，成本静默不形成（ADR-0233 越权风险点 1）。
   种子里没有委托指名 `v1`、`v2`，步 110 不触这一格；自己演示截止或退役时，先换一份没有在途委托的协议。

   2026-10-19 起（票 demo-chain-gaps/67，ADR-0218）干线段采用了委托之后，参与在 SIN-HUB 以下一次交接结束，派发进程就自动
   形成那一件的 `ACTUAL_FULFILLMENT` 发生项，配置员不必再登；没有采用委托的段照旧人工登。演示约定的旅程自此写派生拼写
   `JRN/<包裹号>`，不再写 `SYN-JRN-<包裹号>`：照旧拼写人工登同一段同一件，会与自动形成的那一项撞成冲突。演示怎么走只写在
   [演示动线](../../docs/design/synthetic-demo-journey-script.md)「第 3 步」的票 67 补记里，这里不复述。

   2026-10-19 起（票 demo-chain-gaps/98）种子另登了深圳→新加坡快班与新加坡枢纽→末端穿梭（上表 `data/transport/07`–`23`
   那一行），上面准备结果那段里「后两段……答 `NO_CURRENT_OPPORTUNITY`；这是如实答案」自此读作：三段在任何提交时刻都答
   `OPPORTUNITY_PREPARED`，窗口里至少有一班合格。准备选中哪一班、为什么与演示订舱的那一班不同，只写在
   [演示动线](../../docs/design/synthetic-demo-journey-script.md)「第 5 步」票 98 补记「三段运输准备都有一班」那一条，这里不复述。

## 已知边界（如实记录，不是缺陷）

- 早先灌过的库上，挂合成发行方 `https://syn-issuer-01.example.invalid` 的两个主体与三笔授予还在操作者册里。没有
  哪个发行方签得出那个 `iss`，它们在册上与能登录的主体长得一样，却永远登不进来，所以种子不再登它们。册只增不改，
  要清掉就 `--reset`。
- 商业价格政策正文随发布批里的 `PRICE_RULE` 经 `pricePolicyBody` 与口径发布。价卡仍是
  `parcel-pricing` 的登记；两套数字要对上是种子自己的事，发布口不替价卡校对。
  `RehydrateAdoptedBasisSpec` 的快照重建至今缺席，补发布通道不等于补重建（记于票
  `commercial-closure-settlement-key/02`）。
- `pilot_governance.takeover_record` 的写入口已开：`parcel-governance-register takeover`
  （ADR-0154）。查阅口已开：`GET /governance-registers?register=takeover`（ADR-0155），
  空册答空列表。本包不造接管行。停写证据、继任权威和在途盘点要等证据责任方给出隔离 `S`
  或自然发生的 `P`；`PAR-GOV-05..07` 的租户值仍待提供，开发方不填。空表是如实的。
- 网络这四张空表不是种子漏灌：`network_definition`（0007）头注写明今天没有写入方，读口恒答
  未配置，登记口也不再读它（`parcel-network-register` 只登 0008 目录、0009 事实与 0019 段计价区域）。
  `initial_route`、`plan_applicability`、`reachability_judgment` 是一次路由判断留下的运行时
  记录，没有登记 CLI。自动改路事实有 CLI，本包登了一行合成陈述，它填不满这三张表。
- `service_product_form`（0008）那半边已经补上（票 `admin-remainder-mechanism-batch/02`）：
  `register-products` 子命令是 `SaveServiceProduct` 的进程级调用方，本包各服务产品的形态随
  种子落册，服务产品页的形态列不再为空。
- 结算政策那一格已经补上（票 `commercial-closure-settlement-key/02`）：发布批里的
  `SYN-SETTLEMENT-PREPAID-01` 与 `SYN-SETTLEMENT-PREPAID-02` 各是一户的结算约定，六维与该户解析键那三维加闭包解出的合同
  版本严丝合缝——差一维就不再被采用，本上下文不许借宽泛客户关系跨维归集。
- 第二客户 `SYN-ACCOUNT-02`（票 customer-service-rule-contract-applicability/06）：合同 `SYN-CONTRACT-02` 正文指名该账户（ADR-0177），
  闭包按键上的客户账户只让这一户的合同参选；同范围并存挂产品的 `SYN-SERVICE-RULE-01`（首次索赔 14 天、LOSS 要 POD）与壳指名合同 02
  的 `SYN-SERVICE-RULE-CONTRACT-02`（只登首次索赔 7 天）。账户 02 的闭包合同优先采纳后者，期限读合同版、材料行继承产品版；
  账户 01 的合同层零候选，回落产品版。演示今天停在已提交，这一对比面只能以闭包与资格读面的答复取证（S），见票 06。
- 七页真数据展示还依赖查询端点的目录 Intake 配置（PAR-INT-01 未决期间装配
  UnconfiguredIntake，生产路径 403 是刻意的）；本包只负责库内数据态，页面接线归票 07。
- 税费付款核对（`duty-payment-verification`）不进本包。核对要三样前置同时在册：已接收的
  外部资金事实版本、同一范围上已形成的协作事项、该监管程序的付款人规则。资金事实只经
  settlement-accounting 的采用信封进关务（本登记 CLI 故意没有这条命令）；付款人规则也没有
  种子能调用的登记入口。协作事项两格已经落下，核对仍会答前置未齐（退出码 3）。不绕过 CLI
  往核对表插行。
- 索赔材料收讫落在 `visibility_exception.claim_material_receipt`（及撤销表）。管理台没有
  读这一册的页，灌进去也没有页可看。
- 回汇批次不再整段留空。早先「一笔不造、页面显未配置」把演示租户的合成实例当成了不许填的
  租户取值；同段的指令、事实和记账已经是 `SYN-` 实例。现在 CNY 账有已归集与已交出两格，
  SGD 账仍无批次，分户账页对空批次继续写「未配置」。不带 `--reset` 重放本节仍会在既有记账处
  因余额不足中止，批次与交出这两步本身重放走 0。
- 运行时只多一步，而且**不在** `seed.sh` 里：`submit-one-shipment.sh` 先替合成货主系统取一枚首方客户端令牌，再对已经在跑的
  `parcel-api` 打 `POST /v1/shipment-requests`（草案带寄 / 收两端国家码 `CN` / `SG`，演示网络的服务区域
  按国家覆盖；另带两端邮编 `200000` / `018000` 与这一件的尺寸，受理前估价按邮编路线经分区目录解出 Z1、
  按 MAX 计费重算体积重），断言 `201` / `SUBMITTED`，再从
  `GET /shipment-request-views` 把同一笔读回来。起进程要带首方族三件（上面「首方客户渠道」一节）与操作者族三件（上面
  「操作者渠道」一节），并设 `IDP_PARCEL_ISOLATED_WRITE_TENANT` 为 `SYN-TENANT-01`：写开关给归属注入合成坐标。委托查阅
  两口是操作者查阅读，脚本带配置员的操作者令牌去读；操作者族三件不设时提交能落成已提交，列表和详情答 `403`
  `ACCESS_CHANNEL_NOT_CONFIGURED`，脚本看到 401 / 403 就停，不改门。
  不设写开关时提交停在 `OWNERSHIP_UNRESOLVED`（生产形态的如实答复）；首方族三件不设时提交口答 403 `ACCESS_CHANNEL_NOT_CONFIGURED`。路由、运输履约、节点作业、
  轨迹投影、异常案件、结算这些运行时页保持空着：本脚本不灌它们，空是如实答案。
  证据只记 `S`。
  这一步不幂等：跨秒重跑各落一笔委托；同一 UTC 秒内重跑撞同一来源键，提交口答 `200`
  `EXISTING_RESULT`，脚本因要求 `201` 失败退出，不落第二笔。

## 销售价格来源

票 commercial-four-module-requirements/21。演示租户另开两位客户，合同从开户起就带销售价格约定，不改 `SYN-CONTRACT-01` / `02`——那两份仍是没有约定的旧形状，计价范围照旧由采用册说。取值都是合成的，证据记 `S`。

| 步骤 | 灌什么 |
|---|---|
| `118-sell-price-contracts.sh` | 两份合同与各自的结算政策、解析键、参与方与账户。`SYN-ACCOUNT-21` 只声明公共范围 `SYN-SCOPE-01`；`SYN-ACCOUNT-22` 把专属范围 `SYN-SCOPE-EXCL-01` 排在前面、公共范围排在后面 |
| `175-sell-price-exclusive-card.sh` | 专属卡 `SYN-PLAN-CN-SG-EXCL-01`（`seedgen/exclusive_card.go` 生成）：只写谈下来的 Z1，首重 50、续重 16，公共卡是 55、18；分区目录与燃油序列和公共卡绑同一份 |
| `489-access-sell-price-customer-clients.sh` | 两户各一台首方客户端 `syn-customer-client-21`、`-22` 与提交、预报、查追踪的授予。发行方配置在 `operator-channel/integration-dex.yaml` |
| `505-sell-price-settlement.sh` | 两户的结算账户与两本采用册，采用行不登计价范围 |

两种核对，都可重复跑：

- **`check-sell-price-sources.sh`**（只要灌好的库，不要在跑的服务）：经结算读合同约定的那只点读口读回两份合同的来源与顺序，旧合同读回没有约定；采用册带不带范围；同一件包裹分别走受理前估价与正式 SELL 评价两条编排，要选到同一张卡、算出同一个金额。箱子与下面动线提交的那一件相同，金额按手算钉住：公共卡 Z1 96、专属卡 Z1 87、专属卡没有 Z2 落到公共卡 83。
- **`demo-run/60-sell-price-sources.sh`**（要 `up.sh` 起好的环境）：两位客户各自的客户端真提交三件，走到预估客户费用形成，对受理前估价与费用同额、费用的主要计费范围、评价解释里逐个来源的那几行。走 Z2 的那一件不等初始路由：演示网络的成本卡只有 Z1，Z2 的候选路线算不出成本；受理、收寄与销售计费不等路由。

专属卡 `SYN-PLAN-CN-SG-EXCL-01` v1 的内容在这张票的后续修订里换过（原先是手改的 JSON、不绑燃油序列、价与公共卡相同），版本号没换。在 `560b00fde` 上灌过的库重跑会答版本内容冲突、`seed.sh` 中止，库里仍是旧卡；用 `--reset`。

## 逐委托销售

票 07。演示租户另开一户，合同从开户起只声明计价范围 `SYN-SCOPE-SHIP-23`，这个范围上只有一张逐委托销售卡。不改 `SYN-SETTLEMENT-ACCOUNT-01` 的包裹计费时点，也不把已有的逐包裹卡改成逐委托。取值都是合成的，证据记 `S`。

| 步骤 | 灌什么 |
|---|---|
| `119-shipment-sell-contract.sh` | 合同 `SYN-CONTRACT-23`、结算政策 `SYN-SETTLEMENT-PREPAID-23`、解析键、参与方 `SYN-PARTY-SHIPPER-23` 与客户账户 `SYN-ACCOUNT-23` |
| `178-pricing-shipment-sell-card.sh` | 逐委托卡 `SYN-PLAN-CN-SG-SHIP-23`（`seedgen/shipment_card.go` 生成）。分区目录与燃油序列和公共卡绑同一份 |
| `490-access-shipment-sell-customer-client.sh` | 首方客户端 `syn-customer-client-23` 与提交、预报、查追踪的授予。发行方配置在 `operator-channel/integration-dex.yaml` |
| `506-shipment-sell-settlement.sh` | 结算账户 `SYN-SETTLEMENT-ACCOUNT-23`、不带范围的受理前估价采用、委托级计费时点采用 `SHIPMENT_MEMBERS_INTAKE_ADOPTED`（范围 `SYN-SCOPE-SHIP-23`） |

`demo-run/75-shipment-sell.sh`（要 `up.sh` 起好的环境）用这一户交一份两件委托。少一件时不形成客户费用；两件都完成有效网络收寄之后，形成一份委托级销售请求和一笔客户费用，不另起逐包裹的销售请求。

## 面单渠道择优

面单渠道产品 `SYN-PROD-CN-SG-LABEL` 的择优一路。映射登两个渠道候选，取数登记上只有平邮登了成本卡，优先故意不登——它参选时没有报价表，择优把它记成待判断。成本卡沿用 `SYN-PLAN-CN-SG-COST-01`（绑分区目录 `SYN-CAT-ZONE-CN-SG`），协议沿用干线协议 v3：演示租户的面单成本本来就按这一份协议与这张卡算。

| 步骤 | 灌什么 |
|---|---|
| `121-commercial-label-channel-candidates.sh` | 映射 `SYN-MAP-CN-SG-LABEL-01` 修订 2：候选 `SYN-CHANNEL-LABEL-GROUND-01`（平邮）与 `SYN-CHANNEL-LABEL-PRIORITY-01`（优先） |
| `493-access-label-channel-selection.sh` | 配置员的四种运营决定授予、准入对照与权威区间：登记渠道端点、登记渠道择优取数、裁决渠道并列、登记承运商调整成本 |
| `520-label-channel-selection-sourcing.sh` | `labelwalk`：两条账号使用授权（`SYN-CAUTH-LABEL-GROUND-01`、`-PRIORITY-01`，授给 `SYN-PARTY-OPERATOR-01`）与商业范围 `SYN-SCOPE-01` 的渠道择优取数登记（无约束，计价范围 `SYN-SCOPE-01`，只登平邮）。这两本册没有受控 CLI；册上已有这个范围的登记时不动它 |

`demo-run/72-label-channel-selection.sh`（要 `up.sh` 起好的环境）走两件：第一件自动选出平邮并建立面单交易；第二件先把优先登上、与平邮同一张成本卡，择优答并列，再由配置员裁给优先并建立。收尾把取数登回只有平邮；中途停下时也会尽力登回去，没登回去的话下一次跑开头会先登回。两件都停在已接受、不收寄，各占一件的冻结余额（见 `demo-run/README.md` 的补余额一条）。种子不登渠道端点；这一段的两笔面单交易停在已建立，之后手工标成已提交、录结果。连接器那一路（登渠道端点、发往渠道买面单、清单发往渠道、拉轨迹）在 `demo-run/74-label-channel-connector.sh`，对着 `up.sh` 起的合成对端 `usps-peer/` 走。

