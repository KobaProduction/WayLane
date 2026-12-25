"""End-to-end host selection, archive and warm feed cache with a disposable external server."""

from tests.api import client
from tests.api.helpers import auth_headers, create_group, delete_core, delete_group, unique_name


def test_external_host_visibility(access_token, active_subscription_factory):
    headers = auth_headers(access_token)
    tag = unique_name("external")
    body = {"type": "xray", "name": unique_name("profile"), "config": {
        "inbounds": [{"tag": tag, "protocol": "vless", "port": 2345, "settings": {"decryption": "none"}}],
        "outbounds": [{"tag": "direct", "protocol": "freedom"}],
    }}
    core = client.post("/api/core", headers=headers, json=body)
    assert core.status_code == 201
    key = core.json()["id"]
    archive = f"/api/cores/archive/xray/{key}"
    options = f"/api/cores/options/xray/{key}"
    visibility = f"/api/cores/host-visibility/xray/{key}"
    host = {"remark": "external", "inbound_tag": tag, "address": ["external.example.com"], "port": 443, "priority": 1}

    def tags():
        return {item["tag"] for item in client.get("/api/inbounds/details", headers=headers).json()}

    def show(value):
        return client.put(visibility, headers=headers, json={"show_in_hosts": value}).status_code

    def archived(value):
        return client.put(archive, headers=headers, json={"archived": value}).status_code

    def host_count():
        response = client.get("/api/cores/host-counts", headers=headers)
        assert response.status_code == 200
        return response.json().get(str(key), 0)

    assert not client.get(options, headers=headers).json()["show_in_hosts"]
    assert tag not in tags()
    assert client.post("/api/host/", headers=headers, json=host).status_code == 400
    assert show(True) == 200 and tag in tags()
    stored = client.post("/api/host/", headers=headers, json=host)
    assert stored.status_code == 201
    path = "/api/host/" + str(stored.json()["id"])
    group = create_group(access_token, inbound_tags=[tag])
    try:
        assert host_count() == 1
        assert archived(True) == 200 and tag not in tags()
        assert host_count() == 0
        assert client.get(archive + "/document", headers=headers).json()["document"]["inbounds"][0]["tag"] == tag
        assert client.get(path, headers=headers).json()["inbound_tag"] == tag
        assert tag not in client.get("/api/groups/inbound-options", headers=headers).json()
        assert client.post("/api/group", headers=headers, json={"name": "unavailable", "inbound_tags": [tag]}).status_code == 400
        assert client.get(options, headers=headers).json() == {"archived": True, "name": body["name"]}
        assert client.get(f"/api/core/{key}", headers=headers).status_code == 200
        assert client.put(f"/api/core/{key}?restart_nodes=false", headers=headers, json=body).status_code == 409
        assert show(True) == 409
        assert client.put(path, headers=headers, json=host).status_code == 400
        assert client.put("/api/hosts", headers=headers, json=[host]).status_code == 400
        user = active_subscription_factory(group_ids=[group["id"]])

        def links():
            response = client.get(user["url"], headers={"User-Agent": "TestClient/links", "X-HWID": "fixture"})
            assert response.status_code == 200
            return response.text

        assert "external.example.com" not in links()
        assert archived(False) == 200 and tag in tags()
        assert host_count() == 1
        assert "external.example.com" in links()
        hidden = client.put(path, headers=headers, json={**host, "balancer_only": True})
        assert hidden.status_code == 200 and hidden.json()["balancer_only"] is True
        assert "external.example.com" not in links()
        assert client.put(path, headers=headers, json={**host, "balancer_only": False}).status_code == 200
        assert "external.example.com" in links()
        assert archived(True) == 409
        assert show(False) == 200 and "external.example.com" not in links()
        assert host_count() == 0
        assert show(True) == 200 and "external.example.com" in links()
        client.delete(f"/api/subscriptions/{user['uuid']}", headers=headers)
    finally:
        client.delete(path, headers=headers)
        delete_group(access_token, group["id"])
        archived(False)
        delete_core(access_token, key)
