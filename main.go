// Command navis is the desktop entry point. It lives at the repository root
// because go:embed cannot reach frontend/dist from a nested cmd/ directory;
// all logic is delegated to internal/desktop.
package main

import (
	"embed"
	"log"

	"github.com/yunzck8s/navis/internal/desktop"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	if err := desktop.Run(assets); err != nil {
		log.Fatal(err)
	}
}
