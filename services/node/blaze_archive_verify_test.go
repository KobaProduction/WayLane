package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
)

func syntheticBlazeELF() []byte {
	header := append([]byte{0x7f, 'E', 'L', 'F', 2, 1, 1}, make([]byte, 70)...)
	binary.LittleEndian.PutUint16(header[16:], 3)
	binary.LittleEndian.PutUint16(header[18:], 62)
	binary.LittleEndian.PutUint32(header[20:], 1)
	return header
}

func packBlazeArchive(t *testing.T, headers []*tar.Header, body []byte) []byte {
	t.Helper()
	var output bytes.Buffer
	zipper := gzip.NewWriter(&output)
	writer := tar.NewWriter(zipper)
	for _, header := range headers {
		if err := writer.WriteHeader(header); err != nil {
			t.Fatal(err)
		}
		if header.Size > 0 {
			if _, err := writer.Write(body); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := zipper.Close(); err != nil {
		t.Fatal(err)
	}
	return output.Bytes()
}

func blazeDigest(data []byte) string {
	sum := sha256.Sum256(data)
	return "sha256:" + hex.EncodeToString(sum[:])
}

func privateBlazeArchiveFixture(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestBlazeArchiveSafelyInstallsOnlyVerifiedExecutable(t *testing.T) {
	dir := privateBlazeArchiveFixture(t)
	body := syntheticBlazeELF()
	header := &tar.Header{Name: "blazecore", Typeflag: tar.TypeReg, Mode: 0755, Size: int64(len(body))}
	archive := packBlazeArchive(t, []*tar.Header{header}, body)
	id := blazeArchiveIdentity{size: int64(len(archive)), digest: blazeDigest(archive)}
	info, err := prepareBlazeArchive(dir, bytes.NewReader(archive), id)
	if err != nil {
		t.Fatal(err)
	}
	file, err := os.ReadFile(filepath.Join(dir, "blazecore"))
	if err != nil || !bytes.Equal(file, body) || info.digest != blazeDigest(body) {
		t.Fatalf("wrong staged executable: %v", err)
	}
	_, err = prepareBlazeArchive(dir, bytes.NewReader(archive), id)
	if err == nil {
		t.Fatal("an existing executable was overwritten")
	}
}

func TestBlazeArchiveRejectsUnboundAndUnsafeResponses(t *testing.T) {
	body := syntheticBlazeELF()
	otherArch := append([]byte(nil), body...)
	binary.LittleEndian.PutUint16(otherArch[18:], 183)
	valid := &tar.Header{Name: "blazecore", Typeflag: tar.TypeReg, Mode: 0755, Size: int64(len(body))}
	traversal := &tar.Header{Name: "../blazecore", Typeflag: tar.TypeReg, Mode: 0755, Size: int64(len(body))}
	link := &tar.Header{Name: "blazecore", Typeflag: tar.TypeSymlink, Linkname: "elsewhere"}
	archive := packBlazeArchive(t, []*tar.Header{valid}, body)
	for name, fixture := range map[string][]byte{
		"traversal":          packBlazeArchive(t, []*tar.Header{traversal}, body),
		"link":               packBlazeArchive(t, []*tar.Header{link}, nil),
		"duplicate":          packBlazeArchive(t, []*tar.Header{valid, valid}, body),
		"wrong architecture": packBlazeArchive(t, []*tar.Header{valid}, otherArch),
		"trailing member":    append(append([]byte(nil), archive...), archive...),
	} {
		t.Run(name, func(t *testing.T) {
			dir := privateBlazeArchiveFixture(t)
			id := blazeArchiveIdentity{size: int64(len(fixture)), digest: blazeDigest(fixture)}
			if _, err := prepareBlazeArchive(dir, bytes.NewReader(fixture), id); err == nil {
				t.Fatal("unsafe archive accepted")
			}
			entries, err := os.ReadDir(dir)
			if err != nil || len(entries) != 0 {
				t.Fatalf("failed archive left files: count=%d error=%v", len(entries), err)
			}
		})
	}
}

func TestBlazeArchiveRejectsChecksumAndSizeDrift(t *testing.T) {
	body := syntheticBlazeELF()
	header := &tar.Header{Name: "blazecore", Typeflag: tar.TypeReg, Mode: 0755, Size: int64(len(body))}
	archive := packBlazeArchive(t, []*tar.Header{header}, body)
	for _, id := range []blazeArchiveIdentity{
		{size: int64(len(archive)), digest: blazeDigest(body)},
		{size: int64(len(archive)) - 1, digest: blazeDigest(archive)},
		{size: blazeArchiveSizeLimit + 1, digest: blazeDigest(archive)},
	} {
		if _, err := prepareBlazeArchive(privateBlazeArchiveFixture(t), bytes.NewReader(archive), id); err == nil {
			t.Fatal("changed archive identity accepted")
		}
	}
}

// This optional fixture verifies the public artifact bytes without launching them.
// Routine CI remains completely offline; the catalog is never pinned to this test release.
func TestBlazeArchiveExtractsOfficialV033Fixture(t *testing.T) {
	path := os.Getenv("WAYLANE_QA_OFFICIAL_BLAZE_ARCHIVE")
	if path == "" {
		t.Skip("official release archive fixture not provided")
	}
	source, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	const archiveDigest = "sha256:4c8b097f12c8873b3103af6c1de6919cdffd5d9dabbc943b50f1a33c5f5bcc7c"
	const executableDigest = "sha256:0ad8d1c0c87fcef0f0613d7437c8289e7d42377174b5befc11519e3f1ae87ffc"
	id := blazeArchiveIdentity{size: 15363910, digest: archiveDigest}
	proof, err := prepareBlazeArchive(privateBlazeArchiveFixture(t), source, id)
	if err != nil || proof.digest != executableDigest {
		t.Fatalf("official Linux amd64 executable was not verified: %v", err)
	}
}
