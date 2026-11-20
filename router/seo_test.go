package router

import (
	"embed"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestSEOPublicHTMLAndDiscovery(t *testing.T) {
	oldName, oldLogo, oldAddress := common.SystemName, common.Logo, system_setting.ServerAddress
	oldOptions := common.OptionMap
	common.SystemName, common.Logo = `yuanyuapi </script><script>alert(1)</script>`, "/logo.png"
	system_setting.ServerAddress = "https://gateway.example/"
	common.OptionMap = map[string]string{"About": "Our platform"}
	t.Cleanup(func() {
		common.SystemName, common.Logo, system_setting.ServerAddress = oldName, oldLogo, oldAddress
		common.OptionMap = oldOptions
	})
	index, err := os.ReadFile("../web/index.html")
	require.NoError(t, err)
	router := gin.New()
	SetWebRouter(router, WebAssets{BuildFS: embed.FS{}, IndexPage: index}, func(c *gin.Context) { c.Next() })
	for _, tc := range []struct {
		path, contentType, contains string
	}{
		{"/?aff=secret", "text/html", `<link rel="canonical" href="https://gateway.example/">`},
		{"/pricing?search=model", "text/html", " | Pricing</title>"},
		{"/", "text/html", `<script type="application/ld+json">`},
		{"/robots.txt", "text/plain", "Sitemap: https://gateway.example/sitemap.xml"},
		{"/sitemap.xml", "application/xml", "<loc>https://gateway.example/pricing</loc>"},
	} {
		t.Run(tc.path, func(t *testing.T) {
			response := httptest.NewRecorder()
			router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, tc.path, nil))
			require.Equal(t, http.StatusOK, response.Code)
			assert.Contains(t, response.Header().Get("Content-Type"), tc.contentType)
			assert.Equal(t, "no-cache", response.Header().Get("Cache-Control"))
			assert.Contains(t, response.Body.String(), tc.contains)
			assert.NotContains(t, response.Body.String(), "aff=secret")
			assert.NotContains(t, response.Body.String(), "<script>alert(1)</script>")
		})
	}

	common.OptionMap["HeaderNavModules"] = `{"pricing":{"enabled":true,"requireAuth":true}}`
	for _, path := range []string{"/pricing", "/dashboard", "/unknown-page"} {
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
		assert.Equal(t, "noindex, follow", response.Header().Get("X-Robots-Tag"))
		assert.Contains(t, response.Body.String(), `content="noindex,follow"`)
		assert.NotContains(t, response.Body.String(), `rel="canonical"`)
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/sitemap.xml", nil))
	assert.NotContains(t, response.Body.String(), "/pricing")
	assert.NotContains(t, response.Body.String(), "/dashboard")
	assert.NotContains(t, response.Body.String(), "/privacy-policy")
	response = httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/index.html", nil))
	assert.Equal(t, http.StatusMovedPermanently, response.Code)
	assert.Equal(t, "/", response.Header().Get("Location"))

	system_setting.ServerAddress = "http://localhost:3000"
	response = httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/sitemap.xml", nil))
	assert.Equal(t, http.StatusServiceUnavailable, response.Code)
}

func TestSEORejectsInvalidCanonicalOrigins(t *testing.T) {
	for _, address := range []string{"", "javascript:alert(1)", "//attacker.example", "https://user:password@example.com", "http://localhost:3000", "http://127.0.0.1", "http://[::1]", "http://192.168.1.1", "https://example.com/path", "https://example.com?token=secret"} {
		t.Run(address, func(t *testing.T) { assert.Empty(t, seoOrigin(address)) })
	}
	assert.Equal(t, "https://gateway.example", seoOrigin("https://gateway.example/"))
}

func TestSEOProductionHTML(t *testing.T) {
	index, err := os.ReadFile("../web/dist/index.html")
	if os.IsNotExist(err) {
		t.Skip("frontend build is not available")
	}
	require.NoError(t, err)
	config := seoConfig{Name: "yuanyuapi", Origin: "https://gateway.example", Pages: []seoPage{{Path: "/", Title: "AI API Gateway", Indexable: true}}}
	page := renderSEO(index, config, config.Pages[0])
	assert.Contains(t, string(page), "<title>yuanyuapi | AI API Gateway</title>")
	assert.Contains(t, string(page), `<link rel="canonical" href="https://gateway.example/">`)
	assert.NotContains(t, string(page), `content="noindex,follow"`)
}
