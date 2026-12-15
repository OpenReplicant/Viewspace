package main

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// The fixture as a host sees it, over Streamable HTTP: the view, the tools' links to it, and a call the view makes.
func TestFixture(t *testing.T) {
	srv := httptest.NewServer(handler())
	defer srv.Close()
	ctx := context.Background()
	c := mcp.NewClient(&mcp.Implementation{Name: "t", Version: "0"}, nil)
	cs, err := c.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: srv.URL + "/mcp"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer cs.Close()
	if _, ok := cs.InitializeResult().Capabilities.Extensions[appsExt]; !ok {
		t.Errorf("no %s in the server's capabilities", appsExt)
	}

	res, err := cs.ListResources(ctx, nil)
	if err != nil || len(res.Resources) != 1 || res.Resources[0].URI != viewURI || res.Resources[0].MIMEType != appMIME {
		t.Fatalf("resources: %v %+v", err, res)
	}
	tl, err := cs.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	tools := map[string]*mcp.Tool{}
	for _, x := range tl.Tools {
		tools[x.Name] = x
	}
	uiOf := func(name string) map[string]any { u, _ := tools[name].Meta["ui"].(map[string]any); return u }
	if uiOf("hello")["resourceUri"] != viewURI || tools["hello"].Annotations == nil || !tools["hello"].Annotations.ReadOnlyHint {
		t.Errorf("hello: %+v", tools["hello"])
	}
	for name, want := range map[string]string{"shout": "app", "model_only": "model"} {
		if v, _ := uiOf(name)["visibility"].([]any); len(v) != 1 || v[0] != want {
			t.Errorf("%s: visibility %v, want [%s]", name, v, want)
		}
	}
	if uiOf("plain") != nil {
		t.Errorf("plain has a view: %v", tools["plain"].Meta)
	}

	page, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: viewURI})
	if err != nil || page.Contents[0].MIMEType != appMIME ||
		!strings.Contains(page.Contents[0].Text, "ui/initialize") || !strings.Contains(page.Contents[0].Text, "tools/call") {
		t.Fatalf("view: %v", err)
	}
	out, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "shout", Arguments: map[string]any{"text": "hi"}})
	if err != nil || out.IsError || out.Content[0].(*mcp.TextContent).Text != "HI!" {
		t.Fatalf("shout: %v %+v", err, out)
	}
}
