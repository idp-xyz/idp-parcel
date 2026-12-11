package customshttp

import (
	"context"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// PortsPathsCatalogueReader 是本端点消费的读口：口岸目录与申报路径目录两本册子的
// 列表读面（票 admin-remainder-mechanism-batch/03）。查阅不触发判断、决定或披露——
// 接存储读面，不接应用编排，与 /customs-case-registers 同一条分界（ADR-0077
// Decision 一）。
type PortsPathsCatalogueReader interface {
	ListCandidatePorts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.CandidatePortEntry], error)
	ListDeclarationPaths(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.DeclarationPathEntry], error)
	ListNodeCustomsZones(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.NodeCustomsZoneCatalogueEntry], error)
}

// 编译期锁缝：读口形状与端口保持一致——本端点不新造查询语义。
var _ PortsPathsCatalogueReader = ports.PortsPathsCatalogueRead(nil)

// 业务结果的封闭集合：三本册子各占一格。空册如实答空列表走 2xx 成格，不折成未配置
// （ADR-0077 Decision 四）。
const (
	outcomeCandidatePortsListed   = "CANDIDATE_PORTS_LISTED"
	outcomeDeclarationPathsListed = "DECLARATION_PATHS_LISTED"
	outcomeNodeCustomsZonesListed = "NODE_CUSTOMS_ZONES_LISTED"
)

// registry 查询参数的封闭集（未知值坏请求），判据同 /customs-case-registers；取值
// 与受控 CLI 的三命令同词（candidate-port / declaration-path / node-zone）。
const (
	registryCandidatePort   = "candidate-port"
	registryDeclarationPath = "declaration-path"
	registryNodeZone        = "node-zone"
)

// portsPathsPages 把 registry 的每个取值对到那一册的声明，判据同 ruleCataloguePages。
var portsPathsPages = map[string]*cataloguepage.Catalogue{
	registryCandidatePort:   ports.CandidatePortPages,
	registryDeclarationPath: ports.DeclarationPathPages,
	registryNodeZone:        ports.NodeCustomsZonePages,
}

// NewQueryPortsPathsEndpoint 交回口岸目录与申报路径目录查阅的 HTTP 入口
// （GET /customs-ports-paths，票 admin-remainder-mechanism-batch/03）。
//
// 三本册子是「口岸与申报路径」一张页面的各签查阅面，共用一个端点按 `registry` 分派
// ——「一页里的页签」共入口、「各自独立的页」各立入口，分界照 /customs-case-registers
// 文件头那道裁决。合规候选区域不在本分派：区域维未建模（等自己的票），封闭集不为
// 它预留一个 501 格。
//
// 全部版本连同生效区间原样上列，**不下推评估时点参数**（裁决同关闭义务上列不下推
// 截点那条）：按时点解析版本是候选读取的判断输入，那是点读 PortsPathsView 伺候的
// 另一个调用面——查阅面收下时点参数，就等于让目录读口长出第二种「解析」语义。
//
// 分派与其余查询参数的解码都在 Intake 之后，判据同 NewQueryComplianceRulesEndpoint；其余参数按选中那一册的声明解码，
// 时点参数不在任何一册的声明里，照集外键答 400。
func NewQueryPortsPathsEndpoint(
	intake CatalogueQueryIntake,
	reader PortsPathsCatalogueReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}

		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		registry := values.Get("registry")
		catalogue, known := portsPathsPages[registry]
		if !known {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		pageQuery, err := catalogue.Decode(values)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		tenant := query.Scope.Tenant()

		switch registry {
		case registryCandidatePort:
			serveCandidatePorts(response, request, reader, tenant, query.Limit, pageQuery)
		case registryDeclarationPath:
			serveDeclarationPaths(response, request, reader, tenant, query.Limit, pageQuery)
		case registryNodeZone:
			serveNodeCustomsZones(response, request, reader, tenant, query.Limit, pageQuery)
		}
	})
}

func serveCandidatePorts(
	response http.ResponseWriter,
	request *http.Request,
	reader PortsPathsCatalogueReader,
	tenant domain.TenantID,
	limit int,
	pageQuery cataloguepage.Query,
) {
	page, err := reader.ListCandidatePorts(request.Context(), tenant, limit, pageQuery)
	if err != nil {
		// 读不回是答案未形成，不是「空册」——伪装成后者会让一次该重试的故障变成终局。
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	// 空列表交回空数组而不是 null：调用方判「没有行」不该先判「有没有字段」。
	bodies := make([]candidatePortBody, 0, len(page.Rows))
	for _, entry := range page.Rows {
		body := candidatePortBody{
			Port:        entry.Port.String(),
			DisplayName: entry.DisplayName.String(),
			Country:     entry.Country.String(),
			AppliesFrom: entry.AppliesFrom.UTC().Format(time.RFC3339Nano),
		}
		// 终点零值即尚无终点（开放版）：缺席是真话不是缺陷，不为区间完整补一个
		// 编造的「无限远」时刻。
		if !entry.AppliesUntil.IsZero() {
			body.AppliesUntil = entry.AppliesUntil.UTC().Format(time.RFC3339Nano)
		}
		bodies = append(bodies, body)
	}
	writeJSON(response, http.StatusOK, candidatePortListResponse{
		Outcome: outcomeCandidatePortsListed,
		Ports:   bodies,
		Page:    page.Page(limit),
	})
}

func serveDeclarationPaths(
	response http.ResponseWriter,
	request *http.Request,
	reader PortsPathsCatalogueReader,
	tenant domain.TenantID,
	limit int,
	pageQuery cataloguepage.Query,
) {
	page, err := reader.ListDeclarationPaths(request.Context(), tenant, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]declarationPathBody, 0, len(page.Rows))
	for _, entry := range page.Rows {
		body := declarationPathBody{
			Path:            entry.Path.String(),
			Port:            entry.Route.Port().String(),
			Direction:       entry.Route.Direction().String(),
			DeclarationMode: entry.Route.Mode().String(),
			AppliesFrom:     entry.AppliesFrom.UTC().Format(time.RFC3339Nano),
		}
		if !entry.AppliesUntil.IsZero() {
			body.AppliesUntil = entry.AppliesUntil.UTC().Format(time.RFC3339Nano)
		}
		bodies = append(bodies, body)
	}
	writeJSON(response, http.StatusOK, declarationPathListResponse{
		Outcome: outcomeDeclarationPathsListed,
		Paths:   bodies,
		Page:    page.Page(limit),
	})
}

func serveNodeCustomsZones(
	response http.ResponseWriter,
	request *http.Request,
	reader PortsPathsCatalogueReader,
	tenant domain.TenantID,
	limit int,
	pageQuery cataloguepage.Query,
) {
	page, err := reader.ListNodeCustomsZones(request.Context(), tenant, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]nodeCustomsZoneBody, 0, len(page.Rows))
	for _, entry := range page.Rows {
		body := nodeCustomsZoneBody{
			Node:         entry.Node.String(),
			Zone:         entry.Zone.String(),
			AppliesFrom:  entry.AppliesFrom.UTC().Format(time.RFC3339Nano),
			RegisteredBy: entry.RegisteredBy,
		}
		if !entry.AppliesUntil.IsZero() {
			body.AppliesUntil = entry.AppliesUntil.UTC().Format(time.RFC3339Nano)
		}
		if !entry.RegisteredAt.IsZero() {
			body.RegisteredAt = entry.RegisteredAt.UTC().Format(time.RFC3339Nano)
		}
		bodies = append(bodies, body)
	}
	writeJSON(response, http.StatusOK, nodeCustomsZoneListResponse{
		Outcome: outcomeNodeCustomsZonesListed,
		Zones:   bodies,
		Page:    page.Page(limit),
	})
}

type nodeCustomsZoneListResponse struct {
	Outcome string                `json:"outcome"`
	Zones   []nodeCustomsZoneBody `json:"zones"`
	Page    cataloguepage.Page    `json:"page"`
}

// nodeCustomsZoneBody 逐字段透出一版节点关务区域：节点、区域与生效区间，外加登记时刻与登记人。registeredAt 缺席即这一版是
// 迁移 0044 之前登的；registeredBy 缺席即受控命令登的或 0044 之前登的，没记是谁——两格都不补成任何时刻或任何人。
type nodeCustomsZoneBody struct {
	Node         string `json:"node"`
	Zone         string `json:"zone"`
	AppliesFrom  string `json:"appliesFrom"`
	AppliesUntil string `json:"appliesUntil,omitempty"`
	RegisteredAt string `json:"registeredAt,omitempty"`
	RegisteredBy string `json:"registeredBy,omitempty"`
}

type candidatePortListResponse struct {
	Outcome string              `json:"outcome"`
	Ports   []candidatePortBody `json:"ports"`
	Page    cataloguepage.Page  `json:"page"`
}

type declarationPathListResponse struct {
	Outcome string                `json:"outcome"`
	Paths   []declarationPathBody `json:"paths"`
	Page    cataloguepage.Page    `json:"page"`
}

// candidatePortBody 逐字段透出一版口岸合规候选：口岸标识、可选的显示名称、所在国与生效区间。
// 所属区域与适用性判断都不在册（0013 自注），传输层不为它们造空列。displayName 缺席即这一版
// 没登名称（ADR-0353 决定二）：读者照旧以 port 称呼它，不答空串、不拿 port 顶。country 缺席即
// 这一版是迁移 0040 之前登的、没有国家，经它的路径在关务适用性判断里答状态未知。
type candidatePortBody struct {
	Port         string `json:"port"`
	DisplayName  string `json:"displayName,omitempty"`
	Country      string `json:"country,omitempty"`
	AppliesFrom  string `json:"appliesFrom"`
	AppliesUntil string `json:"appliesUntil,omitempty"`
}

// declarationPathBody 逐字段透出一版申报路径：路径标识、三维路径事实（经哪个口岸、
// 按哪个方向、以哪种申报模式）与生效区间。port 是标识引用——「引用的口岸此刻是否
// 在册」是读者拿两册对照的判断，本行不代答（裁量记在票 03）。
type declarationPathBody struct {
	Path            string `json:"path"`
	Port            string `json:"port"`
	Direction       string `json:"direction"`
	DeclarationMode string `json:"declarationMode"`
	AppliesFrom     string `json:"appliesFrom"`
	AppliesUntil    string `json:"appliesUntil,omitempty"`
}
