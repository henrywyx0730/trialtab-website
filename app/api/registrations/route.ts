export const runtime = "nodejs";

export async function GET(request: Request) {
  const { handleAdminRegistrationsRead } = await import(
    "@/lib/registration/registration-service.server"
  );
  return handleAdminRegistrationsRead(request);
}

export async function POST(request: Request) {
  const { handleAdminRegistrationFormConfigure } = await import(
    "@/lib/registration/registration-service.server"
  );
  return handleAdminRegistrationFormConfigure(request);
}

export async function PATCH(request: Request) {
  const { handleAdminRegistrationSubmissionMutate } = await import(
    "@/lib/registration/registration-service.server"
  );
  return handleAdminRegistrationSubmissionMutate(request);
}
