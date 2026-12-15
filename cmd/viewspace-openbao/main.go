// viewspace-openbao answers Viewspace's credential endpoint (README, "Where a web UI's credential comes from") from
// OpenBao: for user U and web UI A it reads the KV v2 secret MOUNT/viewspace/U/A and returns its field `authorization`
// (the whole Authorization value) in X-Viewspace-Login.
//
//	GET /credential   X-Viewspace-User: U   X-Viewspace-App: A
//	  200 with X-Viewspace-Login   the credential
//	  204                          none (no such secret, or it has no `authorization`): the web UI's own sign-in
//	  400                          no user or app, or a name with a character outside [A-Za-z0-9@._+-]
//	  502                          OpenBao did not answer, or answered something else
//
// Written against OpenBao v2.7.3 (docs read at that tag, website/content/docs/api/):
//   - AppRole login: POST /v1/auth/approle/login, {"role_id","secret_id"} -> auth.client_token, auth.lease_duration (s)
//   - KV v2 read: GET /v1/MOUNT/data/PATH, header X-Vault-Token -> data.data (the fields); 404 when there is none
//
// Standard library only. It serves plain HTTP on a loopback address: only Caddy should reach it.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

// A name that goes into an OpenBao path: no slash, no "..", nothing but these characters.
var nameRE = regexp.MustCompile(`^[A-Za-z0-9@._+-]{1,128}$`)

func validName(s string) bool {
	return nameRE.MatchString(s) && strings.Trim(s, ".") != ""
}

type config struct {
	Addr         string // OpenBao's address, http://HOST:PORT
	Mount        string // the KV v2 mount
	RoleID       string
	SecretID     string
	SecretIDFile string
	CacheTTL     time.Duration
}

type entry struct {
	login   string // "" is a miss
	expires time.Time
}

type server struct {
	cfg    config
	client *http.Client
	now    func() time.Time

	mu      sync.Mutex
	token   string
	renewAt time.Time
	cache   map[string]entry
}

func newServer(cfg config) *server {
	return &server{
		cfg:    cfg,
		client: &http.Client{Timeout: 10 * time.Second},
		now:    time.Now,
		cache:  map[string]entry{},
	}
}

func (s *server) secretID() (string, error) {
	if s.cfg.SecretIDFile != "" {
		// read at each login, so a rotated file is used
		b, err := os.ReadFile(s.cfg.SecretIDFile)
		if err != nil {
			return "", err
		}
		return strings.TrimSpace(string(b)), nil
	}
	return s.cfg.SecretID, nil
}

// do sends one request to OpenBao and returns its status and body.
func (s *server) do(ctx context.Context, method, path, token string, body []byte) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(s.cfg.Addr, "/")+path, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	if token != "" {
		req.Header.Set("X-Vault-Token", token)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return resp.StatusCode, b, err
}

// login gets a token by AppRole. The token is used until two thirds of its lease have passed, then a new one is got
// (a login again, not a renewal: it needs only the role, and the secret id's file may have been rotated).
func (s *server) login(ctx context.Context) error {
	sid, err := s.secretID()
	if err != nil {
		return fmt.Errorf("secret id: %w", err)
	}
	body, _ := json.Marshal(map[string]string{"role_id": s.cfg.RoleID, "secret_id": sid})
	code, b, err := s.do(ctx, "POST", "/v1/auth/approle/login", "", body)
	if err != nil {
		return err
	}
	if code != 200 {
		return fmt.Errorf("approle login: status %d", code)
	}
	var r struct {
		Auth struct {
			ClientToken   string `json:"client_token"`
			LeaseDuration int    `json:"lease_duration"`
		} `json:"auth"`
	}
	if err := json.Unmarshal(b, &r); err != nil || r.Auth.ClientToken == "" {
		return errors.New("approle login: no client_token")
	}
	lease := time.Duration(r.Auth.LeaseDuration) * time.Second
	if lease <= 0 {
		lease = 60 * time.Second // a token that does not expire: look again now and then
	}
	s.token = r.Auth.ClientToken
	s.renewAt = s.now().Add(lease * 2 / 3)
	return nil
}

// tokenFor returns a live token; mu is held.
func (s *server) tokenFor(ctx context.Context) (string, error) {
	if s.token == "" || !s.now().Before(s.renewAt) {
		if err := s.login(ctx); err != nil {
			s.token = ""
			return "", err
		}
	}
	return s.token, nil
}

// read returns the credential for user and app, "" when there is none.
func (s *server) read(ctx context.Context, user, app string) (string, error) {
	path := "/v1/" + url.PathEscape(s.cfg.Mount) + "/data/viewspace/" + url.PathEscape(user) + "/" + url.PathEscape(app)
	for attempt := 0; attempt < 2; attempt++ {
		s.mu.Lock()
		tok, err := s.tokenFor(ctx)
		s.mu.Unlock()
		if err != nil {
			return "", err
		}
		code, b, err := s.do(ctx, "GET", path, tok, nil)
		if err != nil {
			return "", err
		}
		switch code {
		case 200:
			var r struct {
				Data struct {
					Data map[string]any `json:"data"`
				} `json:"data"`
			}
			if err := json.Unmarshal(b, &r); err != nil {
				return "", errors.New("read: not JSON")
			}
			v, ok := r.Data.Data["authorization"]
			if !ok {
				return "", nil
			}
			str, ok := v.(string)
			if !ok || strings.ContainsAny(str, "\r\n") {
				return "", errors.New("read: authorization is not one line of text")
			}
			return str, nil
		case 404:
			return "", nil
		case 403:
			// the token was revoked or expired early: log in again, once
			s.mu.Lock()
			if s.token == tok {
				s.token = ""
			}
			s.mu.Unlock()
		default:
			return "", fmt.Errorf("read: status %d", code)
		}
	}
	return "", errors.New("read: status 403")
}

func (s *server) lookup(ctx context.Context, user, app string) (string, error) {
	key := user + "/" + app
	s.mu.Lock()
	if e, ok := s.cache[key]; ok && s.now().Before(e.expires) {
		s.mu.Unlock()
		return e.login, nil
	}
	s.mu.Unlock()
	login, err := s.read(ctx, user, app)
	if err != nil {
		return "", err // errors are not cached
	}
	if s.cfg.CacheTTL > 0 {
		s.mu.Lock()
		now := s.now()
		if len(s.cache) >= 1024 {
			for k, e := range s.cache {
				if !now.Before(e.expires) {
					delete(s.cache, k)
				}
			}
			if len(s.cache) >= 1024 {
				s.cache = map[string]entry{}
			}
		}
		s.cache[key] = entry{login, now.Add(s.cfg.CacheTTL)}
		s.mu.Unlock()
	}
	return login, nil
}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.Path != "/credential" {
		http.NotFound(w, r)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "GET only", http.StatusMethodNotAllowed)
		return
	}
	user, app := r.Header.Get("X-Viewspace-User"), r.Header.Get("X-Viewspace-App")
	if !validName(user) || !validName(app) {
		http.Error(w, "X-Viewspace-User and X-Viewspace-App: 1 to 128 of A-Za-z0-9@._+-", http.StatusBadRequest)
		return
	}
	login, err := s.lookup(r.Context(), user, app)
	if err != nil {
		log.Printf("credential for %s/%s: %v", user, app, err) // never the credential
		http.Error(w, "the credential store did not answer", http.StatusBadGateway)
		return
	}
	if login == "" {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("X-Viewspace-Login", login)
	w.WriteHeader(http.StatusOK)
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func main() {
	ttl, err := time.ParseDuration(envOr("VIEWSPACE_OPENBAO_CACHE", "30s"))
	if err != nil {
		log.Fatal("VIEWSPACE_OPENBAO_CACHE: ", err)
	}
	listen := flag.String("listen", envOr("VIEWSPACE_OPENBAO_LISTEN", "127.0.0.1:8290"), "address to serve on (VIEWSPACE_OPENBAO_LISTEN)")
	addr := flag.String("addr", envOr("VIEWSPACE_OPENBAO_ADDR", "http://127.0.0.1:8200"), "OpenBao's address (VIEWSPACE_OPENBAO_ADDR)")
	mount := flag.String("mount", envOr("VIEWSPACE_OPENBAO_MOUNT", "secret"), "the KV v2 mount (VIEWSPACE_OPENBAO_MOUNT)")
	cache := flag.Duration("cache", ttl, "how long an answer, a miss too, is kept (VIEWSPACE_OPENBAO_CACHE)")
	flag.Parse()
	cfg := config{
		Addr:         *addr,
		Mount:        *mount,
		RoleID:       os.Getenv("VIEWSPACE_OPENBAO_ROLE_ID"),
		SecretID:     os.Getenv("VIEWSPACE_OPENBAO_SECRET_ID"),
		SecretIDFile: os.Getenv("VIEWSPACE_OPENBAO_SECRET_ID_FILE"),
		CacheTTL:     *cache,
	}
	if cfg.RoleID == "" || (cfg.SecretID == "" && cfg.SecretIDFile == "") {
		log.Fatal("VIEWSPACE_OPENBAO_ROLE_ID and VIEWSPACE_OPENBAO_SECRET_ID (or _SECRET_ID_FILE) are required")
	}
	log.Printf("serving the credential endpoint on %s from OpenBao at %s, mount %s", *listen, cfg.Addr, cfg.Mount)
	log.Fatal((&http.Server{Addr: *listen, Handler: newServer(cfg), ReadHeaderTimeout: 10 * time.Second}).ListenAndServe())
}
