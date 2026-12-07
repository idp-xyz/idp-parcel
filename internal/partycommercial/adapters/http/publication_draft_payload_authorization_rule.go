package commercialhttp

import (
	"fmt"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 本文件是授权规则册在运营操作者面载荷上的那一节（票 admin-write-faces/17）：线格式与逐格翻译。它挂在
// publication_draft_payload.go 的 CommercialPublicationPayload 上一格，解码、身份与逐格问题的规矩都在那一份。

// AuthorizationRuleBodyPayload 镜像受控批文 declarations.cancellationAuthority、declarations.authorityGrant 与规范化
// 文档的键名：本册的正文是取消授权目录一张两列几行的表（请求方 × 规则引用），或一条授予（动作、责任法人、等级、范围、
// 区间）。一版只带其一，两样都带由领域在预览上答`未受理`带成因。载荷里出现别的键由严格解码按未知键拒。
type AuthorizationRuleBodyPayload struct {
	CancellationAuthority []CancellationAuthorityRulePayload `json:"cancellationAuthority,omitempty"`
	AuthorityGrant        *AuthorityGrantPayload             `json:"authorityGrant,omitempty"`
}

// AuthorityGrantPayload 是授予的一节：action 是封闭集的原词（由服务端词表读口供表单下拉），legalEntity、level、scope
// 是引用串，区间两格是 RFC 3339 时刻、止点可缺。
type AuthorityGrantPayload struct {
	Action            string `json:"action"`
	LegalEntity       string `json:"legalEntity"`
	Level             string `json:"level"`
	Scope             string `json:"scope"`
	EffectiveStartsAt string `json:"effectiveStartsAt"`
	EffectiveEndsAt   string `json:"effectiveEndsAt,omitempty"`
}

// CancellationAuthorityRulePayload 是目录的一行：party 是封闭二值的原词（CUSTOMER / OPERATIONS，由服务端词表读口供
// 表单下拉），rule 是引用串。
type CancellationAuthorityRulePayload struct {
	Party string `json:"party"`
	Rule  string `json:"rule"`
}

// body 把目录逐行过领域构造门；每一格的问题落在 authorizationRule.cancellationAuthority[i].<键> 上，收齐后由调用方一次
// 交回。零行、同一请求方两行是跨行的判，留给领域 validate 在预览上答`未受理`带成因——这里只翻格。
func (payload AuthorizationRuleBodyPayload) body(problems *PublicationPayloadProblems) domain.AuthorizationRuleBody {
	body := domain.AuthorizationRuleBody{
		CancellationAuthority: make([]domain.CancellationAuthorityDeclaration, 0, len(payload.CancellationAuthority)),
	}
	for index, row := range payload.CancellationAuthority {
		path := fmt.Sprintf("authorizationRule.cancellationAuthority[%d]", index)
		party, known := domain.DeclaredCancellationPartyNamed(row.Party)
		if !known {
			problems.add(path+".party", notInSet("取消请求方", row.Party, ""))
		}
		body.CancellationAuthority = append(body.CancellationAuthority, domain.CancellationAuthorityDeclaration{
			Party: party,
			Rule:  requireField(problems, path+".rule", domain.NewRuleReference, row.Rule),
		})
	}
	if payload.AuthorityGrant != nil {
		grant := payload.AuthorityGrant.body(problems)
		body.AuthorityGrant = &grant
	}
	return body
}

// body 把授予逐格过领域构造门；每一格的问题落在 authorizationRule.authorityGrant.<键> 上。
func (payload AuthorityGrantPayload) body(problems *PublicationPayloadProblems) domain.AuthorityGrantBody {
	const path = "authorizationRule.authorityGrant"
	action, known := domain.AuthorizedActionNamed(payload.Action)
	if !known {
		problems.add(path+".action", notInSet("授权动作", payload.Action, ""))
	}
	return domain.AuthorityGrantBody{
		Action:      action,
		LegalEntity: requireField(problems, path+".legalEntity", domain.NewLegalEntityReference, payload.LegalEntity),
		Level:       requireField(problems, path+".level", domain.NewAuthorityLevel, payload.Level),
		Scope:       requireField(problems, path+".scope", domain.NewCommercialScopeReference, payload.Scope),
		Effective: intervalField(problems, path+".effectiveStartsAt", path+".effectiveEndsAt",
			payload.EffectiveStartsAt, payload.EffectiveEndsAt),
	}
}
