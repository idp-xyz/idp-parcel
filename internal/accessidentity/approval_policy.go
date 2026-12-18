package accessidentity

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/ruleversion"
)

const (
	CommercialApproval = "commercial"
	PriceCardApproval  = "priceCardApproval"
	ReferenceReview    = "referenceReview"
)

var approvalKinds = []string{CommercialApproval, PriceCardApproval, ReferenceReview}

type ApprovalChange struct {
	RequestID   string       `json:"requestId"`
	Action      string       `json:"action"`
	Reason      string       `json:"reason"`
	EffectiveAt *time.Time   `json:"effectiveAt,omitempty"`
	Items       []PolicyItem `json:"items"`
}
type PolicyItem struct {
	Kind        string `json:"kind"`
	Version     int    `json:"version"`
	Distinct    *bool  `json:"distinct,omitempty"`
	RequireRead bool   `json:"requireRead,omitempty"`
}
type ApprovalAccess struct {
	Actor string         `json:"actor"`
	Name  string         `json:"name,omitempty"`
	Face  CapabilityFace `json:"face"`
	Start time.Time      `json:"start"`
	End   *time.Time     `json:"end,omitempty"`
}

type ApprovalRoster interface {
	ApprovalAccess(context.Context, string) ([]ApprovalAccess, error)
	LockApprovalChanges(context.Context, string) (time.Time, error)
}

type ApprovalPolicies struct {
	Roster ApprovalRoster
	Books  map[string]ruleversion.Book
}

func (c ApprovalChange) Valid() bool {
	if c.RequestID == "" || len(c.RequestID) > 128 || strings.TrimSpace(c.RequestID) != c.RequestID || strings.TrimSpace(c.Reason) == "" || len([]rune(c.Reason)) > 500 || len(c.Items) == 0 || len(c.Items) > len(approvalKinds) {
		return false
	}
	if c.Action != "SUBMIT" && (len(c.Items) != 1 || c.EffectiveAt != nil || !slices.Contains([]string{"APPROVE", "REJECT", "CANCEL"}, c.Action)) {
		return false
	}
	seen := map[string]bool{}
	for _, i := range c.Items {
		if !slices.Contains(approvalKinds, i.Kind) || seen[i.Kind] || i.Version < 0 || (c.Action == "SUBMIT") != (i.Distinct != nil) || (c.Action != "SUBMIT" && (i.RequireRead || i.Version == 0)) {
			return false
		}
		seen[i.Kind] = true
	}
	return true
}

func (p ApprovalPolicies) History(ctx context.Context, tenant string) (map[string][]ruleversion.Row, error) {
	rows := make(map[string][]ruleversion.Row, len(approvalKinds))
	for _, kind := range approvalKinds {
		versions, err := p.Books[kind].History(ctx, tenant)
		if err != nil {
			return nil, err
		}
		rows[kind] = versions
	}
	return rows, nil
}

// 一家公司的一次修改只在一个事务中处理。先核完所有版本及原请求，再写任一册。
// 复核、撤回和重试与发起一样受租户锁保护，旧请求即使在后续版本生效后重放也不再执行。
func (p ApprovalPolicies) Change(ctx context.Context, tenant string, subject OperatorSubject, c ApprovalChange) (string, error) {
	if !c.Valid() || subject.Subject() == "" || tenant == "" {
		return "INVALID_CHANGE", nil
	}
	now, err := p.Roster.LockApprovalChanges(ctx, tenant)
	if err != nil {
		return "", err
	}
	rows, err := p.History(ctx, tenant)
	if err != nil {
		return "", err
	}
	actor := subject.Issuer() + "#" + subject.Subject()
	data, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(data))
	for _, history := range rows {
		for _, v := range history {
			for _, event := range v.Events {
				if event.RequestID == c.RequestID {
					if event.Actor == actor && event.Digest == digest {
						return "ALREADY_REGISTERED", nil
					}
					return "CONTENT_CONFLICT", nil
				}
			}
		}
	}
	// 各业务册先按自己的领域规则形成提交动作。管理面只负责认证、幂等检查与事务协调。
	commits := make([]ruleversion.Commit, 0, len(c.Items))
	for _, item := range c.Items {
		event := ruleversion.Event{Action: c.Action, Actor: actor, Reason: strings.TrimSpace(c.Reason), At: now, RequestID: c.RequestID, Digest: digest}
		commit, problem := p.Books[item.Kind].Prepare(tenant, rows[item.Kind], ruleversion.Request{
			Event: event, Version: item.Version, Distinct: item.Distinct, RequireRead: item.RequireRead, EffectiveAt: c.EffectiveAt,
		})
		if problem != "" {
			return problem, nil
		}
		commits = append(commits, commit)
	}
	for _, commit := range commits {
		if err := commit(ctx); err != nil {
			return "", err
		}
	}
	return "RECORDED", nil
}

func (p ApprovalPolicies) DedicatedApprovals(ctx context.Context, tenant string) (map[CapabilityFace]bool, error) {
	result := map[CapabilityFace]bool{}
	for kind, face := range map[string]CapabilityFace{CommercialApproval: CapabilityCommercialApproval, PriceCardApproval: CapabilityPriceCardApproval, ReferenceReview: CapabilityReferenceReview} {
		dedicated, err := p.Books[kind].Dedicated(ctx, tenant)
		if err != nil {
			return nil, err
		}
		result[face] = dedicated
	}
	return result, nil
}

// MintRegistryOrApproval 仅在审批入口尝试独立权限。未持有时按旧版配置写鉴权。
// 最终的基础权限由各业务册在审批事务中按生效版本核对。
func MintRegistryOrApproval(ctx context.Context, minter interface {
	MintOperator(context.Context, OperatorCredential, OperatorRequest) (OperatorEnvelope, error)
}, credential OperatorCredential, approval CapabilityFace) (OperatorEnvelope, error) {
	if approval != "" {
		envelope, err := minter.MintOperator(ctx, credential, OperatorRequest{Face: approval})
		if !errors.Is(err, ErrOperatorNotGranted) {
			return envelope, err
		}
	}
	return minter.MintOperator(ctx, credential, OperatorRequest{Face: CapabilityRegistryConfigurationWrite})
}
