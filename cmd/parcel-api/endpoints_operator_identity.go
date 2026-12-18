package main

import (
	"errors"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	identityhttp "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/http"
	aipg "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/postgres"
	pppg "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	pcpg "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/platform/ruleversion"
)

// operatorIdentityWiring 的几只处理器连认证件一起由本特性建：缺席即答未配置（identityhttp 的各 Handler 判 nil）。
type operatorIdentityWiring struct {
	approvalRules, approvalChanges http.Handler
	invitations, acceptances       http.Handler
	workDevices                    http.Handler
	operatorBinding                http.Handler
	operatorGrants                 http.Handler
	// 准入现状：本租户清单上每一对准入要求此刻放没放行。
	admissionCoverage http.Handler
	// 操作者接入管理面各口（ADR-0363 决定二）：本租户操作者册的查阅读与各写面。
	operators                  http.Handler
	operatorRegistrations      http.Handler
	operatorGrantRegistrations http.Handler
	operatorGrantRevocations   http.Handler
	operatorGrantCorrections   http.Handler
	workDeviceRegistrations    http.Handler
	workDeviceDeactivations    http.Handler
	// 操作者姓名：登在操作者接入管理面，读在主数据与运营查阅读面。
	operatorNames    http.Handler
	operatorNameList http.Handler
	// 作业范围显示名：写口同操作者姓名，读口同查阅读。
	workScopeNames    http.Handler
	workScopeNameList http.Handler
}

func init() {
	registerEndpoints(endpointFeature[operatorIdentityWiring]{
		lines: map[string]endpointLine{
			"/work-devices":                     {method: http.MethodGet, face: operationsReadFace(), ownIntake: true},
			"/operator-binding":                 {method: http.MethodGet, face: accessFace{family: faceOperatorBinding}, ownIntake: true},
			"/operator-grants":                  {method: http.MethodGet, face: operationsReadFace(), ownIntake: true},
			"/admission-coverage":               {method: http.MethodGet, face: operationsReadFace(), ownIntake: true},
			"/operator-member-invitations":      {method: http.MethodPost, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/operator-member-acceptances":      {method: http.MethodPost, face: accessFace{family: faceInvitationRecipient}, ownIntake: true},
			"/operator-approval-policies":       {method: http.MethodGet, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/operator-approval-policy-changes": {method: http.MethodPost, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/operators":                        {method: http.MethodGet, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/operator-registrations":           {method: http.MethodPost, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/operator-grant-registrations":     {method: http.MethodPost, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/operator-grant-corrections":       {method: http.MethodPost, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/operator-grant-revocations":       {method: http.MethodPost, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/work-device-registrations":        {method: http.MethodPost, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/work-device-deactivations":        {method: http.MethodPost, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/operator-names":                   {method: http.MethodPost, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/operator-name-list":               {method: http.MethodGet, face: operationsReadFace(), ownIntake: true},
			"/work-scope-names":                 {method: http.MethodPost, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/work-scope-name-list":             {method: http.MethodGet, face: operationsReadFace(), ownIntake: true},
		},
		build: func(sources endpointSources) (operatorIdentityWiring, error) {
			workDevices, err := buildWorkDeviceCatalogue(sources.operatorMinter, sources.deviceRegistry)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			operatorBinding, err := buildOperatorBinding(sources.operatorMinter)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			coverage, err := buildAdmissionCoverage(sources.db, sources.selfAuthority)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			admissionCoverage, err := buildAdmissionCoverageRead(sources.operatorMinter, coverage)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			// 操作者册的登记口与查阅口是同一只 Postgres 适配器（CLI 消费的也是它，ADR-0363 决定二）；在这里从库上建，
			// 不另从 sources 取：sources 上那只 operatorRegistry 只露铸造要的装载口。
			if sources.db == nil {
				return operatorIdentityWiring{}, errors.New("operator access administration needs a db")
			}
			operatorBooks, err := aipg.NewOperatorRegistry(sources.db)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			auth, err := identityhttp.NewOperatorAccessAdministrationAuthenticator(sources.operatorMinter)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			policies := accessidentity.ApprovalPolicies{
				Roster: operatorBooks, Books: map[string]ruleversion.Book{accessidentity.CommercialApproval: pcpg.CommercialRuleVersions(sources.db), accessidentity.PriceCardApproval: pppg.PriceCardRuleVersions(sources.db), accessidentity.ReferenceReview: pppg.ReferenceRuleVersions(sources.db)}}
			invitations, acceptances := identityhttp.MemberEndpoints(auth, sources.operatorVerifier, sources.db.Transactor(), operatorBooks, sources.memberDirectory)
			rules, changes := identityhttp.ApprovalPolicyEndpoints(auth, sources.db.Transactor(), policies)
			operatorGrants, err := buildOperatorGrants(sources.operatorMinter, policies.DedicatedApprovals)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			operators, err := buildOperatorCatalogue(sources.operatorMinter, operatorBooks, sources.operatorIssuer)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			operatorRegistrations, err := buildOperatorRegistration(sources.operatorMinter, sources.db.Transactor(), operatorBooks)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			operatorGrantRegistrations, err := buildOperatorGrantRegistration(sources.operatorMinter, sources.db.Transactor(), operatorBooks)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			operatorGrantRevocations, err := buildOperatorGrantRevocation(sources.operatorMinter, sources.db.Transactor(), operatorBooks, operatorBooks)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			grantCorrections, err := buildOperatorGrantCorrection(sources.operatorMinter, sources.db.Transactor(), operatorBooks)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			deviceBooks, err := aipg.NewDeviceRegistry(sources.db)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			workDeviceRegistrations, err := buildWorkDeviceRegistration(sources.operatorMinter, sources.db.Transactor(), deviceBooks)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			workDeviceDeactivations, err := buildWorkDeviceDeactivation(sources.operatorMinter, sources.db.Transactor(), deviceBooks)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			operatorNames, err := buildOperatorName(sources.operatorMinter, sources.db.Transactor(), operatorBooks)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			operatorNameList, err := buildOperatorNameList(sources.operatorMinter, operatorBooks)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			workScopeNames, err := buildWorkScopeName(sources.operatorMinter, sources.db.Transactor(), operatorBooks)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			workScopeNameList, err := buildWorkScopeNameList(sources.operatorMinter, operatorBooks)
			if err != nil {
				return operatorIdentityWiring{}, err
			}
			return operatorIdentityWiring{
				approvalRules: rules, approvalChanges: changes,
				invitations: invitations, acceptances: acceptances,
				operatorNames: operatorNames, operatorNameList: operatorNameList,
				workScopeNames: workScopeNames, workScopeNameList: workScopeNameList,
				workDevices: workDevices, operatorBinding: operatorBinding, operatorGrants: operatorGrants,
				admissionCoverage: admissionCoverage,
				operators:         operators, operatorRegistrations: operatorRegistrations,
				operatorGrantRegistrations: operatorGrantRegistrations, operatorGrantRevocations: operatorGrantRevocations,
				operatorGrantCorrections: grantCorrections,
				workDeviceRegistrations:  workDeviceRegistrations, workDeviceDeactivations: workDeviceDeactivations,
			}, nil
		},
		mount: func(_ endpointChannels, wiring operatorIdentityWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				// 作业设备册（ADR-0149 决定二、越权风险点 2；票 operator-channel/21）：只查阅已登记的行。
				// 能力面是主数据与运营查阅读，不形成作业事实，所以不挂作业事实那一组 Intake。
				// 路径写成字面量：管理台路径门禁只认端点表上的字符串，不认常量引用。与 WorkDeviceCataloguePath 同一条。
				{Pattern: "/work-devices", Handler: identityhttp.WorkDeviceCatalogueHandler(wiring.workDevices)},
				// 操作者绑定（票 group-legal-entities-uiux/11）：这个会话的操作者在操作者册上绑的那一个租户，管理台顶栏作用域与
				// 集团与法人页头靠它显示当前集团。主数据与运营查阅读守口，认证件同作业设备册。路径写成字面量，理由同上一行。
				{Pattern: "/operator-binding", Handler: identityhttp.OperatorBindingHandler(wiring.operatorBinding)},
				// 授予自查（ADR-0315）：这个会话的操作者此刻持有哪几格能力面授予与哪几种运营决定授予，管理台据此不摆做不了的写入口。
				// 守口与认证件同操作者绑定；路径写成字面量，理由同上。
				{Pattern: "/operator-grants", Handler: identityhttp.OperatorGrantsHandler(wiring.operatorGrants)},
				// 准入现状（试点治理页「现状」）：清单上每一对准入要求此刻是放行、缺区间还是没登对照。守口与认证件同授予自查；
				// 路径写成字面量，理由同上。
				{Pattern: "/admission-coverage", Handler: identityhttp.AdmissionCoverageHandler(wiring.admissionCoverage)},
				// 操作者接入管理面（ADR-0363 决定二）：本租户操作者册的查阅读与三个写面，守口是操作者接入管理这一格，与登记册
				// 配置写分格——能登业务数据的人不因此能给人授权。路径写成字面量，理由同上；与 identityhttp 的各路径常量一一对应。
				{Pattern: "/operator-member-invitations", Handler: identityhttp.OperatorRegistrationsHandler(wiring.invitations)},
				{Pattern: "/operator-member-acceptances", Handler: identityhttp.OperatorRegistrationsHandler(wiring.acceptances)},
				{Pattern: "/operator-approval-policies", Handler: identityhttp.OperatorsHandler(wiring.approvalRules)},
				{Pattern: "/operator-approval-policy-changes", Handler: identityhttp.OperatorGrantCorrectionsHandler(wiring.approvalChanges)},
				{Pattern: "/operators", Handler: identityhttp.OperatorsHandler(wiring.operators)},
				{Pattern: "/operator-registrations", Handler: identityhttp.OperatorRegistrationsHandler(wiring.operatorRegistrations)},
				{Pattern: "/operator-grant-registrations", Handler: identityhttp.OperatorGrantRegistrationsHandler(wiring.operatorGrantRegistrations)},
				{Pattern: "/operator-grant-corrections", Handler: identityhttp.OperatorGrantCorrectionsHandler(wiring.operatorGrantCorrections)},
				{Pattern: "/operator-grant-revocations", Handler: identityhttp.OperatorGrantRevocationsHandler(wiring.operatorGrantRevocations)},
				{Pattern: "/work-device-registrations", Handler: identityhttp.WorkDeviceRegistrationsHandler(wiring.workDeviceRegistrations)},
				{Pattern: "/work-device-deactivations", Handler: identityhttp.WorkDeviceDeactivationsHandler(wiring.workDeviceDeactivations)},
				// 操作者姓名：写口同属操作者接入管理面；读口是主数据与运营查阅读——拣货人、放波次人这些格要示成人名，
				// 看得到这些格的人就得读得到名字。路径写成字面量，理由同上。
				{Pattern: "/operator-names", Handler: identityhttp.OperatorNamesHandler(wiring.operatorNames)},
				{Pattern: "/operator-name-list", Handler: identityhttp.OperatorNameListHandler(wiring.operatorNameList)},
				// 作业范围显示名：场外作业范围没有网点名称，交接这些地方要示成人话。写口同操作者姓名，读口是查阅读。
				{Pattern: "/work-scope-names", Handler: identityhttp.WorkScopeNamesHandler(wiring.workScopeNames)},
				{Pattern: "/work-scope-name-list", Handler: identityhttp.WorkScopeNameListHandler(wiring.workScopeNameList)},
			}
		},
	})
}
