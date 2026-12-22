# 上线线与冻结清单（2026-10-27）

Status: Accepted——2026-10-27 用户同意（会话 tops-20 提议：「定一条硬线，线以外的票冻结；新发现不挡上线的只记清单，不立票」，用户答「同意」）。

本文件是冻结范围的单一权威。起因：开工三个月、819 张票，2026-10-19 至 10-25 一周新开 213 张、关掉约 140 张，开着的待分诊票大多来自评审、复核与审计；首发八个切片的机制半边 2026-08-28 已达标，之后的票多是「再查一遍还缺什么」，票池不会自己清空。

取证基线 main `c482b3aee`：开着的票 111 张 = 上线前必须 2 + 冻结 101 + 本次关掉 6 + 记录件 2。分级沿用 [needs-triage 分诊（2026-10-26）](./needs-triage-sweep-2026-10-26.md)。

> 计数更正（同日）：上面 111 张只扫了 `issues/` 目录下的票，漏了票面直接放在 `docs-consistency/code/` 下的那一队。那一队由 tops-26 复核，见「六」：必须解决 6 张、冻结 18 张、在途做完为止 4 张。合起来：上线前必须 8 张、冻结 119 张、在途 4 张。


> 上调（2026-10-27 同日）：psb/05 预走之后，用户同意把 product-strategy-boundary/10、/22 由 R3 移进「一之二、限量生产前必须」，冻结由 101 张减为 99 张，R3 由 60 张减为 58 张；上面「取证基线」那句计数照原样保留，是当时的取证。
## 上线线

可以给第一家客户看，指三条同时成立：

1. 合成演示动线能走通（下面「上线前必须」第 2 张在演练里收口）。
2. 首方五个客户口能用：补充、撤回、索赔、修订、取消（first-party-api/06–12）已进 main，演示脚本 `scripts/demo-seeds/walk-customer-command-faces.sh` 实走过。
3. 挡上线的票清零：2026-10-26 分诊的两张 R1（first-party-api/04、docs-consistency/code/97）已 resolved，加上下面「上线前必须」第 1 张。

挡上线的口径（照 [demo-chain-gaps 分诊](./demo-chain-gaps/triage-2026-10-19.md) A 组）：真实租户上线当天就撞且无绕法，或会丢数据、答错而没人看得见。

> 上线线达成（2026-10-28）：三条同时成立——合成演示动线在 main `da577c6db` 上零绕法走通（[psb/05](./product-strategy-boundary/issues/05-demo-journey-criterion-evidence.md)「收口重走」「补走」两节，证据记 `S`；申报发送由 PSB/10 第 1 项接上，证据见同票「发送追记」）；首方五个客户口可用；挡上线的票清零（本节各票、「六」docs-consistency/code 六张、[launch-wiring](./launch-wiring/README.md) 01–08 均已 resolved）。此后新发现照「五」记。

## 一、上线前必须（2 张）

另有 docs-consistency/code 队列 6 张（code/27、37、43、18、03、34），由 tops-26 认领，理由与解冻条件见「六」。

| 票 | 为什么挡 |
|---|---|
| [envelope-id-bounds/issues/01-remaining-envelope-ids-still-concatenate-instance-references.md](./envelope-id-bounds/issues/01-remaining-envelope-ids-still-concatenate-instance-references.md) | 运输履约各口的信封 ID 仍原样串接租户、委托、包裹等引用；真实租户的标识一长就入不了队，交接只留一条没人重发的续办引用，主链静默断开。其余各口已改指纹，门禁 `TestEveryEnvelopeIDIsMintedAsAFingerprint` 的例外清单登着去处，余下是照做的活。 **2026-10-27 已进 main（`c66b9f672`），resolved。** |
| [launch-wiring/issues/07-confirmed-charge-does-not-convert-the-freeze-or-exposure.md](./launch-wiring/issues/07-confirmed-charge-does-not-convert-the-freeze-or-exposure.md) | 2026-10-28 收口重走撞出：费用确认后冻结与信用暴露不转正式扣费也不释放，占用只增不减；授信客户付清也回不来额度，发到一定件数后新委托全拒、无绕法。 |
| [product-strategy-boundary/issues/05-demo-journey-criterion-evidence.md](./product-strategy-boundary/issues/05-demo-journey-criterion-evidence.md) | 收口那一步：首个租户上线前的演练里把合成演示动线重走一遍，逐格确认不停在「未配置」。不是写代码，是演练。 |

## 一之二、限量生产前必须（2 张）

2026-10-27 用户同意（会话提议：「不挡上线线，但改成进限量生产前必须做，现在就排期」，用户答「需要」）。起因是 [psb/05「预走」](./product-strategy-boundary/issues/05-demo-journey-criterion-evidence.md)：主链走到终局，停在这两处。

**为什么不在「一」里**：上线线是「可以给第一家客户看」，演示动线不缺这两格。**为什么不是 R3**：[PILOT-SCOPE](../docs/product/PILOT-SCOPE.md) 把两件都写成首发必须用真实对象验证——「首发必须以真实试点包裹验证正常关务申报链路，包括适用的申报就绪、授权提交、提交尝试、技术回执……」与「首发必须使用一个真实账期验证客户运营应收、供应商预期成本、供应商真实账单主张、对账单……的正常闭环」。第一票真实申报、第一个真实账期一到就撞，产品里没有路可走，属「上线当天就撞且无绕法」，只是时点在限量生产。两张都只做机制与产品策略半边，用 `SYN-` 数据对合成对端走通、证据记 `S`；真实服务商通道、账期都是租户取值，留空答`未配置`。

绕法（只撑演示与影子阶段，不撑正式验收）：申报由运营线下发出、报关服务商照常经集成客户端回传结果（预走实测归属得上申报版本）；结算按预估客户费用线下出账。

| 票 | 这次上调的范围 | 留在冻结里的 |
|---|---|---|
| [product-strategy-boundary/issues/10-cc-declaration-channel-and-public-regulatory-reference-configuration.md](./product-strategy-boundary/issues/10-cc-declaration-channel-and-public-regulatory-reference-configuration.md) | 第 1 项申报发送通道：至少一种连接器形态对合成报关服务商跑通「授权确认 → 提交尝试 → 技术回执」，技术回执按 ADR-0242 归提交尝试。**2026-10-28 已进 main（ADR-0342：dispatch 经登记通道发出、发送事实与异步技术回执），第 1 项完成。** | 第 2–7 项（参考配置样板与待核各项） |
| [product-strategy-boundary/issues/22-settlement-orchestrations-assembly-and-triggers.md](./product-strategy-boundary/issues/22-settlement-orchestrations-assembly-and-triggers.md) | 费用确认、截单发布、供应商账单接收与审核的装配与入口，以及确认与截单的内置触发。**2026-10-28 已进 main（确认、截单发布与到点截单、供应商账单接收与审核），本票 resolved。** | 费用调整（先裁票面「要裁的」第 3 项）、成本分摊、赔付金额（首发只做受控模拟）。**2026-11-11 用户点名解冻成本分摊里的一半**：派生经营结果，先只对面单渠道服务的包裹，由 [commercial-four-module-requirements/05](./commercial-four-module-requirements/issues/05-operating-results-are-derived-per-parcel-from-direct-charges-and-costs.md) 承接；共享成本的分摊、费用调整与赔付金额照旧冻结 |

排期：等 tops-26 名下的 6 张 code 票进 main 后先做 10（量小，与那批同在 customs-compliance），再做 22。解冻条件即本节，不再看「首个租户撞上」。

## 二、冻结（100 张）

> 补入（2026-11-09）：operator-access-administration/03 补进「未进那次分诊的」一表（立于冻结之后、一直是草稿），冻结由 99 张增为 100 张，该表由 11 张增为 12 张；上面「取证基线」与「上调」两处计数照原样保留，是当时的取证。

- 票面 Status 改为 `ready-for-human——2026-10-27 冻结到首个租户上线之后……`，保留「此前…」链；代理不认领，分诊扫描不再重读。`ready-for-human` 不进 `scripts/owner-review-queue.ps1` 的「等 owner 拍板」一节，冻结不给你添待裁项。
- 草稿（`draft`）与已是 `ready-for-human` 的几张票面不动，以本表为准。
- 父票怎么记：见 [issue-tracker](../docs/agents/issue-tracker.md)「Complete a parent」。
- 解冻：首个租户的真实使用撞上了，或用户点名。R2 是首批候选，按租户实际用到的流程挑，例如租户用集运袋，就把 80、81、92、122 同批解冻。
- 解冻时按 2026-10-26 分诊「同一个毛病可合并的」A–G 成族做，不逐张做。

### R2：上线后尽快（30 张，首批解冻候选）

| 票 | 一句话（2026-10-26 分诊） |
|---|---|
| [demo-chain-gaps/issues/104-unbound-buy-cost-cards-get-no-zone-on-the-formal-evaluation.md](./demo-chain-gaps/issues/104-unbound-buy-cost-cards-get-no-zone-on-the-formal-evaluation.md) | 未绑目录的卡正式评价ZONE_UNRESOLVED，绕法为绑目录 |
| [demo-chain-gaps/issues/109-capacity-quantities-are-whole-numbers-while-preparation-demand-is-decimal.md](./demo-chain-gaps/issues/109-capacity-quantities-are-whole-numbers-while-preparation-demand-is-decimal.md) | 容量量只收整数，小数重量往上取整，写1.5答400 |
| [demo-chain-gaps/issues/114-deterministic-failures-answered-as-retryable-undecided-across-consumers.md](./demo-chain-gaps/issues/114-deterministic-failures-answered-as-retryable-undecided-across-consumers.md) | 确定性失败答成可重试未决，响亮但占分区 |
| [demo-chain-gaps/issues/120-movement-facts-before-a-pickup-attempt-or-carrier-segment-are-not-backfilled.md](./demo-chain-gaps/issues/120-movement-facts-before-a-pickup-attempt-or-carrier-segment-are-not-backfilled.md) | 揽收执行立的段上先到的移动事实不回补 |
| [demo-chain-gaps/issues/122-handover-gate-reading-does-not-expand-consolidation-unit-members.md](./demo-chain-gaps/issues/122-handover-gate-reading-does-not-expand-consolidation-unit-members.md) | 交出门禁读数不展开集运成员，被扣包裹读成不受门禁 |
| [demo-chain-gaps/issues/124-customs-layer-conflict-relation-and-tracking-signal.md](./demo-chain-gaps/issues/124-customs-layer-conflict-relation-and-tracking-signal.md) | 关务同层冲突说不出对方，VE不立待确认信号 |
| [demo-chain-gaps/issues/152-delivery-dispatch-reask-has-no-in-process-driver.md](./demo-chain-gaps/issues/152-delivery-dispatch-reask-has-no-in-process-driver.md) | 重问无驱动、无门铃，补齐后要人去按 |
| [demo-chain-gaps/issues/153-delivery-requirement-owners-ring-no-doorbell-when-they-fill-in.md](./demo-chain-gaps/issues/153-delivery-requirement-owners-ring-no-doorbell-when-they-fill-in.md) | 重问无驱动、无门铃，补齐后要人去按 |
| [demo-chain-gaps/issues/154-network-reassessment-not-judged-triggers-resume-after-registration.md](./demo-chain-gaps/issues/154-network-reassessment-not-judged-triggers-resume-after-registration.md) | NR复核入账未判后，补登记不续办 |
| [demo-chain-gaps/issues/162-commission-start-does-not-rederive-when-the-first-participation-is-corrected.md](./demo-chain-gaps/issues/162-commission-start-does-not-rederive-when-the-first-participation-is-corrected.md) | 首个参与被更正后委托开始时点不重派生 |
| [demo-chain-gaps/issues/168-price-card-has-no-retirement-without-a-same-plan-successor.md](./demo-chain-gaps/issues/168-price-card-has-no-retirement-without-a-same-plan-successor.md) | 价卡错登到另一方案/无后继，旧卡退不了场 |
| [demo-chain-gaps/issues/173-route-cost-basis-reads-price-cards-by-version-without-folding-closures.md](./demo-chain-gaps/issues/173-route-cost-basis-reads-price-cards-by-version-without-folding-closures.md) | 线路成本依据按版本点读，不折价卡收尾 |
| [demo-chain-gaps/issues/34-network-routing-replanned-route-envelope-and-tf-preparation-consumer.md](./demo-chain-gaps/issues/34-network-routing-replanned-route-envelope-and-tf-preparation-consumer.md) | 改路新计划无运输准备且无再准备口 |
| [demo-chain-gaps/issues/36-tf-authorized-re-preparation-request-face.md](./demo-chain-gaps/issues/36-tf-authorized-re-preparation-request-face.md) | 改路新计划无运输准备且无再准备口 |
| [demo-chain-gaps/issues/39-buy-evaluation-request-handoff-does-not-separate-deterministic-rejection.md](./demo-chain-gaps/issues/39-buy-evaluation-request-handoff-does-not-separate-deterministic-rejection.md) | 确定性失败答成可重试未决，响亮但占分区 |
| [demo-chain-gaps/issues/40-capacity-pool-capacity-correction-has-no-entry.md](./demo-chain-gaps/issues/40-capacity-pool-capacity-correction-has-no-entry.md) | 容量池更正无入口，缩容形不成缺口 |
| [demo-chain-gaps/issues/41-transport-commission-handoff-does-not-separate-deterministic-rejection.md](./demo-chain-gaps/issues/41-transport-commission-handoff-does-not-separate-deterministic-rejection.md) | 确定性失败答成可重试未决，响亮但占分区 |
| [demo-chain-gaps/issues/54-charge-occurrence-registration-does-not-separate-deterministic-agreement-check-failures.md](./demo-chain-gaps/issues/54-charge-occurrence-registration-does-not-separate-deterministic-agreement-check-failures.md) | 确定性失败答成可重试未决，响亮但占分区 |
| [demo-chain-gaps/issues/55-load-assignment-revision-and-withdrawal-entries-are-not-wired.md](./demo-chain-gaps/issues/55-load-assignment-revision-and-withdrawal-entries-are-not-wired.md) | 装载分配撤回/改版无入口，池占着不放 |
| [demo-chain-gaps/issues/56-allocation-guarantee-lapses-when-the-reservation-expires-before-departure.md](./demo-chain-gaps/issues/56-allocation-guarantee-lapses-when-the-reservation-expires-before-departure.md) | 预占先于出发到期，分配保障静默失效 |
| [demo-chain-gaps/issues/77-charge-occurrence-fact-reads-do-not-separate-unrehydratable-rows.md](./demo-chain-gaps/issues/77-charge-occurrence-fact-reads-do-not-separate-unrehydratable-rows.md) | 确定性失败答成可重试未决，响亮但占分区 |
| [demo-chain-gaps/issues/80-a-consolidation-unit-handover-does-not-move-member-control.md](./demo-chain-gaps/issues/80-a-consolidation-unit-handover-does-not-move-member-control.md) | 集运袋交接成员控制失真，在身控制重复累积 |
| [demo-chain-gaps/issues/81-control-source-chain-recompute-has-no-disposition-face.md](./demo-chain-gaps/issues/81-control-source-chain-recompute-has-no-disposition-face.md) | 集运袋交接成员控制失真，在身控制重复累积 |
| [demo-chain-gaps/issues/89-actual-fulfillment-formation-blocks-later-envelopes-in-the-handover-and-delivery-partitions.md](./demo-chain-gaps/issues/89-actual-fulfillment-formation-blocks-later-envelopes-in-the-handover-and-delivery-partitions.md) | 计费形成停住时挡同对象后续交接与追踪信封 |
| [demo-chain-gaps/issues/90-handover-consumers-retry-deterministic-rebuild-failures-as-undecided.md](./demo-chain-gaps/issues/90-handover-consumers-retry-deterministic-rebuild-failures-as-undecided.md) | 确定性失败答成可重试未决，响亮但占分区 |
| [demo-chain-gaps/issues/92-a-node-intake-does-not-see-a-control-established-by-handover-in.md](./demo-chain-gaps/issues/92-a-node-intake-does-not-see-a-control-established-by-handover-in.md) | 集运袋交接成员控制失真，在身控制重复累积 |
| [demo-chain-gaps/issues/99-handover-scope-summary-counts-one-object-twice-under-the-same-scope.md](./demo-chain-gaps/issues/99-handover-scope-summary-counts-one-object-twice-under-the-same-scope.md) | 交接范围汇总同对象计两次（读面答错） |
| [first-party-api/issues/02-per-client-rate-limit-and-quota.md](./first-party-api/issues/02-per-client-rate-limit-and-quota.md) | 首方API无按client限流，一个重试环拖慢全租户 |
| [no-consolidation-fact-provenance/issues/02-concurrent-same-source-writes-can-commit-the-losers-unit-update.md](./no-consolidation-fact-provenance/issues/02-concurrent-same-source-writes-can-commit-the-losers-unit-update.md) | 同源并发异内容，输家的单元更新照样提交 |
| [product-strategy-boundary/issues/35-built-in-customs-case-trigger-from-acceptance.md](./product-strategy-boundary/issues/35-built-in-customs-case-trigger-from-acceptance.md) | 关务立案只有运营手工口，无内置派生 |

### R3：不急（58 张）

| 票 | 一句话（2026-10-26 分诊） |
|---|---|
| [auto-reroute-demo-reachability/issues/02-syn-vertical-run-reaches-reroute-after-lapse.md](./auto-reroute-demo-reachability/issues/02-syn-vertical-run-reaches-reroute-after-lapse.md) | 演示用例与runbook，替身测试已覆盖分派 |
| [demo-chain-gaps/issues/107-demo-notification-policy-names-the-view-disclosure-policy.md](./demo-chain-gaps/issues/107-demo-notification-policy-names-the-view-disclosure-policy.md) | 种子键错，但通知编排无cmd装配 |
| [demo-chain-gaps/issues/110-demo-transport-seeds-have-no-guard-for-three-leg-preparation-coverage.md](./demo-chain-gaps/issues/110-demo-transport-seeds-have-no-guard-for-three-leg-preparation-coverage.md) | 演示班期覆盖缺守卫用例，整洁性 |
| [demo-chain-gaps/issues/112-node-control-transfer-out-reference-names-only-the-handover-version.md](./demo-chain-gaps/issues/112-node-control-transfer-out-reference-names-only-the-handover-version.md) | 转出引用指不回具体交接，控制正确性不受影响 |
| [demo-chain-gaps/issues/117-projection-entries-are-stored-without-their-supersession.md](./demo-chain-gaps/issues/117-projection-entries-are-stored-without-their-supersession.md) | 投影条目不带前身，查阅少说，不答错 |
| [demo-chain-gaps/issues/118-final-voidance-and-cross-kind-rejudgment-into-the-projection.md](./demo-chain-gaps/issues/118-final-voidance-and-cross-kind-rejudgment-into-the-projection.md) | 终局失效异种改判，罕见且ADR待接受 |
| [demo-chain-gaps/issues/119-customer-tracking-view-locates-by-the-customers-own-parcel-reference.md](./demo-chain-gaps/issues/119-customer-tracking-view-locates-by-the-customers-own-parcel-reference.md) | 按客户参考定位视图，增强 |
| [demo-chain-gaps/issues/125-concurrent-same-source-results-with-different-content-answer-existing-result.md](./demo-chain-gaps/issues/125-concurrent-same-source-results-with-different-content-answer-existing-result.md) | 同源并发异内容后到者答已有，极罕见 |
| [demo-chain-gaps/issues/148-commercial-version-supersession-write-face.md](./demo-chain-gaps/issues/148-commercial-version-supersession-write-face.md) | 收尾替代/管理台表单，增强 |
| [demo-chain-gaps/issues/149-admin-web-commercial-version-closure-forms.md](./demo-chain-gaps/issues/149-admin-web-commercial-version-closure-forms.md) | 收尾替代/管理台表单，增强 |
| [demo-chain-gaps/issues/151-stalled-evaluation-queue-has-no-operator-view.md](./demo-chain-gaps/issues/151-stalled-evaluation-queue-has-no-operator-view.md) | 停着的评价请求无查阅面，读面 |
| [demo-chain-gaps/issues/156-admin-web-manual-external-fact-forms-replace-json-entry.md](./demo-chain-gaps/issues/156-admin-web-manual-external-fact-forms-replace-json-entry.md) | 管理台逐字段表单，展示 |
| [demo-chain-gaps/issues/157-integration-client-adoptions-record-the-submitting-client.md](./demo-chain-gaps/issues/157-integration-client-adoptions-record-the-submitting-client.md) | 集成客户端族不记提交端，审计增强 |
| [demo-chain-gaps/issues/159-integration-client-registration-faces-cap-the-request-body.md](./demo-chain-gaps/issues/159-integration-client-registration-faces-cap-the-request-body.md) | 集成登记口不限请求体，仅已登记客户端可达 |
| [demo-chain-gaps/issues/160-unadoption-leaves-actual-fulfillment-unformed-entries-and-revision-catch-up-lists-unadopted-segments.md](./demo-chain-gaps/issues/160-unadoption-leaves-actual-fulfillment-unformed-entries-and-revision-catch-up-lists-unadopted-segments.md) | 解除采用/取消的边角，运营可见可绕 |
| [demo-chain-gaps/issues/161-closing-an-agreement-version-named-by-in-flight-commissions-raises-no-prompt.md](./demo-chain-gaps/issues/161-closing-an-agreement-version-named-by-in-flight-commissions-raises-no-prompt.md) | 解除采用/取消的边角，运营可见可绕 |
| [demo-chain-gaps/issues/163-a-cancellation-dated-after-the-start-has-no-correction-face.md](./demo-chain-gaps/issues/163-a-cancellation-dated-after-the-start-has-no-correction-face.md) | 解除采用/取消的边角，运营可见可绕 |
| [demo-chain-gaps/issues/164-whether-a-cancellation-reached-the-provider-is-not-recorded.md](./demo-chain-gaps/issues/164-whether-a-cancellation-reached-the-provider-is-not-recorded.md) | 解除采用/取消的边角，运营可见可绕 |
| [demo-chain-gaps/issues/165-customs-docs-name-the-delivery-gate-preview-as-a-request-timing.md](./demo-chain-gaps/issues/165-customs-docs-name-the-delivery-gate-preview-as-a-request-timing.md) | 关务文档补写派送前问询 |
| [demo-chain-gaps/issues/169-admin-web-price-card-closure-forms.md](./demo-chain-gaps/issues/169-admin-web-price-card-closure-forms.md) | 收尾替代/管理台表单，增强 |
| [demo-chain-gaps/issues/170-booking-answer-bounce-register-has-no-retention-or-aggregation.md](./demo-chain-gaps/issues/170-booking-answer-bounce-register-has-no-retention-or-aggregation.md) | 门禁问询/挡回册无保留期或限流，容量增长 |
| [demo-chain-gaps/issues/171-gate-previews-are-scoped-to-the-asking-devices-work-and-leave-a-trace.md](./demo-chain-gaps/issues/171-gate-previews-are-scoped-to-the-asking-devices-work-and-leave-a-trace.md) | 门禁问询/挡回册无保留期或限流，容量增长 |
| [demo-chain-gaps/issues/172-customs-judgement-register-grows-with-every-gate-preview.md](./demo-chain-gaps/issues/172-customs-judgement-register-grows-with-every-gate-preview.md) | 门禁问询/挡回册无保留期或限流，容量增长 |
| [demo-chain-gaps/issues/35-network-routing-route-deviation-consumes-movement-facts.md](./demo-chain-gaps/issues/35-network-routing-route-deviation-consumes-movement-facts.md) | 读面、展示或下游信号增强 |
| [demo-chain-gaps/issues/37-confirmed-booking-capacity-relationship.md](./demo-chain-gaps/issues/37-confirmed-booking-capacity-relationship.md) | 读面、展示或下游信号增强 |
| [demo-chain-gaps/issues/38-admin-web-transport-schedule-section-reads-connection-and-nodes.md](./demo-chain-gaps/issues/38-admin-web-transport-schedule-section-reads-connection-and-nodes.md) | 读面、展示或下游信号增强 |
| [demo-chain-gaps/issues/44-tf-re-prepares-on-node-actual-measurement.md](./demo-chain-gaps/issues/44-tf-re-prepares-on-node-actual-measurement.md) | 实测登记册未落，准备按申报判，无实测可读 |
| [demo-chain-gaps/issues/45-admin-web-transport-preparation-section.md](./demo-chain-gaps/issues/45-admin-web-transport-preparation-section.md) | 读面、展示或下游信号增强 |
| [demo-chain-gaps/issues/46-capacity-reservations-have-no-per-reservation-review-registry.md](./demo-chain-gaps/issues/46-capacity-reservations-have-no-per-reservation-review-registry.md) | 读面、展示或下游信号增强 |
| [demo-chain-gaps/issues/47-capacity-demand-from-a-preparation-snapshot-is-not-read-back.md](./demo-chain-gaps/issues/47-capacity-demand-from-a-preparation-snapshot-is-not-read-back.md) | 预占声明快照不回读核，运营声明可绕 |
| [demo-chain-gaps/issues/49-booking-does-not-check-schedule-against-commission-scope.md](./demo-chain-gaps/issues/49-booking-does-not-check-schedule-against-commission-scope.md) | 票面等用户决定，本身是范围增强 |
| [demo-chain-gaps/issues/51-supplier-agreement-catalogue-does-not-show-charge-conditions.md](./demo-chain-gaps/issues/51-supplier-agreement-catalogue-does-not-show-charge-conditions.md) | 目录读面/规则在线登记，展示与便利 |
| [demo-chain-gaps/issues/52-departure-gate-signal-rule-has-no-online-registration-or-catalogue-read.md](./demo-chain-gaps/issues/52-departure-gate-signal-rule-has-no-online-registration-or-catalogue-read.md) | 目录读面/规则在线登记，展示与便利 |
| [demo-chain-gaps/issues/58-adoption-does-not-check-commission-members-against-segment-objects.md](./demo-chain-gaps/issues/58-adoption-does-not-check-commission-members-against-segment-objects.md) | 票面等用户决定，本身是范围增强 |
| [demo-chain-gaps/issues/72-admin-web-route-plans-shows-planned-legs.md](./demo-chain-gaps/issues/72-admin-web-route-plans-shows-planned-legs.md) | 读面、展示或下游信号增强 2026-11-01 用户点名解冻（管理台改版「不要留下尾巴」），已 resolved |
| [demo-chain-gaps/issues/73-route-reassessments-register-lists-the-new-plan-legs.md](./demo-chain-gaps/issues/73-route-reassessments-register-lists-the-new-plan-legs.md) | 读面、展示或下游信号增强 |
| [demo-chain-gaps/issues/76-cancellation-charge-only-registers-at-booking-level.md](./demo-chain-gaps/issues/76-cancellation-charge-only-registers-at-booking-level.md) | 票面等用户决定，本身是范围增强 |
| [demo-chain-gaps/issues/79-admin-web-handover-register-shows-declared-nodes.md](./demo-chain-gaps/issues/79-admin-web-handover-register-shows-declared-nodes.md) | 读面、展示或下游信号增强 |
| [demo-chain-gaps/issues/84-route-reassessment-register-shows-the-trigger-control-and-location.md](./demo-chain-gaps/issues/84-route-reassessment-register-shows-the-trigger-control-and-location.md) | 读面、展示或下游信号增强 |
| [demo-chain-gaps/issues/86-blocked-handover-gate-readings-raise-exception-signals.md](./demo-chain-gaps/issues/86-blocked-handover-gate-readings-raise-exception-signals.md) | 读面、展示或下游信号增强 |
| [demo-chain-gaps/issues/87-handover-register-shows-the-gate-reading-bases.md](./demo-chain-gaps/issues/87-handover-register-shows-the-gate-reading-bases.md) | 读面、展示或下游信号增强 |
| [demo-chain-gaps/issues/91-a-handover-in-that-names-no-unit-has-no-node-reconciliation.md](./demo-chain-gaps/issues/91-a-handover-in-that-names-no-unit-has-no-node-reconciliation.md) | 交进节点对不上实物，无对账面，低频 |
| [demo-chain-gaps/issues/93-blocked-delivery-gate-readings-raise-exception-signals.md](./demo-chain-gaps/issues/93-blocked-delivery-gate-readings-raise-exception-signals.md) | 读面、展示或下游信号增强 |
| [first-party-api/issues/01-customer-api-scopes-and-account-binding-cardinality.md](./first-party-api/issues/01-customer-api-scopes-and-account-binding-cardinality.md) | scope粒度/可观测/管理台提交页，增强 |
| [first-party-api/issues/03-per-client-observability.md](./first-party-api/issues/03-per-client-observability.md) | scope粒度/可观测/管理台提交页，增强 |
| [first-party-api/issues/05-admin-web-submission-page-has-no-customer-credential.md](./first-party-api/issues/05-admin-web-submission-page-has-no-customer-credential.md) | scope粒度/可观测/管理台提交页，增强 |
| [operator-channel/issues/53-shipment-request-views-tenant-wide-operator-read-and-isolated-read-switch-retires.md](./operator-channel/issues/53-shipment-request-views-tenant-wide-operator-read-and-isolated-read-switch-retires.md) | 读面、文档词条、运维重放口 |
| [price-card-import/issues/07-parcel-pricing-context-gains-approval-duty-rule-and-operator-subject-terms.md](./price-card-import/issues/07-parcel-pricing-context-gains-approval-duty-rule-and-operator-subject-terms.md) | 读面、文档词条、运维重放口 |
| [product-strategy-boundary/issues/06-ps-acceptance-and-label-selection-judgment-methods.md](./product-strategy-boundary/issues/06-ps-acceptance-and-label-selection-judgment-methods.md) | 产品策略伞票，含未装配路径与参考配置 |
| [product-strategy-boundary/issues/07-pc-authorization-coordinates-and-role-models.md](./product-strategy-boundary/issues/07-pc-authorization-coordinates-and-role-models.md) | 产品策略伞票，含未装配路径与参考配置 |
| [product-strategy-boundary/issues/08-no-current-valid-measurement-derivation.md](./product-strategy-boundary/issues/08-no-current-valid-measurement-derivation.md) | 产品策略伞票，含未装配路径与参考配置 |
| [product-strategy-boundary/issues/09-tf-fulfillment-judgment-methods-and-connectors.md](./product-strategy-boundary/issues/09-tf-fulfillment-judgment-methods-and-connectors.md) | 产品策略伞票，含未装配路径与参考配置 |
| [product-strategy-boundary/issues/11-ve-eta-triage-disclosure-methods-and-notification-connector.md](./product-strategy-boundary/issues/11-ve-eta-triage-disclosure-methods-and-notification-connector.md) | 产品策略伞票，含未装配路径与参考配置 |
| [product-strategy-boundary/issues/13-pg-hard-risk-detection-and-evidence-storage-connector.md](./product-strategy-boundary/issues/13-pg-hard-risk-detection-and-evidence-storage-connector.md) | 产品策略伞票，含未装配路径与参考配置 |
| [product-strategy-boundary/issues/14-pp-postal-prefix-granularity-and-public-unit-reference-configuration.md](./product-strategy-boundary/issues/14-pp-postal-prefix-granularity-and-public-unit-reference-configuration.md) | 产品策略伞票，含未装配路径与参考配置 |
| [product-strategy-boundary/issues/33-intake-qualification-node-authority-has-no-registration-path.md](./product-strategy-boundary/issues/33-intake-qualification-node-authority-has-no-registration-path.md) | 结算余项触发/节点作证/关务授权其余格 |
| [product-strategy-boundary/issues/36-submission-authorization-business-role-face-remainder.md](./product-strategy-boundary/issues/36-submission-authorization-business-role-face-remainder.md) | 结算余项触发/节点作证/关务授权其余格 |
| [ve-008-late-account-rederive/issues/04-ops-replay-endpoint-blocked-on-par-int-01.md](./ve-008-late-account-rederive/issues/04-ops-replay-endpoint-blocked-on-par-int-01.md) | 读面、文档词条、运维重放口 |

### 未进那次分诊的（12 张）

| 票 | 现状 |
|---|---|
| [demo-chain-gaps/issues/179-a-control-fact-segment-half-left-owing-has-no-continuation-entry.md](./demo-chain-gaps/issues/179-a-control-fact-segment-half-left-owing-has-no-continuation-entry.md) | 控制事实进段欠着的那一半无续办入口；票面自评 R3，形状已代决；票面已改冻结 |
| [demo-chain-gaps/issues/181-planned-leg-window-basis-spelling-and-reading-are-written-twice-across-nr-and-tf.md](./demo-chain-gaps/issues/181-planned-leg-window-basis-spelling-and-reading-are-written-twice-across-nr-and-tf.md) | 计划段窗口依据 NR、TF 各写一份；两侧今天一致，票面自评 R3；票面已改冻结 |
| [demo-chain-gaps/issues/158-settlement-policy-not-adopted-has-no-resumption-path.md](./demo-chain-gaps/issues/158-settlement-policy-not-adopted-has-no-resumption-path.md) | 结算政策没采用的那一拍无续办路；原等 SA、PC owner 裁，冻结后不必现在裁；票面已改冻结 |
| [no-directional-basis/issues/01-consolidation-adds-members-without-any-directional-basis.md](./no-directional-basis/issues/01-consolidation-adds-members-without-any-directional-basis.md) | 偏离标记半边已进 main；余下读面半边随一线作业端；票面已改冻结 |
| [no-directional-basis/issues/02-network-routing-has-no-routing-instruction-or-consolidation-compatibility-judgment.md](./no-directional-basis/issues/02-network-routing-has-no-routing-instruction-or-consolidation-compatibility-judgment.md) | NR 路由指令与集运兼容判断；随一线作业端，原排在演示动线走通之后；票面已改冻结 |
| [label-channel-service-first-release/issues/20-tracking-pull-beat.md](./label-channel-service-first-release/issues/20-tracking-pull-beat.md) | draft；随 product-strategy-boundary/09 外部轨迹连接器 |
| [label-channel-service-first-release/issues/22-rejudge-pending-facts-by-registered-rule.md](./label-channel-service-first-release/issues/22-rejudge-pending-facts-by-registered-rule.md) | draft；随票 20 |
| [operator-workspace-gaps/issues/03-customer-account-onboarding-readiness.md](./operator-workspace-gaps/issues/03-customer-account-onboarding-readiness.md) | draft；开户就绪清单——首个客户开户时若人工核对太费事，第一个解冻 |
| [pp-pricing-input-seams/issues/04-no-actual-measurement-registry-and-valid-measurements-read-port.md](./pp-pricing-input-seams/issues/04-no-actual-measurement-registry-and-valid-measurements-read-port.md) | draft；NO 实际测量登记册 |
| [operator-access-administration/issues/03-commercial-small-registrations.md](./operator-access-administration/issues/03-commercial-small-registrations.md) | draft；2026-11-09 补入：解析键、注册号类型、审批职责规则三类登记只有受控 CLI，管理台没有登记面，不挡上线；与 price-card-import/07 同批解冻 |
| [admin-web-bundle-size/issues/02-icon-picker-off-main-entry-and-chunk-gate.md](./admin-web-bundle-size/issues/02-icon-picker-off-main-entry-and-chunk-gate.md) | 已是 ready-for-human（上线后再做），不改 |
| [seed-completeness/issues/03-pricing-network-and-gaps.md](./seed-completeness/issues/03-pricing-network-and-gaps.md) | block 1、2 已了；接管写侧另立 takeover-write-side，不改 |

## 三、本次关掉（6 张）

| 票 | 理由 |
|---|---|
| [product-strategy-boundary/issues/26-demo-tenant-adopts-the-pre-acceptance-estimate-form.md](./product-strategy-boundary/issues/26-demo-tenant-adopts-the-pre-acceptance-estimate-form.md) | 完成记录里的三笔行为代码 `45247ce0`、`21b102fd`、`15a7e77b` 都已在 main（2026-10-27 逐笔 `git merge-base --is-ancestor` 核过），只是票面一直没改 |
| [syn-wall-door-audit/issues/01-access-channel-registry-and-first-real-intake.md](./syn-wall-door-audit/issues/01-access-channel-registry-and-first-real-intake.md) | 本票自己写的关闭条件已满足：客户一半由 first-party-api/00 承接，该票 2026-10-19 已 resolved；操作者一半归 operator-channel |
| [seed-completeness/issues/04-runtime-demo-data.md](./seed-completeness/issues/04-runtime-demo-data.md) | 步 0 已进 main；步 1、2 用户 2026-09-29 裁决不做 |
| [operator-workspace-gaps/issues/04-price-card-template-import-per-adr-0101.md](./operator-workspace-gaps/issues/04-price-card-template-import-per-adr-0101.md) | 跟踪容器，子票 price-card-import/01–06 全部 resolved（按 issue-tracker「Complete a parent」） |
| [product-strategy-boundary/issues/16-mechanism-gaps-without-a-ticket.md](./product-strategy-boundary/issues/16-mechanism-gaps-without-a-ticket.md) | 2026-10-26 分诊定为已失效：四项均已进 main，票面逐项记了 commit |
| [routing-first-cut/issues/14-reassessment-carries-no-customs-projection-so-improvement-reroute-is-unreachable.md](./routing-first-cut/issues/14-reassessment-carries-no-customs-projection-so-improvement-reroute-is-unreachable.md) | 2026-10-26 分诊定为已失效：复核命令已把关务投影带到证据视图，ADR-0250 改为入账未判 |

## 四、记录件，不动（2 份）

| 文件 | 说明 |
|---|---|
| [docs-consistency/issues/01-adr-suspension-chains-merge-record.md](./docs-consistency/issues/01-adr-suspension-chains-merge-record.md) | 附表（Status: Accepted），不是工作票 |
| [takeover-write-side/issues/01-proposed-adr.md](./takeover-write-side/issues/01-proposed-adr.md) | 已裁（decided，ADR-0154），不是工作票 |

## 五、新发现怎么记

- 挡上线的（口径见「上线线」），照常立票，并在「一」节加一行。
- 不挡上线的，**不立票、不派代理**，在下面「记录」追加一行：日期、现象一句、出处（票或文件）、建议分级。评审里「不挡」的意见同样记在这里，不另立后续票。
- 已在做、已认领的工作做完为止，不因本文件中断。

### 记录

- 2026-10-27｜五步发布流程里批准遇到「已变更」后，再点批准仍带旧摘要、继续得「已变更」，只能「重新开始」或去「待批准发布」页处理｜`apps/admin-web/src/pages/party/PublicationDraftFlow.tsx`；[owner 复核清单](./party-commercial-uiux-backend/owner-review.md)｜R3｜**已修**（2026-10-27 用户点名，main `5924a3df6`：答已变更的那一口按钮收回，区里摆「去「待批准发布」页核对」与「用表单上这份重新存为待批准」两条续办；作者自审后修订见其后一笔：发布口答的只留读回一条，重录没放行不覆盖已有各步）
- 2026-10-27｜查阅员的登记与发布页签被收起后，空态与说明文字仍写「在「登记」签登记第一个」之类指向被收起页签的话｜[party-commercial-uiux-backend/04](./party-commercial-uiux-backend/issues/04-operator-grants-self-read-and-write-entries-hidden.md)「已知」｜R3｜**已修**（2026-10-27 用户点名，main `619a757d0`：各页空态与说明经 `entryHint` 跟着入口走，收起时改说谁能用）
- 2026-10-27｜授予自查读口只被参与方与商业区用；计价、网络、关务、结算等区的写入口仍对查阅员摆出｜ADR-0315 越权风险点 5｜R3
- 2026-10-27｜`boundTenantOf`（`apps/admin-web/src/pages/operator-binding.ts`）对 JSON `null` 响应体会抛错，同款的 `heldGrantsOf` 已防｜party-commercial-uiux-backend/04 评审意见｜R3｜**已修**（2026-10-27 用户点名，main `1a2724d72`）
- 2026-10-27｜发布载荷的逐格问题多数领域错误仍答兜底码 `INVALID`，受控批文口与各 JSON 镜像登记口的问题不带码｜ADR-0316 越权风险点 2｜R3
- 2026-10-27｜已接受订舱在订舱已被运输开始消耗（申请不晚于委托开始）时既不能改答也取消不了（`CancelBooking` 答运输已开始）｜docs-consistency/code/02 的注释订正与评审（ADR-0204 决定三）｜R3
- 2026-10-27｜认定取消依据不成立后，对同一包裹的终局做同种更正重派生，可见性投影里暂有两份已采用终局（业务时间不同，不立分叉信号，不卡死）；要闭合须让终局记录带形成时的代次｜docs-consistency/code/76 的 ADR-0295 越权风险点 15｜R3（只在登记了该决定种类授予的租户上可达）
- 2026-10-27｜ETA 对客的上线前清单：规则册归属先裁清（可能与 ADR-0104、ADR-0136 冲突）、规则册登记口与读面、`FormETAHandler` 的生产调用方、停止展示边界执行方、门槛或规则版本单独变化的重判；这条链在生产上空转，ETA 一维对客仍答待确认｜docs-consistency/code/51 完成记录「上线前必做清单」｜R2（ETA 对客上线前才挡；code/07 已修存储与候选）
- 2026-10-27｜身份被后来纠正成另一件包裹后，已补到旧包裹上的出发、补问读数与阻断信号不撤，需 NO 交出身份纠正信封｜docs-consistency/code/74（ADR-0299 越权风险点）、code/103（ADR-0331）｜R3
- 2026-10-27｜注释里仍有若干对着旧版本讲的「不再是／此前／自票 N 起／今天没有」状态陈述（`receive_external_result_test.go`、`receive_on_adopted_funds_fact.go`、`handover_correction_enters_the_segment_test.go`、`trigger_delivery_dispatch_test.go` 等）｜docs-consistency/code/32 评审 N4｜R3
- 2026-10-27｜AT 盘点缺「引用行」桶：`AT-TF-157`–`161` 五行全仓零点名却留在 ① 桶，与 `AT-VE-189`–`195` 同一批场景双算（TF 的 ① 虚高 5，总览约 0.55%）｜docs-consistency/code/32 评审｜R3（归 docs-consistency/10）
- 2026-10-27｜导出类型 `PurchaseRuleVersionReference`、报文字段 `purchaseRuleVersion`、库列 `purchase_rule_version` 仍叫「采购规则版本」，实指评价命中的可执行价卡版本｜docs-consistency/code/55｜R3（下次因别的原因动这几处契约时顺手改名）
- 2026-10-27｜`scripts/owner-review-queue.ps1` 第二节 47 张里约 30 张的 `Blocked by:` 链接目标已全部 resolved，约三分之二是历史边；Windows PowerShell 5.1 未实跑｜docs-consistency/code/58 评审｜R3
- 2026-10-27｜首个带 PR 的推送需要看一次 Actions，确认 `generated-artifacts-pr.sh` 与 main 推送两种事件各自跑的步骤符合预期（本机无法验证）｜docs-consistency/code/57｜上线前一次性核对
- 2026-10-27｜上线清单必须有一条：核对「受理前估价采用」与「SELL 计费时点采用」两本册登了同一个范围，否则冻结额与预估客户费用出自两张卡｜docs-consistency/code/62（已冻结）｜上线前必核（清单项）｜范围将收窄（2026-11-12 注）：[ADR-0380](../docs/adr/0380-the-customer-contract-version-declares-ordered-sell-price-sources-and-settlement-hands-them-to-pricing-from-the-fixed-resolution.md) 之后，合同版本带销售价格约定的账户不读两本册上的计价范围，这一项只对旧规范化版本合同的账户还要核；代码由 [commercial-four-module-requirements/19](./commercial-four-module-requirements/issues/19-settlement-requests-sell-evaluations-with-the-contract-declared-scope-list.md) 承接，它进 `main` 之前照原样核
- 2026-10-27｜customs-compliance 的税费付款核对按（引用，版本）读 SA 的外部资金事实、不读事实类型也不看映射状态，认作代收本金或映到客户账户的事实只要付款人与金额对得上都可能被当税费付款证据｜docs-consistency/code/54 评审（ADR-0330 越权风险点）｜R3（既有盲区，建议付款核对排除收入类事实）
- 2026-10-27｜SA 把同一笔银行回款用不同引用采用两次并各认作代收本金时，代收与清分防不住：同一指令第二条到账能登记但移位撞 `UNDERFUNDED`，两条各有渠道报告的不同指令都能移位、待清分合计 2×；残留是 SA 采用口的来源身份去重｜docs-consistency/code/54 评审（ADR-0330 越权风险点 3）｜R3（不是本票新增，COD 不在试点范围）
- 2026-10-27｜`internal/architecture/partition_subject_registry_test.go` 文件头说「ID 与分区键同表达式的那些口，分区空间就是信封 ID 空间」，对运输履约 disposition_execution、exception_journey、offsite_pickup、regulatory_acceptance 与 transport_commission 已不严格成立（ID 是指纹，分区键是可读串）；同源门禁按语法剥单参调用，仍判同源，例外照留｜envelope-id-bounds/01 运输履约半边评审｜R3
- 2026-10-27｜disposition_execution 与 exception_journey 同键同事务入队，没有同事务不相撞用例（靠口名不同，代码上已成立）｜同上｜R3
- 2026-10-27｜动线上干线委托必须先于交给干线承运商的那次交接提交，反了段采用答 `SEGMENT_STARTED_BEFORE_COMMISSION`，只能另交一份业务时间更早的委托；动线脚本没写这条顺序｜[psb/05「预走」](./product-strategy-boundary/issues/05-demo-journey-criterion-evidence.md)｜R3（收口重走时写进动线脚本）
- 2026-10-27｜交接登记答 `SOURCE_NOT_ACCEPTED` 时不带原因（例如 `HANDED_OVER` 带了 `basis`），登记方只能读码排查｜同上｜R3
- 2026-10-27｜动线脚本「起 dispatch」一节仍说逐条投递失败不打日志，今天会打 `WARN` 并带失败码｜同上｜R3（收口重走时改脚本）
- 2026-10-27｜订舱口与承运答复收下已过期的班次（种子显式班 `SYN-SCHED-SZX-SIN-DAILY/2026-10-21` 已在一周前），不核班次是否已发车；种子里写死日期的班次会随日历过期｜[psb/05「预走」](./product-strategy-boundary/issues/05-demo-journey-criterion-evidence.md)末尾的旁证一条｜R3
- 2026-10-28｜内部合规限制在生产上只有读口：形成与解除的写入编排 `ManageInternalRestrictionHandler` 没有端点，租户今天建不出内部合规限制，PILOT-SCOPE「验证内部合规限制与外部监管扣留独立存在」在租户上走不到｜docs-consistency/code/27（ADR-0334 决定七、越权风险点 1）｜已处理：用户 2026-10-28「现在就接线」，[launch-wiring/01](./launch-wiring/issues/01-internal-compliance-restriction-write-face.md) 进 main
- 2026-10-28｜收寄后服务处置决定落库并发范围化请求信封，但 TF、NO、NR 都还不消费它，决定做出后包裹不会被拦截、改送或退运；管理台页与演示租户授予种子也没有｜docs-consistency/code/37（ADR-0332；AT-PS-083、084、088 留在④）｜已处理：[launch-wiring/05](./launch-wiring/issues/05-post-intake-disposition-request-consumers.md) 进 main（ADR-0341，083、088 移入①）
- 2026-10-28｜ADR-0334 把四格的「无内部限制」改称「册上无记录」，CC CONTEXT 与 ADR-0241 决定一仍用旧词，0334「对已接受记录的作用」没列这条｜code/27 评审｜R3
- 2026-10-28｜CC 测试 `Covers:` 点名 AT-CC-339、340、342、352–357，盘点里是否已登未核｜code/27 评审｜R3（归 docs-consistency/10）
- 2026-10-28｜CC 关闭依据项的冲突依据：领域层 `conflictBasisMatches` 不 trim，译装层与库 CHECK 会 trim，空白引用三处口径不一（进库被 CHECK 拒，不静默写错）｜docs-consistency/code/03 评审｜R3
- 2026-10-28｜NO 承接（`AcceptCollaborationHandler`）、CC 关案（`CloseCustomsCaseHandler`）、CC 放行门禁核对（`VerifyReleaseGateHandler`）照各票面只补了模型与答法，`cmd/` 下仍无装配，生产走不到｜docs-consistency/code/18、03、34｜已处理：[launch-wiring/02–04](./launch-wiring/README.md) 进 main
- 2026-10-28｜TF 旅程启动口对监管来路的旅程不核有对应承接决定、成员不核在已承接对象内，持 `ALTERNATE_JOURNEY_START` 授予者可绕过承接开监管来路旅程（与 UC-TF-007「不能经本用例绕过」相抵；操作者落 `started_by`）｜docs-consistency/code/43 评审（ADR-0337 越权风险点 3）｜R2（租户把该授予发给多人前补；S–M）
- 2026-10-28｜TF 承接口的协作事项由运营人员抄录进载荷，是持授予者的断言而非读回事实，当前有效性无来源可核；关务一侧记住在等补的事项、消费承接回执两半未建｜docs-consistency/code/43（ADR-0337 越权风险点 1、2）｜R3（CC 出协作事项读口时撤下抄录四格）
- 2026-10-28｜收寄后服务处置：TF 半边已接，但信封含 NO（扣住、退运装载）、NR（重新规划、释放）、TF 扣住任一项即整封答未决、不开旅程；三处所有者都没有模型；未决烧尽预算落 `ABANDONED` 后无重驱机制；`POST_INTAKE_SERVICE_DISPOSITION` 授予不得发给真实租户（仅文档约束）｜[launch-wiring/05](./launch-wiring/issues/05-post-intake-disposition-request-consumers.md)｜已处理：用户 2026-10-28 裁定改为「系统能做的自动做，其余进待人工处理清单」，已进 main（ADR-0341）
- 2026-10-28｜收寄后处置护栏：`HandledPostIntakeActions()` 与 TF 处理方的 `switch` 是并列两份清单，只改 `switch` 不改清单时护栏测试看不出；宜让处理方遍历同一张表｜launch-wiring/05 第二阶段评审｜R3
- 2026-10-28｜收寄后处置的待人工处理清单与登记没有管理台页（只有 API）；`AT-PS-084` 监管退运转 UC-TF-001 未做｜launch-wiring/05（ADR-0341）｜R2（租户运营要在界面上处理时做）
- 2026-10-28｜演示种子的门禁目录、前置满足与"税费付款"规则行挂在范围 `SYN-SCOPE-01`，而准入判断读门禁用申报单元的判断范围（`SYN-UNIT-CN-EXPORT-DEMO-01`）；每个受守护动作各要一行目录和一行规则行，种子只覆盖 `CROSS_CUSTOMS_MOVEMENT` 的规则与 `FINAL_DELIVERY` 的目录。按种子原样立案之后所有交出、出发、交付门禁读数都是`未决`；按单元范围补登后放行结果 `FULL` 使交出读数变 `ADMITTED`（机制通）｜[psb/05](./product-strategy-boundary/issues/05-demo-journey-criterion-evidence.md)「收口重走（钉 `d78fd1fbf`，2026-10-28）」停点一｜R2（首个租户上线演练前补种子；对真实租户是实施提醒；S）
- 2026-10-28｜关案要案件有义务清单，清单按案号登、种子写死 `SYN-CASE-CN-SG-01`，运行时建案口铸的案号永远对不上，`POST /customs-case-closures` 答`未决` `OBLIGATION_INVENTORY_UNCONFIGURED`；只有受控 CLI 能补登，没有生产登记面，也没有建案时按案件要求规则形成清单的路径｜psb/05 收口重走停点二｜R2（真实租户每关一案要有人跑 CLI，量大前补；S–M）
- 2026-10-28｜演示账户运营余额 20000、每件冻结 9600，第三件委托被拒 `AVAILABLE_BALANCE_INSUFFICIENT`；第一件终局、费用确认、对账单发布之后敞口 `EXP-0001` 仍占用，未见释放；没有追到该在哪一步释放｜psb/05 收口重走停点三；[psb/29](./product-strategy-boundary/issues/29-operational-balance-and-credit-standing-have-no-production-writer.md)｜**协调方上调为挡上线**：费用确认、对账单发布都不碰冻结与信用暴露（SA CONTEXT「费用确认后将适用冻结转为正式扣费」未实现），授信客户付清也回不来额度，发到额度÷估价件数后新委托全拒、无绕法；转 [launch-wiring/07](./launch-wiring/issues/07-confirmed-charge-does-not-convert-the-freeze-or-exposure.md)
- 2026-10-28｜内部合规限制建立口覆盖项缺 `standing` 时答 `200 NOT_ACCEPTED` 不带原因；限制没有读口（`GET /customs-internal-restrictions` 答 405），运营只能从准入读数间接看到｜psb/05 收口重走停点五（launch-wiring/01）｜R3
- 2026-10-28｜已接受委托下某件包裹取消或失败时，它在冻结或暴露账本上的份额没有释放触发口，一直占着（ADR-0343 决定八；ADR-0290「已接受的委托绝不放」要按包裹粒度修订）；只让可用额偏保守，无人工绕法｜launch-wiring/07 评审｜R2（中等：SA 按包裹份额部分释放 + PS 取消/失败终局触发）
- 2026-10-28｜演示租户的授信账户额度为 0（`credit_standing.limit_minor`），每件委托却同时写冻结与暴露两本账；要在进程上演示"授信核销后额度恢复"得另有授信账户，机制由 launch-wiring/07 真库用例证｜[psb/05「补走」](./product-strategy-boundary/issues/05-demo-journey-criterion-evidence.md)｜R3（演示租户取值）
- 2026-10-28｜关务四个查阅口（`/customs-*-records`、判断册）固定 limit 200、无游标，超出静默截断；customs-cases 页把外部结果整表拉回按版本挂，超 200 条时较晚版本显示「尚无结果」（说错）｜demo-2026-10-30/01 评审｜R3（租户数据量大前改 `?version=` 或游标）
- 2026-10-29｜基础数据第一轮（ADR-0335）评审非阻断余项：`refdata.Convert` 传 nil 会 panic；目录用位置式结构体字面量，中英文名两列写反时测试不报；管理台 `use-refdata-names` 在读口持续失败（如无授予）时每次有新单元格挂载都重试、无退避；`platform/refdata` 没有门禁钉成纯数据包；ADR-0335 风险点编号从 0 起；XK（科索沃）不收对跨境小包有业务相关性、未列进风险点｜reference-data/01 评审｜R3
- 2026-10-29｜基础数据后续轮次：租户启用范围、`Convert` 接进计价、收紧写入入口校验｜ADR-0335 越权风险点 1、2｜已处理：reference-data/02、03 进 main（ADR-0345、0346）
- 2026-10-29｜计价单位换算（ADR-0346）范围外：特征判定里阈值与特征的单位比较仍不换算（`feature_condition.go` 零改动，真实参数 R40 那一格，CONTEXT 原句留作现行并加了限定）；`WeightUnit` / `LengthUnit` 封闭集未放宽，目录里的吨、毫克、毫米、米、英尺、码对计价仍是表外；体积、件数单位未接；换算记录没有 HTTP 结构化字段，只在解释与快照里可读；换算后的合计体积重与尺寸换算值没有与计价重量对账｜reference-data/03 评审｜R3
- 2026-10-29｜基础数据 2A 余项：`cmd/parcel-pricing-register` 的价卡与参照序列受控批量口、路线策略版本登记的比较币种没有目录门（在线口已收紧）；启用范围登记库层不挡 UPDATE/DELETE，靠仓库纪律；管理台「基础数据」页启用状态列与启用 / 停用动作未在真浏览器看过（Dex 回跳写死在 5173，只有单测与类型检查）｜reference-data/02 评审｜R3
- 2026-10-29｜基础数据后续：按启用范围拦截写入（今天只登记与展示，未登记不拦）；ISO 目录随发版更新的节奏｜ADR-0345 越权风险点｜待用户定
- 2026-10-29｜完整合成价卡（`SYN-PLAN-CN-SG-FULL-01`，范围 `SYN-SCOPE-02`）取证出的计价引擎缺口：①评价器从不把体积重与计价重量填进判定特征，`CHARGEABLE_WEIGHT`、`VOLUMETRIC_WEIGHT` 条件在评价里落 `CALCULATION_FAILED`，超重费只能读实重；②没有「无条件附加费」与「按偏远档位查附加费价表」，偏远一档二档只能各写一条规则、各用一个费用代码（同卡内一个费用代码只能有一条附加费规则）；③输入快照没有地址性质，住宅派送费表达不了（地址类型槽被偏远档位占用）；④没有对单票合计设下限的结构，最低收费表达不了；⑤演示价卡 v1 的燃油序列 `SYN-SERIES-FUEL-01` 取值写成 0.12，引擎按百分点读作 0.12%，燃油只有 0.12 元（新卡另登序列，旧的没动）｜完整价卡取证（commit `8d259135d`）｜①②③④ R2（真实承运商价目表常按计费重量收超重、按偏远档位定价、有住宅派送与最低收费），⑤ R3
- 2026-10-29｜计价引擎 B（ADR-0348）已补：②按偏远档位查附加费价表、④最低 / 最高收费；`FULL-03` 演示卡。后续加固：登记 PPC-6 价卡前要求显式部署开关（现在只是文档约束，旧进程遇 PPC-6 出错即停、租户级序列与目录登记会整笔失败）；试算响应费用行不带方向，`MAXIMUM_CHARGE` 冲减行在试算页显示成正数；价卡导入暂不支持总额上下限与偏远档位查表｜reference 计价引擎 B 评审｜R2（首个租户上线前、第一张 PPC-6 价卡登记前做）
- 2026-10-29｜计价引擎 A（ADR-0347）已补：①体积重与自身计价重量进判定特征（`CHARGEABLE_WEIGHT` 实为不含抬高的自身计价重量）、③地址性质输入（`ADDRESS_NATURE`，只有试算页能填）。待做：PS 提供结构化地址性质来源（归 PS owner，另票；在此之前读地址性质的卡在正式评价、受理前估价、路由比价里答待判断，FULL-02 独占范围 `SYN-SCOPE-03` 不进动线）；读 `ADDRESS_NATURE` 的方案也写 PPC-6，让旧构建得到「不认这一版」而不是泛化「快照无效」；`FeatureAddressType` 实际装偏远档位的术语债（改名要换规范化号并迁移已发布卡）；GLOSSARY 收「自身计价重量」「地址性质」｜reference 计价引擎 A 评审｜R2（PS 地址性质来源）、其余 R3
- 2026-10-29｜价卡编辑器（前端）取证出的后端与仓库缺口：①领域构造门拒收时的话常只有英文原文（如 `invalid surcharge rule`），预览的问题清单里运营看不出原因——要把各构造门的拒绝译成中文业务话（`internal/parcelpricing/domain` 的错误与 `problem-body` 的翻译）；②模板要求不进位的进位段 `NONE` 必须配进位单位 `1`，编辑器页面上自动填 1，模板与领域口径可再收；③`text-idpxyz-danger`、`border-idpxyz-danger` 在 Tailwind 里没有定义，别的页面里是静默无样式（全站错误态没有红色）；④编辑器不表达：取较大者、按序列定额、扣减方向、按件计费、排除条款、条件最低计价重量、版本清单依赖（这些仍走 Excel 导入或 JSON 快照）；⑤没有「打开已有价卡改一版」（后端没有把已登记价卡反推成工作簿的口）；⑥分区目录与偏远档位目录没有读口清单，编辑器里只能手填标识｜价卡编辑器作者汇报｜①③R2，其余 R3｜⑤处理中：用户 2026-11-11 点名，[commercial-four-module-requirements/01](./commercial-four-module-requirements/issues/01-registered-price-card-reads-back-as-an-editable-workbook.md) 承接
- 2026-10-29｜价卡导入模板 PPT-2 与结构化工作簿（ADR-0349，[price-card-import/08](./price-card-import/issues/08-template-ppt-2-structured-workbook-and-spec-face.md)）已补：总额上下限与偏远档位查表可导入，管理台编辑器直接提交结构化数据。上一条「价卡导入暂不支持总额上下限与偏远档位查表」已处理；同条「登记 PPC-6 价卡前要求显式部署开关」**升级**——导入从此能造出 PPC-6 的卡，任何持登记写授予的操作者都能经导入、批准、发布走到这一步，代码里仍没有门（滚动部署时旧进程遇 PPC-6 出错即停）｜price-card-import/08 作者与评审｜R2（编辑器给租户用之前、第一张 PPC-6 价卡登记前做）
- 2026-11-01｜登记较新规范化版本价卡的部署开关（ADR-0352，[pricing-engine-gaps/03](./pricing-engine-gaps/issues/03-newer-canonicalization-registration-deployment-switch.md)）已补：登记非基础版（今天即 `PPC-6`）价卡要运维显式设 `IDP_PARCEL_PRICING_REGISTER_NEWER_CANONICALIZATION=true`，默认关，登记口、草稿发布、受控 CLI 共用一道门。上两条里「登记 PPC-6 价卡前要求显式部署开关」已处理；残余：开关关着时导入仍能存下 `PPC-6` 草稿，滚动窗口里旧构建列该租户草稿会整页失败（ADR-0352 越权风险点 6，靠「先升级再开开关」的发布顺序兜）｜pricing-engine-gaps/03 作者与评审｜R2（首个租户上线前确认各环境的开关与升级顺序）
- 2026-10-29｜价卡导入 PPT-2 评审非阻断余项：①领域层条件树校验对长嵌套是平方代价（既有，非本票引入），JSON 十万节点读取约 168 秒，电子表格同样可达，要给条件树、计算树设深度上限；②空行不计格数，64 张表各 5.4 万个空行使 RSS 约 224 MB（有界）；③结构化工作簿规范化字节转义 `<`、`>`、`&`，与起点那版不一致，只影响含这三个字符内容的 `form:` 名与来源散列｜price-card-import/08 复评｜①R2（导入面向租户操作者之前）、②③R3｜处理中：用户 2026-11-01 裁定三项这轮做完，[price-card-import/09](./price-card-import/issues/09-import-hardening-tree-depth-row-total-and-unescaped-canonical-bytes.md) 作者已完工（①两棵树设 32 层上限、②各表行数合计设上限且空行也算、③规范化恢复不转义），待隔离评审与进 main；进 main 后改为已处理
- 2026-11-05｜价表档位边界写死成含下界不含上界（`RateEntry.contains`），承运商「不超过 X」的阶梯只能把每档平移一个进位单位转抄；已代决改由价表声明两种读法之一，评价解释记下用的哪一种，下一版导入模板与编辑器把它做成必填｜[ADR-0364](../docs/adr/0364-bracket-bounds-total-bounds-basis-and-shipment-weight-aggregation-are-declared-by-the-price-card-and-a-catalogue-may-register-an-explicit-rest-row.md) 决定一；`internal/parcelpricing/domain/rate_table.go`｜R2（首个真实价卡登记前做完）
- 2026-11-05｜总额上下限只能对整票，「最低运费计入燃油基数」的卡表达不了；已代决加「只对基础运费」基数｜ADR-0364 决定二；ADR-0348 越权风险点 0、2｜R2（首个租户的价卡用到即做）
- 2026-11-05｜票级计价重量只有合计后派生，多件按件计重的卡算不对；已代决加「逐件派生后求和」与进位点｜ADR-0364 决定三｜R3｜处理中：用户 2026-11-11 点名，[commercial-four-module-requirements/06](./commercial-four-module-requirements/issues/06-shipment-level-weight-aggregation-lands-in-the-domain-and-the-import-template.md) 承接
- 2026-11-05｜分区与偏远档位目录没有「其余邮编」写法；已代决加显式一行，不做未命中兜底。目录登记的规范化版本（`PRC-1`）换号没有部署门，ADR-0352 的开关只管价卡，要先补｜ADR-0364 决定四、决定五与越权风险点｜R3
- 2026-11-05｜带始发维度的目录一律取寄件邮编作始发，按入口分区的尾程卡查出的区不对；已代决改由价卡声明始发来源（寄件邮编或这一段起始节点的计费起点），要 NR 取数侧按段交起始节点、TF 发生项读口答实际履约段的起始节点｜[ADR-0365](../docs/adr/0365-an-origin-dimension-zone-catalogue-takes-the-origin-the-price-card-declares-sender-postal-code-or-the-billing-origin-of-the-legs-start-node.md)｜R2（首个租户的线路有按入口分区的尾程时），否则 R3
- 2026-11-05｜经营毛利只给数、没有低毛利提示；已代决只在预估口径上按租户阈值提示，接单与择优都不设毛利门槛｜[ADR-0366](../docs/adr/0366-margin-is-neither-an-acceptance-nor-a-selection-gate-and-transit-time-is-an-eligibility-constraint-not-a-ranking-dimension.md) 决定三；`UC-SA-006`｜R3
- 2026-11-10｜`cmd/parcel-api` 的 `TestConcurrentReplaysOfAStoppedAmendmentFormTheVersionOnlyOnceOnARealDatabase` 在 CI `Test (rest)` 分片红过一次（并发重放 0 答 `SOURCE_DATA_VERSION_NOT_HANDED_OFF`，期望 `STALE_SHIPMENT_REQUEST_REVISION`），run `42763343558`；同一提交 `5945769b6` 本机 `-count=20` 全过，该用例自 `205282278` 后未改，判为并发时序偶发｜CI 观察｜R3（再红一次就立票查并发重放的判定次序）
- 2026-11-10｜亚马逊箱内明细模板（Excel）导入不做：等真实租户拿出模板再做；今天平台货件页靠矩阵与「同款每箱 N 件」快捷填法录入｜[declared-goods-lines/05](./declared-goods-lines/issues/05-admin-web-fba-shipment-and-multi-line-goods-entry.md)「不做的」｜R2（第一个 FBA 租户到来时）
- 2026-11-10｜演示租户上一票 32 箱平台货件（每箱 12.5 kg）受理被拒：余额补足后预付冻结能过，授信检查仍答 `AVAILABLE_CREDIT_INSUFFICIENT`（演示授信额度不够一票大货件）；同款 3 箱可受理，箱标号照常形成关联｜declared-goods-lines/05 本地实测（库 `demo_goods05`）｜**已处理**（2026-11-11，declared-goods-lines/08：种子步骤 115 重发信用政策调高额度，演示段 `50-fba.sh` 每次补余额；段里不确认费用、暴露不释放，同一库约八次后再答额度不足，`up.sh --reset` 复位，写在演示 README）
- 2026-11-11｜既有各版价卡规范化文档（`PPC-5`、`PPC-6`）的判定条件一段不带类别条件的期望取值：`canonicalFeatureConditionDocument` 只有来源、运算、阈值、单位几键，类别条件的阈值与单位读出来是空的，期望取值只进了方案快照。两份只差某条类别条件期望取值（偏远档位、地址性质、服务选项、分区）的方案，内容摘要相同（调研与评审各用不落仓库的探针量到两份 `ContentDigest()` 相同）；同一方案版本引用改了这一格再登记，`PriceCards.Register` 比的是摘要，会答`已登记`而不是内容冲突，在册的仍是先登的那份。换了版本引用再登记的不受影响，评价读的是快照；草稿流在登记之前另比源文件身份（`PriceCardDraft.sameContentAs`，评审核的），触发面限于同一版本引用直接再登记。修它是规范化文档的新键，要换规范化版本并过 ADR-0352 的门；不换号的补法是登记口在摘要相同时再比一次方案快照；仓储计费方案的新规范化版本带上期望取值（ADR-0377 决定七），既有两版那份记录不修｜[ADR-0377](../docs/adr/0377-warehouse-charge-occurrences-are-a-fifth-evaluation-subject-priced-by-measure-fee-rules-and-settlement-requests-a-sell-evaluation-on-the-occurrence-formed-envelope.md) Context 与越权风险点 11；`internal/parcelpricing/domain/fingerprint.go`、`feature_condition.go`，`internal/parcelpricing/adapters/postgres/price_card_catalog.go`｜R2（首个真实价卡登记前定要不要补一版；owner 若判它属「答错而没人看得见」，照本节第一条立票）
- 2026-11-11｜用户点名一张四个模块的要求清单（Contract / Pricing / Rating / Quotation），说明是客户或招标的要求；逐条对照后立的子票 01 至 15，用户同日答「q6 全部激活」，都转 `ready-for-agent`。其中三张接本清单已有的行：01 接本节 2026-10-29「价卡编辑器」一条的⑤；05 接「一之二」product-strategy-boundary/22 一行留在冻结里的成本分摊之中派生经营结果的那一半，先只对面单渠道服务的包裹；06 接本节 2026-11-05 出处写 ADR-0364 决定三的那一条。其余各张是本清单之外的事，见 spec 的子票表；其中 15 重开 ADR-0260 留下的重启条件，08 至 13 做对客报价（报一套价），用户同日定它进首发试点范围。本行不改「上线线」与「一」「一之二」两节的范围｜[commercial-four-module-requirements/spec](./commercial-four-module-requirements/spec.md)｜用户点名，不挡上线；先后照 spec「排序」里的阻塞边
- 2026-11-12｜本节 2026-11-11 讲四个模块要求清单的那一行里，票 15 出了 [ADR-0380](../docs/adr/0380-the-customer-contract-version-declares-ordered-sell-price-sources-and-settlement-hands-them-to-pricing-from-the-fixed-resolution.md)（客户合同版本声明有序的销售价格来源），同日进 `main`；它的实现拆成子票 16 至 21，用户同日在问题卡上点名激活，都转 `ready-for-agent`。其中一张接本清单已有的行：19 接本节 2026-10-27 讲两本采用册登同一个范围的那一条，那一条的范围随之收窄。其余各张是本清单之外的事。票 17、21 提到的 product-strategy-boundary/06（解析键的锚点语义）照旧冻结。本行不改「上线线」与「一」「一之二」两节的范围｜[commercial-four-module-requirements/spec](./commercial-four-module-requirements/spec.md)｜用户点名，不挡上线；先后照 spec 子票表里的阻塞边
- 2026-11-12｜用户点名：[commercial-four-module-requirements](./commercial-four-module-requirements/spec.md) 开着的子票全部保留、照做（会话建议只留 ADR-0380 那条链与毛利、其余搁置，用户答「都留」）。属 [AGENTS.md「交付模式」](../AGENTS.md#交付模式)第三种，不必再问；同日核对：本文件「一」「一之二」与「六」必须解决的各票均已在 main。其余 feature 下开着的散票未被点名，照旧不开工。

- 2026-11-20｜ADR-0384 决定二的表把待认领到货的撤销认领写成重放取被指名对象、把处置写成带决定标识。UC-WF-005 与实现是撤销按决定标识重放、处置不带决定标识，已处置的到货以同一方式再处置答已有结果。代码跟用例，不改。｜[pn-09-build/12](./pn-09-build/issues/12-w06-unclaimed-arrivals.md)｜不挡上线
- 2026-12-01｜面单渠道写链与单节点网络（分支 `feat/lastmile-and-label-entry`）评审非阻断余项：①手工建立口 `IntakeLabelSelectedEstablishment` 对首件包裹的委托身份多读一次；②线路登记对 `SoleNode` 不去首尾空白（与 `Segments` 现状一致）；③单节点候选在区域未覆盖但日历齐全时 `evidence.Paths` 多出一条零段空路径（区域层已出局、成本侧答不可计价）；④`label_transaction_manual_entry` 无到 `label_transaction` 的外键，一致性靠同笔事务；⑤`labelTransactionEndpoint` 的 `step` 回调返回两个 error，`staticcheck` ST1008 会报；⑥名册两个登记口改挂登记册配置写 Intake 是授予面变化，`dox/` 没有列这两条路径；⑦管理台「经办」签与线路表 `soleNode` 展示没在浏览器走过，种子没有单节点网络样例｜隔离评审（子代理，钉 `253cad3bb`）｜不挡上线
- 2026-12-02｜「面单文件本体」与「面单渠道连接器一路」两笔的评审：挡上线两条已在其后的评审收口一笔里修——覆盖包裹分属两份委托时后几件照第一件的地址买面单（改答缺格）、渠道凭据变量名不绑租户（改成带租户段，见 dox/decisions.md「面单渠道」）；顺手修了 OAuth 令牌缓存不分地址与答 401 不清、调用发出后调用方断开丢结果、测试里的非合成人名、两处过期注释。非阻断余项：①重试交易照抄覆盖包裹会重买已成功的件；②作废记动作失败答 `NO_ANSWER_FORMED`，并发两次作废都会调渠道（无资金后果）；③上传面单文件收调用方给的媒体类型、下载 `inline`，HTML / SVG 能在同租户他人的会话里跑脚本，媒体类型该只按白名单推、其余 `attachment`；④`ports/label_document_store.go` 头注有一句变更说明；⑤媒体类型对照表、USPS 必填键各有两处清单；⑥登记渠道端点的用例在组合根里，没有 application 编排；⑦`SettingKeys()`、`FetchLabelDocuments` 没有调用方；⑧`dox/surfaces.md` 的接口计数整体落后于登记处（登记处 483 行，本笔只把面单那一组补进合计）；⑨`dox/contexts/parcel-shipment.md` 靠并行压在行数上限上｜隔离评审（两个子代理各评一轴，钉 `d13fe266a`）｜不挡上线
- 2026-12-02｜「USPS 轨迹源连接器与 parcel-dispatch 的拉取节拍」的评审：挡上线一条已修——拉取原先串在事件派发那一拍后面，对端不答时每份到期凭证各等满一次超时，所有租户的事件派发陪着停；改成拉取在自己的循环里跑、源没给出答复的那一拍对它收手、超时设产品上界一分钟。顺手修了发生时间只认 GMT 时间戳（事件时间是当地时间，带 Z 也不当绝对时刻）、登记口时长溢出回绕、「证据限制」里认领编排的生产入口数、几处带序数与计数的注释。非阻断余项：①多只 parcel-dispatch 同时跑时同一批凭证会各问一遍（事实不重复，配额翻倍；未认领留痕先查后插、没有唯一约束，可能两行）；②对端答 429 落在拒绝那一格，照记问过、不报错，配额耗尽时没人知道；③没配齐的源每一拍报一条错，先登端点后配变量期间日志会被它占满；④既无事件码又无事件类型的事件收编答未受理，不计数、不留痕；⑤USPS 若对同一事件前后给的时间戳写法不同，会成两条事实（真实环境未核）；⑥凭证册上没有按租户与分配方的索引，凭证多了每拍一次扫描；⑦事务壳的两条回滚路与 401 后丢令牌没有测试；⑧翻满页数上限后游标不存，下个间隔从头翻（USPS 不分页，暂无后果）；⑨地址带 query 或 fragment 也收（与面单渠道端点同水平）；⑩dox/surfaces.md 的接口合计只加了这一笔的两个，登记处实数是 492（`warehouse` 138），该页合计早已落后。
- 2026-12-02｜「面单逐件结果受理后，渠道签发的号自动登成外部承运凭证」的评审：挡上线一条已修——渠道作废时刻不晚于凭证适用起点时（手工录入两次填同一时刻，或人先登的凭证起点更晚），终态落不成却按成功入账，已作废的号在登记册上一直适用；改成终点取起点之后登记册分得清的最近一刻。顺手把派发用例里对一拍错误的忽略改成断言、几处引别处的注释改成符号名。非阻断余项：①号已登在另一个对象上时没有补救路径（那份凭证即使早已落终态也硬失败，一条版本链终身指一个对象，录错包裹后更正会撞上）；②一件包裹几个号里一个失败，同一拍对别的号做的一并回滚，重投都一样；③凭证这一路硬失败或未决时占住那件包裹的分区到重投耗尽，耗尽后那一拍不再补登，要等该包裹下一拍；④作废后同一个号再被签发（不是替代）凭证不重开，没有提示；⑤两只派发实例同时处理「不同包裹、同一个号」可能落两个首版（登记口原有的先查后插竞态）；⑥来源读口交回的一切错都按未决记，含重来不会变的译不动；⑦人工登记口不拒 `ISSUED/` 前缀的版本，不撞只是约定；⑧`label_transaction_beat_consumer.go` 的毒信封分支只经派发装配的毒丸用例走到，没有同目录测试。
- 2026-12-02｜「渠道交接清单」的评审：没有挡上线的。顺手修了四处——并发两笔建立能把同一张面单列进两张清单（建立先取渠道账号的事务锁）、被换单替代的面单进得了清单（改拒）、渠道调用进行当中被手工录入抢先定局时渠道给出的清单号被丢（写进答复的实据与错误里）、十几处带计数与位置词的注释。非阻断余项：①已建立的清单没有撤销口，内容建错了只能录一条带原件的「已拒绝」才放得出面单；②清单上没填州的，USPS 一路永远答未配置并一直占着面单，同样只能录拒绝放出；③渠道退款过的面单仍进得了清单，建立之后才作废的面单发往渠道时不再核；④受理时渠道没交回文件的清单，之后没有口能补文件；⑤记结果那一步答写冲突时已存下的文件本体留成没人指着的一份；⑥查看口只交回最新 200 张、不分页不筛选，也没有按标识读的口；`observedAt` 只校验不在未来，可以早于清单的建立时刻；⑦清单的交接日期与面单上的邮寄日期（买面单那一刻的 UTC 日）不同日时 USPS 收不收，合成对端没证；⑧这两种授予现在也管清单口，`internal/accessidentity/operation_decision.go` 两个常量的注释没提。
- 2026-12-02｜「承运商调整成本」的评审：挡上线两条已修。①被承运商加了钱的包裹恰有两笔审核应付，已确认口径原来「多于一笔即待判断」，按件毛利算不进去——用户定：已确认口径把一件上的审核应付与贷项逐笔相加、不看账期，重复由审核口挡，同一版预期成本上各张账单通过的金额合起来不超过那一版的金额（答 `EXPECTED_COST_EXCEEDED`，评价成本与调整成本都管）。②账单行凭调整成本接收之后、审核之前撤下它，审核照样形成应付，并发时撤下也看不见未提交的应付——撤下与凭它通过的审核先拿同一把行锁，审核时已撤下的答行不可审。顺手拿掉了选料里已没有消费者的账期两格，改了词表与几句带计数的注释。非阻断余项：①额度按版本算，纠错链上先后两版各被一张账单通过满额拦不住；贷项不抵回额度（贷项现在没有生产入口）；②评价形成的成本在账单接收之后失效或被纠错，审核不重判；③账单行点名另一币种的调整成本答换算未配置，实际只能撤下按账单币种重登；调整成本币种与客户费用不同时那一件答待判断，登记答复里看不出；④登记不核对供应商与包裹在不在册，包裹号敲错会给一件不存在的包裹留下成本不全的答案；⑤调整成本与评价成本的版本只靠 `ADJ/` 前缀分开，评价那张表没有排除这个前缀的约束；`FromAdjustment()` 生产代码没有读它的地方；⑥登记、撤下与查看没有页面，账单登记页的预期成本下拉选不到调整成本，演示租户没灌这格授予；⑦本机 Node 18 下管理台有三条与此无关的测试红（`auth/oidc` 两条缺全局 `crypto`、价卡导入一条缺全局 `File`），CI 的 Node 版本上是绿的。
- 2026-12-02｜「渠道择优取数登记与并列裁决」的评审：挡上线一条已修——择优的计价输入只带两端邮编、不带分区，而成本口用的是不补读数的纯函数评价，绑没绑分区目录的采购价卡都只会答分区未解，生产装配下择优永远无人参选、走不到并列；改成评价前经 parcel-pricing「对给定价卡形成试算」那一只按卡补齐目录读数（与路由择优同一份装配），读数读不回整批停下。顺手修了四处——两人并发对同一笔交易各裁一条时，后到者的答复说选中的是自己点名的候选而交易用的是先到者的依据（建立步答重放时不再交回这一次的选中与依据）、尺寸报了却译不成时静默只按重量比（改停下）、裁决表没有指向所裁决定的外键、几处没跟上代码与带计数词的注释。非阻断余项：①生产装配下没有哪条用例在真库的价卡册与目录册上评过一张真卡，要等演示种子灌齐（产品—渠道映射、账号使用授权、供应商协议、绑了已复核分区目录的采购价卡、取数登记）再整条走；②翻译或建立停下后，并列决定与裁决留着，重试再添一对，裁决册没有读口、决定不带交易标识，事后对不上哪条裁决对应哪笔交易；③按版本取价卡不折截止与退役，已退役的那一版仍参与择优；择优的评价不入 parcel-pricing 的评价册，决定上的评价引用指不回去；④登记口不核引用在不在、方向对不对：一个候选登了销售方向的卡，整次择优停下而不是只让它出局；翻译器不核费率与协议上的采购方案是否同一张；⑤客户渠道约束把候选收窄到空时答择优停下而不是无人参选、不记决定；⑥一次择优里登记册被读多次，中途再登一条修订会混用两版，决定上不记用的是哪一修订；⑦多件交易只按第一件比价；申报不够时答的是择优停下，看不出续办是补委托资料；⑧并发两笔登记同一范围撞主键答 500，一方重试即可；⑨这一路没有页面，演示租户没灌取数登记与两格授予。
- 2026-12-02｜「面单渠道择优一路的演示种子」的评审：挡上线一条已修——`dox/work.md` 同一条里前一句还写着演示租户没灌调整成本的授予，后一句已写灌了。顺手修了三处：`submit-one-shipment.sh` 头注与种子包 README 里「委托查阅靠隔离读开关」的旧说法（那两口已是操作者查阅读）；`72-label-channel-selection.sh` 中途停下会把取数留在两家都登（退出前尽力登回）；README 补上这一段占用的冻结余额与要先灌的步骤。非阻断余项：①`labelwalk` 对已在册的账号使用授权不比内容就跳过，种子常量以后改了旧库上没有提示；②种子不登渠道端点，发往渠道那一步演示里走不到，要一个合成的渠道对端；③并列的择优决定裁过之后仍列在「等人定夺」的读面里，读面不带裁决，页面要一并补。
- 2026-12-02｜「渠道择优决定读面带出并列裁决」的评审：挡上线一条已修——新加的 `RehydrateChannelTieRuling` 没登进重建面名单，架构门禁红。不挡上线的：①裁决挂在重比出的那条决定上，先前停在并列的那条旧决定永远没有裁决、仍摆「裁给它」，并列表里真待办与已处理的分不开——要分开得让决定记下是给哪件包裹比的；②择优与建立是两笔事务，裁决落了而依据译不出（`CHANNEL_BASIS_TRANSLATION_STOPPED`）时读面显示已裁给谁，交易并没有建立，页面上看不出这一格；③`dox/surfaces.md` 页头的页数此前与表行对不上，这一笔照表行数改成 71 页、可用 57、只能看 5。
- 2026-12-02｜「合成 USPS 对端与面单连接器演示段」的评审：没有挡上线的。随手修了：`74` 脚本的可执行位；合成对端改成每买一次发一张新面单（原来按客户参考号去重，作废后再买会交回已作废的号，也盖住了「重试交易会再买一次」那一格）；面单与清单文件的字排进页宽，并在测试里核 PDF 结构自洽；拉轨迹的轮询按包裹号收窄。不挡上线的：①`up.sh` 的端口占用检查认不出通配地址上的监听，漏掉时对端起不来、要 `down.sh` 收；②合成 PDF 没有在看图软件里打开过；③`74` 借用名字带 CN-SG 的面单渠道产品发一件美国境内件，演示租户没有美国境内的产品、价卡与分区目录；④在渠道上作废没有在演示环境里走过。
- 2026-12-09｜索赔只能由客户经接口提出;客服接到电话不能代录,租户没对接客户系统时索赔起不了头｜[租户验收第 13 步](./tenant-uat/steps/13-exceptions-after-sales.md)「13.10」;用户定只记录、不做｜R2
- 2026-12-09｜客户费用只能逐笔确认,一张表一笔;量大时财务要逐票点,没有按条件批量确认｜[租户验收第 14 步](./tenant-uat/steps/14-settlement-results.md)「待定」;用户定只记录、不做｜R2
- 2026-12-09｜协议更正之后已形成的运输收费发生项不自动按新协议重算(re-rate),要运营逐笔失效再登;发生项失效、再登与委托协议换版都只有接口、没有页面｜[租户验收第 14 步](./tenant-uat/steps/14-settlement-results.md)「走查记」｜R3
- 2026-12-10｜租户验收那一批后端（`ea6706529..d8ada1e06`）进 main 后补的独立评审：挡上线一条已修——供应商协议约定了干线卡与末端卡、同一家又出了这件包裹的末端面单时，干线段的采购评价被收到末端卡上，预期成本与预估毛利错，而选卡依据不落库；改成段声明为节点间运输或场外揽收的不看面单交易（规则句见 dox/contexts/parcel-pricing.md「选卡」）。不挡上线的：①汇率更正后经营核算下次触发会按更正版重写已出的毛利，与规则句「汇率更正不改已出的毛利」相反（疑似，未证）；②本位币「一户一种」只靠先读后插，没有库约束；③登本位币、分摊规则时在同一事务里对全户重派生，存量大时会超时；④某批次只登了门禁目录时，两条门禁规则逐条回落到程序级 `*`；⑤演示种子 `SYN-RULEPKG-01` 绑在合同上，新的规则包解析不选它，demo-run 受理一段疑似答无适用依据（真实租户没有存量）；⑥线路族读口不透出 `comparisonCurrency`；⑦实测变化另起的评价不补钉协议卡；⑧一笔应付都没有时直营结果答 `SUPPLIER_SIDE_MISSING`，卡上写的是成本不全；⑨规则句与代码相抵三处：dox/decisions.md「多件已受理包裹的运输收费发生项」留着旧句、settlement-accounting.md 说 allocation-form 没有在线口、子命令表缺两条；⑩注释挂错符号、带计数、引文与原文对不上若干处（关务与参与方 ports、结算资金映射、parcel-dispatch 装配、「七口」一类计数）；⑪委托工作台 LIMIT 500 截断无提示，段计价区域并发重复登记答裸 500｜本次评审｜R3
- 2026-12-11｜「评审跟进」与「空租户走查」两笔（分支 `cursor/fresh-walk`）进 main 前的独立评审：挡上线一条已修——待建清关单按受理先后从最早的扫起，已建案的包裹也占扫描上限，跨境包裹累计过了上限之后新受理的一件都扫不到，页面却答「都已经建了清关单」；改成扫最近受理的一批、在其中按等得最久的在前列，没扫全时空态与摘要照实说。红线一条已修——一个测试夹具用了验收账号的登录标识，换成演示账号；三份表单测试里抄自走查的编码改用 `SYN-FRESH-` 开头。同笔改对 `dox/surfaces.md` 的试点治理与事件投递两行，提交说明里「出新版时带上服务形态与渠道映射」说过头，改成预填形态、映射在收尾时提醒。不挡上线的：①派发——到尝试上限那一拍停放没落成（事务出错、进程正好退出）时信封被框架无声弃掉、不进停放表；部署切换窗口里旧派发进程放弃的不回填；一次租约过期后再到上限的「判断不了」停成等人；硬失败计数不随重投清零；停放的旧信封可能晚于同分区后来的到达；两项新环境变量只有演示脚本设了，不核上限与期限的大小关系，冻结的 PowerShell 演示配方起不来派发；②事件投递页没有批量重投，看板与归组只数前若干行；③治理——开通不看有没有 Go（准入只读区间与暂停，试点期写入要先开通，原有口径）；向导「试点治理有阶段决定」不放行也算有（字面如此，概要首行写着放没放行）；治理提议不分租户，两人规则与隔离只在一租户一库时成立；确认时册上已有同一条的也答已落册；`dox/overview.html` 的试点治理仍写只能看；④向导读到末页的循环有页数上限，超过按已读的判；⑤没定出路线——缺段计价区域、缺收寄称重、缺关务口岸三种原因页上说会自动再定，实际没有触发；已不在受理基线上的行不出列；重驱会连带重判并列的包裹；⑥渠道择优出局原因——评价待定被说成没有采购价卡，卡内规则冲突被说成要把旧版收尾；⑦路线策略门槛的币种格不存，换算刻度可能与比较币种不一致；⑧网络目录登记表单的下一版号只按已载入那页算；⑨受理定时补跑每拍取一页，每次都硬失败的老请求能占满页首；待受理复核面板只列第一页；⑩运单详情的预填引用读失败让整页报错；补登唛头与身份复核并发时输家答 500；⑪答要建案却确实不用建的那一侧永远留在待建清关单上；⑫追踪规则表单把信号种类与置信度做成封闭清单，事实种类建议里有不存在的、漏了真有的；通知策略表单建议 EMAIL 渠道而产品只有 JSON 推送；⑬批次自带门禁目录时不再回落程序级规则（规则句同笔已改）；⑭结算——手工出对账单的自动总额不含未出账调整，费用清单只读全户前若干条已确认费用；直营毛利重算横幅写的缘由不准；审核人登定后没有改派的路；审核人与待确认费用的选择只读第一页；重算一拍里一件包裹反复出错会让全部租户的重算停住；⑮注释与重复——若干注释写成变更说明、带计数（停放表那句「三半边」实为四个接口）或与代码相抵（停住受理的端口注释漏了复核已录完成）；在期判断、取此刻、读到末页、操作者转姓名、停住规则各有多份，在期那几份对起点读不出时口径相反｜隔离评审（两轴分八片，钉 `0bc550034`）｜R3
- 2026-12-11｜租户自营的段（自营揽收、自营末端）下不了运输委托，按「走过的段都要有采用的委托」这些包裹永远答成本不全、出不了直营毛利，上线向导第 11 步也永远不满足；而规则句写的是直接毛利不含租户自营作业的成本。会话照用户授权代决：声明为租户自营的段免去这一条，要动段的声明与毛利判据，进 main 之后先做；已做（分支 `cursor/self-run-segments`）｜上面那次评审的结算一片｜R2
- 2026-12-11｜「线路与路由策略按服务产品圈」（分支 `feat/product-scoped-lines`）进 main 前的评审：挡上线三条已修——可达性判断重校与并列裁成的计划丢了服务产品，上线向导的路线策略判据漏了只有策略指名的产品；不挡一条：随产品发布的参考网络目录自洽测试要求策略的每个范围项都出现在某条线路上，与「线路登服务形态、只为例外的产品另登策略」不合，要发布带产品例外策略的参考配置时再放宽｜`internal/networkrouting/adapters/registrationjson/reference_test.go`｜R3
- 2026-12-11｜「线路与路由策略按服务产品圈」那次评审记的不挡一条（参考网络目录自洽测试，R3）核过，不放宽、不再留作待办：租户在自己的目录里给个别产品另登策略不经这道门，今天就能登；参考配置里核不出一个范围项是产品还是写错的服务目的（服务产品是租户取值，不随参考配置发），放宽只会少拦一类错。理由写进了那条断言的注释；服务产品有了随产品发布的参考配置时对着它核｜`internal/networkrouting/adapters/registrationjson/reference_test.go`｜R3 结
- 2026-12-11｜R3 换了做法（用户定要做）：不另立服务产品的参考配置（服务产品除服务形态外都是租户取值，另立一族只装得下身份与形态，采用还要给形态登记加依据格、迁库），改由参考网络目录在原文里声明它指名的服务产品与其服务目的（`service_products`）。发布门与采用时打开那一步都按声明核：只登给某个产品的线路或策略放行，没声明的范围项当服务目的核，每个服务目的与每个声明过的产品都要有线路可走、有恰一份策略可用。还没有哪一版已发布的网络目录用到这一格｜`internal/networkrouting/adapters/registrationjson/adopt.go` 的 `scopeFaults`｜R3 结
- 2026-12-11｜「运输段声明本公司自营」（分支 `cursor/self-run-segments`）进 main 前的隔离评审：没有挡上线的。页面走查补修一条——段段都声明了自营的网络服务包裹没有供应商一侧，毛利原答判不出，改成毛利就是客户一侧（规则句见 dox/contexts/settlement-accounting.md「缺一侧答判不出」，同笔把「自营段只看关没关段」改对）。不挡上线的：①采用过委托、参与结束时发生项没形成（协议没配全）、随后解除委托的段，未形成册上那一项一直挂着，改声明自营并关段后毛利恒答 `SEGMENT_COST_UNFORMED`，页上指去补协议或给委托换版；绕法是重新采用、等形成、失效、解除再声明；不持锁的登记与补未形成之间的竞态可能落到同一处（疑似，未证）；②声明自营不看段上手工登的实际履约发生项（指明服务方与协议的那条路），毛利照减那笔、数对，但段页写「不形成供应商成本」、委托工作台不列；③段页与声明结果的「段关了即算成本已齐」说过头，未形成册上还挂着的照样拦；④端口注释 `ChargeOccurrenceScopeHold` 说持锁的「三者」，没跟上采用与自营声明也持这把锁；`currentSelfPerformanceCondition` 的注释说按段读共用这一句，实际按段读另写；⑤重复与命名——`SegmentCurrentAdoptionView` 与既有 `SegmentCommissionAdoptionView` 同形，段成本说法另写了一遍自营条件；同一把锁在解除委托里叫 `OccurrenceScope`、新代码里叫 `SegmentLock`；自营的英文名有 selfRun 与 selfPerformance 两套；`adoptionStanding`、`NOT_ADOPTED`、`SEGMENT_UNCOMMISSIONED` 沿用线上名字，意思已含自营；段页上自营两项按授予隐藏、其余动作常显，两种做法并存；⑥没在 dox/decisions.md 记一段（只加读口取值与历史表，判为可逆）｜隔离评审（两轴各一，钉 `e662357d0` 上的未提交改动）｜R3
- 2026-12-11｜程序退回不认新决定种类的旧版本时，读授予整个失败（`/operators` 答 500、其余各口答 503），管理台用不了。不是缺陷：已定升级只进不退，退回旧版本要连库一起恢复到升级前的备份，见 dox/decisions.md「升级只进不退」｜验收环境升到 `9f610a022` 时，用旧构建连已授予过运段自营两种决定的 IDP-FRESH 库撞上｜不做
- 2026-12-11｜改归范围只核切换时刻新范围上有没有本产品的区间；那段区间自带终点时改归照样落成，写入到终点那一刻失效，页上不提醒｜`rescopeOne`（`cmd/internal/governanceregistration/rescope.go`）；评审意见｜R3
- 2026-12-11｜同一项写入在同一秒内再改归一次（改错了想改回）会被拒，要另选一秒：新对照的标识由写入与切换时刻拼成｜`rescopeMappingID`（同上文件）；评审意见｜R3
- 2026-12-11｜试点治理各册与提议册整个产品实例一本、不带租户列；一个部署服务多个租户时，提议列表与范围名称各租户互相看得见｜`ListProposals`、`ListScopeNames`（`cmd/internal/governanceregistration/desk.go`）；评审意见｜R3
- 2026-12-11｜确认提议后登记被拒时，结果提示随那一条一起收进「已结束的提议」，确认人在原处看不到登记没被接受｜`ProposalsPanel`（`apps/admin-web/src/pages/governance/ProposalsPanel.tsx`）；评审意见｜R3
- 2026-12-11｜范围名称读不到（或页面打开后别人刚起了名）时，放行与改归对话框把已有范围当成新建，提交会盖掉它的名称并清空说明｜`creatingScope`（`AdmissionOpeningDialog.tsx`、`AdmissionRescopeDialog.tsx`，同上目录）；评审意见｜R3
- 2026-12-11｜接管与阶段评审表单的「写入项」只能从本公司放行清单里选，清单之外的能力与事实类型在页上填不进去｜`contextualField`（`registration-forms.ts`，同上目录）；评审意见｜R3
- 2026-12-11｜工作台数不出供应商账单与收付款核销的待办，首页照实列页名：前者的「待审核」是页面从几个和派生的呈现词、读口上没有这一格，后者「在等人」的口径还没定（预收款本来就留着不核销）｜`uncountedQueuePages`（`apps/admin-web/src/pages/my-work/work-queue-registry.ts`）；工作台第二期｜R3
- 2026-12-11｜客户可见范围只切运单类的读口与事件投递；清关、异常案件、对账、运输段各册不按客户收窄，只见部分客户的操作者在这些页与工作台上看得到全部客户的件｜`CustomerVisibility` 的消费方（`internal/accessidentity/visibility.go`）；工作台第二期核对｜R3
- 2026-12-18｜币种与国家的启停记录标签随值一起放大，批量选择与确认页各自用集合合并代码｜币种页评审，`ReferenceStatus.tsx`、`CurrencySelection.tsx`、`ReferenceDialogs.tsx`｜R3
- 2026-12-22｜包裹在起运国一侧没有清关单（一张都没有，或只有进口国的单）时，过关务边界那一道一律答未决；起运国出口答「不要求建案」的租户也一样，放行检查没拿起运国的建案要求规则来分辨｜`ActionAdmissionInput.allBases`（`internal/customscompliance/domain/action_admission.go`）；清关配置评审｜R3
- 2026-12-22｜同一网点用同样的关务区域重登一次，也会再追加一版（旧版在新版起用时截止），登记口对内容不变的重投不认作已有结果；行为不受影响，版本史里多一行｜`/customs-node-zone-registrations`；追踪与对客规则评审｜R3
- 2026-12-22｜承运商回传的轨迹只以一种动态（external-carrier-tracking）报进来，承运商原始的状态词不带过来，所以状态归类分不出派送中、派送失败这类末端状态，只能整体归成运输中｜visibility-exception 承运商轨迹的消费侧适配器；追踪与对客规则评审｜R3
- 2026-12-22｜上线向导的三处判法偏宽：授予只限某个作业范围的人也算这一步有人能办；放行结果挂在已被替换的报关批次上时对不回清关单，不算放行；同一层结果互相矛盾（layerConflict）的放行照样算已放行｜admin-web 上线向导第 9、12 步判据；进出口清关与索赔试运行评审｜R3

## 六、docs-consistency/code 队列的复核（2026-10-27，tops-26）

`.scratch/docs-consistency/code/` 的 24 张未开工票没有出现在上面的 111 张里；用户 2026-10-27 答「你看看哪些是问题必须解决，哪些是复核冻结条件的」，由协调方（tops-26）对照 `PILOT-SCOPE.md` 与本文件「上线线」口径分开：

- **必须解决（6 张，已认领，按成簇派代理）**：`code/27`（CC 内部合规限制没有模型；PILOT-SCOPE 要求验证内部合规限制与外部监管扣留独立存在）、`code/37`（PS 收寄后服务处置决定面；PILOT-SCOPE「首发必须按包裹处理……收寄后服务处置」）、`code/43`（TF 监管运输处置承接与备用伙伴、退运旅程启动的生产入口；PILOT-SCOPE 备用伙伴切换授权确认、退运决定与受控交接要生产化）、`code/18`（NO 监管协作承接决定缺「待补充」，UC-NO-001 承接决定）、`code/03`（CC 关闭依据项缺「冲突」）、`code/34`（CC 放行门禁核对折不出结论时答「未受理」）。后三张是关务专项基线的接线前缺口，改动小，随 CC 簇一起做。
- **冻结（18 张）**：`code/08`、`10`、`13`、`15`、`17`、`23`、`30`、`33`、`56`（M 半边）、`62`、`75`（b 半边）、`78`、`81`、`82`、`83`、`85`、`91`、`93`；票面 Status 已改为 `ready-for-human——2026-10-27 冻结……` 并写明各自的解冻条件，保留「此前…」链。其中 `code/33`（节点作业模型）上线前要先确认试点的扫描事件来源，`code/62` 的绕法（上线清单核对两本册同范围）已记入上面「记录」，`code/75`(b) 与 `code/78` 分别被冻结清单里的 `demo-chain-gaps/80`、`/154` 挡着，随它们解冻。
