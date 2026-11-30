/** The scaffold's unauthenticated arbitrary task trigger has been retired. */
export async function POST() {
  return Response.json({ error: "Use the authenticated Run now control on a saved routine." }, { status: 410 });
}
