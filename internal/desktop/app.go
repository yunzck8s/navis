// Package desktop is the thin Wails shell: windows, materials, tray and
// bindings. It is the only package tree allowed to import Wails.
package desktop

import (
	"context"
	"io/fs"
	"runtime"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/yunzck8s/navis/internal/core"
	"github.com/yunzck8s/navis/internal/desktop/bindings"
	"github.com/yunzck8s/navis/internal/harness"
	"github.com/yunzck8s/navis/internal/llmproxy"
	"github.com/yunzck8s/navis/internal/mcp"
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
	tools, err := mcp.New(core.Version)
	if err != nil {
		return err
	}
	gateway := llmproxy.New(llmproxy.DefaultPresets()...)
	runner := &harness.Runner{Proxy: gateway}
	plane.Handle("/ws/demo/logs", transport.DemoLogs)
	plane.Mount("/mcp", tools.Handler())
	plane.Mount("/proxy/", gateway.Handler())
	plane.Handle("/ws/ai", transport.AIStream(func(ctx context.Context, req transport.AIRequest, emit func(any)) error {
		return runner.Run(ctx, req.Harness, req.ProfileID, req.Prompt, func(e harness.Event) { emit(e) })
	}))
	if err := plane.Start(); err != nil {
		return err
	}
	defer plane.Shutdown(context.Background())
	runner.MCP = harness.MCPEndpoint{URL: "http://" + plane.Addr() + "/mcp", Token: tools.Token()}
	runner.ProxyBaseAddr = plane.Addr()

	app := application.New(application.Options{
		Name:        "Navis",
		Description: "Cloud-native and AI ops workbench",
		Services: []application.Service{
			application.NewService(&bindings.AppService{}),
			application.NewService(&bindings.TransportService{Plane: bindings.DataPlane{
				BaseURL: "ws://" + plane.Addr(),
				Token:   plane.Token(),
			}}),
			application.NewService(&bindings.ModelService{Gateway: gateway}),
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
