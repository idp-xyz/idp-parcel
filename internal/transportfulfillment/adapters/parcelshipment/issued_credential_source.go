package parcelshipment

import (
	"context"
	"fmt"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	tfinbox "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/inbox"
	tfapplication "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// ChannelParcelNumberLookup 是本适配器向 parcel-shipment 取渠道包裹件号的窄口。真实装配交给 PS 的
// adapters/postgres.ExternalIdentifiers（它兼实现 PS ports.ParcelChannelNumberView）；只声明读的这一个方法，理由同
// DeliveryPlaceReferenceLookup。
type ChannelParcelNumberLookup interface {
	ListChannelParcelNumbers(
		ctx context.Context,
		tenant psdomain.TenantID,
		parcel psdomain.DeclaredParcelID,
	) ([]psports.ChannelParcelNumber, error)
}

// IssuedCredentialSource 实现 tfports.IssuedCarrierCredentialSource：面单渠道包裹的号是 PS 的渠道包裹件号——渠道服务方在
// 面单逐件结果里签发的包裹级标识。逐格翻译，全函数：
//   - 签发方是那条关联的分配方（渠道服务方），来源事实是形成它的面单交易，签发时刻是关联的形成时刻。
//   - 此刻适用 → `适用中`；已作废 → `已作废`；已被替代 → `已替代`并带后继的号。PS 的终态只有这两种，之外的取值上抛
//     ErrUntranslatableAnswer。
//   - 读口 error 原样上抛。
//
// 载运对象引用 → PS 声明包裹身份是同一串字面，约定同 DeliveryPlaceSource。
type IssuedCredentialSource struct {
	numbers ChannelParcelNumberLookup
}

func NewIssuedCredentialSource(numbers ChannelParcelNumberLookup) (*IssuedCredentialSource, error) {
	if numbers == nil {
		return nil, fmt.Errorf("transport fulfillment parcelshipment adapter: channel parcel number lookup is nil")
	}
	return &IssuedCredentialSource{numbers: numbers}, nil
}

var _ tfports.IssuedCarrierCredentialSource = (*IssuedCredentialSource)(nil)

func (source *IssuedCredentialSource) ListIssuedCredentials(
	ctx context.Context,
	tenant tfdomain.TenantID,
	object tfdomain.CarriedObjectReference,
) ([]tfports.IssuedCarrierCredential, error) {
	psTenant, err := psdomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	parcel, err := psdomain.NewDeclaredParcelID(object.String())
	if err != nil {
		return nil, fmt.Errorf("%w: carried object: %v", ErrUntranslatableAnswer, err)
	}
	numbers, err := source.numbers.ListChannelParcelNumbers(ctx, psTenant, parcel)
	if err != nil {
		return nil, err
	}
	issued := make([]tfports.IssuedCarrierCredential, 0, len(numbers))
	for _, number := range numbers {
		entry := tfports.IssuedCarrierCredential{
			Credential: number.Number, Assigner: number.Allocator, IssuedBy: number.Basis, IssuedAt: number.FormedAt,
		}
		switch number.Change {
		case psdomain.ExternalIdentifierChangeKindInvalid:
			entry.Standing = tfdomain.CredentialApplicable
		case psdomain.ExternalIdentifierVoided:
			entry.Standing, entry.ChangedAt = tfdomain.CredentialRevoked, number.ChangedAt
		case psdomain.ExternalIdentifierReplaced:
			entry.Standing, entry.ChangedAt, entry.ReplacedBy = tfdomain.CredentialSuperseded, number.ChangedAt, number.SuccessorNumber
		default:
			return nil, fmt.Errorf("%w: channel parcel number change %d", ErrUntranslatableAnswer, number.Change)
		}
		issued = append(issued, entry)
	}
	return issued, nil
}

// IssuedCredentialAdoption 是本适配器转交的应用编排。真实装配接 AdoptIssuedCarrierCredentialsHandler。
type IssuedCredentialAdoption interface {
	Adopt(
		ctx context.Context,
		command tfapplication.AdoptIssuedCarrierCredentialsCommand,
	) (tfapplication.AdoptIssuedCarrierCredentialsResult, error)
}

// AdoptIssuedCredentialsOnLabelBeat 把 PS 面单交易的一拍（定案、后续动作）译成「对这件包裹把凭证对齐一遍」。信封只是
// 门铃：哪些号、各自适用与否，由编排回头向 PS 问当下的，不读信封上的交易与哪一拍。
type AdoptIssuedCredentialsOnLabelBeat struct {
	adoption IssuedCredentialAdoption
}

func NewAdoptIssuedCredentialsOnLabelBeat(adoption IssuedCredentialAdoption) (*AdoptIssuedCredentialsOnLabelBeat, error) {
	if adoption == nil {
		return nil, fmt.Errorf("transport fulfillment parcelshipment adapter: issued credential adoption is nil")
	}
	return &AdoptIssuedCredentialsOnLabelBeat{adoption: adoption}, nil
}

var _ tfinbox.LabelTransactionBeatHandler = (*AdoptIssuedCredentialsOnLabelBeat)(nil)

func (adapter *AdoptIssuedCredentialsOnLabelBeat) HandleLabelTransactionBeat(ctx context.Context, beat tfinbox.LabelTransactionBeat) error {
	tenant, err := tfdomain.NewTenantID(beat.TenantID)
	if err != nil {
		return fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	_, err = adapter.adoption.Adopt(ctx, tfapplication.AdoptIssuedCarrierCredentialsCommand{TenantID: tenant, Object: beat.Parcel})
	return err
}
