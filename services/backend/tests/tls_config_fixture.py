def tls_config(preset, tag="fixture"):
    return {"inbounds": [{"tag": tag, "streamSettings": {
        "security": "tls", "tlsSettings": {"certificates": [{"waylaneTlsPresetId": preset}]},
    }}], "outbounds": []}
