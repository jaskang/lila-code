package server

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/jarax/lila-code/core/internal/service"
	"github.com/jarax/lila-code/core/internal/store"
)

func TestOriginAndHostGuardBlocksCrossSiteAndDNSRebinding(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer st.Close()

	svc := service.New(service.Config{
		DataDir:   dir,
		AuthToken: "test-secret",
	}, st)

	h := New(svc)

	cases := []struct {
		name      string
		host      string
		origin    string
		fetchSite string
		token     string
		wantCode  int
	}{
		{name: "native macOS client allowed", host: "127.0.0.1:47910", token: "test-secret", wantCode: http.StatusOK},
		{name: "localhost loopback origin allowed", host: "localhost:47910", origin: "http://localhost:47910", token: "test-secret", wantCode: http.StatusOK},
		{name: "DNS rebinding evil host blocked", host: "evil.attacker.com:47910", token: "test-secret", wantCode: http.StatusForbidden},
		{name: "evil browser origin blocked", host: "127.0.0.1:47910", origin: "https://evil.example", token: "test-secret", wantCode: http.StatusForbidden},
		{name: "null sandbox origin blocked", host: "127.0.0.1:47910", origin: "null", token: "test-secret", wantCode: http.StatusForbidden},
		{name: "cross-site sec-fetch-site blocked", host: "127.0.0.1:47910", fetchSite: "cross-site", token: "test-secret", wantCode: http.StatusForbidden},
		{name: "missing auth token unauthorized", host: "127.0.0.1:47910", wantCode: http.StatusUnauthorized},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:47910/v1/workspace", nil)
			req.Host = tc.host
			if tc.origin != "" {
				req.Header.Set("Origin", tc.origin)
			}
			if tc.fetchSite != "" {
				req.Header.Set("Sec-Fetch-Site", tc.fetchSite)
			}
			if tc.token != "" {
				req.Header.Set("Authorization", "Bearer "+tc.token)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != tc.wantCode {
				t.Fatalf("got status %d, want %d (body=%s)", rec.Code, tc.wantCode, rec.Body.String())
			}
		})
	}
}
