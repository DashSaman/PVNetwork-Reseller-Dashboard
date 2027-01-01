// pv-openvpn is a one-shot, outbound-only OV-PvNetwork adapter.
// Input and output are private pipes. No credentials in arguments, URLs or logs.
package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

const prefix = "/api/integrations/mirza"
const maxBytes = 9007199254740991

var nameRE = regexp.MustCompile("^pv_[a-f0-9]{32}$")
var uuidRE = regexp.MustCompile("^[a-fA-F0-9-]{32,36}$")
var partRE = regexp.MustCompile("^[A-Za-z0-9_-]+$")

type Job struct {
	Op           string
	Name         string
	ID           string
	Node         int
	Label        string
	Limit        int64
	Expire       int64
	Enabled      bool
	Locations    []Node
	ExpectedUsed *int64
}
type Request struct {
	Origin, Key string
	Jobs        []Job
}
type Client struct {
	origin, key string
	http        *http.Client
}
type Node struct {
	ID     int    `json:"id"`
	Name   string `json:"name"`
	Online bool   `json:"status"`
}
type Account struct {
	Name         string   `json:"username"`
	ID           string   `json:"uuid"`
	Used         *int64   `json:"used_traffic"`
	Limit        int64    `json:"data_limit"`
	Expire       int64    `json:"expire"`
	Status       string   `json:"status"`
	Enabled      *bool    `json:"enabled"`
	Nodes        []int    `json:"node_ids"`
	Labels       []string `json:"nodes"`
	Subscription string   `json:"subscription_url"`
}
type Result struct {
	Error    string `json:"error,omitempty"`
	ID       string `json:"id,omitempty"`
	Used     int64  `json:"used"`
	Status   string `json:"status,omitempty"`
	Enabled  bool   `json:"enabled"`
	Nodes    []Node `json:"nodes,omitempty"`
	Profile  string `json:"profile,omitempty"`
	Complete bool   `json:"complete"`
	Absent   bool   `json:"absent,omitempty"`
}

var invalid = errors.New("invalid")

func public(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
		return false
	}
	for _, p := range []string{"100.64.0.0/10", "198.18.0.0/15", "192.0.0.0/24", "64:ff9b::/96", "2001:db8::/32", "2002::/16", "::/96", "fec0::/10"} {
		if netip.MustParsePrefix(p).Contains(ip) {
			return false
		}
	}
	return true
}
func newClient(origin, key string) (*Client, error) {
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Hostname() == "" || u.Path != "" || origin != "https://"+u.Host || len(key) < 32 || len(key) > 512 || strings.ContainsAny(key, "\r\n") {
		return nil, invalid
	}
	tr := &http.Transport{MaxConnsPerHost: 4, MaxIdleConnsPerHost: 4, IdleConnTimeout: 8 * time.Second,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			host, port, e := net.SplitHostPort(address)
			if e != nil {
				return nil, e
			}
			ips, e := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
			if e != nil {
				return nil, e
			}
			for _, ip := range ips {
				if !public(ip) {
					return nil, invalid
				}
			}
			for _, ip := range ips {
				conn, err := (&net.Dialer{Timeout: 3 * time.Second}).DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if err == nil {
					return conn, nil
				}
			}
			return nil, invalid
		}}
	return &Client{origin, key, &http.Client{Transport: tr, Timeout: 8 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
func (c *Client) request(ctx context.Context, method, path string, body any, api bool) ([]byte, error) {
	var input io.Reader
	if body != nil {
		b, e := json.Marshal(body)
		if e != nil {
			return nil, e
		}
		input = bytes.NewReader(b)
	}
	req, e := http.NewRequestWithContext(ctx, method, c.origin+path, input)
	if e != nil {
		return nil, invalid
	}
	if api {
		req.Header.Set("X-Mirza-Key", c.key)
		req.Header.Set("Content-Type", "application/json")
	}
	res, e := c.http.Do(req)
	if e != nil {
		return nil, errors.New("unreachable")
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, fmt.Errorf("http_%d", res.StatusCode)
	}
	b, e := io.ReadAll(io.LimitReader(res.Body, 1024*1024+1))
	if e != nil || len(b) > 1024*1024 {
		return nil, invalid
	}
	return b, nil
}
func (c *Client) call(ctx context.Context, method, path string, body, dst any) error {
	b, e := c.request(ctx, method, prefix+path, body, true)
	if e != nil {
		return e
	}
	env := struct {
		Success bool
		Data    any
	}{Data: dst}
	if json.Unmarshal(b, &env) != nil || !env.Success {
		return invalid
	}
	return nil
}
func (c *Client) run(ctx context.Context, j Job) (Result, error) {
	var r Result
	if j.Op == "nodes" {
		var nodes []Node
		if e := c.call(ctx, "GET", "/nodes", nil, &nodes); e != nil {
			return r, e
		}
		for _, n := range nodes {
			if n.Online && n.ID > 0 && n.Name != "" && !strings.ContainsAny(n.Name, "/\\?#%\r\n") && n.Name != "." && n.Name != ".." {
				r.Nodes = append(r.Nodes, n)
			}
		}
		return r, nil
	}
	if !nameRE.MatchString(j.Name) || j.Node <= 0 || j.Limit < 1 || j.Limit > maxBytes || j.Expire < 1 {
		return r, invalid
	}
	if len(j.Locations) == 0 {
		j.Locations = []Node{{ID: j.Node, Name: j.Label}}
	}
	labels := make(map[int]string, len(j.Locations))
	ids := make([]int, 0, len(j.Locations))
	for _, n := range j.Locations {
		if n.ID <= 0 || n.Name == "" || labels[n.ID] != "" {
			return r, invalid
		}
		labels[n.ID] = n.Name
		ids = append(ids, n.ID)
	}
	if labels[j.Node] != j.Label || j.Label == "" {
		return r, invalid
	}
	path := "/users/" + j.Name
	var a Account
	if j.Op == "create" {
		body := map[string]any{"username": j.Name, "node_ids": ids, "data_limit": j.Limit, "expire": j.Expire, "device_limit": 1, "anyconnect_enabled": false}
		if e := c.call(ctx, "POST", "/users", body, &a); e != nil {
			return r, e
		}
	} else if j.Op == "get" || j.Op == "status" || j.Op == "file" || j.Op == "bundle" || j.Op == "delete" || j.Op == "verify" {
		if j.Op == "verify" {
			if j.ID == "" {
				return r, invalid
			}
			req, err := http.NewRequestWithContext(ctx, "GET", c.origin+prefix+path, nil)
			if err != nil {
				return r, invalid
			}
			req.Header.Set("X-Mirza-Key", c.key)
			resp, err := c.http.Do(req)
			if err != nil {
				return r, errors.New("unreachable")
			}
			defer resp.Body.Close()
			var absent struct{ Detail string }
			if resp.StatusCode == http.StatusNotFound && json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&absent) == nil && absent.Detail == "User not found" {
				return Result{Absent: true}, nil
			}
			return r, invalid
		}
		if e := c.call(ctx, "GET", path, nil, &a); e != nil {
			return r, e
		}
	} else {
		return r, invalid
	}
	matches := func(names bool) bool {
		if len(a.Nodes) != len(labels) || (names && len(a.Labels) != len(a.Nodes)) {
			return false
		}
		seen := map[int]bool{}
		for i, id := range a.Nodes {
			if seen[id] || labels[id] == "" || (names && labels[id] != a.Labels[i]) {
				return false
			}
			seen[id] = true
		}
		return true
	}
	valid := func() bool {
		return a.Name == j.Name && uuidRE.MatchString(a.ID) && (j.ID == "" || j.ID == a.ID) &&
			a.Used != nil && *a.Used >= 0 && *a.Used <= maxBytes && a.Enabled != nil && matches(false) &&
			a.Expire == j.Expire && a.Limit == j.Limit && (a.Status == "expired" || a.Status == "limited" || a.Status == "active" || a.Status == "disabled")
	}
	if !valid() {
		return r, invalid
	}
	if j.Op == "status" {
		if j.ID == "" || (j.Enabled && (a.Status == "expired" || a.Status == "limited" || *a.Used >= j.Limit || !matches(true))) {
			return r, invalid
		}
		if *a.Enabled != j.Enabled {
			a = Account{}
			if e := c.call(ctx, "PUT", path+"/status", map[string]bool{"status": j.Enabled}, &a); e != nil {
				return r, e
			}
			if !valid() || *a.Enabled != j.Enabled || (j.Enabled && !matches(true)) {
				return r, invalid
			}
		}
	}
	if j.Op == "delete" {
		// Only a frozen, fully matched profile may be removed. A later counter
		// must go back through the settling window before any destructive call.
		if j.ID == "" || *a.Enabled || a.Status == "active" || !matches(true) || j.ExpectedUsed == nil || *j.ExpectedUsed != *a.Used {
			return r, invalid
		}
		body, err := c.request(ctx, "DELETE", prefix+path, nil, true)
		if err != nil {
			return r, err
		}
		var receipt struct {
			Success  bool
			Username string
		}
		if json.Unmarshal(body, &receipt) != nil || !receipt.Success || receipt.Username != j.Name {
			return r, invalid
		}
	}
	r.Complete = matches(true)
	r.ID = a.ID
	r.Used = *a.Used
	r.Status = a.Status
	r.Enabled = *a.Enabled
	if j.Op == "file" || j.Op == "bundle" {
		if j.ID == "" || !r.Enabled || r.Status != "active" || r.Used >= j.Limit || !matches(true) || strings.ContainsAny(j.Label, "/\\?#%\r\n") || j.Label == ".." || j.Label == "." {
			return r, invalid
		}
		u, e := url.Parse(a.Subscription)
		if e != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Scheme+"://"+u.Host != c.origin {
			return r, invalid
		}
		parts := strings.Split(strings.TrimPrefix(u.Path, "/"), "/")
		if len(parts) < 2 || parts[len(parts)-1] != a.ID {
			return r, invalid
		}
		for _, s := range parts {
			if !partRE.MatchString(s) {
				return r, invalid
			}
		}
		download := func(label string) ([]byte, error) {
			if label == "" || strings.ContainsAny(label, "/\\?#%\r\n") || label == ".." || label == "." {
				return nil, invalid
			}
			file, e := c.request(ctx, "GET", "/"+strings.Join(parts[:len(parts)-1], "/")+"/download/"+a.ID+"/"+url.PathEscape(label), nil, false)
			if e != nil {
				return nil, e
			}
			if !bytes.Contains(file, []byte("remote ")) || !bytes.Contains(file, []byte("client")) || bytes.Contains(bytes.ToLower(file), []byte("<html")) || bytes.IndexByte(file, 0) >= 0 {
				return nil, invalid
			}
			return file, nil
		}
		if j.Op == "file" {
			file, err := download(j.Label)
			if err != nil {
				return r, err
			}
			r.Profile = base64.StdEncoding.EncodeToString(file)
		} else {
			var buf bytes.Buffer
			z := zip.NewWriter(&buf)
			for _, n := range j.Locations {
				file, err := download(n.Name)
				if err != nil {
					return r, err
				}
				safe := strings.Map(func(c rune) rune {
					if c < 32 || strings.ContainsRune("<>:\"/\\|?*", c) {
						return '_'
					}
					return c
				}, n.Name)
				w, err := z.Create(fmt.Sprintf("%d-%s.ovpn", n.ID, safe))
				if err != nil {
					return r, invalid
				}
				if _, err = w.Write(file); err != nil || buf.Len() > 1024*1024 {
					return r, invalid
				}
			}
			if z.Close() != nil || buf.Len() > 1024*1024 {
				return r, invalid
			}
			r.Profile = base64.StdEncoding.EncodeToString(buf.Bytes())
		}
	}
	return r, nil
}
func main() {
	var req Request
	if json.NewDecoder(io.LimitReader(os.Stdin, 1024*1024)).Decode(&req) != nil || len(req.Jobs) < 1 || len(req.Jobs) > 256 {
		os.Exit(2)
	}
	c, e := newClient(req.Origin, req.Key)
	if e != nil {
		os.Exit(2)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 18*time.Second)
	defer cancel()
	out := make([]Result, len(req.Jobs))
	var wg sync.WaitGroup
	work := make(chan int)
	for w := 0; w < 4; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range work {
				r, e := c.run(ctx, req.Jobs[i])
				if e != nil {
					r = Result{Error: e.Error()}
				}
				out[i] = r
			}
		}()
	}
	for i := range req.Jobs {
		work <- i
	}
	close(work)
	wg.Wait()
	if json.NewEncoder(os.Stdout).Encode(out) != nil {
		os.Exit(1)
	}
}
