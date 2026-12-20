package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestBlazeTLSIdentitySources(t *testing.T) {
	root := t.TempDir()
	config := filepath.Join(root, "g-1", "config")
	stage := filepath.Join(root, "candidate")
	for _, dir := range []string{config, filepath.Join(stage, "config")} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	cert, key, _ := blazeTestCertificate(t)
	target := map[string]any{"cert": cert, "key": key}
	doc := map[string]any{"inbounds": map[string]any{
		"tls":  map[string]any{"protocol": map[string]any{"type": "tls", "sni_targets": map[string]any{"a": target}, "tls_targets": map[string]any{"b": target}, "reality_targets": map[string]any{"c": map[string]any{"type": "reality"}}}},
		"quic": map[string]any{"transport": "quic", "quic_settings": target},
	}}
	raw, _ := json.Marshal(doc)
	plan, err := prepareBlazeTLS(config, 1, []byte("{}"), raw)
	if err != nil || len(plan.staged) != 3 || bytes.Contains(plan.document, []byte(key)) {
		t.Fatal("missing or duplicate live source", err)
	}
	if err = copyBlazeIdentities(stage, 1, plan.document); err != nil {
		t.Fatal(err)
	}
	for _, file := range plan.staged {
		material, err := readBlazePrivateFile(filepath.Join(stage, "config", filepath.Base(file)), 192000)
		if err != nil || !bytes.Contains(material, []byte(key)) {
			t.Fatal("missing archive source", err)
		}
	}
	target["cert"], target["key"], _ = blazeTestCertificate(t)
	raw, _ = json.Marshal(doc)
	patch, err := prepareBlazeTLS(config, 2, plan.document, raw)
	if err != nil || len(patch.changes) != 3 || !bytes.Equal(patch.document, plan.document) {
		t.Fatal("not a certificate-only update", err)
	}
	patch.discard()
	target["cert"], target["key"] = blazeTLSRoot+"config.json", blazeTLSRoot+"config.json"
	raw, _ = json.Marshal(doc)
	if _, err = prepareBlazeTLS(config, 2, plan.document, raw); err == nil {
		t.Fatal("caller supplied filesystem target accepted")
	}
}
