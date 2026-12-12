// Package desktop is the thin Wails shell: windows, materials, tray and
// bindings. It is the only package tree allowed to import Wails.
package desktop

import (
	"context"
	"io/fs"
	"runtime"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/yunzck8s/navis/internal/desktop/bindings"
	"github.com/yunzck8s/navis/internal/transport"
)

// webviewOrigins are the Origin hosts the Wails webview uses for app content
// (http://wails.localhost on Windows, wails://wails.localhost on macOS, and
// wails.localhost:<vite-port> under `wails3 dev`).
var webviewOrigins = []string{"wails.localhost", "wails.localhost:*"}

// Run creates the Wails application with the main window serving the
// embedded frontend assets, and blocks until the application exits.
func Run(assets fs.FS) error {
	plane, err := transport.New(webviewOrigins)
	if err != nil {
		return err
	}
	plane.Handle("/ws/demo/logs", transport.DemoLogs)
	if err := plane.Start(); err != nil {
		return err
	}
	defer plane.Shutdown(context.Background())

	app := application.New(application.Options{
		Name:        "Navis",
		Description: "Cloud-native and AI ops workbench",
		Services: []application.Service{
			application.NewService(&bindings.AppService{}),
			application.NewService(&bindings.TransportService{Plane: bindings.DataPlane{
				BaseURL: "ws://" + plane.Addr(),
				Token:   plane.Token(),
			}}),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:     "Navis",
		Width:     1280,
		Height:    800,
		MinWidth:  960,
		MinHeight: 600,
		// Windows draws its own title bar; macOS keeps the native traffic lights.
		Frameless:        runtime.GOOS == "windows",
		BackgroundType:   backgroundType(),
		BackgroundColour: application.NewRGB(15, 17, 23),
		Windows: application.WindowsWindow{
			BackdropType: application.Mica,
			Theme:        application.Dark,
		},
		Mac: application.MacWindow{
			Backdrop:                application.MacBackdropLiquidGlass,
			Appearance:              application.NSAppearanceNameDarkAqua,
			TitleBar:                application.MacTitleBarHiddenInset,
			InvisibleTitleBarHeight: 36,
		},
		URL: "/",
	})

	return app.Run()
}
