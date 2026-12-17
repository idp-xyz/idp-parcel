package domain

import (
	"errors"
	"strings"
	"time"
)

// ErrInvalidClaimCompensation 说明结算送来的核定缺了要的格，或数不成立。
var ErrInvalidClaimCompensation = errors.New("visibility exception: invalid claim compensation standing")

// ClaimCompensation 是结算对一项索赔最近一次核定的赔付。金额归结算，这里只用它判还等不等核定。零值是还没核定过。
type ClaimCompensation struct {
	sequence          int
	conclusionVersion int
	currency          string
	totalMinor        int64
	decidedAt         time.Time
}

func NewClaimCompensation(sequence, conclusionVersion int, currency string, totalMinor int64, decidedAt time.Time) (ClaimCompensation, error) {
	if sequence <= 0 || conclusionVersion <= 0 || strings.TrimSpace(currency) == "" || totalMinor < 0 || decidedAt.IsZero() {
		return ClaimCompensation{}, ErrInvalidClaimCompensation
	}
	return ClaimCompensation{
		sequence: sequence, conclusionVersion: conclusionVersion, currency: currency, totalMinor: totalMinor, decidedAt: decidedAt.UTC(),
	}, nil
}

// Decided 说核定过没有。
func (compensation ClaimCompensation) Decided() bool { return compensation.sequence > 0 }

// Sequence 是第几次核定。
func (compensation ClaimCompensation) Sequence() int { return compensation.sequence }

// ConclusionVersion 是核定时依据的那一版责任结论。
func (compensation ClaimCompensation) ConclusionVersion() int { return compensation.conclusionVersion }

// Amount 是这一项一共定给客户多少，最小单位。
func (compensation ClaimCompensation) Amount() (currency string, totalMinor int64) {
	return compensation.currency, compensation.totalMinor
}

func (compensation ClaimCompensation) DecidedAt() time.Time { return compensation.decidedAt }

// awaitsCompensation 说有了结论的索赔还等不等核定赔付：责任成立而按这一版结论还没核定过的，要核定；复核改成不成立、先前却赔过
// 的，也要有人去定收不收回。责任不成立又没赔过的，没有要核定的。
func (claim *ClaimItem) awaitsCompensation(compensation ClaimCompensation) bool {
	if compensation.conclusionVersion == claim.conclusionVersion {
		return false
	}
	switch claim.conclusion {
	case LiabilityFullyEstablished, LiabilityPartiallyEstablished:
		return true
	default:
		return compensation.totalMinor > 0
	}
}
