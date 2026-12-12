//go:build windows

package desktop

import (
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/w32"
)

// backgroundType enables the native Mica/Acrylic backdrop on Windows 11 22621+.
// Older builds fall back to a solid background instead of Wails' legacy
// blur-behind, which is laggy and inconsistent on Windows 10.
func backgroundType() application.BackgroundType {
	if w32.SupportsBackdropTypes() {
		return application.BackgroundTypeTranslucent
	}
	return application.BackgroundTypeSolid
}
