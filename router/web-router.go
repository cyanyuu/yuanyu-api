package router

import (
	"embed"
	"net/http"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/controller"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/gin-contrib/gzip"
	"github.com/gin-gonic/gin"
)

// WebAssets holds the embedded dashboard frontend assets.
type WebAssets struct {
	BuildFS   embed.FS
	IndexPage []byte
}

func SetWebRouter(router *gin.Engine, assets WebAssets, pluginDispatcher gin.HandlerFunc) {
	frontendFS := common.EmbedFolder(assets.BuildFS, "web/dist")
	compress := gzip.Gzip(gzip.DefaultCompression)
	serveFiles := middleware.ServeFrontendFiles(frontendFS)

	router.NoRoute(
		pluginDispatcher,
		middleware.RouteTag("web"),
		func(c *gin.Context) {
			// ServeFrontendFiles sends build files already compressed.
			if !frontendFS.Exists("/", c.Request.URL.Path) {
				compress(c)
			}
		},
		middleware.AccessTokenAudit(),
		middleware.GlobalWebRateLimit(frontendFS),
		middleware.Cache(),
		func(c *gin.Context) {
			switch c.Request.URL.Path {
			case "/robots.txt", "/sitemap.xml":
				serveDiscovery(c, currentSEOConfig())
				c.Abort()
			case "/index.html":
				c.Header("Cache-Control", "no-cache")
				c.Redirect(http.StatusMovedPermanently, "/")
				c.Abort()
			default:
				serveFiles(c)
			}
		},
		func(c *gin.Context) {
			if strings.HasPrefix(c.Request.RequestURI, "/v1") || strings.HasPrefix(c.Request.RequestURI, "/api") || strings.HasPrefix(c.Request.RequestURI, "/assets") {
				controller.RelayNotFound(c)
				return
			}
			c.Header("Cache-Control", "no-cache")
			config := currentSEOConfig()
			page := config.page(c.Request.URL.Path)
			if !page.Indexable || config.Origin == "" {
				c.Header("X-Robots-Tag", "noindex, follow")
			}
			c.Data(http.StatusOK, "text/html; charset=utf-8", renderSEO(assets.IndexPage, config, page))
		},
	)
}
