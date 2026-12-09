import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const { PGlite } = await import(process.env.PGLITE_PATH ? pathToFileURL(process.env.PGLITE_PATH).href : '@electric-sql/pglite')
const uuid = n => '87000000-0000-4000-8000-' + String(n).padStart(12, '0')
export const ids = Object.fromEntries([
  'solicitud', 'categoria', 'cliente', 'actor', 'personal', 'empresa', 'titular', 'miembro',
].map((nombre, i) => [nombre, uuid(i + 1)]))

export async function prepararMatching() {
  const db = new PGlite()
  const sql = (ruta) => readFile(new URL(ruta, import.meta.url), 'utf8')
  await db.exec(await sql('./empresas-baseline.sql'))
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema diime_private;
    alter table solicitudes add column empresa_id uuid, add column actor_usuario_id uuid;
    alter table ofertas add column empresa_id uuid;
    alter table trabajos add column empresa_proveedora_id uuid;
    create table categorias (id uuid primary key, nombre text not null);
    create table cuenta_restricciones (usuario_id uuid primary key, suspendida boolean not null);
    create table empresa_miembros (empresa_id uuid, usuario_id uuid, rol text, estado text, permisos jsonb, primary key (empresa_id, usuario_id));
    alter table empresas add column disponible boolean, add column estado_verificacion text,
      add column titulo text, add column habilidades text[], add column servicios text[], add column provincias text[],
      add column presupuesto_min_interes numeric, add column presupuesto_max_interes numeric, add column anos_experiencia integer;
    grant select on all tables in schema public to service_role;
  `)
  await db.exec(await sql('../../migrations/20261209155900_matching_candidatos_demanda.sql'))
  for (const id of [ids.cliente, ids.actor, ids.personal, ids.titular, ids.miembro]) {
    await db.query("insert into profiles(id, email, nombre, verificado) values ($1, $2, 'Perfil de prueba', true)", [id, id + '@test.invalid'])
  }
  await db.query("insert into categorias values ($1, 'Fontanería')", [ids.categoria])
  await db.query(`insert into solicitudes(id, cliente_id, actor_usuario_id, categoria_id, titulo, descripcion, ubicacion, presupuesto_min, presupuesto_max)
    values ($1, $2, $3, $4, 'Reparación', 'Reparar tubería', 'Madrid', 1000, 2000)`, [ids.solicitud, ids.cliente, ids.actor, ids.categoria])

  async function candidatos() {
    return (await db.query('select usuario_id, empresa_id from public.matching_candidatos_demanda($1)', [ids.solicitud])).rows
  }
  async function altaProfesional(id = ids.personal) {
    await db.query(`insert into profesionales(id, titulo, categorias_interes, provincias_cobertura, disponible)
      values ($1,'Instalaciones',array['Fontanería'],array['Madrid'],true)`, [id])
  }
  async function altaEmpresa() {
    await db.query(`insert into empresas(id, nombre, cif, propietario_id, estado_verificacion, disponible, servicios,
      provincias, presupuesto_min_interes, presupuesto_max_interes) values
      ($1, 'Empresa de prueba', 'B00000001', $2, 'verificada', true, array['Fontanería'], array['Madrid'], 500, 5000)`, [ids.empresa, ids.titular])
    await db.query(`insert into empresa_miembros(empresa_id, usuario_id, rol, estado, permisos) values
      ($1, $2, 'principal', 'activo', '{"presupuestos":true}'), ($1, $3, 'miembro', 'activo', '{"presupuestos":true}')`,
    [ids.empresa, ids.titular, ids.miembro])
  }
  return { db, candidatos, altaProfesional, altaEmpresa }
}
