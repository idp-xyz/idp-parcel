package tfhttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

// 本文件是人工登记交接那一口（`/transport-fulfillment-handover-manual-entries`，dox/decisions.md「产品形态」）。一张交接单写的是
// 一次交接交出去的所有货：谁交给谁、什么时候、凭什么、进哪一段是整张单的，货是一串。所以这一口收一张单、逐件登：每件货各走设备口
// 背后的同一条编排、各成一笔事务，一件登不成不拖累别的件。交接册上仍是一件一行，同一张单的各件共用交接范围与交接版本——册的键里有
// 货，共用不会撞。

// ManualHandoverObjectLimit 是一次请求最多带几件。更大的单由调用方照同一组范围与版本分几次送，落到册上是同一张单。
const ManualHandoverObjectLimit = 200

// manualHandoverSheetPayload 是一张交接单：表头就是交接首登的线格式，货在 objects 里，另加所凭原件。
type manualHandoverSheetPayload struct {
	HandoverRegistrationPayload
	Objects          []string `json:"objects"`
	OriginalDocument string   `json:"originalDocument"`
}

// ManualHandoverSheetIntake 是人工登记交接那一口的 Intake：交回整张单的各件命令，租户与录入人取认证结果。
type ManualHandoverSheetIntake interface {
	IntakeManualHandoverSheet(ctx context.Context, request *http.Request) ([]application.RegisterTransportHandoverCommand, error)
}

// IntakeManualHandoverSheet 译一张交接单。整张单的形状不对就整张不收：没列货、超过一次的上限、有空着的或重复的货——重复的那一件会
// 在同一次请求里先登再答已有版本，录的人看到两个答复却只有一件货。
func (manual ManualControlFactIntake) IntakeManualHandoverSheet(ctx context.Context, request *http.Request) ([]application.RegisterTransportHandoverCommand, error) {
	var payload manualHandoverSheetPayload
	operator, err := manual.entrant(ctx, request, &payload)
	if err != nil {
		return nil, err
	}
	if err := originalRequired(payload.OriginalDocument); err != nil {
		return nil, err
	}
	if payload.Object != "" {
		return nil, fmt.Errorf("%w: a manual handover lists its goods in objects, not object", ErrMalformedRequest)
	}
	if len(payload.Objects) == 0 || len(payload.Objects) > ManualHandoverObjectLimit {
		return nil, fmt.Errorf("%w: objects must carry 1 to %d items", ErrMalformedRequest, ManualHandoverObjectLimit)
	}
	header, err := payload.HandoverRegistrationPayload.Command(operator.Tenant)
	if err != nil {
		return nil, err
	}
	header.EnteredBy, header.Original = operator.Operator, payload.OriginalDocument
	listed := make(map[string]bool, len(payload.Objects))
	commands := make([]application.RegisterTransportHandoverCommand, 0, len(payload.Objects))
	for index, raw := range payload.Objects {
		object := strings.TrimSpace(raw)
		if object == "" {
			return nil, fmt.Errorf("%w: objects[%d] is blank", ErrMalformedRequest, index)
		}
		if listed[object] {
			return nil, fmt.Errorf("%w: objects[%d] repeats a listed item", ErrMalformedRequest, index)
		}
		listed[object] = true
		command := header
		command.Object = object
		commands = append(commands, command)
	}
	return commands, nil
}

var errManualHandoverSheetNotProcessed = errors.New("tf http: no item of the manual handover sheet formed an answer")

// manualHandoverEntryAnswer 是单上一件货的答复：单件口的响应原样，加它在单上的次序。answerNotFormed 说这一件没形成答案（库不通），
// 登没登不知道，原样再送整张单是安全的——已登的答已有版本。
type manualHandoverEntryAnswer struct {
	Index int `json:"index"`
	handoverResponse
	AnswerNotFormed bool `json:"answerNotFormed,omitempty"`
}

// manualHandoverSheetResponse 是本口的响应：各件各自的答复，加按答复名数出来的小计。outcome 恒为 ENTRIES_PROCESSED，理由同手工录入轨迹。
type manualHandoverSheetResponse struct {
	Outcome string                      `json:"outcome"`
	Counts  map[string]int              `json:"counts"`
	Entries []manualHandoverEntryAnswer `json:"entries"`
}

// NewManualHandoverSheetEndpoint 交回人工登记交接的入口。状态码只答这张单有没有被处理：处理了即 200，至少新登了一件即 201。
func NewManualHandoverSheetEndpoint(intake ManualHandoverSheetIntake, handler HandoverHandler) http.Handler {
	return commandEndpoint(func(request *http.Request) (manualHandoverSheetResponse, error, bool) {
		commands, err := intake.IntakeManualHandoverSheet(request.Context(), request)
		if err != nil {
			return manualHandoverSheetResponse{}, err, false
		}
		response := manualHandoverSheetResponse{Outcome: "ENTRIES_PROCESSED", Counts: map[string]int{}}
		for index, command := range commands {
			answer := manualHandoverEntryAnswer{Index: index}
			result, err := handler.Register(request.Context(), command)
			if err != nil || result.Outcome().String() == "" {
				answer.Outcome, answer.AnswerNotFormed = manualEntryAnswerNotFormed, true
			} else {
				answer.handoverResponse = handoverResponseOf(result)
			}
			// 没落册的那几种答复不带记录，货照送来的写：录的人要知道是单上的哪一件。
			answer.Object = command.Object
			response.Counts[answer.Outcome]++
			response.Entries = append(response.Entries, answer)
		}
		if response.Counts[manualEntryAnswerNotFormed] == len(commands) {
			return manualHandoverSheetResponse{}, errManualHandoverSheetNotProcessed, true
		}
		return response, nil, true
	}, func(writer http.ResponseWriter, response manualHandoverSheetResponse) {
		status := http.StatusOK
		if response.Counts[application.HandoverRegistered.String()] > 0 {
			status = http.StatusCreated
		}
		writeJSON(writer, status, response)
	})
}
