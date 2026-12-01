package identityhttp_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	identityhttp "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/http"
)

type workScopeNameBookFake struct {
	outcome accessidentity.WorkScopeNameOutcome
	name    string
	kind    accessidentity.WorkScopeKind
	ref     string
}

func (fake *workScopeNameBookFake) SaveWorkScopeName(
	_ context.Context, _ string, scope accessidentity.WorkScope, name, _ string,
) (accessidentity.WorkScopeNameOutcome, error) {
	fake.name, fake.kind, fake.ref = name, scope.Kind(), scope.Reference()
	return fake.outcome, nil
}

func (fake *workScopeNameBookFake) ListWorkScopeNames(context.Context, string) ([]accessidentity.WorkScopeNameRow, error) {
	return nil, nil
}

func TestWorkScopeNameTrimsAndRejectsABadKind(t *testing.T) {
	book := &workScopeNameBookFake{outcome: accessidentity.WorkScopeNameRecorded}
	handler, err := identityhttp.NewRecordWorkScopeNameEndpoint(adminAuthenticatorFake{administrator: administrator(t)}, &transactorFake{}, book)
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, identityhttp.WorkScopeNamesPath, strings.NewReader(`{"kind":"OFFSITE","reference":" IDP-OFFSITE-CN-EAST ","name":" 华东场外 "}`))
	request.Header.Set("Authorization", "Bearer presented.operator.token")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusCreated || book.name != "华东场外" || book.ref != "IDP-OFFSITE-CN-EAST" || book.kind != accessidentity.WorkScopeOffsite {
		t.Fatalf("答 %d %s，记下 %s %s %q", response.Code, response.Body.String(), book.kind, book.ref, book.name)
	}

	bad := httptest.NewRequest(http.MethodPost, identityhttp.WorkScopeNamesPath, strings.NewReader(`{"kind":"YARD","reference":"X","name":"名字"}`))
	bad.Header.Set("Authorization", "Bearer presented.operator.token")
	rejected := httptest.NewRecorder()
	handler.ServeHTTP(rejected, bad)
	var problem struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rejected.Body.Bytes(), &problem); err != nil {
		t.Fatal(err)
	}
	if rejected.Code != http.StatusBadRequest || problem.Error.Code == "" {
		t.Fatalf("坏种类答 %d %s", rejected.Code, rejected.Body.String())
	}
}
