package accessidentity

import (
	"context"
	"errors"
	"fmt"
)

// ErrInvalidWorkScopeName 表示给出的不是一个能登的作业范围名称。长度与字符纪律同操作者姓名。
var ErrInvalidWorkScopeName = errors.New("access identity: invalid work scope name")

// WorkScopeNameOutcome 是登一次作业范围名称的答复。
type WorkScopeNameOutcome string

const (
	// WorkScopeNameRecorded 是名称登上了，或换成了新的；册上本来就是这个名称也答这一格。
	WorkScopeNameRecorded WorkScopeNameOutcome = "WORK_SCOPE_NAME_RECORDED"
	// WorkScopeNameCleared 是名称删掉了；本来就没有也答这一格。
	WorkScopeNameCleared WorkScopeNameOutcome = "WORK_SCOPE_NAME_CLEARED"
)

func (outcome WorkScopeNameOutcome) String() string { return string(outcome) }

// WorkScopeNameRow 是一个登了名称的作业范围。
type WorkScopeNameRow struct {
	Scope WorkScope
	Name  string
}

// NewWorkScopeName 交回去掉首尾空白的名称。纪律同 NewOperatorName：空白不是删掉，删掉是不给名称。
func NewWorkScopeName(raw string) (string, error) {
	name, err := NewOperatorName(raw)
	if err != nil {
		return "", fmt.Errorf("%w: %s", ErrInvalidWorkScopeName, err.Error())
	}
	return name, nil
}

// WorkScopeNameBook 读写作业范围的显示名（access_identity.work_scope_name）。名称只用来显示，
// 授权与「是不是同一个范围」仍按种类加引用判。写入在没有环境事务时拒绝。
type WorkScopeNameBook interface {
	// SaveWorkScopeName 给本租户的一个作业范围登名称；name 须是 NewWorkScopeName 交回的，空串是删掉。
	// 册上本来就是这个名称时不动那一行。
	SaveWorkScopeName(ctx context.Context, tenantID string, scope WorkScope, name, recordedBy string) (WorkScopeNameOutcome, error)
	// ListWorkScopeNames 列出本租户登了名称的作业范围。
	ListWorkScopeNames(ctx context.Context, tenantID string) ([]WorkScopeNameRow, error)
}
