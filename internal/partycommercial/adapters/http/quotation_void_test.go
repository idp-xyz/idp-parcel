package commercialhttp_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 作废人与时刻取信封和服务端时钟；载荷自报的一律是坏报文，到不了应用层。
func TestQuotationVoidTakesTheOperatorFromTheEnvelope(t *testing.T) {
	now := time.Date(2026, 12, 21, 5, 0, 0, 0, time.UTC)
	voider := &recordingVoider{}
	endpoint := commercialhttp.NewVoidQuotationEndpoint(publicationOperatorIntake(t, envelopeOperators{}), voider, func() time.Time { return now })

	for name, body := range map[string]string{
		"自报作废人": `{"quotationId":"QTS-1","reason":"填错","voidedBy":"someone"}`,
		"自报时刻":  `{"quotationId":"QTS-1","reason":"填错","voidedAt":"2026-01-01T00:00:00Z"}`,
		"自报租户":  `{"quotationId":"QTS-1","reason":"填错","tenantId":"other"}`,
		"没指名哪条": `{"reason":"填错"}`,
		"多余字段":  `{"quotationId":"QTS-1","reason":"填错","force":true}`,
	} {
		if response := serveOperator(endpoint, http.MethodPost, "/", "SYN-OPERATOR-01", body); response.Code != http.StatusBadRequest {
			t.Errorf("%s = %d", name, response.Code)
		}
	}
	if len(voider.commands) != 0 {
		t.Fatalf("坏报文到了应用层：%d 次", len(voider.commands))
	}

	response := serveOperator(endpoint, http.MethodPost, "/", "SYN-OPERATOR-01", `{"quotationId":"QTS-1","reason":"填错"}`)
	var answer struct {
		Outcome string `json:"outcome"`
		Void    struct {
			Reason   string `json:"reason"`
			VoidedBy string `json:"voidedBy"`
			VoidedAt string `json:"voidedAt"`
		} `json:"void"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusCreated || answer.Outcome != "RECORDED" || answer.Void.Reason != "填错" || answer.Void.VoidedAt != "2026-12-21T05:00:00Z" {
		t.Fatalf("作废 = %d %+v", response.Code, answer)
	}
	if len(voider.commands) != 1 || answer.Void.VoidedBy != voider.commands[0].VoidedBy.String() || !voider.commands[0].VoidedAt.Equal(now) {
		t.Fatalf("交给应用层的 = %+v", voider.commands)
	}
}

type recordingVoider struct {
	commands []application.VoidQuotationCommand
}

func (voider *recordingVoider) Handle(_ context.Context, command application.VoidQuotationCommand) (application.VoidQuotationResult, error) {
	voider.commands = append(voider.commands, command)
	void, err := domain.NewQuotationVoid(domain.QuotationVoidSpec{
		QuotationID: command.QuotationID, Tenant: command.Tenant, Reason: command.Reason, VoidedBy: command.VoidedBy, VoidedAt: command.VoidedAt,
	})
	return application.VoidQuotationResult{Outcome: application.QuotationVoidRecorded, Conclusion: "已作废", Void: void}, err
}
