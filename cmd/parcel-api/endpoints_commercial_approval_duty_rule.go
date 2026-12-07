package main

import (
	"context"
	"errors"
	"net/http"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	pcaccess "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/accessidentity"
	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	commercialapp "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// commercialApprovalDutyRuleWiring 是审批职责规则三行的依赖。两只 administration* 是操作者接入管理面的 Intake，由本特性从
// 生产铸造器自建，不经 endpointChannels；装配测试的占位是未配置那一只。
type commercialApprovalDutyRuleWiring struct {
	administrationWrite commercialhttp.ApprovalDutyRuleRegistrationIntake
	administrationRead  commercialhttp.CommercialCatalogueIntake
	registration        commercialhttp.ApprovalDutyRuleRegistrar
	rule                commercialhttp.ApprovalDutyRuleReader
}

// transactionalApprovalDutyRuleRegistration 是登记口的事务壳：一笔登记一笔事务，插入与撞键读回看同一份快照。
type transactionalApprovalDutyRuleRegistration struct {
	transactor bentoapp.Transactor
	inner      *commercialapp.RegisterApprovalDutyRuleHandler
}

var _ commercialhttp.ApprovalDutyRuleRegistrar = transactionalApprovalDutyRuleRegistration{}

func (registration transactionalApprovalDutyRuleRegistration) Register(
	ctx context.Context,
	command commercialapp.RegisterApprovalDutyRuleCommand,
) (commercialapp.ApprovalDutyRuleRegistrationResult, error) {
	return commercialInTransaction(ctx, registration.transactor,
		func(txCtx context.Context) (commercialapp.ApprovalDutyRuleRegistrationResult, error) {
			return registration.inner.Handle(txCtx, command)
		})
}

func init() {
	registerEndpoints(endpointFeature[commercialApprovalDutyRuleWiring]{
		lines: map[string]endpointLine{
			"/commercial-approval-duty-rule":                {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-approval-duty-rule-administration": {method: http.MethodGet, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/commercial-approval-duty-rule-registrations":  {method: http.MethodPost, face: operatorAccessAdministrationFace(), ownIntake: true},
		},
		build: buildCommercialApprovalDutyRule,
		mount: func(channels endpointChannels, wiring commercialApprovalDutyRuleWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				// 录入与批准的人读它：批准之前要知道本公司的规则是什么、登没登。主数据与运营查阅读，与商业目录各查阅行同一只 Intake。
				{Pattern: "/commercial-approval-duty-rule", Handler: commercialhttp.NewQueryApprovalDutyRuleEndpoint(channels.commercialCatalogue(), wiring.rule)},
				// 管这条规则的人读它与登记它，守口是操作者接入管理：规则约束的是持登记册配置写的人，登记它的不能是同一格授予；
				// 管人的人不一定持查阅读，所以读回在这一面另有一行。
				{Pattern: "/commercial-approval-duty-rule-administration", Handler: commercialhttp.NewQueryApprovalDutyRuleEndpoint(wiring.administrationRead, wiring.rule)},
				{Pattern: "/commercial-approval-duty-rule-registrations", Handler: commercialhttp.NewRegisterApprovalDutyRuleEndpoint(wiring.administrationWrite, wiring.registration)},
			}
		},
	})
}

func buildCommercialApprovalDutyRule(sources endpointSources) (commercialApprovalDutyRuleWiring, error) {
	none := commercialApprovalDutyRuleWiring{}
	if sources.db == nil || sources.operatorMinter == nil {
		return none, errors.New("approval duty rule administration needs a db and an operator minter")
	}
	authenticator, err := pcaccess.NewOperatorAccessAdministrationAuthenticator(sources.operatorMinter)
	if err != nil {
		return none, err
	}
	administration, err := commercialhttp.NewApprovalDutyRuleAdministrationIntake(authenticator)
	if err != nil {
		return none, err
	}
	rules, err := pcpostgres.NewApprovalDutyRules(sources.db)
	if err != nil {
		return none, err
	}
	// 可以要求的等级取自信封译等级的那一份清单：登记面认的等级就是批准门比得到的等级。
	levels := pcaccess.HoldableApproverLevels{}
	register, err := commercialapp.NewRegisterApprovalDutyRuleHandler(rules, levels)
	if err != nil {
		return none, err
	}
	query, err := commercialapp.NewQueryApprovalDutyRuleHandler(rules, levels)
	if err != nil {
		return none, err
	}
	return commercialApprovalDutyRuleWiring{
		administrationWrite: administration,
		administrationRead:  administration,
		registration:        transactionalApprovalDutyRuleRegistration{transactor: sources.db.Transactor(), inner: register},
		rule:                query,
	}, nil
}
