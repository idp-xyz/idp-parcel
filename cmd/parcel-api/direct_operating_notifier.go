package main

import (
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/cmd/internal/directoperating"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
)

// directOperatingNotifier 把面单渠道与网络服务包裹的直接成本经营结果接上派生编排；装配在 cmd/internal/directoperating 一处。
func directOperatingNotifier(db *bentopg.DB, clock systemClock) (*saapplication.DeriveDirectOperatingResultsHandler, error) {
	store, err := outbox.NewStore(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: operating handoff outbox: %w", err)
	}
	handler, err := directoperating.Build(db, store, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: %w", err)
	}
	return handler, nil
}
