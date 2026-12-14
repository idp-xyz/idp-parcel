package domain

import (
	"errors"
	"reflect"
	"testing"
)

func TestNewPartyServiceCategoriesOrdersByVocabulary(t *testing.T) {
	got, err := NewPartyServiceCategories([]string{"CUSTOMS_BROKERAGE", "END_TO_END", "AIR_LINEHAUL"})
	if err != nil {
		t.Fatalf("new service categories: %v", err)
	}
	want := []PartyServiceCategory{EndToEndService, AirLinehaulService, CustomsBrokerageService}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	if words := PartyServiceCategoryStrings(got); !reflect.DeepEqual(words, []string{"END_TO_END", "AIR_LINEHAUL", "CUSTOMS_BROKERAGE"}) {
		t.Fatalf("words %v", words)
	}
}

func TestNewPartyServiceCategoriesRefusesUnknownAndDuplicateWords(t *testing.T) {
	for name, words := range map[string][]string{
		"词表外的词": {"FREIGHT"},
		"小写":    {"last_mile"},
		"重复":    {"LAST_MILE", "LAST_MILE"},
		"空白":    {""},
	} {
		if _, err := NewPartyServiceCategories(words); !errors.Is(err, ErrInvalidBusinessPartyProfile) {
			t.Errorf("%s: got %v, want ErrInvalidBusinessPartyProfile", name, err)
		}
	}
}

func TestEmptyPartyServiceCategoriesAreNil(t *testing.T) {
	got, err := NewPartyServiceCategories(nil)
	if err != nil || got != nil {
		t.Fatalf("got %v, %v; want nil, nil", got, err)
	}
	if PartyServiceCategoryStrings(nil) != nil {
		t.Fatal("empty categories should write as nil")
	}
}

// 词表每个词只出现一次：重了的词会让分面把同一家数两遍。
func TestPartyServiceCategoryWordsAreDistinct(t *testing.T) {
	seen := map[string]bool{}
	for _, word := range PartyServiceCategoryWords() {
		if seen[word] {
			t.Fatalf("word %s appears twice", word)
		}
		seen[word] = true
	}
	if _, err := NewPartyServiceCategories(PartyServiceCategoryWords()); err != nil {
		t.Fatalf("the whole vocabulary should be accepted: %v", err)
	}
}
