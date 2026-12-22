package main

import (
	"context"
	"errors"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	customshttp "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/http"
	ccnodeops "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/nodeoperations"
	ccparcelshipment "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/parcelshipment"
	ccpostgres "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	customsapp "go.idp.xyz/idp-parcel/internal/customscompliance/application"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
)

// 关务动作准入判断与节点关务区域登记的生产装配（ADR-0206）。另立文件而不并进 assemble_customs_registration.go：
// 那边是案件配置族各册的登记写面，这边多一只请求驱动的判断编排，两只的依赖面不同，合在一处装配点就看不出谁
// 接了谁。

type transactionalNodeCustomsZoneRegistration struct {
	transactor bentoapp.Transactor
	inner      *customsapp.RegisterNodeCustomsZoneHandler
}

var _ customshttp.NodeCustomsZoneRegistrar = transactionalNodeCustomsZoneRegistration{}

func (registration transactionalNodeCustomsZoneRegistration) Handle(
	ctx context.Context,
	command customsapp.RegisterNodeCustomsZoneCommand,
) (customsapp.CaseConfigurationOutcome, error) {
	return caseConfigurationInTransaction(ctx, registration.transactor,
		func(txCtx context.Context) (customsapp.CaseConfigurationOutcome, error) {
			return registration.inner.Handle(txCtx, command)
		})
}

// transactionalActionAdmissionJudge 给准入判断一笔自己的事务：判断册写口无环境事务即拒，而消费方（运输履约登记一件
// 已发生的事实时随记的门禁读数）在开自己的写事务之前同步问——两笔事务各管各的，准入判断记下了而消费方那笔回滚，留下的
// 是一次如实发生过的询问，不是一条悬空事实。
type transactionalActionAdmissionJudge struct {
	db         *bentopg.DB
	transactor bentoapp.Transactor
	inner      *customsapp.JudgeActionAdmissionHandler
}

// errActionAdmissionInsideCallerTransaction 拒掉在调用方事务里的询问。嵌进去，判断记录就随调用方那笔回滚，
// 「当时凭什么这么答」查不回来；读不动时本壳为回滚交出的哨兵还会把调用方那笔标成只能回滚，消费方随后保存
// 自己的事实时才在提交上失败。消费方在写事务之前问（tf-chain-plan「05 移动事实与出发门禁」D05-2），这道门
// 让接错的那一次在第一条用例里就红。
var errActionAdmissionInsideCallerTransaction = errors.New(
	"parcel-api: action admission runs in its own transaction; ask before opening the caller's write transaction")

func (judge transactionalActionAdmissionJudge) Handle(
	ctx context.Context,
	command customsapp.JudgeActionAdmissionCommand,
) (customsapp.JudgeActionAdmissionResult, error) {
	if _, err := judge.db.RequireExecutor(ctx); !errors.Is(err, bentopg.ErrTransactionRequired) {
		return customsapp.JudgeActionAdmissionResult{}, errActionAdmissionInsideCallerTransaction
	}
	var result customsapp.JudgeActionAdmissionResult
	err := judge.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		judged, judgeErr := judge.inner.Handle(txCtx, command)
		if judgeErr != nil {
			return judgeErr
		}
		result = judged
		if judged.Outcome() == customsapp.ActionAdmissionUnreadable {
			return errActionAdmissionUnreadable
		}
		return nil
	})
	if errors.Is(err, errActionAdmissionUnreadable) {
		return result, nil
	}
	if err != nil {
		return customsapp.JudgeActionAdmissionResult{}, err
	}
	return result, nil
}

// errActionAdmissionUnreadable 只在本壳里流转：编排答读不动时回调交它，逼事务回滚而不提交。读口在事务里报了 SQL
// 错误，PostgreSQL 就把整笔事务置为 aborted，此时提交只换回提交错误，编排指名的那一口随之丢掉；读不动也没有
// 任何东西要落库。回滚之后认出它，交回编排那一份答复。
var errActionAdmissionUnreadable = errors.New("parcel-api: action admission unreadable; transaction rolled back")

// customsAdmissionOrchestration 收拢本文件装的几格。actionAdmission 的生产消费者是运输履约各门禁读数的消费侧端口，
// 由各自的装配函数自己调本函数取用，不经这里转交；哪几处在用，以调用方为准，这里不列。rejudgement 是人把册上一次判断再问一遍的
// 那一口，问的是同一只 actionAdmission；closure 是人把一份没过门的判断移出卡关清单的那一口。
type customsAdmissionOrchestration struct {
	nodeZoneRegistration transactionalNodeCustomsZoneRegistration
	actionAdmission      transactionalActionAdmissionJudge
	rejudgement          *customsapp.RejudgeActionAdmissionHandler
	closure              customsDecisionTransaction[customsapp.CloseActionAdmissionCommand, customsapp.CloseActionAdmissionResult]
}

func buildCustomsAdmissionOrchestration(db *bentopg.DB) (customsAdmissionOrchestration, error) {
	none := customsAdmissionOrchestration{}
	zoneRegistry, err := ccpostgres.NewNodeCustomsZoneRegistrations(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs node zone registry: %w", err)
	}
	zoneView, err := ccpostgres.NewNodeCustomsZonePointView(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs node zone view: %w", err)
	}
	scopes, err := ccpostgres.NewObjectCustomsScopeView(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs object scope view: %w", err)
	}
	restrictions, err := ccpostgres.NewRestrictions(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs restrictions: %w", err)
	}
	internalRestrictions, err := ccpostgres.NewInternalRestrictions(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs internal restrictions: %w", err)
	}
	// 门禁目录与两道规则行同一只读适配器；付款核对、当前提交版本与成员实测另接——与放行门禁核对接的是同一批
	// （读法也是同一份，assessReleaseGate）。
	gates, err := ccpostgres.NewGateConditionView(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs gate condition view: %w", err)
	}
	dutyVerifications, err := ccpostgres.NewDutyPaymentReconciliation(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs duty payment reconciliation store: %w", err)
	}
	submissions, err := ccpostgres.NewDeclarationSubmissions(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: declaration submissions: %w", err)
	}
	measurements, err := currentParcelMeasurementQuery(db)
	if err != nil {
		return none, err
	}
	memberWeights, err := ccnodeops.NewMemberMeasuredWeights(measurements)
	if err != nil {
		return none, fmt.Errorf("parcel-api: member measured weights: %w", err)
	}
	releases, err := ccpostgres.NewReleaseOutcomeView(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs release outcome view: %w", err)
	}
	judgements, err := ccpostgres.NewActionAdmissionJudgements(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs action admission judgements: %w", err)
	}
	caseRequirements, err := ccpostgres.NewCaseRequirementView(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs case requirement view: %w", err)
	}
	coverages, err := ccpostgres.NewJurisdictionCoverages(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs jurisdiction coverages: %w", err)
	}
	shipmentRequests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: shipment requests: %w", err)
	}
	parcelCountries, err := ccparcelshipment.NewParcelCountries(shipmentRequests)
	if err != nil {
		return none, fmt.Errorf("parcel-api: parcel countries: %w", err)
	}
	judge, err := customsapp.NewJudgeActionAdmissionHandler(customsapp.JudgeActionAdmissionDeps{
		Zones:                zoneView,
		CaseRequirements:     caseRequirements,
		RequiredRules:        caseRequirements,
		Scopes:               scopes,
		Coverages:            coverages,
		ParcelCountries:      parcelCountries,
		Restrictions:         restrictions,
		InternalRestrictions: internalRestrictions,
		Conditions:           gates,
		DutyRules:            gates,
		DutyVerifications:    dutyVerifications,
		WeightRules:          gates,
		Submissions:          submissions,
		MemberWeights:        memberWeights,
		Releases:             releases,
		Store:                judgements,
		Clock:                systemClock{},
	})
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs action admission orchestration: %w", err)
	}

	transactor := db.Transactor()
	admission := transactionalActionAdmissionJudge{db: db, transactor: transactor, inner: judge}
	rejudgement, err := customsapp.NewRejudgeActionAdmissionHandler(judgements, admission)
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs action admission rejudgement: %w", err)
	}
	closures, err := ccpostgres.NewActionAdmissionClosures(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs action admission closures: %w", err)
	}
	closure, err := customsapp.NewCloseActionAdmissionHandler(closures, systemClock{})
	if err != nil {
		return none, fmt.Errorf("parcel-api: customs action admission closure: %w", err)
	}
	return customsAdmissionOrchestration{
		nodeZoneRegistration: transactionalNodeCustomsZoneRegistration{
			transactor: transactor,
			inner: customsapp.NewRegisterNodeCustomsZoneHandler(
				customsapp.RegisterNodeCustomsZoneDeps{Registry: zoneRegistry, View: zoneView}),
		},
		actionAdmission: admission,
		rejudgement:     rejudgement,
		closure: customsDecisionTransaction[customsapp.CloseActionAdmissionCommand, customsapp.CloseActionAdmissionResult]{
			transactor: transactor,
			handle:     closure.Handle,
			rollBack: func(result customsapp.CloseActionAdmissionResult) bool {
				return result.Outcome() == customsapp.CloseActionAdmissionUnreadable
			},
		},
	}, nil
}
