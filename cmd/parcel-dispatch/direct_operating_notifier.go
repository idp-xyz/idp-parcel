package main

import (
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/cmd/internal/directoperating"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
)

// directOperatingNotifier 把面单渠道与网络服务包裹的直接成本经营结果接上派生编排；装配在 cmd/internal/directoperating 一处。
// 没登记采用时它自己不调 Derive。
func directOperatingNotifier(db *bentopg.DB, clock systemClock) (saapplication.DirectOperatingNotifier, error) {
	store, err := outbox.NewStore(db)
	if err != nil {
		return nil, fmt.Errorf("operating handoff outbox: %w", err)
	}
	return directoperating.Build(db, store, clock)
}
