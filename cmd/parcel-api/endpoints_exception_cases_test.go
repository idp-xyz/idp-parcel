package main

import (
	"context"
	"errors"

	visibilityapp "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
)

func init() {
	registerUnwired(exceptionCasesWiring{manager: unwiredExceptionCases{}, episodes: unwiredSignalEpisodeEnd{}})
}

// unwiredSignalEpisodeEnd 是不接库的结束发作期编排：路由与准入的测试只看请求到没到它，不看它答了什么。
type unwiredSignalEpisodeEnd struct{}

func (unwiredSignalEpisodeEnd) Handle(context.Context, visibilityapp.EndSignalEpisodeCommand) (visibilityapp.EndSignalEpisodeResult, error) {
	return visibilityapp.EndSignalEpisodeResult{}, errors.New("unwired")
}
