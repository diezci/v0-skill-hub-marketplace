// The repository is public. QA compares this revision with the runner's
// checkout before attributing any result to the published version.
export const dynamic = "force-dynamic"

export function GET() {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA || ""
  if (!/^[a-f0-9]{40}$/.test(sha)) return new Response(null, { status: 404 })
  return Response.json({ sha }, { headers: { "Cache-Control": "no-store" } })
}
