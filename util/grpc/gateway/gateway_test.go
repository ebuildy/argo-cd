package gateway_test

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/grpc-ecosystem/grpc-gateway/v2/runtime"
	"github.com/grpc-ecosystem/grpc-gateway/v2/utilities"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"

	"github.com/argoproj/argo-cd/v3/pkg/apiclient/application"
	"github.com/argoproj/argo-cd/v3/pkg/apiclient/project"
	"github.com/argoproj/argo-cd/v3/pkg/apiclient/repository"
	"github.com/argoproj/argo-cd/v3/pkg/apiclient/session"
	"github.com/argoproj/argo-cd/v3/pkg/apis/application/v1alpha1"
	grpc_util "github.com/argoproj/argo-cd/v3/util/grpc"
	"github.com/argoproj/argo-cd/v3/util/grpc/gateway"
)

type projectServer struct {
	project.UnimplementedProjectServiceServer
	md metadata.MD
}

func (s *projectServer) Get(ctx context.Context, q *project.ProjectQuery) (*v1alpha1.AppProject, error) {
	s.md, _ = metadata.FromIncomingContext(ctx)
	if code := s.md.Get("test-code"); len(code) > 0 {
		for c := codes.Canceled; c <= codes.Unauthenticated; c++ {
			if c.String() == code[0] {
				return nil, status.Error(c, "failed")
			}
		}
	}
	_ = grpc.SetTrailer(ctx, metadata.Pairs("test-trailer", "value"))
	proj := &v1alpha1.AppProject{}
	proj.Name = q.Name
	return proj, nil
}

type repositoryServer struct {
	repository.UnimplementedRepositoryServiceServer
	created *repository.RepoCreateRequest
}

func (s *repositoryServer) CreateRepository(_ context.Context, q *repository.RepoCreateRequest) (*v1alpha1.Repository, error) {
	s.created = q
	return q.Repo, nil
}

type sessionServer struct {
	session.UnimplementedSessionServiceServer
}

func (s *sessionServer) Create(_ context.Context, q *session.SessionCreateRequest) (*session.SessionResponse, error) {
	return &session.SessionResponse{Token: "token-of-" + q.Username}, nil
}

type testServer struct {
	url      string
	project  *projectServer
	repoServ *repositoryServer
}

// newTestServer serves the generated gateway handlers in front of a real gRPC server.
func newTestServer(t *testing.T) *testServer {
	t.Helper()
	res := &testServer{project: &projectServer{}, repoServ: &repositoryServer{}}
	grpcServer := grpc.NewServer()
	project.RegisterProjectServiceServer(grpcServer, res.project)
	repository.RegisterRepositoryServiceServer(grpcServer, res.repoServ)
	session.RegisterSessionServiceServer(grpcServer, &sessionServer{})
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	go func() { _ = grpcServer.Serve(listener) }()
	t.Cleanup(grpcServer.Stop)

	conn, err := grpc.NewClient(listener.Addr().String(), grpc.WithTransportCredentials(insecure.NewCredentials()))
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close() })

	mux := gateway.NewServeMux(runtime.WithMarshalerOption(runtime.MIMEWildcard, new(grpc_util.JSONMarshaler)))
	require.NoError(t, project.RegisterProjectServiceHandler(t.Context(), mux, conn))
	require.NoError(t, repository.RegisterRepositoryServiceHandler(t.Context(), mux, conn))
	require.NoError(t, session.RegisterSessionServiceHandler(t.Context(), mux, conn))
	httpServer := httptest.NewServer(mux)
	t.Cleanup(httpServer.Close)
	res.url = httpServer.URL
	return res
}

func (s *testServer) do(t *testing.T, method, path, body string, header map[string]string) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, s.url+path, strings.NewReader(body))
	require.NoError(t, err)
	for k, v := range header {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	return resp, string(data)
}

func TestGateway_Unary(t *testing.T) {
	s := newTestServer(t)

	resp, body := s.do(t, http.MethodGet, "/api/v1/projects/my-project", "", nil)
	assert.Equal(t, http.StatusOK, resp.StatusCode)
	assert.Equal(t, "application/json", resp.Header.Get("Content-Type"))
	assert.JSONEq(t, `{"metadata":{"name":"my-project"},"spec":{},"status":{}}`, body)
	assert.Equal(t, "value", resp.Trailer.Get("Grpc-Trailer-Test-Trailer"), "trailers are sent without being asked for")
}

func TestGateway_Errors(t *testing.T) {
	s := newTestServer(t)

	for code, httpStatus := range map[codes.Code]int{
		codes.Canceled:         http.StatusRequestTimeout,
		codes.PermissionDenied: http.StatusForbidden,
		codes.NotFound:         http.StatusNotFound,
		codes.Internal:         http.StatusInternalServerError,
	} {
		t.Run(code.String(), func(t *testing.T) {
			resp, body := s.do(t, http.MethodGet, "/api/v1/projects/p", "", map[string]string{"Grpc-Metadata-Test-Code": code.String()})
			assert.Equal(t, httpStatus, resp.StatusCode)
			assert.JSONEq(t, `{"error":"failed","code":`+runtimeCode(code)+`,"message":"failed"}`, body)
		})
	}

	t.Run("unknown route", func(t *testing.T) {
		resp, body := s.do(t, http.MethodGet, "/api/v1/unknown", "", nil)
		assert.Equal(t, http.StatusNotFound, resp.StatusCode)
		assert.Equal(t, "Not Found\n", body)
	})
	t.Run("wrong method", func(t *testing.T) {
		resp, body := s.do(t, http.MethodPatch, "/api/v1/projects/p", "", nil)
		assert.Equal(t, http.StatusMethodNotAllowed, resp.StatusCode)
		assert.Equal(t, "Method Not Allowed\n", body)
	})
}

func runtimeCode(c codes.Code) string {
	b, _ := new(grpc_util.JSONMarshaler).Marshal(uint32(c))
	return string(b)
}

// A client must not be able to choose the address the API server attributes its requests to.
func TestGateway_ForwardedForCannotBeSpoofed(t *testing.T) {
	s := newTestServer(t)

	_, _ = s.do(t, http.MethodGet, "/api/v1/projects/p", "", map[string]string{"Grpc-Metadata-X-Forwarded-For": "6.6.6.6", "Grpc-Metadata-Other": "kept"})
	assert.Equal(t, []string{"127.0.0.1"}, s.project.md.Get("x-forwarded-for"))
	assert.Equal(t, []string{"kept"}, s.project.md.Get("other"))
}

// The route was shared with the deprecated Create RPC, which this server does not implement.
func TestGateway_RepositoryRouteCallsCurrentRPC(t *testing.T) {
	s := newTestServer(t)

	resp, body := s.do(t, http.MethodPost, "/api/v1/repositories?upsert=true", `{"repo":"https://example.com/r"}`, nil)
	require.Equal(t, http.StatusOK, resp.StatusCode, body)
	require.NotNil(t, s.repoServ.created)
	assert.True(t, s.repoServ.created.Upsert)
	assert.Equal(t, "https://example.com/r", s.repoServ.created.Repo.Repo)
}

func TestGateway_AcceptsDataAfterBody(t *testing.T) {
	s := newTestServer(t)

	resp, body := s.do(t, http.MethodPost, "/api/v1/session", `{"username":"admin"} {}`, nil)
	assert.Equal(t, http.StatusOK, resp.StatusCode)
	assert.JSONEq(t, `{"token":"token-of-admin"}`, body)
}

func TestPopulateQueryParameters(t *testing.T) {
	noFilter := utilities.NewDoubleArray(nil)

	t.Run("scalars, optional scalars and lists", func(t *testing.T) {
		q := &application.ApplicationPodLogsQuery{}
		require.NoError(t, gateway.PopulateQueryParameters(q, url.Values{"name": {"app"}, "tailLines": {"-5"}, "follow": {"true"}, "unknown": {"x"}, "unknown.nested": {"x"}}, noFilter))
		assert.Equal(t, "app", q.GetName())
		assert.Equal(t, int64(-5), q.GetTailLines())
		assert.True(t, q.GetFollow())

		apps := &application.ApplicationQuery{}
		require.NoError(t, gateway.PopulateQueryParameters(apps, url.Values{"projects": {"a", "b"}}, noFilter))
		assert.Equal(t, []string{"a", "b"}, apps.Projects)
	})
	t.Run("nested message", func(t *testing.T) {
		q := &repository.RepoCreateRequest{}
		require.NoError(t, gateway.PopulateQueryParameters(q, url.Values{"repo.connectionState.message": {"m"}}, noFilter))
		assert.Equal(t, "m", q.Repo.ConnectionState.Message)
	})
	t.Run("map entry", func(t *testing.T) {
		q := &v1alpha1.Cluster{}
		require.NoError(t, gateway.PopulateQueryParameters(q, url.Values{"labels[k]": {"v"}}, noFilter))
		assert.Equal(t, map[string]string{"k": "v"}, q.Labels)
	})
	t.Run("filtered", func(t *testing.T) {
		q := &project.ProjectQuery{Name: "from-path"}
		require.NoError(t, gateway.PopulateQueryParameters(q, url.Values{"name": {"from-query"}}, utilities.NewDoubleArray([][]string{{"name"}})))
		assert.Equal(t, "from-path", q.Name)
	})
	for name, values := range map[string]url.Values{
		"bad number":           {"tailLines": {"x"}},
		"bad bool":             {"follow": {"x"}},
		"path through scalar":  {"name.x": {"x"}},
		"message as parameter": {"sinceTime": {"2024-01-01T00:00:00Z"}},
	} {
		t.Run(name, func(t *testing.T) {
			require.Error(t, gateway.PopulateQueryParameters(&application.ApplicationPodLogsQuery{}, values, noFilter))
		})
	}
}

func TestPopulateFieldFromPath(t *testing.T) {
	q := &repository.RepoUpdateRequest{}
	require.NoError(t, gateway.PopulateFieldFromPath(q, "repo.repo", "https://example.com/r"))
	assert.Equal(t, "https://example.com/r", q.Repo.Repo)
}

func TestWrapRecv(t *testing.T) {
	entry := &application.LogEntry{}
	msg, err := gateway.WrapRecv(entry, nil)
	require.NoError(t, err)
	assert.Same(t, entry, gateway.UnwrapMessage(msg))

	msg, err = gateway.WrapRecv((*application.LogEntry)(nil), io.EOF)
	require.ErrorIs(t, err, io.EOF)
	assert.Nil(t, msg)
}

// forwardStream runs a forwarder over projects with the given names, followed by err.
func forwardStream(t *testing.T, forward gateway.StreamForwarderFunc, target string, accept string, err error, names ...string) *httptest.ResponseRecorder {
	t.Helper()
	recv := func() (proto.Message, error) {
		if len(names) == 0 {
			return nil, err
		}
		q := &project.ProjectQuery{Name: names[0]}
		names = names[1:]
		return gateway.WrapMessage(q), nil
	}
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, target, http.NoBody)
	req.Header.Set("Accept", accept)
	w := httptest.NewRecorder()
	ctx := runtime.NewServerMetadataContext(t.Context(), runtime.ServerMetadata{})
	forward(ctx, gateway.NewServeMux(), nil, w, req, recv)
	return w
}

func assertLines(t *testing.T, w *httptest.ResponseRecorder, lines ...string) {
	t.Helper()
	assert.Equal(t, lines, strings.Split(w.Body.String(), "\n"))
}

func TestStreamForwarder(t *testing.T) {
	t.Run("json", func(t *testing.T) {
		w := forwardStream(t, gateway.StreamForwarder, "/", "", io.EOF, "a", "b")
		assert.Equal(t, "application/json", w.Header().Get("Content-Type"))
		assertLines(t, w, `{"result":{"name":"a"}}`, `{"result":{"name":"b"}}`, "")
	})
	t.Run("server-sent events", func(t *testing.T) {
		w := forwardStream(t, gateway.StreamForwarder, "/", "text/event-stream", io.EOF, "a")
		assert.Equal(t, "text/event-stream", w.Header().Get("Content-Type"))
		assert.Equal(t, "data: {\"result\":{\"name\":\"a\"}} \n\n\n", w.Body.String())
	})
	t.Run("content type is set before the first message", func(t *testing.T) {
		w := forwardStream(t, gateway.StreamForwarder, "/", "", io.EOF)
		assert.Equal(t, "application/json", w.Header().Get("Content-Type"))
	})
	t.Run("selected fields", func(t *testing.T) {
		w := forwardStream(t, gateway.StreamForwarder, "/?fields=-result.name", "", io.EOF, "a")
		assertLines(t, w, `{"result":{}}`, "")
	})
	t.Run("error before any message", func(t *testing.T) {
		w := forwardStream(t, gateway.StreamForwarder, "/", "", status.Error(codes.PermissionDenied, "denied"))
		assert.Equal(t, http.StatusForbidden, w.Code)
		assert.JSONEq(t, `{"error":{"grpc_code":7,"http_code":403,"message":"denied","http_status":"Forbidden"}}`, w.Body.String())
	})
	t.Run("error after a message", func(t *testing.T) {
		w := forwardStream(t, gateway.StreamForwarder, "/", "", errors.New("late"), "a")
		assert.Equal(t, http.StatusOK, w.Code)
		assertLines(t, w, `{"result":{"name":"a"}}`, `{"error":{"grpc_code":2,"http_code":500,"message":"late","http_status":"Internal Server Error"}}`)
	})
}

func TestNewStreamForwarder_SkipsUnchangedMessages(t *testing.T) {
	forward := gateway.NewStreamForwarder(func(msg any) (string, error) {
		return msg.(*project.ProjectQuery).Name, nil
	})
	w := forwardStream(t, forward, "/", "", io.EOF, "a", "a", "b", "a")
	assertLines(t, w, `{"result":{"name":"a"}}`, `{"result":{"name":"b"}}`, "")
}
