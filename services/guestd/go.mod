module github.com/yunzck8s/navis/services/guestd

go 1.26.0

require (
	github.com/mdlayher/vsock v1.4.0
	github.com/yunzck8s/navis/services/fsguard v0.0.0
	github.com/yunzck8s/navis/services/pkg/vmproto v0.0.0
	golang.org/x/sys v0.49.0
)

require (
	github.com/hanwen/go-fuse/v2 v2.12.1 // indirect
	github.com/mdlayher/socket v0.8.0 // indirect
	golang.org/x/net v0.62.0 // indirect
	golang.org/x/sync v0.24.0 // indirect
)

replace (
	github.com/yunzck8s/navis/services/fsguard => ../fsguard
	github.com/yunzck8s/navis/services/pkg/vmproto => ../pkg/vmproto
)
