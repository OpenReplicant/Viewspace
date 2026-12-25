package viewspace

// The Caddyfile run by a real Caddy: each sign-in kind adapted and validated, and what a request gets. It uses the
// Caddy named by VIEWSPACE_TEST_CADDY, or `caddy` on PATH, and is skipped without one. portal and sso need the plugins
// of caddy/Containerfile: without them those parts are skipped, or fail with VIEWSPACE_TEST_PLUGINS=1 (CI).

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"
)

func caddyBinary(t *testing.T) string {
	t.Helper()
	if c := os.Getenv("VIEWSPACE_TEST_CADDY"); c != "" {
		return c
	}
	c, err := exec.LookPath("caddy")
	if err != nil {
		t.Skip("no caddy (VIEWSPACE_TEST_CADDY)")
	}
	return c
}

func needPlugins(t *testing.T, caddy string) {
	t.Helper()
	out, err := exec.Command(caddy, "list-modules").Output()
	if err != nil {
		t.Fatal(err)
	}
	if hasLine(string(out), "security") && hasLine(string(out), "http.handlers.webdav") {
		return
	}
	if os.Getenv("VIEWSPACE_TEST_PLUGINS") == "1" {
		t.Fatalf("%s lacks the plugins of caddy/Containerfile", caddy)
	}
	t.Skip("this caddy lacks the plugins of caddy/Containerfile")
}

func random(t *testing.T) string {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b)
}

func freePort(t *testing.T) string {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return strconv.Itoa(l.Addr().(*net.TCPAddr).Port)
}

// A desktop for a test: its environment, and the upstream that is both its MCP server and its web UI.
type desk struct {
	caddy, url, web string
	env             map[string]string
}

func newDesk(t *testing.T, caddy, mode string, more map[string]string) desk {
	t.Helper()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// says what reached it, so a test can see what Caddy kept back
		w.Header().Set("Got-Authorization", r.Header.Get("Authorization"))
		w.Header().Set("Got-Cookie", r.Header.Get("Cookie"))
		io.WriteString(w, "upstream")
	}))
	t.Cleanup(upstream.Close)
	host := strings.TrimPrefix(upstream.URL, "http://")
	dir := t.TempDir()
	gen, state := filepath.Join(dir, "gen"), filepath.Join(dir, "state")
	port, web := freePort(t), freePort(t)
	for _, d := range []string{gen, filepath.Join(state, "files")} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	for name, s := range map[string]string{
		"config.json": `{}`, "servers.json": `[]`, "apps.json": `[]`,
		"servers.caddy": "import mcp one " + host + "\nimport mcp two " + host + "\n",
		"apps.caddy":    "import app ui " + web + " " + host + "\n",
	} {
		if err := os.WriteFile(filepath.Join(gen, name), []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	here, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	env := map[string]string{
		"HOME": dir, "XDG_DATA_HOME": dir, "XDG_CONFIG_HOME": dir,
		"VIEWSPACE_SIGNIN": mode, "VIEWSPACE_PORT": port, "VIEWSPACE_SANDBOX_PORT": freePort(t),
		"VIEWSPACE_WEB": filepath.Join(here, "web"), "VIEWSPACE_CADDY": filepath.Join(here, "caddy"),
		"VIEWSPACE_GEN": gen, "VIEWSPACE_STATE": state,
	}
	for k, v := range more {
		env[k] = v
	}
	return desk{caddy: caddy, url: "http://127.0.0.1:" + port, web: "http://127.0.0.1:" + web, env: env}
}

func (d desk) command(args ...string) *exec.Cmd {
	c := exec.Command(d.caddy, append(args, "--config", "Caddyfile", "--adapter", "caddyfile")...)
	c.Env = []string{"PATH=" + os.Getenv("PATH")}
	for k, v := range d.env {
		c.Env = append(c.Env, k+"="+v)
	}
	return c
}

// run starts Caddy and waits for the desktop to listen.
func (d desk) run(t *testing.T) {
	t.Helper()
	c := d.command("run")
	var log bytes.Buffer
	c.Stderr = &log
	if err := c.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Process.Kill(); c.Wait() })
	for i := 0; i < 200; i++ {
		if conn, err := net.Dial("tcp", strings.TrimPrefix(d.url, "http://")); err == nil {
			conn.Close()
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	c.Process.Kill()
	c.Wait()
	t.Fatalf("caddy did not start:\n%s", log.String())
}

// A request that does not follow redirects.
func send(t *testing.T, client *http.Client, method, to string, header map[string]string, body string) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequest(method, to, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range header {
		if k == "Host" {
			req.Host = v
		}
		req.Header.Set(k, v)
	}
	c := http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if client != nil {
		c.Jar = client.Jar
	}
	res, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res, string(b)
}

func status(t *testing.T, client *http.Client, method, to string, header map[string]string, want int) *http.Response {
	t.Helper()
	res, body := send(t, client, method, to, header, "")
	if res.StatusCode != want {
		t.Errorf("%s %s %v: %d, want %d (%.200s)", method, to, header, res.StatusCode, want, body)
	}
	return res
}

// An OpenID Connect provider's discovery and keys, enough for sso to start.
func provider(t *testing.T) string {
	var at string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			io.WriteString(w, `{"issuer":"`+at+`","authorization_endpoint":"`+at+`/auth","token_endpoint":"`+at+
				`/token","jwks_uri":"`+at+`/keys","response_types_supported":["code"],"id_token_signing_alg_values_supported":["RS256"]}`)
		case "/keys":
			io.WriteString(w, `{"keys":[{"kty":"RSA","use":"sig","alg":"RS256","kid":"test","e":"AQAB","n":"`+
				strings.Repeat("sXch", 85)+`sQ"}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(s.Close)
	at = s.URL
	return at
}

func TestCaddyValidatesEachSignIn(t *testing.T) {
	caddy := caddyBinary(t)
	for _, mode := range []string{"off", "password", "portal", "sso"} {
		t.Run(mode, func(t *testing.T) {
			more := map[string]string{}
			if mode == "portal" || mode == "sso" {
				needPlugins(t, caddy)
				more = map[string]string{"VIEWSPACE_PASSWORD": random(t), "VIEWSPACE_TOKEN_SECRET": random(t),
					"VIEWSPACE_FILES": "on", "VIEWSPACE_CREDENTIALS": "endpoint", "VIEWSPACE_CREDENTIALS_URL": "127.0.0.1:8290"}
			}
			if mode == "sso" {
				more["VIEWSPACE_OIDC_URL"], more["VIEWSPACE_OIDC_CLIENT_ID"], more["VIEWSPACE_OIDC_CLIENT_SECRET"] = provider(t), "test", random(t)
			}
			d := newDesk(t, caddy, mode, more)
			for _, step := range []string{"adapt", "validate"} {
				if out, err := d.command(step).CombinedOutput(); err != nil {
					t.Fatalf("caddy %s: %v\n%s", step, err, out)
				}
			}
		})
	}
}

func TestSignInOff(t *testing.T) {
	d := newDesk(t, caddyBinary(t), "off", nil)
	d.run(t)
	res := status(t, nil, "GET", d.url+"/", nil, 200)
	if csp := res.Header.Get("Content-Security-Policy"); !strings.Contains(csp, "frame-ancestors 'self'") {
		t.Errorf("the desktop may be framed by another site: %q", csp)
	}
	res = status(t, nil, "POST", d.url+"/mcp/one/mcp", map[string]string{"Sec-Fetch-Site": "same-origin", "Authorization": "Basic x", "Cookie": "a=b"}, 200)
	if res.Header.Get("Got-Authorization") != "" || res.Header.Get("Got-Cookie") != "" {
		t.Error("an MCP server got the browser's Authorization or Cookie")
	}
	for _, site := range []string{"cross-site", "same-site"} {
		status(t, nil, "POST", d.url+"/mcp/one/mcp", map[string]string{"Sec-Fetch-Site": site}, 403)
		status(t, nil, "POST", d.url+"/mcp/two/mcp", map[string]string{"Sec-Fetch-Site": site}, 403)
	}
	// a name made to resolve here (DNS rebinding) is not answered
	for _, path := range []string{"/", "/mcp/one/mcp", "/_session", "/servers.json"} {
		status(t, nil, "GET", d.url+path, map[string]string{"Host": "evil.example"}, 403)
	}
	status(t, nil, "GET", d.url+"/", map[string]string{"Host": "localhost:1234"}, 200)
}

func TestSignInPassword(t *testing.T) {
	caddy, password, key := caddyBinary(t), random(t), random(t)
	hash := exec.Command(caddy, "hash-password")
	hash.Stdin = strings.NewReader(password + "\n")
	out, err := hash.Output()
	if err != nil {
		t.Fatal(err)
	}
	d := newDesk(t, caddy, "password", map[string]string{"VIEWSPACE_ACCOUNTS": "owner " + strings.TrimSpace(string(out)),
		"VIEWSPACE_KEYS": "owner " + key, "VIEWSPACE_LOGINS": key + `/ui "Bearer for-ui"`})
	d.run(t)
	for _, path := range []string{"/", "/app.js", "/mcp/one/mcp", "/_session", "/_files/settings.json"} {
		status(t, nil, "GET", d.url+path, nil, 401)
	}
	req, _ := http.NewRequest("GET", d.url+"/", nil)
	req.SetBasicAuth("owner", password)
	res := status(t, nil, "GET", d.url+"/", map[string]string{"Authorization": req.Header.Get("Authorization")}, 200)
	cookie := res.Header.Get("Set-Cookie")
	for _, want := range []string{"viewspace_key=" + key, "HttpOnly", "SameSite=Strict"} {
		if !strings.Contains(cookie, want) {
			t.Errorf("the key's cookie lacks %s", strings.ReplaceAll(want, key, "<key>"))
		}
	}
	// the web UI: the key's holder gets its credential, and the key does not reach it
	res = status(t, nil, "GET", d.web+"/", map[string]string{"Cookie": "viewspace_key=" + key}, 200)
	if res.Header.Get("Got-Authorization") != "Bearer for-ui" || strings.Contains(res.Header.Get("Got-Cookie"), "viewspace_key") {
		t.Error("the web UI did not get the credential, or got the key")
	}
	res = status(t, nil, "GET", d.web+"/", map[string]string{"Cookie": "viewspace_key=none"}, 200)
	if res.Header.Get("Got-Authorization") != "" {
		t.Error("someone unknown got a credential")
	}
}

func TestSignInPortal(t *testing.T) {
	caddy := caddyBinary(t)
	needPlugins(t, caddy)
	password := random(t)
	d := newDesk(t, caddy, "portal", map[string]string{"VIEWSPACE_PASSWORD": password, "VIEWSPACE_TOKEN_SECRET": random(t), "VIEWSPACE_FILES": "on"})
	d.run(t)
	for _, path := range []string{"/", "/mcp/one/mcp", "/_session", "/_files/settings.json"} {
		status(t, nil, "GET", d.url+path, nil, 302)
	}
	status(t, nil, "GET", d.web+"/", nil, 302)

	// signs in as a browser does, from the address it asked for; returns where it ends up, or the first place off this host
	signIn := func(from string) (*http.Client, string) {
		jar, _ := cookiejar.New(nil)
		client := &http.Client{Jar: jar}
		at := from
		var body string
		follow := func(method, to string, form url.Values) {
			t.Helper()
			for i := 0; i < 8; i++ {
				header := map[string]string{}
				if form != nil {
					header["Content-Type"] = "application/x-www-form-urlencoded"
				}
				res, b := send(t, client, method, to, header, form.Encode())
				for _, c := range res.Header.Values("Set-Cookie") {
					if strings.HasPrefix(c, "AUTHP_") && !strings.Contains(c, "HttpOnly") {
						t.Errorf("a script can read the cookie %s", c[:strings.Index(c, "=")])
					}
					if strings.HasPrefix(c, "AUTHP_ACCESS_TOKEN=") && !strings.Contains(strings.ToLower(c), "samesite=lax") {
						t.Error("the session's cookie has no SameSite=Lax")
					}
				}
				at, body = to, b
				next, err := res.Location()
				if err != nil {
					return
				}
				to, method, form = next.String(), "GET", nil
				if next.Hostname() != "127.0.0.1" {
					at = to
					return
				}
			}
		}
		follow("GET", from, nil)
		follow("POST", d.url+"/auth/login", url.Values{"username": {"owner"}, "realm": {"local"}})
		action := regexp.MustCompile(`action="(/auth/sandbox/[^"]+)"`).FindStringSubmatch(body)
		if action == nil {
			t.Fatalf("no password form at %s", at)
		}
		follow("POST", d.url+action[1], url.Values{"secret": {password}})
		return client, at
	}
	client, at := signIn(d.url + "/")
	if at != d.url+"/" {
		t.Errorf("after signing in: %s, want the desktop", at)
	}
	res := status(t, client, "GET", d.url+"/", nil, 200)
	if !strings.Contains(res.Header.Get("Content-Security-Policy"), "frame-ancestors 'self'") {
		t.Error("the desktop may be framed by another site")
	}
	status(t, client, "POST", d.url+"/mcp/one/mcp", map[string]string{"Sec-Fetch-Site": "same-site"}, 403)
	status(t, client, "PUT", d.url+"/_files/a", map[string]string{"Sec-Fetch-Site": "cross-site"}, 403)
	// the page makes its user's folder before the first save (app.js)
	status(t, client, "MKCOL", d.url+"/_files/", map[string]string{"Sec-Fetch-Site": "same-origin"}, 201)
	status(t, client, "PUT", d.url+"/_files/a", map[string]string{"Sec-Fetch-Site": "same-origin"}, 201)
	res = status(t, client, "GET", d.url+"/_files/a", nil, 200)
	if !strings.Contains(strings.Join(res.Header.Values("Content-Security-Policy"), ","), "sandbox") {
		t.Error("a saved file may run scripts on the desktop's origin")
	}
	// no redirect off this host after signing in
	for _, evil := range []string{"http://evil.example/", "//evil.example/", "http://127.0.0.1:1@evil.example/"} {
		for _, page := range []string{"/auth/?redirect_url=", "/auth/login?redirect_url="} {
			if _, at := signIn(d.url + page + url.QueryEscape(evil)); !strings.HasPrefix(at, d.url+"/") {
				t.Errorf("%s%s: signed in and sent to %s", page, evil, at)
			}
		}
	}
}

// One Caddy version everywhere: the plugins' image, the stock image in try.sh and the README, and CI.
func TestOneCaddyVersion(t *testing.T) {
	m := regexp.MustCompile(`xcaddy build v([0-9.]+)`).FindStringSubmatch(read(t, "caddy/Containerfile"))
	if m == nil {
		t.Fatal("no version in caddy/Containerfile")
	}
	for _, f := range []string{"caddy/Containerfile", "try.sh", "README.md", ".github/workflows/test.yml"} {
		found := regexp.MustCompile(`caddy:([0-9]+\.[0-9]+\.[0-9]+)`).FindAllStringSubmatch(read(t, f), -1)
		if len(found) == 0 {
			t.Errorf("%s names no Caddy image", f)
		}
		for _, v := range found {
			if v[1] != m[1] {
				t.Errorf("%s: Caddy %s, caddy/Containerfile builds %s", f, v[1], m[1])
			}
		}
	}
}
