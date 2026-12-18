package main

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const (
	blazeArchiveSizeLimit = 32 << 20
	blazeBinarySizeLimit  = 64 << 20
	blazeArchivePadding   = 16 << 10
)

type blazeArchiveIdentity struct {
	size   int64
	digest string
}

type blazeArchiveExecutable struct {
	path   string
	digest string
}

var errBlazeArchive = errors.New("invalid or unverified BlazeCore Linux archive")

// prepareBlazeArchive prepares one official Linux amd64 executable. The caller
// must independently bind the archive identity to an authenticated official
// release, and must run it only inside a verified immutable runtime sandbox.
func prepareBlazeArchive(owner string, source io.Reader, identity blazeArchiveIdentity) (blazeArchiveExecutable, error) {
	if source == nil || !identity.valid() || blazePrivateSubdir(owner) != nil {
		return blazeArchiveExecutable{}, errBlazeArchive
	}
	archive, err := stageBlazeArchive(owner, source, identity)
	if err != nil {
		return blazeArchiveExecutable{}, err
	}
	defer discardBlazeArchiveFile(archive)
	return extractBlazeArchive(owner, archive)
}

func (a blazeArchiveIdentity) valid() bool {
	const size = len("sha256:") + sha256.Size*2
	if a.size < 1 || a.size > blazeArchiveSizeLimit || len(a.digest) != size ||
		!strings.HasPrefix(a.digest, "sha256:") || strings.ToLower(a.digest) != a.digest {
		return false
	}
	_, err := hex.DecodeString(a.digest[len("sha256:"):])
	return err == nil
}

func stageBlazeArchive(owner string, source io.Reader, identity blazeArchiveIdentity) (*os.File, error) {
	archive, err := os.CreateTemp(owner, ".blaze-archive-")
	if err != nil {
		return nil, errBlazeArchive
	}
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(archive, hash), io.LimitReader(source, identity.size+1))
	if err != nil || n != identity.size || "sha256:"+hex.EncodeToString(hash.Sum(nil)) != identity.digest {
		discardBlazeArchiveFile(archive)
		return nil, errBlazeArchive
	}
	if _, err = archive.Seek(0, io.SeekStart); err != nil {
		discardBlazeArchiveFile(archive)
		return nil, errBlazeArchive
	}
	return archive, nil
}

func discardBlazeArchiveFile(file *os.File) {
	_ = file.Close()
	_ = os.Remove(file.Name())
}

func extractBlazeArchive(owner string, archive *os.File) (blazeArchiveExecutable, error) {
	wire := bufio.NewReader(archive)
	compressed, err := gzip.NewReader(wire)
	if err != nil {
		return blazeArchiveExecutable{}, errBlazeArchive
	}
	defer compressed.Close()
	compressed.Multistream(false)
	reader := tar.NewReader(compressed)
	member, err := reader.Next()
	if err != nil || !blazeArchiveMember(member) {
		return blazeArchiveExecutable{}, errBlazeArchive
	}
	return publishBlazeArchiveExecutable(owner, reader, member.Size, compressed, wire)
}

func blazeArchiveMember(member *tar.Header) bool {
	return member != nil && member.Name == "blazecore" && member.Typeflag == tar.TypeReg &&
		member.Linkname == "" && len(member.PAXRecords) == 0 &&
		member.Mode&07000 == 0 && member.Size >= 64 && member.Size <= blazeBinarySizeLimit
}

func publishBlazeArchiveExecutable(
	owner string, reader *tar.Reader, size int64, compressed io.Reader, wire *bufio.Reader,
) (blazeArchiveExecutable, error) {
	stage, err := os.CreateTemp(owner, ".blaze-executable-")
	if err != nil {
		return blazeArchiveExecutable{}, errBlazeArchive
	}
	defer discardBlazeArchiveFile(stage)
	digest, err := copyBlazeArchiveExecutable(stage, reader, size)
	if err != nil || !completeBlazeArchive(reader, compressed, wire) {
		return blazeArchiveExecutable{}, errBlazeArchive
	}
	if stage.Chmod(0500) != nil || stage.Sync() != nil || stage.Close() != nil {
		return blazeArchiveExecutable{}, errBlazeArchive
	}
	target := filepath.Join(owner, "blazecore")
	if os.Link(stage.Name(), target) != nil {
		return blazeArchiveExecutable{}, errBlazeArchive
	}
	return blazeArchiveExecutable{path: target, digest: digest}, nil
}

func copyBlazeArchiveExecutable(stage io.Writer, reader io.Reader, size int64) (string, error) {
	var header [64]byte
	if _, err := io.ReadFull(reader, header[:]); err != nil || !isBlazeLinuxAMD64(header[:]) {
		return "", errBlazeArchive
	}
	hash := sha256.New()
	destination := io.MultiWriter(stage, hash)
	if _, err := destination.Write(header[:]); err != nil {
		return "", errBlazeArchive
	}
	if _, err := io.CopyN(destination, reader, size-int64(len(header))); err != nil {
		return "", errBlazeArchive
	}
	return "sha256:" + hex.EncodeToString(hash.Sum(nil)), nil
}

func isBlazeLinuxAMD64(header []byte) bool {
	if len(header) < 64 || !bytes.Equal(header[:4], []byte{0x7f, 'E', 'L', 'F'}) ||
		header[4] != 2 || header[5] != 1 || header[6] != 1 {
		return false
	}
	kind := binary.LittleEndian.Uint16(header[16:18])
	return (kind == 2 || kind == 3) && binary.LittleEndian.Uint16(header[18:20]) == 62 &&
		binary.LittleEndian.Uint32(header[20:24]) == 1
}

func completeBlazeArchive(reader *tar.Reader, compressed io.Reader, wire *bufio.Reader) bool {
	if _, err := reader.Next(); err != io.EOF {
		return false
	}
	padding, err := io.ReadAll(io.LimitReader(compressed, blazeArchivePadding+1))
	if err != nil || len(padding) > blazeArchivePadding ||
		len(bytes.Trim(padding, "\x00")) != 0 {
		return false
	}
	_, err = wire.Peek(1)
	return err == io.EOF
}
