package accessidentity

import (
	"context"
	"slices"
	"strings"
	"time"
)

const OperatorGrantInvalidPeriod OperatorRegistrationOutcome = "INVALID_GRANT_PERIOD"

// 经办人只由管理面认证给出。批次仅用于同一次操作的展示和重放，不参与授予的效力判定。
type GrantAttribution struct {
	Actor   OperatorSubject
	BatchID string
}

func (grant OperatorGrant) AttributedTo(actor OperatorSubject, batchID string) OperatorGrant {
	grant.attribution = GrantAttribution{Actor: actor, BatchID: batchID}
	return grant
}

func (grant OperatorGrant) Attribution() GrantAttribution { return grant.attribution }

func (revocation GrantRevocation) AttributedTo(actor OperatorSubject, batchID string) GrantRevocation {
	revocation.attribution = GrantAttribution{Actor: actor, BatchID: batchID}
	return revocation
}

func (revocation GrantRevocation) Attribution() GrantAttribution { return revocation.attribution }

// 受控导入可以登记历史事实。管理台新增权限要求保存时尚未到期，已登记的重放仍按原内容判断。
func (grant OperatorGrant) CanRegisterOnline(at time.Time) bool {
	end, bounded := grant.Interval().EndsAt()
	return (!bounded || end.After(at)) && ValidGrantBasisPeriod(grant.Basis(), bounded)
}

func ValidGrantBasisPeriod(basis string, bounded bool) bool {
	reason, _, _ := strings.Cut(basis, "·")
	return bounded || strings.TrimSpace(reason) != "临时授权"
}

// GrantBasisCorrection 只追加原因，不修改权限。版本号属于单笔授予，防止两个管理员互相覆盖。
type GrantBasisCorrection struct {
	TenantID         string
	GrantID          string
	Actor            OperatorSubject
	BatchID          string
	ExpectedRevision int
	Basis            string
}

type GrantBasisCorrector interface {
	CorrectGrantBasis(context.Context, GrantBasisCorrection) (OperatorRegistrationOutcome, error)
}

type GrantAction struct {
	Kind       string
	Revision   int
	Issuer     string
	Subject    string
	Name       string
	BatchID    string
	Basis      string
	RecordedAt time.Time
}

func (row RecordedGrantRow) WithHistory(actions []GrantAction, revokedRecordedAt time.Time) RecordedGrantRow {
	row.actions = slices.Clone(actions)
	row.revokedRecordedAt = revokedRecordedAt
	return row
}
func (row RecordedGrantRow) Actions() []GrantAction          { return slices.Clone(row.actions) }
func (row RecordedGrantRow) RevocationRecordedAt() time.Time { return row.revokedRecordedAt }
