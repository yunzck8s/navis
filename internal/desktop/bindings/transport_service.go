package bindings

// DataPlane describes the loopback WebSocket data plane for the frontend.
type DataPlane struct {
	// BaseURL is e.g. "ws://127.0.0.1:53124".
	BaseURL string `json:"baseUrl"`
	Token   string `json:"token"`
}

// TransportService hands the data-plane endpoint and session token to the
// trusted frontend only (via the private Wails binding channel).
type TransportService struct {
	Plane DataPlane
}

// DataPlane returns the WebSocket base URL and session token.
func (s *TransportService) DataPlane() DataPlane {
	return s.Plane
}
