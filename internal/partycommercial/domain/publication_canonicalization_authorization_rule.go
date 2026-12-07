package domain

import (
	"fmt"
	"sort"
	"time"
)

// 本文件是授权规则册接进服务端规范化的那一格（加册不换号，仍是 PCC-1——ADR-0126 Decision 一；票
// admin-write-faces/17）。版本壳之外归本册的正文有两份声明，一版只带其一：0013 的取消授权目录（哪种请求方被允许
// 取消、依据哪条规则），与一条授予（这一版授予哪个法人名下的哪个等级、在哪个范围与区间内做哪个动作）。受控批文把
// 它们写成 declarations.cancellationAuthority 与 declarations.authorityGrant 两键；这里各折成本册的一节，键名镜像批文。
//
// 授予在受控批文那条路上不进摘要（批文自带声明的摘要，对不上账就无从比）。运营操作者面不同：批准的人批的是摘要盖住的
// 那一份，授予不进文档就等于批准者没批过它，所以这条路上授予是正文的一节。两条路落进同一本授予册。

// AuthorizationRuleBody 是授权规则版本的正文输入面：NewCancellationAuthorityContent 收的那几行与可缺的一条授予，
// 只是不带拥有它们的（已生效）版本——预览与录入发生在发布之前，那时没有已生效版本可挂。
type AuthorizationRuleBody struct {
	CancellationAuthority []CancellationAuthorityDeclaration
	// AuthorityGrant 缺席即这一版不带授予。带了就不能再带取消授权目录：授予单独占一版，发布用例同一条规矩。
	AuthorityGrant *AuthorityGrantBody
}

// AuthorityGrantBody 是一条授予的输入面，五格就是 Authorize 逐字匹配的那五格；版本由发布的版本带。
type AuthorityGrantBody struct {
	Action      AuthorizedAction
	LegalEntity LegalEntityReference
	Level       AuthorityLevel
	Scope       CommercialScopeReference
	Effective   EffectiveInterval
}

func (grant AuthorityGrantBody) validate() error {
	if !grant.Action.valid() || !grant.LegalEntity.valid() || !grant.Level.valid() ||
		!grant.Scope.valid() || !grant.Effective.valid() {
		return ErrInvalidAuthorityGrant
	}
	return nil
}

// validate 在折成文档前把正文过一遍与发布时相同的门。带授予的版本：授予五格立得住，且不同时带取消授权目录。
// 不带授予的版本：目录过 declaredCancellationAuthorityByParty（至少一行、每行立得住、同一请求方不两行）。不另造
// 校验——预览要在录入之前就把问题答给操作者，不能等到发布那一刻，而两处判的必须是同一条规则。
func (body AuthorizationRuleBody) validate() error {
	if body.AuthorityGrant != nil {
		if len(body.CancellationAuthority) > 0 {
			return fmt.Errorf("%w: 授予与取消授权目录不能在同一版，授予单独占一版", ErrInvalidAuthorityGrant)
		}
		return body.AuthorityGrant.validate()
	}
	_, err := declaredCancellationAuthorityByParty(body.CancellationAuthority)
	return err
}

// AuthorizedActionNamed 按 String() 的原词反查授权动作：规范化文档与运营操作者面载荷里的 action 都是那一个词。
// 集合外（含空串）答 false。
func AuthorizedActionNamed(name string) (AuthorizedAction, bool) {
	return closedCodeNamed(AuthorizedAction.valid, AuthorizedAction.String, name)
}

// DeclaredCancellationPartyNamed 按 String() 的原词反查请求方：规范化文档与运营操作者面载荷里的 party 都是
// 那一个词，名单只在 String() 一处，这里只是反查。集合外（含空串）答 false。
func DeclaredCancellationPartyNamed(name string) (DeclaredCancellationParty, bool) {
	return closedCodeNamed(DeclaredCancellationParty.valid, DeclaredCancellationParty.String, name)
}

// canonicalizeAuthorizationRule 是 CanonicalizePublicationContent 里授权规则那一支。
//
// 两节都可缺：都缺席（目录零行、没有授予）折成两格文档（规范化版本与 kind），与服务产品不带交付条件同一条边界——
// 壳上的指名引用（价格政策）不进摘要。有一节在场则仍过与发布时相同的门，立不住答改正文，不折成一个「算不出」。
func canonicalizeAuthorizationRule(content PublicationContent) (CanonicalPublicationContent, error) {
	document := canonicalPublicationDocument{
		Canonicalization: publicationCanonicalizationVersion,
		Kind:             AuthorizationRuleObject.String(),
	}
	if content.AuthorizationRule != nil &&
		(len(content.AuthorizationRule.CancellationAuthority) > 0 || content.AuthorizationRule.AuthorityGrant != nil) {
		if err := content.AuthorizationRule.validate(); err != nil {
			return CanonicalPublicationContent{}, err
		}
		document.AuthorizationRule = canonicalAuthorizationRuleBodyOf(*content.AuthorizationRule)
	}
	return canonicalDigestOf(document)
}

// canonicalAuthorizationRuleBody 镜像批文 declarations.cancellationAuthority 的形状（行键 party / rule）。目录按
// 请求方（枚举序）排序写出：目录按请求方成表（RuleFor 按请求方取、Declarations() 按请求方序交出），表单里换
// 行序不是换正文，摘要不该跟着变。
//
// 两节各自缺席即不写出：只带目录的文档与加授予一节之前逐字节相同（那时这一节在场必有行），摘要不变。
type canonicalAuthorizationRuleBody struct {
	CancellationAuthority []canonicalCancellationRule `json:"cancellationAuthority,omitempty"`
	AuthorityGrant        *canonicalAuthorityGrant    `json:"authorityGrant,omitempty"`
}

// canonicalAuthorityGrant 镜像批文 declarations.authorityGrant 的键名。
type canonicalAuthorityGrant struct {
	Action            string `json:"action"`
	LegalEntity       string `json:"legalEntity"`
	Level             string `json:"level"`
	Scope             string `json:"scope"`
	EffectiveStartsAt string `json:"effectiveStartsAt"`
	EffectiveEndsAt   string `json:"effectiveEndsAt,omitempty"`
}

type canonicalCancellationRule struct {
	Party string `json:"party"`
	Rule  string `json:"rule"`
}

func canonicalAuthorizationRuleBodyOf(body AuthorizationRuleBody) *canonicalAuthorizationRuleBody {
	rows := make([]CancellationAuthorityDeclaration, len(body.CancellationAuthority))
	copy(rows, body.CancellationAuthority)
	sort.Slice(rows, func(left, right int) bool {
		return rows[left].Party < rows[right].Party
	})
	document := &canonicalAuthorizationRuleBody{}
	for _, row := range rows {
		document.CancellationAuthority = append(document.CancellationAuthority,
			canonicalCancellationRule{Party: row.Party.String(), Rule: row.Rule.String()})
	}
	if body.AuthorityGrant != nil {
		grant := body.AuthorityGrant
		document.AuthorityGrant = &canonicalAuthorityGrant{
			Action:            grant.Action.String(),
			LegalEntity:       grant.LegalEntity.String(),
			Level:             grant.Level.String(),
			Scope:             grant.Scope.String(),
			EffectiveStartsAt: canonicalTime(grant.Effective.StartsAt()),
		}
		if endsAt, bounded := grant.Effective.EndsAt(); bounded {
			document.AuthorityGrant.EffectiveEndsAt = canonicalTime(endsAt)
		}
	}
	return document
}

// body 把文档里的一节折回领域正文。每一行过构造门；零行、同一请求方两行留给 validate——快照是数据，正文
// 立不立得住仍由构造门说。
func (document canonicalAuthorizationRuleBody) body() (AuthorizationRuleBody, error) {
	body := AuthorizationRuleBody{}
	for index, row := range document.CancellationAuthority {
		party, known := DeclaredCancellationPartyNamed(row.Party)
		if !known {
			return AuthorizationRuleBody{}, fmt.Errorf("cancellationAuthority[%d].party: %w: %q",
				index, ErrCancellationAuthorityNotConfigured, row.Party)
		}
		rule, err := NewRuleReference(row.Rule)
		if err != nil {
			return AuthorizationRuleBody{}, fmt.Errorf("cancellationAuthority[%d].rule: %w", index, err)
		}
		body.CancellationAuthority = append(body.CancellationAuthority,
			CancellationAuthorityDeclaration{Party: party, Rule: rule})
	}
	if document.AuthorityGrant != nil {
		grant, err := document.AuthorityGrant.body()
		if err != nil {
			return AuthorizationRuleBody{}, fmt.Errorf("authorityGrant: %w", err)
		}
		body.AuthorityGrant = &grant
	}
	if err := body.validate(); err != nil {
		return AuthorizationRuleBody{}, err
	}
	return body, nil
}

// body 把文档里的授予一节折回领域正文，每一格过构造门。
func (document canonicalAuthorityGrant) body() (AuthorityGrantBody, error) {
	none := AuthorityGrantBody{}
	action, known := AuthorizedActionNamed(document.Action)
	if !known {
		return none, fmt.Errorf("action: %w: %q", ErrInvalidAuthorityGrant, document.Action)
	}
	legalEntity, err := NewLegalEntityReference(document.LegalEntity)
	if err != nil {
		return none, fmt.Errorf("legalEntity: %w", err)
	}
	level, err := NewAuthorityLevel(document.Level)
	if err != nil {
		return none, fmt.Errorf("level: %w", err)
	}
	scope, err := NewCommercialScopeReference(document.Scope)
	if err != nil {
		return none, fmt.Errorf("scope: %w", err)
	}
	startsAt, err := time.Parse(time.RFC3339Nano, document.EffectiveStartsAt)
	if err != nil {
		return none, fmt.Errorf("effectiveStartsAt: %w", err)
	}
	var endsAt time.Time
	if document.EffectiveEndsAt != "" {
		if endsAt, err = time.Parse(time.RFC3339Nano, document.EffectiveEndsAt); err != nil {
			return none, fmt.Errorf("effectiveEndsAt: %w", err)
		}
	}
	effective, err := NewEffectiveInterval(startsAt, endsAt)
	if err != nil {
		return none, err
	}
	return AuthorityGrantBody{Action: action, LegalEntity: legalEntity, Level: level, Scope: scope, Effective: effective}, nil
}
