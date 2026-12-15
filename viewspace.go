// Package viewspace is a desktop for agent-first work: windows of MCP servers' ui:// views (an MCP Apps host) and of
// web UIs, in one page. The page is static (web/, no build step) and runs behind Caddy (Caddyfile); this package holds
// it as Web, for a Caddy module that serves it (README, "Next").
package viewspace

import (
	"embed"
	"io/fs"
)

//go:embed web
var embedded embed.FS

// Web is the page: web/ with that prefix removed (index.html at its root).
var Web, _ = fs.Sub(embedded, "web")

// SandboxFiles are the only files the sandbox origin serves (Caddyfile; dev/serve.py).
var SandboxFiles = []string{"sandbox.html", "sandbox.js", "sandbox.css", "js/bridge-core.js"}
