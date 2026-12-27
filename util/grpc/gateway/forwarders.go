package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/felixge/httpsnoop"
	"github.com/grpc-ecosystem/grpc-gateway/v2/runtime"
	log "github.com/sirupsen/logrus"
	"google.golang.org/protobuf/proto"
)

// The forwarders in this file are adapted from github.com/argoproj/pkg/v2/grpc/http, which only supports
// grpc-gateway v1.

const keepaliveInterval = 15 * time.Second

// FieldProcessor returns val reduced to the included fields, or without the excluded ones.
type FieldProcessor func(val any, fields map[string]any, exclude bool) (any, error)

// UnaryForwarderFunc writes the response of a unary call.
type UnaryForwarderFunc func(ctx context.Context, mux *runtime.ServeMux, marshaler runtime.Marshaler, w http.ResponseWriter, req *http.Request, resp proto.Message, opts ...ResponseOption)

// StreamForwarderFunc writes the messages of a server stream.
type StreamForwarderFunc func(ctx context.Context, mux *runtime.ServeMux, marshaler runtime.Marshaler, w http.ResponseWriter, req *http.Request, recv func() (proto.Message, error), opts ...ResponseOption)

// messageMarshaler writes JSON reduced to the fields selected by the "fields" query parameter, as a
// server-sent event if isSSE is set. It only marshals responses.
type messageMarshaler struct {
	fields         map[string]any
	exclude        bool
	isSSE          bool
	fieldProcessor FieldProcessor
}

func newMarshaler(req *http.Request, isSSE bool) *messageMarshaler {
	fieldsQuery := req.URL.Query().Get("fields")
	fields := make(map[string]any)
	fieldsQuery, exclude := strings.CutPrefix(fieldsQuery, "-")
	if fieldsQuery != "" {
		for field := range strings.SplitSeq(fieldsQuery, ",") {
			fields[field] = true
		}
	}
	return &messageMarshaler{isSSE: isSSE, fields: fields, exclude: exclude}
}

func (m *messageMarshaler) Unmarshal([]byte, any) error { return nil }

func (m *messageMarshaler) NewDecoder(io.Reader) runtime.Decoder { return nil }

func (m *messageMarshaler) NewEncoder(io.Writer) runtime.Encoder { return nil }

func (m *messageMarshaler) ContentType(any) string {
	if m.isSSE {
		return "text/event-stream"
	}
	return "application/json"
}

func (m *messageMarshaler) Marshal(v any) ([]byte, error) {
	data, err := m.marshalFields(v)
	if err != nil {
		return nil, err
	}
	if m.isSSE {
		data = fmt.Appendf(nil, "data: %s \n\n", data)
	}
	return data, nil
}

func (m *messageMarshaler) marshalFields(v any) ([]byte, error) {
	if len(m.fields) == 0 {
		return json.Marshal(v)
	}
	if m.fieldProcessor != nil {
		res, err := m.fieldProcessor(v, m.fields, m.exclude)
		if err != nil {
			return nil, err
		}
		return json.Marshal(res)
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	data := make(map[string]any)
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, err
	}
	m.processItem(nil, data)
	return json.Marshal(data)
}

func (m *messageMarshaler) processItem(path []string, item any) {
	switch item := item.(type) {
	case map[string]any:
		for k, v := range item {
			// Clip keeps siblings from sharing a backing array.
			itemPath := append(slices.Clip(path), k)
			fieldPath := strings.Join(itemPath, ".")
			_, selected := m.fields[fieldPath]
			if m.exclude && selected || !m.exclude && !selected && !m.hasFieldWithPrefix(fieldPath) {
				delete(item, k)
			} else if !selected {
				m.processItem(itemPath, v)
			}
		}
	case []any:
		for i := range item {
			m.processItem(path, item[i])
		}
	}
}

func (m *messageMarshaler) hasFieldWithPrefix(prefix string) bool {
	for field := range m.fields {
		if strings.HasPrefix(field, prefix) {
			return true
		}
	}
	return false
}

func flush(flusher http.Flusher) {
	defer func() {
		if r := recover(); r != nil {
			log.Warn("recovered in flush, issue with writer inside http.ResponseWriter")
		}
	}()
	flusher.Flush()
}

func writeKeepalive(w http.ResponseWriter, mut *sync.Mutex) {
	mut.Lock()
	defer mut.Unlock()

	// Per https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation,
	// lines that start with a `:` must be ignored by the client.
	if _, err := w.Write([]byte(":\n")); err != nil {
		log.Warnf("failed to write http keepalive response: %v", err)
	} else if f, ok := w.(http.Flusher); ok {
		flush(f)
	}
}

// withKeepalive writes keepalives to w until ctx is done. Writes to the returned writer are serialized
// with them.
func withKeepalive(ctx context.Context, w http.ResponseWriter) http.ResponseWriter {
	mut := &sync.Mutex{}
	go func() {
		ticker := time.NewTicker(keepaliveInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				writeKeepalive(w, mut)
			}
		}
	}()
	return httpsnoop.Wrap(w, httpsnoop.Hooks{
		Write: func(next httpsnoop.WriteFunc) httpsnoop.WriteFunc {
			return func(p []byte) (int, error) {
				mut.Lock()
				defer mut.Unlock()
				return next(p)
			}
		},
	})
}

// NewStreamForwarder returns a forwarder that supports the "fields" query parameter and server-sent
// events. If messageKey is set, a message is only sent if it differs from the last one with the same key.
// messageKey receives the message without the wrapper added by WrapMessage.
func NewStreamForwarder(messageKey func(any) (string, error)) StreamForwarderFunc {
	return func(ctx context.Context, mux *runtime.ServeMux, _ runtime.Marshaler, w http.ResponseWriter, req *http.Request, recv func() (proto.Message, error), opts ...ResponseOption) {
		isSSE := req.Header.Get("Accept") == "text/event-stream"
		processCtx, cancel := context.WithCancel(ctx)
		defer cancel()
		if isSSE {
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Transfer-Encoding", "chunked")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w = withKeepalive(processCtx, w)
		}
		m := newMarshaler(req, isSSE)
		if messageKey != nil {
			recv = skipUnchanged(ctx, m, messageKey, recv)
		}
		ForwardResponseStream(ctx, mux, m, w, req, recv, opts...)
	}
}

func skipUnchanged(ctx context.Context, m *messageMarshaler, messageKey func(any) (string, error), recv func() (proto.Message, error)) func() (proto.Message, error) {
	dataByKey := make(map[string]string)
	return func() (proto.Message, error) {
		for {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			msg, err := recv()
			if err != nil {
				return nil, err
			}
			key, err := messageKey(UnwrapMessage(msg))
			if err != nil {
				return nil, err
			}
			data, err := m.Marshal(map[string]any{"result": UnwrapMessage(msg)})
			if err != nil {
				return nil, err
			}
			if prev, ok := dataByKey[key]; !ok || prev != string(data) {
				dataByKey[key] = string(data)
				return msg, nil
			}
		}
	}
}

// UnaryForwarderWithFieldProcessor returns a forwarder that reduces the response with fieldProcessor if
// the request has a "fields" query parameter.
func UnaryForwarderWithFieldProcessor(fieldProcessor FieldProcessor) UnaryForwarderFunc {
	return func(ctx context.Context, mux *runtime.ServeMux, _ runtime.Marshaler, w http.ResponseWriter, req *http.Request, resp proto.Message, opts ...ResponseOption) {
		m := newMarshaler(req, false)
		m.fieldProcessor = fieldProcessor
		ForwardResponseMessage(ctx, mux, m, w, req, resp, opts...)
	}
}

var (
	// UnaryForwarder writes only the fields selected by the "fields" query parameter:
	// fields=items.metadata.name,items.spec - only items.metadata.name and items.spec
	// fields=-items.metadata.name - all fields except items.metadata.name
	UnaryForwarder = UnaryForwarderWithFieldProcessor(nil)

	// StreamForwarder is like UnaryForwarder, but for server streams.
	StreamForwarder = NewStreamForwarder(nil)
)
