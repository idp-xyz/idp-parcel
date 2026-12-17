package visibilityhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
)

// MaterialReceiptRegistrationIntake 把一次已认证的请求翻译成材料收讫登记命令。按核资格那一种运营决定认证：收没收到材料直接
// 决定资格核得过核不过，经手人取认证结果，不收自报。受控登记命令 claim-material-receipt 走自己的批文（registrationjson）。
type MaterialReceiptRegistrationIntake interface {
	IntakeMaterialReceiptRegistration(
		ctx context.Context,
		request *http.Request,
	) (application.RegisterMaterialReceiptCommand, error)
}

// MaterialReceiptRevocationIntake 同上，翻译收讫撤销（claim-material-receipt-revocation）。
type MaterialReceiptRevocationIntake interface {
	IntakeMaterialReceiptRevocation(
		ctx context.Context,
		request *http.Request,
	) (application.RevokeMaterialReceiptCommand, error)
}

// MaterialReceiptRegistrar 是收讫登记端点转交的编排；事务边界在编排侧。
type MaterialReceiptRegistrar interface {
	Handle(ctx context.Context, command application.RegisterMaterialReceiptCommand) (application.MaterialReceiptResult, error)
}

// MaterialReceiptRevoker 是收讫撤销端点转交的编排；事务边界在编排侧。
type MaterialReceiptRevoker interface {
	Handle(ctx context.Context, command application.RevokeMaterialReceiptCommand) (application.MaterialReceiptResult, error)
}

// NewRegisterMaterialReceiptEndpoint 交回材料收讫登记的 HTTP 入口：索赔材料实物经租户的客服或作业面收到后，操作者在这里
// 登一笔收讫。它登的是事实不是规则册，答案代数随用例 MaterialReceiptOutcome：同五件重登答已在场，是续办成功不是拒绝。
func NewRegisterMaterialReceiptEndpoint(intake MaterialReceiptRegistrationIntake, registrar MaterialReceiptRegistrar) http.Handler {
	return newMaterialReceiptEndpoint(intake.IntakeMaterialReceiptRegistration, registrar.Handle)
}

// NewRevokeMaterialReceiptEndpoint 交回收讫撤销的 HTTP 入口。五件全键指名的收讫行不在册时答 RECEIPT_NOT_FOUND。
func NewRevokeMaterialReceiptEndpoint(intake MaterialReceiptRevocationIntake, revoker MaterialReceiptRevoker) http.Handler {
	return newMaterialReceiptEndpoint(intake.IntakeMaterialReceiptRevocation, revoker.Handle)
}

// newMaterialReceiptEndpoint 是收讫两口共用的端点体。方法门与 Intake 分流同其余运营决定口，答案转写随目录登记那一套，
// 另多已在场两格。
func newMaterialReceiptEndpoint[Command any](
	intake func(context.Context, *http.Request) (Command, error),
	handle func(context.Context, Command) (application.MaterialReceiptResult, error),
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake(request.Context(), request)
		if err != nil {
			writeCaseDecisionIntakeProblem(response, err)
			return
		}
		result, err := handle(request.Context(), command)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeMaterialReceiptAnswer(response, result)
	})
}

// writeMaterialReceiptAnswer 逐名转写。真正落了库的两格答 201；已在场两格答 200——本次没有写入，重放同一份是续办；拒绝
// 也答 200，判据同目录登记：缺件与无从撤销是登记册对这一笔的判断，不是请求构造不出命令。
func writeMaterialReceiptAnswer(response http.ResponseWriter, result application.MaterialReceiptResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	switch result.Outcome() {
	case application.MaterialReceiptRegistered, application.MaterialReceiptRevoked:
		writeJSON(response, http.StatusCreated, catalogRegistrationResponse{Outcome: outcome})
	case application.MaterialReceiptRefused:
		reason := result.RefusalReason().String()
		if reason == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedRefusalReason)
			return
		}
		writeJSON(response, http.StatusOK, catalogRegistrationResponse{Outcome: outcome, RefusalReason: reason})
	default:
		writeJSON(response, http.StatusOK, catalogRegistrationResponse{Outcome: outcome})
	}
}
