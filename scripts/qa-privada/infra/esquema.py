"""Reproduce el esquema local con los fixtures de DDL del repositorio, sin usuarios."""
import json

from recursos import ROOT, docker

FIXTURES = ROOT / "scripts" / "fixtures"


def sql(pg, command):
    return docker(
        "exec", "-i", pg, "psql", "-X", "-U", "postgres", "-Atq", "-v", "ON_ERROR_STOP=1",
        input=command,
    )


def roles(pg, auth, rest):
    # Las dos contraseñas las genera iniciar.py en hexadecimal para esta instancia.
    sql(pg, f"""
        CREATE ROLE supabase_auth_admin LOGIN PASSWORD '{auth}' CREATEROLE;
        CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
        ALTER ROLE supabase_auth_admin SET search_path = auth, public;
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN BYPASSRLS;
        CREATE ROLE authenticator NOINHERIT LOGIN PASSWORD '{rest}';
        GRANT anon, authenticated, service_role TO authenticator;
        CREATE SCHEMA extensions;
        CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
        GRANT USAGE ON SCHEMA public, auth, extensions TO anon, authenticated, service_role, supabase_auth_admin;
        GRANT ALL ON DATABASE postgres TO supabase_auth_admin;
    """)


def identifier(name):
    return '"' + name.replace('"', '""') + '"'


def snapshot():
    schema = json.loads((FIXTURES / "workflow-schema-20260909.json").read_text())
    grants = json.loads((FIXTURES / "workflow-grants-20260909.json").read_text())
    # GoTrue ya creó auth.users. Storage solo requiere la estructura SQL.
    yield """
        BEGIN;
        SET check_function_bodies = off;
        SET search_path = public, extensions;
        CREATE SCHEMA storage;
        CREATE TABLE storage.buckets (
            id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]
        );
        CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text);
        ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
        GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
        GRANT ALL ON storage.objects TO service_role;
        CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
            SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
        $$;
        CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
            SELECT nullif(coalesce(auth.jwt()->>'sub', current_setting('request.jwt.claim.sub', true)), '')::uuid
        $$;
        CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
            SELECT coalesce(auth.jwt()->>'role', nullif(current_setting('request.jwt.claim.role', true), ''))
        $$;
        CREATE FUNCTION public.uuid_generate_v4() RETURNS uuid LANGUAGE sql AS $$ SELECT gen_random_uuid() $$
    """
    for table in schema["tables"]:
        columns = []
        for column in table["columns"]:
            definition = identifier(column["name"]) + " " + column["type"]
            if column["default"] is not None:
                definition += " DEFAULT " + column["default"]
            if column["notnull"]:
                definition += " NOT NULL"
            columns.append(definition)
        yield f"CREATE TABLE public.{identifier(table['name'])} ({', '.join(columns)})"

    # Las claves únicas deben existir antes de declarar las referencias.
    for entry in sorted(schema["constraints"], key=lambda c: c["type"] == "f"):
        if entry["type"] != "t":
            # Este campo proviene de regclass y ya cita nombres como "reseñas".
            yield (f"ALTER TABLE public.{entry['table']} ADD CONSTRAINT "
                   f"{identifier(entry['name'])} {entry['definition']}")
    for group in ("indexes", "functions", "triggers"):
        yield from schema[group]
    for table in schema["tables"]:
        if table["rls"]:
            yield f"ALTER TABLE public.{identifier(table['name'])} ENABLE ROW LEVEL SECURITY"
    for policy in schema["policies"]:
        users = ", ".join(map(identifier, policy["roles"]))
        statement = (f"CREATE POLICY {identifier(policy['policyname'])} ON public.{identifier(policy['tablename'])} "
                     f"AS {policy['permissive']} FOR {policy['cmd']} TO {users}")
        if policy.get("qual"):
            statement += f" USING ({policy['qual']})"
        if policy.get("with_check"):
            statement += f" WITH CHECK ({policy['with_check']})"
        yield statement
    for grant in grants["tables"] + grants["columns"]:
        field = f" ({identifier(grant['column'])})" if grant.get("column") else ""
        role = "PUBLIC" if grant["role"] == "PUBLIC" else identifier(grant["role"])
        yield f"GRANT {grant['privilege']}{field} ON public.{identifier(grant['table'])} TO {role}"
    yield "CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user()"
    yield "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role"
    yield "COMMIT"


def migrations():
    # El snapshot incluye el esquema previo a la migración 051.
    files = [p for p in (ROOT / "supabase" / "migrations").glob("*.sql") if p.name >= "051_"]
    names = {p.name.partition("_")[2] for p in files}
    for path in (FIXTURES / "workflow-extra-20261005").glob("*.sql"):
        if path.name.partition("_")[2] not in names:
            files.append(path)
    return sorted(files, key=lambda p: p.name)


def restore(pg):
    sql(pg, ";\n".join(snapshot()) + ";")
    files = migrations()
    for path in files:
        try:
            sql(pg, "SET client_min_messages = error; SET search_path = public, extensions; BEGIN;\n"
                + path.read_text() + "\n;COMMIT;")
        except Exception as error:
            raise RuntimeError(f"No se pudo aplicar {path.name} a la base de QA") from error
    sql(pg, "NOTIFY pgrst, 'reload schema';")
    print(f"Esquema local restaurado con {len(files)} migraciones.", flush=True)
