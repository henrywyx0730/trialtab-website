export const runtime = "nodejs";

export async function POST(request: Request) {
  const { handleAdminRegistrationsSync } = await import(
    "@/lib/registration/registration-service.server"
  );
  return handleAdminRegistrationsSync(request);
}
