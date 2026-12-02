package usps

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
	"go.idp.xyz/idp-parcel/internal/platform/outboundhttp"
)

// 本文件是渠道交接清单在 USPS 的落法：SCAN form（`POST /scan-forms/v3/scan-form`）。把一批跟踪号、邮寄日期、入口设施邮编
// 与发件地址交过去，换回清单号与一份可打印的文件；交货时对方扫文件上的条码，整批一次认下。它只要 OAuth 令牌，不要付款
// 授权——清单不花钱。

const (
	// scanFormNumber 是 USPS 给这种清单的表单号（PS Form 5630，Shipment Confirmation Acceptance Notice）。
	scanFormNumber = "5630"
	// scanFormImageType 与 scanFormLabelType 是清单文件的出单形态：一页 Letter 幅面的 PDF。它是连接器的出单形态，不是
	// 租户取值——清单是给交货的人打出来带走的，不上热敏面单机。
	scanFormImageType = "PDF"
	scanFormLabelType = "8.5x11LABEL"
	// manifestDocumentRole 是清单文件在载荷记录上的角色词。
	manifestDocumentRole = "MANIFEST"
)

var (
	_ ports.LabelChannelManifester = (*Gateway)(nil)
	_ ports.LabelManifestReadiness = (*Gateway)(nil)
)

// MissingManifestConfiguration 列出发起之前就看得出的缺口：凭据变量在运行环境里没有值，或清单上没填 USPS 必要的州。
// 不查 requiredSettings 里的键——清单口不取付款授权。
func (gateway *Gateway) MissingManifestConfiguration(request ports.LabelManifestRequest) []string {
	var missing []string
	if _, _, ok := gateway.credential(request.Configuration.CredentialReference()); !ok {
		missing = append(missing, "credential variable "+request.Configuration.CredentialReference())
	}
	if strings.TrimSpace(request.Origin.Region) == "" {
		missing = append(missing, "manifest origin region (USPS needs the state)")
	}
	return missing
}

// SubmitManifest 把一张清单交给 USPS。处置：2xx 且带清单号受理；2xx 却没有清单号说不清（出没出清单不知道）；401 / 403
// 与令牌取不到是请求没被接下；其余 4xx 是对端读过之后的拒绝（跟踪号已经进过别的清单、日期不收……原因在实据里）；5xx、
// 超时与读不动的答复说不清。
func (gateway *Gateway) SubmitManifest(ctx context.Context, request ports.LabelManifestRequest) (ports.LabelManifestOutcome, error) {
	if outcome, admitted := outbound.AdmitCall(request.Configuration); !admitted {
		return ports.LabelManifestOutcome{Outcome: outcome}, nil
	}
	if len(request.Identifiers) == 0 {
		return ports.LabelManifestOutcome{}, errors.New("usps manifest: a manifest lists at least one tracking number")
	}
	clientID, clientSecret, found := gateway.credential(request.Configuration.CredentialReference())
	if !found {
		return ports.LabelManifestOutcome{Outcome: outbound.NotAccepted(
			"credential variable " + request.Configuration.CredentialReference() + " is empty or not clientId:clientSecret")}, nil
	}
	base := strings.TrimRight(request.Configuration.EndpointReference(), "/")
	timeout := request.Configuration.Timeout().Duration()
	tokenKey := outboundhttp.TokenCacheKey(request.Configuration.CredentialReference(), base)
	token, problem := gateway.tokens.Token(ctx, base+"/oauth2/v3/token", timeout, tokenKey, clientID, clientSecret)
	if problem != "" {
		return ports.LabelManifestOutcome{Outcome: outbound.NotAccepted(problem)}, nil
	}

	destinationEntry := strings.TrimSpace(request.Settings[SettingDestinationEntry])
	if destinationEntry == "" {
		destinationEntry = "NONE"
	}
	body, err := json.Marshal(map[string]any{
		"form":                         scanFormNumber,
		"imageType":                    scanFormImageType,
		"labelType":                    scanFormLabelType,
		"mailingDate":                  request.HandoverDate,
		"overwriteMailingDate":         false,
		"entryFacilityZIPCode":         request.EntryPostalCode,
		"destinationEntryFacilityType": destinationEntry,
		"shipment":                     map[string]any{"trackingNumbers": request.Identifiers},
		"fromAddress": map[string]string{
			"streetAddress": request.Origin.Street, "city": request.Origin.City,
			"state": request.Origin.Region, "ZIPCode": request.Origin.PostalCode,
		},
	})
	if err != nil {
		return ports.LabelManifestOutcome{}, err
	}
	status, payload, err := gateway.post(ctx, base+"/scan-forms/v3/scan-form", timeout, token, "", body)
	if err != nil {
		return ports.LabelManifestOutcome{Outcome: outboundhttp.TransportDisposition(err)}, nil
	}
	if status == http.StatusUnauthorized {
		gateway.tokens.Forget(tokenKey)
	}
	disposition := dispositionOf(status, payload)
	if disposition.Disposition() != outbound.Accepted {
		return ports.LabelManifestOutcome{Outcome: disposition}, nil
	}
	var parsed struct {
		Metadata struct {
			ManifestNumber string `json:"manifestNumber"`
		} `json:"SCANFormMetadata"`
		Image string `json:"SCANFormImage"`
	}
	if err := json.Unmarshal(payload, &parsed); err != nil || strings.TrimSpace(parsed.Metadata.ManifestNumber) == "" {
		return ports.LabelManifestOutcome{Outcome: outbound.Undetermined()}, nil
	}
	answer := ports.LabelManifestOutcome{Outcome: disposition, ChannelReference: strings.TrimSpace(parsed.Metadata.ManifestNumber)}
	if image, err := base64.StdEncoding.DecodeString(parsed.Image); err == nil && len(image) > 0 {
		answer.Document = ports.LabelDocument{
			Role: manifestDocumentRole, Format: scanFormImageType, Granularity: domain.LabelDocumentPerBatch,
			Digest: digestOf(image), Content: image,
		}
	}
	return answer, nil
}
