package main

import (
	"context"
	"errors"

	visibilityapp "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
)

func init() {
	registerUnwired(exceptionCasesWiring{manager: unwiredExceptionCases{}, episodes: unwiredSignalEpisodeEnd{}, signals: unwiredOperatorSignal{}, placer: unwiredSignalPlacer{}})
}

// unwiredSignalEpisodeEnd 是不接库的结束发作期编排：路由与准入的测试只看请求到没到它，不看它答了什么。
type unwiredSignalEpisodeEnd struct{}

func (unwiredSignalEpisodeEnd) Handle(context.Context, visibilityapp.EndSignalEpisodeCommand) (visibilityapp.EndSignalEpisodeResult, error) {
	return visibilityapp.EndSignalEpisodeResult{}, errors.New("unwired")
}

// unwiredSignalPlacer 是不接库的归案编排，理由同上。
type unwiredSignalPlacer struct{}

func (unwiredSignalPlacer) Establish(context.Context, visibilityapp.EstablishCaseCommand) (visibilityapp.PlaceSignalResult, error) {
	return visibilityapp.PlaceSignalResult{}, errors.New("unwired")
}

func (unwiredSignalPlacer) Attach(context.Context, visibilityapp.AttachSignalCommand) (visibilityapp.PlaceSignalResult, error) {
	return visibilityapp.PlaceSignalResult{}, errors.New("unwired")
}

// unwiredOperatorSignal 是不接库的手工登记异常编排，理由同上。
type unwiredOperatorSignal struct{}

func (unwiredOperatorSignal) Handle(context.Context, visibilityapp.RecordOperatorSignalCommand) (visibilityapp.RecordOperatorSignalResult, error) {
	return visibilityapp.RecordOperatorSignalResult{}, errors.New("unwired")
}
