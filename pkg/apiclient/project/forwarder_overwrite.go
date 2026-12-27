package project

import (
	"github.com/argoproj/argo-cd/v3/util/grpc/gateway"
)

func init() {
	forward_ProjectService_List_0 = gateway.UnaryForwarder
}
