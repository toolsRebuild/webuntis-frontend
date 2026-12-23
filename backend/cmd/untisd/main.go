// Command untisd is the local backend of the untis desktop GUI.
//
// It drives the untis CLI (or a built-in sample data provider) and
// serves the results to the frontend over a loopback-only HTTP API.
//
// On start it prints one JSON line to stdout,
//
//	{"port": 41234, "token": "…", "version": "…"}
//
// which the desktop shell reads to connect the frontend.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"sync"
	"syscall"
	"time"

	"github.com/seesee010/webuntis-frontend/backend/internal/api"
	"github.com/seesee010/webuntis-frontend/backend/internal/events"
	"github.com/seesee010/webuntis-frontend/backend/internal/instance"
	"github.com/seesee010/webuntis-frontend/backend/internal/provider"
	"github.com/seesee010/webuntis-frontend/backend/internal/provider/cli"
	"github.com/seesee010/webuntis-frontend/backend/internal/provider/sample"
	"github.com/seesee010/webuntis-frontend/backend/internal/service"
	"github.com/seesee010/webuntis-frontend/backend/internal/settings"
	"github.com/seesee010/webuntis-frontend/backend/internal/update"
	"github.com/seesee010/webuntis-frontend/backend/internal/webui"
)

var version = "dev"

// webTarget is the "GOOS-ARCH" suffix of the web edition archive this
// binary was released in, e.g. "linux-armv7". scripts/release.sh stamps
// it; the updater uses it to fetch the same archive of a newer release.
// It is empty for the desktop sidecar and for builds from source.
var webTarget = ""

// A web edition that restarts itself after an update hands its address
// and token to the new process through these, so the open browser tab
// keeps working. The environment is used because, unlike the command
// line, other users of the machine cannot read it.
const (
	resumeAddrEnv  = "UNTISD_RESUME_ADDR"
	resumeTokenEnv = "UNTISD_RESUME_TOKEN"
	// resumeLinkedEnv says that the open tab has stored the token. Up to
	// 1.3.0 the token was part of the page, so when such a version hands
	// over, the tab cannot reload without a new link.
	resumeLinkedEnv = "UNTISD_RESUME_LINKED"
)

// Fixed address of -dev mode, which the frontend uses when it runs in a
// plain browser without the Tauri shell, and where `make dev` serves it.
const (
	devAddr = "127.0.0.1:47800"
	devPage = "http://localhost:1420/"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "untisd:", err)
		os.Exit(1)
	}
}

func run() error {
	var (
		addr         = flag.String("addr", "127.0.0.1:0", "listen address (loopback only)")
		token        = flag.String("token", "", "API token (random if empty); other users of this machine can see it in the process list")
		settingsPath = flag.String("settings", "", "settings file (default: user config dir)")
		dev          = flag.Bool("dev", false, "development mode: fixed address "+devAddr+" for the frontend of 'make dev'")
		watchStdin   = flag.Bool("watch-stdin", false, "exit when stdin is closed (used by the desktop shell)")
		verbose      = flag.Bool("v", false, "debug logging")
		showVersion  = flag.Bool("version", false, "print the version and exit")
		web          = flag.Bool("web", false, "web edition: also serve the user interface and open it in the browser")
		noBrowser    = flag.Bool("no-browser", false, "with -web: do not open the browser")
	)
	flag.Parse()

	if *showVersion {
		if webTarget != "" {
			fmt.Printf("untisd %s (web %s)\n", version, webTarget)
			return nil
		}
		fmt.Println("untisd", version)
		return nil
	}

	level := slog.LevelInfo
	if *verbose {
		level = slog.LevelDebug
	}
	log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level}))

	if *dev {
		*addr = devAddr
	}
	if a, t := os.Getenv(resumeAddrEnv), os.Getenv(resumeTokenEnv); a != "" && t != "" {
		*addr, *token = a, t
		*noBrowser = *noBrowser || os.Getenv(resumeLinkedEnv) != ""
	}
	_ = os.Unsetenv(resumeAddrEnv)
	_ = os.Unsetenv(resumeTokenEnv)
	_ = os.Unsetenv(resumeLinkedEnv)
	if *token == "" {
		*token = randomToken()
	}
	if err := loopbackOnly(*addr); err != nil {
		return err
	}

	path, open := *settingsPath, settings.Open
	if path == "" {
		p, err := settings.DefaultPath()
		if err != nil {
			return err
		}
		path, open = p, settings.OpenOrReset
	}
	// One that is just ending gets the time to do so. It tells nothing any more.
	// The desktop app also waits for another one that is still closing its window.
	lock, err := instance.Acquire(path, instanceWait, func(running instance.Info) bool {
		return running.Page != "" || *web && running.Version != ""
	})
	var held *instance.HeldError
	if errors.As(err, &held) {
		if *web && held.Page != "" {
			return showRunning(held.Info, !*noBrowser)
		}
		if held.Page != "" { // closing its tab does not end it
			return fmt.Errorf("the web edition is using %s, stop its untisd first", path)
		}
		return fmt.Errorf("another untis app is using %s, close it first", path)
	}
	if err != nil {
		log.Warn("cannot make sure that no other untisd uses the settings", "err", err)
	}
	defer lock.Release()

	// Before the settings: opening them may move a broken file, which the
	// user only hears about if the start succeeds.
	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		return err
	}

	store, err := open(path)
	if err != nil {
		return err
	}
	if b := store.Broken(); b != nil {
		log.Warn("the settings file is broken, starting with the defaults", "settings", path, "err", b.Message, "kept", b.File)
	}

	// Without this a write to a closed stderr would end untisd, maybe before
	// the CLI. Nobody reads the channel, and the write returns an error.
	signal.Notify(make(chan os.Signal, 1), syscall.SIGPIPE)
	signalled, unnotify := signal.NotifyContext(context.Background(), stopSignals()...)
	defer unnotify() // not earlier: a second signal would end untisd before the CLI
	ctx, stop := context.WithCancel(signalled)
	defer stop()
	if *watchStdin {
		ctx = exitWithStdin(ctx)
	}

	bus := events.NewBus()
	svc := service.New(store, newProvider, bus, log)

	source, err := update.SourceFrom(os.Getenv)
	if err != nil {
		log.Warn("ignoring the update source override", "err", err)
	}
	updater := update.New(update.Config{
		Version: version, Source: source,
		Detect:     func() update.Install { return update.Detect(update.OSEnv(*web, webTarget)) },
		Enabled:    func() bool { return settings.UpdateCheck(store.Get()) },
		Open:       openBrowser,
		CanRestart: *web && canReexec,
		Publish:    func(st update.Status) { bus.Publish(events.TypeUpdate, st) },
		Log:        log,
	})
	store.Subscribe(func(settings.Document) { updater.SettingsChanged() })

	restart := make(chan struct{}, 1)
	apiCfg := api.Config{Token: *token, Version: version, Origins: api.DefaultOrigins, Updater: updater, Setup: newSetup}
	if *web && canReexec {
		apiCfg.Restart = func() error {
			select {
			case restart <- struct{}{}:
			default:
			}
			return nil
		}
	}
	handler := api.New(apiCfg, svc, store, log)
	if *web {
		handler = withUI(handler)
	}
	handler = api.LoopbackHostOnly(handler)

	srv := &http.Server{
		Handler: handler, ReadHeaderTimeout: 10 * time.Second,
		// Stopping ends the event streams.
		BaseContext: func(net.Listener) context.Context { return ctx },
	}
	var unused sync.Map // connections without a request so far
	srv.ConnState = func(c net.Conn, state http.ConnState) {
		if state == http.StateNew {
			unused.Store(c, nil)
			if ctx.Err() != nil { // accepted while stopping
				_ = c.Close()
			}
			return
		}
		unused.Delete(c)
	}

	hello, _ := json.Marshal(map[string]any{
		"port": ln.Addr().(*net.TCPAddr).Port, "token": *token, "version": version,
	})
	fmt.Println(string(hello))
	if err := lock.Tell(instance.Info{Version: version}); err != nil {
		log.Warn("another start will not see this one", "err", err)
	}
	if *watchStdin {
		// The shell must not hand out this address any more, although untisd
		// still waits for open requests. It may be gone itself: then the write
		// must fail instead of ending untisd.
		context.AfterFunc(ctx, func() {
			signal.Notify(make(chan os.Signal, 1), syscall.SIGPIPE)
			fmt.Println("stopping")
		})
	}
	log.Info("listening", "addr", ln.Addr().String(), "settings", path, "provider", svc.Status().Provider)
	closeLink := func() {}
	if *dev && !*web {
		fmt.Fprintln(os.Stderr, "untisd: with 'make dev' running, open", pageLink(devPage, *token))
	}
	if *web {
		link := pageLink(webBase(ln.Addr()), *token)
		fmt.Fprintln(os.Stderr, "untisd: web interface at", link)
		fmt.Fprintln(os.Stderr, "untisd: keep this address to yourself, it gives access to your data")
		if err := lock.Tell(instance.Info{Page: link, Version: version}); err != nil {
			log.Warn("another start will not find this one", "err", err)
		}
		if !*noBrowser {
			if closeLink, err = openLink(link); err != nil {
				log.Warn("could not open the browser", "err", err)
			}
		}
	}
	defer func() { closeLink() }()

	go svc.Run(ctx)
	go updater.Run(ctx)
	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(ln) }()

	restarting := false
	select {
	case <-ctx.Done():
	case <-restart:
		restarting = true
		// Let the answer to the restart request reach the browser.
		time.Sleep(200 * time.Millisecond)
	case err := <-errc:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	}
	_ = lock.Tell(instance.Info{}) // the page is gone in a moment
	stop()                         // ends the refresh loop, the event streams and the requests
	calls, cancel := context.WithTimeout(context.Background(), callsGrace)
	defer cancel()
	if err := svc.Shutdown(calls); err != nil {
		log.Warn("a call of untis is still running", "err", err)
	}
	grace := requestsGrace
	if restarting {
		// The open tab waits for the new version. A CLI call of a request needs
		// up to a second to end, and nobody would end it after the restart.
		grace = 1500 * time.Millisecond
	}
	requests, cancel := context.WithTimeout(context.Background(), grace)
	defer cancel()
	// Browsers open spare connections, which Shutdown would wait for.
	unused.Range(func(c, _ any) bool { _ = c.(net.Conn).Close(); return true })
	err = srv.Shutdown(requests)
	if !restarting || signalled.Err() != nil { // or stopped during the restart
		return err
	}
	// Close what is left and start the new version on the same address.
	_ = srv.Close()
	closeLink() // a successful reexec runs no deferred calls
	lock.Release()
	exe := updater.Install().Exe
	log.Info("restarting into the updated version", "exe", exe)
	return reexec(exe, []string{resumeAddrEnv + "=" + ln.Addr().String(), resumeTokenEnv + "=" + *token, resumeLinkedEnv + "=1"})
}

// How long the calls of untis and then the requests get when untisd stops. The
// next untisd waits a bit longer than both.
const (
	callsGrace    = 4 * time.Second // a call needs up to 3 seconds, see killDelay
	requestsGrace = 4 * time.Second
	instanceWait  = callsGrace + requestsGrace + time.Second
)

func stopSignals() []os.Signal {
	signals := []os.Signal{os.Interrupt, syscall.SIGTERM}
	if !signal.Ignored(syscall.SIGHUP) { // nohup ignores it
		signals = append(signals, syscall.SIGHUP) // the terminal was closed
	}
	return signals
}

// showRunning opens the page of the web edition that is running already. That
// is what somebody wants who closed the tab and starts it again.
func showRunning(running instance.Info, browser bool) error {
	fmt.Fprintf(os.Stderr, "untisd: version %s is already running, web interface at %s\n", running.Version, running.Page)
	if running.Version != version {
		fmt.Fprintf(os.Stderr, "untisd: stop it first to use version %s\n", version)
	}
	if !browser {
		return nil
	}
	ctx, stop := signal.NotifyContext(context.Background(), stopSignals()...)
	defer stop() // closeLink has to run, it removes the file with the link
	closeLink, err := openLink(running.Page)
	defer closeLink()
	if err != nil {
		return fmt.Errorf("could not open the browser: %w", err)
	}
	select { // until the browser has read the link
	case <-ctx.Done():
	case <-time.After(10 * time.Second):
	}
	return nil
}

// withUI serves the API under /api/ and the embedded frontend elsewhere.
func withUI(apiHandler http.Handler) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("/api/", apiHandler)
	mux.Handle("/", webui.Handler(webui.Files()))
	return mux
}

// browserCommand returns the program that opens a URL on this OS.
func browserCommand(goos, url string) (string, []string) {
	switch goos {
	case "windows":
		return "rundll32", []string{"url.dll,FileProtocolHandler", url}
	case "darwin":
		return "open", []string{url}
	default: // Linux and the BSDs
		return "xdg-open", []string{url}
	}
}

func openBrowser(url string) error {
	name, args := browserCommand(runtime.GOOS, url)
	cmd := exec.Command(name, args...)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }() // do not leave the opener behind as a zombie
	return nil
}

// cliConfig is the CLI part of the backend settings.
func cliConfig(b settings.Backend) cli.Config {
	return cli.Config{
		Binary:     b.CLI.Binary,
		ConfigPath: b.CLI.ConfigPath,
		EnvPath:    b.CLI.EnvPath,
		Transport:  b.CLI.Transport,
		MaxAge:     b.CLI.MaxAge,
		Offline:    b.CLI.Offline,
		ExtraArgs:  b.CLI.ExtraArgs,
		Timeout:    b.CLI.Timeout(),
	}
}

// newSetup runs untis init for the login dialog.
func newSetup(b settings.Backend) api.Setup { return cli.NewSetup(cliConfig(b), nil) }

// newProvider builds the provider selected in the settings.
func newProvider(b settings.Backend) provider.Provider {
	if b.Provider == "cli" {
		return cli.New(cliConfig(b), nil)
	}
	return sample.New(sample.WithLatency(time.Duration(b.Sample.LatencyMs) * time.Millisecond))
}

func randomToken() string {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

// loopbackOnly refuses to expose the user's timetable to the network.
func loopbackOnly(addr string) error {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return err
	}
	if host == "localhost" {
		return nil
	}
	if ip := net.ParseIP(host); ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("refusing to listen on %s: only loopback addresses are allowed", addr)
	}
	return nil
}

// exitWithStdin cancels the context when stdin reaches EOF, i.e. when
// the desktop shell that started us is gone.
func exitWithStdin(parent context.Context) context.Context {
	ctx, cancel := context.WithCancel(parent)
	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		cancel()
	}()
	return ctx
}
