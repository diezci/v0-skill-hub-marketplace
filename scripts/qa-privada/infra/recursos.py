"""Ciclo de vida del entorno local. No usar credenciales ni contextos Docker remotos."""
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess


INFRA = Path(__file__).resolve().parent
ROOT = INFRA.parents[2]
WORK = ROOT / ".build" / "qa-privada"
APP_ENV = WORK / "app.env"
STATE = WORK / "docker.json"
PREFIX = "diime-qa-"
LABEL = "es.diime.qa.ejecucion"
SERVICES = ("gateway", "auth", "rest", "mail", "pg")
NETWORKS = ("interna", "acceso")


@contextmanager
def locked():
    os.umask(0o077)
    if WORK.resolve() != WORK:
        raise RuntimeError("La carpeta de QA no puede ser un enlace simbólico")
    WORK.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(WORK, os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def docker(*args, env=None, **options):
    variables = os.environ.copy()
    for key in ("DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_TLS", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH"):
        variables.pop(key, None)
    variables.update(env or {})
    return subprocess.run(
        ["docker", "--host=unix:///var/run/docker.sock", *args],
        env=variables, text=True, stdout=subprocess.PIPE, check=True, **options,
    ).stdout.strip()


def create_network(name, run):
    flags = ["--internal"] if name == "interna" else []
    return docker("network", "create", *flags, "--label", f"{LABEL}={run}", PREFIX + name)


def start(name, image, run, network, variables=None, *, backend=None):
    # Docker hereda solo las variables indicadas. Los valores no aparecen en argv.
    flags = [part for key in variables or {} for part in ("-e", key)]
    if backend:
        flags.extend(["--publish", "127.0.0.1:56321:80"])
    container = docker(
        "create", "--pull=missing", "--name", PREFIX + name,
        "--label", f"{LABEL}={run}", "--network", network, *flags, image, env=variables,
    )
    if backend:
        docker("network", "connect", backend, container)
        docker("cp", str(INFRA / "gateway.conf"), container + ":/etc/nginx/conf.d/default.conf")
    docker("start", container)
    return container


def cleanup():
    if not STATE.exists():
        return
    if STATE.is_symlink():
        raise RuntimeError("Indicador de ejecución no válido")
    state = json.loads(STATE.read_text())
    run = state["id"]
    if not re.fullmatch("[0-9a-f]{32}", run):
        raise RuntimeError("Identificador de ejecución no válido")
    # Una colisión de nombres nunca autoriza a eliminar el recurso preexistente.
    # Exigir tanto la etiqueta única como el nombre previsto y borrar por ID.
    for kind, allowed in (("container", SERVICES), ("network", NETWORKS)):
        flags = ["--all"] if kind == "container" else []
        found = docker(kind, "ls", *flags, "--no-trunc", "--filter", f"label={LABEL}={run}",
                       "--format", "{{.ID}} {{.Names}}" if kind == "container" else "{{.ID}} {{.Name}}")
        for line in found.splitlines():
            resource, name = line.split()
            if not re.fullmatch("[0-9a-f]{64}", resource) or name not in {PREFIX + s for s in allowed}:
                raise RuntimeError("Recurso de QA inesperado. Se conserva para su revisión.")
            if kind == "container":
                docker("container", "rm", "--force", "--volumes", resource)
            else:
                docker("network", "rm", resource)
    if APP_ENV.exists():
        if APP_ENV.is_symlink() or hashlib.sha256(APP_ENV.read_bytes()).hexdigest() != state["env_sha256"]:
            raise RuntimeError("app.env ha cambiado. Se conserva para su revisión.")
        APP_ENV.unlink()
    STATE.unlink()
