package shipmenthttp_test

import (
	"context"
	"errors"
	"testing"
	"time"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// 钉运单代录的补充口（dox/decisions.md「运单代录」）：载荷只带改的那几格，没提到的取委托当前提交版本自己存着的原值。

type storedRequests struct {
	request domain.ShipmentRequest
	missing bool
	err     error
}

func (double storedRequests) FindBySourceIdentity(context.Context, domain.SourceIdentity) (domain.ShipmentRequest, bool, error) {
	return double.request, !double.missing && double.err == nil, double.err
}

func must[T any](t *testing.T, build func(string) (T, error), raw string) T {
	t.Helper()
	value, err := build(raw)
	if err != nil {
		t.Fatalf("%q: %v", raw, err)
	}
	return value
}

// submittedRequestAwaitingSupplement 真经领域立一份`已提交`的委托：两件包裹，第一件报了毛重与外廓、第二件什么都没报；
// 寄件报了国家与邮编，收件只报了国家；服务产品与平台货件报了，第一件带箱标号。
func submittedRequestAwaitingSupplement(t *testing.T) domain.ShipmentRequest {
	t.Helper()
	at := time.Date(2026, 12, 1, 6, 0, 0, 0, time.UTC)
	identity, err := domain.NewSourceIdentity(
		must(t, domain.NewTenantID, decisionTenant), must(t, domain.NewCustomerAccountID, "SYN-ACCOUNT-01"),
		must(t, domain.NewSource, "SYN-SOURCE"), must(t, domain.NewSourceRequestKey, "SYN-KEY-01"))
	if err != nil {
		t.Fatal(err)
	}
	fingerprint, err := domain.NewSourceSubmissionFingerprint(identity, must(t, domain.NewPayloadDigest, "digest-1"), at, at.Add(time.Second))
	if err != nil {
		t.Fatal(err)
	}
	first, second := must(t, domain.NewDeclaredParcelID, "DPCL-1"), must(t, domain.NewDeclaredParcelID, "DPCL-2")
	members := []domain.DeclaredParcelID{first, second}
	candidate, err := domain.NewSubmissionCandidate(fingerprint, must(t, domain.NewSubmissionBatchID, "batch-1"),
		must(t, domain.NewShipmentRequestID, "SHR-1"), members)
	if err != nil {
		t.Fatal(err)
	}
	scope, err := domain.NewAdmissionScope(must(t, domain.NewAdmissionScopeReference, "scope-ref-1"), must(t, domain.NewAdmissionScopeDigest, "scope-1"))
	if err != nil {
		t.Fatal(err)
	}
	validity, err := domain.NewOwnershipValidityInterval(at.Add(-48*time.Hour), at.Add(48*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	ownership, err := domain.NewProductionOwnershipDecision(domain.ProductionOwnershipDecisionSpec{
		DecisionID: must(t, domain.NewProductionOwnershipDecisionID, "decision-1"), Scope: scope,
		Authority: domain.ProductionAuthorityIDPParcel, AdmissionControl: domain.AdmissionControlOpen,
		RuleVersion: must(t, domain.NewProductionOwnershipRuleVersion, "rule-1"), AsOf: at, Validity: validity,
		Revision: must(t, domain.NewProductionOwnershipRevision, "rev-1"), DecisionAt: at,
	})
	if err != nil {
		t.Fatal(err)
	}
	gate, err := domain.EvaluateFutureSubmissionGate(ownership, scope.Digest(), must(t, domain.NewProductionOwnershipRevision, "rev-1"), at)
	if err != nil {
		t.Fatal(err)
	}

	entries := func(values map[string]string) []domain.CanonicalContentEntry {
		list := make([]domain.CanonicalContentEntry, 0, len(values))
		for name, value := range values {
			entry, err := domain.NewCanonicalContentEntry(name, value)
			if err != nil {
				t.Fatal(err)
			}
			list = append(list, entry)
		}
		return list
	}
	sender, delivery := domain.SenderPlaceDataGroup(), domain.DeliveryPlaceDataGroup()
	canonical, err := domain.CanonicalizeSubmission(domain.SubmissionPayloadSpec{
		RequestReference:  must(t, domain.NewShipmentRequestID, "SYN-CUSTOMER-REF-1"),
		DeclaredParcelIDs: members,
		Scope: entries(map[string]string{
			domain.AddressElementEntryName(sender, domain.CountryCodeElement):   "CN",
			domain.AddressElementEntryName(sender, domain.PostalCodeElement):    "310000",
			domain.AddressElementEntryName(delivery, domain.CountryCodeElement): "SG",
		}),
		Service: entries(map[string]string{domain.RequestedServiceProductEntryName: "SYN-PROD-EXPRESS"}),
	})
	if err != nil {
		t.Fatal(err)
	}
	weight, err := domain.NewDeclaredWeight(must(t, domain.NewMeasurementValue, "1.50"), must(t, domain.NewMeasurementUnitReference, "KG"))
	if err != nil {
		t.Fatal(err)
	}
	dimensions, err := domain.NewDeclaredDimensions(must(t, domain.NewMeasurementValue, "20"), must(t, domain.NewMeasurementValue, "15"),
		must(t, domain.NewMeasurementValue, "10"), must(t, domain.NewMeasurementUnitReference, "CM"))
	if err != nil {
		t.Fatal(err)
	}
	measurement, err := domain.NewDeclaredMeasurement(weight, dimensions)
	if err != nil {
		t.Fatal(err)
	}
	profile, err := domain.NewDeclaredParcelProfile(first, measurement)
	if err != nil {
		t.Fatal(err)
	}
	shipment, err := domain.DeclarePlatformShipment("AMAZON", must(t, domain.NewExternalIdentifierNumber, "SYN-FBA-0001"), "")
	if err != nil {
		t.Fatal(err)
	}
	label, err := domain.DeclarePlatformBoxLabel(first, must(t, domain.NewExternalIdentifierNumber, "SYN-FBA-0001U000001"))
	if err != nil {
		t.Fatal(err)
	}
	request, err := domain.SubmitShipmentRequest(domain.SubmitShipmentRequestSpec{
		Candidate: candidate, Gate: gate, VersionID: must(t, domain.NewSubmissionVersionID, "SYN-VERSION-01"),
		TaskID: must(t, domain.NewAcceptanceDecisionTaskID, "task-1"), SubmittedAt: at,
		Profiles: []domain.DeclaredParcelProfile{profile}, Elements: canonical.DeclaredElements(),
		RequestedProduct: canonical.RequestedServiceProduct(),
		PlatformShipment: shipment, PlatformBoxLabels: []domain.PlatformBoxLabelDeclaration{label},
	})
	if err != nil {
		t.Fatalf("立委托：%v", err)
	}
	return request
}

func onBehalfSupplementIntake(t *testing.T, requests shipmenthttp.CurrentDeclarationSource) *shipmenthttp.OnBehalfSupplementIntake {
	t.Helper()
	intake, err := shipmenthttp.NewOnBehalfSupplementIntake(decisionAuthenticator{}, decisionTargets{}, requests, onBehalfClock{})
	if err != nil {
		t.Fatal(err)
	}
	return intake
}

func elementOf(t *testing.T, elements domain.DeclaredAddressElements, group domain.SourceDataGroupReference, name domain.AddressElementName) string {
	t.Helper()
	value, declared := elements.InGroup(group).Value(name)
	if !declared {
		return "<没报>"
	}
	return value
}

// Covers: 代录补充只带改的格——收件邮编与第二件的毛重是补的；寄件邮编、两段的国家、第一件的毛重与外廓、服务产品、平台货件
// 与第一件的箱标号一个字不动地带进新版本。命令指名委托原提交的来源身份与载荷带的基准；补充请求自己的来源身份是固定的代录
// 来源、委托的客户账户、按委托加基准铸的键；留痕是补充这一种，带代录人与去掉首尾空白的原件。
func TestAnOnBehalfSupplementCarriesTheStoredDeclarationAndOverlaysWhatWasNamed(t *testing.T) {
	stored := submittedRequestAwaitingSupplement(t)
	intake := onBehalfSupplementIntake(t, storedRequests{request: stored})
	body := `{"shipmentRequestId":"SHR-1","basisSubmissionVersionId":"SYN-VERSION-01","original":"  SYN-TICKET-9  ",
		"recipient":{"postalCode":"018000"},
		"parcels":[{"parcelId":"DPCL-2","declaredWeightValue":"0.80","declaredWeightUnit":"KG","platformBoxLabel":"SYN-FBA-0001U000002"}]}`
	command, record, err := intake.IntakeSupplementOnBehalf(t.Context(), onBehalfRequest("token", body))
	if err != nil {
		t.Fatalf("代录补充：%v", err)
	}
	if command.Identity.RequestKey().String() != "SYN-KEY-01" || command.ShipmentRequestID.String() != "SHR-1" ||
		command.BasisVersion.String() != "SYN-VERSION-01" {
		t.Fatalf("命令没指名委托原提交的来源身份与基准：%+v", command)
	}
	own := command.SupplementIdentity
	if own.TenantID().String() != decisionTenant || own.CustomerAccountID().String() != "SYN-ACCOUNT-01" ||
		own.Source().String() != shipmenthttp.OnBehalfSubmissionSource ||
		own.RequestKey().String() != "supplement-on-behalf:SHR-1:SYN-VERSION-01" {
		t.Fatalf("补充请求自己的来源身份 = %+v", own)
	}

	sender, delivery := domain.SenderPlaceDataGroup(), domain.DeliveryPlaceDataGroup()
	for name, probe := range map[string]struct{ got, want string }{
		"收件邮编（补的）": {elementOf(t, command.DeclaredElements, delivery, domain.PostalCodeElement), "018000"},
		"收件国家（原值）": {elementOf(t, command.DeclaredElements, delivery, domain.CountryCodeElement), "SG"},
		"寄件邮编（原值）": {elementOf(t, command.DeclaredElements, sender, domain.PostalCodeElement), "310000"},
		"寄件国家（原值）": {elementOf(t, command.DeclaredElements, sender, domain.CountryCodeElement), "CN"},
		"收件城市（没报）": {elementOf(t, command.DeclaredElements, delivery, domain.CityElement), "<没报>"},
		"服务产品（原值）": {command.RequestedServiceProduct.String(), "SYN-PROD-EXPRESS"},
	} {
		if probe.got != probe.want {
			t.Errorf("%s = %q, want %q", name, probe.got, probe.want)
		}
	}

	if len(command.DeclaredParcelIDs) != 2 || len(command.DeclaredProfiles) != 2 {
		t.Fatalf("成员 %d 件、画像 %d 份，want 2 / 2", len(command.DeclaredParcelIDs), len(command.DeclaredProfiles))
	}
	first, second := command.DeclaredProfiles[0].Measurement(), command.DeclaredProfiles[1].Measurement()
	firstDimensions, declared := first.Dimensions()
	if first.Weight().Value().String() != "1.50" || !declared || firstDimensions.Length().String() != "20" {
		t.Fatalf("第一件的毛重与外廓被动了：%+v", first)
	}
	if _, declared := second.Dimensions(); second.Weight().Value().String() != "0.80" || second.Weight().Unit().String() != "KG" || declared {
		t.Fatalf("第二件 = %+v，want 0.80 KG、没有外廓", second)
	}
	if !command.PlatformShipment.Declared() || command.PlatformShipment.ShipmentNumber().String() != "SYN-FBA-0001" {
		t.Fatalf("平台货件被动了：%+v", command.PlatformShipment)
	}
	if len(command.PlatformBoxLabels) != 2 || command.PlatformBoxLabels[0].Number().String() != "SYN-FBA-0001U000001" ||
		command.PlatformBoxLabels[1].Number().String() != "SYN-FBA-0001U000002" {
		t.Fatalf("箱标号 = %+v，want 第一件原号、第二件补的号", command.PlatformBoxLabels)
	}

	if record.Kind != domain.OnBehalfSupplement || record.RecordedBy != decisionOperator || record.Original != "SYN-TICKET-9" ||
		record.RequestKey != "supplement-on-behalf:SHR-1:SYN-VERSION-01" || record.Parcel != "" ||
		record.ShipmentRequestID.String() != "SHR-1" || record.CustomerAccount.String() != "SYN-ACCOUNT-01" {
		t.Fatalf("留痕 = %+v", record)
	}

	// 同一份载荷再来一次摘要相同（重放）；换一格内容摘要就变（同一把键下是来源冲突）。
	again, _, err := intake.IntakeSupplementOnBehalf(t.Context(), onBehalfRequest("token", body))
	if err != nil || again.PayloadDigest != command.PayloadDigest {
		t.Fatalf("重放的摘要 = %v（%v），want 与第一次相同", again.PayloadDigest, err)
	}
	other, _, err := intake.IntakeSupplementOnBehalf(t.Context(), onBehalfRequest("token",
		`{"shipmentRequestId":"SHR-1","basisSubmissionVersionId":"SYN-VERSION-01","original":"SYN-TICKET-9","recipient":{"postalCode":"018001"}}`))
	if err != nil || other.PayloadDigest == command.PayloadDigest {
		t.Fatalf("换了内容摘要没变（%v）", err)
	}
}

// Covers: 平台货件带了就整段换，箱标号没提到的留着；毛重的值与单位是一组，带一格就整组换。
func TestAnOnBehalfSupplementReplacesThePlatformShipmentAndWholeMeasurementGroups(t *testing.T) {
	intake := onBehalfSupplementIntake(t, storedRequests{request: submittedRequestAwaitingSupplement(t)})
	command, _, err := intake.IntakeSupplementOnBehalf(t.Context(), onBehalfRequest("token",
		`{"shipmentRequestId":"SHR-1","basisSubmissionVersionId":"SYN-VERSION-01","original":"O",
		  "platformShipment":{"platform":"AMAZON","shipmentId":"SYN-FBA-0002","referenceId":"SYN-REF-2"},
		  "parcels":[{"parcelId":"DPCL-1","declaredWeightValue":"2.00","declaredWeightUnit":"LB"}]}`))
	if err != nil {
		t.Fatalf("代录补充：%v", err)
	}
	if command.PlatformShipment.ShipmentNumber().String() != "SYN-FBA-0002" {
		t.Fatalf("平台货件 = %+v", command.PlatformShipment)
	}
	if len(command.PlatformBoxLabels) != 1 || command.PlatformBoxLabels[0].Number().String() != "SYN-FBA-0001U000001" {
		t.Fatalf("箱标号 = %+v，want 第一件原号留着", command.PlatformBoxLabels)
	}
	measurement := command.DeclaredProfiles[0].Measurement()
	dimensions, declared := measurement.Dimensions()
	if measurement.Weight().Value().String() != "2.00" || measurement.Weight().Unit().String() != "LB" || !declared || dimensions.Unit().String() != "CM" {
		t.Fatalf("第一件 = %+v，want 毛重换成 2.00 LB、外廓原样", measurement)
	}
}

// Covers: 不受理的各格——什么都没提到、没给原件、指名了不是这份委托的包裹、一件说了两次、外廓只带半截、只有外廓没有毛重、
// 没带货物明细却带装箱分配、自报代录人，都是坏载荷；没令牌、委托查不到各答各的；聚合读不回是依赖故障，不折成坏载荷。
func TestAnOnBehalfSupplementRefusesWhatItCannotStandBehind(t *testing.T) {
	stored := storedRequests{request: submittedRequestAwaitingSupplement(t)}
	intake := onBehalfSupplementIntake(t, stored)
	head := `"shipmentRequestId":"SHR-1","basisSubmissionVersionId":"SYN-VERSION-01"`
	for name, probe := range map[string]struct {
		token string
		body  string
		want  error
	}{
		"什么都没提到":   {"token", `{` + head + `,"original":"O","recipient":{"postalCode":"  "}}`, shipmenthttp.ErrMalformedRequest},
		"没给原件":     {"token", `{` + head + `,"original":" ","recipient":{"postalCode":"018000"}}`, shipmenthttp.ErrMalformedRequest},
		"没给基准":     {"token", `{"shipmentRequestId":"SHR-1","original":"O","recipient":{"postalCode":"018000"}}`, shipmenthttp.ErrMalformedRequest},
		"不是这份的包裹":  {"token", `{` + head + `,"original":"O","parcels":[{"parcelId":"DPCL-9","declaredWeightValue":"1","declaredWeightUnit":"KG"}]}`, shipmenthttp.ErrMalformedRequest},
		"一件说了两次":   {"token", `{` + head + `,"original":"O","parcels":[{"parcelId":"DPCL-2","declaredWeightValue":"1","declaredWeightUnit":"KG"},{"parcelId":"DPCL-2","declaredWeightValue":"2","declaredWeightUnit":"KG"}]}`, shipmenthttp.ErrMalformedRequest},
		"外廓只带半截":   {"token", `{` + head + `,"original":"O","parcels":[{"parcelId":"DPCL-1","declaredLength":"30"}]}`, shipmenthttp.ErrMalformedRequest},
		"只有外廓没有毛重": {"token", `{` + head + `,"original":"O","parcels":[{"parcelId":"DPCL-2","declaredLength":"30","declaredWidth":"20","declaredHeight":"10","declaredDimensionsUnit":"CM"}]}`, shipmenthttp.ErrMalformedRequest},
		"装箱没有货物明细": {"token", `{` + head + `,"original":"O","parcels":[{"parcelId":"DPCL-1","packing":[{"line":1,"quantity":"1"}]}]}`, shipmenthttp.ErrMalformedRequest},
		"自报代录人":    {"token", `{` + head + `,"original":"O","recordedBy":"mallory","recipient":{"postalCode":"018000"}}`, shipmenthttp.ErrMalformedRequest},
		"没令牌":      {"", `{` + head + `,"original":"O","recipient":{"postalCode":"018000"}}`, shipmenthttp.ErrOperatorCredentialRejected},
	} {
		if _, _, err := intake.IntakeSupplementOnBehalf(t.Context(), onBehalfRequest(probe.token, probe.body)); !errors.Is(err, probe.want) {
			t.Errorf("%s：err = %v, want %v", name, err, probe.want)
		}
	}

	body := `{` + head + `,"original":"O","recipient":{"postalCode":"018000"}}`
	missing, err := shipmenthttp.NewOnBehalfSupplementIntake(decisionAuthenticator{}, decisionTargets{missing: true}, stored, onBehalfClock{})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := missing.IntakeSupplementOnBehalf(t.Context(), onBehalfRequest("token", body)); !errors.Is(err, shipmenthttp.ErrShipmentRequestNotVisible) {
		t.Errorf("委托查不到：err = %v, want 不可见", err)
	}
	unreadable := onBehalfSupplementIntake(t, storedRequests{err: errors.New("stalled")})
	_, _, err = unreadable.IntakeSupplementOnBehalf(t.Context(), onBehalfRequest("token", body))
	if err == nil || errors.Is(err, shipmenthttp.ErrMalformedRequest) || errors.Is(err, shipmenthttp.ErrOperatorNotGranted) {
		t.Errorf("聚合读不回：err = %v, want 依赖故障", err)
	}
}
