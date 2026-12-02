package main

import (
	"context"
	"fmt"
	"net/http"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	psaccess "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/accessidentity"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	pspc "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 本文件是运单代录的各口（dox/decisions.md「运单代录」）：运营照客户的指令原件替客户提交运单、补充运单、撤回运单、取消包裹。

type onBehalfWiring struct {
	// submissionIntake 由本特性自建：代录提交要预取生产归属，比 channels 里共享的运营决定 Intake 多一样依赖。没接线的装配
	// 这一格为空，那一行答未配置。
	submissionIntake *shipmenthttp.OnBehalfSubmissionIntake
	submission       shipmenthttp.OnBehalfSubmissionHandler
	// supplementIntake 同样自建：代录补充要读委托聚合的当前提交版本，共享的那只 Intake 只有委托寻址。
	supplementIntake *shipmenthttp.OnBehalfSupplementIntake
	supplement       shipmenthttp.OnBehalfSupplementHandler
	records          psports.OnBehalfRecordStore
	withdrawal       shipmenthttp.OnBehalfWithdrawalHandler
	cancellation     shipmenthttp.OnBehalfCancellationHandler
}

func init() {
	registerEndpoints(endpointFeature[onBehalfWiring]{
		lines: map[string]endpointLine{
			"/shipment-requests-on-behalf": {
				method: http.MethodPost, face: decisionFace(accessidentity.DecisionShipmentRequestRecordOnBehalf), ownIntake: true,
			},
			"/shipment-request-supplements-on-behalf": {
				method: http.MethodPost, face: decisionFace(accessidentity.DecisionShipmentRequestRecordOnBehalf), ownIntake: true,
			},
			"/shipment-request-withdrawals-on-behalf": {
				method: http.MethodPost, face: decisionFace(accessidentity.DecisionShipmentRequestRecordOnBehalf),
			},
			"/shipment-request-parcel-cancellations-on-behalf": {
				method: http.MethodPost, face: decisionFace(accessidentity.DecisionShipmentRequestRecordOnBehalf),
			},
		},
		build: func(sources endpointSources) (onBehalfWiring, error) {
			wiring, err := buildOnBehalfFaces(sources.db)
			if err != nil {
				return onBehalfWiring{}, err
			}
			submission, err := buildSubmissionOrchestration(sources.db, sources.isolatedWrite, sources.selfAuthority, sources.documentNumbers.Assigner)
			if err != nil {
				return onBehalfWiring{}, err
			}
			wiring.submission = onBehalfSubmission{inner: submission, transactor: sources.db.Transactor(), records: wiring.records}
			// 归属权威与首方提交口、提交编排读同一本登记册、同一组坐标（buildProductionOwnership 头注）。
			ownership, err := buildProductionOwnership(sources.db, sources.isolatedWrite, sources.selfAuthority)
			if err != nil {
				return onBehalfWiring{}, err
			}
			// 代录人指名的客户账户要在 party-commercial 的客户账户册上、此刻已生效。
			identities, err := pcpostgres.NewPartyIdentityRegistrations(sources.db)
			if err != nil {
				return onBehalfWiring{}, err
			}
			accounts, err := pspc.NewCustomerAccountStanding(identities)
			if err != nil {
				return onBehalfWiring{}, err
			}
			wiring.submissionIntake, err = buildOnBehalfSubmissionIntake(sources.operatorMinter, accounts, ownership)
			if err != nil {
				return onBehalfWiring{}, err
			}
			// 代录补充进的是客户渠道那一只受控补充编排：新版本落库与「新提交版本已形成」信封同一事务（supplementBoundary）。
			supplement, err := buildCustomerSupplementOrchestration(sources.db)
			if err != nil {
				return onBehalfWiring{}, err
			}
			wiring.supplement = onBehalfSupplement{inner: supplement, transactor: sources.db.Transactor(), records: wiring.records}
			wiring.supplementIntake, err = buildOnBehalfSupplementIntake(sources.operatorMinter, sources.db)
			if err != nil {
				return onBehalfWiring{}, err
			}
			return wiring, nil
		},
		mount: func(channels endpointChannels, wiring onBehalfWiring) []httpapi.BusinessEndpoint {
			submissionIntake := shipmenthttp.OnBehalfSubmissionReception(shipmenthttp.UnconfiguredIntake{})
			if wiring.submissionIntake != nil {
				submissionIntake = wiring.submissionIntake
			}
			supplementIntake := shipmenthttp.OnBehalfSupplementReception(shipmenthttp.UnconfiguredIntake{})
			if wiring.supplementIntake != nil {
				supplementIntake = wiring.supplementIntake
			}
			return []httpapi.BusinessEndpoint{
				{Pattern: "/shipment-requests-on-behalf", Handler: shipmenthttp.NewSubmitShipmentRequestOnBehalfEndpoint(submissionIntake, wiring.submission)},
				{Pattern: "/shipment-request-supplements-on-behalf", Handler: shipmenthttp.NewSupplementShipmentRequestOnBehalfEndpoint(supplementIntake, wiring.supplement)},
				// 三口挂「运营决定」能力面，认证的是「运单代录」这一种决定；写开关换不了它们。客户渠道的提交口、撤回口、取消口照旧只认
				// 客户端凭据，不因为有了代录而放操作者令牌进去。
				{Pattern: "/shipment-request-withdrawals-on-behalf", Handler: shipmenthttp.NewWithdrawShipmentRequestOnBehalfEndpoint(channels.operatorDecisions.shipmentOnBehalf, wiring.withdrawal)},
				{Pattern: "/shipment-request-parcel-cancellations-on-behalf", Handler: shipmenthttp.NewCancelParcelOnBehalfEndpoint(channels.operatorDecisions.shipmentOnBehalf, wiring.cancellation)},
			}
		},
	})
}

// onBehalfWithdrawal 与 onBehalfCancellation 把编排与代录留痕包进同一笔事务：决定落了而留痕没落，这一笔整个回滚——
// 「谁、凭什么」这两格不能缺。只有这次请求落下了决定、或是那个决定的重放，才记留痕：一把键只有一行，未决、冲突与
// 不受理若也记，就会先把那一行占了，之后真正成立的那一次凭的是哪份原件反而记不上。
// onBehalfSubmission 在提交编排答完之后落留痕。提交编排自己管事务（保全与建单分两笔），留痕包不进去：答复指名了委托
// 才记，记在答复之后的另一笔里。这一笔没落成就整个答失败——重发是重放，编排答已有结果、仍指名那份委托，留痕在那一次
// 补上；所以一份代录建成的委托不会长久没有留痕。答复没指名委托（不受理、归属未决）时没有可挂的对象，不记。
type onBehalfSubmission struct {
	inner      shipmenthttp.SubmissionHandler
	transactor bentoapp.Transactor
	records    psports.OnBehalfRecordStore
}

func (face onBehalfSubmission) Handle(
	ctx context.Context,
	command shipmentapp.SubmitShipmentRequestCommand,
	record psports.OnBehalfRecord,
) (shipmentapp.SubmitShipmentRequestResult, error) {
	result, err := face.inner.Handle(ctx, command)
	if err != nil {
		return shipmentapp.SubmitShipmentRequestResult{}, err
	}
	requestID, named := result.ShipmentRequestID()
	if !named {
		return result, nil
	}
	record.ShipmentRequestID = requestID
	if err := face.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		return face.records.RecordOnBehalf(txCtx, record)
	}); err != nil {
		return shipmentapp.SubmitShipmentRequestResult{}, err
	}
	return result, nil
}

// onBehalfSupplement 在补充编排答完之后落留痕，做法同 onBehalfSubmission：编排自己管事务，留痕包不进去。新版本立下了、
// 或是那一次的重放才记；基准过期、来源冲突、决定已形成与未决都没有立下新版本，不记——先记了会把这把键的那一行占掉。
type onBehalfSupplement struct {
	inner      shipmenthttp.SupplementHandler
	transactor bentoapp.Transactor
	records    psports.OnBehalfRecordStore
}

func (face onBehalfSupplement) Handle(
	ctx context.Context,
	command shipmentapp.FormNewSubmissionVersionCommand,
	record psports.OnBehalfRecord,
) (shipmentapp.FormNewSubmissionVersionResult, error) {
	result, err := face.inner.Handle(ctx, command)
	if err != nil {
		return shipmentapp.FormNewSubmissionVersionResult{}, err
	}
	if outcome := result.Outcome(); outcome != shipmentapp.SupplementRecorded && outcome != shipmentapp.SupplementAlreadyHandled {
		return result, nil
	}
	if err := face.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		return face.records.RecordOnBehalf(txCtx, record)
	}); err != nil {
		return shipmentapp.FormNewSubmissionVersionResult{}, err
	}
	return result, nil
}

type onBehalfWithdrawal struct {
	transactor bentoapp.Transactor
	inner      *shipmentapp.WithdrawShipmentRequestHandler
	records    psports.OnBehalfRecordStore
}

func (face onBehalfWithdrawal) Handle(
	ctx context.Context,
	command shipmentapp.WithdrawShipmentRequestCommand,
	record psports.OnBehalfRecord,
) (shipmentapp.WithdrawShipmentRequestResult, error) {
	var result shipmentapp.WithdrawShipmentRequestResult
	err := face.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, err := face.inner.Handle(txCtx, command)
		if err != nil {
			return err
		}
		result = handled
		if handled.Outcome() != shipmentapp.WithdrawalFormed {
			return nil
		}
		return face.records.RecordOnBehalf(txCtx, record)
	})
	if err != nil {
		return shipmentapp.WithdrawShipmentRequestResult{}, err
	}
	return result, nil
}

type onBehalfCancellation struct {
	transactor bentoapp.Transactor
	inner      *shipmentapp.CancelParcelHandler
	records    psports.OnBehalfRecordStore
}

func (face onBehalfCancellation) Handle(
	ctx context.Context,
	command shipmentapp.CancelParcelCommand,
	record psports.OnBehalfRecord,
) (shipmentapp.CancelParcelResult, error) {
	var result shipmentapp.CancelParcelResult
	err := face.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, err := face.inner.Handle(txCtx, command)
		if err != nil {
			return err
		}
		result = handled
		switch handled.Outcome() {
		case shipmentapp.ParcelCancelled, shipmentapp.DispositionPending, shipmentapp.CancellationRefused, shipmentapp.CancellationExistingResult:
			return face.records.RecordOnBehalf(txCtx, record)
		default:
			return nil
		}
	})
	if err != nil {
		return shipmentapp.CancelParcelResult{}, err
	}
	return result, nil
}

// buildOnBehalfFaces 装两口背后的编排：与客户渠道的撤回、取消是同一只，只把授权换成运单代录的那一只（凭的是运营决定的
// 授予，已在认证这次出示时判过），另接代录留痕册。
func buildOnBehalfFaces(db *bentopg.DB) (onBehalfWiring, error) {
	records, err := pspostgres.NewOnBehalfRecords(db)
	if err != nil {
		return onBehalfWiring{}, fmt.Errorf("parcel-api: on-behalf records: %w", err)
	}
	withdrawal, err := buildActingWithdrawal(db, psaccess.OnBehalfWithdrawalAuthorizer{})
	if err != nil {
		return onBehalfWiring{}, err
	}
	cancellation, err := buildCancelParcelHandler(db, psaccess.OnBehalfCancellationAuthority{})
	if err != nil {
		return onBehalfWiring{}, err
	}
	transactor := db.Transactor()
	return onBehalfWiring{
		records:      records,
		withdrawal:   onBehalfWithdrawal{transactor: transactor, inner: withdrawal, records: records},
		cancellation: onBehalfCancellation{transactor: transactor, inner: cancellation, records: records},
	}, nil
}

// buildOnBehalfSupplementIntake 装运单代录的补充口 Intake：认证方同上；委托按标识在租户里找（与撤回、取消同一只寻址），
// 没提到的格从委托仓储读回的当前提交版本取。
func buildOnBehalfSupplementIntake(minter *accessidentity.OperatorMinter, db *bentopg.DB) (*shipmenthttp.OnBehalfSupplementIntake, error) {
	if minter == nil {
		return nil, fmt.Errorf("on-behalf supplement intake needs a minter")
	}
	authenticator, err := psaccess.NewOperatorAuthenticator(minter)
	if err != nil {
		return nil, err
	}
	targets, err := pspostgres.NewShipmentRequestViews(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: on-behalf supplement targets: %w", err)
	}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: on-behalf supplement requests: %w", err)
	}
	return shipmenthttp.NewOnBehalfSupplementIntake(authenticator, targets, requests, systemClock{})
}
