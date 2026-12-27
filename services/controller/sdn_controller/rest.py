"""API HTTP du contrôleur (contrat controller.yaml) : stdlib uniquement, authentifiée par jeton."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import re
import secrets
import ssl
from typing import Any

from . import translate
from .core import Controller, NotConnected, OpenFlowFailure
from .translate import InvalidFlow

LOG = logging.getLogger("sdn_controller.rest")
MAX_BODY = 64 * 1024
FLOWS = re.compile(r"^/switches/([0-9a-fA-F]{16})/flows$")
FLOW = re.compile(r"^/switches/([0-9a-fA-F]{16})/flows/(0x[0-9a-fA-F]{16})$")
STATS = re.compile(r"^/switches/([0-9a-fA-F]{16})/stats/ports$")
METER = re.compile(r"^/switches/([0-9a-fA-F]{16})/meters/([0-9]{1,10})$")


class HttpError(Exception):
    def __init__(self, status: int, code: str) -> None:
        super().__init__(code)
        self.status, self.code = status, code


def make_handler(core: Controller, token: str) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        server_version = "sdn-controller"
        sys_version = ""

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            LOG.info("%s %s", self.command, self.path.split("?", 1)[0])

        def _send(self, status: int, body: Any = None) -> None:
            payload = b"" if body is None else json.dumps(body).encode()
            self.send_response(status)
            if payload:
                self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(payload)))
            self.send_header("cache-control", "no-store")
            self.end_headers()
            self.wfile.write(payload)

        def _authorized(self) -> bool:
            header = self.headers.get("authorization", "")
            scheme, _, value = header.partition(" ")
            return bool(token) and scheme == "Bearer" and secrets.compare_digest(value, token)

        def _body(self) -> Any:
            length = int(self.headers.get("content-length") or 0)
            if length > MAX_BODY:
                raise HttpError(413, "BODY_TOO_LARGE")
            try:
                return json.loads(self.rfile.read(length) or b"null")
            except json.JSONDecodeError as error:
                raise HttpError(422, "INVALID_JSON") from error

        def _route(self) -> None:
            path = self.path.split("?", 1)[0]
            method = self.command
            if not self._authorized():
                raise HttpError(401, "UNAUTHORIZED")
            if method == "GET" and path == "/health":
                return self._send(200, core.health())
            if method == "GET" and path == "/switches":
                return self._send(200, core.list_switches())
            if method == "GET" and path == "/links":
                return self._send(200, core.list_links())
            if (found := FLOWS.fullmatch(path)) and method == "GET":
                return self._send(200, core.list_flows(translate.parse_dpid(found[1])))
            if found := FLOW.fullmatch(path):
                dpid, cookie = translate.parse_dpid(found[1]), translate.parse_cookie(found[2])
                if method == "PUT":
                    core.put_flow(dpid, cookie, self._body())
                    return self._send(200, {"status": "ok"})
                if method == "DELETE":
                    core.delete_flow(dpid, cookie)
                    return self._send(204)
            if (found := STATS.fullmatch(path)) and method == "GET":
                return self._send(200, core.port_stats(translate.parse_dpid(found[1])))
            if found := METER.fullmatch(path):
                dpid, meter_id = translate.parse_dpid(found[1]), int(found[2])
                if method == "PUT":
                    body = self._body()
                    if not isinstance(body, dict):
                        raise HttpError(422, "INVALID_METER")
                    core.put_meter(dpid, meter_id, body.get("rate_kbps"), body.get("burst_kb"))  # type: ignore[arg-type]
                    return self._send(200, {"status": "ok"})
                if method == "DELETE":
                    core.delete_meter(dpid, meter_id)
                    return self._send(204)
            raise HttpError(404, "NOT_FOUND")

        def _handle(self) -> None:
            try:
                self._route()
            except HttpError as error:
                self._send(error.status, {"code": error.code})
            except NotConnected:
                self._send(404, {"code": "SWITCH_NOT_CONNECTED"})
            except InvalidFlow as error:
                self._send(422, {"code": str(error) or "INVALID_FLOW"})
            except OpenFlowFailure as error:
                self._send(502, {"code": str(error)})
            except (BrokenPipeError, ConnectionError, ssl.SSLError):
                LOG.info("client déconnecté avant la fin de la réponse")
            except Exception:  # noqa: BLE001 - jamais de trace vers le client
                LOG.exception("erreur interne")
                self._send(500, {"code": "INTERNAL_ERROR"})

        do_GET = do_PUT = do_DELETE = _handle  # noqa: N815

    return Handler


def build_server(
    core: Controller,
    token: str,
    host: str,
    port: int,
    tls: tuple[str, str, str] | None = None,
) -> ThreadingHTTPServer:
    """`tls` = (certificat, clé, CA) : active HTTPS et exige un certificat client (mTLS)."""
    server = ThreadingHTTPServer((host, port), make_handler(core, token))
    server.daemon_threads = True
    if tls:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(tls[0], tls[1])
        context.load_verify_locations(tls[2])
        context.verify_mode = ssl.CERT_REQUIRED
        server.socket = context.wrap_socket(server.socket, server_side=True)
    return server
