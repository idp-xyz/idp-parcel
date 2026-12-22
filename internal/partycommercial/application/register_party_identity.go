package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/refdata"
)

// PartyRegistryOutcome 是身份/关系登记用例的结果代数：`已登记`、`已停用`与`已结束`是本次落库；
// `重复`按同键同内容重放返回原结果；`内容冲突`要操作者对着册面修正、绝不覆盖
// （ADR-0031）；`未受理`是输入被领域门或引用检查拒绝（含修订错位与悬空参与方），
// 一个字节没写；`未找到`只出现在停用与关系结束——要停用的身份、要结束的关系从未登记。
//
// `已结束`是关系的撤销、到期或替代落了一笔终止修订（PartyRelationshipEndingHandler）。不借`已停用`：
// 关系的终止走撤销/到期/替代三格，不叫停用；也不借`已登记`：登记方要分得清这一笔是立起还是结束了一段关系。
type PartyRegistryOutcome uint8

const (
	PartyRegistryOutcomeInvalid PartyRegistryOutcome = iota
	PartyIdentityRegistered
	PartyIdentityDeactivated
	PartyIdentityAlreadyRegistered
	PartyIdentityContentConflict
	PartyIdentityNotAccepted
	PartyIdentityNotFound
	PartyRelationshipEnded
	PartyIdentityValidated
)

func (outcome PartyRegistryOutcome) String() string {
	switch outcome {
	case PartyIdentityValidated:
		return "VALIDATED"
	case PartyIdentityRegistered:
		return "REGISTERED"
	case PartyIdentityDeactivated:
		return "DEACTIVATED"
	case PartyIdentityAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case PartyIdentityContentConflict:
		return "CONTENT_CONFLICT"
	case PartyIdentityNotAccepted:
		return "NOT_ACCEPTED"
	case PartyIdentityNotFound:
		return "NOT_FOUND"
	case PartyRelationshipEnded:
		return "ENDED"
	default:
		return ""
	}
}

// PartyRegistryResult 携带落点与`未受理`的原因。原因随结果交回而不是折进 error：
// 输入被拒不是技术失败，事务保持可用，批内后项照常推进（AT-PC-011 同款纪律）。
type PartyRegistryResult struct {
	outcome PartyRegistryOutcome
	cause   error
}

func (result PartyRegistryResult) Outcome() PartyRegistryOutcome {
	return result.outcome
}

// Cause 只在`未受理`时非空：修订错位、悬空参与方与领域门拒绝的恢复动作不同，
// 原因必须随结果交回，不靠格分辨。
func (result PartyRegistryResult) Cause() error {
	return result.cause
}

func notAccepted(cause error) PartyRegistryResult {
	return PartyRegistryResult{outcome: PartyIdentityNotAccepted, cause: cause}
}

// RegisterBusinessPartyCommand 登记业务参与方身份的一笔修订。
//
// 识别信息（ADR-0367）各格可缺：国家与号同缺同有，缺一格是漏填；更正依据只随改了或去掉已登的号的修订出现；外部编码
// 零到多项。一笔修订是整份内容——更正名称时照带原有的号与编码，不带即是去掉。
type RegisterBusinessPartyCommand struct {
	// 只由专用的预检入口设置。复用取号前后的所有身份校验，预检不分配编码、不写登记册。
	PreviewNew              bool
	Party                   domain.BusinessParty
	Revision                int
	Basis                   domain.IdentityBasisReference
	EffectiveFrom           time.Time
	RegistrationCountry     *domain.RegistrationCountryCode
	LifetimeNumbers         []domain.LifetimeRegistrationNumber
	IdentityCorrectionBasis *domain.IdentityBasisReference
	ExternalReferences      []domain.ExternalReference
	// Registrant 是登记这一笔的操作者（domain.registrantMark）；受控命令没有操作者，留零值。
	Registrant domain.OperatorSubjectReference
}

// RegisterLegalEntityCommand 登记责任法人身份的一笔修订。Party 是引用：法人必须钉在
// 已登记且届时已生效的参与方身份上，参与方内容（名称）在参与方册上，不随法人重复登记。
//
// 身份层三格（ADR-0145 决定一、二）各自可缺，缺与不缺由用例判：新登记与新修订缺国家或缺号即
// `未受理`；重放本格落地之前的历史修订时三格都缺，照册面原样比对。
type RegisterLegalEntityCommand struct {
	Tenant                  domain.TenantID
	Entity                  domain.LegalEntityReference
	Party                   domain.PartyID
	Revision                int
	Basis                   domain.IdentityBasisReference
	EffectiveFrom           time.Time
	RegistrationCountry     *domain.RegistrationCountryCode
	LifetimeNumbers         []domain.LifetimeRegistrationNumber
	IdentityCorrectionBasis *domain.IdentityBasisReference
	// Registrant 是登记这一笔的操作者（domain.registrantMark）；受控命令没有操作者，留零值。
	Registrant domain.OperatorSubjectReference
}

// RegisterCustomerAccountCommand 登记货主客户账户的一笔修订，判据同法人登记。
type RegisterCustomerAccountCommand struct {
	Tenant        domain.TenantID
	Account       domain.CustomerAccountID
	CustomerParty domain.PartyID
	Revision      int
	Basis         domain.IdentityBasisReference
	EffectiveFrom time.Time
	// Registrant 是登记这一笔的操作者（domain.registrantMark）；受控命令没有操作者，留零值。
	Registrant domain.OperatorSubjectReference
}

// RelationshipApproval 是关系登记随带的批准事实。登记一段从纸面搬进来的已批准关系
// 时随登记一并给出；缺席则登记为候选关系，批准另行形成新修订。
type RelationshipApproval struct {
	Reference  domain.ApprovalReference
	ApprovedAt time.Time
}

// RegisterPartyRelationshipCommand 登记一段参与方关系的一笔修订。正文沿
// domain.PartyRelationshipSpec，不在应用层抄第二份字段清单。
type RegisterPartyRelationshipCommand struct {
	Tenant   domain.TenantID
	ID       domain.RelationshipID
	Revision int
	Spec     domain.PartyRelationshipSpec
	Approval *RelationshipApproval
	// Registrant 是登记这一笔的操作者（domain.registrantMark）；受控命令没有操作者，留零值。
	Registrant domain.OperatorSubjectReference
}

// PartyIdentityKind 点名停用命令指向哪本身份册。封闭三值：关系不在内——关系的
// 终止走撤销/到期/替代三格（PartyRelationshipEndingHandler），不叫停用。
type PartyIdentityKind uint8

const (
	PartyIdentityKindInvalid PartyIdentityKind = iota
	BusinessPartyIdentity
	LegalEntityIdentity
	CustomerAccountIdentity
)

func (kind PartyIdentityKind) String() string {
	switch kind {
	case BusinessPartyIdentity:
		return "BUSINESS_PARTY"
	case LegalEntityIdentity:
		return "LEGAL_ENTITY"
	case CustomerAccountIdentity:
		return "CUSTOMER_ACCOUNT"
	default:
		return ""
	}
}

// DeactivatePartyIdentityCommand 停用一个身份。Revision 是停用落点的修订号
// （= 册上最新修订 + 1）：操作者声明自己看到的册面，错位说明册面已被并发推进或
// 意图已陈旧，拒绝而不是替操作者猜。
type DeactivatePartyIdentityCommand struct {
	Tenant   domain.TenantID
	Kind     PartyIdentityKind
	ID       string
	Revision int
	Basis    domain.IdentityBasisReference
	At       time.Time
	// Registrant 是登记这一笔的操作者（domain.registrantMark）；受控命令没有操作者，留零值。
	Registrant domain.OperatorSubjectReference
}

// RegisterPartyIdentityHandler 是参与方身份与关系登记的写侧编排：领域门 → 引用与
// 修订连续性检查 → 登记册落库。调用方逐命令各起事务（批不是聚合，AT-PC-011）。
type RegisterPartyIdentityHandler struct {
	registry    ports.PartyIdentityRegistry
	numberTypes ports.RegistrationNumberTypeLookup
	enabled     EnabledReferences
}

// NewRegisterPartyIdentityHandler 的 numberTypes 只有带注册号的新登记与新修订用得上（按注册号类型目录判号）：责任法人
// 每一笔都带，往来单位带了号才用。既不登法人、也不登带号往来单位的调用方可以给 nil；给了 nil 又去登这两样，用例答技术
// 失败而不是替它放行。
func NewRegisterPartyIdentityHandler(
	registry ports.PartyIdentityRegistry,
	numberTypes ports.RegistrationNumberTypeLookup,
) *RegisterPartyIdentityHandler {
	return &RegisterPartyIdentityHandler{registry: registry, numberTypes: numberTypes}
}

// WithEnabledReferences 给这只编排装上启用范围的门（见 EnabledReferences）。生产装配与受控登记口都装；不装就不判。
func (handler *RegisterPartyIdentityHandler) WithEnabledReferences(enabled EnabledReferences) *RegisterPartyIdentityHandler {
	handler.enabled = enabled
	return handler
}

// RegisterBusinessParty 登记业务参与方身份修订。
func (handler *RegisterPartyIdentityHandler) RegisterBusinessParty(
	ctx context.Context,
	command RegisterBusinessPartyCommand,
) (PartyRegistryResult, error) {
	lifecycle, err := domain.NewIdentityLifecycle(command.EffectiveFrom)
	if err != nil {
		return notAccepted(err), nil
	}
	registration, err := domain.NewBusinessPartyRegistration(
		command.Party, command.Revision, command.Basis, lifecycle,
	)
	if err != nil {
		return notAccepted(err), nil
	}
	identity, hasIdentity, err := identityLayerFrom(command.RegistrationCountry, command.LifetimeNumbers)
	if err != nil {
		return notAccepted(err), nil
	}
	var identityPointer *domain.LegalEntityIdentityLayer
	if hasIdentity {
		identityPointer = &identity
	}
	registration, err = registration.WithIdentification(identityPointer, command.IdentityCorrectionBasis, command.ExternalReferences)
	if err != nil {
		return notAccepted(businessPartyIdentificationRefusal(err)), nil
	}

	latest, found, err := handler.registry.LoadLatestBusinessParty(
		ctx, command.Party.Tenant(), command.Party.ID(),
	)
	if err != nil {
		return PartyRegistryResult{}, fmt.Errorf("register business party: %w", err)
	}
	if command.PreviewNew && found {
		return PartyRegistryResult{outcome: PartyIdentityContentConflict}, nil
	}
	var latestRevision int
	var deactivated bool
	if found {
		latestRevision = latest.Revision()
		_, _, deactivated = latest.Lifecycle().Deactivation()
	}
	if result, rejected := checkRevisionSlot(command.Revision, found, latestRevision, deactivated); rejected {
		return result, nil
	}

	// 识别信息的门只拦将要落册的新登记与新修订，判据同法人身份层：修订号落在已有修订上的是重放或冲突，照册面原样
	// 比对——目录与别家的登记都可能已经变了，拿今天的门去拦一次重放只会把「已登记」答错。
	if !found || command.Revision > latestRevision {
		refusal, err := handler.checkBusinessPartyIdentification(ctx, registration, latest, found)
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("register business party: %w", err)
		}
		if refusal != "" {
			return notAccepted(errors.New(refusal)), nil
		}
	}

	if command.PreviewNew {
		return PartyRegistryResult{outcome: PartyIdentityValidated}, nil
	}
	outcome, err := handler.registry.SaveBusinessParty(ctx, registration.RegisteredBy(command.Registrant))
	if err != nil {
		return PartyRegistryResult{}, fmt.Errorf("register business party: %w", err)
	}
	return registrationResult(outcome), nil
}

// RegisterLegalEntity 登记责任法人身份修订。参与方引用必须已登记且在法人生效时点
// 已生效——法人钉在悬空或未生效的参与方上，册面会在名称栏说不出话。
func (handler *RegisterPartyIdentityHandler) RegisterLegalEntity(
	ctx context.Context,
	command RegisterLegalEntityCommand,
) (PartyRegistryResult, error) {
	lifecycle, err := domain.NewIdentityLifecycle(command.EffectiveFrom)
	if err != nil {
		return notAccepted(err), nil
	}

	partyRegistration, found, err := handler.registry.LoadLatestBusinessParty(
		ctx, command.Tenant, command.Party,
	)
	if err != nil {
		return PartyRegistryResult{}, fmt.Errorf("register legal entity: %w", err)
	}
	if !found {
		return notAccepted(fmt.Errorf("参与方 %s 未登记，法人不钉悬空身份", command.Party)), nil
	}
	if status := partyRegistration.Lifecycle().StatusAt(command.EffectiveFrom); status != domain.IdentityEffective {
		return notAccepted(fmt.Errorf(
			"参与方 %s 在法人生效时点状态为 %s，不支持新的法人登记", command.Party, status,
		)), nil
	}

	entity, err := domain.NewResponsibleLegalEntity(
		command.Tenant, command.Entity, partyRegistration.Party(),
	)
	if err != nil {
		return notAccepted(err), nil
	}
	registration, err := domain.NewLegalEntityRegistration(
		entity, command.Revision, command.Basis, lifecycle,
	)
	if err != nil {
		return notAccepted(err), nil
	}

	latest, found, err := handler.registry.LoadLatestLegalEntity(ctx, command.Tenant, command.Entity)
	if err != nil {
		return PartyRegistryResult{}, fmt.Errorf("register legal entity: %w", err)
	}
	var latestRevision int
	var deactivated bool
	if found {
		latestRevision = latest.Revision()
		_, _, deactivated = latest.Lifecycle().Deactivation()
	}
	if result, rejected := checkRevisionSlot(command.Revision, found, latestRevision, deactivated); rejected {
		return result, nil
	}

	// 身份层的三道门只拦将要落册的新登记与新修订；修订号落在已有修订上的是重放或冲突，照册面原样
	// 比对——历史修订没有身份层，目录也可能已经修订过，拿今天的门去拦一次重放只会把「已登记」答错。
	successor := !found || command.Revision > latestRevision
	identity, hasIdentity, err := legalEntityIdentityLayerFrom(command)
	if err != nil {
		return notAccepted(err), nil
	}
	if successor {
		if !hasIdentity {
			return notAccepted(errors.New(
				"新登记与新修订必须带注册国家 / 地区与至少一个终身注册号（ADR-0145 决定一）",
			)), nil
		}
		refusal, err := handler.checkLifetimeNumbers(ctx, command.Tenant, identity, lifecycle.EffectiveFrom(), "法人生效时点")
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("register legal entity: %w", err)
		}
		if refusal != "" {
			return notAccepted(errors.New(refusal)), nil
		}
		// 我方公司的号只登在公司主体上（ADR-0367 决定一）：钉一个自己带着号的往来单位，同一个号就有了两处。先取钉住
		// 这个参与方的锁、再重读它的最新修订——与「给参与方登号」那条路径互斥，并发时不会两边都看不见对方。
		if _, err := handler.registry.FindLegalEntitiesPinning(ctx, command.Tenant, command.Party); err != nil {
			return PartyRegistryResult{}, fmt.Errorf("register legal entity: %w", err)
		}
		lockedParty, _, err := handler.registry.LoadLatestBusinessParty(ctx, command.Tenant, command.Party)
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("register legal entity: %w", err)
		}
		// 参与方资料同一条理由（ADR-0369 决定二）：带着内容的往来单位资料不能随它变成我方公司的资料。
		hasProfile, err := handler.registry.HasBusinessPartyProfile(ctx, command.Tenant, command.Party)
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("register legal entity: %w", err)
		}
		if hasProfile {
			return notAccepted(fmt.Errorf(
				"往来单位 %s 登着参与方资料：我方公司的资料只登在公司主体的法人资料上；先给这家往来单位登一版空资料把它撤下，再登公司主体",
				command.Party,
			)), nil
		}
		if _, partyHasNumbers := lockedParty.IdentityLayer(); partyHasNumbers {
			return notAccepted(fmt.Errorf(
				"往来单位 %s 自己登着注册号：我方公司的号只登在公司主体上；先带身份更正依据更正这家往来单位、去掉它的号，再登公司主体",
				command.Party,
			)), nil
		}
		holders, err := handler.registry.FindRegistrationNumberHolders(ctx, command.Tenant, identity)
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("register legal entity: %w", err)
		}
		if refusal := registrationNumberHolderRefusal(holders, func(holder ports.RegistrationNumberHolder) bool {
			return holder.Kind == ports.IdentificationHeldByLegalEntity && holder.ID == command.Entity.String()
		}); refusal != "" {
			return notAccepted(errors.New(refusal)), nil
		}
	}
	if hasIdentity {
		registration, err = registration.WithIdentityLayer(identity, command.IdentityCorrectionBasis)
		if err != nil {
			return notAccepted(identityCorrectionRefusal(err)), nil
		}
	} else if command.IdentityCorrectionBasis != nil {
		return notAccepted(errors.New("身份更正依据只随身份层出现：本修订没带注册国家 / 地区与终身注册号")), nil
	}
	if successor && found {
		if err := domain.CheckLegalEntityIdentitySuccession(latest, registration); err != nil {
			return notAccepted(identityCorrectionRefusal(err)), nil
		}
	}

	outcome, err := handler.registry.SaveLegalEntity(ctx, registration.RegisteredBy(command.Registrant))
	if err != nil {
		return PartyRegistryResult{}, fmt.Errorf("register legal entity: %w", err)
	}
	return registrationResult(outcome), nil
}

// legalEntityIdentityLayerFrom 把法人命令上的身份层两格合成一个身份层，判据在 identityLayerFrom。
func legalEntityIdentityLayerFrom(command RegisterLegalEntityCommand) (domain.LegalEntityIdentityLayer, bool, error) {
	return identityLayerFrom(command.RegistrationCountry, command.LifetimeNumbers)
}

// identityLayerFrom 把命令上的注册国家与终身注册号合成一个身份层，法人与往来单位共用。两格都缺即没有身份层（法人
// 重放历史修订、往来单位没登号的形状）；缺一格是登记方漏填，按`未受理`交回并说清缺的是哪一格。
func identityLayerFrom(
	country *domain.RegistrationCountryCode,
	numbers []domain.LifetimeRegistrationNumber,
) (domain.LegalEntityIdentityLayer, bool, error) {
	if country == nil && len(numbers) == 0 {
		return domain.LegalEntityIdentityLayer{}, false, nil
	}
	if country == nil {
		return domain.LegalEntityIdentityLayer{}, false, errors.New(
			"缺注册国家 / 地区：终身注册号要按注册国家 / 地区的注册号类型目录判",
		)
	}
	if len(numbers) == 0 {
		return domain.LegalEntityIdentityLayer{}, false, fmt.Errorf(
			"缺终身注册号：注册国家 / 地区 %s 下至少要登一个终身注册号", country,
		)
	}
	layer, err := domain.NewLegalEntityIdentityLayer(*country, numbers)
	if err != nil {
		return domain.LegalEntityIdentityLayer{}, false, fmt.Errorf("身份层不成立（一类终身注册号只收一个）：%w", err)
	}
	return layer, true, nil
}

// checkLifetimeNumbers 按注册号类型目录逐个判身份层上的号（ADR-0145 决定一，往来单位同一道门见 ADR-0367 决定一），判的
// 时点是这个身份的生效时点（when 是拒绝理由里对它的称呼）：身份在那一刻生效，号的类型那一刻就得在用；目录条目的生效时点
// 由实施方按该类号实际启用的时间登记。
// 非空的第一个返回值是给登记方看的拒绝理由；error 只留给读目录的技术失败——一次该重试的故障不能答成「未登记」。
func (handler *RegisterPartyIdentityHandler) checkLifetimeNumbers(
	ctx context.Context,
	tenant domain.TenantID,
	identity domain.LegalEntityIdentityLayer,
	at time.Time,
	when string,
) (string, error) {
	if handler.numberTypes == nil {
		return "", errors.New("注册号类型目录未装配，判不了终身注册号")
	}
	country := identity.Country()
	// 新登记入口只收产品内置国家 / 地区目录里的码（ADR-0345 决定五）。门只在这里——这一函数只被将要落册的新登记与
	// 新修订走到，重放与读回不经它，所以册上已有的目录外码照样读得回。
	if err := refdata.CheckCountry(country.String()); err != nil {
		return fmt.Sprintf(
			"注册国家 / 地区 %s 不在产品内置的国家 / 地区目录里（ISO 3166-1）：换成目录里的码；"+
				"已在册的要先带身份更正依据，把注册国家 / 地区更正成目录内的码", country), nil
	}
	// 目录里有还不够，本公司此刻得启用着它（见 EnabledReferences）。同样只拦将要落册的新登记与新修订。
	if refusal, err := enabledCountryRefusal(ctx, handler.enabled, tenant, "注册国家 / 地区", country.String()); err != nil || refusal != "" {
		return refusal, err
	}
	catalogue, err := handler.numberTypes.LoadRegistrationNumberTypeCatalogue(ctx, tenant, country)
	if err != nil {
		return "", err
	}
	for _, number := range identity.Numbers() {
		check, err := catalogue.Check(number.TypeCode(), domain.RegistrationNumberIdentityLayer, number.Number(), at)
		if err != nil {
			return "", err
		}
		refusal, err := registrationNumberRefusal(
			check, country, number.TypeCode(), number.Number(), domain.RegistrationNumberIdentityLayer, when, at,
		)
		if err != nil || refusal != "" {
			return refusal, err
		}
	}
	return "", nil
}

// identityCorrectionRefusal 把身份更正依据的拒绝译成登记方看得懂的续办；别的错误原样交回。首笔登记带更正依据
// （WithIdentityLayer 拒）与后续修订没改身份层却带（接续门拒）是同一个哨兵，续办同一句：去掉更正依据。
func identityCorrectionRefusal(err error) error {
	switch {
	case errors.Is(err, domain.ErrIdentityLayerChangedWithoutCorrection):
		return errors.New(
			"身份层（注册国家 / 地区或终身注册号）不作变更：号真的变了就停用本法人、登记新法人；" +
				"是当初录错了，就带身份更正依据登记更正修订（ADR-0145 决定二）",
		)
	case errors.Is(err, domain.ErrIdentityCorrectionWithoutChange):
		return errors.New(
			"身份更正依据只随改了身份层的修订出现：首笔登记、历史修订第一次补登两格与没改身份层的修订都无可更正，不带更正依据",
		)
	default:
		return err
	}
}

// RegisterCustomerAccount 登记货主客户账户修订。跨租户绑定由 domain.NewCustomerAccount
// 拒绝（ADR-0041），这里不复述那条门。
func (handler *RegisterPartyIdentityHandler) RegisterCustomerAccount(
	ctx context.Context,
	command RegisterCustomerAccountCommand,
) (PartyRegistryResult, error) {
	lifecycle, err := domain.NewIdentityLifecycle(command.EffectiveFrom)
	if err != nil {
		return notAccepted(err), nil
	}

	partyRegistration, found, err := handler.registry.LoadLatestBusinessParty(
		ctx, command.Tenant, command.CustomerParty,
	)
	if err != nil {
		return PartyRegistryResult{}, fmt.Errorf("register customer account: %w", err)
	}
	if !found {
		return notAccepted(fmt.Errorf("客户参与方 %s 未登记，账户不钉悬空身份", command.CustomerParty)), nil
	}
	if status := partyRegistration.Lifecycle().StatusAt(command.EffectiveFrom); status != domain.IdentityEffective {
		return notAccepted(fmt.Errorf(
			"客户参与方 %s 在账户生效时点状态为 %s，不支持新的账户登记", command.CustomerParty, status,
		)), nil
	}

	account, err := domain.NewCustomerAccount(
		command.Tenant, command.Account, partyRegistration.Party(),
	)
	if err != nil {
		return notAccepted(err), nil
	}
	registration, err := domain.NewCustomerAccountRegistration(
		account, command.Revision, command.Basis, lifecycle,
	)
	if err != nil {
		return notAccepted(err), nil
	}

	latest, found, err := handler.registry.LoadLatestCustomerAccount(ctx, command.Tenant, command.Account)
	if err != nil {
		return PartyRegistryResult{}, fmt.Errorf("register customer account: %w", err)
	}
	var latestRevision int
	var deactivated bool
	if found {
		latestRevision = latest.Revision()
		_, _, deactivated = latest.Lifecycle().Deactivation()
	}
	if result, rejected := checkRevisionSlot(command.Revision, found, latestRevision, deactivated); rejected {
		return result, nil
	}

	outcome, err := handler.registry.SaveCustomerAccount(ctx, registration.RegisteredBy(command.Registrant))
	if err != nil {
		return PartyRegistryResult{}, fmt.Errorf("register customer account: %w", err)
	}
	return registrationResult(outcome), nil
}

// RegisterRelationship 登记一段参与方关系修订。双方都必须是已登记且在关系生效起点
// 已生效的参与方身份；带批准事实的登记走真转换（候选→Approve），不直构已生效结构。
func (handler *RegisterPartyIdentityHandler) RegisterRelationship(
	ctx context.Context,
	command RegisterPartyRelationshipCommand,
) (PartyRegistryResult, error) {
	relationship, err := domain.NewCandidateRelationship(command.Spec)
	if err != nil {
		return notAccepted(err), nil
	}
	if command.Approval != nil {
		relationship, err = relationship.Approve(command.Approval.Reference, command.Approval.ApprovedAt)
		if err != nil {
			return notAccepted(err), nil
		}
	}

	startsAt := command.Spec.Effective.StartsAt()
	for _, side := range []struct {
		label string
		party domain.PartyID
	}{
		{label: "持有方", party: command.Spec.Holder},
		{label: "相对方", party: command.Spec.Counterparty},
	} {
		registration, found, err := handler.registry.LoadLatestBusinessParty(ctx, command.Tenant, side.party)
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("register party relationship: %w", err)
		}
		if !found {
			return notAccepted(fmt.Errorf("%s %s 未登记，关系不钉悬空身份", side.label, side.party)), nil
		}
		if status := registration.Lifecycle().StatusAt(startsAt); status != domain.IdentityEffective {
			return notAccepted(fmt.Errorf(
				"%s %s 在关系生效起点状态为 %s，不支持新的关系登记", side.label, side.party, status,
			)), nil
		}
	}
	if scope, ok := relationship.AuthorizedDeliveryScope(); ok {
		refusal, err := handler.checkAuthorizedDeliveryAccount(ctx, command, scope)
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("register party relationship: %w", err)
		}
		if refusal != "" {
			return notAccepted(errors.New(refusal)), nil
		}
	}

	registration, err := domain.NewPartyRelationshipRegistration(
		command.Tenant, command.ID, command.Revision, relationship,
	)
	if err != nil {
		return notAccepted(err), nil
	}

	latest, found, err := handler.registry.LoadLatestRelationship(ctx, command.Tenant, command.ID)
	if err != nil {
		return PartyRegistryResult{}, fmt.Errorf("register party relationship: %w", err)
	}
	var latestRevision int
	if found {
		latestRevision = latest.Revision()
		// 已撤销、已到期或已替代的关系不再收新修订：再登一笔已生效的修订，等于不经任何门把一次撤销悄悄翻回去，
		// 而授权交付判断只读最新修订（票 ps-external-mark-relations/10），撤销就不再是即时、确定的了。要重新合作，
		// 登一段新关系。判据同 checkRevisionSlot 里已停用身份那一格，拒因按关系的说法另写。
		if _, ended := latest.Relationship().EndedAt(); ended && command.Revision > latestRevision {
			return notAccepted(fmt.Errorf(
				"关系 %s 已结束（%s），不再收新修订；要重新建立关系，登记一段新关系",
				command.ID, latest.Relationship().Status(),
			)), nil
		}
		// 新一版修订只能改这段关系允许改的东西（CheckRevisionOf）。同号重放与同号异内容不进这里：那是修订槽的事，
		// 答已登记或内容冲突，不答未受理。
		if command.Revision > latestRevision {
			if err := relationship.CheckRevisionOf(latest.Relationship()); err != nil {
				return notAccepted(err), nil
			}
		}
	}
	if result, rejected := checkRevisionSlot(command.Revision, found, latestRevision, false); rejected {
		return result, nil
	}

	// 旧记录的同版重放由登记册核对摘要。结束历史关系走单独的终止流程，不在这里阻止撤销。
	if command.Revision > latestRevision && command.Spec.Role != domain.AuthorizedDeliveringPartyRole {
		own, err := handler.registry.HasCompanyAt(ctx, command.Tenant, command.Spec.Holder, command.Spec.Counterparty, startsAt)
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("register party relationship: %w", err)
		}
		if !own {
			return notAccepted(errors.New("合作双方中至少一方须为生效的我方公司，请核对合作公司和开始时间")), nil
		}
	}
	outcome, err := handler.registry.SaveRelationship(ctx, registration.RegisteredBy(command.Registrant))
	if err != nil {
		return PartyRegistryResult{}, fmt.Errorf("register party relationship: %w", err)
	}
	return registrationResult(outcome), nil
}

// checkAuthorizedDeliveryAccount 是授权交付方关系自己的引用门：范围里的客户账户要已登记、在关系生效起点已生效，且相对方
// 就是它所属的参与方（PC CONTEXT「参与方关系」）。授权是账户所属参与方给的；相对方写成别人，册上就是一段由无关参与方
// 替别人的账户授出的关系。非空的第一个返回值是给登记方看的拒绝理由，error 只留给读册的技术失败。
func (handler *RegisterPartyIdentityHandler) checkAuthorizedDeliveryAccount(
	ctx context.Context,
	command RegisterPartyRelationshipCommand,
	scope domain.AuthorizedDeliveryScope,
) (string, error) {
	account, found, err := handler.registry.LoadLatestCustomerAccount(ctx, command.Tenant, scope.CustomerAccount())
	if err != nil {
		return "", err
	}
	if !found {
		return fmt.Sprintf("适用范围里的客户账户 %s 未登记，授权交付关系不钉悬空账户", scope.CustomerAccount()), nil
	}
	if status := account.Lifecycle().StatusAt(command.Spec.Effective.StartsAt()); status != domain.IdentityEffective {
		return fmt.Sprintf(
			"客户账户 %s 在关系生效起点状态为 %s，不支持新的授权交付关系登记", scope.CustomerAccount(), status,
		), nil
	}
	if owner := account.Account().CustomerParty(); owner != command.Spec.Counterparty {
		return fmt.Sprintf(
			"客户账户 %s 属参与方 %s，授权交付关系的相对方须是它，收到 %s",
			scope.CustomerAccount(), owner, command.Spec.Counterparty,
		), nil
	}
	return "", nil
}

// Deactivate 停用一个身份：取最新修订，经领域转换生成下一笔修订落库。
func (handler *RegisterPartyIdentityHandler) Deactivate(
	ctx context.Context,
	command DeactivatePartyIdentityCommand,
) (PartyRegistryResult, error) {
	switch command.Kind {
	case BusinessPartyIdentity:
		party, err := domain.NewPartyID(command.ID)
		if err != nil {
			return notAccepted(err), nil
		}
		latest, found, err := handler.registry.LoadLatestBusinessParty(ctx, command.Tenant, party)
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("deactivate business party: %w", err)
		}
		if !found {
			return PartyRegistryResult{outcome: PartyIdentityNotFound}, nil
		}
		if result, done := deactivationReplay(
			command, latest.Revision(), latest.Lifecycle(),
		); done {
			return result, nil
		}
		next, err := latest.Deactivate(command.Basis, command.At)
		if err != nil {
			return notAccepted(err), nil
		}
		if next.Revision() != command.Revision {
			return notAccepted(revisionMismatch(command.Revision, next.Revision())), nil
		}
		outcome, err := handler.registry.SaveBusinessParty(ctx, next.RegisteredBy(command.Registrant))
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("deactivate business party: %w", err)
		}
		return deactivationResult(outcome), nil

	case LegalEntityIdentity:
		entity, err := domain.NewLegalEntityReference(command.ID)
		if err != nil {
			return notAccepted(err), nil
		}
		latest, found, err := handler.registry.LoadLatestLegalEntity(ctx, command.Tenant, entity)
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("deactivate legal entity: %w", err)
		}
		if !found {
			return PartyRegistryResult{outcome: PartyIdentityNotFound}, nil
		}
		if result, done := deactivationReplay(
			command, latest.Revision(), latest.Lifecycle(),
		); done {
			return result, nil
		}
		next, err := latest.Deactivate(command.Basis, command.At)
		if err != nil {
			return notAccepted(err), nil
		}
		if next.Revision() != command.Revision {
			return notAccepted(revisionMismatch(command.Revision, next.Revision())), nil
		}
		outcome, err := handler.registry.SaveLegalEntity(ctx, next.RegisteredBy(command.Registrant))
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("deactivate legal entity: %w", err)
		}
		return deactivationResult(outcome), nil

	case CustomerAccountIdentity:
		account, err := domain.NewCustomerAccountID(command.ID)
		if err != nil {
			return notAccepted(err), nil
		}
		latest, found, err := handler.registry.LoadLatestCustomerAccount(ctx, command.Tenant, account)
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("deactivate customer account: %w", err)
		}
		if !found {
			return PartyRegistryResult{outcome: PartyIdentityNotFound}, nil
		}
		if result, done := deactivationReplay(
			command, latest.Revision(), latest.Lifecycle(),
		); done {
			return result, nil
		}
		next, err := latest.Deactivate(command.Basis, command.At)
		if err != nil {
			return notAccepted(err), nil
		}
		if next.Revision() != command.Revision {
			return notAccepted(revisionMismatch(command.Revision, next.Revision())), nil
		}
		outcome, err := handler.registry.SaveCustomerAccount(ctx, next.RegisteredBy(command.Registrant))
		if err != nil {
			return PartyRegistryResult{}, fmt.Errorf("deactivate customer account: %w", err)
		}
		return deactivationResult(outcome), nil

	default:
		return notAccepted(errors.New("未知身份种类")), nil
	}
}

// checkRevisionSlot 是登记修订连续性门：从未登记的身份只收修订 1；已登记的身份收
// 到已有修订（交给登记册按内容答重放/冲突）或紧邻的下一号；跳号说明操作者看到的
// 册面已陈旧。已停用身份不再收新修订——身份是稳定的，停用不是中场休息；确要重新
// 合作，登记新身份或先立重新启用的机制（那是难逆转取舍，走 ADR）。
func checkRevisionSlot(
	revision int,
	found bool,
	latestRevision int,
	latestDeactivated bool,
) (PartyRegistryResult, bool) {
	if !found {
		if revision != 1 {
			return notAccepted(fmt.Errorf("首笔登记修订必须是 1，收到 %d", revision)), true
		}
		return PartyRegistryResult{}, false
	}
	if revision > latestRevision {
		if latestDeactivated {
			return notAccepted(errors.New("身份已停用，不再收新修订")), true
		}
		if revision != latestRevision+1 {
			return notAccepted(fmt.Errorf(
				"修订必须连续：册上最新为 %d，收到 %d", latestRevision, revision,
			)), true
		}
	}
	return PartyRegistryResult{}, false
}

// deactivationReplay 处理停用命令撞上已停用册面的两格：同修订同内容是重放，同修订
// 异内容是冲突。未停用的册面交回 done=false，走正常转换。
func deactivationReplay(
	command DeactivatePartyIdentityCommand,
	latestRevision int,
	lifecycle domain.IdentityLifecycle,
) (PartyRegistryResult, bool) {
	basis, at, has := lifecycle.Deactivation()
	if !has {
		return PartyRegistryResult{}, false
	}
	if command.Revision == latestRevision && basis == command.Basis && at.Equal(command.At.UTC()) {
		return PartyRegistryResult{outcome: PartyIdentityAlreadyRegistered}, true
	}
	if command.Revision == latestRevision {
		return PartyRegistryResult{outcome: PartyIdentityContentConflict}, true
	}
	return notAccepted(errors.New("身份已停用，停用不重复落笔")), true
}

func revisionMismatch(commanded, actual int) error {
	return fmt.Errorf("停用落点修订错位：命令声明 %d，册面推进到 %d——册面已被并发推进或意图已陈旧", commanded, actual)
}

func registrationResult(outcome ports.PartyRegistrySaveOutcome) PartyRegistryResult {
	switch outcome {
	case ports.PartyRegistrySaved:
		return PartyRegistryResult{outcome: PartyIdentityRegistered}
	case ports.PartyRegistryAlreadyRegistered:
		return PartyRegistryResult{outcome: PartyIdentityAlreadyRegistered}
	case ports.PartyRegistryContentConflict:
		return PartyRegistryResult{outcome: PartyIdentityContentConflict}
	default:
		return PartyRegistryResult{}
	}
}

func deactivationResult(outcome ports.PartyRegistrySaveOutcome) PartyRegistryResult {
	switch outcome {
	case ports.PartyRegistrySaved:
		return PartyRegistryResult{outcome: PartyIdentityDeactivated}
	case ports.PartyRegistryAlreadyRegistered:
		return PartyRegistryResult{outcome: PartyIdentityAlreadyRegistered}
	case ports.PartyRegistryContentConflict:
		return PartyRegistryResult{outcome: PartyIdentityContentConflict}
	default:
		return PartyRegistryResult{}
	}
}
