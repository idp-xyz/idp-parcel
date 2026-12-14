package application

import (
	"context"
	"errors"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// 辖区覆盖册（jurisdiction_coverage）的登记用例。冲突判定同建案要求规则册：写口不 UPSERT，同键已在册时读回逐字比，
// 同则`已存在`（重放），异则`内容冲突`（拒绝，绝不顶替）——改名单是登一版起点更晚的新版。事务由进程级入口给出。

// RegisterJurisdictionCoverageCommand 携带一版辖区覆盖登记。键是（租户，辖区，生效起点），内容是国家名单与依据。
// RegisteredBy 是登这一版的操作者，受控命令那一路留空。
type RegisterJurisdictionCoverageCommand struct {
	TenantID     domain.TenantID
	Jurisdiction domain.RegulatoryJurisdictionReference
	AppliesFrom  time.Time
	Countries    []string
	Basis        string
	RegisteredBy string
}

type RegisterJurisdictionCoverageDeps struct {
	Coverages ports.JurisdictionCoverageRegistry
	Versions  ports.JurisdictionCoverageVersions
}

type RegisterJurisdictionCoverageHandler struct {
	deps RegisterJurisdictionCoverageDeps
}

func NewRegisterJurisdictionCoverageHandler(deps RegisterJurisdictionCoverageDeps) (*RegisterJurisdictionCoverageHandler, error) {
	if deps.Coverages == nil || deps.Versions == nil {
		return nil, errors.Join(ErrNilDependency, errors.New("register jurisdiction coverage"))
	}
	return &RegisterJurisdictionCoverageHandler{deps: deps}, nil
}

func (handler *RegisterJurisdictionCoverageHandler) Handle(
	ctx context.Context,
	command RegisterJurisdictionCoverageCommand,
) (CaseConfigurationOutcome, error) {
	if blankTenant(command.TenantID) {
		return ConfigurationNotAccepted, nil
	}
	// 缺格、名单里有目录之外的码都是这份登记不可受理，不是依赖故障。
	coverage, err := domain.NewJurisdictionCoverage(command.Jurisdiction, command.AppliesFrom, command.Countries, command.Basis)
	if err != nil {
		return ConfigurationNotAccepted, nil
	}

	saved, err := handler.deps.Coverages.RegisterJurisdictionCoverage(ctx, command.TenantID, coverage, command.RegisteredBy)
	if err != nil {
		return ConfigurationUndecided, nil
	}
	if saved == ports.CaseConfigurationRegistered {
		return ConfigurationRegistered, nil
	}

	existing, found, err := handler.deps.Versions.LoadJurisdictionCoverage(
		ctx, command.TenantID, coverage.Jurisdiction(), coverage.AppliesFrom())
	if err != nil || !found {
		return ConfigurationUndecided, nil
	}
	if !existing.SameContentAs(coverage) {
		return ConfigurationContentConflict, nil
	}
	return ConfigurationExisting, nil
}
