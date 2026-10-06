export async function DELETE() {
  return Response.json({ error: "NOT_FOUND" }, { status: 404 });
}
