package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/buildinfo"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// unwiredDecisionTargets 是委托寻址读口的占位：换口那几行的答复格在寻址之前就定了，走不到它。
type unwiredDecisionTargets struct{}

func (unwiredDecisionTargets) FindOperatorDecisionTarget(context.Context, psdomain.TenantID, psdomain.ShipmentRequestID) (psports.OperatorDecisionTarget, bool, error) {
	return psports.OperatorDecisionTarget{}, false, errors.New("unwired: operator decision target lookup")
}

// FindCurrentAcceptedByParcel 是受控关闭与重开按包裹寻址那一口的占位，理由同上。
func (unwiredDecisionTargets) FindCurrentAcceptedByParcel(context.Context, psdomain.TenantID, psdomain.DeclaredParcelID) (psdomain.CurrentAcceptedParcelTarget, bool, error) {
	return psdomain.CurrentAcceptedParcelTarget{}, false, errors.New("unwired: current accepted parcel target lookup")
}

// 面单经办按件寻址的三口同样是占位：这些用例里的操作者看得见全部客户，Intake 不问它们。
func (unwiredDecisionTargets) FindLabelTransactionParcelOwners(context.Context, psdomain.TenantID, psdomain.LabelTransactionID) ([]psports.LabelParcelOwner, error) {
	return nil, errors.New("unwired: label transaction parcel owners")
}

func (unwiredDecisionTargets) FindLabelManifestParcelOwners(context.Context, psdomain.TenantID, psdomain.LabelManifestID) ([]psports.LabelParcelOwner, error) {
	return nil, errors.New("unwired: label manifest parcel owners")
}

func (unwiredDecisionTargets) FindParcelOwners(context.Context, psdomain.TenantID, []psdomain.DeclaredParcelID) ([]psports.LabelParcelOwner, error) {
	return nil, errors.New("unwired: parcel owners")
}

// decisionRegister 是操作者册的替身：主体绑在 SYN-TENANT-01 上，持有 kinds 里每一种运营决定的授予，并看得见全部客户账户
// （数据可见范围不是端点门，带上不改哪个口放不放行；不带的话委托侧按委托寻址的决定一份也办不了）。
type decisionRegister struct{ kinds []accessidentity.DecisionKind }

func (register decisionRegister) FindOperator(_ context.Context, subject accessidentity.OperatorSubject) (accessidentity.OperatorStanding, bool, error) {
	binding, err := accessidentity.NewOperatorBinding(subject, "SYN-TENANT-01", "SYN-BASIS-BINDING")
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	interval, err := accessidentity.NewEffectiveInterval(time.Now().Add(-time.Hour), time.Time{})
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	var grants []accessidentity.RecordedGrant
	for index, kind := range register.kinds {
		grant, err := accessidentity.NewOperationDecisionGrant("SYN-TENANT-01", fmt.Sprintf("SYN-GRANT-%d", index), subject, kind, interval, "SYN-BASIS-GRANT")
		if err != nil {
			return accessidentity.OperatorStanding{}, false, err
		}
		recorded, err := accessidentity.NewRecordedGrant(grant, nil)
		if err != nil {
			return accessidentity.OperatorStanding{}, false, err
		}
		grants = append(grants, recorded)
	}
	visibility, err := accessidentity.NewDataVisibility(accessidentity.DataVisibilityCustomerAccount, accessidentity.DataVisibilityAll)
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	visible, err := accessidentity.NewDataVisibilityGrant("SYN-TENANT-01", "SYN-GRANT-CUSTOMERS", subject, visibility, interval, "SYN-BASIS-GRANT")
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	recorded, err := accessidentity.NewRecordedGrant(visible, nil)
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	grants = append(grants, recorded)
	standing, err := accessidentity.NewOperatorStanding(binding, grants)
	return standing, err == nil, err
}

// acceptingVerifier 替身核验方：带了令牌就答同一个合成操作者，没带答令牌缺失。
type acceptingVerifier struct{}

func (acceptingVerifier) VerifyOperatorCredential(_ context.Context, credential accessidentity.OperatorCredential) (accessidentity.OperatorSubject, error) {
	if credential.Token() == "" {
		return accessidentity.OperatorSubject{}, accessidentity.ErrCredentialRejected
	}
	return accessidentity.NewOperatorSubject("https://id.syn.example/dex", "SYN-OPERATOR-01")
}

// unconfiguredOperatorDecisions 是发行方参数未设时的运营决定 Intake：与生产装配在未配置环境里的那一套同形。
func unconfiguredOperatorDecisions() operatorDecisionIntakes {
	decisions, err := buildOperatorDecisionIntakes(unconfiguredOperatorMinter(), unwiredDecisionTargets{}, unwiredDecisionTargets{})
	if err != nil {
		panic(err)
	}
	return decisions
}

func unconfiguredOperatorRegistries() operatorRegistryIntakes {
	registries, err := buildOperatorRegistryIntakes(unconfiguredOperatorMinter())
	if err != nil {
		panic(err)
	}
	return registries
}

func unconfiguredOperatorMinter() *accessidentity.OperatorMinter {
	minter, err := buildOperatorMinter(accessidentity.UnconfiguredOperatorCredentialVerifier{}, decisionRegister{}, admissionScopeUnset())
	if err != nil {
		panic(err)
	}
	return minter
}

// registryWriterRegister 是操作者册的替身：主体绑在 SYN-TENANT-01 上，持有登记册配置写的授予。
type registryWriterRegister struct{}

func (registryWriterRegister) FindOperator(_ context.Context, subject accessidentity.OperatorSubject) (accessidentity.OperatorStanding, bool, error) {
	binding, err := accessidentity.NewOperatorBinding(subject, "SYN-TENANT-01", "SYN-BASIS-BINDING")
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	interval, err := accessidentity.NewEffectiveInterval(time.Now().Add(-time.Hour), time.Time{})
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	grant, err := accessidentity.NewOperatorGrant("SYN-TENANT-01", "SYN-GRANT-WRITE", subject, accessidentity.CapabilityRegistryConfigurationWrite, interval, "SYN-BASIS-GRANT")
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	recorded, err := accessidentity.NewRecordedGrant(grant, nil)
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	standing, err := accessidentity.NewOperatorStanding(binding, []accessidentity.RecordedGrant{recorded})
	return standing, err == nil, err
}

// swappedRegistryFaces 由登记处导出：挂操作者渠道「登记册配置写」能力面、经共享渠道的写行（POST）。同族的读行（草稿查阅、
// 发布词表）只答 GET，各自的特性测试另证。
func swappedRegistryFaces() []string {
	return declaredPatterns(func(line endpointLine) bool {
		return line.face.family == faceRegistryWrite && line.method == http.MethodPost && !line.ownIntake
	})
}

// failingRegister 是读不动的操作者册；readerRegister 只有查阅授予、没有登记写授予。
type failingRegister struct{}

func (failingRegister) FindOperator(context.Context, accessidentity.OperatorSubject) (accessidentity.OperatorStanding, bool, error) {
	return accessidentity.OperatorStanding{}, false, errors.New("operator register unreachable")
}

type readerRegister struct{}

func (readerRegister) FindOperator(_ context.Context, subject accessidentity.OperatorSubject) (accessidentity.OperatorStanding, bool, error) {
	binding, err := accessidentity.NewOperatorBinding(subject, "SYN-TENANT-01", "SYN-BASIS-BINDING")
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	interval, err := accessidentity.NewEffectiveInterval(time.Now().Add(-time.Hour), time.Time{})
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	grant, err := accessidentity.NewOperatorGrant("SYN-TENANT-01", "SYN-GRANT-READ", subject, accessidentity.CapabilityMasterDataAndOperationsRead, interval, "SYN-BASIS-GRANT")
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	recorded, err := accessidentity.NewRecordedGrant(grant, nil)
	if err != nil {
		return accessidentity.OperatorStanding{}, false, err
	}
	standing, err := accessidentity.NewOperatorStanding(binding, []accessidentity.RecordedGrant{recorded})
	return standing, err == nil, err
}

func TestSwappedRegistryFacesMapTheRefusalAndDependencyGrades(t *testing.T) {
	registers := map[string]struct {
		register accessidentity.OperatorRegistry
		status   int
		code     string
	}{
		"read grant only":  {readerRegister{}, http.StatusForbidden, "OPERATOR_NOT_GRANTED"},
		"register is down": {failingRegister{}, http.StatusServiceUnavailable, "IDENTITY_DEPENDENCY_UNAVAILABLE"},
	}
	for name, testCase := range registers {
		minter, err := buildOperatorMinter(acceptingVerifier{}, testCase.register, admissionScopeUnset())
		if err != nil {
			t.Fatal(err)
		}
		registries, err := buildOperatorRegistryIntakes(minter)
		if err != nil {
			t.Fatal(err)
		}
		router := httpapi.NewWithEndpoints(buildinfo.Info{}, assembleUnwiredBusinessEndpointsWithOperatorIntakes(unconfiguredOperatorDecisions(), registries, unconfiguredIntegrationClientIntakes(), nil, nil, nil, nil))
		for _, pattern := range swappedRegistryFaces() {
			request := httptest.NewRequest(http.MethodPost, pattern, strings.NewReader(`{}`))
			request.Header.Set("Authorization", "Bearer presented.operator.token")
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			if response.Code != testCase.status || problemCode(t, response) != testCase.code {
				t.Fatalf("%s, %s: answer = %d %q, want %d %q", pattern, name, response.Code, problemCode(t, response), testCase.status, testCase.code)
			}
		}
	}
}

func TestSwappedRegistryFacesAnswerFromTheOperatorChannel(t *testing.T) {
	minter, err := buildOperatorMinter(acceptingVerifier{}, registryWriterRegister{}, admissionScopeUnset())
	if err != nil {
		t.Fatal(err)
	}
	registries, err := buildOperatorRegistryIntakes(minter)
	if err != nil {
		t.Fatal(err)
	}
	router := httpapi.NewWithEndpoints(buildinfo.Info{}, assembleUnwiredBusinessEndpointsWithOperatorIntakes(unconfiguredOperatorDecisions(), registries, unconfiguredIntegrationClientIntakes(), nil, nil, nil, nil))

	for _, pattern := range swappedRegistryFaces() {
		cases := map[string]struct {
			token  string
			status int
			code   string
		}{
			"no bearer token": {"", http.StatusUnauthorized, "OPERATOR_CREDENTIAL_REJECTED"},
			// 授予齐备：认证过了才走到译装，批文自报租户在那里被拒——租户只从信封来。
			"granted, tenant self-reported": {"presented.operator.token", http.StatusBadRequest, "MALFORMED_REQUEST"},
		}
		for name, testCase := range cases {
			request := httptest.NewRequest(http.MethodPost, pattern, strings.NewReader(`{"tenantId": "SYN-TENANT-02"}`))
			if testCase.token != "" {
				request.Header.Set("Authorization", "Bearer "+testCase.token)
			}
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			if response.Code != testCase.status {
				t.Fatalf("%s, %s: status = %d, want %d", pattern, name, response.Code, testCase.status)
			}
			if got := problemCode(t, response); got != testCase.code {
				t.Fatalf("%s, %s: code = %q, want %q", pattern, name, got, testCase.code)
			}
		}
	}
}

// swappedDecisionFaces 由登记处导出：挂操作者渠道「运营决定」能力面的各口及各自认的决定种类（一口可以按载荷认几种）。
func swappedDecisionFaces() map[string][]accessidentity.DecisionKind {
	faces := map[string][]accessidentity.DecisionKind{}
	for pattern, line := range declaredEndpointLines() {
		if line.face.family == faceOperationDecision && !line.ownIntake {
			faces[pattern] = line.face.decisionKinds()
		}
	}
	return faces
}

// Covers: 票 operator-channel/15 完成判据「无此决定种类的授予」那一格——授予按决定种类各自成立：持有别的每一种
// 运营决定、唯独没有这一口那一种的操作者，在这一口答 403 OPERATOR_NOT_GRANTED，走不到准入范围那一格，也不进编排。
func TestSwappedDecisionFacesRefuseAGrantOfAnotherDecisionKind(t *testing.T) {
	decisionFaces := swappedDecisionFaces()
	for pattern, kinds := range decisionFaces {
		var others []accessidentity.DecisionKind
		for _, otherKinds := range decisionFaces {
			for _, other := range otherKinds {
				if !slices.Contains(kinds, other) && !slices.Contains(others, other) {
					others = append(others, other)
				}
			}
		}
		kind := kinds
		minter, err := buildOperatorMinter(acceptingVerifier{}, decisionRegister{kinds: others}, admissionScopeUnset())
		if err != nil {
			t.Fatal(err)
		}
		decisions, err := buildOperatorDecisionIntakes(minter, unwiredDecisionTargets{}, unwiredDecisionTargets{})
		if err != nil {
			t.Fatal(err)
		}
		router := httpapi.NewWithEndpoints(buildinfo.Info{}, assembleUnwiredBusinessEndpointsWithOperatorIntakes(decisions, unconfiguredOperatorRegistries(), unconfiguredIntegrationClientIntakes(), nil, nil, nil, nil))
		request := httptest.NewRequest(http.MethodPost, pattern, strings.NewReader(`{}`))
		request.Header.Set("Authorization", "Bearer presented.operator.token")
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		if response.Code != http.StatusForbidden || problemCode(t, response) != "OPERATOR_NOT_GRANTED" {
			t.Fatalf("%s 只缺 %s 的授予：答 %d %q，want 403 OPERATOR_NOT_GRANTED", pattern, kind, response.Code, problemCode(t, response))
		}
		assertNoOutcome(t, response, pattern)
	}
}

// Covers: ADR-0357 决定二、五——一口按载荷认几种决定时（供应商账单审核口），只持其中任一种的人都过得了授予那一格：准入对照没登时
// 停在准入范围外（403 OUTSIDE_ADMISSION_SCOPE），不答未授予。一种都不持的那一格由 TestSwappedDecisionFacesRefuseAGrantOfAnotherDecisionKind 钉。
func TestDecisionFacesOfSeveralKindsAdmitEitherKind(t *testing.T) {
	several := 0
	for pattern, kinds := range swappedDecisionFaces() {
		if len(kinds) < 2 {
			continue
		}
		several++
		for _, kind := range kinds {
			minter, err := buildOperatorMinter(acceptingVerifier{}, decisionRegister{kinds: []accessidentity.DecisionKind{kind}}, admissionScopeUnset())
			if err != nil {
				t.Fatal(err)
			}
			decisions, err := buildOperatorDecisionIntakes(minter, unwiredDecisionTargets{}, unwiredDecisionTargets{})
			if err != nil {
				t.Fatal(err)
			}
			router := httpapi.NewWithEndpoints(buildinfo.Info{}, assembleUnwiredBusinessEndpointsWithOperatorIntakes(decisions, unconfiguredOperatorRegistries(), unconfiguredIntegrationClientIntakes(), nil, nil, nil, nil))
			request := httptest.NewRequest(http.MethodPost, pattern, strings.NewReader(`{}`))
			request.Header.Set("Authorization", "Bearer presented.operator.token")
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			if response.Code != http.StatusForbidden || problemCode(t, response) != "OUTSIDE_ADMISSION_SCOPE" {
				t.Fatalf("%s 只持 %s：答 %d %q，want 403 OUTSIDE_ADMISSION_SCOPE（过了授予那一格）", pattern, kind, response.Code, problemCode(t, response))
			}
		}
	}
	if several == 0 {
		t.Fatal("没有一口按载荷认几种决定——供应商账单审核口的声明丢了")
	}
}

func TestSwappedDecisionFacesAnswerFromTheOperatorChannel(t *testing.T) {
	decisionFaces := swappedDecisionFaces()
	var kinds []accessidentity.DecisionKind
	for _, faceKinds := range decisionFaces {
		kinds = append(kinds, faceKinds...)
	}
	minter, err := buildOperatorMinter(acceptingVerifier{}, decisionRegister{kinds: kinds}, admissionScopeUnset())
	if err != nil {
		t.Fatal(err)
	}
	decisions, err := buildOperatorDecisionIntakes(minter, unwiredDecisionTargets{}, unwiredDecisionTargets{})
	if err != nil {
		t.Fatal(err)
	}
	router := httpapi.NewWithEndpoints(buildinfo.Info{}, assembleUnwiredBusinessEndpointsWithOperatorIntakes(decisions, unconfiguredOperatorRegistries(), unconfiguredIntegrationClientIntakes(), nil, nil, nil, nil))

	for pattern := range decisionFaces {
		cases := map[string]struct {
			token  string
			status int
			code   string
		}{
			// 没带令牌：操作者渠道的「需要登录」格，未换口时这里是 403 未配置。
			"no bearer token": {"", http.StatusUnauthorized, "OPERATOR_CREDENTIAL_REJECTED"},
			// 授予齐备但租户的准入对照没登：首个租户登记区间之前，生产上就停在这一格（ADR-0149 越权风险点 3）。
			"granted, admission not registered": {"presented.operator.token", http.StatusForbidden, "OUTSIDE_ADMISSION_SCOPE"},
		}
		for name, testCase := range cases {
			request := httptest.NewRequest(http.MethodPost, pattern, strings.NewReader(`{}`))
			if testCase.token != "" {
				request.Header.Set("Authorization", "Bearer "+testCase.token)
			}
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			if response.Code != testCase.status {
				t.Fatalf("%s, %s: status = %d, want %d", pattern, name, response.Code, testCase.status)
			}
			if got := problemCode(t, response); got != testCase.code {
				t.Fatalf("%s, %s: code = %q, want %q", pattern, name, got, testCase.code)
			}
			assertNoOutcome(t, response, pattern)
		}
	}
}

func (v acceptingVerifier) VerifyInvitationRecipient(ctx context.Context, credential accessidentity.OperatorCredential) (accessidentity.OperatorSubject, string, error) {
	subject, err := v.VerifyOperatorCredential(ctx, credential)
	return subject, "member@example.invalid", err
}
