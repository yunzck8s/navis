// Package core holds UI-agnostic application logic. It must never import Wails.
package core

import "runtime"

// Version is the application version, overridable at build time via -ldflags.
var Version = "0.1.0-dev"

// AppInfo describes the running Navis build.
type AppInfo struct {
	Name      string `json:"name"`
	Version   string `json:"version"`
	GoVersion string `json:"goVersion"`
	OS        string `json:"os"`
	Arch      string `json:"arch"`
}

// Info returns metadata about the running build.
func Info() AppInfo {
	return AppInfo{
		Name:      "Navis",
		Version:   Version,
		GoVersion: runtime.Version(),
		OS:        runtime.GOOS,
		Arch:      runtime.GOARCH,
	}
}
