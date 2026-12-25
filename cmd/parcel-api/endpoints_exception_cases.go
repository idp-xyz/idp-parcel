package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	visibilityhttp "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/http"
)

type exceptionCasesWiring struct {
	manager  visibilityhttp.CaseManager
	episodes visibilityhttp.SignalEpisodeEnder
	signals  visibilityhttp.OperatorSignalRecorder
	placer   visibilityhttp.SignalPlacer
}

func init() {
	registerEndpoints(endpointFeature[exceptionCasesWiring]{
		lines: map[string]endpointLine{
			"/exception-case-take-ups": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionExceptionCaseTakeUp)},
			"/exception-case-closures": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionExceptionCaseClosure)},
			"/exception-case-merges":   {method: http.MethodPost, face: decisionFace(accessidentity.DecisionExceptionCaseMerge)},
			"/exception-case-establishments": {
				method: http.MethodPost, face: decisionFace(accessidentity.DecisionExceptionCaseTakeUp),
			},
			"/exception-signal-attachments": {
				method: http.MethodPost, face: decisionFace(accessidentity.DecisionExceptionCaseMerge),
			},
			"/exception-signal-episode-ends": {
				method: http.MethodPost, face: decisionFace(accessidentity.DecisionSignalEpisodeEnd),
			},
			"/exception-signal-manual-entries": {
				method: http.MethodPost, face: decisionFace(accessidentity.DecisionExceptionSignalRecord),
			},
		},
		build: func(sources endpointSources) (exceptionCasesWiring, error) {
			faces, err := buildExceptionCaseFaces(sources.db)
			if err != nil {
				return exceptionCasesWiring{}, err
			}
			episodes, err := buildSignalEpisodeEndFace(sources.db)
			if err != nil {
				return exceptionCasesWiring{}, err
			}
			signals, err := buildOperatorSignalRecorder(sources.db, sources.documentNumbers)
			if err != nil {
				return exceptionCasesWiring{}, err
			}
			placer, err := buildSignalPlacementFaces(sources.db, sources.documentNumbers)
			return exceptionCasesWiring{manager: faces, episodes: episodes, signals: signals, placer: placer}, err
		},
		mount: func(channels endpointChannels, wiring exceptionCasesWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				// 异常案件的接单、关闭与归并三口（UC-VE-005）：异常运营人员作出的生产决定，挂「运营决定」能力面，各按自己那一种
				// 认证。写开关换不了它们。
				{Pattern: "/exception-case-take-ups", Handler: visibilityhttp.NewTakeUpExceptionCaseEndpoint(channels.operatorDecisions.visibility, wiring.manager)},
				{Pattern: "/exception-case-closures", Handler: visibilityhttp.NewCloseExceptionCaseEndpoint(channels.operatorDecisions.visibility, wiring.manager)},
				{Pattern: "/exception-case-merges", Handler: visibilityhttp.NewMergeExceptionCaseEndpoint(channels.operatorDecisions.visibility, wiring.manager)},
				// 人给一条信号定去处：立案，或并进一件仍在处置的案件。
				{Pattern: "/exception-case-establishments", Handler: visibilityhttp.NewEstablishExceptionCaseEndpoint(channels.operatorDecisions.visibility, wiring.placer)},
				{Pattern: "/exception-signal-attachments", Handler: visibilityhttp.NewAttachSignalToCaseEndpoint(channels.operatorDecisions.visibility, wiring.placer)},
				// 结束信号发作期（UC-VE-005 的信号半边）：同是异常运营人员作出的生产决定，按它自己那一种认证。
				{Pattern: "/exception-signal-episode-ends", Handler: visibilityhttp.NewEndSignalEpisodeEndpoint(channels.operatorDecisions.visibility, wiring.episodes)},
				// 手工登记异常：派送失败、海关扣货、客户投诉这类今天没有来源自动形成信号的事，操作员照原件登进来，走同一个分诊。
				{Pattern: "/exception-signal-manual-entries", Handler: visibilityhttp.NewRecordOperatorSignalEndpoint(channels.operatorDecisions.visibility, wiring.signals)},
			}
		},
	})
}
