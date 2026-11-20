package router

import (
	"bytes"
	"html"
	"net"
	"net/http"
	"net/url"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
)

type seoPage struct {
	Path        string `json:"path"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Indexable   bool   `json:"indexable"`
}

type seoConfig struct {
	Name   string    `json:"name"`
	Origin string    `json:"origin"`
	Image  string    `json:"image"`
	Pages  []seoPage `json:"pages"`
}

// Use the configured public address, never the untrusted request Host or proxy headers.
func seoOrigin(address string) string {
	u, err := url.Parse(strings.TrimSpace(address))
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" ||
		u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return ""
	}
	if ip := net.ParseIP(host); ip != nil && (ip.IsLoopback() || ip.IsPrivate() || ip.IsUnspecified()) {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

func currentSEOConfig() seoConfig {
	common.OptionMapRWMutex.RLock()
	name, logo := common.SystemName, common.Logo
	address := system_setting.ServerAddress
	about := strings.TrimSpace(common.OptionMap["About"])
	common.OptionMapRWMutex.RUnlock()
	if strings.TrimSpace(name) == "" {
		name = "yuanyuapi"
	}
	origin := seoOrigin(address)
	image := ""
	if origin != "" {
		image = origin + "/logo.png"
		if u, err := url.Parse(logo); err == nil && logo != "" {
			base, _ := url.Parse(origin)
			u = base.ResolveReference(u)
			if (u.Scheme == "https" || u.Scheme == "http") && u.User == nil {
				image = u.String()
			}
		}
	}
	return seoConfig{Name: name, Origin: origin, Image: image, Pages: []seoPage{
		{Path: "/", Title: "AI API Gateway", Description: "Access OpenAI, Claude and Gemini through a unified AI API gateway.", Indexable: true},
		{Path: "/pricing", Title: "Pricing", Description: "Compare AI model pricing and find the right model for your application.", Indexable: middleware.HeaderNavModuleIsPublic("pricing")},
		{Path: "/about", Title: "About", Description: "Learn about our AI API platform and services.", Indexable: about != ""},
		{Path: "/privacy-policy", Title: "Privacy Policy", Description: "Read how our platform collects, uses and protects your personal information.", Indexable: system_setting.GetLegalSettings().PrivacyPolicy != ""},
		{Path: "/user-agreement", Title: "User Agreement", Description: "Read the terms and conditions for using our AI API services.", Indexable: system_setting.GetLegalSettings().UserAgreement != ""},
	}}
}

func (config seoConfig) page(path string) seoPage {
	path = strings.TrimSuffix(path, "/")
	if path == "" {
		path = "/"
	}
	for _, page := range config.Pages {
		if page.Path == path {
			return page
		}
	}
	return seoPage{Description: config.Pages[0].Description}
}

func renderSEO(index []byte, config seoConfig, page seoPage) []byte {
	title := config.Name
	if page.Title != "" {
		title += " | " + page.Title
	}
	robots := "noindex,follow"
	if page.Indexable && config.Origin != "" {
		robots = "index,follow"
	}
	var tags strings.Builder
	tags.WriteString("<title>" + html.EscapeString(title) + "</title>\n")
	for _, meta := range [][3]string{
		{"name", "description", page.Description}, {"name", "robots", robots},
		{"property", "og:type", "website"}, {"property", "og:site_name", config.Name},
		{"property", "og:title", title}, {"property", "og:description", page.Description},
		{"name", "twitter:card", "summary"}, {"name", "twitter:title", title},
		{"name", "twitter:description", page.Description},
	} {
		tags.WriteString(`<meta ` + meta[0] + `="` + meta[1] + `" content="` + html.EscapeString(meta[2]) + `">` + "\n")
	}
	if config.Origin != "" && page.Indexable {
		canonical := html.EscapeString(config.Origin + page.Path)
		tags.WriteString(`<link rel="canonical" href="` + canonical + `">` + "\n")
		tags.WriteString(`<meta property="og:url" content="` + canonical + `">` + "\n")
	}
	if config.Image != "" {
		image := html.EscapeString(config.Image)
		tags.WriteString(`<meta property="og:image" content="` + image + `">` + "\n")
		tags.WriteString(`<meta name="twitter:image" content="` + image + `">` + "\n")
	}
	if page.Path == "/" && page.Indexable && config.Origin != "" {
		data, err := common.Marshal(map[string]string{
			"@context": "https://schema.org", "@type": "WebSite",
			"name": config.Name, "url": config.Origin + "/",
		})
		if err == nil {
			data = bytes.ReplaceAll(data, []byte("<"), []byte(`\u003c`))
			tags.WriteString(`<script type="application/ld+json">` + string(data) + `</script>`)
		}
	}
	if data, err := common.Marshal(config); err == nil {
		// Keep JSON inert even when the configured brand contains a closing script tag.
		data = bytes.ReplaceAll(data, []byte("<"), []byte(`\u003c`))
		tags.WriteString(`<script id="seo-config" type="application/json">` + string(data) + `</script>`)
	}
	start, end := bytes.Index(index, []byte("<!--seo:start-->")), bytes.Index(index, []byte("<!--seo:end-->"))
	if start < 0 || end < start {
		return index
	}
	var output bytes.Buffer
	output.Write(index[:start])
	output.WriteString(tags.String())
	output.Write(index[end+len("<!--seo:end-->"):])
	return output.Bytes()
}

func serveDiscovery(c *gin.Context, config seoConfig) {
	c.Header("Cache-Control", "no-cache")
	if c.Request.URL.Path == "/robots.txt" {
		// Allow crawling HTML so crawlers can see noindex; robots.txt is not access control.
		body := "User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /v1/\n"
		if config.Origin != "" {
			body += "Sitemap: " + config.Origin + "/sitemap.xml\n"
		}
		c.Data(http.StatusOK, "text/plain; charset=utf-8", []byte(body))
		return
	}
	if config.Origin == "" {
		c.Header("X-Robots-Tag", "noindex")
		c.Data(http.StatusServiceUnavailable, "text/plain; charset=utf-8", []byte("Configure a public ServerAddress to enable the sitemap."))
		return
	}
	var body strings.Builder
	body.WriteString(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`)
	for _, page := range config.Pages {
		if page.Indexable {
			body.WriteString("<url><loc>" + html.EscapeString(config.Origin+page.Path) + "</loc></url>")
		}
	}
	body.WriteString("</urlset>")
	c.Data(http.StatusOK, "application/xml; charset=utf-8", []byte(body.String()))
}
