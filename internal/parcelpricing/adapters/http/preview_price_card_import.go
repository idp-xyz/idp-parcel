package pricinghttp

import (
	"context"
	"fmt"
	"io"
	"mime"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 价卡导入预览口（ADR-0101 决定四；票 price-card-import/02）：上传一份模板文件，答已校验（带内容
// 摘要与方案概要）、带问题（逐格坐标）或未受理，不写库。租户来自操作者信封，与录入口等的是同一样
// 东西：装配点挂操作者渠道的登记册 Intake（OperatorRegistryIntake，与序列预览同一个），隔离读放行
// 装不进它（编译期）。

// PriceCardPreviewIntake 把一次已认证的接入请求翻译成预览命令：上传的文件 + 信封里的租户。
type PriceCardPreviewIntake interface {
	IntakePriceCardPreview(ctx context.Context, request *http.Request) (application.PreviewPriceCardImportCommand, error)
}

// PriceCardImportPreviewer 是本端点转交的预览编排。
type PriceCardImportPreviewer interface {
	Handle(ctx context.Context, command application.PreviewPriceCardImportCommand) (application.PriceCardImportPreview, error)
}

func NewPreviewPriceCardImportEndpoint(intake PriceCardPreviewIntake, previewer PriceCardImportPreviewer) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakePriceCardPreview(request.Context(), request)
		if err != nil {
			writeRegistrationIntakeProblem(response, err)
			return
		}
		preview, err := previewer.Handle(request.Context(), command)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		if preview.Outcome.String() == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		writeJSON(response, http.StatusOK, priceCardPreviewResponseOf(preview))
	})
}

type priceCardPreviewResponse struct {
	Outcome         string                 `json:"outcome"`
	TemplateVersion string                 `json:"templateVersion,omitempty"`
	SourceFile      *sourceFileBody        `json:"sourceFile,omitempty"`
	Plan            *planReferenceBody     `json:"plan,omitempty"`
	Content         *priceCardContentBody  `json:"content,omitempty"`
	Problems        []priceCardProblemBody `json:"problems"`
	Overlaps        []priceCardOverlapBody `json:"overlaps,omitempty"`
	// UncataloguedChargeCodes 只在答 CHARGE_CODE_NOT_CATALOGUED 时有：卡上目录里没有的那几个码。
	UncataloguedChargeCodes []string `json:"uncataloguedChargeCodes,omitempty"`
}

type sourceFileBody struct {
	Name   string `json:"name"`
	SHA256 string `json:"sha256"`
}

// priceCardContentBody 是已校验方案的概要：给人核对「读成了哪一张卡」，不是方案全文——全文在
// 发布后经价卡目录读口查。
type priceCardContentBody struct {
	Canonicalization       string              `json:"canonicalization"`
	ContentDigest          string              `json:"contentDigest"`
	Scope                  string              `json:"scope"`
	Direction              string              `json:"direction"`
	Purpose                string              `json:"purpose"`
	Aggregation            string              `json:"aggregation"`
	BaseChargeCode         string              `json:"baseChargeCode"`
	StartsAt               string              `json:"startsAt"`
	EndsAt                 string              `json:"endsAt,omitempty"`
	RateTable              priceCardTableBody  `json:"rateTable"`
	WeightPolicy           priceCardWeightBody `json:"weightPolicy"`
	FixedCharges           int                 `json:"fixedCharges"`
	Surcharges             int                 `json:"surcharges"`
	Manifest               []manifestEntryBody `json:"manifest"`
	DirectionAuthorization planReferenceBody   `json:"directionAuthorization"`
	// ServiceProducts 与价卡目录列出的同名同形：卡声明的适用服务产品（ADR-0382 决定一），不声明即缺键。预览与草稿都经这一份
	// 概要交出，缺了它，页面会把指名了产品的售价卡显示成接其余产品的那一张。
	ServiceProducts []string `json:"serviceProducts,omitempty"`
}

type priceCardTableBody struct {
	ID         string `json:"id"`
	Version    string `json:"version"`
	Family     string `json:"family"`
	Currency   string `json:"currency"`
	WeightUnit string `json:"weightUnit"`
	Rows       int    `json:"rows"`
}

type priceCardWeightBody struct {
	ID      string `json:"id"`
	Version string `json:"version"`
	Method  string `json:"method"`
}

type priceCardProblemBody struct {
	Sheet   string `json:"sheet"`
	Row     int    `json:"row"`
	Column  string `json:"column"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

func priceCardPreviewResponseOf(preview application.PriceCardImportPreview) priceCardPreviewResponse {
	body := priceCardPreviewResponse{
		Outcome:         preview.Outcome.String(),
		TemplateVersion: preview.TemplateVersion,
		Problems:        make([]priceCardProblemBody, 0, len(preview.Problems)),
	}
	if preview.SourceFile.Name() != "" {
		body.SourceFile = &sourceFileBody{Name: preview.SourceFile.Name(), SHA256: preview.SourceFile.SHA256()}
	}
	if preview.Plan.ID() != "" {
		plan := planReferenceBodyOf(preview.Plan)
		body.Plan = &plan
	}
	for _, problem := range preview.Problems {
		body.Problems = append(body.Problems, priceCardProblemBody{
			Sheet: problem.Sheet, Row: problem.Row, Column: problem.Column, Code: string(problem.Code), Message: problem.Message,
		})
	}
	if preview.Content != nil {
		content := priceCardContentBodyOf(preview.Content.Plan)
		content.DirectionAuthorization = planReferenceBodyOf(preview.Content.DirectionAuthorization)
		body.Content = &content
	}
	body.Overlaps = priceCardOverlapBodies(preview.Overlaps)
	body.UncataloguedChargeCodes = preview.UncataloguedChargeCodes
	return body
}

// priceCardOverlapBody 是一条仍可选的在册版本与本卡适用期的交。无上界的终点缺席，与内容概要的 endsAt 同一写法：
// 半开区间没有终点就没有那一格，不把零时刻写成一个截止。
type priceCardOverlapBody struct {
	Plan           planReferenceBody `json:"plan"`
	SelectionStart string            `json:"selectionStart"`
	SelectionEnd   string            `json:"selectionEnd,omitempty"`
	OverlapStart   string            `json:"overlapStart"`
	OverlapEnd     string            `json:"overlapEnd,omitempty"`
	SamePlan       bool              `json:"samePlan"`
	Resolution     string            `json:"resolution"`
}

func priceCardOverlapBodies(items []domain.PriceCardOverlap) []priceCardOverlapBody {
	if len(items) == 0 {
		return nil
	}
	bodies := make([]priceCardOverlapBody, 0, len(items))
	for _, item := range items {
		body := priceCardOverlapBody{
			Plan:           planReferenceBodyOf(item.Plan()),
			SelectionStart: rfc3339(item.Selection().StartsAt()),
			OverlapStart:   rfc3339(item.Overlap().StartsAt()),
			SamePlan:       item.SamePlan(),
			Resolution:     item.Resolution().String(),
		}
		if end := item.Selection().EndsAt(); !end.IsZero() {
			body.SelectionEnd = rfc3339(end)
		}
		if end := item.Overlap().EndsAt(); !end.IsZero() {
			body.OverlapEnd = rfc3339(end)
		}
		bodies = append(bodies, body)
	}
	return bodies
}

func priceCardContentBodyOf(plan domain.PricingPlanVersion) priceCardContentBody {
	table, weight := plan.RateTable(), plan.WeightPolicy()
	body := priceCardContentBody{
		Canonicalization: plan.CanonicalizationVersion(),
		ContentDigest:    plan.ContentDigest(),
		Scope:            plan.Scope().String(),
		Direction:        string(plan.Direction()),
		Purpose:          string(plan.Purpose()),
		Aggregation:      string(plan.Aggregation()),
		BaseChargeCode:   plan.BaseChargeCode().String(),
		StartsAt:         rfc3339(plan.EffectivePeriod().StartsAt()),
		RateTable: priceCardTableBody{
			ID: table.Reference().ID(), Version: table.Reference().Version(), Family: string(table.Family()),
			Currency: table.Currency().String(), WeightUnit: string(table.WeightUnit()),
			Rows: len(table.Entries()) + len(table.FirstContinueRates()) + len(table.UnitPriceRates()),
		},
		WeightPolicy: priceCardWeightBody{
			ID: weight.Reference().ID(), Version: weight.Reference().Version(), Method: string(weight.Method()),
		},
		FixedCharges: len(plan.Rules()),
		Surcharges:   len(plan.Structures().SurchargeRules()),
		Manifest:     []manifestEntryBody{},
	}
	if endsAt := plan.EffectivePeriod().EndsAt(); !endsAt.IsZero() {
		body.EndsAt = rfc3339(endsAt)
	}
	for _, reference := range plan.Manifest().References() {
		body.Manifest = append(body.Manifest, manifestEntryBody{Kind: string(reference.Kind()), ID: reference.ID(), Version: reference.Version()})
	}
	body.ServiceProducts = serviceProductTexts(plan.ServiceProducts())
	return body
}

// serviceProductTexts 是适用服务产品在各答复体里的写法：标识原样、按卡上保存的次序；不声明即 nil，键随之缺席。
func serviceProductTexts(products []domain.ServiceProductReference) []string {
	if len(products) == 0 {
		return nil
	}
	texts := make([]string, 0, len(products))
	for _, product := range products {
		texts = append(texts, product.String())
	}
	return texts
}

// isWorkbookJSON 答这个请求带的是不是页面表单提交的结构化工作簿（Content-Type: application/json）。别的类型一律走原有的
// 上传解码，行为一字不变。
func isWorkbookJSON(request *http.Request) bool {
	mediaType, _, err := mime.ParseMediaType(request.Header.Get("Content-Type"))
	return err == nil && mediaType == "application/json"
}

// readWorkbookJSON 读结构化工作簿的请求体，上限同上传。形状与内容的判定都不在这里：身份不从载荷里来，所以这里不解它，
// 规范化与读取交给应用层持有的工作簿读口（同一条路径服务预览与录入）。
func readWorkbookJSON(request *http.Request) ([]byte, error) {
	request.Body = http.MaxBytesReader(nil, request.Body, maxPriceCardUploadBytes)
	raw, err := io.ReadAll(request.Body)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	return raw, nil
}

// PriceCardUploadField 是上传表单里文件那一格的字段名。
const PriceCardUploadField = "file"

// maxPriceCardUploadBytes 比模板读口的文件上限（pricecardtemplate.MaxFileBytes）多留 1 MiB 给表单封套：
// 文件本身超限由读口如实答「文件过大」，这里截断请求体只为不无界读入。
const maxPriceCardUploadBytes = 11 << 20

// PriceCardUpload 是解出来的一次上传：文件名与原始字节。
type PriceCardUpload struct {
	FileName string
	Raw      []byte
}

// DecodePriceCardUpload 解 multipart/form-data 上传：表单里恰有一个文件格、没有别的格。多出来的格
// 一律不收——身份不从载荷里来，按未知键拒同 JSON 载荷。错误一律包 ErrMalformedRequest。
func DecodePriceCardUpload(request *http.Request) (PriceCardUpload, error) {
	request.Body = http.MaxBytesReader(nil, request.Body, maxPriceCardUploadBytes)
	if err := request.ParseMultipartForm(maxPriceCardUploadBytes); err != nil {
		return PriceCardUpload{}, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	form := request.MultipartForm
	defer func() { _ = form.RemoveAll() }()
	if len(form.Value) != 0 || len(form.File) != 1 || len(form.File[PriceCardUploadField]) != 1 {
		return PriceCardUpload{}, fmt.Errorf("%w: the form carries exactly one %q file and nothing else", ErrMalformedRequest, PriceCardUploadField)
	}
	header := form.File[PriceCardUploadField][0]
	// 文件名是表单里唯一的文本，录入口把它落进源文件名列。装配处的请求体检查放过 multipart，这一格只能在这里判：
	// Content-Disposition 的 filename* 按百分号解出来可以带 NUL 或不是合法 UTF-8，原样进 text 列，库存不下（票 document-numbering/16）。
	if !httpapi.StorableText(header.Filename) {
		return PriceCardUpload{}, fmt.Errorf("%w: the file name is not storable text", ErrMalformedRequest)
	}
	file, err := header.Open()
	if err != nil {
		return PriceCardUpload{}, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	defer file.Close()
	raw, err := io.ReadAll(file)
	if err != nil {
		return PriceCardUpload{}, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	return PriceCardUpload{FileName: header.Filename, Raw: raw}, nil
}

// PreviewCommand 把上传与信封里的租户折成预览命令。
func (upload PriceCardUpload) PreviewCommand(tenant domain.TenantID) application.PreviewPriceCardImportCommand {
	return application.PreviewPriceCardImportCommand{Tenant: tenant, FileName: upload.FileName, Raw: upload.Raw}
}

var _ PriceCardPreviewIntake = (*OperatorRegistryIntake)(nil)

// IntakePriceCardPreview 是操作者渠道对价卡导入预览的译法：先认证、后解上传，租户取认证出的身份。上传走本文件
// 自己的解码与上限，不经登记载荷那条读取上限——一张价卡工作簿比一份 JSON 登记载荷大得多。请求体是 application/json 时
// 收页面表单提交的结构化工作簿（ADR-0349），其余类型照旧按 multipart 上传解。
func (intake *OperatorRegistryIntake) IntakePriceCardPreview(ctx context.Context, request *http.Request) (application.PreviewPriceCardImportCommand, error) {
	operator, err := intake.authenticator.AuthenticateRegistryWrite(ctx, httpapi.BearerToken(request))
	if err != nil {
		return application.PreviewPriceCardImportCommand{}, err
	}
	if isWorkbookJSON(request) {
		raw, err := readWorkbookJSON(request)
		if err != nil {
			return application.PreviewPriceCardImportCommand{}, err
		}
		return application.PreviewPriceCardImportCommand{Tenant: operator.Tenant, Raw: raw, FromForm: true}, nil
	}
	upload, err := DecodePriceCardUpload(request)
	if err != nil {
		return application.PreviewPriceCardImportCommand{}, err
	}
	return upload.PreviewCommand(operator.Tenant), nil
}
