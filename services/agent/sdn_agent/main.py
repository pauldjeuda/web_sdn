from contextlib import asynccontextmanager
from datetime import datetime, timezone
from importlib.util import find_spec
import secrets
import shutil
from typing import AsyncIterator
from fastapi import Depends, FastAPI, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, Field
from .config import settings
from .validator import validate_name, validate_vm
from .drivers.libvirt_driver import LibvirtDriver
from .drivers.ovs_driver import OvsDriver
from .drivers.runner import ProcessRunner

security = HTTPBearer(auto_error=False)
bridges: dict[str, dict[str, object]] = {}
vms: dict[str, dict[str, object]] = {}
runner = ProcessRunner()
ovs = OvsDriver(runner)
libvirt_driver = LibvirtDriver(runner)


def authorize(credentials: HTTPAuthorizationCredentials | None = Depends(security)) -> None:
    if (
        not settings.token
        or credentials is None
        or not secrets.compare_digest(credentials.credentials, settings.token)
    ):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="UNAUTHORIZED")


class BridgeSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    controller_target: str = Field(pattern=r"^tcp:[a-zA-Z0-9.:-]+:6653$")
    protocols: str = Field(pattern=r"^OpenFlow13$")
    fail_mode: str = Field(pattern=r"^secure$")


class VmSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    vcpu: int = Field(ge=1, le=8)
    memoire_mo: int = Field(ge=256, le=8192)
    disque_go: int = Field(ge=1, le=100)
    image: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,100}\.qcow2$")
    mac: str = Field(pattern=r"^(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$")
    bridge: str = Field(pattern=r"^[a-z][a-z0-9_-]{1,14}$")
    port_name: str = Field(pattern=r"^[a-z][a-z0-9_-]{1,14}$")


class LinkSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bridge_a: str = Field(pattern=r"^[a-z][a-z0-9_-]{1,14}$")
    bridge_b: str = Field(pattern=r"^[a-z][a-z0-9_-]{1,14}$")


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    if settings.mode not in {"simulated", "real"}:
        raise RuntimeError("AGENT_MODE must be simulated or real")
    yield


app = FastAPI(title="SDN Infrastructure Agent", version="0.1.0", lifespan=lifespan)


@app.get("/health", dependencies=[Depends(authorize)])
def health() -> dict[str, object]:
    libvirt_available = settings.mode == "real" and find_spec("libvirt") is not None
    ovs_available = settings.mode == "real" and shutil.which("ovs-vsctl") is not None
    return {
        "status": "ok"
        if settings.mode == "simulated" or (libvirt_available and ovs_available)
        else "degraded",
        "version": "0.1.0",
        "mode": settings.mode,
        "libvirt": libvirt_available,
        "ovs": ovs_available,
    }


@app.get("/inspect", dependencies=[Depends(authorize)])
def inspect() -> dict[str, object]:
    if settings.mode == "real":
        try:
            return {
                "bridges": ovs.inspect_bridges(),
                "vms": libvirt_driver.inspect_vms(),
                "collected_at": datetime.now(timezone.utc).isoformat(),
            }
        except RuntimeError as error:
            raise HTTPException(status_code=500, detail="DRIVER_FAILED") from error
    return {
        "bridges": list(bridges.values()),
        "vms": list(vms.values()),
        "collected_at": datetime.now(timezone.utc).isoformat(),
    }


@app.put("/bridges/{name}", dependencies=[Depends(authorize)])
def put_bridge(name: str, spec: BridgeSpec) -> dict[str, str]:
    try:
        validate_name(name, maximum=15)
    except ValueError as error:
        raise HTTPException(status_code=400, detail="INVALID_NAME") from error
    if settings.mode == "real":
        try:
            ovs.put_bridge(name, spec.controller_target)
        except RuntimeError as error:
            raise HTTPException(status_code=500, detail="DRIVER_FAILED") from error
    bridges[name] = {
        "name": name,
        "dpid": "0000000000000000",
        "controller": spec.controller_target,
        "fail_mode": spec.fail_mode,
        "protocols": [spec.protocols],
        "ports": [],
    }
    return {"status": "ok"}


@app.delete("/bridges/{name}", dependencies=[Depends(authorize)], status_code=204)
def delete_bridge(name: str) -> None:
    if settings.mode == "real":
        try:
            ovs.delete_bridge(name)
        except RuntimeError as error:
            raise HTTPException(status_code=500, detail="DRIVER_FAILED") from error
    bridges.pop(name, None)


@app.put("/vms/{name}")
def put_vm(name: str, spec: VmSpec, _auth: None = Depends(authorize)) -> dict[str, str]:
    try:
        validate_name(name)
        validate_name(spec.bridge, maximum=15)
        validate_name(spec.port_name, maximum=15)
        validated = validate_vm({**spec.model_dump(), "name": name}, settings.images_dir)
    except ValueError as error:
        raise HTTPException(status_code=422, detail="INVALID_VM_SPEC") from error
    disk = f"/var/lib/sdn/disks/{name}.qcow2"
    if settings.mode == "real":
        try:
            libvirt_driver.create_disk(str(validated["image"]), disk, spec.disque_go)
            libvirt_driver.define_vm(
                name,
                spec.vcpu,
                spec.memoire_mo,
                disk,
                spec.bridge,
                spec.mac.lower(),
                spec.port_name,
            )
        except RuntimeError as error:
            raise HTTPException(status_code=500, detail="DRIVER_FAILED") from error
    vms[name] = {
        "name": name,
        "state": "defined",
        "mac": spec.mac.lower(),
        "bridge": spec.bridge,
        "port": spec.port_name,
        "vcpu": spec.vcpu,
        "memoire_mo": spec.memoire_mo,
    }
    return {"status": "accepted"}


@app.post("/vms/{name}/start", status_code=202, dependencies=[Depends(authorize)])
def start_vm(name: str) -> dict[str, str]:
    validate_name(name)
    if settings.mode == "real":
        try:
            libvirt_driver.start_vm(name)
        except RuntimeError as error:
            raise HTTPException(status_code=500, detail="DRIVER_FAILED") from error
    if name in vms:
        vms[name]["state"] = "running"
    return {"status": "accepted"}


@app.post("/vms/{name}/stop", status_code=202, dependencies=[Depends(authorize)])
def stop_vm(name: str) -> dict[str, str]:
    validate_name(name)
    if settings.mode == "real":
        try:
            libvirt_driver.stop_vm(name)
        except RuntimeError as error:
            raise HTTPException(status_code=500, detail="DRIVER_FAILED") from error
    if name in vms:
        vms[name]["state"] = "shutoff"
    return {"status": "accepted"}


@app.delete("/vms/{name}", status_code=204, dependencies=[Depends(authorize)])
def delete_vm(name: str) -> None:
    validate_name(name)
    if settings.mode == "real":
        try:
            libvirt_driver.delete_vm(name, f"/var/lib/sdn/disks/{name}.qcow2")
        except RuntimeError as error:
            raise HTTPException(status_code=500, detail="DRIVER_FAILED") from error
    vms.pop(name, None)


@app.put("/links/{link_id}")
def put_link(link_id: str, spec: LinkSpec, _auth: None = Depends(authorize)) -> dict[str, str]:
    validate_name(link_id)
    if spec.bridge_a == spec.bridge_b:
        raise HTTPException(status_code=422, detail="INVALID_LINK")
    if settings.mode == "real":
        try:
            ovs.put_patch(spec.bridge_a, spec.bridge_b)
        except RuntimeError as error:
            raise HTTPException(status_code=500, detail="DRIVER_FAILED") from error
    return {"status": "ok"}


@app.delete("/links/{link_id}", status_code=204, dependencies=[Depends(authorize)])
def delete_link(link_id: str) -> None:
    validate_name(link_id)


@app.get("/", include_in_schema=False)
def root() -> dict[str, str]:
    return {"service": "sdn-agent", "status": "ready"}
