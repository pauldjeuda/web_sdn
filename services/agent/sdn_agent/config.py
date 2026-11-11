from dataclasses import dataclass
import os


@dataclass(frozen=True)
class Settings:
    mode: str = os.getenv("AGENT_MODE", "simulated")
    token: str = os.getenv("ADAPTER_TOKEN", "")
    controller_target: str = os.getenv("CONTROLLER_TARGET", "tcp:127.0.0.1:6653")
    images_dir: str = os.getenv("IMAGES_DIR", "/var/lib/sdn/images")


settings = Settings()
