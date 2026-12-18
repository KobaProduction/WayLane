package main

import (
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
)

const maxBlazeArchiveSeedBytes = 4096
const maxBlazeArchiveSeedDepth = 4

var errBlazeArchiveLegacySeed = errors.New("BlazeCore legacy default candidate is unavailable")

// migrateBlazeArchiveLegacySeed is preparation only. The caller must fence
// independent profile/binding/lease state and prove eligibility before use:
// a bootstrap file, even at profile revision zero, does not exclude active leases.
// Both bearers are local private values. The previous Core is not touched.
func migrateBlazeArchiveLegacySeed(config []byte, currentBearer, freshBearer string, unboundDefaultPilot bool) ([]byte, error) {
	if !unboundDefaultPilot || !blazeSecretRE.MatchString(currentBearer) || !blazeSecretRE.MatchString(freshBearer) {
		return nil, errBlazeArchiveLegacySeed
	}
	if subtle.ConstantTimeCompare([]byte(currentBearer), []byte(freshBearer)) == 1 {
		return nil, errBlazeArchiveLegacySeed
	}
	expected, err := blazeManagedConfig(blazeContainerSocketDir, currentBearer)
	if err != nil {
		return nil, errBlazeArchiveLegacySeed
	}
	actual, err := canonicalBlazeArchiveSeed(config)
	if err != nil || subtle.ConstantTimeCompare(actual, expected) != 1 {
		return nil, errBlazeArchiveLegacySeed
	}
	native, err := blazeManagedDocumentConfig(blazeContainerSocketDir, freshBearer)
	if err != nil {
		return nil, errBlazeArchiveLegacySeed
	}
	return native, nil
}

func canonicalBlazeArchiveSeed(raw []byte) ([]byte, error) {
	if len(raw) == 0 || len(raw) > maxBlazeArchiveSeedBytes {
		return nil, errBlazeArchiveLegacySeed
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	seed, err := readBlazeArchiveSeedValue(decoder, 0)
	if err != nil {
		return nil, err
	}
	if _, err = decoder.Token(); err != io.EOF {
		return nil, errBlazeArchiveLegacySeed
	}
	return json.Marshal(seed)
}

// The known legacy seed contains only these types. Unlike decoding into maps
// directly, token traversal rejects duplicate keys even if their values agree.
func readBlazeArchiveSeedValue(decoder *json.Decoder, depth int) (any, error) {
	if depth > maxBlazeArchiveSeedDepth {
		return nil, errBlazeArchiveLegacySeed
	}
	token, err := decoder.Token()
	if err != nil {
		return nil, errBlazeArchiveLegacySeed
	}
	switch value := token.(type) {
	case string, bool:
		return value, nil
	case json.Delim:
		switch value {
		case '[':
			return readBlazeArchiveSeedArray(decoder, depth)
		case '{':
			return readBlazeArchiveSeedObject(decoder, depth)
		}
	}
	return nil, errBlazeArchiveLegacySeed
}

func readBlazeArchiveSeedArray(decoder *json.Decoder, depth int) ([]any, error) {
	items := []any{}
	for decoder.More() {
		value, err := readBlazeArchiveSeedValue(decoder, depth+1)
		if err != nil {
			return nil, err
		}
		items = append(items, value)
	}
	end, err := decoder.Token()
	if err != nil || end != json.Delim(']') {
		return nil, errBlazeArchiveLegacySeed
	}
	return items, nil
}

func readBlazeArchiveSeedObject(decoder *json.Decoder, depth int) (map[string]any, error) {
	fields := map[string]any{}
	for decoder.More() {
		token, err := decoder.Token()
		key, keyOK := token.(string)
		if _, exists := fields[key]; err != nil || !keyOK || exists {
			return nil, errBlazeArchiveLegacySeed
		}
		value, err := readBlazeArchiveSeedValue(decoder, depth+1)
		if err != nil {
			return nil, err
		}
		fields[key] = value
	}
	end, err := decoder.Token()
	if err != nil || end != json.Delim('}') {
		return nil, errBlazeArchiveLegacySeed
	}
	return fields, nil
}
