export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  const { handlePublicRegistrationRead } = await import(
    "@/lib/registration/registration-service.server"
  );
  return handlePublicRegistrationRead(request, slug);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  const { handlePublicRegistrationSubmit } = await import(
    "@/lib/registration/registration-service.server"
  );
  return handlePublicRegistrationSubmit(request, slug);
}
