package controller

import (
	"bytes"
	"encoding/xml"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

const pelicanPrompt = "Generate a self-contained animated SVG of a pelican riding a bicycle. Animate the rotating wheels and pedaling legs in a seamless loop using CSS keyframes or SVG SMIL. Do not use JavaScript or external resources. Return only the SVG code, without Markdown fences or explanation."
const publicTestResponseLimit = 2 << 20

type publicTestCapture struct {
	gin.ResponseWriter
	size     int
	overflow bool
}

func (w *publicTestCapture) Write(data []byte) (int, error) {
	if len(data) > publicTestResponseLimit-w.size {
		w.overflow = true
		return 0, io.ErrShortBuffer
	}
	w.size += len(data)
	return w.ResponseWriter.Write(data)
}

func (w *publicTestCapture) WriteString(data string) (int, error) { return w.Write([]byte(data)) }

// PublicTestSessionGuard requires a browser session and a trusted origin even
// on HTTP development servers. Bearer credentials cannot publish or withdraw.
func PublicTestSessionGuard(c *gin.Context) {
	if c.GetBool("use_access_token") || c.GetInt("id") <= 0 {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	origin := c.GetHeader("Origin")
	if origin == "" {
		referer, err := url.Parse(c.GetHeader("Referer"))
		if err == nil && referer.User == nil && referer.Scheme != "" && referer.Host != "" {
			origin = referer.Scheme + "://" + referer.Host
		}
	}
	normalized, err := common.NormalizeOrigin(origin)
	scheme := "http"
	if c.Request.TLS != nil {
		scheme = "https"
	}
	allowed := normalized == scheme+"://"+c.Request.Host
	for _, trusted := range common.SessionCookieTrustedURLs {
		allowed = allowed || normalized == trusted
	}
	if err != nil || !allowed || len(c.Request.Header.Values("Origin")) > 1 {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	c.Next()
}

// PreparePublicPelicanTest captures the fixed text benchmark's ordinary relay
// response. Reservation/settlement use the authenticated user's wallet.
func PreparePublicPelicanTest(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8192)
	var request struct {
		ID      string `json:"request_id"`
		Consent bool   `json:"publish_result"`
		Model   string `json:"model"`
		Group   string `json:"group"`
	}
	if c.ShouldBindJSON(&request) != nil || !request.Consent || strings.TrimSpace(request.Model) == "" || len(request.Model) > 191 {
		common.ApiErrorMsg(c, "Confirm public sharing and select a text model")
		c.Abort()
		return
	}
	id, err := uuid.Parse(request.ID)
	if err != nil || id.Version() != 4 {
		common.ApiErrorMsg(c, "Invalid public test request ID")
		c.Abort()
		return
	}
	entry := model.PublicPelicanTest{PublicID: id.String(), UserID: c.GetInt("id"), ModelName: request.Model, Status: "processing", CreatedAt: time.Now().Unix()}
	insert := model.DB.Create(&entry)
	if insert.Error != nil {
		var existing model.PublicPelicanTest
		if model.DB.Select("public_id", "model_name", "status", "created_at", "duration_ms").Where("public_id = ? AND user_id = ?", id.String(), c.GetInt("id")).First(&existing).Error != nil {
			// A conflicting ID owned by another user is never disclosed. Other
			// persistence failures also stop before reaching the paid relay.
			c.AbortWithStatus(http.StatusConflict)
			return
		}
		common.ApiSuccess(c, existing)
		c.Abort()
		return
	}
	started := time.Now()
	// Client identity, prompt and output limits never enter this request.
	// The ordinary relay validates the fixed, bounded max_tokens value.
	body, err := common.Marshal(map[string]any{"model": request.Model, "group": request.Group, "stream": false, "max_tokens": 8192, "messages": []map[string]string{{"role": "user", "content": pelicanPrompt}}})
	if err != nil {
		c.AbortWithStatus(http.StatusInternalServerError)
		return
	}
	common.CleanupBodyStorage(c)
	c.Set(common.KeyRequestBody, nil)
	c.Request.Body = io.NopCloser(bytes.NewReader(body))
	c.Request.ContentLength = int64(len(body))
	c.Request.URL.Path = "/pg/chat/completions"
	c.Request.RequestURI = "/pg/chat/completions"
	originalWriter := c.Writer
	recorder := httptest.NewRecorder()
	captureContext, _ := gin.CreateTestContext(recorder)
	capture := &publicTestCapture{ResponseWriter: captureContext.Writer}
	c.Writer = capture
	defer func() { c.Writer = originalWriter }()
	c.Next()
	c.Writer = originalWriter
	entry.Status = "failed"
	entry.DurationMs = time.Since(started).Milliseconds()
	if capture.Status() >= 200 && capture.Status() < 300 && !capture.overflow {
		var result struct {
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
				FinishReason string `json:"finish_reason"`
			} `json:"choices"`
		}
		if common.Unmarshal(recorder.Body.Bytes(), &result) == nil && len(result.Choices) > 0 && result.Choices[0].FinishReason != "length" {
			if svg, ok := publicPelicanSVG(result.Choices[0].Message.Content); ok {
				entry.Status = "completed"
				entry.SVG = model.LongText(svg)
			}
		}
	}
	updated := model.DB.Model(&model.PublicPelicanTest{}).Where("id = ? AND status = ?", entry.ID, "processing").Updates(map[string]any{"status": entry.Status, "duration_ms": entry.DurationMs, "svg": entry.SVG})
	if updated.Error != nil {
		common.ApiErrorMsg(c, "Failed to save public test")
		return
	}
	if updated.RowsAffected == 0 {
		entry.Status = "withdrawn"
	}
	common.ApiSuccess(c, entry)
}

// publicPelicanSVG allows bounded SVG with declarative animation. It is served in an image
// context with CSP isolation, never inserted into the application's HTML.
func publicPelicanSVG(content string) (string, bool) {
	start, end := strings.Index(content, "<svg"), strings.LastIndex(content, "</svg>")
	if start < 0 || end < start || len(content) > publicTestResponseLimit {
		return "", false
	}
	svg := content[start : end+len("</svg>")]
	decoder := xml.NewDecoder(strings.NewReader(svg))
	depth, nodes := 0, 0
	inStyle := false
	var styleContent strings.Builder
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			return svg, depth == 0 && nodes > 0
		}
		if err != nil {
			return "", false
		}
		switch token := token.(type) {
		case xml.StartElement:
			if depth == 0 && (nodes != 0 || token.Name.Local != "svg") {
				return "", false
			}
			if token.Name.Space != "" && token.Name.Space != "http://www.w3.org/2000/svg" {
				return "", false
			}
			switch token.Name.Local {
			case "svg", "g", "defs", "title", "desc", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "textPath", "linearGradient", "radialGradient", "stop", "clipPath", "mask", "pattern", "symbol", "use", "marker", "style", "animate", "animateTransform", "animateMotion", "mpath":
			default:
				return "", false
			}
			depth++
			nodes++
			if inStyle {
				return "", false
			}
			inStyle = token.Name.Local == "style"
			if inStyle {
				styleContent.Reset()
			}
			if depth > 64 || nodes > 20000 {
				return "", false
			}
			for _, attr := range token.Attr {
				name, value := strings.ToLower(attr.Name.Local), strings.TrimSpace(attr.Value)
				if name == "attributename" {
					// Never allow SMIL to mutate href, style or event handlers.
					switch value {
					case "transform", "opacity", "cx", "cy", "r", "rx", "ry", "x", "y", "x1", "y1", "x2", "y2", "width", "height", "d", "points", "stroke-dashoffset":
					default:
						return "", false
					}
				}
				if strings.HasPrefix(name, "on") || name == "base" || name == "src" {
					return "", false
				}
				if name == "href" && !strings.HasPrefix(value, "#") {
					return "", false
				}
				if !publicSVGLocalReferences(value) {
					return "", false
				}
			}
		case xml.EndElement:
			if inStyle && !publicSVGLocalReferences(styleContent.String()) {
				return "", false
			}
			inStyle = false
			depth--
		case xml.CharData:
			if inStyle {
				styleContent.Write(token)
			}
		case xml.Directive, xml.ProcInst:
			return "", false
		}
	}
}

// publicSVGLocalReferences permits local gradient/clip references in both
// presentation attributes and embedded CSS, while forbidding resource fetches.
var publicSVGAnimationRules = regexp.MustCompile(`(?i)@(?:-webkit-)?keyframes\b`)

func publicSVGLocalReferences(value string) bool {
	if strings.Contains(value, "\\") || strings.Contains(value, "/*") || strings.Contains(publicSVGAnimationRules.ReplaceAllString(value, ""), "@") {
		return false
	}
	for remaining := strings.ToLower(value); ; {
		_, after, found := strings.Cut(remaining, "url(")
		if !found {
			return true
		}
		ref, tail, closed := strings.Cut(after, ")")
		if !closed || !strings.HasPrefix(strings.Trim(strings.TrimSpace(ref), "\"'"), "#") {
			return false
		}
		remaining = tail
	}
}

func ListPublicPelicanTests(c *gin.Context) {
	before, _ := strconv.ParseInt(c.Query("before"), 10, 64)
	query := model.DB.Model(&model.PublicPelicanTest{}).Select("id", "user_id", "public_id", "model_name", "status", "created_at", "duration_ms").Where("status = ?", "completed")
	if name := c.Query("model"); name != "" {
		query = query.Where("model_name = ?", name)
	}
	if before > 0 {
		query = query.Where("id < ?", before)
	}
	items := []model.PublicPelicanTest{}
	if query.Order("id DESC").Limit(24).Find(&items).Error != nil {
		common.ApiErrorMsg(c, "Failed to load public tests")
		return
	}
	var next int64
	if len(items) == 24 {
		next = items[len(items)-1].ID
	}
	for i := range items {
		items[i].CanWithdraw = c.GetInt("id") > 0 && (items[i].UserID == c.GetInt("id") || c.GetInt("role") >= common.RoleAdminUser)
	}
	c.Header("Cache-Control", "no-store")
	common.ApiSuccess(c, gin.H{"items": items, "next_before": next})
}

func PublicPelicanTestContent(c *gin.Context) {
	var entry model.PublicPelicanTest
	if model.DB.Select("svg").Where("public_id = ? AND status = ?", c.Param("id"), "completed").First(&entry).Error != nil {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
	c.Header("Cache-Control", "no-store")
	c.Header("Content-Disposition", `inline; filename="yuanyuapi-pelican.svg"`)
	c.Data(http.StatusOK, "image/svg+xml", []byte(entry.SVG))
}

func GetOwnPublicPelicanTest(c *gin.Context) {
	if c.GetBool("use_access_token") {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	var entry model.PublicPelicanTest
	if model.DB.Select("public_id", "model_name", "status", "created_at", "duration_ms").Where("public_id = ? AND user_id = ?", c.Param("id"), c.GetInt("id")).First(&entry).Error != nil {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	common.ApiSuccess(c, entry)
}

func WithdrawPublicPelicanTest(c *gin.Context) {
	query := model.DB.Model(&model.PublicPelicanTest{}).Where("public_id = ?", c.Param("id"))
	if c.GetInt("role") < common.RoleAdminUser {
		query = query.Where("user_id = ?", c.GetInt("id"))
	}
	result := query.Updates(map[string]any{"status": "withdrawn", "svg": ""})
	if result.Error != nil {
		common.ApiErrorMsg(c, "Failed to withdraw public test")
		return
	}
	if result.RowsAffected == 0 {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	common.ApiSuccess(c, nil)
}
