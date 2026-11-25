package controller

import (
	"bufio"
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

const pelicanPrompt = "Generate an animated looping SVG of a pelican riding a bicycle. The wheels spin, pedals rotate, the pelican’s legs move in sync with the pedals, physically coherent, smooth infinite loop. Use only native SVG animateTransform, NO JavaScript. Return only the full standalone SVG code, no explanations, no extra text."
const publicTestResponseLimit = 2 << 20

// SSE framing and reasoning deltas are larger than the final SVG document.
const publicTestCaptureLimit = 16 << 20

type publicTestCapture struct {
	gin.ResponseWriter
	size     int
	overflow bool
}

func (w *publicTestCapture) Write(data []byte) (int, error) {
	if len(data) > publicTestCaptureLimit-w.size {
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
	if c.GetBool("public_test_background") {
		if model.DB.Where("public_id = ? AND user_id = ?", id.String(), c.GetInt("id")).First(&entry).Error != nil {
			c.AbortWithStatus(http.StatusNotFound)
			return
		}
		claim := model.DB.Model(&model.PublicPelicanTest{}).Where("id = ? AND status = ?", entry.ID, "queued").Update("status", "processing")
		if claim.Error != nil {
			c.AbortWithStatus(http.StatusInternalServerError)
			return
		}
		if claim.RowsAffected == 0 {
			common.ApiSuccess(c, entry)
			c.Abort()
			return
		}
		entry.Status = "processing"
	} else if insert := model.DB.Create(&entry); insert.Error != nil {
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
	body, err := common.Marshal(map[string]any{
		"model": request.Model, "group": request.Group, "stream": true,
		"stream_options":   map[string]bool{"include_usage": true},
		"reasoning_effort": "max", "max_tokens": 32768,
		"messages": []map[string]string{{"role": "user", "content": pelicanPrompt}},
	})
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
	entry.DurationMs = time.Since(started).Milliseconds()
	status, svg, finish := publicPelicanResult(capture.Status(), capture.overflow, recorder.Body.Bytes())
	if c.Request.Context().Err() != nil {
		status, svg = "interrupted", ""
	}
	entry.Status, entry.SVG = status, model.LongText(svg)
	// Keep diagnostic metadata, never model content or upstream error text.
	logger.LogInfo(c, fmt.Sprintf("public pelican test result: id=%s status=%s http_status=%d response_bytes=%d finish_length=%t content_filtered=%t stream_error=%t", entry.PublicID, status, capture.Status(), recorder.Body.Len(), finish == "length", finish == "content_filter", status == "upstream_error" && capture.Status() == http.StatusOK && finish != "content_filter"))
	updated := model.DB.Model(&model.PublicPelicanTest{}).Where("id = ? AND status = ?", entry.ID, "processing").Updates(map[string]any{"status": entry.Status, "duration_ms": entry.DurationMs, "svg": entry.SVG})
	if updated.Error != nil {
		common.ApiErrorMsg(c, "Failed to save public test")
		return
	}
	if updated.RowsAffected == 0 {
		entry.Status = "withdrawn"
	}
	common.ApiSuccess(c, gin.H{"id": entry.PublicID, "model": entry.ModelName, "status": entry.Status, "created_at": entry.CreatedAt, "duration_ms": entry.DurationMs, "request_effort": c.GetString("public_test_effort")})
}

// publicPelicanResult distinguishes request failures from unusable generated
// output. A complete validated SVG remains usable even if trailing text hit a
// provider's length limit. Reasoning content is never used as the result.
func publicPelicanResult(httpStatus int, overflow bool, body []byte) (string, string, string) {
	if overflow {
		return "response_too_large", "", ""
	}
	if httpStatus == 524 || httpStatus == http.StatusGatewayTimeout || httpStatus == http.StatusRequestTimeout {
		return "upstream_timeout", "", ""
	}
	if httpStatus < 200 || httpStatus >= 300 {
		return "upstream_error", "", ""
	}
	// Only final-answer deltas are collected. Usage and reasoning remain owned
	// by the ordinary streaming relay and never enter the published document.
	if bytes.HasPrefix(bytes.TrimSpace(body), []byte("data:")) || bytes.HasPrefix(bytes.TrimSpace(body), []byte(":")) {
		var text strings.Builder
		finish, done := "", false
		scanner := bufio.NewScanner(bytes.NewReader(body))
		scanner.Buffer(make([]byte, 4096), publicTestResponseLimit)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			data, ok := strings.CutPrefix(line, "data:")
			if !ok {
				continue
			}
			data = strings.TrimSpace(data)
			if data == "[DONE]" {
				done = true
				break
			}
			var event struct {
				Error   any `json:"error"`
				Choices []struct {
					Index int `json:"index"`
					Delta struct {
						Content string `json:"content"`
					} `json:"delta"`
					FinishReason string `json:"finish_reason"`
				} `json:"choices"`
			}
			if common.UnmarshalJsonStr(data, &event) != nil {
				return "invalid_response", "", finish
			}
			if event.Error != nil {
				return "upstream_error", "", finish
			}
			for _, choice := range event.Choices {
				if choice.Index != 0 {
					continue
				}
				if text.Len()+len(choice.Delta.Content) > publicTestResponseLimit {
					return "response_too_large", "", finish
				}
				text.WriteString(choice.Delta.Content)
				if choice.FinishReason != "" {
					finish = choice.FinishReason
				}
			}
		}
		if scanner.Err() != nil {
			return "invalid_response", "", finish
		}
		if !done || finish == "" {
			return "stream_incomplete", "", finish
		}
		normalized, err := common.Marshal(gin.H{"choices": []gin.H{{"message": gin.H{"content": text.String()}, "finish_reason": finish}}})
		if err != nil {
			return "invalid_response", "", finish
		}
		return publicPelicanResult(httpStatus, false, normalized)
	}
	var result struct {
		Choices []struct {
			Message struct {
				Content any `json:"content"`
			} `json:"message"`
			FinishReason string `json:"finish_reason"`
		} `json:"choices"`
	}
	if common.Unmarshal(body, &result) != nil || len(result.Choices) == 0 {
		return "invalid_response", "", ""
	}
	choice := result.Choices[0]
	if choice.FinishReason == "content_filter" {
		return "upstream_error", "", choice.FinishReason
	}
	var content strings.Builder
	switch value := choice.Message.Content.(type) {
	case string:
		content.WriteString(value)
	case []any:
		for _, part := range value {
			if block, ok := part.(map[string]any); ok && (block["type"] == "text" || block["type"] == "output_text") {
				if text, ok := block["text"].(string); ok {
					content.WriteString(text)
				}
			}
		}
	}
	if svg, ok := publicPelicanSVG(content.String()); ok {
		return "completed", svg, choice.FinishReason
	}
	if choice.FinishReason == "length" {
		return "truncated", "", choice.FinishReason
	}
	if strings.TrimSpace(content.String()) == "" {
		return "empty_output", "", choice.FinishReason
	}
	return "invalid_svg", "", choice.FinishReason
}

// RelayPublicPelican keeps compatibility retries within the same publication
// receipt. Each ordinary relay attempt owns its normal reserve/refund cycle.
func RelayPublicPelican(c *gin.Context) {
	relayPublicPelicanEffort(c, func(c *gin.Context) { Relay(c, types.RelayFormatOpenAI) })
}

func relayPublicPelicanEffort(c *gin.Context, relay func(*gin.Context)) {
	var request map[string]any
	if common.UnmarshalBodyReusable(c, &request) != nil {
		c.Status(http.StatusBadRequest)
		return
	}
	originalWriter := c.Writer
	defer func() { c.Writer = originalWriter }()
	for _, effort := range []string{"max", "xhigh", "high", "medium", "low", ""} {
		request["reasoning_effort"] = effort
		if effort == "" {
			delete(request, "reasoning_effort")
		}
		body, err := common.Marshal(request)
		if err != nil {
			c.Writer = originalWriter
			c.Status(http.StatusInternalServerError)
			return
		}
		common.CleanupBodyStorage(c)
		c.Set(common.KeyRequestBody, nil)
		c.Request.Body = io.NopCloser(bytes.NewReader(body))
		c.Request.ContentLength = int64(len(body))
		recorder := httptest.NewRecorder()
		captureContext, _ := gin.CreateTestContext(recorder)
		capture := &publicTestCapture{ResponseWriter: captureContext.Writer}
		c.Writer = capture
		relay(c)
		c.Writer = originalWriter
		var failure struct {
			Error struct {
				Message string `json:"message"`
				Param   string `json:"param"`
			} `json:"error"`
			Usage   any   `json:"usage"`
			Choices []any `json:"choices"`
		}
		// Only a definitive parameter rejection permits another attempt. Never
		// retry auth/quota errors, transport failures, partial output or usage.
		rejected := false
		if !capture.overflow && (capture.Status() == http.StatusBadRequest || capture.Status() == http.StatusUnprocessableEntity) && common.Unmarshal(recorder.Body.Bytes(), &failure) == nil && failure.Usage == nil && len(failure.Choices) == 0 {
			message := strings.ToLower(failure.Error.Message)
			reasoning := failure.Error.Param == "reasoning_effort" || strings.Contains(message, "reasoning_effort") || strings.Contains(message, "reasoning effort")
			rejected = reasoning && (strings.Contains(message, "unsupported") || strings.Contains(message, "not support") || strings.Contains(message, "invalid") || strings.Contains(message, "supported values") || strings.Contains(message, "not allowed"))
		}
		if rejected && effort != "" && c.Request.Context().Err() == nil {
			continue
		}
		if capture.overflow {
			c.Status(http.StatusBadGateway)
			return
		}
		if effort == "" {
			effort = "default"
		}
		c.Set("public_test_effort", effort)
		c.Data(capture.Status(), "application/json", recorder.Body.Bytes())
		return
	}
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
	c.Header("Cache-Control", "no-store")
	if c.GetBool("use_access_token") {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	var entry model.PublicPelicanTest
	if model.DB.Select("public_id", "model_name", "status", "created_at", "duration_ms").Where("public_id = ? AND user_id = ?", c.Param("id"), c.GetInt("id")).First(&entry).Error != nil {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	items := []model.PublicPelicanTest{entry}
	if resolvePublicPelicanTaskStatuses(items) != nil {
		common.ApiErrorMsg(c, "Failed to load public tests")
		return
	}
	common.ApiSuccess(c, items[0])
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
