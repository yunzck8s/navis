module github.com/yunzck8s/navis/services/fsguard

go 1.26.0

require (
	github.com/hanwen/go-fuse/v2 v2.12.1
	github.com/yunzck8s/navis/services/pkg/vmproto v0.0.0
)

require golang.org/x/sys v0.28.0 // indirect

replace github.com/yunzck8s/navis/services/pkg/vmproto => ../pkg/vmproto
