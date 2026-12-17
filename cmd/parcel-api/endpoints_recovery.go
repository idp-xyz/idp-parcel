package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	visibilityhttp "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/http"
)

type recoveryWiring struct {
	desk   visibilityhttp.RecoveryDesk
	reader visibilityhttp.RecoveryReader
}

// 向供应商（或别的责任方）的追偿：立项、期限、提出、记答复、结束，与一项追偿的全貌。结束与办理分开授予：办的人把追不动的一项自己结掉，
// 就没有第二个人看过。
func init() {
	registerEndpoints(endpointFeature[recoveryWiring]{
		lines: map[string]endpointLine{
			"/recovery-openings":  {method: http.MethodPost, face: decisionFace(accessidentity.DecisionRecoveryHandling)},
			"/recovery-deadlines": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionRecoveryHandling)},
			"/recovery-actions":   {method: http.MethodPost, face: decisionFace(accessidentity.DecisionRecoveryHandling)},
			"/recovery-responses": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionRecoveryHandling)},
			"/recovery-closures":  {method: http.MethodPost, face: decisionFace(accessidentity.DecisionRecoveryClosure)},
			"/recovery-matter":    {method: http.MethodGet, face: operationsReadFace(), probe: "/recovery-matter?matter=SYN-PROBE"},
			"/recovery-options":   {method: http.MethodGet, face: operationsReadFace(), probe: "/recovery-options?parcel=SYN-PROBE&kind=SYN-PROBE"},
		},
		build: func(sources endpointSources) (recoveryWiring, error) {
			handler, err := buildRecoveries(sources.db)
			if err != nil {
				return recoveryWiring{}, err
			}
			return recoveryWiring{desk: recoveryDesk{transactor: sources.db.Transactor(), inner: handler}, reader: handler}, nil
		},
		mount: func(channels endpointChannels, wiring recoveryWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				{Pattern: "/recovery-openings", Handler: visibilityhttp.NewOpenRecoveryEndpoint(channels.operatorDecisions.visibility, wiring.desk)},
				{Pattern: "/recovery-deadlines", Handler: visibilityhttp.NewSetRecoveryDeadlineEndpoint(channels.operatorDecisions.visibility, wiring.desk)},
				{Pattern: "/recovery-actions", Handler: visibilityhttp.NewRecordRecoveryActionEndpoint(channels.operatorDecisions.visibility, wiring.desk)},
				{Pattern: "/recovery-responses", Handler: visibilityhttp.NewRecordRecoveryResponseEndpoint(channels.operatorDecisions.visibility, wiring.desk)},
				{Pattern: "/recovery-closures", Handler: visibilityhttp.NewCloseRecoveryEndpoint(channels.operatorDecisions.visibility, wiring.desk)},
				{Pattern: "/recovery-matter", Handler: visibilityhttp.NewQueryRecoveryMatterEndpoint(channels.trackingProjections(), wiring.reader)},
				{Pattern: "/recovery-options", Handler: visibilityhttp.NewQueryRecoveryOptionsEndpoint(channels.trackingProjections(), wiring.reader)},
			}
		},
	})
}
