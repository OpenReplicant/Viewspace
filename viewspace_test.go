package viewspace

// The page's static checks, offline: vendored files match their README hashes and licences, the committed JSON files
// parse, the pages have no inline script or style (their CSP is `script-src 'self'; style-src 'self'`), every page
// script is a same-origin file, the Caddyfile sends the page's policy and serves the sandbox's files; then the
// bridge's node test (skipped without node). The fixture server's test is in cmd/viewspace-fixture.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

func read(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// A file without its comments, so that a line commented out does not pass for one in force: the Caddyfile's lines
// starting with #, a stylesheet's /* */, a page's <!-- -->.
func code(t *testing.T, path string) string {
	t.Helper()
	comment := map[string]string{".css": `(?s)/\*.*?\*/`, ".html": `(?s)<!--.*?-->`}[filepath.Ext(path)]
	if comment == "" {
		comment = `(?m)^[ \t]*#.*$`
	}
	return regexp.MustCompile(comment).ReplaceAllString(read(t, path), "")
}

// Is line a whole line of s (indentation aside)?
func hasLine(s, line string) bool {
	return regexp.MustCompile(`(?m)^[ \t]*` + regexp.QuoteMeta(line) + `[ \t]*$`).MatchString(s)
}

func TestVendoredFilesMatchTheirHashes(t *testing.T) {
	readme := read(t, "web/vendor/README.md")
	found := regexp.MustCompile("`([^`]+\\.(?:js|css))`.*?`([0-9a-f]{64})`").FindAllStringSubmatch(readme, -1)
	if len(found) != 3 {
		t.Fatalf("want 3 hashed files in web/vendor/README.md, found %d", len(found))
	}
	for _, m := range found {
		sum := sha256.Sum256([]byte(read(t, filepath.Join("web/vendor", m[1]))))
		if got := hex.EncodeToString(sum[:]); got != m[2] {
			t.Errorf("%s: sha256 %s, README says %s", m[1], got, m[2])
		}
	}
	for _, lic := range []string{"dockview-LICENSE.md", "alpine-LICENSE.md"} {
		if s := read(t, filepath.Join("web/vendor", lic)); !strings.Contains(s[:min(40, len(s))], "MIT License") {
			t.Errorf("%s is not the MIT licence", lic)
		}
	}
}

func TestCommittedJSONParses(t *testing.T) {
	var servers []map[string]any
	if err := json.Unmarshal([]byte(read(t, "web/servers.json")), &servers); err != nil || len(servers) == 0 {
		t.Fatalf("web/servers.json: %v (%d servers)", err, len(servers))
	}
	name := regexp.MustCompile(`^[a-z0-9-]+$`)
	seen := map[string]bool{}
	for _, s := range servers {
		n, _ := s["name"].(string)
		u, _ := s["url"].(string)
		if !name.MatchString(n) || !strings.HasPrefix(u, "/mcp/") || seen[n] {
			t.Errorf("bad server entry %v", s)
		}
		seen[n] = true
	}
	var config map[string]any
	if err := json.Unmarshal([]byte(read(t, "web/config.json")), &config); err != nil {
		t.Fatal(err)
	}
	known := []string{"sandboxOrigin", "agentRoot", "title", "lede", "startHint", "order"}
	for k := range config {
		if !slices.Contains(known, k) {
			t.Errorf("web/config.json: unknown key %q", k)
		}
	}
}

var (
	tagRe  = regexp.MustCompile(`(?s)<([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>`)
	attrRe = regexp.MustCompile(`(?:^|\s)([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?`)
)

func TestPagesHaveNoInlineScriptOrStyle(t *testing.T) {
	for _, page := range []string{"index.html", "sandbox.html"} {
		scripts := 0
		for _, tag := range tagRe.FindAllStringSubmatch(read(t, filepath.Join("web", page)), -1) {
			el := strings.ToLower(tag[1])
			attrs := map[string]string{}
			for _, a := range attrRe.FindAllStringSubmatch(tag[2], -1) {
				attrs[strings.ToLower(a[1])] = a[2] + a[3] + a[4]
			}
			if el == "style" {
				t.Errorf("%s: <style>", page)
			}
			if el == "script" {
				src, ok := attrs["src"]
				if !ok {
					t.Errorf("%s: inline <script>", page)
					continue
				}
				scripts++
				if regexp.MustCompile(`^([a-z]+:|//)`).MatchString(src) {
					t.Errorf("%s: script from elsewhere: %s", page, src)
				} else if _, err := os.Stat(filepath.Join("web", src)); err != nil {
					t.Errorf("%s: script %s: %v", page, src, err)
				}
			}
			for k := range attrs {
				if k == "style" || (strings.HasPrefix(k, "on") && k != "only") {
					t.Errorf("%s: <%s %s>", page, el, k)
				}
			}
		}
		if scripts == 0 {
			t.Errorf("%s has no script", page)
		}
	}
}

func TestScriptsLoadOnlyLocalModules(t *testing.T) {
	files, _ := filepath.Glob("web/*.js")
	more, _ := filepath.Glob("web/js/*.js")
	imp := regexp.MustCompile(`from\s+['"]([^'"]+)['"]`)
	for _, f := range append(files, more...) {
		s := read(t, f)
		for _, m := range imp.FindAllStringSubmatch(s, -1) {
			if !strings.HasPrefix(m[1], "./") && !strings.HasPrefix(m[1], "../") {
				t.Errorf("%s imports %s", f, m[1])
			} else if _, err := os.Stat(filepath.Join(filepath.Dir(f), m[1])); err != nil {
				t.Errorf("%s imports %s: %v", f, m[1], err)
			}
		}
		if strings.Contains(s, "eval(") || strings.Contains(s, "innerHTML") {
			t.Errorf("%s uses eval or innerHTML", f)
		}
	}
	if strings.Contains(read(t, "web/sandbox.js"), "allow-same-origin") {
		t.Error("the inner view frame must never get allow-same-origin")
	}
}

// The Caddyfile sends the page's policy and serves exactly the sandbox's files on the sandbox origin.
func TestCaddyServesThePageAndSandbox(t *testing.T) {
	caddy := code(t, "Caddyfile")
	policy := []string{"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; ",
		"frame-src ", "; object-src 'none'; base-uri 'none'; form-action 'none'"}
	for _, piece := range policy {
		if !strings.Contains(caddy, piece) {
			t.Errorf("Caddyfile does not send the page's policy: no %q", piece)
		}
	}
	if strings.Contains(caddy, "unsafe-eval") {
		t.Error("Caddyfile allows unsafe-eval")
	}
	m := regexp.MustCompile(`@proxy path ([^\n]+)`).FindStringSubmatch(caddy)
	if m == nil {
		t.Fatal("Caddyfile: no @proxy matcher")
	}
	var got, want []string
	for _, p := range strings.Fields(m[1]) {
		got = append(got, strings.TrimPrefix(p, "/"))
	}
	want = append(want, SandboxFiles...)
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("Caddyfile's sandbox serves %v, want %v", got, want)
	}
}

func TestWebIsEmbedded(t *testing.T) {
	for _, f := range append([]string{"index.html", "app.js", "vendor/dockview-8.6.2.css"}, SandboxFiles...) {
		if _, err := fs.Stat(Web, f); err != nil {
			t.Error(err)
		}
	}
}

// The window layer (#dock) lets clicks through to the home screen under it and takes them back only on Dockview's own
// parts. The views' frames are not inside those: Dockview draws a panel kept in place ('always') in a layer of its own,
// .dv-render-overlay, which must take clicks too, or no view can be clicked.
func TestViewsTakeClicks(t *testing.T) {
	css := code(t, "web/style.css")
	if !regexp.MustCompile(`#dock\s*\{[^}]*pointer-events:\s*none`).MatchString(css) {
		return // the window layer takes clicks itself: nothing to give back
	}
	m := regexp.MustCompile(`(?m)^([^{}]*#dock \.dv-groupview[^{}]*)\{[^}]*pointer-events:\s*auto`).FindStringSubmatch(css)
	if m == nil || !strings.Contains(m[1], "#dock .dv-render-overlay") {
		t.Error("web/style.css: #dock turns clicks off, but the rule that gives them back does not include #dock .dv-render-overlay (where the views are drawn)")
	}
}

func TestBridge(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("no node")
	}
	out, err := exec.Command(node, "test/bridge.test.mjs").CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}

// Signing in: the key's cookie stays out of scripts and other sites' requests, and never reaches a web UI.
func TestSigningInKeepsTheKeyInCaddy(t *testing.T) {
	caddy := code(t, "Caddyfile")
	for _, want := range []string{
		`Set-Cookie "viewspace_key={viewspace_key}; Path=/; HttpOnly; SameSite=Strict"`,
		`header_up Cookie "viewspace_key=[^;]*;? ?" ""`,
		"import {$VIEWSPACE_GEN:/srv/gen}/apps.caddy",
		"header_down -X-Frame-Options",
	} {
		if !strings.Contains(caddy, want) {
			t.Errorf("Caddyfile: no %q", want)
		}
	}
}

// Each VIEWSPACE_SIGNIN and VIEWSPACE_FILES value names its parts: the global options it imports (caddy/) and the
// snippet the desktop's site imports.
func TestEachToggleHasItsParts(t *testing.T) {
	caddy := code(t, "Caddyfile")
	for _, want := range []string{
		"import {$VIEWSPACE_CADDY:/srv/caddy}/options-{$VIEWSPACE_SIGNIN:password}.caddy",
		"import signin_{$VIEWSPACE_SIGNIN:password}",
		"import files_{$VIEWSPACE_FILES:off}",
		"import app_signin_{$VIEWSPACE_SIGNIN:password}",
		"import credentials_{$VIEWSPACE_CREDENTIALS:map} {args[0]}",
	} {
		if !strings.Contains(caddy, want) {
			t.Errorf("Caddyfile: no %q", want)
		}
	}
	for _, mode := range []string{"off", "password", "portal", "sso"} {
		read(t, "caddy/options-"+mode+".caddy")
		if !strings.Contains(caddy, "(signin_"+mode+")") {
			t.Errorf("Caddyfile: no snippet signin_%s", mode)
		}
	}
	for _, mode := range []string{"off", "password", "portal", "sso"} {
		if !strings.Contains(caddy, "(app_signin_"+mode+")") {
			t.Errorf("Caddyfile: no snippet app_signin_%s", mode)
		}
	}
	// portal and sso know the user by the session: no key, no cookie
	for _, snippet := range []string{"signin_portal", "signin_sso"} {
		i := strings.Index(caddy, "("+snippet+")")
		if i < 0 {
			t.Fatalf("Caddyfile: no snippet %s", snippet)
		}
		body := caddy[i : i+strings.Index(caddy[i:], "\n}\n")]
		if strings.Contains(body, "viewspace_key") || strings.Contains(body, "signin_key") {
			t.Errorf("snippet %s uses the key or its cookie", snippet)
		}
	}
	for _, want := range []string{"map {http.auth.user.id} {viewspace_who}", "map {viewspace_who}/{args[0]}"} {
		if !strings.Contains(caddy, want) {
			t.Errorf("Caddyfile: no %q", want)
		}
	}
	for _, store := range []string{"map", "endpoint"} {
		if !strings.Contains(caddy, "(credentials_"+store+")") {
			t.Errorf("Caddyfile: no snippet credentials_%s", store)
		}
	}
	for _, mode := range []string{"off", "on"} {
		if !strings.Contains(caddy, "(files_"+mode+")") {
			t.Errorf("Caddyfile: no snippet files_%s", mode)
		}
	}
}

// An MCP server is another program: the desktop's password, key and session do not go to it.
func TestMCPServersGetNoCredentials(t *testing.T) {
	m := regexp.MustCompile(`(?s)\n\(mcp\) \{\n.*?\n\}\n`).FindString(code(t, "Caddyfile"))
	for _, want := range []string{"header_up -Authorization", "header_up -Cookie"} {
		if !hasLine(m, want) {
			t.Errorf("Caddyfile (mcp): no %q", want)
		}
	}
}

// A web UI that is down says so in its window: Caddy's own answer to it is empty.
func TestDownWebUIsSaySo(t *testing.T) {
	m := regexp.MustCompile(`(?s)\n\(app\) \{\n.*?\n\}\n`).FindString(code(t, "Caddyfile"))
	if !hasLine(m, "handle_errors 502 503 504 {") {
		t.Error("Caddyfile (app): no handle_errors for a web UI that does not answer")
	}
}

// A view's frame is drawn over the inside of its window, so resize handles must reach outwards and not be clipped.
func TestFloatingWindowsCanBeResized(t *testing.T) {
	css := code(t, "web/style.css")
	box := regexp.MustCompile(`(?m)^#dock \.dv-resize-container \{[^}]*\}`).FindString(css)
	if strings.Contains(box, "overflow") || !strings.Contains(box, "min-width: 320px") || !strings.Contains(box, "min-height: 200px") {
		t.Errorf("web/style.css: a floating window must not clip its resize handles, nor go under MIN_SIZE: %q", box)
	}
	for _, want := range []string{
		"#dock .dv-resize-container > .dv-resize-handle-left { left: auto; right: 100%; width: 6px; }",
		"#dock .dv-resize-container > .dv-resize-handle-right { left: 100%; width: 6px; }",
		"#dock .dv-resize-container > .dv-resize-handle-bottom { top: 100%; height: 6px; }",
	} {
		if !hasLine(css, want) {
			t.Errorf("web/style.css: no %q", want)
		}
	}
}

// Start's list is plain buttons: the ARIA menu role promises arrow keys, which it has not.
func TestStartListIsNotAnARIAMenu(t *testing.T) {
	if regexp.MustCompile(`role="menu|aria-haspopup="menu`).MatchString(code(t, "web/index.html")) {
		t.Error("web/index.html: role=menu without arrow-key handling")
	}
}

// Dockview's own smallest window is 20x20; app.js raises it through statics that an upgrade could rename.
func TestDockviewHasOurMinimum(t *testing.T) {
	want := "for (const fg of dock.component?.floatingGroups || []) Object.assign(fg.overlay.constructor, { MINIMUM_WIDTH: MIN_SIZE.width, MINIMUM_HEIGHT: MIN_SIZE.height });"
	if !hasLine(read(t, "web/app.js"), want) {
		t.Error("web/app.js does not give Dockview the minimum size")
	}
	for _, static := range []string{".MINIMUM_WIDTH=", ".MINIMUM_HEIGHT="} {
		if !strings.Contains(read(t, "web/vendor/dockview-core-8.6.2.esm.min.js"), static) {
			t.Errorf("the vendored Dockview has no %q: find its minimum size again", static)
		}
	}
}

// Dropping a floating window at an edge tiles it: app.js listens to events that Dockview's API does not have.
func TestDockviewSaysWhenAWindowIsDragged(t *testing.T) {
	for _, event := range []string{"this.onDidStartFloatingGroupDrag=", "this.onDidEndFloatingGroupDrag="} {
		if !strings.Contains(read(t, "web/vendor/dockview-core-8.6.2.esm.min.js"), event) {
			t.Errorf("the vendored Dockview has no %q: find its drag events again", event)
		}
	}
}
