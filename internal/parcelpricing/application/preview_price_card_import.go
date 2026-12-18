package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// 价卡导入预览（ADR-0101 决定三、四；票 price-card-import/02）：按上传字节算出源文件身份，
// 交模板读口读成三种读法之一，照实交回，不写库。录入口（票 03）复用同一个读口与同一段算法，
// 同一份字节过预览与过录入逐字节同摘要——预览若自己另读一遍，就会长出「预览通过、录入却不同」。

// PreviewPriceCardImportOutcome 是预览的答复。
type PreviewPriceCardImportOutcome uint8

const (
	PreviewPriceCardImportOutcomeInvalid PreviewPriceCardImportOutcome = iota
	// PriceCardImportValidated：没有任何问题，方案已过构造门、内容摘要已算出，即生命周期的「已校验」。
	PriceCardImportValidated
	// PriceCardImportHasProblems：方案身份读得出来，其余某些格有问题；逐格问题随答复交回。
	PriceCardImportHasProblems
	// PriceCardImportNotAccepted：命令立不住（缺租户、文件名不合格），或整份文件不收（带那一条问题）。
	PriceCardImportNotAccepted
	// 下面三格与登记用例同一套结论：模板读得通，但引用的授权过不了入册前那道门。不得答成已校验。
	PriceCardImportDirectionAuthorizationNotPublished
	PriceCardImportDirectionAuthorizationNotInForce
	PriceCardImportDirectionAuthorizationDirectionMismatch
	// PriceCardImportCurrencyNotEnabled 与登记用例同一个结论：模板读得通，但价表的币种本租户此刻没有启用。不得答成已校验。
	PriceCardImportCurrencyNotEnabled
	// PriceCardImportChargeCodeNotCatalogued 与登记用例同一个结论：卡上有计价费用代码不在目录里，是哪几个随答复交回。
	PriceCardImportChargeCodeNotCatalogued
)

func (outcome PreviewPriceCardImportOutcome) String() string {
	switch outcome {
	case PriceCardImportValidated:
		return "VALIDATED"
	case PriceCardImportHasProblems:
		return "HAS_PROBLEMS"
	case PriceCardImportNotAccepted:
		return "NOT_ACCEPTED"
	case PriceCardImportDirectionAuthorizationNotPublished:
		return PriceCardRegistrationDirectionAuthorizationNotPublished.String()
	case PriceCardImportDirectionAuthorizationNotInForce:
		return PriceCardRegistrationDirectionAuthorizationNotInForce.String()
	case PriceCardImportDirectionAuthorizationDirectionMismatch:
		return PriceCardRegistrationDirectionAuthorizationDirectionMismatch.String()
	case PriceCardImportCurrencyNotEnabled:
		return PriceCardRegistrationCurrencyNotEnabled.String()
	case PriceCardImportChargeCodeNotCatalogued:
		return PriceCardRegistrationChargeCodeNotCatalogued.String()
	default:
		return ""
	}
}

// PreviewPriceCardImportCommand 是一次预览：租户取自操作者信封，文件名与字节取自上传。FromForm 为真时 Raw 是页面表单
// 提交的结构化工作簿（JSON），不是电子表格字节，FileName 不用：来源标识由规范化字节算出（ADR-0349）。
type PreviewPriceCardImportCommand struct {
	Tenant   domain.TenantID
	FileName string
	Raw      []byte
	FromForm bool
}

// PriceCardImportPreview 是预览的结果。SourceFile 在命令立得住时才有；Plan 在方案身份读得出来时
// 才有；Content 只在已校验时有。Overlaps 只在已校验、并且装了查找口时去问：与这张卡同时适用的在册版本。
// 没有这样的版本是空切片；查找口没装是 nil。两种空都不改 Outcome——重叠只提示，新版仍要先入册（ADR-0234）。
type PriceCardImportPreview struct {
	Outcome         PreviewPriceCardImportOutcome
	TemplateVersion string
	SourceFile      domain.SourceFileIdentity
	Plan            domain.VersionReference
	Content         *ports.PriceCardTemplateContent
	Problems        []ports.PriceCardTemplateProblem
	Overlaps        []domain.PriceCardOverlap
	// UncataloguedChargeCodes 只在答「代码不在目录」时有：卡上目录里没有的那几个码，升序。
	UncataloguedChargeCodes []string
}

// ErrWorkbookCarrierNotWired：收到页面表单提交的工作簿，而本编排没有装配工作簿读口。是装配错误，不是业务答案。
var ErrWorkbookCarrierNotWired = errors.New("parcel pricing: price card import was handed a form workbook but no workbook reader is wired")

// PriceCardImportOption 给导入的两个编排（预览、录入）装可选件。
type PriceCardImportOption func(*priceCardImportOptions)

type priceCardImportOptions struct {
	workbook       ports.PriceCardWorkbookReader
	overlaps       ports.PriceCardOverlapFinder
	authorizations ports.DirectionAuthorizationReader
	clock          ports.Clock
	basis          ports.PublicationBasisReader
	basisRecords   ports.PublicationBasisRecord
	currencies     ports.EnabledCurrencies
	chargeCodes    ports.ChargeCodeCatalogue
}

// WithWorkbookReader 装上页面表单提交的工作簿读口。预览与录入要装同一个，同一份内容过两口才得同一个来源标识与同一份读法。
func WithWorkbookReader(reader ports.PriceCardWorkbookReader) PriceCardImportOption {
	return func(options *priceCardImportOptions) { options.workbook = reader }
}

// WithPriceCardOverlapFinder 装上在册版本重叠查找。预览、录入、批准、发布共用这一只：生产装配把价卡册装上。
// 没装时答复里的重叠是空的，结果代数仍按原来的那一格交回。
func WithPriceCardOverlapFinder(finder ports.PriceCardOverlapFinder) PriceCardImportOption {
	return func(options *priceCardImportOptions) { options.overlaps = finder }
}

// WithDirectionAuthorizationReader 让预览走与登记同一道授权核对。没装时，一份本来会答已校验的读法改为未决：
// 不能把「授权还没发布」答成检查通过。
func WithDirectionAuthorizationReader(reader ports.DirectionAuthorizationReader, clock ports.Clock) PriceCardImportOption {
	return func(options *priceCardImportOptions) {
		options.authorizations = reader
		options.clock = clock
	}
}

// WithEnabledCurrencies 让预览走与登记同一道启用范围的门：卡的币种租户没启用，预览就不答已校验。没装就不判。
func WithEnabledCurrencies(enabled ports.EnabledCurrencies) PriceCardImportOption {
	return func(options *priceCardImportOptions) { options.currencies = enabled }
}

// WithChargeCodeCatalogue 让预览走与登记同一道代码目录的门：卡上有目录里没有的码，预览就不答已校验，并点名是哪几个。
// 没装就不判。
func WithChargeCodeCatalogue(catalogue ports.ChargeCodeCatalogue) PriceCardImportOption {
	return func(options *priceCardImportOptions) { options.chargeCodes = catalogue }
}

// WithPublicationBasis 装上发布依据门和依据落笔。没装时发布不设这道门，也不记依据。
func WithPublicationBasis(reader ports.PublicationBasisReader, records ports.PublicationBasisRecord) PriceCardImportOption {
	return func(options *priceCardImportOptions) {
		options.basis = reader
		options.basisRecords = records
	}
}

func importOptionsOf(options []PriceCardImportOption) priceCardImportOptions {
	var resolved priceCardImportOptions
	for _, option := range options {
		option(&resolved)
	}
	return resolved
}

// PreviewPriceCardImportHandler 预览不写库。模板读口必装；重叠查找口可选，装上之后已校验的答复多一格在册版本。
type PreviewPriceCardImportHandler struct {
	reader         ports.PriceCardTemplateReader
	workbook       ports.PriceCardWorkbookReader
	overlaps       ports.PriceCardOverlapFinder
	authorizations ports.DirectionAuthorizationReader
	clock          ports.Clock
	currencies     ports.EnabledCurrencies
	chargeCodes    ports.ChargeCodeCatalogue
}

func NewPreviewPriceCardImportHandler(reader ports.PriceCardTemplateReader, options ...PriceCardImportOption) (*PreviewPriceCardImportHandler, error) {
	if reader == nil {
		return nil, errors.New("parcel pricing: price card import preview needs a template reader")
	}
	resolved := importOptionsOf(options)
	return &PreviewPriceCardImportHandler{
		reader: reader, workbook: resolved.workbook, overlaps: resolved.overlaps,
		authorizations: resolved.authorizations, clock: resolved.clock, currencies: resolved.currencies,
		chargeCodes: resolved.chargeCodes,
	}, nil
}

func (handler *PreviewPriceCardImportHandler) Handle(ctx context.Context, command PreviewPriceCardImportCommand) (PriceCardImportPreview, error) {
	var preview PriceCardImportPreview
	if command.FromForm {
		if handler.workbook == nil {
			return PriceCardImportPreview{}, ErrWorkbookCarrierNotWired
		}
		preview = readPriceCardWorkbookImport(handler.workbook, command.Tenant, command.Raw)
	} else {
		preview = readPriceCardImport(handler.reader, command.Tenant, command.FileName, command.Raw)
	}
	if preview.Outcome == PriceCardImportValidated && preview.Content != nil {
		refused, err := assessCitedDirectionAuthorization(ctx, handler.authorizations, handler.clock,
			command.Tenant, preview.Content.DirectionAuthorization, preview.Content.Plan.Direction())
		if err != nil {
			return PriceCardImportPreview{}, fmt.Errorf("preview price card import: %w", err)
		}
		if outcome, refuse := previewOutcomeForDirectionRefusal(refused); refuse {
			preview.Outcome = outcome
			return preview, nil
		}
		notEnabled, err := cardCurrencyNotEnabled(ctx, handler.currencies, command.Tenant, preview.Content.Plan)
		if err != nil {
			return PriceCardImportPreview{}, fmt.Errorf("preview price card import: %w", err)
		}
		if notEnabled {
			preview.Outcome = PriceCardImportCurrencyNotEnabled
			return preview, nil
		}
		missing, err := uncataloguedChargeCodes(ctx, handler.chargeCodes, command.Tenant, preview.Content.Plan.ChargeCodes())
		if err != nil {
			return PriceCardImportPreview{}, fmt.Errorf("preview price card import: %w", err)
		}
		if len(missing) > 0 {
			preview.Outcome, preview.UncataloguedChargeCodes = PriceCardImportChargeCodeNotCatalogued, missing
			return preview, nil
		}
	}
	if err := attachOverlaps(ctx, handler.overlaps, command.Tenant, &preview); err != nil {
		return PriceCardImportPreview{}, fmt.Errorf("preview price card import: %w", err)
	}
	return preview, nil
}

func previewOutcomeForDirectionRefusal(refused RegisterPriceCardOutcome) (PreviewPriceCardImportOutcome, bool) {
	switch refused {
	case PriceCardRegistrationDirectionAuthorizationNotPublished:
		return PriceCardImportDirectionAuthorizationNotPublished, true
	case PriceCardRegistrationDirectionAuthorizationNotInForce:
		return PriceCardImportDirectionAuthorizationNotInForce, true
	case PriceCardRegistrationDirectionAuthorizationDirectionMismatch:
		return PriceCardImportDirectionAuthorizationDirectionMismatch, true
	default:
		return 0, false
	}
}

// readPriceCardImport 是预览与录入共用的那一段：命令立不住（缺租户、文件名不合格）答未受理、不读文件；否则按上传
// 字节算源文件身份，交模板读口读成三种读法之一。
func readPriceCardImport(reader ports.PriceCardTemplateReader, tenant domain.TenantID, fileName string, raw []byte) PriceCardImportPreview {
	if tenant.String() == "" {
		return PriceCardImportPreview{Outcome: PriceCardImportNotAccepted}
	}
	source, err := sourceFileOf(fileName, raw)
	if err != nil {
		return PriceCardImportPreview{Outcome: PriceCardImportNotAccepted}
	}
	return previewOf(source, reader.ReadPriceCardTemplate(raw))
}

// readPriceCardWorkbookImport 是页面表单提交的那一条路：先把工作簿 JSON 规范化，来源标识取规范化字节的散列（名称 form:<散列前
// 12 位>），再读规范化字节。读法交给与读文件同一个 previewOf，三种形状与问题坐标因此一模一样；形状都没过的整份不收，
// 没有规范化字节也就没有来源标识。
func readPriceCardWorkbookImport(reader ports.PriceCardWorkbookReader, tenant domain.TenantID, raw []byte) PriceCardImportPreview {
	if tenant.String() == "" {
		return PriceCardImportPreview{Outcome: PriceCardImportNotAccepted}
	}
	canonical, err := reader.CanonicalizePriceCardWorkbook(raw)
	if err != nil {
		// 整份不收，没有规范化字节也就没有来源标识；话与回显的版本取自与读口自己的读法同一处折法。
		rejected := ports.WorkbookRejectionReading(err)
		return PriceCardImportPreview{Outcome: PriceCardImportNotAccepted, TemplateVersion: rejected.TemplateVersion, Problems: rejected.Problems}
	}
	digest := sha256.Sum256(canonical)
	source, err := domain.NewFormSourceFileIdentity(hex.EncodeToString(digest[:]))
	if err != nil {
		return PriceCardImportPreview{Outcome: PriceCardImportNotAccepted}
	}
	return previewOf(source, reader.ReadPriceCardWorkbook(canonical))
}

// previewOf 把读口交出的读法折成预览的答复，读文件与读表单工作簿共用。
func previewOf(source domain.SourceFileIdentity, reading ports.PriceCardTemplateReading) PriceCardImportPreview {
	preview := PriceCardImportPreview{
		TemplateVersion: reading.TemplateVersion,
		SourceFile:      source,
		Problems:        reading.Problems,
	}
	switch {
	case !reading.Accepted:
		preview.Outcome = PriceCardImportNotAccepted
	case reading.Content != nil:
		preview.Outcome, preview.Plan, preview.Content = PriceCardImportValidated, reading.Plan, reading.Content
	default:
		preview.Outcome, preview.Plan = PriceCardImportHasProblems, reading.Plan
	}
	return preview
}

// sourceFileOf 按上传字节算源文件身份：SHA-256 由服务端算，不采信调用方声明的哈希。
func sourceFileOf(name string, raw []byte) (domain.SourceFileIdentity, error) {
	digest := sha256.Sum256(raw)
	return domain.NewSourceFileIdentity(name, hex.EncodeToString(digest[:]))
}
