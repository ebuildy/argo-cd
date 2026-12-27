package gateway

import (
	"context"
	"net/http"

	"github.com/grpc-ecosystem/grpc-gateway/v2/runtime"
	log "github.com/sirupsen/logrus"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/anypb"
)

// NewServeMux returns a grpc-gateway mux that keeps the REST API's established error format, HTTP status
// codes and header forwarding, which differ from the grpc-gateway v2 defaults.
func NewServeMux(opts ...runtime.ServeMuxOption) *runtime.ServeMux {
	return runtime.NewServeMux(append([]runtime.ServeMuxOption{
		// Clients may send gRPC metadata as Grpc-Metadata-* headers.
		runtime.WithLegacyHeaderMatching(),
		runtime.WithErrorHandler(handleError),
		runtime.WithRoutingErrorHandler(handleRoutingError),
	}, opts...)...)
}

// errorBody is the body of a failed unary call. API clients read either error or message.
type errorBody struct {
	Error   string       `json:"error,omitempty"`
	Code    int32        `json:"code,omitempty"`
	Message string       `json:"message,omitempty"`
	Details []*anypb.Any `json:"details,omitempty"`
}

// streamErrorBody is the value of the "error" key that ends a failed stream.
type streamErrorBody struct {
	GRPCCode   int32        `json:"grpc_code,omitempty"`
	HTTPCode   int32        `json:"http_code,omitempty"`
	Message    string       `json:"message,omitempty"`
	HTTPStatus string       `json:"http_status,omitempty"`
	Details    []*anypb.Any `json:"details,omitempty"`
}

// httpStatusFromCode maps a gRPC code to an HTTP status.
func httpStatusFromCode(code codes.Code) int {
	if code == codes.Canceled {
		// grpc-gateway v2 uses the non-standard 499.
		return http.StatusRequestTimeout
	}
	return runtime.HTTPStatusFromCode(code)
}

func handleError(ctx context.Context, _ *runtime.ServeMux, marshaler runtime.Marshaler, w http.ResponseWriter, r *http.Request, err error) {
	s := status.Convert(err)

	w.Header().Del("Trailer")
	w.Header().Del("Transfer-Encoding")

	body := &errorBody{
		Error:   s.Message(),
		Code:    int32(s.Code()),
		Message: s.Message(),
		Details: s.Proto().GetDetails(),
	}
	w.Header().Set("Content-Type", marshaler.ContentType(body))

	buf, marshalErr := marshaler.Marshal(body)
	if marshalErr != nil {
		log.Warnf("Failed to marshal error message %q: %v", s.Message(), marshalErr)
		w.WriteHeader(http.StatusInternalServerError)
		writeBody(w, []byte(`{"error": "failed to marshal error message"}`))
		return
	}

	md, _ := runtime.ServerMetadataFromContext(ctx)
	writeHeaderMetadata(w, md)
	wantsTrailers := acceptsTrailers(r)
	if wantsTrailers {
		announceTrailers(w, md)
		w.Header().Set("Transfer-Encoding", "chunked")
	}

	w.WriteHeader(httpStatusFromCode(s.Code()))
	writeBody(w, buf)

	if wantsTrailers {
		writeTrailers(w, md)
	}
}

// handleRoutingError reports requests that match no route as plain text.
func handleRoutingError(_ context.Context, _ *runtime.ServeMux, _ runtime.Marshaler, w http.ResponseWriter, _ *http.Request, httpStatus int) {
	http.Error(w, http.StatusText(httpStatus), httpStatus)
}
