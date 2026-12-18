package main

import (
	"errors"
	"net/http"
	"sort"
	"time"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	identityhttp "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/http"
)

// buildOperatorGrants 装授予自查（ADR-0315）：只认主数据与运营查阅读，不判准入范围，
// 答的只是信封上铸造那一刻生效的授予。
func buildOperatorGrants(minter *accessidentity.OperatorMinter, lookups ...identityhttp.ApprovalLookup) (http.Handler, error) {
	if minter == nil {
		return nil, errors.New("operator grants needs a minter")
	}
	authenticator, err := identityhttp.NewOperatorGrantsAuthenticator(minter)
	if err != nil {
		return nil, err
	}
	var lookup identityhttp.ApprovalLookup
	if len(lookups) != 0 {
		lookup = lookups[0]
	}
	return identityhttp.QueryOperatorGrantsWithRules(authenticator, lookup, operatorEntryGates()...)
}

// buildAdmissionCoverageRead 装准入现状查阅：认证件同作业设备册——主数据与运营查阅读，不判准入范围；读件由
// buildAdmissionCoverage 给。
func buildAdmissionCoverageRead(minter *accessidentity.OperatorMinter, coverage accessidentity.AdmissionCoverage) (http.Handler, error) {
	if minter == nil || coverage == nil {
		return nil, errors.New("admission coverage needs a minter and a coverage")
	}
	authenticator, err := identityhttp.NewOperatorCatalogueAuthenticator(minter)
	if err != nil {
		return nil, err
	}
	return identityhttp.NewQueryAdmissionCoverageEndpoint(authenticator, coverage, time.Now)
}

// operatorEntryGates 从端点登记处取操作者渠道各写口（读口之外的每一行）要的授予，交授予自查口随答复带回。只取操作者渠道那几族：
// 别的族不经操作者授予，管理台摆不摆它们与这份对照无关。按路径排好，答复逐字节稳定。
func operatorEntryGates() []identityhttp.OperatorEntryGate {
	var gates []identityhttp.OperatorEntryGate
	for _, registered := range endpointRegistry {
		for path, line := range registered.lines {
			if line.method == http.MethodGet {
				continue
			}
			face, ok := line.face.operatorCapability()
			if !ok {
				continue
			}
			gates = append(gates, identityhttp.OperatorEntryGate{Path: path, Face: face, Approval: line.face.approval, Decisions: line.face.decisionKinds()})
		}
	}
	sort.Slice(gates, func(i, j int) bool { return gates[i].Path < gates[j].Path })
	return gates
}
