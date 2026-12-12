// Package desktop is the thin Wails shell: windows, materials, tray and
// bindings. It is the only package tree allowed to import Wails.
package desktop

import (
	"io/fs"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/yunzck8s/navis/internal/desktop/bindings"
)

// Run creates the Wails application with a frameless main window serving the
// embedded frontend assets, and blocks until the application exits.
func Run(assets fs.FS) error {
	app := application.New(application.Options{
		Name:        "Navis",
		Description: "Cloud-native and AI ops workbench",
		Services: []application.Service{
			application.NewService(&bindings.AppService{}),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "Navis",
		Width:            1280,
		Height:           800,
		MinWidth:         960,
		MinHeight:        600,
		Frameless:        true,
		BackgroundColour: application.NewRGB(15, 17, 23),
		URL:              "/",
	})

	return app.Run()
}
