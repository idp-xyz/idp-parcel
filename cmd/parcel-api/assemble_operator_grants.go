package main

import (
	"errors"
	"net/http"
	"sort"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	identityhttp "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/http"
)

// buildOperatorGrants 装授予自查（ADR-0315）：与操作者绑定同一个铸造器、同一面守口——主数据与运营查阅读，不判准入范围，
// 答的只是信封上铸造那一刻生效的授予。
func buildOperatorGrants(minter *accessidentity.OperatorMinter) (http.Handler, error) {
	if minter == nil {
		return nil, errors.New("operator grants needs a minter")
	}
	authenticator, err := identityhttp.NewOperatorGrantsAuthenticator(minter)
	if err != nil {
		return nil, err
	}
	return identityhttp.NewQueryOperatorGrantsEndpoint(authenticator, operatorEntryGates()...)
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
			gates = append(gates, identityhttp.OperatorEntryGate{Path: path, Face: face, Decisions: line.face.decisionKinds()})
		}
	}
	sort.Slice(gates, func(i, j int) bool { return gates[i].Path < gates[j].Path })
	return gates
}
