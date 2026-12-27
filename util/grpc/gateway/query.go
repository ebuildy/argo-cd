package gateway

import (
	"errors"
	"fmt"
	"net/url"
	"reflect"
	"regexp"
	"strconv"
	"strings"

	gogoproto "github.com/gogo/protobuf/proto"
	"github.com/grpc-ecosystem/grpc-gateway/v2/runtime"
	"github.com/grpc-ecosystem/grpc-gateway/v2/utilities"
	log "github.com/sirupsen/logrus"
)

// mapKeyRegexp matches a query parameter that sets a map entry, such as labels[key]=value.
var mapKeyRegexp = regexp.MustCompile(`^(.*)\[(.*)\]$`)

// PopulateQueryParameters sets the fields of msg that values names, skipping those in filter because the
// path or the body sets them. It replaces the grpc-gateway v2 function of the same name, which needs
// protobuf reflection, and accepts the field types used in Argo CD's API requests: scalars, bytes, and
// lists and maps of them, at any depth. Unknown parameters are ignored.
func PopulateQueryParameters(msg gogoproto.Message, values url.Values, filter *utilities.DoubleArray) error {
	for key, vals := range values {
		if match := mapKeyRegexp.FindStringSubmatch(key); match != nil {
			key = match[1]
			vals = append([]string{match[2]}, vals...)
		}
		path := strings.Split(key, ".")
		if filter.HasCommonPrefix(path) {
			continue
		}
		if err := populateField(msg, path, vals); err != nil {
			return err
		}
	}
	return nil
}

// PopulateFieldFromPath sets the field of msg at the given dotted path, creating messages on the way.
func PopulateFieldFromPath(msg gogoproto.Message, path string, value string) error {
	return populateField(msg, strings.Split(path, "."), []string{value})
}

func populateField(msg gogoproto.Message, path []string, values []string) error {
	fullPath := strings.Join(path, ".")
	v := reflect.ValueOf(msg)
	if v.Kind() != reflect.Pointer || v.IsNil() {
		return fmt.Errorf("unexpected type %T", msg)
	}
	v = v.Elem()
	for i, name := range path {
		if v.Kind() != reflect.Struct {
			return fmt.Errorf("non-aggregate type in the mid of path: %s", fullPath)
		}
		field, err := fieldByProtoName(v, name)
		if err != nil {
			return err
		}
		if !field.IsValid() {
			log.Debugf("Ignoring unknown field %s of %T", fullPath, msg)
			return nil
		}
		isLast := i == len(path)-1
		switch {
		case field.Kind() == reflect.Pointer:
			if field.IsNil() {
				field.Set(reflect.New(field.Type().Elem()))
			}
			field = field.Elem()
		case field.Kind() == reflect.Slice && field.Type().Elem().Kind() != reflect.Uint8:
			if !isLast {
				return fmt.Errorf("unexpected repeated field in %s", fullPath)
			}
			return populateList(field, values)
		case field.Kind() == reflect.Map:
			if !isLast {
				return fmt.Errorf("unexpected nested field %s in %s", path[i+1], strings.Join(path[:i+1], "."))
			}
			return populateMapEntry(field, values)
		}
		v = field
	}
	if len(values) == 0 {
		return fmt.Errorf("no value of field: %s", fullPath)
	}
	return setScalar(v, values[0])
}

// fieldByProtoName returns the field of the struct v with the given protobuf or JSON name. It returns the
// zero value if there is none.
func fieldByProtoName(v reflect.Value, name string) (reflect.Value, error) {
	props := gogoproto.GetProperties(v.Type())
	if oneof, ok := props.OneofTypes[name]; ok {
		field := v.Field(oneof.Field)
		if !field.IsNil() {
			return reflect.Value{}, fmt.Errorf("field already set for %s oneof", props.Prop[oneof.Field].OrigName)
		}
		wrapper := reflect.New(oneof.Type.Elem())
		field.Set(wrapper)
		return wrapper.Elem().Field(0), nil
	}
	for _, p := range props.Prop {
		if p.OrigName == name || p.JSONName == name {
			return v.FieldByName(p.Name), nil
		}
	}
	return reflect.Value{}, nil
}

func populateList(field reflect.Value, values []string) error {
	list := reflect.MakeSlice(field.Type(), len(values), len(values))
	for i, value := range values {
		if err := setScalar(list.Index(i), value); err != nil {
			return err
		}
	}
	field.Set(list)
	return nil
}

// populateMapEntry adds an entry to a map. values holds the key and the value.
func populateMapEntry(field reflect.Value, values []string) error {
	if len(values) != 2 {
		return errors.New("a map parameter needs exactly one key and one value, as in name[key]=value")
	}
	key := reflect.New(field.Type().Key()).Elem()
	if err := setScalar(key, values[0]); err != nil {
		return err
	}
	value := reflect.New(field.Type().Elem()).Elem()
	if err := setScalar(value, values[1]); err != nil {
		return err
	}
	if field.IsNil() {
		field.Set(reflect.MakeMap(field.Type()))
	}
	field.SetMapIndex(key, value)
	return nil
}

func setScalar(field reflect.Value, value string) error {
	switch field.Kind() {
	case reflect.String:
		field.SetString(value)
	case reflect.Bool:
		parsed, err := strconv.ParseBool(value)
		if err != nil {
			return err
		}
		field.SetBool(parsed)
	case reflect.Int32, reflect.Int64:
		parsed, err := strconv.ParseInt(value, 0, field.Type().Bits())
		if err != nil {
			return err
		}
		field.SetInt(parsed)
	case reflect.Uint32, reflect.Uint64:
		parsed, err := strconv.ParseUint(value, 0, field.Type().Bits())
		if err != nil {
			return err
		}
		field.SetUint(parsed)
	case reflect.Float32, reflect.Float64:
		parsed, err := strconv.ParseFloat(value, field.Type().Bits())
		if err != nil {
			return err
		}
		field.SetFloat(parsed)
	case reflect.Slice:
		if field.Type().Elem().Kind() != reflect.Uint8 {
			return fmt.Errorf("unsupported field type %s", field.Type())
		}
		parsed, err := runtime.Bytes(value)
		if err != nil {
			return err
		}
		field.SetBytes(parsed)
	default:
		return fmt.Errorf("field type %s is not supported in query parameters", field.Type())
	}
	return nil
}
