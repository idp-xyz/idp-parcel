package commercialhttp

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/png"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// Covers: 缩略图保持比例，不覆盖登记的原图；不可解码的内容不进入列表。
func TestDirectoryLogo(t *testing.T) {
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, image.NewNRGBA(image.Rect(0, 0, 248, 124))); err != nil {
		t.Fatal(err)
	}
	original := base64.StdEncoding.EncodeToString(buffer.Bytes())
	logo := &domain.ProfileLogo{MediaType: "image/png", Data: original}
	small := partyThumbnail(logo)
	if small == nil || small.Data == original || logo.Data != original {
		t.Fatal("expected independent thumbnail")
	}
	raw, err := base64.StdEncoding.DecodeString(small.Data)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(raw))
	if err != nil || cfg.Width != 56 || cfg.Height != 28 {
		t.Fatalf("%+v: %v", cfg, err)
	}
	if partyThumbnail(&domain.ProfileLogo{MediaType: "image/png", Data: "iVBORw0KGgo="}) != nil {
		t.Fatal("accepted truncated PNG")
	}
}
