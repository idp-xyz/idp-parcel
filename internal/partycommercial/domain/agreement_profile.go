package domain

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"
)

// 名称、合同号与服务约定跟随协议版本。附件只引用受限文件库，不替代单独登记的签署证据。
type AgreementProfile struct {
	Name           string              `json:"name"`
	ContractNumber string              `json:"contractNumber,omitempty"`
	Services       []string            `json:"services"`
	ReminderDays   int                 `json:"reminderDays"`
	Documents      []AgreementDocument `json:"documents,omitempty"`
}
type AgreementDocument struct {
	Kind         string `json:"kind"`
	FileName     string `json:"fileName"`
	LibraryIndex string `json:"libraryIndex"`
	SHA256       string `json:"sha256"`
}

func (p *AgreementProfile) Validate() error {
	if p == nil {
		return nil
	}
	if strings.TrimSpace(p.Name) == "" || utf8.RuneCountInString(p.Name) > 120 || utf8.RuneCountInString(p.ContractNumber) > 100 {
		return errors.New("请填写协议名称（最多120字），外部合同号最多100字")
	}
	if _, err := NewPartyServiceCategories(p.Services); len(p.Services) == 0 || err != nil {
		return errors.New("请至少选择一种有效的采购服务类型，不能重复")
	}
	if p.ReminderDays < 0 || p.ReminderDays > 365 {
		return errors.New("提前提醒天数须为 0 到 365 天")
	}
	seen := map[string]bool{}
	for i, d := range p.Documents {
		if _, err := NewSigningFile(d.FileName, d.SHA256, d.LibraryIndex); err != nil || !slices.Contains([]string{"CONTRACT", "ADDENDUM", "QUOTE"}, d.Kind) || seen[d.LibraryIndex] || len(d.LibraryIndex) > 512 || len(d.FileName) > 512 {
			return fmt.Errorf("请核对第 %d 份附件的类型、文件、档案索引和校验值，索引不得重复", i+1)
		}
		seen[d.LibraryIndex] = true
	}
	return nil
}

func (p *AgreementProfile) clone() *AgreementProfile {
	if p == nil {
		return nil
	}
	copy := *p
	copy.Services = slices.Clone(p.Services)
	copy.Documents = slices.Clone(p.Documents)
	return &copy
}
func (a SupplierAgreement) WithProfile(p *AgreementProfile) (SupplierAgreement, error) {
	if err := p.Validate(); err != nil {
		return SupplierAgreement{}, err
	}
	if a.profile != nil {
		return SupplierAgreement{}, ErrInvalidSupplierAgreement
	}
	a.profile = p.clone()
	return a, nil
}
func (a SupplierAgreement) Profile() *AgreementProfile { return a.profile.clone() }
