// Package bindings exposes Wails services to the frontend. Services only
// validate input and forward to UI-agnostic packages under internal/.
package bindings

import "github.com/yunzck8s/navis/internal/core"

// AppService exposes application metadata to the frontend.
type AppService struct{}

// Info returns metadata about the running Navis build.
func (AppService) Info() core.AppInfo {
	return core.Info()
}
