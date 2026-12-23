package main

import (
	"fmt"
	"html"
	"net"
	"net/url"
	"os"
	"runtime"
)

// webBase is the address of the web edition when untisd listens on addr.
func webBase(addr net.Addr) string {
	// loopbackOnly has checked the address, but the system may listen on another
	// one instead (a FreeBSD jail does). LoopbackHostOnly refuses its name.
	if a, ok := addr.(*net.TCPAddr); ok && !a.IP.IsLoopback() {
		return fmt.Sprintf("http://127.0.0.1:%d/", a.Port)
	}
	return "http://" + addr.String() + "/"
}

// pageLink is the address of the interface at base with the API token.
// Browsers do not send the part after # to the server.
func pageLink(base, token string) string {
	return base + "#token=" + url.QueryEscape(token)
}

// openLink opens a page link in the browser. The returned function removes
// what it left behind and must be called before untisd ends.
func openLink(link string) (cleanup func(), err error) {
	target, cleanup, err := linkTarget(runtime.GOOS, link)
	if err != nil {
		return cleanup, err
	}
	return cleanup, openBrowser(target)
}

// linkTarget is what the browser is started with to reach link. Outside
// Windows every user can read the command lines of all processes, and with
// them the token, so there it is a file only this user can read that leads
// to the link.
func linkTarget(goos, link string) (target string, cleanup func(), err error) {
	cleanup = func() {}
	if goos == "windows" {
		return link, cleanup, nil
	}
	f, err := os.CreateTemp("", "untisd-*.html") // mode 0600
	if err != nil {
		return "", cleanup, err
	}
	cleanup = func() { _ = os.Remove(f.Name()) } // may be gone already
	href := html.EscapeString(link)
	_, err = fmt.Fprintf(f, `<!doctype html><html><head><meta charset="utf-8"><title>Untis</title>
<meta http-equiv="refresh" content="0;url=%s"></head>
<body><a href="%s">Open Untis</a></body></html>
`, href, href)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	return f.Name(), cleanup, err
}
