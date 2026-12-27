package gateway

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/textproto"
	"strings"

	"github.com/grpc-ecosystem/grpc-gateway/v2/runtime"
	log "github.com/sirupsen/logrus"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

// ResponseOption is called with every message before it is forwarded.
type ResponseOption = func(context.Context, http.ResponseWriter, proto.Message) error

// ForwardResponseMessage writes the response of a unary call. Unlike its grpc-gateway v2 counterpart, it
// always sends gRPC trailers as HTTP trailers, whether or not the client asked for them.
func ForwardResponseMessage(ctx context.Context, mux *runtime.ServeMux, marshaler runtime.Marshaler, w http.ResponseWriter, req *http.Request, resp proto.Message, opts ...ResponseOption) {
	md, _ := runtime.ServerMetadataFromContext(ctx)
	writeHeaderMetadata(w, md)
	announceTrailers(w, md)

	body := UnwrapMessage(resp)
	w.Header().Set("Content-Type", marshaler.ContentType(body))

	if err := applyOptions(ctx, w, resp, opts); err != nil {
		runtime.HTTPError(ctx, mux, marshaler, w, req, err)
		return
	}
	buf, err := marshaler.Marshal(body)
	if err != nil {
		runtime.HTTPError(ctx, mux, marshaler, w, req, err)
		return
	}
	writeBody(w, buf)
	writeTrailers(w, md)
}

// ForwardResponseStream writes the messages of a server stream, one JSON document per line.
//
// All headers are set before the first message is received. grpc-gateway v2 sets Content-Type only once a
// message arrives, which would race with the keepalives NewStreamForwarder writes in the meantime.
func ForwardResponseStream(ctx context.Context, mux *runtime.ServeMux, marshaler runtime.Marshaler, w http.ResponseWriter, req *http.Request, recv func() (proto.Message, error), opts ...ResponseOption) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		log.Warnf("Flush not supported in %T", w)
		http.Error(w, "unexpected type of web server", http.StatusInternalServerError)
		return
	}
	md, ok := runtime.ServerMetadataFromContext(ctx)
	if !ok {
		log.Warn("Failed to extract ServerMetadata from context")
		http.Error(w, "unexpected error", http.StatusInternalServerError)
		return
	}
	writeHeaderMetadata(w, md)

	w.Header().Set("Transfer-Encoding", "chunked")
	w.Header().Set("Content-Type", marshaler.ContentType(nil))
	if err := applyOptions(ctx, w, nil, opts); err != nil {
		runtime.HTTPError(ctx, mux, marshaler, w, req, err)
		return
	}

	wroteBody := false
	for {
		resp, err := recv()
		if errors.Is(err, io.EOF) {
			return
		}
		if err == nil {
			err = applyOptions(ctx, w, resp, opts)
		}
		var buf []byte
		if err == nil {
			buf, err = marshaler.Marshal(map[string]any{"result": UnwrapMessage(resp)})
		}
		if err != nil {
			writeStreamError(w, marshaler, wroteBody, err)
			return
		}
		if _, err := w.Write(buf); err != nil {
			log.Debugf("Failed to send response chunk: %v", err)
			return
		}
		wroteBody = true
		if _, err := w.Write([]byte("\n")); err != nil {
			log.Debugf("Failed to send delimiter chunk: %v", err)
			return
		}
		flusher.Flush()
	}
}

func writeStreamError(w http.ResponseWriter, marshaler runtime.Marshaler, wroteBody bool, err error) {
	s := status.Convert(err)
	httpCode := httpStatusFromCode(s.Code())
	if !wroteBody {
		w.WriteHeader(httpCode)
	}
	buf, err := marshaler.Marshal(map[string]*streamErrorBody{"error": {
		GRPCCode:   int32(s.Code()),
		HTTPCode:   int32(httpCode),
		Message:    s.Message(),
		HTTPStatus: http.StatusText(httpCode),
		Details:    s.Proto().GetDetails(),
	}})
	if err != nil {
		log.Warnf("Failed to marshal stream error: %v", err)
		return
	}
	writeBody(w, buf)
}

func applyOptions(ctx context.Context, w http.ResponseWriter, resp proto.Message, opts []ResponseOption) error {
	for _, opt := range opts {
		if err := opt(ctx, w, resp); err != nil {
			return err
		}
	}
	return nil
}

// writeBody logs failed writes at debug level: they mean that the client went away.
func writeBody(w http.ResponseWriter, buf []byte) {
	if _, err := w.Write(buf); err != nil {
		log.Debugf("Failed to write response: %v", err)
	}
}

func writeHeaderMetadata(w http.ResponseWriter, md runtime.ServerMetadata) {
	for k, vs := range md.HeaderMD {
		for _, v := range vs {
			w.Header().Add(runtime.MetadataHeaderPrefix+k, v)
		}
	}
}

func announceTrailers(w http.ResponseWriter, md runtime.ServerMetadata) {
	for k := range md.TrailerMD {
		w.Header().Add("Trailer", textproto.CanonicalMIMEHeaderKey(runtime.MetadataTrailerPrefix+k))
	}
}

func writeTrailers(w http.ResponseWriter, md runtime.ServerMetadata) {
	for k, vs := range md.TrailerMD {
		for _, v := range vs {
			w.Header().Add(runtime.MetadataTrailerPrefix+k, v)
		}
	}
}

func acceptsTrailers(r *http.Request) bool {
	return strings.Contains(strings.ToLower(r.Header.Get("TE")), "trailers")
}
