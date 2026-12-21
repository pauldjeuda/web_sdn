from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
import os
import secrets
import shutil

from fastapi import Depends, FastAPI, HTTPException, Query, Response, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, Field

from .backends import Backend, MemoryBackend, NotFound, RealBackend
from .config import load_settings
from .drivers.libvirt_driver import LibvirtDriver
from .drivers.ovs_driver import OvsDriver
from .drivers.runner import ProcessRunner
from .validator import validate_name

security = HTTPBearer(auto_error=False)
NAME = r"^[a-z][a-z0-9_-]{1,14}$"


def build_backend(runner: ProcessRunner | None = None) -> Backend:
    settings = load_settings()
    if settings.mode == "simulated":
        return MemoryBackend()
    shared = runner or ProcessRunner()
    return RealBackend(
        OvsDriver(shared, settings.ovs_datapath_type or None),
        LibvirtDriver(shared, settings.disks_dir),
        settings.images_dir,
        shutil.which("ovs-vsctl") is not None,
        shutil.which("virsh") is not None,
        os.getenv("CONTROLLER_TARGET", "tcp:127.0.0.1:6653"),
    )


def authorize(credentials: HTTPAuthorizationCredentials | None = Depends(security)) -> None:
    token = load_settings().token
    if (
        not token
        or credentials is None
        or not secrets.compare_digest(credentials.credentials, token)
    ):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="UNAUTHORIZED")


class BridgeSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dpid: str | None = Field(default=None, pattern=r"^[0-9a-f]{16}$")
    controller_target: str = Field(
        default=os.getenv("CONTROLLER_TARGET", "tcp:127.0.0.1:6653"),
        pattern=r"^(tcp|ssl):[a-zA-Z0-9.:_-]+:[0-9]{2,5}$",
    )
    protocols: str = Field(default="OpenFlow13", pattern=r"^OpenFlow13$")
    fail_mode: str = Field(default="secure", pattern=r"^secure$")


class VmSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
    bridge: str = Field(pattern=NAME)
    mac: str = Field(pattern=r"^(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$")
    ip: str | None = Field(default=None, pattern=r"^[0-9.]{7,15}$")
    vcpu: int = Field(ge=1, le=8, strict=True)
    memoire_mo: int = Field(ge=256, le=8192, strict=True)
    disque_go: int = Field(ge=1, le=100, strict=True)
    image: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$")
    port_name: str = Field(pattern=NAME)


class AttachmentSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bridge: str = Field(pattern=NAME)
    port_name: str = Field(pattern=NAME)
    mac: str | None = Field(default=None, pattern=r"^(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$")


class LinkSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bridge_a: str = Field(pattern=NAME)
    port_a: str = Field(pattern=NAME)
    bridge_b: str = Field(pattern=NAME)
    port_b: str = Field(pattern=NAME)


def guarded(action: Callable[[], None]) -> None:
    try:
        action()
    except NotFound as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except RuntimeError as error:
        raise HTTPException(status_code=500, detail="DRIVER_FAILED") from error


def name_or_400(value: str, *, maximum: int = 31) -> str:
    try:
        return validate_name(value, maximum=maximum)
    except ValueError as error:
        raise HTTPException(status_code=400, detail="INVALID_NAME") from error


def create_app(backend: Backend | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        if load_settings().mode not in {"simulated", "real"}:
            raise RuntimeError("AGENT_MODE must be simulated or real")
        yield

    app = FastAPI(
        title="SDN Infrastructure Agent",
        version="0.2.0",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    state = backend or build_backend()
    auth = [Depends(authorize)]

    @app.get("/health", dependencies=auth)
    def health() -> dict[str, object]:
        return state.health()

    @app.get("/inspect", dependencies=auth)
    def inspect() -> dict[str, object]:
        try:
            return state.inspect()
        except (RuntimeError, ValueError) as error:
            raise HTTPException(status_code=500, detail="DRIVER_FAILED") from error

    @app.put("/bridges/{name}", dependencies=auth)
    def put_bridge(name: str, spec: BridgeSpec | None = None) -> dict[str, str]:
        name_or_400(name, maximum=15)
        guarded(lambda: state.put_bridge(name, (spec or BridgeSpec()).model_dump()))
        return {"status": "accepted"}

    @app.delete("/bridges/{name}", dependencies=auth, status_code=204)
    def delete_bridge(name: str) -> Response:
        name_or_400(name, maximum=15)
        guarded(lambda: state.delete_bridge(name))
        return Response(status_code=204)

    @app.put("/links/{name}", dependencies=auth)
    def put_link(name: str, spec: LinkSpec) -> dict[str, str]:
        name_or_400(name)
        if spec.bridge_a == spec.bridge_b:
            raise HTTPException(status_code=422, detail="INVALID_LINK")
        guarded(lambda: state.put_link(name, spec.model_dump()))
        return {"status": "accepted"}

    @app.delete("/links/{name}", dependencies=auth, status_code=204)
    def delete_link(
        name: str,
        port_a: str = Query(pattern=NAME),
        port_b: str = Query(pattern=NAME),
    ) -> Response:
        name_or_400(name)
        guarded(lambda: state.delete_link(name, port_a, port_b))
        return Response(status_code=204)

    @app.put("/vms/{name}", dependencies=auth)
    def put_vm(name: str, spec: VmSpec) -> dict[str, str]:
        name_or_400(name)
        guarded(lambda: state.put_vm(name, spec.model_dump()))
        return {"status": "accepted"}

    @app.post("/vms/{name}/start", dependencies=auth, status_code=202)
    def start_vm(name: str) -> dict[str, str]:
        name_or_400(name)
        guarded(lambda: state.vm_action(name, "start"))
        return {"status": "accepted"}

    @app.post("/vms/{name}/stop", dependencies=auth, status_code=202)
    def stop_vm(name: str) -> dict[str, str]:
        name_or_400(name)
        guarded(lambda: state.vm_action(name, "stop"))
        return {"status": "accepted"}

    @app.delete("/vms/{name}", dependencies=auth, status_code=204)
    def delete_vm(name: str) -> Response:
        name_or_400(name)
        guarded(lambda: state.delete_vm(name))
        return Response(status_code=204)

    @app.put("/vms/{name}/attachment", dependencies=auth)
    def put_attachment(name: str, spec: AttachmentSpec) -> dict[str, str]:
        name_or_400(name)
        guarded(lambda: state.attach(name, spec.bridge, spec.port_name, spec.mac))
        return {"status": "ok"}

    @app.delete("/vms/{name}/attachment", dependencies=auth, status_code=204)
    def delete_attachment(name: str) -> Response:
        name_or_400(name)
        guarded(lambda: state.detach(name))
        return Response(status_code=204)

    return app


app = create_app()
