import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

import src.settings as settings_mod


def test_normalize_workspace_roots_accepts_existing_absolute_dirs(tmp_path):
    workspace = tmp_path / "SalixTechnologies"
    workspace.mkdir()

    out = settings_mod.normalize_tool_root_list(
        [str(workspace), str(workspace)],
        setting_name="tool_path_workspace_roots",
        reject_overbroad=True,
    )

    assert out == [str(workspace.resolve())]


def test_normalize_workspace_roots_rejects_relative_path():
    with pytest.raises(ValueError, match="absolute paths"):
        settings_mod.normalize_tool_root_list(
            ["relative\\path"],
            setting_name="tool_path_workspace_roots",
            reject_overbroad=True,
        )


def test_normalize_workspace_roots_rejects_missing_dir(tmp_path):
    missing = tmp_path / "does-not-exist"
    with pytest.raises(ValueError, match="existing directory"):
        settings_mod.normalize_tool_root_list(
            [str(missing)],
            setting_name="tool_path_workspace_roots",
            reject_overbroad=True,
        )


def test_normalize_workspace_roots_rejects_home_dir():
    with pytest.raises(ValueError, match="too broad"):
        settings_mod.normalize_tool_root_list(
            [str(settings_mod.os.path.expanduser("~"))],
            setting_name="tool_path_workspace_roots",
            reject_overbroad=True,
        )


@pytest.mark.skipif(settings_mod.os.name != "nt", reason="Windows-specific drive-root policy")
def test_normalize_workspace_roots_rejects_drive_root():
    drive_root = settings_mod.os.path.splitdrive(settings_mod.os.path.expanduser("~"))[0] + "\\"
    with pytest.raises(ValueError, match="too broad"):
        settings_mod.normalize_tool_root_list(
            [drive_root],
            setting_name="tool_path_workspace_roots",
            reject_overbroad=True,
        )


def _auth_route_endpoint(path: str, method: str):
    from routes.auth_routes import setup_auth_routes

    auth_manager = MagicMock()
    router = setup_auth_routes(auth_manager)
    for route in router.routes:
        if getattr(route, "path", "") == path and method in getattr(route, "methods", set()):
            return auth_manager, route.endpoint
    raise AssertionError(f"{method} {path} route not registered")


def _fake_auth_request(token="session-token", body=None):
    from routes.auth_routes import SESSION_COOKIE

    req = SimpleNamespace()
    req.cookies = {SESSION_COOKIE: token}
    req.client = SimpleNamespace(host="127.0.0.1")

    async def _json():
        return body or {}

    req.json = _json
    return req


def test_set_settings_accepts_valid_workspace_roots(tmp_path, monkeypatch):
    workspace = tmp_path / "SalixTechnologies"
    workspace.mkdir()

    auth, target = _auth_route_endpoint("/api/auth/settings", "POST")
    auth.get_username_for_token.return_value = "admin"
    auth.is_admin.return_value = True

    saved = {}
    monkeypatch.setattr("routes.auth_routes._load_settings", lambda: dict(settings_mod.DEFAULT_SETTINGS))
    monkeypatch.setattr("routes.auth_routes._save_settings", lambda s: saved.update(s))

    request = _fake_auth_request(body={"tool_path_workspace_roots": [str(workspace)]})
    out = asyncio.run(target(request=request))

    assert out["tool_path_workspace_roots"] == [str(workspace.resolve())]
    assert saved["tool_path_workspace_roots"] == [str(workspace.resolve())]


def test_set_settings_rejects_overbroad_workspace_root(monkeypatch):
    auth, target = _auth_route_endpoint("/api/auth/settings", "POST")
    auth.get_username_for_token.return_value = "admin"
    auth.is_admin.return_value = True

    monkeypatch.setattr("routes.auth_routes._load_settings", lambda: dict(settings_mod.DEFAULT_SETTINGS))
    save_mock = MagicMock()
    monkeypatch.setattr("routes.auth_routes._save_settings", save_mock)

    request = _fake_auth_request(body={"tool_path_workspace_roots": [str(settings_mod.os.path.expanduser('~'))]})

    with pytest.raises(Exception) as exc:
        asyncio.run(target(request=request))

    assert getattr(exc.value, "status_code", None) == 400
    assert "too broad" in str(getattr(exc.value, "detail", exc.value))
    save_mock.assert_not_called()


def test_runtime_picks_up_saved_workspace_roots_without_restart(tmp_path, monkeypatch):
    import src.tool_execution as tool_execution

    settings_file = tmp_path / "settings.json"
    workspace = tmp_path / "SalixTechnologies"
    repo = workspace / "Salixodysseus"
    repo.mkdir(parents=True)
    package_json = repo / "package.json"
    package_json.write_text('{"name":"salixodysseus"}', encoding="utf-8")

    monkeypatch.setattr(settings_mod, "SETTINGS_FILE", str(settings_file))
    monkeypatch.delenv("TMPDIR", raising=False)
    monkeypatch.delenv("TEMP", raising=False)
    monkeypatch.delenv("TMP", raising=False)
    settings_mod._invalidate_caches()

    with pytest.raises(ValueError, match="outside the allowed roots"):
        tool_execution._resolve_tool_path(str(package_json))

    current = settings_mod.load_settings()
    current["tool_path_workspace_roots"] = [str(workspace)]
    settings_mod.save_settings(current)

    resolved = tool_execution._resolve_tool_path(str(package_json))
    assert resolved == str(package_json.resolve())
