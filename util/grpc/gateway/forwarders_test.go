package gateway

import (
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestMessageMarshaler_Fields(t *testing.T) {
	val := map[string]any{
		"metadata": map[string]any{"name": "test"},
		"spec":     map[string]any{"source": map[string]any{"path": "p"}},
		"items":    []any{map[string]any{"a": 1, "b": 2}},
	}
	for query, expected := range map[string]string{
		"":                                  `{"metadata":{"name":"test"},"spec":{"source":{"path":"p"}},"items":[{"a":1,"b":2}]}`,
		"?fields=metadata.name,spec.source": `{"metadata":{"name":"test"},"spec":{"source":{"path":"p"}}}`,
		"?fields=items.b":                   `{"items":[{"b":2}]}`,
		"?fields=-metadata.name,items.a":    `{"metadata":{},"spec":{"source":{"path":"p"}},"items":[{"b":2}]}`,
	} {
		t.Run(query, func(t *testing.T) {
			m := newMarshaler(httptest.NewRequestWithContext(t.Context(), "GET", "/"+query, nil), false)
			out, err := m.Marshal(val)
			require.NoError(t, err)
			assert.JSONEq(t, expected, string(out))
		})
	}
}

type panickingFlusher struct{}

func (panickingFlusher) Flush() { panic("closed") }

func TestFlush_RecoversFromPanic(t *testing.T) {
	assert.NotPanics(t, func() { flush(panickingFlusher{}) })
}
