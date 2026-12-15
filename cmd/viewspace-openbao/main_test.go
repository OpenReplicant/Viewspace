package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// fakeBao is an OpenBao with one AppRole and a KV v2 mount `secret`.
type fakeBao struct {
	mu       sync.Mutex
	secrets  map[string]map[string]any // path under secret/data/ -> fields
	logins   int
	reads    int
	lease    int
	badToken bool // answers 403 to the current token once
	status   int  // when set, the status every read answers
	srv      *httptest.Server
}

func newFake(t *testing.T) *fakeBao {
	f := &fakeBao{secrets: map[string]map[string]any{}, lease: 3600}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if r.URL.Path == "/v1/auth/approle/login" && r.Method == "POST" {
			var b map[string]string
			json.NewDecoder(r.Body).Decode(&b)
			if b["role_id"] != "role" || b["secret_id"] != "sid" {
				http.Error(w, `{"errors":["invalid role or secret ID"]}`, 400)
				return
			}
			f.logins++
			json.NewEncoder(w).Encode(map[string]any{"auth": map[string]any{
				"client_token": "tok" + string(rune('0'+f.logins)), "lease_duration": f.lease}})
			return
		}
		const p = "/v1/secret/data/"
		if len(r.URL.Path) > len(p) && r.URL.Path[:len(p)] == p && r.Method == "GET" {
			if f.badToken {
				f.badToken = false
				http.Error(w, `{"errors":["permission denied"]}`, 403)
				return
			}
			if r.Header.Get("X-Vault-Token") == "" {
				http.Error(w, `{"errors":["missing client token"]}`, 403)
				return
			}
			f.reads++
			if f.status != 0 {
				http.Error(w, `{"errors":["boom"]}`, f.status)
				return
			}
			fields, ok := f.secrets[r.URL.Path[len(p):]]
			if !ok {
				http.Error(w, `{"errors":[]}`, 404)
				return
			}
			json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"data": fields, "metadata": map[string]any{"version": 1}}})
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func setup(t *testing.T, f *fakeBao) (*server, *time.Time) {
	s := newServer(config{Addr: f.srv.URL, Mount: "secret", RoleID: "role", SecretID: "sid", CacheTTL: 30 * time.Second})
	clock := time.Unix(1_000_000, 0)
	s.now = func() time.Time { return clock }
	return s, &clock
}

func get(s *server, user, app string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", "/credential", nil)
	if user != "" {
		r.Header.Set("X-Viewspace-User", user)
	}
	if app != "" {
		r.Header.Set("X-Viewspace-App", app)
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	return w
}

func TestHit(t *testing.T) {
	f := newFake(t)
	f.secrets["viewspace/owner@localhost/grafana"] = map[string]any{"authorization": "Basic YTpi"}
	s, _ := setup(t, f)
	w := get(s, "owner@localhost", "grafana")
	if w.Code != 200 || w.Header().Get("X-Viewspace-Login") != "Basic YTpi" {
		t.Fatalf("got %d %q", w.Code, w.Header().Get("X-Viewspace-Login"))
	}
}

func TestMissIsNoContent(t *testing.T) {
	f := newFake(t)
	f.secrets["viewspace/owner/nofield"] = map[string]any{"other": "x"}
	s, _ := setup(t, f)
	for _, app := range []string{"nothing", "nofield"} {
		w := get(s, "owner", app)
		if w.Code != 204 || w.Header().Get("X-Viewspace-Login") != "" {
			t.Errorf("%s: got %d %v", app, w.Code, w.Header())
		}
	}
}

func TestErrorsAre502AndNotCached(t *testing.T) {
	f := newFake(t)
	f.secrets["viewspace/owner/app"] = map[string]any{"authorization": "Bearer x"}
	s, _ := setup(t, f)
	f.status = 500
	if w := get(s, "owner", "app"); w.Code != 502 {
		t.Fatalf("500 from OpenBao: got %d", w.Code)
	}
	f.status = 0
	if w := get(s, "owner", "app"); w.Code != 200 {
		t.Fatalf("after the error: got %d", w.Code)
	}
	// OpenBao down
	f.srv.Close()
	s2, _ := setup(t, f)
	if w := get(s2, "owner", "app"); w.Code != 502 {
		t.Fatalf("OpenBao down: got %d", w.Code)
	}
}

func TestWrongRole(t *testing.T) {
	f := newFake(t)
	s, _ := setup(t, f)
	s.cfg.SecretID = "wrong"
	if w := get(s, "owner", "app"); w.Code != 502 {
		t.Fatalf("got %d", w.Code)
	}
}

func TestBadNames(t *testing.T) {
	f := newFake(t)
	s, _ := setup(t, f)
	for _, c := range [][2]string{
		{"", "app"}, {"owner", ""}, {"..", "app"}, {".", "app"}, {"owner", ".."},
		{"a/b", "app"}, {"owner", "a/../b"}, {"owner", "a b"}, {"owner", "a%2fb"}, {"o\\w", "app"},
		{"owner", "app?x=1"}, {"owner", "app#"}, {"owner;", "app"}, {"ünï", "app"},
	} {
		if w := get(s, c[0], c[1]); w.Code != 400 {
			t.Errorf("%q %q: got %d", c[0], c[1], w.Code)
		}
	}
	long := make([]byte, 129)
	for i := range long {
		long[i] = 'a'
	}
	if w := get(s, string(long), "app"); w.Code != 400 {
		t.Errorf("long: got %d", w.Code)
	}
	if f.logins != 0 || f.reads != 0 {
		t.Errorf("OpenBao was asked for a bad name: %d logins, %d reads", f.logins, f.reads)
	}
	r := httptest.NewRequest("GET", "/other", nil)
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	if w.Code != 404 {
		t.Errorf("other path: %d", w.Code)
	}
}

func TestCacheHitsAndMisses(t *testing.T) {
	f := newFake(t)
	f.secrets["viewspace/owner/app"] = map[string]any{"authorization": "Basic one"}
	s, clock := setup(t, f)
	get(s, "owner", "app")
	get(s, "owner", "app")
	get(s, "owner", "gone")
	get(s, "owner", "gone")
	if f.reads != 2 {
		t.Fatalf("reads within the cache time: %d, want 2 (a miss is cached too)", f.reads)
	}
	f.secrets["viewspace/owner/app"] = map[string]any{"authorization": "Basic two"}
	f.secrets["viewspace/owner/gone"] = map[string]any{"authorization": "Basic new"}
	if w := get(s, "owner", "app"); w.Header().Get("X-Viewspace-Login") != "Basic one" {
		t.Errorf("cached: %q", w.Header().Get("X-Viewspace-Login"))
	}
	*clock = clock.Add(31 * time.Second)
	if w := get(s, "owner", "app"); w.Header().Get("X-Viewspace-Login") != "Basic two" {
		t.Errorf("after the cache time: %q", w.Header().Get("X-Viewspace-Login"))
	}
	if w := get(s, "owner", "gone"); w.Code != 200 {
		t.Errorf("miss after the cache time: %d", w.Code)
	}
}

func TestTokenRenewedBeforeItsTTL(t *testing.T) {
	f := newFake(t)
	f.lease = 90
	f.secrets["viewspace/owner/app"] = map[string]any{"authorization": "Basic x"}
	s, clock := setup(t, f)
	s.cfg.CacheTTL = 0
	get(s, "owner", "app")
	*clock = clock.Add(59 * time.Second)
	get(s, "owner", "app")
	if f.logins != 1 {
		t.Fatalf("logins before 2/3 of the lease: %d", f.logins)
	}
	*clock = clock.Add(2 * time.Second) // 61 s of 90
	get(s, "owner", "app")
	if f.logins != 2 {
		t.Fatalf("logins after 2/3 of the lease: %d", f.logins)
	}
}

func TestRevokedTokenLogsInAgain(t *testing.T) {
	f := newFake(t)
	f.secrets["viewspace/owner/app"] = map[string]any{"authorization": "Basic x"}
	s, _ := setup(t, f)
	s.cfg.CacheTTL = 0
	get(s, "owner", "app")
	f.badToken = true
	if w := get(s, "owner", "app"); w.Code != 200 || f.logins != 2 {
		t.Fatalf("got %d with %d logins", w.Code, f.logins)
	}
}

func TestSecretIDFileIsReadAtEachLogin(t *testing.T) {
	f := newFake(t)
	f.lease = 3
	f.secrets["viewspace/owner/app"] = map[string]any{"authorization": "Basic x"}
	file := filepath.Join(t.TempDir(), "sid")
	os.WriteFile(file, []byte("wrong\n"), 0o600)
	s, clock := setup(t, f)
	s.cfg.SecretID, s.cfg.SecretIDFile, s.cfg.CacheTTL = "", file, 0
	if w := get(s, "owner", "app"); w.Code != 502 {
		t.Fatalf("wrong secret id: %d", w.Code)
	}
	os.WriteFile(file, []byte("sid\n"), 0o600)
	if w := get(s, "owner", "app"); w.Code != 200 {
		t.Fatalf("right secret id: %d", w.Code)
	}
	*clock = clock.Add(time.Minute)
	os.WriteFile(file, []byte("wrong\n"), 0o600)
	if w := get(s, "owner", "app"); w.Code != 502 {
		t.Fatalf("rotated to a wrong one: %d", w.Code)
	}
}
