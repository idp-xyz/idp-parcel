package application

import (
	"context"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 启用范围管住新登记（用户 2026-12-03 定）：新登记的租户配置里出现的国家 / 地区与币种，必须是本租户此刻已启用的。
// 没登记过（未配置）与已停用同样不收——先启用才能用，不拿「没说不行」当成「可以」。
//
// 判的是登记那一刻，不是被登记对象的生效时点：启用范围说的是本公司现在经营哪些国家、用哪些币种，它拦的是「现在还能不能
// 再往册上加一笔用到它的配置」。一家 2026 年初生效的公司，今天登记时注册国家今天启用着就收；若按对象的生效时点判，
// 启用范围就得追溯到每个对象的生效时点之前，而它的修订不许回填更早的生效时点（domain.ReferenceEnablementRegistration.FollowsFrom）。
//
// 门只在将要落册的新登记与新修订上：重放、读回与已在册的行不经它，停用一个国家不会让册上已有的公司读不出来。

// EnabledReferences 是各登记编排问「这个国家 / 地区或币种，本租户此刻启用了没有」的口。Refusal 答空串即可用；非空是给登记方
// 看的一句拒绝理由。error 只留给读册的技术失败——一次该重试的故障不能答成「没启用」。
type EnabledReferences interface {
	Refusal(ctx context.Context, tenant domain.TenantID, kind domain.ReferenceKind, code string) (string, error)
}

// ReferenceEnablementGate 按启用范围登记册答 EnabledReferences。
type ReferenceEnablementGate struct {
	registry ports.ReferenceEnablementRegistry
	clock    ports.Clock
}

var _ EnabledReferences = (*ReferenceEnablementGate)(nil)

func NewReferenceEnablementGate(registry ports.ReferenceEnablementRegistry, clock ports.Clock) *ReferenceEnablementGate {
	return &ReferenceEnablementGate{registry: registry, clock: clock}
}

// Refusal 读这个租户这一种类的册面，按此刻导出这个码的状态。册小（以内置目录为界），整本读回再挑，不另立按码的读口。
func (gate *ReferenceEnablementGate) Refusal(ctx context.Context, tenant domain.TenantID, kind domain.ReferenceKind, code string) (string, error) {
	rows, err := gate.registry.ListReferenceEnablements(ctx, tenant, kind)
	if err != nil {
		return "", fmt.Errorf("read reference enablement of %s %s: %w", kind, code, err)
	}
	var history []domain.ReferenceEnablementRegistration
	for _, row := range rows {
		if row.Code().String() == code {
			history = append(history, row)
		}
	}
	standing, found := domain.EnablementStandingAt(history, gate.clock.Now().UTC())
	switch {
	case !found && len(history) > 0:
		// 登过，但每一笔的生效时点都还没到。册不收比前一笔更早的生效时点，所以这里不指「把生效时间改早」那条走不通的路。
		earliest := history[0].EffectiveFrom()
		for _, row := range history[1:] {
			if row.EffectiveFrom().Before(earliest) {
				earliest = row.EffectiveFrom()
			}
		}
		return fmt.Sprintf("%s %s 的启用要到 %s 才生效：到了再登记", kind.Label(), code, earliest.Format(time.RFC3339)), nil
	case !found:
		// 这句话会原样到管理台的表单上，所以只说人要去哪里做什么；受控登记口叫什么写在种子的 README 里，不进这一句。
		return fmt.Sprintf("%s %s 本公司还没有启用：先在「基础数据」里启用它，再登记", kind.Label(), code), nil
	case standing.Status() == domain.ReferenceEnablementDisabled:
		return fmt.Sprintf("%s %s 本公司已停用（%s 起）：要用它，先在「基础数据」里重新启用",
			kind.Label(), code, standing.EffectiveFrom().Format(time.RFC3339)), nil
	}
	return "", nil
}

// enabledRefusal 是各编排调门的一步。门没装（单元测试里只验别的格的编排）就不判；生产装配与受控登记口都装，
// 由装配测试钉住。
func enabledRefusal(ctx context.Context, enabled EnabledReferences, tenant domain.TenantID, kind domain.ReferenceKind, code string) (string, error) {
	if enabled == nil {
		return "", nil
	}
	return enabled.Refusal(ctx, tenant, kind, code)
}

// enabledCountryRefusal 与 enabledCurrencyRefusal 给拒绝理由前面加上是哪一格：一笔资料里有三种地址、几个收款账户，
// 光说「XX 没启用」登记方找不到要改哪里。只有一格国家的登记（注册号类型）不必说是哪一格，field 给空串就不加前缀——
// 加了就是「国家 / 地区：国家 / 地区 CN ……」，同一个词念两遍。
func enabledCountryRefusal(ctx context.Context, enabled EnabledReferences, tenant domain.TenantID, field, country string) (string, error) {
	refusal, err := enabledRefusal(ctx, enabled, tenant, domain.ReferenceKindCountry, country)
	if err != nil || refusal == "" {
		return "", err
	}
	return fieldPrefixed(field, refusal), nil
}

func enabledCurrencyRefusal(ctx context.Context, enabled EnabledReferences, tenant domain.TenantID, field, currency string) (string, error) {
	refusal, err := enabledRefusal(ctx, enabled, tenant, domain.ReferenceKindCurrency, currency)
	if err != nil || refusal == "" {
		return "", err
	}
	return fieldPrefixed(field, refusal), nil
}

func fieldPrefixed(field, refusal string) string {
	if field == "" {
		return refusal
	}
	return field + "：" + refusal
}

// ReferenceNotEnabledError 是启用范围的门拒了一笔发布或一份载体。Error() 就是给登记方看的那一句，不带英文前缀：
// 它会原样到管理台的表单与受控批量口的输出上。要按类型认它用 errors.As。
type ReferenceNotEnabledError struct {
	refusal string
}

func (err *ReferenceNotEnabledError) Error() string { return err.refusal }

// settlementPolicyCurrencyRefusal 答一份结算政策正文的币种本租户此刻启用了没有：启用着交回 nil，没启用交回
// *ReferenceNotEnabledError。结算政策只有这一格币种，理由不带格名前缀（判据同注册号类型那一格国家）。
func settlementPolicyCurrencyRefusal(
	ctx context.Context,
	enabled EnabledReferences,
	tenant domain.TenantID,
	applicability domain.SettlementApplicability,
) (*ReferenceNotEnabledError, error) {
	refusal, err := enabledCurrencyRefusal(ctx, enabled, tenant, "", applicability.Currency().String())
	if err != nil || refusal == "" {
		return nil, err
	}
	return &ReferenceNotEnabledError{refusal: refusal}, nil
}
