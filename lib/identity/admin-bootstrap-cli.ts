export class AdminBootstrapCliError extends Error {
  constructor() {
    super("Usage: admin-bootstrap create --tournament-id <id> --email <email>");
    this.name = "AdminBootstrapCliError";
  }
}

type AdminBootstrapCliArguments = {
  command: "create";
  tournamentId: string;
  email: string;
};

function invalidArguments(): never {
  throw new AdminBootstrapCliError();
}

export function parseAdminBootstrapCliArguments(
  argv: readonly string[]
): AdminBootstrapCliArguments {
  if (argv[0] !== "create") invalidArguments();

  const values = new Map<string, string>();
  for (let index = 1; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (
      !["--tournament-id", "--email"].includes(flag) ||
      values.has(flag) ||
      typeof value !== "string" ||
      value.length === 0 ||
      value.startsWith("--")
    ) {
      invalidArguments();
    }
    values.set(flag, value);
  }

  if (argv.length !== 5 || values.size !== 2) invalidArguments();
  const tournamentId = values.get("--tournament-id");
  const email = values.get("--email");
  if (!tournamentId || !email) invalidArguments();

  return { command: "create", tournamentId, email };
}

type CreatedGrant = {
  selector: string;
  grant: {
    id: string;
    tournamentId: string;
    expiresAt: Date;
  };
};

export async function runAdminBootstrapCli(options: {
  argv: readonly string[];
  createGrant(input: {
    tournamentId: string;
    email: string;
  }): Promise<CreatedGrant>;
  writeOutput(line: string): void;
}) {
  const parsed = parseAdminBootstrapCliArguments(options.argv);
  const created = await options.createGrant({
    tournamentId: parsed.tournamentId,
    email: parsed.email,
  });

  options.writeOutput("First administrator bootstrap grant created.");
  options.writeOutput(`Tournament ID: ${created.grant.tournamentId}`);
  options.writeOutput(`Expires at: ${created.grant.expiresAt.toISOString()}`);
  options.writeOutput(`Bootstrap selector: ${created.selector}`);
  options.writeOutput(
    "Transfer this selector to the intended recipient securely. It is shown only once."
  );
}
