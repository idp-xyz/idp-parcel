package customshttp

import (
	"context"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/adapters/registrationjson"
	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// 辖区覆盖册的两只口：登记一版（POST /customs-jurisdiction-coverage-registrations）与上列各版
// （GET /customs-jurisdiction-coverages）。它登的是「这个辖区自某个法定起点起覆盖哪些国家 / 地区」，待建清关单据此
// 把建案要求规则收窄到管得到那一侧国家的。

// JurisdictionCoverageRegistrationIntake 翻译一次已认证的辖区覆盖登记。
type JurisdictionCoverageRegistrationIntake interface {
	IntakeJurisdictionCoverageRegistration(
		ctx context.Context,
		request *http.Request,
	) (application.RegisterJurisdictionCoverageCommand, error)
}

// JurisdictionCoverageRegistrar 转交辖区覆盖登记编排；事务边界在编排之外给出。
type JurisdictionCoverageRegistrar interface {
	Handle(
		ctx context.Context,
		command application.RegisterJurisdictionCoverageCommand,
	) (application.CaseConfigurationOutcome, error)
}

// NewRegisterJurisdictionCoverageEndpoint 交回辖区覆盖登记的 HTTP 入口。答案代数同其余配置登记：同键同内容是重放，
// 同键异内容是内容冲突——改名单是登一版起点更晚的新版，名单整份重报。
func NewRegisterJurisdictionCoverageEndpoint(
	intake JurisdictionCoverageRegistrationIntake,
	registrar JurisdictionCoverageRegistrar,
) http.Handler {
	return newConfigurationRegistrationEndpoint(
		intake.IntakeJurisdictionCoverageRegistration, registrar.Handle)
}

func (intake *OperatorRegistryIntake) IntakeJurisdictionCoverageRegistration(
	ctx context.Context,
	request *http.Request,
) (application.RegisterJurisdictionCoverageCommand, error) {
	command, presenter, err := translateOnlineAs(ctx, intake, request, registrationjson.JurisdictionCoverageFromJSONForTenant)
	command.RegisteredBy = presenter.Operator
	return command, err
}

func (UnconfiguredIntake) IntakeJurisdictionCoverageRegistration(
	context.Context,
	*http.Request,
) (application.RegisterJurisdictionCoverageCommand, error) {
	return application.RegisterJurisdictionCoverageCommand{}, ErrAccessChannelNotConfigured
}

var (
	_ JurisdictionCoverageRegistrationIntake = (*OperatorRegistryIntake)(nil)
	_ JurisdictionCoverageRegistrationIntake = UnconfiguredIntake{}
)

const outcomeJurisdictionCoveragesListed = "JURISDICTION_COVERAGES_LISTED"

// JurisdictionCoverageReader 是上列端点消费的读口：接存储读面，查阅不触发判断。
type JurisdictionCoverageReader interface {
	ListJurisdictionCoverages(
		ctx context.Context,
		tenant domain.TenantID,
		at time.Time,
		limit int,
	) ([]ports.JurisdictionCoverageEntry, error)
}

var _ JurisdictionCoverageReader = ports.JurisdictionCoverageCatalogue(nil)

// jurisdictionCoverageBody 是一版覆盖。inForce 为真即它是这个辖区此刻生效的那一版；registeredBy 在受控命令登的行上缺席。
type jurisdictionCoverageBody struct {
	Jurisdiction string   `json:"jurisdiction"`
	AppliesFrom  string   `json:"appliesFrom"`
	Countries    []string `json:"countries"`
	Basis        string   `json:"basis"`
	InForce      bool     `json:"inForce"`
	RegisteredBy string   `json:"registeredBy,omitempty"`
	RegisteredAt string   `json:"registeredAt"`
}

// jurisdictionCoverageListResponse 的 truncated 为真即册上的版本多于这一次列出的。
type jurisdictionCoverageListResponse struct {
	Outcome   string                     `json:"outcome"`
	Truncated bool                       `json:"truncated"`
	Coverages []jurisdictionCoverageBody `json:"coverages"`
}

// NewQueryJurisdictionCoveragesEndpoint 交回辖区覆盖册的查阅入口。不翻页：这本册一个辖区几版、一家租户几个辖区，一次至多列
// 接入面给的页大小那么多行，多出来就标截断。按辖区升序、同一辖区起点晚的在前。读不动答 500，不伪装成空册。
func NewQueryJurisdictionCoveragesEndpoint(intake CatalogueQueryIntake, reader JurisdictionCoverageReader, clock ports.Clock) http.Handler {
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
		// 多问一行，分得清「恰好列完」与「还有没列的」。
		entries, err := reader.ListJurisdictionCoverages(request.Context(), query.Scope.Tenant(), clock.Now(), query.Limit+1)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		truncated := len(entries) > query.Limit
		entries = entries[:min(query.Limit, len(entries))]
		bodies := make([]jurisdictionCoverageBody, 0, len(entries))
		for _, entry := range entries {
			bodies = append(bodies, jurisdictionCoverageBody{
				Jurisdiction: entry.Coverage.Jurisdiction().String(),
				AppliesFrom:  entry.Coverage.AppliesFrom().UTC().Format(time.RFC3339Nano),
				Countries:    entry.Coverage.Countries(),
				Basis:        entry.Coverage.Basis(),
				InForce:      entry.InForce,
				RegisteredBy: entry.RegisteredBy,
				RegisteredAt: entry.RegisteredAt.UTC().Format(time.RFC3339Nano),
			})
		}
		writeJSON(response, http.StatusOK, jurisdictionCoverageListResponse{
			Outcome:   outcomeJurisdictionCoveragesListed,
			Truncated: truncated,
			Coverages: bodies,
		})
	})
}
