export function demoInvitacionesDisponible() {
  const entorno = process.env.VERCEL_ENV
  return entorno === "preview" || (entorno !== "production" && process.env.NODE_ENV === "development")
}
