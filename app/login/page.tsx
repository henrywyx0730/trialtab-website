"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type LoginRole = "ADMIN" | "JUDGE" | "TEAM";

const roleOptions: {
  role: LoginRole;
  title: string;
  description: string;
  buttonLabel: string;
  placeholder: string;
}[] = [
  {
    role: "ADMIN",
    title: "Admin Portal",
    description: "For tournament directors and tabulation staff.",
    buttonLabel: "Admin",
    placeholder: "Admin access code",
  },
  {
    role: "JUDGE",
    title: "Judge Portal",
    description: "For judges entering assigned ballots.",
    buttonLabel: "Judge",
    placeholder: "Judge access code",
  },
  {
    role: "TEAM",
    title: "Team Portal",
    description: "For teams submitting official rosters.",
    buttonLabel: "Team",
    placeholder: "Team access code",
  },
];

export default function LoginPage() {
  const router = useRouter();
  const [selectedRole, setSelectedRole] = useState<LoginRole | null>(null);
  const [accessCode, setAccessCode] = useState("");
  const [message, setMessage] = useState("");

  const selectedOption = roleOptions.find(
    (option) => option.role === selectedRole
  );

  function chooseRole(role: LoginRole) {
    setSelectedRole(role);
    setAccessCode("");
    setMessage("");
  }

  async function login(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");

    if (!selectedRole) {
      setMessage("Choose a portal type first.");
      return;
    }

    const code = accessCode.trim();

    if (!code) {
      setMessage("Enter your access code.");
      return;
    }

    const res = await fetch("/api/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ accessCode: code }),
    });

    const data = await res.json();

    if (!res.ok) {
      setMessage(data.error || "Login failed");
      return;
    }

    if (data.role !== selectedRole) {
      setMessage(
        `This code belongs to ${data.role}, not ${selectedRole}. Choose the correct portal type.`
      );
      return;
    }

    localStorage.setItem("numtAccount", JSON.stringify(data));
    router.push(data.redirectTo);
  }

  return (
    <main className="min-h-screen bg-white px-6 py-10 text-black md:px-10">
      <div className="mx-auto flex min-h-[calc(100vh-5rem)] max-w-5xl flex-col">
        <header className="flex items-center justify-between border-b border-neutral-300 py-4">
          <a href="/" className="text-sm font-medium text-black hover:underline">
            ← Back
          </a>
          <p className="text-sm font-medium uppercase tracking-[0.25em] text-black">
            NUMT Tabulator
          </p>
        </header>

        <section className="flex flex-1 items-center justify-center py-12">
          <div className="w-full max-w-md rounded-[2rem] border border-neutral-200 bg-white p-8 shadow-sm md:p-10">
            <div className="text-center">
              <h1 className="text-3xl font-semibold leading-tight text-black">
                NUMT Portal Login
              </h1>
              <p className="mt-4 text-base leading-7 text-black">
                Which type of account do you want to use?
              </p>
            </div>

            <div className="mt-8 space-y-4">
              {roleOptions.map((option) => (
                <button
                  key={option.role}
                  type="button"
                  onClick={() => chooseRole(option.role)}
                  className={`w-full rounded-full border px-6 py-4 text-center text-lg font-semibold transition ${
                    selectedRole === option.role
                      ? "border-black bg-black text-white"
                      : "border-black bg-white text-black hover:bg-neutral-100"
                  }`}
                >
                  {option.buttonLabel}
                </button>
              ))}
            </div>

            <div className="mx-auto my-8 h-px w-3/4 border-t border-dashed border-neutral-300" />

            {selectedOption ? (
              <form onSubmit={login} className="space-y-4">
                <div className="text-center">
                  <p className="font-semibold text-black">{selectedOption.title}</p>
                  <p className="mt-1 text-sm leading-6 text-black">
                    {selectedOption.description}
                  </p>
                </div>

                <div>
                  <label className="block text-sm font-medium text-black">
                    Access Code
                  </label>
                  <input
                    className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                    value={accessCode}
                    onChange={(e) => setAccessCode(e.target.value)}
                    placeholder={selectedOption.placeholder}
                    autoFocus
                  />
                </div>

                <button className="w-full rounded-full border border-black bg-white px-6 py-3 font-semibold text-black hover:bg-neutral-100">
                  Log In
                </button>
              </form>
            ) : (
              <p className="text-center text-sm font-medium text-black">
                Select Admin, Judge, or Team to continue.
              </p>
            )}

            {message && (
              <p className="mt-5 rounded-xl border border-neutral-300 bg-white p-4 text-center text-sm text-black">
                {message}
              </p>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
