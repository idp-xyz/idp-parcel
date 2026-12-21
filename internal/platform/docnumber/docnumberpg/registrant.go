package docnumberpg

import (
	"context"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
)

// SetRegistrant 仅对本笔事务有效。空身份也要设置，避免同一事务内误用上一次登记人的值。
func SetRegistrant(ctx context.Context, tx bentopg.Executor) error {
	_, err := tx.Exec(ctx, `SELECT set_config('parcel.master_registrant',$1,true)`, docnumber.Registrant(ctx))
	return err
}
