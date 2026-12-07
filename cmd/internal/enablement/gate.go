// Package enablement 是启用范围的门在组合根一侧的共享装配。
//
// 启用范围登记册归参与方与商业；「没启用的国家 / 地区与币种，新登记不许用」这一条却要在几个上下文的登记编排上都问
// （用户 2026-12-03 定）。门只有一个判法、读同一本册，所以各进程都从这里装同一只：parcel-api 的各登记特性、各受控登记口。
// 各上下文再用自己 adapters/partycommercial 下的适配器把它接成自己的端口。
//
// 落在 cmd/internal 而不是写进某一个进程：各写一遍，就是几份会各自漏装、各自换一只钟的装配。
package enablement

import (
	"fmt"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
)

// Gate 在 db 上装启用范围的门。判的是登记那一刻，所以取服务端此刻的钟，不取载荷里的任何时刻。
func Gate(db *bentopg.DB) (*pcapplication.ReferenceEnablementGate, error) {
	registry, err := pcpostgres.NewReferenceEnablements(db)
	if err != nil {
		return nil, fmt.Errorf("reference enablement registry: %w", err)
	}
	return pcapplication.NewReferenceEnablementGate(registry, serverClock{}), nil
}

type serverClock struct{}

func (serverClock) Now() time.Time { return time.Now().UTC() }
