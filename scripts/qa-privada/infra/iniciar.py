"""Arranca PostgreSQL, GoTrue, PostgREST y la pasarela de QA en un Docker local."""
import base64
import hashlib
import hmac
import http.client
import json
import secrets
import socket
import subprocess
import sys
import time

sys.dont_write_bytecode = True
from esquema import restore, roles
from recursos import APP_ENV, STATE, cleanup, create_network, docker, locked, start


SITE = "http://127.0.0.1:3747"
API = "http://127.0.0.1:56321"


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=")


def jwt(key, role):
    header = b64(b'{"alg":"HS256","typ":"JWT"}')
    claims = {"role": role, "iss": "supabase", "exp": int(time.time()) + 86400}
    payload = header + b"." + b64(json.dumps(claims).encode())
    return (payload + b"." + b64(hmac.digest(key.encode(), payload, "sha256"))).decode()


def wait_for(service, check, timeout=60):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            if check():
                return
        except (OSError, http.client.HTTPException, subprocess.CalledProcessError):
            pass
        time.sleep(0.5)
    raise RuntimeError(f"No se ha podido iniciar {service} en el entorno de QA")


def ready(path, token=None):
    # No seguir redirecciones ni enviar credenciales a un proxy del sistema.
    conn = http.client.HTTPConnection("127.0.0.1", 56321, timeout=2)
    try:
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        conn.request("GET", path, headers=headers)
        response = conn.getresponse()
        return response.status == 200 and (not token or response.read() == b"[]")
    finally:
        conn.close()


def boot(run, key, service):
    private = create_network("interna", run)
    access = create_network("acceso", run)
    pg = start("pg", "postgres:17-alpine", run, private, {"POSTGRES_PASSWORD": secrets.token_hex(32)})
    wait_for("PostgreSQL", lambda: docker("exec", pg, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"))
    auth, rest = secrets.token_hex(32), secrets.token_hex(32)
    roles(pg, auth, rest)

    # Ni el SMTP de captura ni los servicios de datos tienen salida a Internet.
    start("mail", "axllent/mailpit:latest", run, private)
    start("auth", "supabase/gotrue:v2.177.0", run, private, {
        "GOTRUE_API_HOST": "0.0.0.0",
        "GOTRUE_API_PORT": "9999",
        "API_EXTERNAL_URL": API,
        "GOTRUE_DB_DRIVER": "postgres",
        "GOTRUE_DB_DATABASE_URL": f"postgres://supabase_auth_admin:{auth}@diime-qa-pg:5432/postgres?search_path=auth",
        "GOTRUE_SITE_URL": SITE,
        "GOTRUE_URI_ALLOW_LIST": SITE + "/**",
        "GOTRUE_DISABLE_SIGNUP": "false",
        "GOTRUE_JWT_ADMIN_ROLES": "service_role",
        "GOTRUE_JWT_AUD": "authenticated",
        "GOTRUE_JWT_DEFAULT_GROUP_NAME": "authenticated",
        "GOTRUE_JWT_SECRET": key,
        "GOTRUE_JWT_EXP": "21600",
        "GOTRUE_EXTERNAL_EMAIL_ENABLED": "true",
        "GOTRUE_MAILER_AUTOCONFIRM": "true",
        "GOTRUE_SMTP_HOST": "diime-qa-mail",
        "GOTRUE_SMTP_PORT": "1025",
        "GOTRUE_SMTP_ADMIN_EMAIL": "qa@example.test",
        "GOTRUE_SMTP_SENDER_NAME": "Diime QA",
        "GOTRUE_RATE_LIMIT_EMAIL_SENT": "5000",
        "GOTRUE_RATE_LIMIT_TOKEN_REFRESH": "6000",
    })
    start("rest", "postgrest/postgrest:v12.2.12", run, private, {
        "PGRST_DB_URI": f"postgres://authenticator:{rest}@diime-qa-pg:5432/postgres",
        "PGRST_DB_SCHEMAS": "public",
        "PGRST_DB_ANON_ROLE": "anon",
        "PGRST_JWT_SECRET": key,
    })
    start("gateway", "nginx:alpine", run, access, backend=private)
    wait_for("GoTrue", lambda: ready("/auth/v1/health"))
    restore(pg)
    wait_for("PostgREST", lambda: ready("/rest/v1/solicitudes?select=id&limit=1", service))


def main():
    if any(path.exists() or path.is_symlink() for path in (STATE, APP_ENV)):
        raise RuntimeError("Ya hay un entorno en esta carpeta. Revísalo antes de iniciar otro.")
    with socket.socket() as test:
        test.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        test.bind(("127.0.0.1", 56321))
    run, key = secrets.token_hex(16), secrets.token_hex(32)
    service = jwt(key, "service_role")
    env = (f"NEXT_PUBLIC_SUPABASE_URL={API}\n"
           f"NEXT_PUBLIC_SUPABASE_ANON_KEY={jwt(key, 'anon')}\n"
           f"SUPABASE_SERVICE_ROLE_KEY={service}\n"
           f"NEXT_PUBLIC_SITE_URL={SITE}\n").encode()
    with STATE.open("x") as marker:
        json.dump({"id": run, "env_sha256": hashlib.sha256(env).hexdigest()}, marker)
    try:
        boot(run, key, service)
        with APP_ENV.open("xb") as file:
            file.write(env)
    except BaseException:
        cleanup()
        raise
    print(f"Supabase local disponible en {API} para {SITE}. Credenciales en .build/qa-privada/app.env.")


if __name__ == "__main__":
    with locked():
        main()
