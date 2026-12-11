package domain_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
)

// 补录过号码的来源文档字面量，独立于实现写下：NRS-4 比 NRS-3 多补录的号码、补录人与所凭依据三格，原样扫到的号照留在 mark。
const supplementedSourceDocumentNRS4 = `{"shape":"NRS-4","unit":"UNIT-1","mark":"WAYBILL-1","claim":"RECEIVED","evidence":"SIGN-1","refusal":"","delivered_by":"CUSTOMER-1","node":"NODE-1","occurred_at":"2026-03-05T02:11:12Z","scope_basis_kind":"","scope_basis_id":"","entered_by":"","original_document":"","supplementary_mark":"TRACK-1","supplement_recorded_by":"OPERATOR-1","supplement_basis":"CALL-LOG-1"}`

func supplementedSource(t *testing.T) domain.DeliverySource {
	t.Helper()
	unit, err := domain.NewHandlingUnitID("UNIT-1")
	if err != nil {
		t.Fatal(err)
	}
	node, err := domain.NewNodeReference("NODE-1")
	if err != nil {
		t.Fatal(err)
	}
	evidence, err := domain.NewReceptionEvidenceReference("SIGN-1")
	if err != nil {
		t.Fatal(err)
	}
	party, err := domain.NewDeliveringPartyReference("CUSTOMER-1")
	if err != nil {
		t.Fatal(err)
	}
	source := domain.DeliverySource{
		Unit: unit, Mark: "WAYBILL-1", Claim: "RECEIVED", Evidence: evidence, DeliveredBy: party, Node: node,
		OccurredAt: time.Date(2026, 3, 5, 2, 11, 12, 0, time.UTC),
	}
	supplement, err := domain.NewMarkSupplement("  TRACK-1\t", "OPERATOR-1", "CALL-LOG-1")
	if err != nil {
		t.Fatalf("补录：%v", err)
	}
	supplemented, err := source.WithSupplement(supplement)
	if err != nil {
		t.Fatalf("带上补录：%v", err)
	}
	return supplemented
}

// Covers: node-operations「补录货物上的号码」的来源形状——带补录写 NRS-4，原样扫到的号照留，补录的号去两端空白，读回逐格相同；
// 身份核对此刻该问的号是补录的那个。
func TestASupplementedSourceKeepsTheScannedMarkAndAsksWithTheSupplement(t *testing.T) {
	source := supplementedSource(t)
	document, err := domain.CanonicalizeDeliverySource(source)
	if err != nil {
		t.Fatalf("规范化：%v", err)
	}
	if string(document) != supplementedSourceDocumentNRS4 {
		t.Fatalf("文档 =\n%s\nwant\n%s", document, supplementedSourceDocumentNRS4)
	}
	parsed, err := domain.ParseDeliverySource(document)
	if err != nil {
		t.Fatalf("读回：%v", err)
	}
	if parsed != source {
		t.Fatalf("读回 = %+v, want %+v", parsed, source)
	}
	if parsed.Mark != "WAYBILL-1" || parsed.EffectiveMark() != "TRACK-1" {
		t.Fatalf("原号 %q、此刻该问的号 %q, want WAYBILL-1 与 TRACK-1", parsed.Mark, parsed.EffectiveMark())
	}
}

// Covers: 没补录的来源照写 NRS-3、此刻该问的就是原样扫到的号；旧形状一律读作没补录。
func TestAnUnsupplementedSourceStaysNRS3(t *testing.T) {
	source := supplementedSource(t)
	source.Supplement = domain.MarkSupplement{}
	document, err := domain.CanonicalizeDeliverySource(source)
	if err != nil {
		t.Fatalf("规范化：%v", err)
	}
	if !strings.Contains(string(document), `"shape":"NRS-3"`) || strings.Contains(string(document), "supplementary_mark") {
		t.Fatalf("没补录的文档 = %s, want NRS-3 且不带补录键", document)
	}
	parsed, err := domain.ParseDeliverySource(document)
	if err != nil {
		t.Fatalf("读回：%v", err)
	}
	if parsed.Supplement.Present() || parsed.EffectiveMark() != "WAYBILL-1" {
		t.Fatalf("读回 = %+v, want 没补录、按原号问", parsed)
	}
}

// Covers: 补录三格成套——缺号码（空白也算缺）、补录人或所凭依据的都不收；NRS-4 文档里补录缺一格就拒，不读成「没补录」。
func TestAHalfSupplementIsRefused(t *testing.T) {
	for name, args := range map[string][3]string{
		"号码只有空白": {" \t", "OPERATOR-1", "CALL-LOG-1"},
		"没有补录人":  {"TRACK-1", "", "CALL-LOG-1"},
		"没有所凭依据": {"TRACK-1", "OPERATOR-1", " "},
	} {
		if _, err := domain.NewMarkSupplement(args[0], args[1], args[2]); !errors.Is(err, domain.ErrInvalidMarkSupplement) {
			t.Fatalf("%s：err = %v, want ErrInvalidMarkSupplement", name, err)
		}
	}
	if _, err := supplementedSource(t).WithSupplement(domain.MarkSupplement{Mark: "TRACK-2"}); !errors.Is(err, domain.ErrInvalidMarkSupplement) {
		t.Fatalf("带上半份补录 err = %v", err)
	}
	half := strings.Replace(supplementedSourceDocumentNRS4, `"supplement_basis":"CALL-LOG-1"`, `"supplement_basis":""`, 1)
	if _, err := domain.ParseDeliverySource([]byte(half)); !errors.Is(err, domain.ErrInvalidDeliverySource) {
		t.Fatalf("补录缺一格的 NRS-4 err = %v, want ErrInvalidDeliverySource", err)
	}
	bare := strings.Replace(refusalSourceDocumentNRS3, `"shape":"NRS-3"`, `"shape":"NRS-4"`, 1)
	if _, err := domain.ParseDeliverySource([]byte(bare)); !errors.Is(err, domain.ErrInvalidDeliverySource) {
		t.Fatalf("不带补录键的 NRS-4 err = %v, want ErrInvalidDeliverySource", err)
	}
}
