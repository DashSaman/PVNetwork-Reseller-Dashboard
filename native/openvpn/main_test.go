package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
)

func TestEndpointGuards(t *testing.T) {
	for _, ip := range []string{"127.0.0.1", "10.1.2.3", "100.64.2.1", "169.254.169.254", "::1", "fc00::b", "::ffff:192.168.1.1", "fe80::a"} {
		if public(netip.MustParseAddr(ip)) {
			t.Fatal("non-public endpoint allowed")
		}
	}
	for _, v := range []string{"http://vpn.test", "https://user@vpn.test", "https://vpn.test/extra", "https://vpn.test?x=1"} {
		if _, err := newClient(v, strings.Repeat("a", 32)); err == nil {
			t.Fatal(v)
		}
	}
	c, _ := newClient("https://vpn.test", strings.Repeat("x", 32))
	if c.http.CheckRedirect(nil, nil) != http.ErrUseLastResponse {
		t.Fatal("redirect allowed")
	}
}
func TestContract(t *testing.T) {
	ctx := context.Background()
	key := strings.Repeat("x", 32)
	id := "1788fd45-4c0d-4d8c-83b0-000000000000"
	name := "pv_" + strings.Repeat("1", 32)
	var s *httptest.Server
	var origin string
	s = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/sub/download/") {
			if r.URL.Path != "/sub/download/"+id+"/Test Location" || r.Header.Get("X-Mirza-Key") != "" {
				t.Error("wrong download path or leaked key")
			}
			fmt.Fprint(w, "client\nremote vpn.test 443\n")
			return
		}
		if r.Header.Get("X-Mirza-Key") != key {
			t.Error("missing authorization")
		}
		switch r.URL.Path {
		case prefix + "/nodes":
			fmt.Fprint(w, `{"success":true,"data":[{"id":1,"name":"Test Location","status":true,"key":"redacted"},{"id":2,"name":"Offline","status":false}]}`)
			return
		case prefix + "/users":
			var body struct {
				Nodes []int  `json:"node_ids"`
				Limit int64  `json:"data_limit"`
				User  string `json:"username"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || len(body.Nodes) != 1 || body.Nodes[0] != 1 || body.Limit != 10737418240 || body.User != name {
				t.Error("wrong creation contract")
			}
		case prefix + "/users/" + name:
		default:
			t.Error("unexpected path")
		}
		fmt.Fprintf(w, `{"success":true,"data":{"username":"%s","uuid":"%s","used_traffic":1048576,"data_limit":10737418240,"expire":1900000000,"status":"active","enabled":true,"nodes":["Test Location"],"node_ids":[1],"subscription_url":"%s/sub/%s"}}`, name, id, origin, id)
	}))
	defer s.Close()
	origin = s.URL
	c := Client{origin, key, s.Client()}
	nodes, e := c.run(ctx, Job{Op: "nodes"})
	if e != nil || len(nodes.Nodes) != 1 {
		t.Fatal("node filtering")
	}
	j := Job{Op: "create", Name: name, Node: 1, Limit: 10737418240, Expire: 1900000000, Label: "Test Location"}
	a, e := c.run(ctx, j)
	if e != nil || a.ID != id || a.Used != 1048576 {
		t.Fatal("create", e)
	}
	j.Op = "file"
	j.ID = id
	data, e := c.run(ctx, j)
	if e != nil || data.Profile == "" {
		t.Fatal("profile", e)
	}
	j.ID = "wrong"
	if _, e = c.run(ctx, j); e == nil {
		t.Fatal("stale identity")
	}
	j.ID = id
	j.Node = 2
	if _, e = c.run(ctx, j); e == nil {
		t.Fatal("wrong node")
	}
	j.Node = 1
	origin = "https://other.test"
	if _, e = c.run(ctx, j); e == nil {
		t.Fatal("cross origin")
	}
}

func TestMultiProfileAndFinalUsage(t *testing.T) {
	name := "pv_" + strings.Repeat("a", 32)
	id := "1788fd45-4c0d-4d8c-83b0-000000000000"
	deleted, enabled := false, true
	var origin string
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if deleted {
			w.WriteHeader(404)
			fmt.Fprint(w, `{"detail":"User not found"}`)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/sub/download/") {
			if r.Header.Get("X-Mirza-Key") != "" {
				t.Error("leaked API key")
			}
			fmt.Fprint(w, "client\nremote vpn.test 443\n# "+r.URL.Path)
			return
		}
		if r.Method == "POST" {
			var body struct {
				IDs   []int `json:"node_ids"`
				Limit int   `json:"data_limit"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || fmt.Sprint(body.IDs) != "[1 2 3 4]" || body.Limit != 10 {
				t.Error("not one shared quota")
			}
		}
		if r.Method == "DELETE" {
			deleted = true
			fmt.Fprintf(w, `{"success":true,"username":"%s"}`, name)
			return
		}
		if r.Method == "PUT" {
			enabled = false
		}
		status := "active"
		if !enabled {
			status = "disabled"
		}
		fmt.Fprintf(w, `{"success":true,"data":{"username":"%s","uuid":"%s","used_traffic":3,"data_limit":10,"expire":1900000000,"status":"%s","enabled":%t,"nodes":["B","A","D","C"],"node_ids":[2,1,4,3],"subscription_url":"%s/sub/%s"}}`, name, id, status, enabled, origin, id)
	}))
	defer s.Close()
	origin = s.URL
	c := Client{origin, strings.Repeat("k", 32), s.Client()}
	var j Job
	json.Unmarshal([]byte(`{"locations":[{"id":1,"name":"A"},{"id":2,"name":"B"},{"id":3,"name":"C"},{"id":4,"name":"D"}]}`), &j)
	j.Name = name
	j.Op = "create"
	j.Node = 1
	j.Label = "A"
	j.Limit = 10
	j.Expire = 1900000000
	ctx := context.Background()
	run := func(ok bool) Result {
		r, e := c.run(ctx, j)
		if (e == nil) != ok {
			t.Fatalf("%s: wanted success %t, err %v", j.Op, ok, e)
		}
		return r
	}
	run(true)
	j.ID = id
	j.Op = "file"
	j.Node = 4
	j.Label = "D"
	run(true)
	j.Op = "bundle"
	raw, err := base64.StdEncoding.DecodeString(run(true).Profile)
	z, ze := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil || ze != nil || len(z.File) != 4 || z.File[3].Name != "4-D.ovpn" {
		t.Fatal("missing profiles")
	}
	j.Op = "file"
	j.Node = 5
	j.Label = "E"
	run(false)
	j.Node = 1
	j.Label = "A"
	j.Op = "delete"
	run(false)
	j.Op = "status"
	run(true)
	j.Op = "delete"
	run(false)
	if deleted {
		t.Fatal("deleted without a matching reading")
	}
	json.Unmarshal([]byte(`{"expectedUsed":3}`), &j)
	run(true)
	if !deleted {
		t.Fatal("not deleted")
	}
	j.Op = "verify"
	if !run(true).Absent {
		t.Fatal("missing provider confirmation")
	}
}
