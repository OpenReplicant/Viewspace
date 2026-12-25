package viewspace

// The palette's contrast (WCAG 2.2, AA) for the pairs web/style.css puts together, in both themes: 4.5:1 for text,
// 3:1 for the marks that carry meaning (focus rings, status dots, the taskbar's marks, an input's border).

import (
	"math"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// The custom properties of one rule of style.css.
func tokens(t *testing.T, css, selector string) map[string]string {
	rule := regexp.MustCompile(`(?m)^` + regexp.QuoteMeta(selector) + ` \{\n((?s:.*?))\n\}`).FindStringSubmatch(css)
	if rule == nil {
		t.Fatalf("style.css: no rule %s", selector)
	}
	out := map[string]string{}
	for _, m := range regexp.MustCompile(`(--[a-z0-9-]+):\s*([^;]+);`).FindAllStringSubmatch(rule[1], -1) {
		out[m[1]] = m[2]
	}
	return out
}

// r, g, b (0 to 255) and alpha of #rrggbb or rgba(r, g, b, a).
func colour(t *testing.T, s string) [4]float64 {
	if m := regexp.MustCompile(`^#([0-9a-f]{6})$`).FindStringSubmatch(s); m != nil {
		n, _ := strconv.ParseUint(m[1], 16, 32)
		return [4]float64{float64(n >> 16), float64(n >> 8 & 255), float64(n & 255), 1}
	}
	if m := regexp.MustCompile(`^rgba\((\d+), (\d+), (\d+), ([0-9.]+)\)$`).FindStringSubmatch(s); m != nil {
		var c [4]float64
		for i := range c {
			c[i], _ = strconv.ParseFloat(m[i+1], 64)
		}
		return c
	}
	t.Fatalf("not a colour: %q", s)
	return [4]float64{}
}

func luminance(c [4]float64) float64 {
	l := 0.0
	for i, w := range []float64{0.2126, 0.7152, 0.0722} {
		v := c[i] / 255
		if v <= 0.04045 {
			v /= 12.92
		} else {
			v = math.Pow((v+0.055)/1.055, 2.4)
		}
		l += w * v
	}
	return l
}

func TestContrast(t *testing.T) {
	css := code(t, "web/style.css")
	light, dark := tokens(t, css, ":root"), tokens(t, css, `:root[data-theme="dark"]`)
	// "name" is a token; "a/b" is a (translucent) laid over b
	const (
		page, side, raised  = "--color-background-primary", "--color-background-secondary", "--color-background-tertiary"
		desktop, titlebar   = "--s-desktop", "--s-titlebar"
		ghost, danger       = "--color-background-ghost/--color-background-primary", "--color-background-danger"
		primary, secondary  = "--color-text-primary", "--color-text-secondary"
		tertiary, bad       = "--color-text-tertiary", "--color-text-danger"
		accent, ring, muted = "--s-accent", "--color-ring-primary", "--color-text-disabled"
	)
	for _, c := range []struct {
		min   float64
		front string
		backs []string
	}{
		{4.5, primary, []string{page, side, raised, desktop, titlebar, ghost, danger}},
		{4.5, secondary, []string{page, side, raised, desktop, titlebar, ghost}},
		{4.5, tertiary, []string{page, side, raised, ghost}},
		{4.5, "--color-text-info", []string{page}},
		{4.5, bad, []string{page, raised, danger}},
		{4.5, "--color-text-inverse", []string{bad}},
		{4.5, "--s-accent-text", []string{accent, "--s-accent-hover"}},
		{3, ring, []string{page, side, raised, desktop, titlebar}},
		{3, accent, []string{page, side, raised}},
		{3, "--color-text-success", []string{page, desktop}},
		{3, "--color-text-warning", []string{page}},
		{3, bad, []string{desktop}},
		{3, muted, []string{page}},
		{3, tertiary, []string{page, side, raised}},
	} {
		for theme, over := range map[string]map[string]string{"light": light, "dark": dark} {
			value := func(name string) [4]float64 {
				s, ok := over[name]
				if !ok {
					s = light[name]
				}
				return colour(t, s)
			}
			for _, back := range c.backs {
				top, under, layered := strings.Cut(back, "/")
				bg := value(top)
				if layered {
					u := value(under)
					for i := range 3 {
						bg[i] = bg[i]*bg[3] + u[i]*(1-bg[3])
					}
				}
				a, b := luminance(value(c.front)), luminance(bg)
				if ratio := (max(a, b) + 0.05) / (min(a, b) + 0.05); ratio < c.min {
					t.Errorf("%s: %s on %s is %.2f:1, want %.1f:1", theme, c.front, back, ratio, c.min)
				}
			}
		}
	}
}
