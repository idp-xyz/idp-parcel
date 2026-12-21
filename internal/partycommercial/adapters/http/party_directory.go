package commercialhttp

import (
	"bytes"
	"encoding/base64"
	"image"
	_ "image/jpeg"
	"image/png"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// Directory 是查阅摘要。单位自身的身份字段仍只对应往来单位的修订，不能把公司的号带回单位更正表单。
type partyDirectoryBody struct {
	Roles              []ports.DirectoryRole `json:"roles"`
	Candidates         int                   `json:"candidates"`
	CompanyIDs         []string              `json:"companyIds"`
	ActiveCompanyIDs   []string              `json:"activeCompanyIds"`
	CompanyID          string                `json:"companyId,omitempty"`
	CommonName         string                `json:"commonName,omitempty"`
	EnglishName        string                `json:"englishName,omitempty"`
	Country            string                `json:"country,omitempty"`
	Numbers            []string              `json:"numbers"`
	City               string                `json:"city,omitempty"`
	Partners           []string              `json:"partners"`
	PendingRoles       []string              `json:"pendingRoles"`
	Issues             []string              `json:"issues"`
	Relationship       string                `json:"relationship"`
	Cooperating        int                   `json:"cooperating"`
	Scheduled          int                   `json:"scheduled"`
	CustomerAccounts   int                   `json:"customerAccounts"`
	SupplierAgreements int                   `json:"supplierAgreements"`
	LastChangedAt      string                `json:"lastChangedAt"`
	LastChangedBy      string                `json:"lastChangedBy,omitempty"`
	Logo               *domain.ProfileLogo   `json:"logo,omitempty"`
}

func partyDirectoryBodyOf(d ports.PartyDirectory) *partyDirectoryBody {
	return &partyDirectoryBody{
		Roles: append([]ports.DirectoryRole{}, d.Roles...), Candidates: d.Candidates,
		CompanyIDs: append([]string{}, d.CompanyIDs...), ActiveCompanyIDs: append([]string{}, d.ActiveCompanyIDs...), CompanyID: d.CompanyID,
		CommonName: d.CommonName, EnglishName: d.EnglishName, Country: d.Country, Numbers: append([]string{}, d.Numbers...), City: d.City,
		Partners: append([]string{}, d.Partners...), PendingRoles: append([]string{}, d.PendingRoles...), Issues: append([]string{}, d.Issues...),
		Relationship: d.Relationship, Cooperating: d.Cooperating, Scheduled: d.Scheduled, CustomerAccounts: d.CustomerAccounts, SupplierAgreements: d.SupplierAgreements,
		LastChangedAt: rfc3339(d.LastChangedAt), LastChangedBy: d.LastChangedBy, Logo: partyThumbnail(d.Logo),
	}
}

// 列表最多展示 28px，保留双倍像素。损坏、超大或无法解码的图片降级到单位图标，不妨碍查阅。
func partyThumbnail(logo *domain.ProfileLogo) *domain.ProfileLogo {
	if logo == nil {
		return nil
	}
	if _, err := domain.NewProfileLogo(logo); err != nil {
		return nil
	}
	raw, err := base64.StdEncoding.DecodeString(logo.Data)
	if err != nil {
		return nil
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || "image/"+format != logo.MediaType || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 2048 || cfg.Height > 2048 {
		return nil
	}
	const size = 56
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil
	}
	if cfg.Width <= size && cfg.Height <= size && len(raw) < 8*1024 {
		return logo
	}
	scale := max(cfg.Width, cfg.Height, size)
	w, h := max(1, cfg.Width*size/scale), max(1, cfg.Height*size/scale)
	small := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			small.Set(x, y, src.At(x*cfg.Width/w, y*cfg.Height/h))
		}
	}
	var dst bytes.Buffer
	if err := png.Encode(&dst, small); err != nil {
		return nil
	}
	return &domain.ProfileLogo{MediaType: "image/png", Data: base64.StdEncoding.EncodeToString(dst.Bytes())}
}
