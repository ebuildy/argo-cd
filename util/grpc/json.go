package grpc

import (
	"encoding/json"
	"io"

	gwruntime "github.com/grpc-ecosystem/grpc-gateway/v2/runtime"
)

// JSONMarshaler is a type which satisfies the grpc-gateway Marshaler interface
type JSONMarshaler struct{}

// ContentType implements gwruntime.Marshaler.
func (j *JSONMarshaler) ContentType(any) string {
	return "application/json"
}

// Marshal implements gwruntime.Marshaler.
func (j *JSONMarshaler) Marshal(v any) ([]byte, error) {
	return json.Marshal(v)
}

// NewDecoder implements gwruntime.Marshaler. It only exposes Decode, because the gateway rejects requests
// with data after the JSON body if the decoder has json.Decoder's Token method.
func (j *JSONMarshaler) NewDecoder(r io.Reader) gwruntime.Decoder {
	return gwruntime.DecoderFunc(json.NewDecoder(r).Decode)
}

// NewEncoder implements gwruntime.Marshaler.
func (j *JSONMarshaler) NewEncoder(w io.Writer) gwruntime.Encoder {
	return json.NewEncoder(w)
}

// Unmarshal implements gwruntime.Marshaler.
func (j *JSONMarshaler) Unmarshal(data []byte, v any) error {
	return json.Unmarshal(data, v)
}

// MustMarshal is a convenience function to marshal an object successfully or panic
func MustMarshal(v any) []byte {
	bytes, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return bytes
}
