package postgres

import (
	"errors"

	"github.com/jackc/pgx/v5/pgconn"

	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// masterCodeRefusal 把编号册触发器的两条拒绝译成端口上的错误，别的错误原样交回。
func masterCodeRefusal(err error) error {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return err
	}
	switch pgErr.ConstraintName {
	case "master_code_auto_only":
		return ports.ErrMasterCodeMustBeAssigned
	case "master_code_reserved":
		return ports.ErrMasterCodeReserved
	default:
		return err
	}
}
