package registrationjson

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/referenceconfig"
)

// 本文件是采用参考配置的那一半（ADR-0147 决定四）：带 adopt 的一行登记只给身份、修订号与生效时点（节点另可给显示名称，
// ADR-0353 决定四），内容取自它点名的那一版网络目录参考配置，依据格由这里写成引用串。采用行之后走的是与直接登记同一个登记用例、同一套受理门，内容格
// 的翻译也是同一段（各族的 *Content 类型），参考配置因此过的是与直接登记同一道门（ADR-0147 决定五）。不带 adopt，
// 参考配置就不进任何租户的目录。

// networkCatalogReferenceDirectory 是网络目录参考配置的标识前缀。标识末段（键）是一份网络的自然键：一份参考配置
// 装一张前后接得上的网，各族的行互相引用，拆开采用拼不成路。
const networkCatalogReferenceDirectory = "network-routing/network-catalog/"

var (
	// ErrAdoptedContentGiven 表示采用行自己写了内容或依据：那几格由参考配置与采用路径给，采用行只给身份、修订号与
	// 生效时点。
	ErrAdoptedContentGiven = errors.New("network registration: an adopt row gives identity, revision and effective time only")
	// ErrNotNetworkCatalogReference 表示 adopt 点名的不是网络目录的参考配置。
	ErrNotNetworkCatalogReference = errors.New("network registration: the adopted reference is not a network catalog reference configuration")
	// ErrDisplayNameOnlyOnNodeAdoption 表示别的族的采用行带了 display_name。显示名称只有物流节点有，由节点的采用行随行给；
	// 它不是参考配置的内容（参考配置不带名称，ADR-0353 决定四），所以不归 ErrAdoptedContentGiven 那一句。
	ErrDisplayNameOnlyOnNodeAdoption = errors.New("network registration: only an adopt row of a logistics node may give a display name")
	// ErrNotInReference 表示点名的那一版参考配置里没有这一族的这个身份。
	ErrNotInReference = errors.New("network registration: the adopted reference has no entry for this identity")
	// ErrReferenceScopesDoNotHangTogether 表示点名的那一版参考配置里，线路、路由策略的适用范围与它声明的服务产品对不上。
	// 发布门已逐版核过，采用时再核一遍是不让一份对不上的原文进任何租户的目录。
	ErrReferenceScopesDoNotHangTogether = errors.New("network registration: the adopted reference's applicable scopes do not hang together")
)

// adoptionRow 是采用行的形状。租户在受控批量口取 tenant_id，在线口取操作者信封（批文带 tenant_id 先已拒）。
type adoptionRow struct {
	TenantID      string     `json:"tenant_id"`
	Code          string     `json:"code"`
	TargetKind    string     `json:"target_kind"`
	TargetCode    string     `json:"target_code"`
	Version       int32      `json:"version"`
	EffectiveFrom time.Time  `json:"effective_from"`
	EffectiveTo   *time.Time `json:"effective_to"`
	Adopt         string     `json:"adopt"`
	// DisplayName 只在节点族的采用行上许出现（nodeAdoptionKeys）：名称是租户取值，与修订号、生效时点一样由采用行给，
	// 参考配置不带它（ADR-0353 决定四）。
	DisplayName *string `json:"display_name"`
}

// displayNameKey 是显示名称在登记行上的键。
const displayNameKey = "display_name"

// 采用行允许出现的键。身份键按族不同：日历是适用对象类别加对象身份，其余各族是 code；节点另许可选的显示名称。
var (
	codeAdoptionKeys     = adoptionKeys("code")
	nodeAdoptionKeys     = adoptionKeys("code", displayNameKey)
	calendarAdoptionKeys = adoptionKeys("target_kind", "target_code")
)

func adoptionKeys(identity ...string) map[string]bool {
	keys := map[string]bool{"tenant_id": true, "version": true, "effective_from": true, "effective_to": true, "adopt": true}
	for _, key := range identity {
		keys[key] = true
	}
	return keys
}

// adoptionOf 认出一行是不是采用行，是就逐键核、按形状译出。不是 JSON 对象时答「不是采用行」，交给直接登记那一路的
// decodeStrict 去答形状错。
func adoptionOf(raw []byte, allowed map[string]bool) (adoptionRow, bool, error) {
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		return adoptionRow{}, false, nil
	}
	if _, adopting := top["adopt"]; !adopting {
		return adoptionRow{}, false, nil
	}
	keys := make([]string, 0, len(top))
	for key := range top {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		switch {
		case allowed[key]:
		case key == displayNameKey:
			return adoptionRow{}, true, fmt.Errorf("%w：只有物流节点的采用行可以带显示名称，这一族没有名称这一格", ErrDisplayNameOnlyOnNodeAdoption)
		default:
			return adoptionRow{}, true, fmt.Errorf("%w: %s 由参考配置与采用路径给出，采用行不另写", ErrAdoptedContentGiven, key)
		}
	}
	var row adoptionRow
	if err := decodeStrict(raw, &row); err != nil {
		return adoptionRow{}, true, err
	}
	return row, true, nil
}

// networkCatalogReferenceDocument 是网络目录参考配置的原文形状。它只有判断方法与产品通用内容那几格：不放租户、
// 修订号与生效时点（ADR-0146 决定三），那几格由采用行给。
type networkCatalogReferenceDocument struct {
	Identifier       string                     `json:"identifier"`
	Version          int                        `json:"version"`
	Title            string                     `json:"title"`
	Source           string                     `json:"source"`
	Note             string                     `json:"note"`
	Nodes            []referenceNode            `json:"nodes"`
	Connections      []referenceConnection      `json:"connections"`
	Lines            []referenceLine            `json:"lines"`
	ServiceAreas     []referenceServiceArea     `json:"service_areas"`
	ServiceCalendars []referenceServiceCalendar `json:"service_calendars"`
	RouteStrategies  []referenceRouteStrategy   `json:"route_strategies"`
	// ServiceProducts 声明这一份的适用范围里指名的服务产品。不指名产品的网不写这一格。
	ServiceProducts []referenceServiceProduct `json:"service_products"`
}

// referenceServiceProduct 是这张网的适用范围里指名的一个服务产品：它的身份，与申报它的委托判断时带的服务目的。
//
// 适用范围的一项是服务目的还是产品，这一份自己看不出来——产品由租户在商业上下文里定义，不随网络目录发。一张网要给个别
// 产品单登线路或策略，就在这里说清它指的是哪个产品、那个产品是什么服务目的：scopeFaults 凭它核这个产品有没有线路可走、
// 有没有恰一份策略可用。没声明的范围项一律当服务目的核。它是这张网对采用方的前提，不是产品的定义：采用方要自己有这个身份、这个形态
// 的服务产品，没有的话指名它的线路与策略只是选不中，不影响别的判断。
type referenceServiceProduct struct {
	Code           string `json:"code"`
	ServicePurpose string `json:"service_purpose"`
}

// scopeFaults 核这一份的线路、路由策略的适用范围与声明的服务产品是否对得上，逐处交回对不上的说明；空即对得上。
//
// 判断时一件货带服务目的，申报了产品的另带产品：候选线路是范围里有这个目的或这个产品的；策略先取指名这个产品的，没有再取
// 登这个目的的，取到的要恰一份。范围项里声明过的是产品，其余一律当服务目的。所以一份参考配置里——
//   - 每个服务目的：登它的策略至多一份；有线路登它就要有策略登它；有策略登它就要有线路可排——线路登它，或线路指名一个
//     声明为这个目的的产品。写错的服务目的、没声明却只出现在一侧的产品，都落在这几条上。
//   - 每个声明过的产品：要有线路或策略指名它（否则是多余的一行）；要有线路可走（线路指名它或登它的服务目的）；指名它的
//     策略至多一份，一份都没有时要有策略登它的服务目的。
//   - 声明的服务目的要在这一份的线路或策略上出现过：不出现就核不了它写得对不对，而它是这张网对采用方说的前提。
//
// 同一层多于一份策略照拒，不留给采用方用生效时段错开：一份参考配置装的是一张拼得成路的网，两份只能择一的策略该分在两份里。
func (document networkCatalogReferenceDocument) scopeFaults() []string {
	var faults []string
	products := map[string]string{}
	for index, product := range document.ServiceProducts {
		if _, err := domain.NewServiceProductReference(product.Code); err != nil {
			faults = append(faults, fmt.Sprintf("声明的第 %d 个服务产品缺身份", index+1))
			continue
		}
		if _, err := domain.NewServicePurpose(product.ServicePurpose); err != nil {
			faults = append(faults, fmt.Sprintf("声明的服务产品 %s 缺服务目的", product.Code))
			continue
		}
		if _, repeated := products[product.Code]; repeated {
			faults = append(faults, fmt.Sprintf("服务产品 %s 声明了两次", product.Code))
			continue
		}
		products[product.Code] = product.ServicePurpose
	}

	// 每个范围项上登着哪几条线路、哪几份策略；同一行里重复写的一项只算一次。
	linesOn, strategiesOn := map[string][]string{}, map[string][]string{}
	collect := func(target map[string][]string, family, code string, scopes []string, err error) {
		if err != nil {
			faults = append(faults, fmt.Sprintf("%s %s 的适用范围：%v", family, code, err))
			return
		}
		seen := map[string]bool{}
		for _, scope := range scopes {
			if !seen[scope] {
				seen[scope] = true
				target[scope] = append(target[scope], code)
			}
		}
	}
	for _, line := range document.Lines {
		scopes, err := line.list()
		collect(linesOn, "线路", line.Code, scopes, err)
	}
	for _, strategy := range document.RouteStrategies {
		scopes, err := strategy.list()
		collect(strategiesOn, "路由策略", strategy.Code, scopes, err)
	}

	productCodes := make([]string, 0, len(products))
	for code := range products {
		productCodes = append(productCodes, code)
	}
	sort.Strings(productCodes)

	purposeSet := map[string]bool{}
	for _, scopes := range []map[string][]string{linesOn, strategiesOn} {
		for scope := range scopes {
			if _, isProduct := products[scope]; !isProduct {
				purposeSet[scope] = true
			}
		}
	}
	purposes := make([]string, 0, len(purposeSet))
	for purpose := range purposeSet {
		purposes = append(purposes, purpose)
	}
	sort.Strings(purposes)

	for _, purpose := range purposes {
		lines, strategies := linesOn[purpose], strategiesOn[purpose]
		if len(strategies) > 1 {
			faults = append(faults, fmt.Sprintf("服务目的 %s 有 %d 份路由策略（%s），判断时要恰一份",
				purpose, len(strategies), strings.Join(strategies, "、")))
		}
		if len(lines) > 0 && len(strategies) == 0 {
			faults = append(faults, fmt.Sprintf(
				"线路 %s 的适用范围 %s 没有路由策略可用；它若是服务产品，要在 service_products 里声明它与它的服务目的",
				strings.Join(lines, "、"), purpose))
		}
		if len(strategies) > 0 && len(lines) == 0 {
			reachable := false
			for _, code := range productCodes {
				reachable = reachable || (products[code] == purpose && len(linesOn[code]) > 0)
			}
			if !reachable {
				faults = append(faults, fmt.Sprintf(
					"路由策略 %s 的适用范围 %s 没有线路对得上；它若是服务产品，要在 service_products 里声明它与它的服务目的",
					strings.Join(strategies, "、"), purpose))
			}
		}
	}

	for _, code := range productCodes {
		purpose := products[code]
		if _, alsoProduct := products[purpose]; alsoProduct {
			faults = append(faults, fmt.Sprintf("服务产品 %s 的服务目的 %s 是另一个声明的服务产品", code, purpose))
			continue
		}
		if !purposeSet[purpose] {
			faults = append(faults, fmt.Sprintf("服务产品 %s 声明的服务目的 %s 在这一份的线路与路由策略上都没出现，核不了", code, purpose))
		}
		named := strategiesOn[code]
		if len(linesOn[code]) == 0 && len(named) == 0 {
			faults = append(faults, fmt.Sprintf("服务产品 %s 声明了，却没有线路或路由策略指名它", code))
			continue
		}
		if len(linesOn[code]) == 0 && len(linesOn[purpose]) == 0 {
			faults = append(faults, fmt.Sprintf("服务产品 %s 没有线路可走：没有线路指名它，也没有线路登它的服务目的 %s", code, purpose))
		}
		if len(named) > 1 {
			faults = append(faults, fmt.Sprintf("服务产品 %s 有 %d 份指名它的路由策略（%s），判断时要恰一份",
				code, len(named), strings.Join(named, "、")))
		}
		if len(named) == 0 && len(strategiesOn[purpose]) == 0 {
			faults = append(faults, fmt.Sprintf("服务产品 %s 没有路由策略可用：没有策略指名它，也没有策略登它的服务目的 %s", code, purpose))
		}
	}
	return faults
}

type referenceNode struct {
	Code string `json:"code"`
	nodeContent
}

type referenceConnection struct {
	Code string `json:"code"`
	connectionContent
}

type referenceLine struct {
	Code string `json:"code"`
	lineContent
}

type referenceServiceArea struct {
	Code string `json:"code"`
	areaContent
}

type referenceServiceCalendar struct {
	TargetKind string `json:"target_kind"`
	TargetCode string `json:"target_code"`
	calendarContent
}

type referenceRouteStrategy struct {
	Code string `json:"code"`
	strategyContent
}

// adoptedReference 打开 adopt 点名的那一版：形状对、在网络目录之下、已发布且原文与发布摘要一致，交回原文与写进
// 依据格的引用串。
func adoptedReference(text string) (networkCatalogReferenceDocument, domain.CatalogBasisReference, error) {
	none := networkCatalogReferenceDocument{}
	reference, err := referenceconfig.ParseReference(text)
	if err != nil {
		return none, domain.CatalogBasisReference{}, err
	}
	if !strings.HasPrefix(reference.Identifier(), networkCatalogReferenceDirectory) {
		return none, domain.CatalogBasisReference{}, fmt.Errorf("%w: %s", ErrNotNetworkCatalogReference, reference)
	}
	raw, err := referenceconfig.Open(reference)
	if err != nil {
		return none, domain.CatalogBasisReference{}, err
	}
	var document networkCatalogReferenceDocument
	if err := decodeStrict(raw, &document); err != nil {
		return none, domain.CatalogBasisReference{}, fmt.Errorf("参考配置 %s 不是网络目录的形状：%w", reference, err)
	}
	if faults := document.scopeFaults(); len(faults) > 0 {
		return none, domain.CatalogBasisReference{}, fmt.Errorf("%w：%s：%s", ErrReferenceScopesDoNotHangTogether, reference, strings.Join(faults, "；"))
	}
	basis, err := domain.NewCatalogBasisReference(reference.Citation())
	if err != nil {
		return none, domain.CatalogBasisReference{}, err
	}
	return document, basis, nil
}

func notInReference(adopt, family, identity string) error {
	return fmt.Errorf("%w: %s 里没有%s %s", ErrNotInReference, adopt, family, identity)
}

func (document networkCatalogReferenceDocument) node(code string) (referenceNode, bool) {
	for _, entry := range document.Nodes {
		if entry.Code == code {
			return entry, true
		}
	}
	return referenceNode{}, false
}

func (document networkCatalogReferenceDocument) connection(code string) (referenceConnection, bool) {
	for _, entry := range document.Connections {
		if entry.Code == code {
			return entry, true
		}
	}
	return referenceConnection{}, false
}

func (document networkCatalogReferenceDocument) line(code string) (referenceLine, bool) {
	for _, entry := range document.Lines {
		if entry.Code == code {
			return entry, true
		}
	}
	return referenceLine{}, false
}

func (document networkCatalogReferenceDocument) serviceArea(code string) (referenceServiceArea, bool) {
	for _, entry := range document.ServiceAreas {
		if entry.Code == code {
			return entry, true
		}
	}
	return referenceServiceArea{}, false
}

func (document networkCatalogReferenceDocument) serviceCalendar(kind, code string) (referenceServiceCalendar, bool) {
	for _, entry := range document.ServiceCalendars {
		if entry.TargetKind == kind && entry.TargetCode == code {
			return entry, true
		}
	}
	return referenceServiceCalendar{}, false
}

func (document networkCatalogReferenceDocument) routeStrategy(code string) (referenceRouteStrategy, bool) {
	for _, entry := range document.RouteStrategies {
		if entry.Code == code {
			return entry, true
		}
	}
	return referenceRouteStrategy{}, false
}
