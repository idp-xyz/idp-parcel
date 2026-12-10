package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"

	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// directOperatingRederiveCommand 点名租户，记下一份直接成本毛利的重算请求：parcel-dispatch 按当前判据把它有金额的每一件
// 包裹分批重算一遍，与登了换算、分摊规则或分法之后是同一份请求、同一只推进。派生判据随产品升级改过之后，存量包裹不会再有
// 事实去触发它们，由运维补这一次。不在这一笔里同步重算整户：存量大的户整笔会超时，进度也只有分批推进那一处看得到（经营
// 核算页的重算横幅）。同一户再点一次从头重来，不排第二份；它不登任何租户取值。
func directOperatingRederiveCommand(raw []byte) (dispatchFunc, error) {
	var input struct {
		TenantID string `json:"tenantId"`
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		return nil, fmt.Errorf("读不出输入：%w", err)
	}
	tenant, err := sadomain.NewTenantID(strings.TrimSpace(input.TenantID))
	if err != nil {
		return nil, fmt.Errorf("tenantId：%w", err)
	}
	return func(ctx context.Context, registrar registrar) (string, int, error) {
		if err := registrar.rederive.RequestDirectOperatingRederive(ctx, tenant, systemClock{}.Now()); err != nil {
			// 交回错误让 execute 回滚这一笔，原样重跑。
			return fmt.Sprintf("%s: 未决，整笔回滚：%v", commandDirectOperatingRederive, err), exitUndecided, err
		}
		return fmt.Sprintf("%s: 已记下重算请求，由 parcel-dispatch 分批重算", commandDirectOperatingRederive), exitRegistered, nil
	}, nil
}
