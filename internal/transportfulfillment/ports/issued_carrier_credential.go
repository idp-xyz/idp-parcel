package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// IssuedCarrierCredentialSource 答「外部方给这件载运对象签发过哪些号、各自此刻适用与否」。号由别的上下文的事实形成
// （面单渠道包裹的号随面单逐件结果受理形成，归 parcel-shipment），本上下文只读，据此把它登成外部承运凭证——轨迹的认领
// 与拉取都凭凭证认对象，凭证不在册，那件包裹的轨迹就没有落点。
//
// 适用的与已经不适用的都要交回：号被作废或被替代之后，本上下文那一份凭证要跟着落终态，拉取才会停。没有即交空；依赖读
// 不动作为错误返回。
type IssuedCarrierCredentialSource interface {
	ListIssuedCredentials(
		ctx context.Context,
		tenant domain.TenantID,
		object domain.CarriedObjectReference,
	) ([]IssuedCarrierCredential, error)
}

// IssuedCarrierCredential 是外部方签发的一个号此刻的样子。Assigner 是签发它的那一方，IssuedBy 是形成它的那件来源事实
// 的标识（只用来给凭证版本取一个重放认得出的名字，本上下文不解释它）。Standing 只取`适用中`、`已作废`、`已替代`三格；
// 后两格带落定时刻，`已替代`另带接替它的号——接替者可以与它同字面（来源那一侧沿用原号重签），那时凭证并没有换。
// 按签发先后交回。
type IssuedCarrierCredential struct {
	Credential string
	Assigner   string
	IssuedBy   string
	IssuedAt   time.Time
	Standing   domain.CredentialStanding
	ChangedAt  time.Time
	ReplacedBy string
}
