// viewspace-fixture is a tiny MCP server with one ui:// view, for developing and testing Viewspace.
//
//	go run ./cmd/viewspace-fixture -listen 127.0.0.1:8102
//
// It serves Streamable HTTP at /mcp, and a plain web page at /. The view (ui://fixture/echo.html, echo.html here) asks its host to call the
// `shout` tool and shows the result. `hello` links the view and is read-only, so the desktop can run it when the view
// opens; `shout` is for the view only (visibility app), `model_only` for the model only, and `plain` has no view.
//
// MCP Apps (SEP-1865, specification 2026-01-26, docs/mcp-apps-host-notes.md): a tool links its view with
// _meta.ui.resourceUri and says who may call it with _meta.ui.visibility; the view is a resource of MIME type
// text/html;profile=mcp-app. Built on the official MCP Go SDK (github.com/modelcontextprotocol/go-sdk, go.mod).
package main

import (
	"context"
	_ "embed"
	"flag"
	"log"
	"net/http"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	viewURI = "ui://fixture/echo.html"
	appsExt = "io.modelcontextprotocol/ui"
	appMIME = "text/html;profile=mcp-app"
)

//go:embed echo.html
var viewHTML string

// pageHTML is a web page of the server's own, at /: a web UI to try the desktop's other kind of window with (try.sh).
//
//go:embed page.html
var pageHTML []byte

type shoutIn struct {
	Text string `json:"text" jsonschema:"the word to upper-case"`
}

func text(s string) *mcp.CallToolResult {
	return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: s}}}
}

// ui is a tool's _meta linking the view; visibility nil means the default (model and app).
func ui(visibility ...string) mcp.Meta {
	u := map[string]any{"resourceUri": viewURI}
	if visibility != nil {
		u["visibility"] = visibility
	}
	return mcp.Meta{"ui": u}
}

func newServer() *mcp.Server {
	caps := &mcp.ServerCapabilities{}
	caps.AddExtension(appsExt, nil)
	s := mcp.NewServer(&mcp.Implementation{Name: "fixture", Version: "0.1.0"}, &mcp.ServerOptions{Capabilities: caps})

	mcp.AddTool(s, &mcp.Tool{Name: "hello", Description: "Greet; the fixture view shows the result.",
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true}, Meta: ui()},
		func(context.Context, *mcp.CallToolRequest, struct{}) (*mcp.CallToolResult, any, error) {
			return text("hello from the fixture"), nil, nil
		})
	mcp.AddTool(s, &mcp.Tool{Name: "shout", Description: "Upper-case a word (the view calls this).", Meta: ui("app")},
		func(_ context.Context, _ *mcp.CallToolRequest, in shoutIn) (*mcp.CallToolResult, any, error) {
			return text(strings.ToUpper(in.Text) + "!"), nil, nil
		})
	mcp.AddTool(s, &mcp.Tool{Name: "model_only", Description: "Model-only: a view must not call this.", Meta: ui("model")},
		func(context.Context, *mcp.CallToolRequest, struct{}) (*mcp.CallToolResult, any, error) {
			return text("model only"), nil, nil
		})
	mcp.AddTool(s, &mcp.Tool{Name: "plain",
		Description: "A tool with no view (visibility defaults to model and app, so a view may call it)."},
		func(context.Context, *mcp.CallToolRequest, struct{}) (*mcp.CallToolResult, any, error) {
			return text("plain"), nil, nil
		})

	csp := mcp.Meta{"ui": map[string]any{"csp": map[string]any{"connectDomains": []string{}}}}
	s.AddResource(&mcp.Resource{URI: viewURI, Name: "fixture-echo", Title: "Fixture echo", MIMEType: appMIME,
		Description: "Shows the greeting and calls shout through the host.", Meta: csp},
		func(context.Context, *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
			return &mcp.ReadResourceResult{Contents: []*mcp.ResourceContents{
				{URI: viewURI, MIMEType: appMIME, Text: viewHTML, Meta: csp}}}, nil
		})
	return s
}

func handler() http.Handler {
	s := newServer()
	mux := http.NewServeMux()
	mux.Handle("/mcp", mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return s }, nil))
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(pageHTML)
	})
	return mux
}

func main() {
	listen := flag.String("listen", "127.0.0.1:8102", "where it serves (host:port)")
	flag.Parse()
	log.Printf("viewspace-fixture: http://%s/mcp", *listen)
	log.Fatal(http.ListenAndServe(*listen, handler()))
}
