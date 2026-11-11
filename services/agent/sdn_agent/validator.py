import re
from pathlib import Path

NAME = re.compile(r"^[a-z][a-z0-9_-]{1,30}$")


def resource_integer(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("INVALID_RESOURCES")
    return value


def validate_name(value: str, *, maximum: int = 31) -> str:
    if len(value) > maximum or not NAME.fullmatch(value):
        raise ValueError("INVALID_NAME")
    return value


def validate_vm(data: dict[str, object], images_dir: str) -> dict[str, object]:
    name = validate_name(str(data.get("name", "")))
    vcpu = resource_integer(data.get("vcpu", 0))
    memory = resource_integer(data.get("memoire_mo", 0))
    disk = resource_integer(data.get("disque_go", 0))
    if not 1 <= vcpu <= 8 or not 256 <= memory <= 8192 or not 1 <= disk <= 100:
        raise ValueError("INVALID_RESOURCES")
    image_name = str(data.get("image", ""))
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}\.qcow2", image_name):
        raise ValueError("INVALID_IMAGE")
    image = (Path(images_dir) / image_name).resolve()
    if image.parent != Path(images_dir).resolve():
        raise ValueError("INVALID_IMAGE")
    return {
        "name": name,
        "vcpu": vcpu,
        "memoire_mo": memory,
        "disque_go": disk,
        "image": str(image),
    }
