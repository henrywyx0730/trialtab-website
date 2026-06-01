"use client"; import { useState } from "react"; export default function SetupPage() { const [name, setName] = useState("NUMT 2026 Summer"); const [rounds, setRounds] = useState(4); const [format, setFormat] = useState("6v6"); const [message, setMessage] = useState(""); async function createTournament(e: React.FormEvent<HTMLFormElement>) { e.preventDefault(); const res = await fetch("/api/tournaments", { method: "POST", headers: { "Content-Type": "application/json", }, body: JSON.stringify({ name, rounds, format, }), }); const data = await res.json(); if (res.ok) { setMessage(`Created tournament: ${data.name}`); } else { setMessage(data.error || "Something went wrong"); } } return ( <main className="min-h-screen bg-white p-10 text-black">
<div className="mx-auto max-w-2xl">
<a href="/" className="text-sm text-black hover:text-black"> ← Back </a>
<h1 className="mt-6 text-3xl font-semibold">Setup Tournament</h1>
<form onSubmit={createTournament} className="mt-8 space-y-5 rounded-2xl border border-neutral-300 bg-white p-6" >
<div>
<label className="block text-sm text-black"> Tournament Name </label>
<input className="mt-2 w-full rounded-xl border border-neutral-400 px-4 py-3 bg-white text-black" value={name} onChange={(e) => setName(e.target.value)} />
</div>
<div>
<label className="block text-sm text-black"> Number of Rounds </label>
<input type="number" className="mt-2 w-full rounded-xl border border-neutral-400 px-4 py-3 bg-white text-black" value={rounds} onChange={(e) => setRounds(Number(e.target.value))} />
</div>
<div>
<label className="block text-sm text-black"> Team Format </label>
<select className="mt-2 w-full rounded-xl border border-neutral-400 px-4 py-3 bg-white text-black" value={format} onChange={(e) => setFormat(e.target.value)} >
<option value="6v6">6v6</option>
<option value="4v4">4v4</option>
</select>
</div>
<button className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100"> Create Tournament </button> {message && <p className="text-sm text-black">{message}</p>} </form>
</div>
</main> ); } 