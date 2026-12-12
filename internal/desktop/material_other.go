//go:build !windows

package desktop

import "github.com/wailsapp/wails/v3/pkg/application"

// backgroundType enables the native vibrancy backdrop (macOS falls back from
// Liquid Glass to translucent inside Wails when unavailable).
func backgroundType() application.BackgroundType {
	return application.BackgroundTypeTranslucent
}
