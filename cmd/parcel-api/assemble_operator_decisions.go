package main

import (
	"errors"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	identityhttp "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/http"
	craccess "go.idp.xyz/idp-parcel/internal/collectionremittance/adapters/accessidentity"
	collectionhttp "go.idp.xyz/idp-parcel/internal/collectionremittance/adapters/http"
	ccaccess "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/accessidentity"
	customshttp "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/http"
	nraccess "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/accessidentity"
	networkhttp "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/http"
	noaccess "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/accessidentity"
	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	ppaccess "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/accessidentity"
	pricinghttp "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/http"
	psaccess "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/accessidentity"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcaccess "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/accessidentity"
	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	pgaccess "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/accessidentity"
	governancehttp "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/http"
	settlementaccess "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/accessidentity"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	tfaccess "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/accessidentity"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	veaccess "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/accessidentity"
	visibilityhttp "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/http"
	whaccess "go.idp.xyz/idp-parcel/internal/warehousefulfillment/adapters/accessidentity"
	warehousehttp "go.idp.xyz/idp-parcel/internal/warehousefulfillment/adapters/http"
)

// operatorDecisionIntakes 是操作者渠道「运营决定」能力面在各上下文的 Intake（ADR-0151；票 operator-channel/15）。nodeOperations
// 是复核页人工重核待识别实物（ADR-0199 决定三；票 no-reception-source/03）。customs 是建案、提交授权确认与申报提交执行三口
// （ADR-0227 决定一），以及监管凭证的手工登记（ADR-0236 决定二）。settlement 是外部资金事实的手工采用与手工更正（ADR-0236 决定二）。
// networkRouting 是授权改路（ADR-0284 决定一）。
type operatorDecisionIntakes struct {
	shipment *shipmenthttp.OperatorDecisionIntake
	// shipmentOnBehalf 是运单代录的撤回与取消（dox/decisions.md「运单代录」），与 shipment 同一只认证方、同一只委托寻址。
	shipmentOnBehalf *shipmenthttp.OnBehalfIntake
	transport        *tfhttp.OperatorDecisionIntake
	nodeOperations   *nodeopshttp.OperatorDecisionIntake
	customs          *customshttp.OperatorDecisionIntake
	settlement       *settlementhttp.OperatorDecisionIntake
	networkRouting   *networkhttp.OperatorDecisionIntake
	// visibility 是异常案件的接单、关闭与归并（UC-VE-005）。
	visibility *visibilityhttp.OperatorDecisionIntake
	// warehouseGoods 是商品代录（ADR-0384 决定二）。仓配开关关着时它照样建出来，只是没有任何端点问到它。
	warehouseGoods *warehousehttp.OperatorGoodsIntake
	// warehousePreAdvice 是入库预报代录（ADR-0384 决定二）。三个写口共用这一只。开关关着时照样建出来，没有任何端点问到它。
	warehousePreAdvice *warehousehttp.OperatorPreAdviceIntake
	// warehousePreAdviceClose 是入库预报完结（ADR-0384 决定二）。开关关着时照样建出来，没有任何端点问到它。
	warehousePreAdviceClose *warehousehttp.OperatorPreAdviceCloseIntake
	// warehouseDiscrepancyConclusion 是收货差异结论代录（ADR-0384 决定二）。开关关着时照样建出来，没有任何端点问到它。
	warehouseDiscrepancyConclusion *warehousehttp.OperatorDiscrepancyConclusionIntake
	// warehouseUnclaimedClaim 是待认领到货认领与撤销（ADR-0384 决定二）；warehouseUnclaimedDisposition 是处置。
	// warehouseConditionRestore 是次品转良品（UC-WF-007）。
	warehouseUnclaimedClaim       *warehousehttp.OperatorUnclaimedClaimIntake
	warehouseUnclaimedDisposition *warehousehttp.OperatorUnclaimedDispositionIntake
	// warehouseStockImport 是建账导入提交（ADR-0384 决定二）。开关关着时照样建出来，没有任何端点问到它。
	warehouseStockImport           *warehousehttp.OperatorStockImportIntake
	warehouseConditionRestore      *warehousehttp.OperatorConditionRestoreIntake
	warehouseProcessingInstruction *warehousehttp.OperatorInstructionIntake
	warehouseRelabelInstruction    *warehousehttp.OperatorInstructionIntake
	warehouseStockFreeze           *warehousehttp.OperatorStockFreezeIntake
	warehouseStockCount            *warehousehttp.OperatorStockCountIntake
	warehouseStockApproval         *warehousehttp.OperatorStockApprovalIntake
	warehouseStockAdjustment       *warehousehttp.OperatorStockAdjustmentIntake
	warehouseOutbound              *warehousehttp.OperatorOutboundIntake
	warehouseWave                  *warehousehttp.OperatorWaveIntake
	warehouseCorrection            *warehousehttp.OperatorCorrectionIntake
	warehouseReturn                *warehousehttp.OperatorReturnIntake
}

// buildOperatorMinter 建本进程唯一一只操作者铸造器：运营决定与登记写面各口共用它。
//
// 准入范围由 buildAdmissionScope 给，与集成客户端铸造器同一只（ADR-0180）：本产品的权威串没设时是未配置那一只，一切运营
// 决定答「不在准入范围」；设了是「对照 + pilot-governance 的 AuthorityCoverage」桥，对照没登的租户照旧答不在准入范围——
// 首个租户登记区间之前任何生产写都不在准入范围，是 ADR-0149 越权风险点 3 写明的设计。登记写面的请求不带准入要求，这一格
// 对它们不起作用。发行方参数没设时核验方就是未配置那一只，各口照旧答 ACCESS_CHANNEL_NOT_CONFIGURED，与换口之前逐字节相同。
func buildOperatorMinter(
	verifier accessidentity.OperatorCredentialVerifier,
	registry accessidentity.OperatorRegistry,
	admission accessidentity.AdmissionScope,
) (*accessidentity.OperatorMinter, error) {
	if verifier == nil || registry == nil || admission == nil {
		return nil, errors.New("operator minter needs a verifier, an operator registry and an admission scope")
	}
	return accessidentity.NewOperatorMinter(verifier, registry, admission, time.Now)
}

// frontlineMovementSource 是一线作业端登移动事实时的来源格：自营，由作业事实登记这一面说，不从载荷收。
const frontlineMovementSource = "SELF_OPERATED"

func buildWorkFactIntakes(
	verifier accessidentity.OperatorCredentialVerifier,
	operators accessidentity.OperatorRegistry,
	devices accessidentity.DeviceRegistry,
	admission accessidentity.AdmissionScope,
) (nodeopshttp.ReceptionIntake, *tfhttp.WorkFactCommandIntake, error) {
	minter, err := accessidentity.NewWorkFactMinter(verifier, operators, devices, admission, time.Now)
	if err != nil {
		return nil, nil, err
	}
	transportAuthenticator, err := tfaccess.NewWorkFactAuthenticator(minter)
	if err != nil {
		return nil, nil, err
	}
	transport, err := tfhttp.NewWorkFactCommandIntake(transportAuthenticator, frontlineMovementSource)
	if err != nil {
		return nil, nil, err
	}
	receptionAuthenticator, err := noaccess.NewWorkFactAuthenticator(minter)
	if err != nil {
		return nil, nil, err
	}
	reception, err := nodeopshttp.NewWorkFactReceptionIntake(receptionAuthenticator)
	if err != nil {
		return nil, nil, err
	}
	return reception, transport, nil
}

// buildWorkDeviceCatalogue 装作业设备册查阅：主数据与运营查阅读，不判准入范围。设备册就是登记用的那一本。
func buildWorkDeviceCatalogue(minter *accessidentity.OperatorMinter, devices accessidentity.DeviceCatalogue) (http.Handler, error) {
	if minter == nil || devices == nil {
		return nil, errors.New("work device catalogue needs a minter and a device catalogue")
	}
	authenticator, err := identityhttp.NewOperatorCatalogueAuthenticator(minter)
	if err != nil {
		return nil, err
	}
	return identityhttp.NewQueryWorkDevicesEndpoint(authenticator, devices)
}

// buildOperatorBinding 只查本人绑定，接入管理员可在尚无业务查阅授予时使用。
func buildOperatorBinding(minter *accessidentity.OperatorMinter) (http.Handler, error) {
	if minter == nil {
		return nil, errors.New("operator binding needs a minter")
	}
	return identityhttp.NewQueryOperatorBindingEndpoint(minter)
}

// operatorParcelTargets 把两只读适配器并成 Intake 按包裹寻址用的那一面：按包裹反查当前已接受的委托在委托仓储上，面单交易与
// 交接清单各件落在哪些客户账户上在面单交易读面上。
type operatorParcelTargets struct {
	psports.CurrentAcceptedParcelTargetView
	psports.LabelOperationTargetView
}

// buildOperatorDecisionIntakes 装 operatorDecisionIntakes 各格的防腐认证方与 Intake。shipmenthttp.OperatorDecisionIntake 按
// 委托标识寻址时用 targets，受控关闭与重开按包裹寻址、面单经办按件看客户可见范围，用 parcels（ADR-0183 决定一、ADR-0385）。
func buildOperatorDecisionIntakes(
	minter *accessidentity.OperatorMinter,
	targets psports.OperatorDecisionTargets,
	parcels psports.OperatorParcelTargetView,
) (operatorDecisionIntakes, error) {
	if minter == nil || targets == nil || parcels == nil {
		return operatorDecisionIntakes{}, errors.New("operator decision intakes need a minter, a shipment request lookup and a parcel lookup")
	}
	shipmentAuthenticator, err := psaccess.NewOperatorAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	transportAuthenticator, err := tfaccess.NewOperatorAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	shipment, err := shipmenthttp.NewOperatorDecisionIntake(shipmentAuthenticator, targets, parcels)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	transport, err := tfhttp.NewOperatorDecisionIntake(transportAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	nodeOperationsAuthenticator, err := noaccess.NewOperatorDecisionAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	nodeOperations, err := nodeopshttp.NewOperatorDecisionIntake(nodeOperationsAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	customsAuthenticator, err := ccaccess.NewOperatorDecisionAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	customs, err := customshttp.NewOperatorDecisionIntake(customsAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	settlementAuthenticator, err := settlementaccess.NewOperatorDecisionAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	settlement, err := settlementhttp.NewOperatorDecisionIntake(settlementAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	networkRoutingAuthenticator, err := nraccess.NewOperatorDecisionAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	networkRouting, err := networkhttp.NewOperatorDecisionIntake(networkRoutingAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	visibilityAuthenticator, err := veaccess.NewOperatorDecisionAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	visibility, err := visibilityhttp.NewOperatorDecisionIntake(visibilityAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	goodsAuthenticator, err := whaccess.NewOperatorGoodsAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseGoods, err := warehousehttp.NewOperatorGoodsIntake(goodsAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	preAdviceAuthenticator, err := whaccess.NewOperatorPreAdviceAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehousePreAdvice, err := warehousehttp.NewOperatorPreAdviceIntake(preAdviceAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	closeAuthenticator, err := whaccess.NewOperatorPreAdviceCloseAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehousePreAdviceClose, err := warehousehttp.NewOperatorPreAdviceCloseIntake(closeAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	conclusionAuthenticator, err := whaccess.NewOperatorDiscrepancyConclusionAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseDiscrepancyConclusion, err := warehousehttp.NewOperatorDiscrepancyConclusionIntake(conclusionAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	unclaimedClaimAuthenticator, err := whaccess.NewOperatorUnclaimedClaimAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseUnclaimedClaim, err := warehousehttp.NewOperatorUnclaimedClaimIntake(unclaimedClaimAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	unclaimedDispositionAuthenticator, err := whaccess.NewOperatorUnclaimedDispositionAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseUnclaimedDisposition, err := warehousehttp.NewOperatorUnclaimedDispositionIntake(unclaimedDispositionAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	conditionRestoreAuthenticator, err := whaccess.NewOperatorConditionRestoreAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseConditionRestore, err := warehousehttp.NewOperatorConditionRestoreIntake(conditionRestoreAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	processingAuthenticator, err := whaccess.NewOperatorInstructionAuthenticator(minter, accessidentity.DecisionProcessingInstruction)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseProcessingInstruction, err := warehousehttp.NewOperatorInstructionIntake(processingAuthenticator, true)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	relabelAuthenticator, err := whaccess.NewOperatorInstructionAuthenticator(minter, accessidentity.DecisionRelabelInstruction)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseRelabelInstruction, err := warehousehttp.NewOperatorInstructionIntake(relabelAuthenticator, false)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	stockFreezeAuthenticator, err := whaccess.NewOperatorStockFreezeAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseStockFreeze, err := warehousehttp.NewOperatorStockFreezeIntake(stockFreezeAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	stockCountAuthenticator, err := whaccess.NewOperatorStockCountAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseStockCount, err := warehousehttp.NewOperatorStockCountIntake(stockCountAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	stockApprovalAuthenticator, err := whaccess.NewOperatorStockApprovalAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseStockApproval, err := warehousehttp.NewOperatorStockApprovalIntake(stockApprovalAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	stockAdjustmentAuthenticator, err := whaccess.NewOperatorStockAdjustmentAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseStockAdjustment, err := warehousehttp.NewOperatorStockAdjustmentIntake(stockAdjustmentAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	outboundAuthenticator, err := whaccess.NewOperatorOutboundAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseOutbound, err := warehousehttp.NewOperatorOutboundIntake(outboundAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	waveAuthenticator, err := whaccess.NewOperatorWaveAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseWave, err := warehousehttp.NewOperatorWaveIntake(waveAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	correctionAuthenticator, err := whaccess.NewOperatorCorrectionAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseCorrection, err := warehousehttp.NewOperatorCorrectionIntake(correctionAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	returnAuthenticator, err := whaccess.NewOperatorReturnAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseReturn, err := warehousehttp.NewOperatorReturnIntake(returnAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	stockImportAuthenticator, err := whaccess.NewOperatorStockImportAuthenticator(minter)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	warehouseStockImport, err := warehousehttp.NewOperatorStockImportIntake(stockImportAuthenticator)
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	shipmentOnBehalf, err := shipmenthttp.NewOnBehalfIntake(shipmentAuthenticator, targets, systemClock{})
	if err != nil {
		return operatorDecisionIntakes{}, err
	}
	return operatorDecisionIntakes{shipment: shipment, shipmentOnBehalf: shipmentOnBehalf,
		transport: transport, nodeOperations: nodeOperations, customs: customs,
		settlement: settlement, networkRouting: networkRouting, visibility: visibility, warehouseGoods: warehouseGoods,
		warehousePreAdvice: warehousePreAdvice, warehousePreAdviceClose: warehousePreAdviceClose,
		warehouseDiscrepancyConclusion: warehouseDiscrepancyConclusion,
		warehouseUnclaimedClaim:        warehouseUnclaimedClaim,
		warehouseUnclaimedDisposition:  warehouseUnclaimedDisposition,
		warehouseConditionRestore:      warehouseConditionRestore,
		warehouseProcessingInstruction: warehouseProcessingInstruction,
		warehouseRelabelInstruction:    warehouseRelabelInstruction,
		warehouseStockFreeze:           warehouseStockFreeze,
		warehouseStockCount:            warehouseStockCount,
		warehouseStockApproval:         warehouseStockApproval,
		warehouseStockAdjustment:       warehouseStockAdjustment,
		warehouseOutbound:              warehouseOutbound,
		warehouseWave:                  warehouseWave,
		warehouseCorrection:            warehouseCorrection,
		warehouseReturn:                warehouseReturn,
		warehouseStockImport:           warehouseStockImport}, nil
}

// operatorRegistryIntakes 是操作者渠道登记册配置写能力面在各上下文的 Intake（ADR-0100 决定四；票 operator-channel/04）。
// 逐上下文补：每补一个上下文，这里多一格、端点表多换几行。
type operatorRegistryIntakes struct {
	commercialApproval                                     *commercialhttp.OperatorRegistryIntake
	priceCardApproval, referenceReview, priceCardDraftRead *pricinghttp.OperatorRegistryIntake
	visibility                                             *visibilityhttp.OperatorRegistryIntake
	customs                                                *customshttp.OperatorRegistryIntake
	network                                                *networkhttp.OperatorRegistryIntake
	pricing                                                *pricinghttp.OperatorRegistryIntake
	commercial                                             *commercialhttp.OperatorRegistryIntake
	transport                                              *tfhttp.OperatorRegistryIntake
	// nodeOperations 是节点作业的登记写面（ADR-0212 决定二末项：预报有效时窗册），与上面各格同一只铸造器。
	nodeOperations *nodeopshttp.OperatorRegistryIntake
	// warehouse 是仓配履约的登记册配置写（ADR-0375 决定四；ADR-0384 决定五：登记仓不另开能力面），warehouseOperationsRead 是它的
	// 主数据与运营查阅读。两只与上下各格同一只铸造器；仓配开关关着时它们照样建出来、只是没有任何端点问到它们。
	warehouse               *warehousehttp.OperatorRegistryIntake
	warehouseOperationsRead *warehousehttp.OperatorOperationsReadIntake
	// pricingOperationsRead 不是登记写面：试算与价卡目录查阅挂主数据与运营查阅读（ADR-0152 决定六、ADR-0077；
	// 票 operator-channel/06、05）。网络、关务、商业的目录查阅同这一面。与登记写面各口共用同一只铸造器。
	pricingOperationsRead    *pricinghttp.OperatorOperationsReadIntake
	networkOperationsRead    *networkhttp.OperatorOperationsReadIntake
	customsOperationsRead    *customshttp.OperatorOperationsReadIntake
	commercialOperationsRead *commercialhttp.OperatorOperationsReadIntake
	// 运营查阅面余下各族同一面（票 operator-channel/35）。面单交易与渠道择优决定两口共用委托上下文这一只；委托查阅及其子集视图
	// 不在其中——它们的作用域按客户账户切，操作者信封给不出（票 operator-channel/53）。
	shipmentOperationsRead   *shipmenthttp.OperatorOperationsReadIntake
	nodeOperationsRead       *nodeopshttp.OperatorOperationsReadIntake
	transportOperationsRead  *tfhttp.OperatorOperationsReadIntake
	visibilityOperationsRead *visibilityhttp.OperatorOperationsReadIntake
	collectionOperationsRead *collectionhttp.OperatorOperationsReadIntake
	settlementOperationsRead *settlementhttp.OperatorOperationsReadIntake
	governanceOperationsRead *governancehttp.OperatorOperationsReadIntake
	// settlement 是结算参数的登记册配置写（计费时点、费用项目映射、对账安排、供应商应付账户等），与上下各格同一只铸造器。
	settlement *settlementhttp.OperatorRegistryIntake
}

func buildOperatorRegistryIntakes(minter *accessidentity.OperatorMinter) (operatorRegistryIntakes, error) {
	if minter == nil {
		return operatorRegistryIntakes{}, errors.New("operator registry intakes need a minter")
	}
	visibilityAuthenticator, err := veaccess.NewOperatorRegistryAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	visibility, err := visibilityhttp.NewOperatorRegistryIntake(visibilityAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	customsAuthenticator, err := ccaccess.NewOperatorRegistryAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	customs, err := customshttp.NewOperatorRegistryIntake(customsAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	networkAuthenticator, err := nraccess.NewOperatorRegistryAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	network, err := networkhttp.NewOperatorRegistryIntake(networkAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	pricingAuthenticator, err := ppaccess.NewOperatorRegistryAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	pricing, err := pricinghttp.NewOperatorRegistryIntake(pricingAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	pricingReadAuthenticator, err := ppaccess.NewOperatorOperationsReadAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	pricingOperationsRead, err := pricinghttp.NewOperatorOperationsReadIntake(pricingReadAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	networkReadAuthenticator, err := nraccess.NewOperatorOperationsReadAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	networkOperationsRead, err := networkhttp.NewOperatorOperationsReadIntake(networkReadAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	customsReadAuthenticator, err := ccaccess.NewOperatorOperationsReadAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	customsOperationsRead, err := customshttp.NewOperatorOperationsReadIntake(customsReadAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	commercialReadAuthenticator, err := pcaccess.NewOperatorOperationsReadAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	commercialOperationsRead, err := commercialhttp.NewOperatorOperationsReadIntake(commercialReadAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	commercialAuthenticator, err := pcaccess.NewOperatorRegistryAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	commercial, err := commercialhttp.NewOperatorRegistryIntake(commercialAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	commercialApproval, err := commercialhttp.NewOperatorRegistryIntake(commercialAuthenticator.ForApproval(accessidentity.CapabilityCommercialApproval))
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	draftRead, err := pricinghttp.NewOperatorRegistryIntake(pricingAuthenticator.ForPriceCardDraftRead())
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	priceApproval, err := pricinghttp.NewOperatorRegistryIntake(pricingAuthenticator.ForApproval(accessidentity.CapabilityPriceCardApproval))
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	referenceReview, err := pricinghttp.NewOperatorRegistryIntake(pricingAuthenticator.ForApproval(accessidentity.CapabilityReferenceReview))
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	transportAuthenticator, err := tfaccess.NewOperatorRegistryAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	transport, err := tfhttp.NewOperatorRegistryIntake(transportAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	nodeOperationsAuthenticator, err := noaccess.NewOperatorRegistryAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	nodeOperations, err := nodeopshttp.NewOperatorRegistryIntake(nodeOperationsAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	warehouseAuthenticator, err := whaccess.NewOperatorRegistryAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	warehouse, err := warehousehttp.NewOperatorRegistryIntake(warehouseAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	warehouseReadAuthenticator, err := whaccess.NewOperatorOperationsReadAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	warehouseOperationsRead, err := warehousehttp.NewOperatorOperationsReadIntake(warehouseReadAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	reads, err := buildOperatorOperationsReads(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	settlementRegistryAuthenticator, err := settlementaccess.NewOperatorRegistryAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	reads.settlement, err = settlementhttp.NewOperatorRegistryIntake(settlementRegistryAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	reads.visibility, reads.customs, reads.network, reads.pricing, reads.commercial, reads.transport =
		visibility, customs, network, pricing, commercial, transport
	reads.nodeOperations = nodeOperations
	reads.warehouse, reads.warehouseOperationsRead = warehouse, warehouseOperationsRead
	reads.priceCardDraftRead = draftRead
	reads.commercialApproval, reads.priceCardApproval, reads.referenceReview = commercialApproval, priceApproval, referenceReview
	reads.pricingOperationsRead = pricingOperationsRead
	reads.networkOperationsRead = networkOperationsRead
	reads.customsOperationsRead = customsOperationsRead
	reads.commercialOperationsRead = commercialOperationsRead
	return reads, nil
}

// buildOperatorOperationsReads 装运营查阅面余下各族的操作者 Intake（票 operator-channel/35）：每族一只认证方加一只
// Intake，与目录查阅各族同一面、同一只铸造器。
func buildOperatorOperationsReads(minter *accessidentity.OperatorMinter) (operatorRegistryIntakes, error) {
	shipmentAuthenticator, err := psaccess.NewOperatorOperationsReadAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	shipment, err := shipmenthttp.NewOperatorOperationsReadIntake(shipmentAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	nodeAuthenticator, err := noaccess.NewOperatorOperationsReadAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	node, err := nodeopshttp.NewOperatorOperationsReadIntake(nodeAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	transportAuthenticator, err := tfaccess.NewOperatorOperationsReadAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	transport, err := tfhttp.NewOperatorOperationsReadIntake(transportAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	visibilityAuthenticator, err := veaccess.NewOperatorOperationsReadAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	visibility, err := visibilityhttp.NewOperatorOperationsReadIntake(visibilityAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	collectionAuthenticator, err := craccess.NewOperatorOperationsReadAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	collection, err := collectionhttp.NewOperatorOperationsReadIntake(collectionAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	settlementAuthenticator, err := settlementaccess.NewOperatorOperationsReadAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	settlement, err := settlementhttp.NewOperatorOperationsReadIntake(settlementAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	governanceAuthenticator, err := pgaccess.NewOperatorOperationsReadAuthenticator(minter)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	governance, err := governancehttp.NewOperatorOperationsReadIntake(governanceAuthenticator)
	if err != nil {
		return operatorRegistryIntakes{}, err
	}
	return operatorRegistryIntakes{
		shipmentOperationsRead:   shipment,
		nodeOperationsRead:       node,
		transportOperationsRead:  transport,
		visibilityOperationsRead: visibility,
		collectionOperationsRead: collection,
		settlementOperationsRead: settlement,
		governanceOperationsRead: governance,
	}, nil
}

// buildOnBehalfSubmissionIntake 装运单代录的提交口 Intake（dox/decisions.md「运单代录」）：认证方与委托侧各运营决定同一只铸造器，
// ownership 与首方提交口、提交编排读同一本登记册（buildProductionOwnership 头注）。
func buildOnBehalfSubmissionIntake(
	minter *accessidentity.OperatorMinter,
	accounts psports.CustomerAccountStanding,
	ownership psports.ProductionOwnershipAuthority,
) (*shipmenthttp.OnBehalfSubmissionIntake, error) {
	if minter == nil {
		return nil, errors.New("on-behalf submission intake needs a minter")
	}
	authenticator, err := psaccess.NewOperatorAuthenticator(minter)
	if err != nil {
		return nil, err
	}
	return shipmenthttp.NewOnBehalfSubmissionIntake(authenticator, accounts, ownership, systemClock{})
}
