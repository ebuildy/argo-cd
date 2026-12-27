package applicationset

import (
	"errors"

	"github.com/argoproj/argo-cd/v3/pkg/apis/application/v1alpha1"
	"github.com/argoproj/argo-cd/v3/util/grpc/gateway"
)

func init() {
	forward_ApplicationSetService_Watch_0 = gateway.NewStreamForwarder(func(message any) (string, error) {
		event, ok := message.(*v1alpha1.ApplicationSetWatchEvent)
		if !ok {
			return "", errors.New("unexpected message type")
		}
		return event.ApplicationSet.Name, nil
	})
}
