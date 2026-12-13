// Command navis-fsguard mounts a Linux FUSE directory guard enforcing mount
// modes (ro, rw write-without-delete, rwd, off) and hidefs sensitive-file globs.
package main

import (
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/yunzck8s/navis/services/fsguard"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

func main() {
	var (
		sourceDir = flag.String("source", "", "Backing source directory to expose")
		mountDir  = flag.String("mount", "", "Target FUSE mount point directory")
		modeFlag  = flag.String("mode", string(vmproto.MountModeRW), "Mount access mode: ro, rw, rwd, off")
		shareName = flag.String("share-name", "", "Logical share name reported in fs_delete_blocked events")
		sessionID = flag.String("session-id", "", "Optional Cowork session ID reported in events")
		hideGlobs = flag.String("hide-globs", "", "Comma-separated extra hidefs glob patterns")
		eventSock = flag.String("event-sock", "", "Optional callback socket path (Unix path or tcp://host:port) for fs_delete_blocked events")
		debug     = flag.Bool("debug", false, "Enable verbose FUSE debug logging")
	)
	flag.Parse()

	if err := run(*sourceDir, *mountDir, *modeFlag, *shareName, *sessionID, *hideGlobs, *eventSock, *debug); err != nil {
		log.Fatalf("navis-fsguard: %v", err)
	}
}

func run(sourceDir, mountDir, modeStr, shareName, sessionID, hideGlobsCSV, eventSock string, debug bool) error {
	if strings.TrimSpace(sourceDir) == "" {
		return fmt.Errorf("--source is required")
	}
	if strings.TrimSpace(mountDir) == "" {
		return fmt.Errorf("--mount is required")
	}

	mode := vmproto.MountMode(strings.TrimSpace(modeStr))
	if !mode.Valid() {
		return fmt.Errorf("invalid --mode %q (expected ro, rw, rwd, or off)", modeStr)
	}

	if strings.TrimSpace(shareName) == "" {
		shareName = filepath.Base(filepath.Clean(sourceDir))
		if shareName == "" || shareName == "." || shareName == string(filepath.Separator) {
			shareName = "workspace"
		}
	}

	var extraGlobs []string
	if strings.TrimSpace(hideGlobsCSV) != "" {
		for _, part := range strings.Split(hideGlobsCSV, ",") {
			if p := strings.TrimSpace(part); p != "" {
				extraGlobs = append(extraGlobs, p)
			}
		}
	}

	var emitter *fsguard.EventSocketEmitter
	if strings.TrimSpace(eventSock) != "" {
		var err error
		emitter, err = fsguard.NewEventSocketEmitter(eventSock)
		if err != nil {
			return fmt.Errorf("configure --event-sock: %w", err)
		}
		defer emitter.Close()
	}

	engine, err := fsguard.NewPolicyEngine(fsguard.Config{
		SessionID:      sessionID,
		ShareName:      shareName,
		RootDir:        sourceDir,
		Mode:           mode,
		ExtraHideGlobs: extraGlobs,
		OnDeleteBlocked: func(ev vmproto.FSDeleteBlockedEvent) {
			log.Printf("fs_delete_blocked: share=%s op=%s path=%s mode=%s", ev.ShareName, ev.Operation, ev.Path, ev.Mode)
			if emitter != nil {
				if err := emitter.Emit(ev); err != nil {
					log.Printf("event-sock emit failed: %v", err)
				}
			}
		},
	})
	if err != nil {
		return err
	}

	srv, err := fsguard.MountFUSE(sourceDir, mountDir, engine, debug)
	if err != nil {
		return err
	}
	log.Printf("mounted fsguard: source=%s mount=%s share=%s mode=%s", sourceDir, mountDir, shareName, mode)

	sigCh := make(chan os.Signal, 2)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	go func() {
		sig := <-sigCh
		log.Printf("received signal %s, unmounting %s", sig, mountDir)
		if err := srv.Unmount(); err != nil {
			log.Printf("unmount error: %v", err)
		}
	}()

	srv.Wait()
	return nil
}
